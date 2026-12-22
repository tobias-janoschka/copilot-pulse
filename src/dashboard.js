"use strict";
(() => {
  const $ = id => document.getElementById(id);
  const paths = {
    pulse: "M2 13h5l3-9 4.5 16L18 10l2 3h2", signal: "M4 19v-5m5 5V9m5 10V4m5 15v-8",
    grid: "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z",
    layers: "m3 8 9-5 9 5-9 5z M3 12l9 5 9-5 M3 16l9 5 9-5",
    list: "M8 6h13M8 12h13M8 18h13 M3 6h.1M3 12h.1M3 18h.1",
    calendar: "M4 5h16v16H4z M4 10h16 M8 3v4m8-4v4", chevron: "m7 10 5 5 5-5",
    filter: "M3 7h8m4 0h6M3 17h3m4 0h11 M11 4v6M7 14v6",
    database: "M4 6c0-5 16-5 16 0s-16 5-16 0z M4 6v12c0 5 16 5 16 0V6 M4 12c0 5 16 5 16 0",
    bolt: "m13 2-9 12h7l-1 8 10-13h-8z", sessions: "M3 4h15v12H9l-5 4v-4H3z M20 8h1v13l-4-3h-5",
    tokens: "m3 7 9-5 9 5v10l-9 5-9-5z M3 7l9 5 9-5m-9 5v10",
    clock: "M21 12a9 9 0 1 1-18 0 9 9 0 1 1 18 0z M12 6v6l4 2",
    code: "m8 7-5 5 5 5m8-10 5 5-5 5m-3-13-3 16", chat: "M3 4h18v13H9l-6 4z M7 9h10M7 12h6",
    spark: "m12 3 2.4 6.6L21 12l-6.6 2.4L12 21l-2.4-6.6L3 12l6.6-2.4z",
    review: "M15 3H5v18h14V7z M14 3v5h5 M8 14l2 2 5-5",
    shield: "m12 2 8 4v6c0 5-4 8-8 10-4-2-8-5-8-10V6z M8 12l3 3 5-6",
    x: "M6 6l12 12M18 6 6 18", arrow: "M4 12h15m-5-5 5 5-5 5",
    up: "M5 16l6-6 4 3 5-8m-6 0h6v6", down: "m5 8 6 6 4-3 5 8m-6 0h6v-6",
    search: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0z M15 15l6 6"
  };
  const icon = key => `<svg class="icon" aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="${paths[key]}"/></svg>`;
  document.querySelectorAll("[data-icon]").forEach(el => { el.innerHTML = icon(el.dataset.icon); });
  const esc = text => String(text).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const fmt = new Intl.NumberFormat("en-US");
  const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
  const date = (time, year = false) => new Date(time).toLocaleDateString("en-US", { month: "short", day: "numeric", ...(year ? { year: "numeric" } : {}) });
  const clock = (timestamp, seconds = false) => new Date(timestamp).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", ...(seconds ? { second: "2-digit" } : {}) });
  const duration = m => `${m >= 60 ? `${fmt.format(Math.floor(m / 60))}h ` : ""}${m % 60}m`;
  const meta = {
    overview: ["Usage overview", "Your Copilot activity, trends, and feature breakdown."],
    features: ["Feature insights", "See how you use each feature and what happens next."],
    activity: ["Activity log", "Explore individual sessions behind your usage totals."]
  };
  const snapshot = $("snapshot") ? JSON.parse($("snapshot").textContent) : null;
  const features = snapshot ? Usage.cliFeatures : Usage.features;
  const noun = snapshot ? "events" : "interactions";
  const entries = snapshot ? "events" : "sessions";
  const cards = snapshot ? [
    ["interactions", "Recorded events", "bolt", "violet"], ["sessions", "Distinct sessions", "sessions", "teal"],
    ["tokens", "Input + output tokens", "tokens", "blue"], ["tools", "Finished tool runs", "code", "amber"]
  ] : [
    ["interactions", "Total interactions", "bolt", "violet"], ["sessions", "Sessions", "sessions", "teal"],
    ["tokens", "Input + output tokens", "tokens", "blue"], ["minutes", "Active time", "clock", "amber"]
  ];
  const sample = snapshot ? [] : Usage.sample();
  let rows = snapshot ? snapshot.rows.filter(r => r.source !== "ide") : sample;
  let source = "", report, view, metric = "interactions", page = 0, search = "", hoverDay = 0;
  const pageSize = 10;
  let chatGroups = new Map(), pickerCatalog = [], selectedChat = null, eventPage = 0;
  const numeric = n => Number.isFinite(n) ? fmt.format(n) : "—";
  const creditFormat = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
  const credits = n => !Number.isFinite(n) ? "—" : n > 0 && n < 1e9 ? "<1" : creditFormat.format(n / 1e9);
  const creditAxisLabel = n => n > 0 && n < 1 ? "<1" : creditFormat.format(n);
  const metricNames = { interactions: snapshot ? "Events" : "Interactions", tokens: "Input + output tokens", ...Usage.tokenFields,
    ...(snapshot ? { totalNanoAiu: "AI credits" } : {}) };
  function creditCoverage(t) {
    return `${numeric(t.creditCalls)} of ${numeric(t.requests)} model calls report credits; ${numeric(t.completeCreditCalls)} have complete credit reporting.`;
  }
  function creditCell(t) {
    const amount = t.totalNanoAiu === null ? "Not reported." : `${credits(t.totalNanoAiu)} AI credits.`;
    return `<span title="${amount} ${creditCoverage(t)}">${esc(credits(t.totalNanoAiu))}${t.aiCreditsStatus === "partial" ? " (partial)" : ""}</span>`;
  }

  // Previously generated personal reports load this script but lack the new filter markup.
  if (snapshot && !$("repository")) {
    for (const [id, label] of [["repository", "Repository"], ["session", "Chat session"]]) {
      const wrapper = $("model").closest("label").cloneNode(true);
      const select = wrapper.querySelector("select");
      select.id = id;
      select.setAttribute("aria-label", label);
      $("reset").before(wrapper);
    }
  }

  function setOptions() {
    $("feature").replaceChildren(new Option("All features", ""), ...Object.entries(features).map(([id, f]) => new Option(f.name, id)));
    $("model").replaceChildren(new Option("All models", ""), ...[...new Set(rows.map(r => r.model))].sort().map(m => new Option(m, m)));
    pickerCatalog = Usage.catalog(rows, snapshot?.chats || {}, Boolean(snapshot));
    $("repository").replaceChildren(new Option("All repositories", ""), ...pickerCatalog.map(g => new Option(g.label, g.key)));
  }
  function setSessionOptions(selected = $("session").value) {
    const groups = pickerCatalog.filter(g => !$("repository").value || g.key === $("repository").value);
    const options = [new Option("All chat sessions", "")];
    for (const group of groups) {
      const optgroup = document.createElement("optgroup");
      optgroup.label = group.label;
      for (const chat of group.chats) optgroup.append(new Option(chat.label, chat.id));
      options.push(optgroup);
    }
    $("session").replaceChildren(...options);
    if (groups.some(g => g.chats.some(chat => chat.id === selected))) $("session").value = selected;
  }
  function reset() {
    $("range").value = "14"; $("model").value = ""; $("feature").value = "";
    $("repository").value = ""; setSessionOptions("");
    page = 0; search = "";
  }
  function sparkline(values) {
    const max = Math.max(1, ...values), points = values.map((v, i) => `${i * 64 / Math.max(1, values.length - 1)},${23 - 20 * v / max}`).join(" ");
    return `<svg class="sparkline" viewBox="-1 0 66 26" aria-hidden="true"><polygon points="0,26 ${points} 64,26" fill="currentColor" opacity=".09"/><polyline points="${points}" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linejoin="round"/></svg>`;
  }
  function kpis() {
    return `<section class="kpis" aria-label="Usage totals">${cards.map(([key, label, glyph, color]) => {
      const value = report.total[key], prev = report.prior[key];
      const missing = snapshot && key === "tokens" && !report.total.metered;
      const change = !missing && prev ? Math.round((value - prev) / prev * 100) : null;
      const display = key === "minutes" ? duration(value) : key === "tokens" ? compact.format(value) : fmt.format(value);
      const delta = change === null ? "No baseline" : `${change > 0 ? "+" : ""}${fmt.format(change)}%`;
      return `<article class="card kpi ${color}"><h2><span class="tile-icon">${icon(glyph)}</span>${label}</h2>
        <div class="value-row"><strong title="${missing ? "No metered requests" : fmt.format(value)}${key === "minutes" ? " minutes" : ""}">${missing ? "&mdash;" : display}</strong>${sparkline(report.trend.map(r => r[key]))}</div>
        ${snapshot && key === "tokens" ? `<p class="subtle">${creditCell(report.total)} AI credits</p>` : ""}
        <div class="comparison"><span class="delta ${change > 0 ? "positive" : "neutral"}">${change ? icon(change > 0 ? "up" : "down") : ""}${delta}</span> vs. previous period</div></article>`;
    }).join("")}</section>`;
  }
  function chart() {
    const values = report.trend.map(dailyValue), prior = report.priorTrend.map(dailyValue);
    const creditMetric = metric === "totalNanoAiu";
    const raw = Math.max(creditMetric ? 0.000004 : 4, ...values, ...prior) / 4;
    const unit = 10 ** Math.floor(Math.log10(raw));
    const step = [1, 2, 2.5, 5, 10].find(v => v * unit >= raw) * unit;
    const max = step * 4, n = values.length, intervals = Math.max(1, n - 1);
    function lines(series) {
      const runs = [];
      series.forEach((v, i) => {
        if (v === null) return;
        const x = 1000 * i / intervals, y = 200 - 200 * v / max;
        if (!i || series[i-1] === null) { runs.push({d:`M${x} ${y}`, first:x,last:x}); return; }
        const mid = x - 500 / intervals, lastY = 200 - 200 * series[i - 1] / max;
        const run=runs.at(-1); run.d+=` C${mid} ${lastY},${mid} ${y},${x} ${y}`; run.last=x;
      });
      return runs;
    }
    const currentRuns = lines(values);
    const metricName = metricNames[metric];
    const hasData = !snapshot || metric === "interactions" || (metric === "tokens" ? report.total.metered > 0 : report.total[metric] !== null);
    const dates = Array.from({ length: 5 }, (_, i) => date(Usage.addLocalDays(report.start, Math.round((n - 1) * i / 4))));
    return `<section class="card chart-card"><div class="panel-head"><div><div class="kicker">ACTIVITY</div><h2>Usage trend</h2></div>
      ${snapshot ? `<label class="select"><select id="chart-metric" aria-label="Chart metric">${Object.entries(metricNames).map(([k,v])=>`<option value="${k}" ${k === metric ? "selected" : ""}>${v}</option>`).join("")}</select><span data-icon="chevron">${icon("chevron")}</span></label>` : `<div class="segmented" aria-label="Chart metric">${["interactions", "tokens"].map(k => `<button data-metric="${k}" aria-pressed="${metric === k}">${metricNames[k]}</button>`).join("")}</div>`}</div>
      <p class="panel-description">${metricName} per local calendar day, compared with the previous period.</p>
      ${creditMetric ? `<p class="subtle">${creditCoverage(report.total)}${report.total.aiCreditsStatus === "partial" || report.prior.aiCreditsStatus === "partial" ? " Partial periods show reported subtotals, not full spend." : ""} Unreported calls are not treated as free.</p>` : ""}
      ${hasData ? `<div class="chart-body"><div class="y-axis">${[4, 3, 2, 1, 0].map(v => `<span>${creditMetric ? esc(creditAxisLabel(v * step)) : compact.format(v * step)}</span>`).join("")}</div>
      <div class="plot" id="plot" tabindex="0" role="group" aria-label="Daily ${metricName}. Use left and right arrow keys to inspect values.">
      <svg viewBox="0 0 1000 200" preserveAspectRatio="none" aria-hidden="true">
        <defs><linearGradient id="area" x1="0" x2="0" y1="0" y2="1"><stop offset="0%" stop-color="#aa83ec" stop-opacity=".35"/><stop offset="100%" stop-color="#b797ee" stop-opacity=".035"/></linearGradient></defs>
        ${[0, 50, 100, 150, 200].map(y => `<path d="M0 ${y}H1000" class="grid-line"/>`).join("")}
        ${currentRuns.map(r=>`<path d="${r.d} V200 H${r.first} Z" fill="url(#area)"/>`).join("")}
        <path d="${lines(prior).map(r=>r.d).join(" ")}" class="prior-line"/><path d="${currentRuns.map(r=>r.d+(r.first===r.last?" h0.1":"")).join(" ")}" class="current-line"/>
      </svg><div id="chart-tip" class="chart-tip" role="status" hidden></div></div>
      <div class="x-axis">${dates.map(d => `<span>${d}</span>`).join("")}</div></div>
      <div class="legend"><span><i></i>This period</span><span><i class="dashed"></i>Previous period</span></div>` : `<div class="empty"><strong>No reported ${metricName.toLowerCase()} for this selection</strong><span>Try another period or select Events.</span></div>`}</section>`;
  }
  function mixPanel() {
    const total = report.total.interactions;
    let start = 0;
    const stops = report.mix.filter(f => f.interactions > 0).map(f => {
      const s = start; start += f.interactions / total * 100;
      return `${f.color} ${s}% ${start}%`;
    });
    return `<section class="card mix-card"><div class="kicker">DISTRIBUTION</div><h2>Feature mix</h2>
      <div class="mix-body"><div class="donut" style="background:${total ? `conic-gradient(${stops.join(",")})` : "#e9e7ed"}">
        <div><strong>${compact.format(total)}</strong><small>${noun}</small></div></div>
      <ul class="mix-list">${report.mix.map(f => `<li><span><i class="dot" style="--dot:${f.color}"></i>${f.name}</span><b>${total ? +(f.interactions / total * 100).toFixed(1) : 0}%</b></li>`).join("")}</ul></div></section>`;
  }
  function sharePct(share) {
    const p = share * 100;
    return p < 0.1 ? "<0.1%" : p > 99.9 && p < 100 ? ">99.9%" : `${+p.toFixed(1)}%`;
  }
  let otherModelsOpen = false, modelMetric = "tokens";
  function modelRow(name, value, share, lead = "") {
    const credit = modelMetric === "totalNanoAiu", label = credit ? "AI credits" : "input + output tokens";
    return `<span class="model-name" title="${esc(name)}">${lead}<span>${esc(name)}</span></span>
      <span class="model-bar" aria-hidden="true"><i style="width:${share * 100}%"></i></span>
      <span class="model-tokens" title="${credit ? credits(value) : fmt.format(value)} ${label}">${credit ? esc(credits(value)) : compact.format(value)}<span class="sr"> ${label},</span></span>
      <b class="model-share">${sharePct(share)}</b>`;
  }
  function modelPanel() {
    const credit = modelMetric === "totalNanoAiu", label = credit ? "AI credits" : "input + output tokens";
    const mix = Usage.modelMix(report.rows, 8, modelMetric), feature = $("feature").value;
    const rowsHtml = models => models.map(m => `<li class="model-row">${modelRow(m.model, m[modelMetric], m.share)}</li>`).join("");
    const note = credit ? `${creditCoverage(report.total)} Shares use reported charges only, not token-based estimates.${report.total.aiCreditsStatus === "partial" ? " Partial coverage: shares describe the reported subtotal, not all spend." : ""}` : snapshot
      ? `Summed over ${numeric(report.total.metered)} of ${numeric(report.total.requests)} model calls; calls missing input or output counts are excluded. Cached reads are included in input, and context reused across calls is counted on each call.`
      : `Summed across ${numeric(report.total.sessions)} matching sessions.`;
    const body = mix.total ? `<ol class="model-list" aria-label="Models ranked by ${label}">${rowsHtml(mix.models)}${mix.other
      ? `<li class="model-other"><details id="other-models" ${otherModelsOpen ? "open" : ""}><summary class="model-row">${modelRow(`Other models (${mix.other.models.length})`, mix.other[modelMetric], mix.other.share, icon("chevron"))}</summary>
        <ol class="model-list" aria-label="Other models">${rowsHtml(mix.other.models)}</ol></details></li>` : ""}</ol><p class="subtle">${note}</p>`
      : `<div class="empty"><strong>${credit && report.total.creditCalls ? "Reported AI credits are zero; no share to distribute" : `No ${credit ? "reported AI credits" : label} for this selection`}</strong><span>${snapshot && feature && feature !== "requests" ? "Tokens and credits are recorded on model calls only. Choose All features or Model requests." : "Try another period, model, repository or chat."}</span></div>${credit ? `<p class="subtle">${note}</p>` : ""}`;
    return `<section class="card model-mix${credit ? " credit-mix" : ""}"><div class="panel-head"><div><div class="kicker">DISTRIBUTION</div><h2>Model ${credit ? "credit" : "token"} share</h2></div>${snapshot ? `<div class="segmented" aria-label="Model distribution metric">${[["tokens","Tokens"],["totalNanoAiu","Credits"]].map(([key,title])=>`<button data-model-metric="${key}" aria-pressed="${modelMetric === key}">${title}</button>`).join("")}</div>` : ""}${mix.total ? `<span class="subtle">${credit ? esc(credits(mix.total)) : compact.format(mix.total)} ${label}</span>` : ""}</div>
      <p class="panel-description">Share of ${label} by model for the selected filters.</p>${body}</section>`;
  }
  function badge(id) {
    return `<span class="badge ${id}" ${snapshot ? `style="--tone:${features[id].color};--wash:#f6f4f9"` : ""}><i></i>${features[id].name}</span>`;
  }
  function cliFeature(f) {
    const request = f.id === "requests";
    const measured = request ? f.metered : f.known;
    return `<article class="card feature-panel"><div class="panel-head"><span class="tile-icon violet">${icon(f.icon)}</span><span class="subtle">${fmt.format(f.sessions)} distinct sessions</span></div>
      <h2>${f.name}</h2><p class="panel-description">${request ? "Input plus output tokens summed across model calls. Cached reads are included in input; context reused across calls is counted each time." : f.id === "skills" ? "Skill loads explicitly recorded by the CLI." : f.id === "agents" ? "Agent starts and agent-management tools." : "Finished tool runs grouped by their recorded tool name."}</p>
      <div class="feature-numbers"><div><small>${request ? "Input + output tokens" : "Successful runs"}</small><strong>${measured ? fmt.format(request ? f.tokens : f.succeeded) : "&mdash;"}</strong></div>
      <div><small>${request ? "Metered requests" : "Success rate"}</small><strong>${request ? `${f.metered}/${f.interactions}` : measured ? `${Math.round(100 * f.succeeded / measured)}%` : "&mdash;"}</strong></div></div>
      <p class="subtle">${request ? `${f.interactions - measured} without complete token counts` : `${measured - f.succeeded} failed &middot; ${f.tools - measured} tool outcomes unknown`}</p>
      ${request ? `<p class="subtle">${creditCell(f)} AI credits · ${creditCoverage(f)}</p>` : ""}
      <div class="panel-foot"><span>${fmt.format(f.interactions)} events</span><button class="text-button" data-drill="${f.id}">View chats ${icon("arrow")}</button></div></article>`;
  }
  function tokenStrip(totals) {
    return `<section class="card token-strip"><div class="kicker">TOKENS &amp; CREDITS</div><h2>Usage breakdown</h2>
      <dl class="token-values"><div><dt>AI credits</dt><dd>${creditCell(totals)}</dd></div>${Object.entries(Usage.tokenFields).map(([key,label])=>`<div><dt>${label}</dt><dd>${numeric(totals[key])}</dd></div>`).join("")}</dl>
      <p class="subtle">Input + output tokens are summed on ${numeric(totals.metered)} of ${numeric(totals.requests)} calls. Cached reads are included in input, so do not add them again. Reused prompt context is counted on each call. Cache writes and reasoning are shown separately, not added to the total. &mdash; means not reported.</p>
      <p class="subtle">${creditCoverage(totals)} AI credits come from recorded server charges, not token-price estimates. Partial values are reported subtotals. Local CLI history is not an account-wide billing statement or an additional-payment total.</p></section>`;
  }
  let insight = "Agents";
  function rankings(headers, cells, empty) {
    return cells.length ? `<div class="table-wrap"><table class="ranking"><thead><tr>${headers.map(s=>`<th>${s}</th>`).join("")}</tr></thead><tbody>${cells.map(row=>`<tr>${row.map(s=>`<td>${s}</td>`).join("")}</tr>`).join("")}</tbody></table></div>` : `<div class="empty">${empty}</div>`;
  }
  function namedButton(name) {
    return `<button class="session-link" data-find="${esc(name)}" title="Find matching chats">${esc(name)}</button>`;
  }
  function cliInsights() {
    let panel, note;
    if (insight === "Agents") {
      const groups = [...Usage.groupBy(report.rows, r=>r.agent || "Main / untagged")].map(([name,rs])=>[name,Usage.cliTotals(rs)]);
      groups.sort((a,b)=>b[1].tokens-a[1].tokens || b[1].interactions-a[1].interactions);
      note = "Input plus output is summed across model calls; cached reads are included in input, and reused context counts each time. Calls without an agent ID stay under Main / untagged. Select a name to find its chats.";
      note += " AI credits are server-reported charges; partial values are reported subtotals, not full spend.";
      panel = rankings(["Agent","Chats","Calls","Tool runs","Input","Output","Input + output","AI credits"],groups.map(([name,t])=>[namedButton(name),numeric(t.sessions),numeric(t.requests),numeric(t.tools),numeric(t.inputTokens),numeric(t.outputTokens),t.metered?numeric(t.tokens):"—",creditCell(t)]),"No agent activity matches these filters.");
    } else if (insight === "Skills") {
      note = "Direct tokens require a skill tag on the model call. Linked-turn tokens share an interaction and agent with the skill. Chat tokens include all matching calls in chats using that skill. The latter two columns overlap across skills: they are context, not skill cost. A dash means no metered link.";
      panel = rankings(["Skill","Loads","Chats","Direct tokens","Linked-turn tokens","Chat tokens (context)"],Usage.skillMetrics(report.rows).map(g=>[namedButton(g.name),numeric(g.loads),numeric(g.sessions.size),numeric(g.direct),numeric(g.linked),numeric(g.chatTokens)]),"No recorded skill loads or linked skill activity for this selection.");
    } else if (insight === "Tools") {
      note = "Counts reflect finished tool runs, not token costs. Select a tool to find the chats where it ran.";
      const groups = [...Usage.groupBy(report.rows.filter(r=>r.kind==="tool"), r=>r.tool || "Unnamed tool")].sort((a,b)=>b[1].length-a[1].length);
      panel = rankings(["Tool","Runs","Chats","Succeeded","Failed","Unknown"],groups.map(([name,rs])=>{const t=Usage.cliTotals(rs);return [namedButton(name),numeric(t.tools),numeric(t.sessions),numeric(t.succeeded),numeric(t.known-t.succeeded),numeric(t.tools-t.known)];}),"No completed tool runs for this selection.");
    } else {
      note = "Select a category to inspect the chats contributing to its totals.";
      panel = `<div class="features-grid">${report.mix.filter(f=>f.interactions).map(cliFeature).join("") || '<p class="empty">No matching activity.</p>'}</div>`;
    }
    return `<section class="card insight"><div class="panel-head"><div><div class="kicker">USAGE ATTRIBUTION</div><h2>${insight}</h2></div><div class="segmented">${["Agents","Skills","Tools","Categories"].map(name=>`<button data-insight="${name}" aria-pressed="${name===insight}">${name}</button>`).join("")}</div></div><p class="panel-description">${note}</p>${panel}</section>`;
  }
  const friendly = {powershell:"Ran PowerShell",bash:"Ran a shell command",view:"Read a file",rg:"Searched file contents",glob:"Found files",apply_patch:"Applied a patch",skill:"Requested a skill",task:"Delegated to an agent"};
  function action(r) {
    if (r.feature === "requests") return `Model call · ${r.model}`;
    if (r.kind === "skill") return `Loaded skill · ${r.skill}`;
    if (r.kind === "agent") return `Started agent · ${r.agent}`;
    const tool = r.tool?.replace(/^functions\./, "");
    return tool ? `${Object.hasOwn(friendly,tool) ? friendly[tool] : "Ran tool"} · ${r.tool}` : "Finished tool run · name not recorded";
  }
  function chatInfo(id) {
    if (snapshot.chats?.[id]) return snapshot.chats[id];
    const time = chatGroups.get(id).at(-1).startedAt;
    return { title: `Chat on ${date(time, true)} at ${clock(time)}`, project: "Unassigned project", projectKey: "unknown" };
  }
  function chatList(full) {
    const q = full ? search.trim().toLowerCase() : "";
    const groups = [...chatGroups].filter(([id,rs])=> {
      const {title, project} = chatInfo(id);
      return !q || `${title} ${project} ${id}`.toLowerCase().includes(q) || rs.some(r=>`${action(r)} ${r.model} ${r.agent} ${r.skill || ""} ${(r.turnSkills||[]).join(" ")} ${features[r.feature].name}`.toLowerCase().includes(q));
    });
    if (!groups.length) return `<div class="empty"><strong>No matching chats</strong><span>Try a different period, feature, model, repository, chat or search.</span>${emptyScopeHint()}<button class="text-button" data-clear>Clear filters and search</button></div>`;
    function table(chats) {
      const body = chats.map(([id,rs])=>{
        const {title,project} = chatInfo(id), t=Usage.cliTotals(rs), latest=rs[0];
        return `<tr><td><button class="session-link" data-chat="${esc(id)}">${esc(title)}</button>${full?"":`<small>${esc(project)}</small>`}</td>
          <td>${date(latest.startedAt)} · ${clock(latest.startedAt)}</td><td class="num">${numeric(t.requests)}</td><td class="num">${numeric(t.tools)}</td><td class="num">${t.metered?numeric(t.tokens):"—"}</td><td class="num">${creditCell(t)}</td></tr>`;
      }).join("");
      return `<div class="table-wrap"><table><caption class="sr">Chats sorted by latest matching activity. Times are local to your system. Input plus output tokens summed across calls; cached reads are included in input and reused context is counted each time. AI credits are reported charges, with incomplete subtotals marked partial. Select a chat for details.</caption><thead><tr><th>Chat name</th><th>Last activity (local)</th><th class="num">Model calls</th><th class="num">Tool runs</th><th class="num">Input + output</th><th class="num">AI credits</th></tr></thead><tbody>${body}</tbody></table></div>`;
    }
    if (!full) return table(groups.slice(0,5));
    // Keep an entire project together. Input chats are already ordered by latest matching event.
    const projects = [...Usage.groupBy(groups, ([id])=>chatInfo(id).projectKey).values()];
    const start = page * pageSize, visible = projects.slice(start,start+pageSize);
    return visible.map(chats=>{
      const {project,projectKey} = chatInfo(chats[0][0]);
      return `<details class="project-group" open><summary>${esc(project)} <span class="subtle">${numeric(chats.length)} ${chats.length===1?"chat":"chats"}</span></summary><div class="project-filter"><button class="text-button" data-filter-project="${esc(projectKey)}">Filter to this project</button></div>${table(chats)}</details>`;
    }).join("") + (projects.length>pageSize ? pager(start,visible.length,projects.length,"projects","page") : "");
  }
  function pager(start, n, total, unit, attr) {
    return `<div class="pagination"><span>${start+1}–${start+n} of ${numeric(total)} ${unit}</span><div><button class="button" data-${attr}="-1" ${start===0?"disabled":""}>Previous</button><button class="button" data-${attr}="1" ${start+n>=total?"disabled":""}>Next</button></div></div>`;
  }
  function drawChat() {
    const rs=chatGroups.get(selectedChat), t=Usage.cliTotals(rs), start=eventPage*pageSize, visible=rs.slice(start,start+pageSize);
    const {title,project} = chatInfo(selectedChat);
    $("detail-title").textContent=title;
    $("detail").innerHTML=`<p class="subtle"><strong>${esc(project)}</strong> · ${numeric(rs.length)} matching events · ${numeric(t.requests)} model calls · ${numeric(t.tools)} tool runs · ${t.metered?numeric(t.tokens):"—"} input + output tokens (cached reads are included in input; reused context counts on each call). Newest first. <button class="text-button" data-filter-chat="${esc(selectedChat)}">Filter to this chat</button></p>
      <p class="subtle">${creditCell(t)} AI credits · ${creditCoverage(t)} Partial values are reported subtotals. Local CLI history is not an account-wide billing statement.</p>
      <ul class="timeline">${visible.map(r=>`<li><details><summary><span>${esc(action(r))}</span><small>${date(r.startedAt)} · ${clock(r.startedAt, true)} local · ${outcome(r)}</small></summary><dl>${[["Category",features[r.feature].name],["Agent",r.agent||"Main / untagged"],["Model",r.model],...(r.feature==="requests"?[...Object.entries(Usage.tokenFields).map(([k,v])=>[v,numeric(r[k])]),["AI credits",`${credits(r.totalNanoAiu)}${r.aiCreditsStatus === "partial" ? " (partial)" : ""}`]]:[]),...(r.turnSkills?.length?[["Skills in linked turn",r.turnSkills.join(", ")]]:[])].map(([k,v])=>`<div><dt>${k}</dt><dd>${esc(v)}</dd></div>`).join("")}</dl></details></li>`).join("")}</ul>${pager(start,visible.length,rs.length,"events","event-page")}`;
  }
  function filterToChat(id) {
    const group = pickerCatalog.find(g => g.chats.some(chat => chat.id === id));
    if (!group) return;
    $("repository").value = group.key; setSessionOptions(); $("session").value = id;
    page = 0; $("detail-dialog").close(); location.hash = "activity";
    if (view === "activity") render();
  }
  function featurePanels() {
    return `<div class="features-grid">${report.mix.filter(f => !$("feature").value || f.id === $("feature").value).map(f => snapshot ? cliFeature(f) : `<article class="card feature-panel">
      <div class="panel-head"><span class="tile-icon ${f.id}">${icon(f.icon)}</span><span class="subtle">${fmt.format(f.sessions)} sessions</span></div>
      <h2>${f.name}</h2><p class="panel-description">${f.description}</p>
      <div class="feature-numbers"><div><small>${f.outcome}</small><strong>${fmt.format(f.outcomes)}</strong></div><div><small>Of interactions</small><strong>${f.interactions ? Math.round(100 * f.outcomes / f.interactions) + "%" : "&mdash;"}</strong></div></div>
      <div class="bar"><i style="width:${f.interactions ? 100 * f.outcomes / f.interactions : 0}%;background:${f.color}"></i></div>
      <div class="panel-foot"><span>${fmt.format(f.interactions)} interactions</span><button class="text-button" data-drill="${f.id}">View sessions ${icon("arrow")}</button></div></article>`).join("")}</div>`;
  }
  function matches() {
    const q = search.trim().toLowerCase();
    return report.rows.map((r, i) => ({ r, i })).filter(({ r }) => !q || `${r.title} ${r.model} ${features[r.feature].name}`.toLowerCase().includes(q));
  }
  function emptyScopeHint() {
    const project = $("repository").value, session = $("session").value;
    if (report.rows.length || (!project && !session)) return "";
    const groups = project ? pickerCatalog.filter(g => g.key === project) : pickerCatalog;
    const selection = session ? groups.flatMap(g => g.chats).find(chat => chat.id === session) : groups[0];
    if (!selection) return "";
    const lastDay = new Date(selection.latest);
    lastDay.setHours(0, 0, 0, 0);
    if (lastDay >= report.start && lastDay <= report.end) return "";
    const hint = `Last activity for this ${session ? "chat" : "project"}: ${date(selection.latest, true)} at ${clock(selection.latest)} local.`;
    if (snapshot) {
      const latest = new Date(selection.latest);
      const month = `${latest.getFullYear()}-${String(latest.getMonth() + 1).padStart(2, "0")}`;
      const option = [...$("range").options].find(item => item.value === month);
      if (option) return `<span>${hint}</span><button class="text-button" data-show-month="${month}">Show ${esc(option.textContent)}</button>`;
    }
    return `<span>${hint}</span>`;
  }
  function activityBody(full) {
    if (snapshot) return chatList(full);
    const found = full ? matches() : report.rows.slice(0, 5).map((r, i) => ({ r, i }));
    const shown = full ? found.slice(page * pageSize, (page + 1) * pageSize) : found;
    if (!shown.length) return `<div class="empty">${icon("search")}<strong>No matching ${entries}</strong><span>Try another feature, model, date range, repository, chat or search term.</span>${emptyScopeHint()}<button class="text-button" data-clear>Clear filters and search</button></div>`;
    return `<div class="table-wrap"><table><caption class="sr">Newest first. Select a row for details.</caption>
      <thead><tr><th>Session</th><th>Feature</th><th>Model</th><th class="num">${snapshot ? "Outcome" : "Interactions"}</th><th class="num">Tokens</th>${snapshot ? "" : '<th class="num">Duration</th>'}</tr></thead>
      <tbody>${shown.map(({ r, i }) => `<tr><td><button class="session-link" data-session="${i}">${esc(r.title)}</button><small>${date(r.startedAt)} &middot; ${clock(r.startedAt)} local</small><span class="mobile-feature">${badge(r.feature)}</span></td>
        <td>${badge(r.feature)}</td><td>${esc(r.model)}</td><td class="num">${snapshot ? outcome(r) : fmt.format(r.interactions)}</td><td class="num">${r.tokens === null ? "&mdash;" : fmt.format(r.tokens)}</td>${snapshot ? "" : `<td class="num">${duration(r.minutes)}</td>`}</tr>`).join("")}</tbody></table></div>
      ${full ? `<div class="pagination"><span>${page * pageSize + 1}&ndash;${page * pageSize + shown.length} of ${fmt.format(found.length)} ${entries}</span><div><button class="button" data-page="-1" ${page === 0 ? "disabled" : ""}>Previous</button><button class="button" data-page="1" ${(page + 1) * pageSize >= found.length ? "disabled" : ""}>Next</button></div></div>` : ""}`;
  }
  function activity(full) {
    const unit=snapshot?"chats":entries;
    return `<section class="card activity"><div class="panel-head"><div><div class="kicker">SESSION HISTORY</div><h2>${full ? `All ${unit}` : snapshot ? "Recent chats" : "Recent activity"}</h2></div>
      ${full ? `<label class="search">${icon("search")}<input type="search" id="search" placeholder="Search ${unit}" aria-label="Search ${unit}" value="${esc(search)}"></label>` : `<a class="text-button" href="#activity">View all ${unit} ${icon("arrow")}</a>`}</div><div id="activity-body">${activityBody(full)}</div></section>`;
  }
  function render() {
    const key = location.hash.slice(1);
    view = Object.hasOwn(meta, key) ? key : "overview";
    const period = $("range").value;
    const sessions = Usage.scope(pickerCatalog, $("repository").value, $("session").value);
    report = Usage.report(rows, period, $("feature").value, $("model").value, Boolean(snapshot), sessions);
    if (snapshot) chatGroups = Usage.groupBy(report.rows, r=>r.session);
    $("page-title").textContent = meta[view][0]; $("subtitle").textContent = meta[view][1];
    document.title = `${meta[view][0]} | Copilot Pulse`;
    document.querySelectorAll("nav a").forEach(a => {
      if (a.hash === `#${view}`) a.setAttribute("aria-current", "page");
      else a.removeAttribute("aria-current");
    });
    $("reset").hidden = period === "14" && !$("feature").value && !$("model").value && !$("repository").value && !$("session").value;
    $("period-label").textContent = `${date(report.start, new Date(report.start).getFullYear() !== new Date(report.end).getFullYear())} \u2013 ${date(report.end, true)}`;
    $("content").innerHTML = view === "overview" ? `${kpis()}<div class="analytics">${chart()}${mixPanel()}</div>${modelPanel()}${snapshot?tokenStrip(report.total):""}${activity(false)}`
      : view === "features" ? (snapshot ? cliInsights() : featurePanels()) : activity(true);
    $("announce").textContent = `${meta[view][0]}: ${report.rows.length} matching ${entries}${$("repository").value || $("session").value ? " after repository and chat filters" : ""}.`;
    if ($("plot")) bindChart();
    if ($("chart-metric")) $("chart-metric").onchange = e=>{metric=e.target.value;render();$("chart-metric").focus();};
  }
  function bindChart() {
    const plot = $("plot"), tip = $("chart-tip"), days = report.trend.length, intervals = Math.max(1, days - 1);
    const show = i => {
      hoverDay = Math.max(0, Math.min(days - 1, i));
      const d = date(Usage.addLocalDays(report.start, hoverDay));
      const value = bin => metric === "totalNanoAiu" ? credits(bin.requests ? bin.totalNanoAiu : 0) : numeric(dailyValue(bin));
      tip.textContent = `${d}: ${value(report.trend[hoverDay])} \u00b7 Prior: ${value(report.priorTrend[hoverDay])}`;
      tip.hidden = false;
      tip.style.left = `${Math.max(0, Math.min(plot.clientWidth - tip.offsetWidth, (plot.clientWidth * hoverDay / intervals) - tip.offsetWidth / 2))}px`;
    };
    plot.onpointermove = e => show(Math.round((e.clientX - plot.getBoundingClientRect().left) * (days - 1) / plot.clientWidth));
    plot.onfocus = () => show(0);
    plot.onpointerleave = plot.onblur = () => { tip.hidden = true; };
    plot.onkeydown = e => {
      if (["ArrowRight", "ArrowLeft"].includes(e.key)) { e.preventDefault(); show(hoverDay + (e.key === "ArrowRight" ? 1 : -1)); }
      if (e.key === "Escape") tip.hidden = true;
    };
  }
  function dailyValue(bin) {
    if (!snapshot || metric==="interactions") return bin[metric];
    if (!bin.requests) return 0;
    if (metric === "totalNanoAiu") return bin.totalNanoAiu === null ? null : bin.totalNanoAiu / 1e9;
    return metric==="tokens" && !bin.metered ? null : bin[metric];
  }
  function outcome(r) {
    return r.feature === "requests" || ["agent","skill"].includes(r.kind) ? "Recorded" : r.success === null ? "Unknown" : r.success ? "Succeeded" : "Failed";
  }
  function details(index) {
    const r = report.rows[index], f = features[r.feature];
    $("detail-title").textContent = r.title;
    const fields = [["Started (local time)", `${date(r.startedAt, true)} at ${clock(r.startedAt)}`], ["Model", r.model], ["Interactions", fmt.format(r.interactions)], [f.outcome, fmt.format(r.outcomes)], ["Tokens", fmt.format(r.tokens)], ["Duration", duration(r.minutes)]];
    $("detail").innerHTML = `${badge(r.feature)}<dl>${fields.map(([name, value]) => `<div><dt>${name}</dt><dd>${esc(value)}</dd></div>`).join("")}</dl>`;
    $("detail-dialog").showModal();
  }
  $("content").onclick = e => {
    const button = e.target.closest("button"); if (!button) return;
    const d = button.dataset;
    if (d.metric) { metric = d.metric; render(); document.querySelector(`[data-metric="${metric}"]`).focus(); }
    if (d.modelMetric) { modelMetric = d.modelMetric; render(); document.querySelector(`[data-model-metric="${modelMetric}"]`).focus(); }
    if (d.insight) { insight=d.insight;render();document.querySelector(`[data-insight="${insight}"]`).focus(); }
    if (d.find) { search=d.find;page=0;location.hash="activity"; }
    if (d.chat && chatGroups.has(d.chat)) { selectedChat=d.chat;eventPage=0;drawChat();$("detail-dialog").showModal(); }
    if (d.drill) { $("feature").value = d.drill; search = ""; location.hash = "activity"; }
    if (d.filterProject) { $("repository").value = d.filterProject; setSessionOptions(""); page = 0; render(); }
    if (d.showMonth) { $("range").value = d.showMonth; page = 0; render(); }
    if (d.session !== undefined) details(Number(d.session));
    if (d.page) {
      page += Number(d.page); $("activity-body").innerHTML = activityBody(true);
      document.querySelector(".session-link")?.focus();
    }
    if (d.clear !== undefined) { reset(); render(); $("range").focus(); }
  };
  $("content").oninput = e => {
    if (e.target.id === "search") { search = e.target.value; page = 0; $("activity-body").innerHTML = activityBody(true); }
  };
  // toggle does not bubble, so listen during capture to remember the long-tail state across renders.
  $("content").addEventListener("toggle", e => { if (e.target.id === "other-models") otherModelsOpen = e.target.open; }, true);
  $("detail").onclick=e=>{
    const filter=e.target.closest("button[data-filter-chat]");
    if(filter) filterToChat(filter.dataset.filterChat);
    const button=e.target.closest("button[data-event-page]");
    if(button){eventPage+=Number(button.dataset.eventPage);drawChat();$("detail").querySelector("summary")?.focus();}
  };
  ["model", "feature", "range", "session"].forEach(id => { $(id).onchange = () => { page = 0; render(); }; });
  $("repository").onchange = () => { setSessionOptions(); page = 0; render(); };
  $("reset").onclick = () => { reset(); render(); $("range").focus(); };
  document.querySelector(".skip").onclick = e => { e.preventDefault(); $("main").focus(); };
  window.addEventListener("hashchange", () => { page = 0; render(); window.scrollTo(0, 0); });
  function setSource(next, name) {
    rows = next; source = name;
    $("source-name").textContent = source ? "Local file" : "Sample data";
    $("source-note").hidden = Boolean(source);
    setOptions(); reset(); render(); $("data-dialog").close();
  }
  $("source").onclick = () => {
    if (snapshot) { $("data-dialog").showModal(); return; }
    $("source-description").textContent = source ? `Using ${source} (${fmt.format(rows.length)} sessions).` : "You are viewing fictional sample sessions, not live account data.";
    $("import-error").textContent = ""; $("restore").hidden = !source; $("data-dialog").showModal();
  };
  document.querySelectorAll(".close").forEach(b => { b.onclick = () => b.closest("dialog").close(); });
  $("import").onclick = () => $("file").click();
  $("file").onchange = async () => {
    const file = $("file").files[0]; if (!file) return;
    try {
      if (file.size > 10 * 1024 * 1024) throw new Error("Choose a JSON file smaller than 10 MiB.");
      const next = Usage.validate(JSON.parse(await file.text()));
      setSource(next, file.name);
    } catch (error) {
      $("import-error").textContent = error instanceof SyntaxError ? "This file is not valid JSON. Check it against the example and try again." : error.message;
    } finally { $("file").value = ""; }
  };
  $("restore").onclick = () => setSource(sample, "");
  $("sample-file").onclick = () => {
    const a = document.createElement("a");
    const example = sample.slice(-20).map(({ session, ...row }) => row);
    a.href = URL.createObjectURL(new Blob([JSON.stringify(example, null, 2)], { type: "application/json" }));
    a.download = "copilot-pulse-example.json"; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };
  if (snapshot) {
    const s = snapshot.stats;
    $("source-name").textContent = "Copilot CLI history";
    if ($("origin-label")) $("origin-label").hidden = true;
    const monthGroup = document.createElement("optgroup");
    monthGroup.label = "Recorded months (local time)";
    const localMonths = rows.map(r => {
      const date = new Date(r.startedAt);
      return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, "0")}`;
    });
    for (const month of [...new Set(localMonths)].sort().reverse()) {
      const [year, monthNumber] = month.split("-").map(Number);
      monthGroup.append(new Option(new Date(year, monthNumber - 1, 1).toLocaleDateString("en-US", {month:"long",year:"numeric"}), month));
    }
    $("range").append(monthGroup);
    $("import-options").hidden = true;
    $("source-description").textContent = "Only local Copilot CLI logs are collected. Model calls, completed tools, agent starts and skill loads are separate events. The editor's local chat history is not read. No prompts, responses or tool arguments are included.";
    $("source-note").textContent = `Updated ${new Date(snapshot.generatedAt).toLocaleString()} from ${s.logs} CLI logs. Choose a recorded month to view earlier chats.${s.invalid || s.unreadable ? ` Partial coverage: ${s.invalid} invalid records and ${s.unreadable} unreadable items.` : ""}${s.invalidCredits ? ` ${s.invalidCredits} invalid credit readings were excluded; token counts are retained.` : ""}${s.metadataSkipped ? " Some workspace metadata could not be read; fallback labels are shown." : ""}`;
    meta.overview[1] = "Model usage, token trends, and recent Copilot CLI chats.";
    meta.activity = ["Chat sessions","Browse by project or search for a chat name, repository, model, tool, skill or agent."];
    meta.features[1] = "Compare agents, skills, and tools across the selected period.";
    document.querySelector('nav a[href="#activity"]').lastChild.textContent = "Chat sessions";
    $("detail-dialog").classList.add("chat-dialog");
    $("detail-dialog").querySelector(".eyebrow").textContent = "CHAT TIMELINE";
  }
  setOptions(); setSessionOptions(""); render();
})();
