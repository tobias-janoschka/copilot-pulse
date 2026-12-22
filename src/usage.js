"use strict";

const Usage = (() => {
  const DAY = 86400000;
  const localDay = time => {
    const date = new Date(time);
    return Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()) / DAY;
  };
  const localMidnight = day => {
    const date = new Date(day * DAY);
    return new Date(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()).getTime();
  };
  const addLocalDays = (time, days) => {
    const date = new Date(time);
    date.setDate(date.getDate() + days);
    return date.getTime();
  };
  const localDate = time => {
    const date = new Date(time);
    return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")}`;
  };
  const localTime = time => {
    const date = new Date(time);
    return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
  };
  const features = {
    completions: { name: "Code completions", color: "#8156d8", icon: "code", outcome: "Suggestions accepted", description: "Inline suggestions accepted out of suggestions shown." },
    chat: { name: "Copilot Chat", color: "#31988e", icon: "chat", outcome: "Responses copied", description: "Chat responses copied out of responses received." },
    agent: { name: "Agent mode", color: "#5791cf", icon: "spark", outcome: "Tasks completed", description: "Agent tasks completed out of tasks started." },
    review: { name: "Code review", color: "#db9952", icon: "review", outcome: "Findings applied", description: "Review findings applied out of findings received." }
  };
  const titles = [
    ["Refine form validation", "Complete request handlers", "Add unit test cases"],
    ["Explain a query plan", "Compare caching strategies", "Discuss component state"],
    ["Build a settings panel", "Update the test suite", "Refactor a data adapter"],
    ["Review a pull request", "Check API changes", "Review test coverage"]
  ];
  const cliFeatures = Object.fromEntries([
    ["requests", "Model requests", "#8156d8", "chat"], ["reads", "Workspace reads", "#31988e", "list"],
    ["edits", "File edits", "#5791cf", "code"], ["commands", "Shell commands", "#b88042", "bolt"],
    ["agents", "Agent tools", "#a765aa", "layers"], ["other", "Other tools", "#747c8a", "grid"],
    ["skills", "Skill loads", "#98763a", "layers"], ["research", "Research", "#5572a8", "search"],
    ["browser", "Browser tools", "#508566", "grid"]
  ].map(([id, name, color, icon]) => [id, { name, color, icon }]));

  function sample() {
    const rows = [];
    let seed = 8543;
    const random = n => ((seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0) / 4294967296 * n) | 0;
    const repositories = ["acme/copilot-pulse", "acme/sample-api", "contoso/design-system"];
    for (let d = 0; d < 60; d++) {
      const date = Date.UTC(2026, 8, 22 + d);
      const weekend = [0, 6].includes(new Date(date).getUTCDay());
      const count = (weekend ? 2 : 5) + random(5);
      for (let i = 0; i < count; i++) {
        const k = random(10);
        const f = k < 4 ? 0 : k < 7 ? 1 : k < 9 ? 2 : 3;
        const interactions = 3 + random([34, 24, 18, 12][f]);
        rows.push({
          startedAt: new Date(date + ((8 + i) * 60 + random(48)) * 60000).toISOString(),
          title: titles[f][random(3)], feature: Object.keys(features)[f],
          model: ["GPT-4.1", "GPT-5 mini", "Claude Sonnet 4.5"][f === 0 ? 0 : random(3)],
          interactions, tokens: interactions * (140 + random(640)), minutes: 4 + random(36),
          session: String(rows.length), repository: repositories[(d + i) % repositories.length],
          outcomes: Math.floor(interactions * (0.4 + random(59) / 100))
        });
      }
    }
    return rows;
  }

  function validate(data) {
    if (!Array.isArray(data) || !data.length || data.length > 20000)
      throw new Error("Provide a JSON array containing 1 to 20,000 sessions.");
    return data.map((r, i) => {
      const fail = field => { throw new Error(`Session ${i + 1}: invalid ${field}. See the example JSON for the expected format.`); };
      if (!r || typeof r !== "object" || Array.isArray(r)) fail("record");
      if (typeof r.startedAt !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(r.startedAt)) fail("startedAt (use UTC)");
      const time = Date.parse(r.startedAt);
      if (!Number.isFinite(time) || new Date(time).toISOString() !== r.startedAt.replace(/(?<=:\d\d)Z$/, ".000Z")) fail("startedAt");
      if (typeof r.feature !== "string" || !Object.hasOwn(features, r.feature)) fail("feature");
      for (const field of ["title", "model"])
        if (typeof r[field] !== "string" || !r[field].trim() || r[field].length > 160) fail(field);
      for (const field of ["interactions", "tokens", "minutes", "outcomes"])
        if (!Number.isInteger(r[field]) || r[field] < 0 || r[field] > 1000000000) fail(field);
      if (r.repository !== undefined && (typeof r.repository !== "string" || r.repository.length > 160)) fail("repository");
      if (r.outcomes > r.interactions) fail("outcomes (cannot exceed interactions)");
      return { startedAt: new Date(time).toISOString(), title: r.title.trim(), feature: r.feature, model: r.model.trim(),
        interactions: r.interactions, tokens: r.tokens, minutes: r.minutes, outcomes: r.outcomes,
        repository: typeof r.repository === "string" ? r.repository.trim() : "", session: String(i) };
    });
  }

  function aggregate(rows) {
    return rows.reduce((a, r) => ({
      sessions: a.sessions + 1, interactions: a.interactions + r.interactions,
      tokens: a.tokens + r.tokens, minutes: a.minutes + r.minutes, outcomes: a.outcomes + r.outcomes
    }), { sessions: 0, interactions: 0, tokens: 0, minutes: 0, outcomes: 0 });
  }

  const tokenFields = {
    inputTokens: "Input", outputTokens: "Output", cacheReadTokens: "Cache read",
    cacheWriteTokens: "Cache write", reasoningTokens: "Reasoning"
  };
  function creditAmount(row) {
    return row.kind === "request" && [undefined, "complete", "partial"].includes(row.aiCreditsStatus) &&
      Number.isSafeInteger(row.totalNanoAiu) && row.totalNanoAiu >= 0 ? row.totalNanoAiu : null;
  }
  function cliTotals(rows) {
    let tokens = 0, tools = 0, metered = 0, known = 0, succeeded = 0;
    let totalNanoAiu = null, creditCalls = 0, completeCreditCalls = 0;
    const breakdown = Object.fromEntries(Object.keys(tokenFields).map(k => [k, null]));
    let requests = 0;
    const sessions = new Set();
    for (const r of rows) {
      sessions.add(r.session);
      if (r.tokens !== null) { tokens += r.tokens; metered++; }
      if (r.feature === "requests") {
        requests++;
        const amount = creditAmount(r);
        if (amount !== null) {
          totalNanoAiu = (totalNanoAiu ?? 0) + amount;
          if (!Number.isSafeInteger(totalNanoAiu)) throw new Error("Recorded AI credit total exceeds the supported integer range.");
          creditCalls++;
          if (r.aiCreditsStatus !== "partial") completeCreditCalls++;
        }
        for (const k of Object.keys(breakdown)) if (Number.isSafeInteger(r[k])) breakdown[k] = (breakdown[k] ?? 0) + r[k];
      } else if (r.kind === "tool" || !r.kind) tools++;
      if (r.success !== null) { known++; if (r.success) succeeded++; }
    }
    const aiCreditsStatus = !creditCalls ? "unavailable" : completeCreditCalls === requests ? "complete" : "partial";
    return { sessions: sessions.size, interactions: rows.length, tokens, tools, metered, known, succeeded, requests,
      totalNanoAiu, creditCalls, completeCreditCalls, aiCreditsStatus, ...breakdown };
  }
  function groupBy(rows, key) {
    const groups = new Map();
    for (const row of rows) {
      const name = key(row);
      if (!groups.has(name)) groups.set(name, []);
      groups.get(name).push(row);
    }
    return groups;
  }
  function catalog(rows, chats = {}, cli = false) {
    const projects = new Map();
    for (const row of rows) {
      const id = String(row.session);
      const meta = cli ? chats[id] : null;
      const project = cli ? meta?.project || "Unassigned project" : row.repository || "Unassigned project";
      const key = cli ? meta?.projectKey || "unknown" : row.repository ? `repo:${row.repository.toLowerCase()}` : "unknown";
      if (!projects.has(key)) projects.set(key, { key, label: project, latest: row.startedAt, chats: new Map() });
      const group = projects.get(key);
      if (row.startedAt > group.latest) group.latest = row.startedAt;
      if (!group.chats.has(id)) {
        group.chats.set(id, { id, title: cli ? meta?.title || "" : row.title, first: row.startedAt, latest: row.startedAt });
      }
      const chat = group.chats.get(id);
      if (row.startedAt < chat.first) chat.first = row.startedAt;
      if (row.startedAt > chat.latest) chat.latest = row.startedAt;
    }
    const ordered = [...projects.values()].sort((a, b) => b.latest.localeCompare(a.latest) || a.label.localeCompare(b.label));
    const labelCounts = new Map();
    for (const group of ordered) labelCounts.set(group.label, (labelCounts.get(group.label) || 0) + 1);
    const labelSeen = new Map();
    for (const group of ordered) {
      if (labelCounts.get(group.label) > 1) {
        const index = (labelSeen.get(group.label) || 0) + 1;
        labelSeen.set(group.label, index);
        group.label = `${group.label} (${index})`;
      }
      const chatsInProject = [...group.chats.values()].sort((a, b) => b.latest.localeCompare(a.latest) || a.title.localeCompare(b.title));
      for (const chat of chatsInProject) if (!chat.title) chat.title = `Chat on ${localDate(chat.first)} at ${localTime(chat.first)}`;
      const titleCounts = new Map();
      for (const chat of chatsInProject) titleCounts.set(chat.title, (titleCounts.get(chat.title) || 0) + 1);
      const titleSeen = new Map();
      group.chats = chatsInProject.map(chat => {
        if (titleCounts.get(chat.title) > 1) {
          const timestamp = `${localDate(chat.latest)} ${localTime(chat.latest)}`;
          const datedTitle = `${chat.title} (${timestamp})`;
          const index = (titleSeen.get(datedTitle) || 0) + 1;
          titleSeen.set(datedTitle, index);
          return { ...chat, label: `${chat.title} (${timestamp}${index > 1 ? `, ${index}` : ""})` };
        }
        return { ...chat, label: chat.title };
      });
    }
    return ordered;
  }
  function scope(groups, project, session) {
    if (!project && !session) return null;
    const projectGroup = groups.find(group => group.key === project);
    const projectSessions = project ? new Set(projectGroup?.chats.map(chat => chat.id) || []) : null;
    if (session) return new Set(projectSessions && !projectSessions.has(session) ? [] : [session]);
    return projectSessions;
  }
  function skillMetrics(rows) {
    const groups = new Map(), chatTokens = new Map();
    for (const r of rows) {
      if (r.kind === "request" && r.tokens !== null) chatTokens.set(r.session,(chatTokens.get(r.session) ?? 0) + r.tokens);
      for (const name of new Set([r.skill, ...(r.turnSkills || [])].filter(Boolean))) {
        if (!groups.has(name)) groups.set(name, {name, loads:0, sessions:new Set(), direct:null, linked:null, linkedCalls:0});
        const g = groups.get(name);
        g.sessions.add(r.session);
        if (r.kind === "skill") g.loads++;
        if (r.kind === "request") {
          if (r.skill === name && r.tokens !== null) g.direct = (g.direct ?? 0) + r.tokens;
          if (r.turnSkills?.includes(name)) {
            g.linkedCalls++;
            if (r.tokens !== null) g.linked = (g.linked ?? 0) + r.tokens;
          }
        }
      }
    }
    for (const g of groups.values()) {
      g.chatTokens = null;
      for (const session of g.sessions) if (chatTokens.has(session)) g.chatTokens = (g.chatTokens ?? 0) + chatTokens.get(session);
    }
    return [...groups.values()].sort((a,b) => b.loads - a.loads || a.name.localeCompare(b.name));
  }
  function modelMix(rows, limit = 8, metric = "tokens") {
    const totals = new Map();
    let total = 0;
    for (const r of rows) {
      const value = metric === "totalNanoAiu" ? creditAmount(r) : r.tokens;
      if (!Number.isSafeInteger(value) || value <= 0) continue;
      totals.set(r.model, (totals.get(r.model) ?? 0) + value);
      total += value;
    }
    const ranked = [...totals].map(([model, value]) => ({ model, [metric]: value, share: value / total }))
      .sort((a, b) => b[metric] - a[metric] || a.model.localeCompare(b.model));
    // A single leftover model is listed directly rather than hidden behind "Other".
    const shown = ranked.length > limit + 1 ? limit : ranked.length;
    const rest = ranked.slice(shown);
    const otherTokens = rest.reduce((n, m) => n + m[metric], 0);
    return { total, models: ranked.slice(0, shown),
      other: rest.length ? { [metric]: otherTokens, share: otherTokens / total, models: rest } : null };
  }
  function report(rows, period, feature, model, cli = false, sessions = null) {
    let days = Number(period), endDay;
    if (typeof period === "string" && /^\d{4}-\d{2}$/.test(period)) {
      const first = new Date(`${period}-01T00:00:00`);
      const last = new Date(first.getFullYear(), first.getMonth() + 1, 0);
      endDay = localDay(last.getTime());
      days = last.getDate();
    } else if (period === "today") {
      endDay = localDay(Date.now());
      days = 1;
    } else {
      endDay = rows.reduce((last, r) => Math.max(last, localDay(Date.parse(r.startedAt))), -Infinity);
    }
    const startDay = endDay - days + 1;
    const start = localMidnight(startDay), end = localMidnight(endDay);
    const summarize = cli ? cliTotals : aggregate;
    const bins = Array.from({ length: 2 * days }, () => []);
    for (const r of rows) {
      if ((feature && feature !== r.feature) || (model && model !== r.model) || (sessions && !sessions.has(String(r.session)))) continue;
      const index = localDay(Date.parse(r.startedAt)) - startDay;
      if (index < -days || index >= days) continue;
      bins[index + days].push(r);
    }
    const current = bins.slice(days).flat(), previous = bins.slice(0, days).flat();
    current.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
    const mix = Object.entries(cli ? cliFeatures : features).map(([id, meta]) => ({ id, ...meta, ...summarize(current.filter(r => r.feature === id)) }));
    return { start, end, rows: current, total: summarize(current), prior: summarize(previous),
      trend: bins.slice(days).map(summarize), priorTrend: bins.slice(0, days).map(summarize), mix };
  }
  return { DAY, addLocalDays, features, cliFeatures, sample, validate, report, cliTotals, tokenFields, groupBy, catalog, scope, skillMetrics, modelMix };
})();

if (typeof module !== "undefined" && module.exports) module.exports = Usage;
