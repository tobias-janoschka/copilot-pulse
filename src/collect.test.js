"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { spawnSync } = require("node:child_process");
const { report, skillMetrics, groupBy } = require("./usage.js");

// Windows PowerShell must not inherit PowerShell Core's module search paths.
const runtimeEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => key.toLowerCase() !== "psmodulepath"));
const python = [
  ["py", "-3"], ["python3"], ["python"]
].find(([command, ...args]) => spawnSync(command, [...args, "-c", "import sys; sys.exit(sys.version_info < (3, 10))"], { timeout: 10000 }).status === 0);
function powerShell(command) {
  const result = spawnSync(command, ["-NoProfile", "-Command", "Get-ExecutionPolicy"], {
    encoding: "utf8", timeout: 10000, env: runtimeEnv
  });
  if (result.error?.code === "ENOENT") return { command: null, skip: "Runtime not installed" };
  assert.equal(result.status, 0, result.stderr || String(result.error));
  const policy = result.stdout?.trim();
  const blocked = ["Restricted", "AllSigned"].includes(policy);
  return {
    installed: result.status !== null,
    command: result.status === 0 && !blocked ? [command, "-NoProfile", "-File"] : null,
    skip: blocked ? `Execution policy ${policy} disallows unsigned scripts; policy left unchanged` : "Compatible runtime unavailable"
  };
}
const coreShell = powerShell("pwsh");
const repoRoot = path.resolve(__dirname, "..");
const launchers = { node: "open-dashboard-node.cmd", python: "open-dashboard-python.cmd", powershell: "open-dashboard-ps.cmd" };
const runners = [
  { name: "Node", directory: "node", command: [process.execPath], script: "collect.js", launcher: true },
  { name: "Python", directory: "python", command: python, script: "collect.py", launcher: true },
  ...(process.platform === "win32" ? [{
    name: "Windows PowerShell", directory: "powershell", ...powerShell("powershell.exe"), script: "collect.ps1", launcher: !coreShell.installed
  }] : []),
  { name: "PowerShell Core", directory: "powershell", ...coreShell, script: "collect.ps1", launcher: true }
];
const snapshot = text => JSON.parse(text.match(/<script id="snapshot" type="application\/json">([\s\S]*?)<\/script>/)[1]);

