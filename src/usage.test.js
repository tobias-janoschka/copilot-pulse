"use strict";
const { test } = require("node:test");
const assert = require("node:assert/strict");
const { sample, validate, report, catalog, scope, modelMix, cliTotals } = require("./usage.js");

const localTimestamp = (year, month, day, hour = 12, minute = 0, second = 0) =>
  new Date(year, month - 1, day, hour, minute, second).toISOString();
const localLabel = timestamp => {
  const date = new Date(timestamp);
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}-${String(date.getDate()).padStart(2, "0")} ${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};
const row = { startedAt: localTimestamp(2026, 11, 20, 23, 59, 59), feature: "agent", title: "Test", model: "A", interactions: 4, minutes: 7, tokens: 9, outcomes: 3 };
test("local range and combined filters apply to totals, previous period, daily bins and feature outcomes", () => {
  const rows = validate([
    row, { ...row, startedAt: localTimestamp(2026, 11, 14) }, { ...row, startedAt: localTimestamp(2026, 11, 13, 23, 59, 59) },
    { ...row, startedAt: localTimestamp(2026, 11, 6, 23, 59, 59) }, { ...row, feature: "chat" }, { ...row, model: "B" }
  ]);
  const r = report(rows, 7, "agent", "A");
  assert.deepEqual(r.total, { sessions: 2, interactions: 8, minutes: 14, tokens: 18, outcomes: 6 });
  assert.equal(r.prior.sessions, 1);
  assert.deepEqual(r.trend.map(d => d.interactions), [4, 0, 0, 0, 0, 0, 4]);
  assert.equal(r.priorTrend[6].tokens, 9);
  assert.equal(r.mix.find(f => f.id === "agent").outcomes, 6);
  assert.equal(r.rows[0].startedAt, row.startedAt);
  assert.equal(report(rows, 7, "review", "A").total.sessions, 0);
});
test("filtered windows remain anchored to the latest unfiltered session", () => {
  const r = report(validate([row, { ...row, startedAt: "2026-12-01T10:00:00Z", feature: "chat" }]), 7, "agent", "");
  assert.equal(r.total.sessions, 0);
  assert.equal(r.prior.sessions, 1);
});
test("session filters scope both comparison periods without moving the date window", () => {
  const rows = validate([
    row,
    { ...row, startedAt: "2026-11-20T12:00:00Z", feature: "chat" },
    { ...row, startedAt: "2026-11-20T23:59:59Z" },
    { ...row, startedAt: "2026-12-01T10:00:00Z" }
  ]);
  const r = report(rows, 7, "", "", false, new Set(["2"]));
  assert.equal(r.total.sessions, 0);
  assert.equal(r.prior.sessions, 1);
  assert.equal(r.rows.length, 0);
  assert.equal(r.trend.reduce((n, d) => n + d.sessions, 0), 0);
  assert.equal(r.priorTrend.reduce((n, d) => n + d.sessions, 0), 1);
});
test("imports reject invalid dates, unknown features and inconsistent counts before replacing data", () => {
  for (const edit of [{ startedAt: "2026-02-31T12:00:00Z" }, { startedAt: "2026-11-20" }, { feature: "__proto__" }, { minutes: -1 }, { tokens: "9" }, { outcomes: 5 }, { model: " " }, { repository: 7 }, { repository: "x".repeat(161) }])
    assert.throws(() => validate([row, { ...row, ...edit }]), /Session 2: invalid/);
  assert.throws(() => validate([]), /1 to 20,000/);
  const oldImport = validate([row])[0];
  assert.equal(oldImport.repository, "");
  assert.equal(oldImport.session, "0");
  assert.equal(validate([{ ...row, repository: " acme/project " }])[0].repository, "acme/project");
});
test("catalog keeps duplicate project and chat labels distinct and resolves cascading scopes", () => {
  const rows = [
    { session: "a", startedAt: "2026-11-20T12:00:00Z" },
    { session: "b", startedAt: "2026-11-19T12:00:00Z" },
    { session: "c", startedAt: "2026-11-18T12:00:00Z" },
    { session: "d", startedAt: "2026-11-17T12:00:00Z" }
  ];
  const chats = {
    a: { project: "Widget", projectKey: "folder:first", title: "Same chat" },
    b: { project: "Widget", projectKey: "folder:second", title: "Same chat" },
    c: { project: "Widget", projectKey: "folder:first", title: "Same chat" }
  };
  const groups = catalog(rows, chats, true);
  assert.deepEqual(groups.map(g => g.label), ["Widget (1)", "Widget (2)", "Unassigned project"]);
  assert.ok(groups[0].chats[0].label.endsWith(`(${localLabel(rows[0].startedAt)})`));
  assert.ok(groups[0].chats[1].label.endsWith(`(${localLabel(rows[2].startedAt)})`));
  assert.equal(scope(groups, "", ""), null);
  assert.equal(scope(groups, "", "a").has("a"), true);
  assert.deepEqual([...scope(groups, "folder:first", "")].sort(), ["a", "c"]);
  assert.deepEqual([...scope(groups, "folder:first", "b")], []);
  assert.deepEqual([...scope(groups, "missing-project", "")], []);
});
test("CLI repo and chat filters compose with feature/model for totals, comparisons, trends and history", () => {
  const call = (session, day, tokens, model = "A") => ({
    session, startedAt: `2026-11-${day}T08:00:00Z`, feature: "requests", kind: "request",
    tokens, model, success: null
  });
  const rows = [call("a", 19, 9), call("a", 12, 4), call("a", 19, 300, "B"),
    { ...call("a", 19, null), feature: "reads", kind: "tool" }, call("b", 20, 7), call("c", 21, 100)];
  const groups = catalog(rows, {
    a: {projectKey:"repo:x", project:"X", title:"Review"}, b: {projectKey:"repo:x", project:"X", title:"Review"},
    c: {projectKey:"repo:y", project:"Y", title:"Review"}
  }, true);
  const result = (project, chat) => report(rows, 7, "requests", "A", true, scope(groups, project, chat));
  const repo = result("repo:x", "");
  assert.deepEqual([repo.total.sessions, repo.total.tokens, repo.prior.tokens], [2, 16, 4]);
  const chat = result("repo:x", "a");
  assert.deepEqual(chat, result("", "a"));
  assert.deepEqual([chat.total.tokens, chat.prior.tokens, chat.mix.find(f => f.id === "requests").tokens], [9, 4, 9]);
  assert.deepEqual(chat.trend.map(d => d.tokens), [0, 0, 0, 0, 9, 0, 0]);
  assert.deepEqual(chat.priorTrend.map(d => d.tokens), [0, 0, 0, 0, 4, 0, 0]);
  assert.deepEqual(chat.rows.map(r => r.session), ["a"]);
});
test("demo repository selection distinguishes a named project from missing metadata and same-title sessions", () => {
  const rows = validate([row, { ...row, repository: "Unassigned project" }, { ...row, repository: "team/api", tokens: 34 }]);
  const groups = catalog(rows);
  assert.deepEqual([...scope(groups, "unknown", "")], ["0"]);
  assert.deepEqual([...scope(groups, "repo:unassigned project", "")], ["1"]);
  assert.equal(report(rows, 7, "agent", "A", false, scope(groups, "repo:team/api", "2")).total.tokens, 34);
});
test("model token share ranks metered models, skips unmetered rows and folds a long tail into Other", () => {
  const call = (model, tokens) => ({ model, tokens, kind: "request" });
  const mix = modelMix([call("F", 20), call("B", 30), call("E", 20), call("B", 10), call("C", null), { model: "A", tokens: null, kind: "tool" }, call("D", 0), call("A", 20)], 2);
  assert.equal(mix.total, 100);
  assert.deepEqual(mix.models.map(m => [m.model, m.tokens, m.share]), [["B", 40, 0.4], ["A", 20, 0.2]]);
  assert.deepEqual([mix.other.tokens, mix.other.share, mix.other.models.map(m => m.model)], [40, 0.4, ["E", "F"]]);
  const single = modelMix([call("A", 3), call("B", 2), call("C", 1)], 2);
  assert.deepEqual([single.models.map(m => m.model), single.other], [["A", "B", "C"], null]);
  assert.deepEqual(modelMix([call("A", null)]), { total: 0, models: [], other: null });
});
test("model token share follows date, model, feature and repository/chat filters", () => {
  const call = (session, day, tokens, model) => ({ session, startedAt: `2026-11-${day}T08:00:00Z`, feature: "requests", kind: "request", tokens, model, success: null });
  const rows = [call("a", 20, 60, "A"), call("a", 20, 20, "B"), call("b", 19, 20, "B"), call("b", "05", 999, "C"),
    { ...call("a", 20, null, "A"), feature: "reads", kind: "tool" }];
  const groups = catalog(rows, { a: { projectKey: "repo:x", project: "X", title: "One" }, b: { projectKey: "repo:y", project: "Y", title: "Two" } }, true);
  const shares = (...args) => modelMix(report(rows, 7, ...args).rows).models.map(m => [m.model, m.tokens]);
  assert.deepEqual(shares("", "", true), [["A", 60], ["B", 40]]);
  assert.deepEqual(shares("", "B", true), [["B", 40]]);
  assert.deepEqual(shares("reads", "", true), []);
  assert.deepEqual(shares("", "", true, scope(groups, "repo:y", "")), [["B", 20]]);
  assert.deepEqual(shares("", "", true, scope(groups, "", "a")), [["A", 60], ["B", 20]]);
  assert.equal(modelMix(report(rows, 7, "", "", true).rows).total, report(rows, 7, "", "", true).total.tokens);
});
test("credit totals and model shares follow all filters, independently of token coverage", () => {
  const call = (session, day, model, totalNanoAiu, aiCreditsStatus = "complete") => ({
    session, startedAt:localTimestamp(2026,11,day), feature:"requests", kind:"request",
    model, tokens:null, success:null, totalNanoAiu, aiCreditsStatus
  });
  const rows = [
    call("a",20,"A",1200000000),call("a",20,"B",300000000,"partial"),call("a",20,"B",null,"unavailable"),
    call("b",19,"B",500000000),call("a",12,"A",200000000),call("a",20,"C",0),
    {...call("a",20,"A",999000000),feature:"reads",kind:"tool"}
  ];
  const groups = catalog(rows, {
    a:{projectKey:"repo:x",project:"X",title:"One"}, b:{projectKey:"repo:y",project:"Y",title:"Two"}
  },true);
  const result = (feature="", model="", sessions=null)=>report(rows,7,feature,model,true,sessions);
  const all = result();
  assert.deepEqual([all.total.totalNanoAiu,all.total.creditCalls,all.total.completeCreditCalls,all.total.aiCreditsStatus],
    [2000000000,4,3,"partial"]);
  assert.equal(all.total.metered,0);
  assert.equal(all.prior.totalNanoAiu,200000000);
  assert.equal(all.trend.at(-1).totalNanoAiu,1500000000);
  assert.equal(all.trend[0].totalNanoAiu,null);
  const mix = modelMix(all.rows,8,"totalNanoAiu");
  assert.deepEqual(mix.models.map(m=>[m.model,m.totalNanoAiu,m.share]),[["A",1200000000,0.6],["B",800000000,0.4]]);
  assert.equal(mix.total,all.total.totalNanoAiu);
  const scoped = result("","",scope(groups,"repo:x","a"));
  assert.equal(scoped.total.totalNanoAiu,1500000000);
  assert.equal(scoped.prior.totalNanoAiu,200000000);
  assert.equal(result("","A").total.aiCreditsStatus,"complete");
  assert.equal(result("requests","B").total.totalNanoAiu,800000000);
  assert.equal(result("reads").total.totalNanoAiu,null);
  const tail = modelMix([call("a",20,"A",9),call("a",20,"B",4),call("a",20,"C",2),call("a",20,"D",1)],2,"totalNanoAiu");
  assert.deepEqual([tail.other.totalNanoAiu,tail.other.share],[3,3/16]);
});
test("credit reporting distinguishes explicit zero, partial zero and unavailable readings", () => {
  const call = (totalNanoAiu,aiCreditsStatus) => ({kind:"request",feature:"requests",tokens:null,success:null,totalNanoAiu,aiCreditsStatus});
  const free = cliTotals([call(0,"complete")]);
  assert.deepEqual([free.totalNanoAiu,free.creditCalls,free.aiCreditsStatus],[0,1,"complete"]);
  assert.equal(cliTotals([call(0,"partial")]).aiCreditsStatus,"partial");
  const missing = cliTotals([call(0,"unavailable"),call(undefined),call(-1),call("9"),call(0.1),call(1,"unknown")]);
  assert.deepEqual([missing.totalNanoAiu,missing.creditCalls,missing.aiCreditsStatus],[null,0,"unavailable"]);
  assert.equal(cliTotals([call(0,"complete"),call(null)]).aiCreditsStatus,"partial");
  assert.equal(cliTotals([]).totalNanoAiu,null);
  assert.deepEqual(modelMix([call(0,"complete"),call(900,"unavailable")],8,"totalNanoAiu"),{total:0,models:[],other:null});
  assert.throws(()=>cliTotals([call(Number.MAX_SAFE_INTEGER),call(1)]),/integer range/);
});
test("sample data supports a full 30-day comparison and all feature categories", () => {
  const demo = sample();
  const r = report(validate(demo), 30, "", "");
  assert.ok(r.priorTrend.every(d => d.sessions > 0) && r.trend.every(d => d.sessions > 0));
  assert.ok(r.mix.every(f => f.sessions > 0));
  assert.equal(r.mix.reduce((n, f) => n + f.interactions, 0), r.total.interactions);
  assert.equal(new Set(demo.map(row => row.session)).size, demo.length);
  assert.ok(new Set(demo.map(row => row.repository)).size > 1);
});
test("Today selects the current local day and compares it with yesterday", () => {
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const atDay = offset => {
    const date = new Date(today);
    date.setDate(date.getDate() + offset);
    date.setHours(12);
    return date.toISOString();
  };
  const r = report(validate([
    { ...row, startedAt: atDay(-1) },
    { ...row, startedAt: atDay(0) },
    { ...row, startedAt: atDay(1) }
  ]), "today", "", "");
  assert.equal(r.start, today.getTime());
  assert.equal(r.end, today.getTime());
  assert.equal(r.total.sessions, 1);
  assert.equal(r.prior.sessions, 1);
  assert.equal(r.trend.length, 1);
  assert.equal(r.priorTrend.length, 1);
  const emptyToday = report(validate([{ ...row, startedAt: atDay(-1) }]), "today", "", "");
  assert.equal(emptyToday.start, today.getTime());
  assert.equal(emptyToday.total.sessions, 0);
  assert.equal(emptyToday.prior.sessions, 1);
});
test("local calendar month boundaries and bins account for DST changes", () => {
  const previousTZ = process.env.TZ;
  process.env.TZ = "America/New_York";
  try {
    const rows = validate([
      { ...row, startedAt: "2026-03-08T06:30:00Z" },
      { ...row, startedAt: "2026-03-08T07:30:00Z" }
    ]);
    const r = report(rows, "2026-03", "", "");
    assert.equal(r.start, new Date(2026, 2, 1).getTime());
    assert.equal(r.end, new Date(2026, 2, 31).getTime());
    assert.equal((r.end - r.start) / 3600000, 30 * 24 - 1);
    assert.equal(r.trend.length, 31);
    assert.equal(r.trend[7].sessions, 2);
  } finally {
    if (previousTZ === undefined) delete process.env.TZ;
    else process.env.TZ = previousTZ;
  }
});
