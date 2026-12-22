"use strict";
const fs = require("node:fs");
const { promises: files } = fs;
const path = require("node:path");
const os = require("node:os");
const { createHash, randomUUID } = require("node:crypto");
const { createInterface } = require("node:readline");

const src = path.resolve(__dirname, "..");
const config = require("../collector-config.json");
const groups = new Map(Object.entries(config.tools).flatMap(([group, tools]) => tools.map(tool => [tool, group])));
const modelName = value => typeof value === "string" && /^[a-z0-9][a-z0-9 ._:/()+-]{0,95}$/i.test(value) ? value : "Unreported";
const count = n => Number.isSafeInteger(n) && n >= 0;
const identifier = s => typeof s === "string" && /^[\w][\w.:-]{0,95}$/.test(s) ? s : null;
const anonymous = id => createHash("sha256").update(String(id)).digest("hex").slice(0, 6);

// Read just the top-level display fields written by the CLI; never serialize the sidecar itself.
async function workspaceFields(file, stats) {
  try {
    const info = await files.lstat(file);
    if (!info.isFile() || info.size > 256 * 1024) { stats.metadataSkipped++; return {}; }
    const lines = (await files.readFile(file, "utf8")).replace(/^\uFEFF/, "").split(/\r?\n/);
    const fields = {};
    for (let i = 0; i < lines.length; i++) {
      const m = /^(name|title|summary|repository|git_root|cwd):\s*(.*?)\s*$/.exec(lines[i]);
      if (!m) continue;
      let value = m[2];
      if (/^[>|][+-]?$/.test(value)) {
        const parts = [];
        while (i + 1 < lines.length && /^(?:\s|$)/.test(lines[i+1])) parts.push(lines[++i].trim());
        value = parts.join(" ");
      } else if (value.startsWith('"')) {
        try { value = JSON.parse(value); } catch (e) {
          if (!(e instanceof SyntaxError)) throw e;
          stats.metadataSkipped++; continue;
        }
      } else if (value.startsWith("'") && value.endsWith("'")) value = value.slice(1, -1).replace(/''/g, "'");
      else if (/^(?:~|null)$/i.test(value)) continue;
      else value = value.replace(/\s+#.*$/, "");
      if (typeof value === "string" && value.trim()) fields[m[1]] = value.trim();
    }
    return fields;
  } catch (e) {
    if (e.code === "ENOENT") return {};
    if (!["EPERM", "EACCES", "EBUSY"].includes(e.code)) throw e;
    stats.metadataSkipped++; return {};
  }
}

function describeChat(meta, context, firstEvent) {
  const clean = value => typeof value === "string" ? value.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ").replace(/\s+/g," ").trim().slice(0,160) : "";
  const title = clean(meta.name) || clean(context.name) || clean(meta.title) || clean(meta.summary) || `Chat on ${firstEvent.slice(0,10)} at ${firstEvent.slice(11,16)} UTC`;
  const slug = [meta.repository, context.repository].find(r=>typeof r === "string" && /^[\w.-]+\/[\w.-]+$/.test(r));
  if (slug) return { title, project: slug, projectKey: `repo:${slug.toLowerCase()}` };
  for (const dir of [meta.git_root, context.gitRoot, meta.cwd, context.cwd]) {
    if (typeof dir !== "string" || !dir.trim()) continue;
    const windows = /^[a-z]:[\\/]|^\\\\/i.test(dir), paths = windows ? path.win32 : path.posix;
    const normalized = paths.normalize(dir).replace(/[\\/]+$/, ""), label = clean(paths.basename(normalized));
    if (!label || /^[A-Za-z]:$/.test(label) || label === ".") continue;
    const key = createHash("sha256").update(windows ? normalized.toLowerCase() : normalized).digest("hex").slice(0, 16);
    return { title, project: label, projectKey: `folder:${key}` };
  }
  return { title, project: "Unassigned project", projectKey: "unknown" };
}

async function readSession(file, session, stats, context) {
  const rows = [], starts = new Map(), seen = new Set(), agents = new Map(), parents = new Map(), messages = new Map();
  const skillTurns = new Map();
  const input = fs.createReadStream(file, { encoding: "utf8" });
  const lines = createInterface({ input, crlfDelay: Infinity });
  try {
    for await (const line of lines) {
      if (!line.trim()) continue;
      let event;
      try { event = JSON.parse(line); } catch (e) {
        if (!(e instanceof SyntaxError)) throw e;
        stats.invalid++; continue;
      }
      const d = event?.data;
      if (!d || typeof d !== "object") continue;
      if (event.type === "session.start" && d.context) {
        for (const key of ["repository", "gitRoot", "cwd"]) if (typeof d.context[key] === "string") context[key] = d.context[key];
      }
      if (event.type === "session.title_changed" && typeof d.title === "string") context.name = d.title;
      const agentId = event.agentId || d.agentId;
      if (event.type === "assistant.message") {
        if (d.apiCallId) messages.set(d.apiCallId, { agentId, parent: d.parentToolCallId, turn: d.interactionId });
        continue;
      }
      if (event.type === "tool.execution_start") {
        if (d.toolCallId) starts.set(d.toolCallId, { tool: identifier(d.toolName), agentId, parent: d.parentToolCallId });
        continue;
      }
      const request = event.type === "session.usage_record";
      const skill = event.type === "skill.invoked", agent = event.type === "subagent.started";
      if (!request && !skill && !agent && event.type !== "tool.execution_complete") continue;
      const u = d.usage;
      const time = typeof event.timestamp === "string" ? Date.parse(event.timestamp) : NaN;
      if (!Number.isFinite(time) || (request && (!u || typeof u !== "object"))) {
        stats.invalid++; continue;
      }
      const id = request ? u.apiCallId || event.id : skill ? event.id : d.toolCallId || event.id;
      const key = `${event.type}:${id}`;
      if (id && seen.has(key)) continue;
      if (id) seen.add(key);
      const start = starts.get(d.toolCallId), tool = start?.tool || identifier(d.toolName);
      if (agent) {
        const name = identifier(d.agentName) || identifier(d.agentType);
        if (agentId && name) agents.set(agentId, name);
        if (d.toolCallId && (agentId || name)) parents.set(d.toolCallId, {agentId, name});
      }
      const record = {
        session, source: "cli", startedAt: new Date(time).toISOString(),
        feature: request ? "requests" : skill ? "skills" : agent ? "agents" : groups.get(tool?.replace(/^functions\./, "")) || "other",
        kind: request ? "request" : skill ? "skill" : agent ? "agent" : "tool",
        model: modelName(request ? u.model : d.model), tool: !request && !skill && !agent ? tool : null,
        tokens: request && count(u.inputTokens) && count(u.outputTokens) ? u.inputTokens + u.outputTokens : null,
        success: !request && !skill && !agent && typeof d.success === "boolean" ? d.success : null
      };
      if (request) {
        for (const field of config.tokenFields)
          record[field] = count(u[field]) ? u[field] : null;
        const amount = u.copilotUsage?.totalNanoAiu, status = u.aiCreditsStatus;
        const validStatus = status === undefined || ["complete", "partial", "unavailable"].includes(status);
        const available = validStatus && status !== "unavailable" && count(amount);
        record.totalNanoAiu = available ? amount : null;
        record.aiCreditsStatus = available ? status || "complete" : "unavailable";
        if (!validStatus || (amount != null && !count(amount)) ||
            (["complete", "partial"].includes(status) && !count(amount))) stats.invalidCredits++;
        const directSkill = identifier(u.skillName || d.skillName);
        if (directSkill) record.skill = directSkill;
      }
      if (skill) record.skill = identifier(d.name) || "Unnamed skill";
      rows.push({ record, agentId: agentId || (!agent && start?.agentId), name: agent ? identifier(d.agentName) || identifier(d.agentType) : null,
        parent: d.parentToolCallId || (request && u.parentToolCallId) || (!agent && start?.parent),
        turn: d.interactionId || (request && u.interactionId), call: request && u.apiCallId });
    }
  } finally { lines.close(); input.destroy(); }
  for (const item of rows) {
    const message = messages.get(item.call), parent = parents.get(item.parent || message?.parent);
    const id = item.agentId || message?.agentId || parent?.agentId;
    item.record.agent = item.name || agents.get(id) || parent?.name || (id ? `Agent ${anonymous(id)}` : "Main / untagged");
    const turn = item.turn || message?.turn;
    // Keep distinct agent instances separate even when they share the same display name.
    item.turnKey = turn && JSON.stringify([id || item.parent || message?.parent || "", turn]);
    if (item.record.kind === "skill" && item.turnKey) {
      if (!skillTurns.has(item.turnKey)) skillTurns.set(item.turnKey, new Set());
      skillTurns.get(item.turnKey).add(item.record.skill);
    }
  }
  for (const item of rows) {
    if (item.record.kind === "request" && skillTurns.has(item.turnKey))
      item.record.turnSkills = [...skillTurns.get(item.turnKey)];
  }
  return rows.map(item => item.record);
}

async function collect(root) {
  const stats = { logs: 0, unreadable: 0, invalid: 0, invalidCredits: 0, metadataSkipped: 0 };
  let entries = [];
  try { entries = await files.readdir(root, { withFileTypes: true }); } catch (e) {
    if (["EACCES", "EPERM"].includes(e.code)) stats.unreadable++;
    else if (e.code !== "ENOENT") throw e;
  }
  const rows = [], chats = {};
  for (const dir of entries) {
    if (!dir.isDirectory() || dir.isSymbolicLink()) continue;
    const file = path.join(root, dir.name, "events.jsonl");
    try {
      if (!(await files.lstat(file)).isFile()) continue;
      const session = createHash("sha256").update(dir.name).digest("hex").slice(0, 12);
      const context = {}, sessionRows = await readSession(file, session, stats, context);
      if (sessionRows.length) {
        const fields = await workspaceFields(path.join(path.dirname(file), "workspace.yaml"), stats);
        const first = sessionRows.reduce((s,r)=>r.startedAt<s?r.startedAt:s, sessionRows[0].startedAt);
        chats[session] = describeChat(fields, context, first);
        for (const row of sessionRows) rows.push(row);
      }
      stats.logs++;
    } catch (e) {
      if (e.code === "ENOENT") continue;
      if (!["EACCES", "EPERM", "EBUSY"].includes(e.code)) throw e;
      stats.unreadable++;
    }
  }
  if (!rows.length) throw new Error(`No supported usage events found (${stats.logs} CLI logs, ${stats.invalid} invalid records, ${stats.unreadable} unreadable). Run a Copilot CLI chat under this profile and refresh.`);
  return { generatedAt: new Date().toISOString(), rows, chats, stats };
}

async function build(root) {
  const snapshot = await collect(root);
  const template = await files.readFile(path.join(src, "index.html"), "utf8");
  const json = JSON.stringify(snapshot).replace(/</g, "\\u003c");
  const marker = config.templateMarker;
  if (!template.includes(marker)) throw new Error("Missing dashboard template marker.");
  const html = template.replace(marker, () => `<script id="snapshot" type="application/json">${json}</script>`);
  const tmp = path.join(src, `my-usage.${randomUUID()}.tmp`);
  const out = path.join(src, "my-usage.html");
  await files.writeFile(tmp, html, { flag: "wx", mode: 0o600 });
  try { await files.rename(tmp, out); } finally { await files.rm(tmp, { force: true }); }
  return snapshot;
}

if (require.main === module) {
  const root = path.join(process.env.COPILOT_HOME || path.join(os.homedir(), ".copilot"), "session-state");
  if (process.argv.slice(2).some(arg => arg !== "--no-open")) {
    console.error("Usage: node src/node/collect.js [--no-open]. Only Copilot CLI history is collected; --workspace is no longer needed."); process.exit(1);
  }
  build(root).then(({ rows, stats }) => {
    console.log(`Updated src/my-usage.html: ${rows.length} events from ${stats.logs} Copilot CLI logs.`);
    if (stats.invalid || stats.unreadable) console.warn(`Partial coverage: skipped ${stats.invalid} invalid records and ${stats.unreadable} unreadable logs.`);
  }).catch(e => {
    console.error(e.code === "ENOENT" && e.path === root
      ? "No local Copilot CLI history found in ~/.copilot/session-state. Run a Copilot CLI session under this user account, then try again."
      : `Cannot generate report: ${e.message}`);
    console.error("No report was refreshed."); process.exitCode = 1;
  });
}
module.exports = { collect };