async function deployment(t) {
  const base = await fs.mkdtemp(path.join(__dirname, ".pulse-test-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const dir = path.join(base, "dashboard with spaces"), src = path.join(dir, "src");
  await fs.mkdir(src, { recursive: true });
  for (const name of ["collector-config.json", "index.html", "usage.js", "dashboard.js", "styles.css"])
    await fs.copyFile(path.join(__dirname, name), path.join(src, name));
  for (const directory of Object.keys(launchers))
    await fs.cp(path.join(__dirname, directory), path.join(src, directory), { recursive: true });
  for (const name of Object.values(launchers))
    await fs.copyFile(path.join(repoRoot, name), path.join(dir, name));
  return dir;
}

function launch(runner, dir, home, args = ["--no-open"], copilotHome = path.join(home, ".copilot")) {
  const opts = { cwd: home, env: { ...runtimeEnv, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "appdata"), COPILOT_HOME: copilotHome }, encoding: "utf8", timeout: 30000 };
  if (process.platform === "win32" && runner.launcher)
    return spawnSync(process.env.ComSpec, ["/d", "/c", `call "${path.join(dir, launchers[runner.directory])}" ${args.join(" ")}`], { ...opts, windowsVerbatimArguments: true });
  const [command, ...prefix] = runner.command;
  return spawnSync(command, [...prefix, path.join(dir, "src", runner.directory, runner.script), ...args], opts);
}

async function collect(root, runner, t) {
  if (runner.directory === "node") return require("./node/collect.js").collect(root);
  const dir = await deployment(t), home = path.join(dir, "profile");
  await fs.mkdir(home);
  const result = launch(runner, dir, home, ["--no-open"], path.dirname(root));
  assert.equal(result.status, 0, result.stderr || result.stdout || String(result.error));
  return snapshot(await fs.readFile(path.join(dir, "src", "my-usage.html"), "utf8"));
}

async function history(t) {
  const base = await fs.mkdtemp(path.join(__dirname, ".pulse-test-"));
  t.after(() => fs.rm(base, { recursive: true, force: true }));
  const root = path.join(base, "session-state");
  await fs.mkdir(root);
  return root;
}

for (const runner of runners) {
  const runnerTest = (name, body) => test(`${runner.name}: ${name}`, { skip: !runner.command && (runner.skip || "Compatible runtime unavailable") }, body);

  runnerTest("launcher builds and refreshes a private report from CLI events; failure preserves it", async t => {
    const dir = await deployment(t);
    const home = path.join(dir, "test-home");
    const log = path.join(home, ".copilot", "session-state", "private-session-name", "events.jsonl");
    await fs.mkdir(path.dirname(log), { recursive: true });
    const opts = { cwd: dir, env: { ...process.env, HOME: home, USERPROFILE: home, APPDATA: path.join(home, "appdata"), COPILOT_HOME: path.join(home, ".copilot") }, encoding: "utf8", timeout: 15000 };
    assert.equal(spawnSync(process.execPath, ["-p", "require('node:os').homedir()"], opts).stdout.trim(), home);
    const run = () => { const r = launch(runner, dir, home); assert.equal(r.status, 0, r.stderr || r.stdout || String(r.error)); };
    const html = () => fs.readFile(path.join(dir, "src", "my-usage.html"), "utf8");
    const event = (type, data) => JSON.stringify({ type, timestamp: "2026-03-05T13:00:00Z", data });
    const request = event("session.usage_record", { usage: { model: "fixture", apiCallId: "a", inputTokens: 11, outputTokens: 7 } });
    await fs.writeFile(log, [
      request, request, "{incomplete",
      event("tool.execution_start", { toolName: "view", toolCallId: "b", arguments: { path: "PRIVATE_TEXT" } }),
      event("tool.execution_complete", { model: "fixture", toolCallId: "b", success: false, result: "PRIVATE_TEXT" })
    ].join("\n") + "\n");
    run();
    const first = await html(), s = snapshot(first);
    assert.doesNotMatch(first, /PRIVATE_TEXT|private-session-name/);
    assert.equal(s.stats.invalid, 1);
    const r = report(s.rows, 7, "", "", true);
    assert.deepEqual(r.total, { sessions: 1, interactions: 2, tokens: 18, tools: 1, metered: 1, known: 1, succeeded: 0,
      requests: 1, totalNanoAiu: null, creditCalls: 0, completeCreditCalls: 0, aiCreditsStatus: "unavailable",
      inputTokens: 11, outputTokens: 7, cacheReadTokens: null, cacheWriteTokens: null, reasoningTokens: null });
    assert.equal(s.rows.find(row=>row.kind==="tool").tool, "view");
    assert.equal(r.trend.at(-1).sessions, 1);
    assert.equal(report(s.rows, 7, "reads", "fixture", true).rows.length, 1);
    await fs.appendFile(log, event("session.usage_record", { usage: { apiCallId: "c", model: "fixture" } }));
    run();
    const refreshed = await html(), next = snapshot(refreshed);
    assert.equal(next.rows.length, 3);
    assert.equal(next.rows.at(-1).tokens, null);
    await fs.writeFile(log, "");
    const failure = launch(runner, dir, home);
    assert.equal(failure.status, 1);
    assert.match(failure.stderr, /No supported usage events/);
    assert.equal(await html(), refreshed);
    await fs.writeFile(log, request);
    await fs.writeFile(path.join(dir, "src", "index.html"), "<html>missing marker</html>");
    const missingMarker = launch(runner, dir, home);
    assert.equal(missingMarker.status, 1);
    assert.match(missingMarker.stderr, /Missing dashboard template marker/);
    assert.equal(await html(), refreshed);
    const badArgument = launch(runner, dir, home, ["--no-open", "--unknown"]);
    assert.equal(badArgument.status, 1);
    assert.match(badArgument.stderr, /Usage:/);
    assert.equal(await html(), refreshed);
    assert.deepEqual((await fs.readdir(path.join(dir, "src"))).filter(name => name.endsWith(".tmp")), []);
  });

  runnerTest("collects server-reported credits without estimating from legacy costs or treating missing billing as free", async t => {
    const root = await history(t);
    const dir = path.join(root, "credits");
    await fs.mkdir(dir);
    const billing = [
      {copilotUsage:{totalNanoAiu:1234567890},aiCreditsStatus:"complete"},
      {copilotUsage:{totalNanoAiu:0},aiCreditsStatus:"complete"},
      {copilotUsage:{totalNanoAiu:50},aiCreditsStatus:"partial"},
      {copilotUsage:{totalNanoAiu:25}},
      {cost:3},
      {copilotUsage:{totalNanoAiu:0},aiCreditsStatus:"unavailable"},
      {copilotUsage:{totalNanoAiu:null}},
      ...[-1, 0.5, "12", Number.MAX_SAFE_INTEGER+1].map(totalNanoAiu=>({copilotUsage:{totalNanoAiu}})),
      {copilotUsage:{totalNanoAiu:100},aiCreditsStatus:"unexpected"},
      {aiCreditsStatus:"complete"}
    ];
    const events = billing.map((extra,i)=>JSON.stringify({
      type:"session.usage_record",timestamp:"2026-11-20T12:00:00Z",
      data:{usage:{apiCallId:String(i),model:"fixture",inputTokens:2,outputTokens:1,...extra}}
    }));
    await fs.writeFile(path.join(dir,"events.jsonl"),[...events,events[0]].join("\n"));
    const data = await collect(root, runner, t);
    assert.equal(data.rows.length,billing.length);
    assert.deepEqual(data.rows.map(r=>[r.totalNanoAiu,r.aiCreditsStatus]),[
      [1234567890,"complete"],[0,"complete"],[50,"partial"],[25,"complete"],
      ...Array.from({length:9},()=>[null,"unavailable"])
    ]);
    assert.equal(data.stats.invalidCredits,6);
    const result = report(data.rows,7,"","",true);
    assert.deepEqual([result.total.totalNanoAiu,result.total.creditCalls,result.total.completeCreditCalls,result.total.aiCreditsStatus],
      [1234567965,4,3,"partial"]);
    assert.equal(result.total.tokens,billing.length*3);
  });

  runnerTest("groups filtered chats and attributes only explicitly linked calls, even with multiple skills per turn", async t => {
    const dir = await history(t);
    const timestamp="2026-10-24T11:25:00Z";
    const ev=(type,data,agentId)=>JSON.stringify({type,data,agentId,timestamp});
    const events=[
      ev("subagent.started",{agentName:"reviewer",toolCallId:"parent"},"instance"),
      ev("skill.invoked",{name:"commit",interactionId:"turn",content:"PRIVATE_TEXT"},"instance"),
      ev("skill.invoked",{name:"second",interactionId:"turn"},"instance"),
      ev("skill.invoked",{name:"unrelated",interactionId:"turn"},"another-instance"),
      ev("session.usage_record",{usage:{apiCallId:"1",inputTokens:11,outputTokens:4,cacheReadTokens:5,cacheWriteTokens:0,reasoningTokens:2}}),
      ev("assistant.message",{apiCallId:"1",interactionId:"turn",parentToolCallId:"parent",content:"PRIVATE_TEXT"}),
      ev("session.usage_record",{usage:{apiCallId:"2",skillName:"commit",inputTokens:2,outputTokens:1}}),
      ev("session.usage_record",{usage:{apiCallId:"3",inputTokens:9}}),
      ev("tool.execution_start",{toolCallId:"run",toolName:"mcp__custom_tool",arguments:{secret:"PRIVATE_TEXT"}}),
      ev("tool.execution_complete",{toolCallId:"run",success:true})
    ];
    for(const [name,lines] of [["one",events],["two",[ev("session.usage_record",{usage:{inputTokens:50,outputTokens:0}})]]]) {
      await fs.mkdir(path.join(dir,name));
      await fs.writeFile(path.join(dir,name,"events.jsonl"),lines.join("\n"));
    }
    const data = await collect(dir, runner, t);
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE_|example project/);
    const r=report(data.rows,"2026-10","","",true);
    assert.equal(groupBy(r.rows,row=>row.session).size,2);
    assert.deepEqual([r.total.tokens,r.total.inputTokens,r.total.outputTokens,r.total.cacheReadTokens,r.total.cacheWriteTokens,r.total.reasoningTokens],[68,72,5,5,0,2]);
    assert.equal(r.total.tools,1);
    assert.equal(r.rows.find(row=>row.kind==="tool").tool,"mcp__custom_tool");
    assert.equal(r.rows.find(row=>row.inputTokens===11).agent,"reviewer");
    const ranked=skillMetrics(r.rows);
    assert.deepEqual(ranked.map(s=>[s.name,s.direct,s.linked,s.linkedCalls]),[["commit",3,15,1],["second",null,15,1],["unrelated",null,null,0]]);
    assert.deepEqual(ranked.map(s=>s.chatTokens),[18,18,18]);
    assert.equal(report(data.rows,"2026-11","","",true).total.sessions,0);
  });

  runnerTest("collects one display name and project per chat without copying full paths or prompts", async t => {
    const root = await history(t);
    const timestamp = "2026-11-15T12:20:00Z";
    async function chat(dir, yaml, context = {}) {
      const folder = path.join(root,dir);
      await fs.mkdir(folder);
      if (yaml) await fs.writeFile(path.join(folder, "workspace.yaml"), yaml);
      const events = [
        {type:"session.start",data:{context}},
        {type:"user.message",data:{content:"PRIVATE_PROMPT"}},
        {type:"session.usage_record",data:{usage:{model:dir,inputTokens:1,outputTokens:1}}}
      ];
      await fs.writeFile(path.join(folder,"events.jsonl"),events.map(e=>JSON.stringify({...e,timestamp})).join("\n"));
    }
    await chat("one", `name: 'Alice''s bug fix'\ngit_root: C:\\PRIVATE_PARENT\\Widget\ncwd: C:\\PRIVATE_PARENT\\Widget\\nested`);
    await chat("two", 'name: >-\n  Polish the\n  settings page\n', {gitRoot:"c:\\PRIVATE_PARENT\\widget\\"});
    await chat("three", null, {cwd:"C:\\different\\Widget"});
    await chat("four", 'name: "Review <changes>"', {repository:"acme/Widget",cwd:"C:\\another"});
    await chat("five", null);
    const data = await collect(root, runner, t);
    const meta = Object.fromEntries(data.rows.map(r=>[r.model,data.chats[r.session]]));
    assert.equal(Object.keys(data.chats).length,5);
    assert.equal(meta.one.title,"Alice's bug fix");
    assert.equal(meta.one.project,"Widget");
    assert.equal(meta.two.title,"Polish the settings page");
    assert.equal(meta.one.projectKey,meta.two.projectKey);
    assert.notEqual(meta.one.projectKey,meta.three.projectKey);
    assert.equal(meta.four.project,"acme/Widget");
    assert.equal(meta.four.title,"Review <changes>");
    assert.deepEqual(meta.five,{title:"Chat on 2026-11-15 at 12:20 UTC",project:"Unassigned project",projectKey:"unknown"});
    assert.doesNotMatch(JSON.stringify(data), /PRIVATE_PARENT|PRIVATE_PROMPT|C:\\\\/i);
  });
}

test("available runners produce equivalent snapshots for attribution, metadata, malformed logs and safe embedding", async t => {
  const root = await history(t);
  const event = (type, data, extra = {}) => JSON.stringify({ type, data, timestamp: "2026-11-20T14:00:00.123456+02:00", ...extra });
  const events = [
    event("session.start", { context: { cwd: "/private/parent/Folder/../Project/", repository: "not a slug" } }),
    event("session.title_changed", { title: "Inspect </script><script>PRIVATE_MARKER</script>" }),
    event("subagent.started", { agentName: "Reviewer", toolCallId: "parent", agentId: "Case" }),
    event("subagent.started", { agentType: "Other", toolCallId: "PARENT", agentId: "case" }),
    event("skill.invoked", { name: "audit", interactionId: "turn", agentId: "Case" }, { id: "skill" }),
    event("skill.invoked", { name: "second", interactionId: "turn", agentId: "Case" }),
    event("session.usage_record", { usage: { apiCallId: "A", model: "fixture", inputTokens: 10, outputTokens: 2, cacheReadTokens: 3, cacheWriteTokens: 0, reasoningTokens: 1, copilotUsage: { totalNanoAiu: 0 }, aiCreditsStatus: "partial" } }),
    event("assistant.message", { apiCallId: "A", parentToolCallId: "parent", interactionId: "turn", content: "PRIVATE_PROMPT" }),
    event("session.usage_record", { parentToolCallId: "PARENT", usage: { apiCallId: "a", model: "fixture", inputTokens: 4, outputTokens: 0, skillName: "audit", aiCreditsStatus: null } }),
    event("session.usage_record", { agentId: "unnamed", usage: { apiCallId: "missing", inputTokens: true, outputTokens: -1, copilotUsage: { totalNanoAiu: "3" } } }),
    event("tool.execution_start", { toolName: "functions.view", toolCallId: "Tool", parentToolCallId: "parent", arguments: { path: "PRIVATE_ARGUMENT" } }),
    event("tool.execution_complete", { toolCallId: "Tool", success: true }),
    event("tool.execution_complete", { toolCallId: "tool", toolName: "mcp__custom", success: false }),
    event("tool.execution_complete", { toolCallId: "tool", toolName: "mcp__custom", success: false }),
    event("session.usage_record", { usage: {} }, { timestamp: "not a date" }),
    event("session.usage_record", { usage: null }),
    "null", "[]", "NaN", "{incomplete"
  ];
  for (const [name, yaml, context] of [
    ["main", 'name: "bad JSON\nsummary: >-\n  Review the\n  changes\n', {}],
    ["other", 'name: "2026-11-20T12:00:00Z"\ngit_root: \\\\server\\share\\PRIVATE_PARENT\\..\\Project\\', {}],
    ["unicode", "name: 'Ren\u00e9e''s change'\nrepository: Acme/Widget", {}],
    ["empty", null, {}]
  ]) {
    const dir = path.join(root, name);
    await fs.mkdir(dir);
    if (yaml) await fs.writeFile(path.join(dir, "workspace.yaml"), yaml);
    await fs.writeFile(path.join(dir, "events.jsonl"), name === "main" ? events.join("\n") : name === "empty" ? "" :
      [event("session.start", { context }), event("session.usage_record", { usage: { inputTokens: 1, outputTokens: 0 } })].join("\n"));
  }
  await fs.symlink(path.join(root, "main"), path.join(root, "linked"), process.platform === "win32" ? "junction" : "dir");
  const expected = await require("./node/collect.js").collect(root);
  const stable = ({ generatedAt, ...data }) => ({ ...data, rows: data.rows.sort((a, b) => a.session.localeCompare(b.session)) });
  for (const runner of runners.filter(runner => runner.command)) {
    const actual = await collect(root, runner, t);
    assert.deepEqual(stable(actual), stable(expected), runner.name);
    assert.doesNotMatch(JSON.stringify(actual), /PRIVATE_PROMPT|PRIVATE_ARGUMENT|PRIVATE_PARENT|\/private\/parent/);
  }
});
