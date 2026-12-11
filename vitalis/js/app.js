// Steady: weight, workouts, food and sleep for anyone. Static page + Supabase (auth, Postgres with Row Level Security).
// Every save goes to a local outbox first and is retried until the server accepts it, so a bad connection never loses a log.
(function () {
  "use strict";
  var C = window.APP_CONFIG, L = window.L;
  var sb = window.supabase.createClient(C.url, C.key, { auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false } });
  var TABLES = ["weights", "foods", "food_log", "sleep_log", "sets", "cardio", "supps", "supp_log"], SOFT = { supps: 1, supp_log: 1 };
  var S = { user: null, profile: null, rows: {}, foodDate: null, wRange: "90D", wMode: "trend", openMeal: null, addMeal: null, progEx: null, authMode: localStorage.getItem("steady:seen") ? "in" : "welcome", booted: false };
  TABLES.forEach(function (t) { S.rows[t] = []; });

  // ---------- helpers ----------
  var $app = document.getElementById("app"), $tabs = document.getElementById("tabs"), $toast = document.getElementById("toast");
  function esc(s) { return String(s === null || s === undefined ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); }
  function tz() { return (S.profile && S.profile.timezone) || Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York"; }
  function today() { return L.dateIn(new Date(), tz()); }
  function clock() { return L.clockIn(new Date(), tz()); }
  function uuid() {
    if (window.crypto && crypto.randomUUID) return crypto.randomUUID();
    return "xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx".replace(/[xy]/g, function (c) { var r = Math.random() * 16 | 0; return (c === "x" ? r : (r & 3 | 8)).toString(16); });
  }
  function fmt(n, d) { if (n === null || n === undefined || !isFinite(n)) return "–"; return L.round(n, d === undefined ? 1 : d).toLocaleString("en-US", { maximumFractionDigits: d === undefined ? 1 : d }); }
  function signed(n, d) { if (n === null || !isFinite(n)) return "–"; return (n > 0 ? "+" : n < 0 ? "−" : "") + fmt(Math.abs(n), d); }
  function timeLabel(iso) { return new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit", timeZone: tz() }); }
  function prettyDate(d) { var t = today(); if (d === t) return "Today"; if (d === L.addDays(t, -1)) return "Yesterday"; return L.dayLabel(d); }
  var toastTimer;
  function toast(msg, bad) {
    $toast.textContent = msg; $toast.className = "toast show" + (bad ? " bad" : "");
    clearTimeout(toastTimer); toastTimer = setTimeout(function () { $toast.className = "toast"; }, bad ? 4500 : 2200);
  }
  function clock12(hm) { if (!hm || !/^\d{1,2}:\d{2}/.test(hm)) return ""; var h = +hm.split(":")[0], m = hm.split(":")[1].slice(0, 2); return ((h + 11) % 12 + 1) + ":" + m + (h < 12 ? " AM" : " PM"); }
  function first(name) { return String(name || "").trim().split(/\s+/)[0] || "there"; }

  // ---------- local cache + outbox ----------
  function k(name) { return "steady:" + S.user.id + ":" + name; }
  function saveCache() { try { localStorage.setItem(k("cache"), JSON.stringify({ profile: S.profile, rows: S.rows })); } catch (e) { /* storage full: server copy is the source */ } }
  function loadCache() {
    try { var c = JSON.parse(localStorage.getItem(k("cache")) || "null"); if (c) { S.profile = c.profile; TABLES.forEach(function (t) { S.rows[t] = (c.rows && c.rows[t]) || []; }); } } catch (e) { }
  }
  function outbox() { try { return JSON.parse(localStorage.getItem(k("outbox")) || "[]"); } catch (e) { return []; } }
  function setOutbox(o) { localStorage.setItem(k("outbox"), JSON.stringify(o)); renderSync(); }
  function applyLocal(it) {
    if (it.op === "profile") { S.profile = Object.assign({}, S.profile || {}, it.row); return; }
    var list = S.rows[it.table];
    if (it.op === "delete") { S.rows[it.table] = list.filter(function (r) { return r.id !== it.id; }); return; }
    var i = list.findIndex(function (r) { return r.id === it.row.id; });
    if (i >= 0) list[i] = it.row; else list.push(it.row);
  }
  function queue(it) { applyLocal(it); var o = outbox(); o.push(it); setOutbox(o); saveCache(); flush(); }
  function put(table, row) { row.user_id = S.user.id; if (!row.id) row.id = uuid(); queue({ op: "upsert", table: table, row: row }); return row; }
  function del(table, id) { queue({ op: "delete", table: table, id: id }); }
  function putProfile(row) { row.user_id = S.user.id; queue({ op: "profile", row: row }); }
  function isTransient(err) {
    var m = String((err && err.message) || err || "");
    return !err || !err.code || /fetch|network|load failed|timeout|jwt|offline/i.test(m) || /^5/.test(String(err.status || ""));
  }
  var flushing = false;
  async function flush() {
    if (flushing || !S.user) return;
    flushing = true;
    try {
      var o = outbox();
      while (o.length) {
        var it = o[0], res;
        try {
          if (it.op === "upsert") res = await sb.from(it.table).upsert(it.row);
          else if (it.op === "delete") res = await sb.from(it.table).delete().eq("id", it.id);
          else if (it.op === "profile") res = await sb.from("profiles").upsert(Object.assign({}, S.profile, it.row));
        } catch (e) { res = { error: e }; }
        if (res.error) {
          if (isTransient(res.error)) break;            // keep it and retry later
          console.error("Save rejected", it, res.error);
          toast("Couldn't save that: " + res.error.message, true);
        }
        o = outbox(); o.shift(); setOutbox(o);
      }
    } finally { flushing = false; }
  }
  setInterval(flush, 15000);
  window.addEventListener("online", flush);
  document.addEventListener("visibilitychange", function () { if (!document.hidden && S.user) { flush(); refresh(); } });

  async function loadServer() {
    var t = today(), since = L.addDays(t, -400);
    var prof = await sb.from("profiles").select("*").eq("user_id", S.user.id).maybeSingle();
    if (prof.error) throw prof.error;
    var q = {
      weights: sb.from("weights").select("*").gte("date", since).order("date"),
      foods: sb.from("foods").select("*").order("name"),
      food_log: sb.from("food_log").select("*").gte("date", L.addDays(t, -120)),
      sleep_log: sb.from("sleep_log").select("*").gte("start_at", new Date(Date.now() - 120 * 864e5).toISOString()),
      sets: sb.from("sets").select("*").gte("date", since),
      cardio: sb.from("cardio").select("*").gte("date", since),
      supps: sb.from("supps").select("*").order("created_at"),
      supp_log: sb.from("supp_log").select("*").gte("date", L.addDays(t, -120))
    };
    var res = await Promise.all(TABLES.map(function (n) { return q[n].limit(5000); }));
    res.forEach(function (r, i) { if (r.error && !SOFT[TABLES[i]]) throw r.error; });
    S.profile = prof.data; S.loaded = true;
    TABLES.forEach(function (n, i) { S.rows[n] = res[i].data || []; });
    outbox().forEach(applyLocal); // unsynced local changes stay visible
    saveCache();
  }
  var refreshing = false;
  async function refresh() {
    if (refreshing) return; refreshing = true;
    try { await flush(); await loadServer(); render(); }
    catch (e) { if (!isTransient(e)) toast("Couldn't load: " + e.message, true); }
    finally { refreshing = false; }
  }

  // ---------- derived data ----------
  function openSleep() { return S.rows.sleep_log.filter(function (s) { return !s.end_at; }).sort(function (a, b) { return a.start_at < b.start_at ? 1 : -1; })[0] || null; }
  function setsOn(d) { return S.rows.sets.filter(function (s) { return s.date === d; }); }
  function foodOn(d) { return S.rows.food_log.filter(function (r) { return r.date === d; }); }
  function sessions() {
    var by = {};
    S.rows.sets.forEach(function (s) { (by[s.date] = by[s.date] || { date: s.date, workout: s.workout, sets: [], cardio: [] }).sets.push(s); });
    S.rows.cardio.forEach(function (c) { (by[c.date] = by[c.date] || { date: c.date, workout: "Cardio", sets: [], cardio: [] }).cardio.push(c); });
    return Object.keys(by).sort().reverse().map(function (d) { return by[d]; });
  }
  function loggedDates() {
    var d = [];
    ["weights", "food_log", "sets", "cardio"].forEach(function (t) { S.rows[t].forEach(function (r) { d.push(r.date); }); });
    S.rows.sleep_log.forEach(function (s) { if (s.end_at) d.push(L.dateIn(new Date(s.end_at), tz())); });
    return d;
  }
  function weightStats() { var p = S.profile || {}; return L.weightStats(S.rows.weights, { goalLb: p.goal_lb, baselineDate: p.baseline_date, today: today() }); }
  function mealNow() { var h = +clock().slice(0, 2); return h < 11 ? "Breakfast" : h < 16 ? "Lunch" : h < 21 ? "Dinner" : "Snack"; }

  // ---------- theme ----------
  function themePref() { return localStorage.getItem("steady:theme") || C.theme || "light"; }
  function applyTheme() {
    var p = themePref(), dark = p === "dark" || (p === "auto" && window.matchMedia && matchMedia("(prefers-color-scheme: dark)").matches);
    document.documentElement.dataset.theme = dark ? "dark" : "light";
    var pal = C.palette || {}; document.documentElement.dataset.palette = typeof pal === "string" ? pal : (dark ? pal.dark : pal.light) || "violet";
    var m = document.querySelector('meta[name="theme-color"]'); if (m) m.content = getComputedStyle(document.documentElement).getPropertyValue("--bgTop").trim() || (dark ? "#141417" : "#F3F5F8");
  }
  applyTheme();
  if (window.matchMedia) matchMedia("(prefers-color-scheme: dark)").addEventListener("change", applyTheme);

  // ---------- icons ----------
  var I = {
    flame: '<path d="M12 3c1 4 6 6 6 11a6 6 0 0 1-12 0c0-3 2-5 3-6 0 2 1 3 2 3 0-3-1-5 1-8z"/>',
    bolt: '<path d="M13 2L4 14h7l-1 8 9-12h-7z"/>',
    drop: '<path d="M12 3s6 7 6 11a6 6 0 0 1-12 0c0-4 6-11 6-11z"/>',
    grain: '<path d="M12 21V8M12 8c-3 0-4-2-4-5 3 0 4 2 4 5zm0 0c3 0 4-2 4-5-3 0-4 2-4 5zm0 5c-3 0-4-2-4-5 3 0 4 2 4 5zm0 0c3 0 4-2 4-5-3 0-4 2-4 5z"/>',
    home: '<path d="M3 11l9-7 9 7v9a1 1 0 0 1-1 1h-5v-6h-6v6H4a1 1 0 0 1-1-1z"/>',
    food: '<path d="M7 3v8a2 2 0 0 0 4 0V3M9 11v10M17 3c-2 2-2 6 0 8v10"/>',
    train: '<path d="M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"/>',
    body: '<circle cx="12" cy="4.5" r="2"/><path d="M5 9l7 1.5L19 9M12 10.5V15l-3 6M12 15l3 6"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    scale: '<rect x="3" y="3" width="18" height="18" rx="5"/><path d="M8 10a5 5 0 0 1 8 0"/><path d="M12 10l1.4-2"/>',
    moon: '<path d="M20 15A8 8 0 1 1 9 4a6.5 6.5 0 0 0 11 11z"/>',
    dumbbell: '<path d="M6 7v10M18 7v10M3 10v4M21 10v4M6 12h12"/>',
    cup: '<path d="M4 8h13v5a6 6 0 0 1-6 6h-1a6 6 0 0 1-6-6zM17 10h1.5a2.5 2.5 0 0 1 0 5H17"/>',
    bowl: '<path d="M3 11h18a9 9 0 0 1-18 0zM8 7c0-1.5 1-2 2-3M13 7c0-1.5 1-2 2-3"/>',
    apple: '<path d="M12 7c-3-2-8-1-8 5 0 5 3 9 5 9 1.5 0 2-.7 3-.7s1.5.7 3 .7c2 0 5-4 5-9 0-6-5-7-8-5zM12 7c0-2 1-4 3-4"/>',
    plate: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="4"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    chevD: '<path d="M6 9l6 6 6-6"/>',
    chevR: '<path d="M9 6l6 6-6 6"/>',
    chevL: '<path d="M15 6l-6 6 6 6"/>',
    search: '<circle cx="11" cy="11" r="7"/><path d="M20 20l-3.5-3.5"/>',
    run: '<circle cx="14" cy="4.5" r="2"/><path d="M7 21l3-6 3 2v4M6 12l3-3 4 1 2 3h3M10 9l-1 5"/>'
  };
  function svg(name, cls) { return '<svg viewBox="0 0 24 24"' + (cls ? ' class="' + cls + '"' : "") + ">" + I[name] + "</svg>"; }
  function icon(name, c) { return '<span class="ic ' + (c || "c2") + '">' + svg(name) + "</span>"; }
  var MEALS = ["Breakfast", "Lunch", "Dinner", "Snack"], MEAL_IC = { Breakfast: ["cup", "c1"], Lunch: ["bowl", "c1"], Dinner: ["plate", "c2"], Snack: ["apple", "c1"] };

  // ---------- small components ----------
  function header(title, right, sub) {
    var n = outbox().length;
    return '<div class="hd"><h2>' + esc(title) + '</h2><div class="row"><span class="sync" id="sync">' + (n ? n + " unsynced" : "") + "</span>" + (right || "") + "</div>" + (sub ? '<div class="sub">' + sub + "</div>" : "") + "</div>";
  }
  function renderSync() { var el = document.getElementById("sync"); if (el) { var n = outbox().length; el.textContent = n ? n + " unsynced" : ""; } }
  function ring(pct, size, stroke, color, inner) {
    var r = (100 - stroke) / 2, c = 2 * Math.PI * r, p = Math.max(0, Math.min(1, pct || 0));
    return '<div class="ringWrap" style="width:' + size + "px;height:" + size + 'px"><svg viewBox="0 0 100 100"><circle class="ringTrack" cx="50" cy="50" r="' + r + '" stroke-width="' + stroke + '"/>' +
      (p > 0 ? '<circle class="ringFill" cx="50" cy="50" r="' + r + '" stroke-width="' + stroke + '" stroke="' + color + '" stroke-dasharray="' + (c * p).toFixed(1) + " " + c.toFixed(1) + '"/>' : "") + '</svg><div class="in">' + inner + "</div></div>";
  }
  function trackBar(pct, color) { return '<div class="track"><i style="width:' + Math.max(0, Math.min(100, pct * 100)).toFixed(1) + "%;background:" + color + '"></i></div>'; }
  function seg(act, opts, cur, cls) { return '<div class="seg ' + (cls || "") + '">' + opts.map(function (o) { var v = o[0], lab = o[1]; return '<button data-act="' + act + '" data-v="' + v + '" class="' + (cur === v ? "on" : "") + '">' + lab + "</button>"; }).join("") + "</div>"; }

  /** Line chart. dots: readings, line: trend. */
  function lineChart(dots, line, opts) {
    opts = opts || {};
    var all = dots.concat(line);
    if (all.length < 2) return '<div class="empty" style="padding:30px 0;text-align:center">Log a couple of weigh-ins to see the chart.</div>';
    var W = 340, H = opts.h || 180, l = 34, r = 8, t = 10, b = 22;
    var xs = all.map(function (p) { return L.dayNumber(p.date); }), ys = all.map(function (p) { return p.y; });
    var x0 = Math.min.apply(null, xs), x1 = Math.max.apply(null, xs), y0 = Math.min.apply(null, ys), y1 = Math.max.apply(null, ys);
    if (x1 === x0) x1 = x0 + 1;
    var padY = Math.max((y1 - y0) * 0.15, 0.5); y0 -= padY; y1 += padY;
    function X(d) { return l + (L.dayNumber(d) - x0) / (x1 - x0) * (W - l - r); }
    function Y(v) { return t + (1 - (v - y0) / (y1 - y0)) * (H - t - b); }
    var s = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="' + esc(opts.label || "chart") + '">';
    for (var i = 0; i <= 3; i++) {
      var v = y0 + (y1 - y0) * i / 3, yy = Y(v);
      s += '<line class="grid" x1="' + l + '" x2="' + (W - r) + '" y1="' + yy.toFixed(1) + '" y2="' + yy.toFixed(1) + '"/><text x="' + (l - 6) + '" y="' + (yy + 3).toFixed(1) + '" text-anchor="end">' + fmt(v, opts.dp === undefined ? 0 : opts.dp) + "</text>";
    }
    if (opts.goal && opts.goal >= y0 && opts.goal <= y1) s += '<line class="goal" x1="' + l + '" x2="' + (W - r) + '" y1="' + Y(opts.goal).toFixed(1) + '" y2="' + Y(opts.goal).toFixed(1) + '"/><text x="' + (W - r) + '" y="' + (Y(opts.goal) - 4).toFixed(1) + '" text-anchor="end" class="goalt">' + esc(opts.goalLabel || "") + "</text>";
    if (opts.readings && dots.length > 1) s += '<path class="thin" d="' + dots.map(function (p, i) { return (i ? "L" : "M") + X(p.date).toFixed(1) + " " + Y(p.y).toFixed(1); }).join("") + '"/>';
    dots.forEach(function (p) { s += '<circle class="dot" r="' + (opts.readings ? 3 : 2.4) + '" cx="' + X(p.date).toFixed(1) + '" cy="' + Y(p.y).toFixed(1) + '"/>'; });
    if (line.length > 1) {
      var d = line.map(function (p, i) { return (i ? "L" : "M") + X(p.date).toFixed(1) + " " + Y(p.y).toFixed(1); }).join("");
      s += '<path class="area" d="' + d + "L" + X(line[line.length - 1].date).toFixed(1) + " " + (H - b) + "L" + X(line[0].date).toFixed(1) + " " + (H - b) + 'Z"/><path class="trend" d="' + d + '"/>';
    }
    var fd = all.reduce(function (a, p) { return p.date < a ? p.date : a; }, all[0].date), ld = all.reduce(function (a, p) { return p.date > a ? p.date : a; }, all[0].date);
    s += '<text x="' + l + '" y="' + (H - 5) + '">' + esc(L.dayLabel(fd)) + '</text><text x="' + (W - r) + '" y="' + (H - 5) + '" text-anchor="end">' + esc(L.dayLabel(ld)) + "</text></svg>";
    return s;
  }
  function barChart(days, need) {
    if (!days.length) return '<div class="empty">No nights logged yet.</div>';
    var W = 340, H = 150, l = 28, r = 6, t = 8, b = 20, max = Math.max(need || 8, Math.max.apply(null, days.map(function (d) { return d.hours; }))) + 1;
    var bw = (W - l - r) / Math.max(days.length, 7);
    var s = '<svg class="chart" viewBox="0 0 ' + W + " " + H + '" role="img" aria-label="Sleep by night">';
    [0, 4, 8].forEach(function (h) { if (h > max) return; var y = t + (1 - h / max) * (H - t - b); s += '<line class="grid" x1="' + l + '" x2="' + (W - r) + '" y1="' + y + '" y2="' + y + '"/><text x="' + (l - 5) + '" y="' + (y + 3) + '" text-anchor="end">' + h + "h</text>"; });
    days.forEach(function (d, i) {
      var hh = d.hours / max * (H - t - b), x = l + i * bw + bw * 0.2, y = H - b - hh;
      s += '<rect class="barr' + (need && d.hours < need - 1 ? " low" : "") + '" rx="4" x="' + x.toFixed(1) + '" y="' + y.toFixed(1) + '" width="' + (bw * 0.6).toFixed(1) + '" height="' + hh.toFixed(1) + '"/>';
    });
    if (need) { var ny = t + (1 - need / max) * (H - t - b); s += '<line class="need" x1="' + l + '" x2="' + (W - r) + '" y1="' + ny + '" y2="' + ny + '"/>'; }
    s += '<text x="' + l + '" y="' + (H - 5) + '">' + esc(L.dayLabel(days[0].date)) + '</text><text x="' + (W - r) + '" y="' + (H - 5) + '" text-anchor="end">' + esc(L.dayLabel(days[days.length - 1].date)) + "</text></svg>";
    return s;
  }

  // ---------- derived ----------
  function trendAt(series, date) { var v = null; series.forEach(function (p) { if (p.date <= date) v = p.trend; }); return v; }
  function sleepDebt(days, need, t) {
    var debt = 0, n = 0;
    days.forEach(function (d) { if (d.date > L.addDays(t, -14)) { debt += need - d.hours; n++; } });
    return n ? Math.max(0, debt) : null;
  }
  function mealSummary(rows) {
    if (!rows.length) return "";
    return esc(rows[0].name) + (rows.length > 1 ? " and " + (rows.length - 1) + " more" : "");
  }

  // ---------- views ----------
  function renderTabs(r) {
    var on = { home: "home", food: "food", "food/add": "food", train: "train", weight: "body", logbook: "body", report: "home", sleep: "body", settings: "home" }[r] || "home";
    function tab(id, href, label) { return '<a class="tab' + (on === id ? " on" : "") + '" href="#/' + href + '">' + svg(id) + label + "</a>"; }
    $tabs.innerHTML = '<div class="in">' + tab("home", "home", "Home") + tab("food", "food", "Food") + '<button class="fab" data-act="fab" aria-label="Log something">' + svg("plus") + "</button>" + tab("train", "train", "Train") + tab("body", "weight", "Body") + "</div>";
  }

  function vAuth() {
    return '<div class="brand"><img class="logo" src="icon.svg" alt=""><h1>Welcome back</h1><p>Sign in to ' + esc(C.name) + ".</p></div>" +
      '<form class="sheet f" data-form="auth">' +
      '<label class="fl">Email<input name="email" type="email" autocomplete="email" required></label>' +
      '<label class="fl">Password<input name="password" type="password" minlength="6" autocomplete="current-password" required></label>' +
      '<div class="err" id="authErr"></div><button class="btn fill wide" type="submit">Sign in</button>' +
      '<button class="btn ghost" type="button" data-act="authMode" data-v="welcome">New here? Get started</button></form>';
  }

  // ---- Onboarding: one question per screen, like MacroFactor / MyFitnessPal, then a plan you can adjust ----
  function obState() {
    if (!S.ob) { try { S.ob = JSON.parse(localStorage.getItem(obKey()) || "null"); } catch (e) { S.ob = null; } }
    if (!S.ob) S.ob = { i: 0, a: {} };
    return S.ob;
  }
  function obKey() { return S.user ? k("ob") : "steady:ob:guest"; }
  function obSave() { localStorage.setItem(obKey(), JSON.stringify(S.ob)); }
  function obSteps(a) {
    var s = ["welcome", "name", "sex", "age", "height", "weight", "activity", "goal"];
    if (a.goal !== "maintain") s.push("goalLb", "pace");
    return s.concat(S.user ? ["sleep", "supps", "plan"] : ["sleep", "supps", "plan", "account"]);
  }
  var SUPP_CAT = [
    { k: "creatine", name: "Creatine monohydrate", short: "Creatine", dose: "5 g", slot: "morning", rec: 1, why: "5 g a day. The best-studied supplement for strength and muscle, safe for healthy adults." },
    { k: "protein", name: "Protein powder", short: "Protein powder", dose: "1 scoop", slot: "any", why: "An easy way to reach your protein target." },
    { k: "vitd", name: "Vitamin D3", short: "Vitamin D", dose: "1,000–2,000 IU", slot: "morning", why: "Most people are low in winter." },
    { k: "omega3", name: "Fish oil (omega-3)", short: "Fish oil", dose: "1–2 g", slot: "any", why: "Heart and joint health if you rarely eat fish." },
    { k: "magnesium", name: "Magnesium glycinate", short: "Magnesium", dose: "200–400 mg", slot: "night", why: "Often taken at night for sleep and recovery." },
    { k: "multi", name: "Multivitamin", short: "Multivitamin", dose: "1 tablet", slot: "morning", why: "A safety net for gaps in your diet." },
    { k: "electrolytes", name: "Electrolytes", short: "Electrolytes", dose: "1 serving", slot: "any", why: "Useful on hot days or long, sweaty workouts." }
  ];
  function obPlan(a) { return L.planTargets({ sex: a.sex, age: a.age, heightIn: a.heightIn, lb: a.lb, activity: a.activity, goal: a.goal, goalLb: a.goalLb, rate: a.rate }); }
  function opt(key, v, title, desc, on, side) {
    return '<button class="opt' + (on ? " on" : "") + (side ? " hasSide" : "") + '" data-act="obPick" data-k="' + key + '" data-v="' + esc(String(v)) + '"><b>' + title + "</b>" + (desc ? "<span>" + desc + "</span>" : "") + (side ? '<em class="side">' + side + "</em>" : "") + "</button>";
  }
  function obInput(key, label, a, attrs) {
    return '<form class="f" data-form="ob" data-k="' + key + '"><input class="big" name="' + key + '" value="' + esc(a[key] === undefined || a[key] === null ? "" : String(a[key])) + '" ' + attrs + ' autofocus>' +
      '<div class="t2">' + label + '</div><button class="btn fill wide" type="submit">Continue</button></form>';
  }
  function finishOnboard(a) {
    var t = today(), pl = obPlan(a) || {}, adj = a.adj || {}, kcal = adj.kcal || pl.kcal;
    var tzv = Intl.DateTimeFormat().resolvedOptions().timeZone || "America/New_York";
    var need = adj.sleep || (a.sleep === "auto" ? ((L.num(a.age) || 25) < 26 || a.activity === "very" ? 9 : 8) : (L.num(a.sleep) || 8));
    S.profile = { user_id: S.user.id };
    putProfile({ display_name: a.display_name, timezone: tzv, goal_lb: a.goal === "maintain" ? null : L.num(a.goalLb), baseline_lb: a.lb, baseline_date: t,
      kcal_target: kcal, protein_target: adj.protein || pl.protein,
      carb_target: kcal === pl.kcal ? pl.carbs : Math.round(kcal * 0.4 / 4 / 5) * 5, fat_target: kcal === pl.kcal ? pl.fat : Math.round(kcal * 0.28 / 9 / 5) * 5,
      sleep_need_h: need, commit_rate: a.goal === "maintain" ? 0 : a.rate, sex: a.sex, birth_year: new Date().getFullYear() - a.age, height_in: a.heightIn, activity: a.activity,
      onboarded_at: new Date().toISOString() });
    put("weights", { date: t, lb: a.lb, time: clock(), note: "Starting weight" });
    (a.supps || []).forEach(function (key) { var c = SUPP_CAT.filter(function (x) { return x.k === key; })[0]; if (c) put("supps", { name: c.name, dose: c.dose, slot: c.slot, active: true }); });
    localStorage.removeItem(k("ob")); localStorage.removeItem("steady:ob:guest"); localStorage.removeItem("steady:pending"); S.ob = null;
  }
  function vOnboard() {
    var ob = obState(), a = ob.a, steps = obSteps(a), i = Math.min(ob.i, steps.length - 1), step = steps[i];
    var name = a.display_name ? esc(first(a.display_name)) : "";
    if (step === "welcome") {
      return '<div class="ob welcome"><img class="logo" src="icon.svg" alt=""><h1>Welcome to ' + esc(C.name) + "</h1>" +
        "<p>Weight, food, workouts and sleep in one calm place. We read your trend, not your worst day.</p>" +
        '<ul class="obList"><li>A few quick questions, about a minute</li><li>We work out your calories, protein and sleep for you</li><li>You can change anything later in Settings</li></ul>' +
        '<button class="btn fill wide" data-act="obNext">' + (S.user ? "Let\'s set you up" : "Get started") + "</button>" +
        (S.user ? "" : '<button class="btn ghost wide" data-act="authMode" data-v="in">I already have an account</button>') + "</div>";
    }
    var total = steps.length - 1, h = '<div class="ob"><div class="obTop"><button class="obBackBtn" data-act="obBack" aria-label="Back">‹</button>' +
      '<div class="obseg">' + steps.slice(1).map(function (x, j) { return '<i class="' + (j < i ? "on" : "") + '"></i>'; }).join("") + "</div></div>" +
      '<div class="obStep">Step ' + i + " of " + total + (S.user ? "" : '<button class="link obSignIn" data-act="authMode" data-v="in">Sign in instead</button>') + "</div>";
    var q = "", sub = "", body = "";
    if (step === "name") { q = "What should we call you?"; body = obInput("display_name", "First name is fine", a, 'autocomplete="given-name" required'); }
    else if (step === "sex") { q = "What sex should we use for the calorie math?"; 
      body = opt("sex", "m", "Male", "", a.sex === "m") + opt("sex", "f", "Female", "", a.sex === "f") + opt("sex", "x", "Prefer not to say", "We'll use an average of the two", a.sex === "x"); }
    else if (step === "age") { q = "How old are you" + (name ? ", " + name : "") + "?";  body = obInput("age", "Years", a, 'inputmode="numeric" required'); }
    else if (step === "height") { q = "How tall are you?"; 
      var ft = a.heightIn ? Math.floor(a.heightIn / 12) : "", inch = a.heightIn ? Math.round(a.heightIn % 12) : "";
      body = '<form class="f" data-form="ob" data-k="height"><div class="f2"><label class="fl">Feet<input class="big" name="ft" inputmode="numeric" value="' + ft + '" required autofocus></label>' +
        '<label class="fl">Inches<input class="big" name="in" inputmode="numeric" value="' + inch + '"></label></div><button class="btn fill wide" type="submit">Continue</button></form>'; }
    else if (step === "weight") { q = "What do you weigh right now?";  body = obInput("lb", "Pounds", a, 'inputmode="decimal" required'); }
    else if (step === "activity") { q = "How active is a normal day?"; 
      body = opt("activity", "low", "Mostly sitting", "Desk or classes, under ~5k steps", a.activity === "low") +
        opt("activity", "light", "Lightly active", "Some walking, 1–3 workouts a week", a.activity === "light") +
        opt("activity", "active", "Active", "On your feet a lot or 3–5 workouts a week", a.activity === "active") +
        opt("activity", "very", "Very active", "Physical job or hard training most days", a.activity === "very"); }
    else if (step === "goal") { q = "What's your goal?";
      body = opt("goal", "lose", "Lose weight", "", a.goal === "lose") + opt("goal", "maintain", "Stay where I am", "", a.goal === "maintain") + opt("goal", "gain", "Gain weight", "Build muscle or put on size", a.goal === "gain"); }
    else if (step === "goalLb") { q = "What weight are you aiming for?";  body = obInput("goalLb", "Pounds", a, 'inputmode="decimal" required'); }
    else if (step === "pace") {
      var lose = a.goal === "lose", paces = lose ? [[0.5, "Relaxed", "Easiest to stick to. Hardly feels like a diet."], [1, "Steady", "Most people's sweet spot. Recommended."], [1.5, "Faster", "Noticeable hunger. Keep protein high."], [2, "Aggressive", "Hard to keep up. Best for short stretches."]]
        : [[0.25, "Lean", "Slow gain, mostly muscle if you lift."], [0.5, "Steady", "Recommended for most people."], [1, "Fast", "More fat comes with it."]];
      q = "How fast do you want to go?"; 
      body = paces.map(function (p) {
        var pl = obPlan(Object.assign({}, a, { rate: p[0] }));
        return opt("rate", p[0], p[1] + " · " + p[0] + " lb/wk", p[2], a.rate === p[0], pl ? "<b>" + fmt(pl.kcal, 0) + "</b>kcal/day" + (pl.weeks ? "<i>" + pl.weeks + " wks</i>" : "") : "");
      }).join(""); }
    else if (step === "sleep") {
      var rg = L.sleepRange(a.age); q = "How much sleep do you want to aim for?"; sub = '<span class="rangeChip">Recommended for your age: ' + rg[0] + "–" + rg[1] + " hours</span>";
      body = opt("sleep", 7, "7 hours", "The minimum for most adults. Fine if you wake up rested without an alarm.", a.sleep === 7) +
        opt("sleep", 8, "8 hours", "Recommended for most people. Better recovery, mood and focus.", a.sleep === 8) +
        opt("sleep", 9, "9 hours", "If you train hard, are under 25, or often feel tired in the afternoon.", a.sleep === 9) +
        opt("sleep", "auto", "Not sure, pick for me", "We'll choose from your age and activity, then adjust as you log nights.", a.sleep === "auto"); }
    else if (step === "supps") {
      var chosen = a.supps || [];
      q = "Do you take any supplements?";
      body = '<div class="suppPick">' + SUPP_CAT.map(function (c) {
        var on = chosen.indexOf(c.k) >= 0;
        return '<button class="opt' + (on ? " on" : "") + (c.rec ? " rec" : "") + '" data-act="obSupp" data-v="' + c.k + '"><b>' + c.name + (c.rec ? ' <span class="recTag">Recommended</span>' : "") + "</b><span>" + c.why + '</span><em class="tick">' + (on ? svg("check") : "") + "</em></button>";
      }).join("") + '</div><button class="btn fill wide" style="margin-top:16px" data-act="obNext">' + (chosen.length ? "Continue" : "I don't take any") + "</button>";
    }
    else if (step === "plan") {
      var pl = obPlan(a), need = a.sleep === "auto" ? ((L.num(a.age) || 25) < 26 || a.activity === "very" ? 9 : 8) : (L.num(a.sleep) || 8);
      q = (name ? name + ", here's" : "Here's") + " your plan";
      if (!pl) { body = '<div class="empty">Something\'s missing. Go back and check your answers.</div>'; }
      else {
        var gDate = pl.weeks ? new Date(Date.now() + pl.weeks * 7 * 864e5).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : null;
        var diff = Math.abs(pl.maintenance - pl.kcal);
        var facts = [["You burn", fmt(pl.maintenance, 0) + " kcal/day"]];
        if (a.goal !== "maintain") facts.push([a.goal === "gain" ? "Surplus" : "Deficit", (a.goal === "gain" ? "+" : "−") + fmt(diff, 0) + " kcal/day"], ["Pace", a.rate + " lb/week"]);
        if (gDate) facts.push(["Reach " + fmt(L.num(a.goalLb)) + " lb", gDate]);
        facts.push(["Sleep goal", need + " hours"]);
        if ((a.supps || []).length) facts.push(["Supplements", (a.supps || []).map(function (k2) { return SUPP_CAT.filter(function (x) { return x.k === k2; })[0].short; }).join(", ")]);
        body = '<form class="f" data-form="onboard"><div class="sheet center"><div class="lab">Daily calories</div><div class="big">' + fmt(pl.kcal, 0) + "</div>" +
          '<div class="hs3 obMacros"><div><div class="lab">Protein</div><div class="v">' + pl.protein + ' g</div></div><div><div class="lab">Carbs</div><div class="v">' + pl.carbs + ' g</div></div><div><div class="lab">Fat</div><div class="v">' + pl.fat + " g</div></div></div>" +
          '<div class="facts">' + facts.map(function (f) { return '<div class="fact"><span>' + f[0] + "</span><b>" + esc(f[1]) + "</b></div>"; }).join("") + "</div>" +
          (pl.floored ? '<div class="warnBox">Kept at a safe minimum, so it may go a little slower.</div>' : "") +
          ((a.supps || []).indexOf("creatine") < 0 ? '<div class="tipBox"><b>Worth adding: creatine</b>5 g a day helps strength and muscle and is one of the safest, best-studied supplements. <button class="link" type="button" data-act="obAddCreatine">Add it</button></div>' : "") + "</div>" +
          '<details class="sheet"><summary>Adjust the numbers</summary><div class="f2" style="margin-top:10px"><label class="fl">Calories<input name="kcal_target" inputmode="numeric" value="' + pl.kcal + '"></label>' +
          '<label class="fl">Protein (g)<input name="protein_target" inputmode="numeric" value="' + pl.protein + '"></label></div>' +
          '<label class="fl">Sleep (hours)<input name="sleep_need_h" inputmode="decimal" value="' + need + '"></label></details>' +
                    '<button class="btn fill wide" type="submit">' + (S.user ? "Start tracking" : "Looks good") + "</button></form>";
      }
    }
    else if (step === "account") {
      q = "Save your plan"; sub = "Create your account so your progress is saved on every device.";
      body = '<form class="sheet f" data-form="obAccount"><label class="fl">First name<input name="name" value="' + esc(a.display_name || "") + '" autocomplete="given-name" required></label>' +
        '<label class="fl">Email<input name="email" type="email" autocomplete="email" required></label>' +
        '<label class="fl">Password<input name="password" type="password" minlength="8" autocomplete="new-password" required></label>' +
        '<label class="fl">Confirm password<input name="password2" type="password" minlength="8" autocomplete="new-password" required></label>' +
        '<div class="err" id="authErr"></div><button class="btn fill wide" type="submit">Create account</button></form>';
    }
    return h + "<h2 class=\"obQ\">" + q + "</h2>" + (sub ? '<p class="t2 obSub">' + sub + "</p>" : "") + '<div class="obBody">' + body + "</div></div>";
  }

  function activeSupps() { return (S.rows.supps || []).filter(function (x) { return x.active !== false; }); }
  function suppCard(d) {
    var list = activeSupps(); if (!list.length) return "";
    var taken = {}; (S.rows.supp_log || []).forEach(function (r) { if (r.date === d) taken[r.supp_id] = 1; });
    var n = list.filter(function (x) { return taken[x.id]; }).length;
    return '<div class="sheet"><div class="cardHead"><h3>Supplements</h3><span class="chip">' + n + " of " + list.length + '</span></div><div class="supps">' + list.map(function (x) {
      return '<button class="supp' + (taken[x.id] ? " on" : "") + '" data-act="suppTick" data-id="' + esc(x.id) + '" data-d="' + d + '"><span class="sbox">' + (taken[x.id] ? svg("check") : "") + '</span><span class="grow"><b>' + esc(x.name) + "</b>" + (x.dose ? "<i>" + esc(x.dose) + "</i>" : "") + "</span></button>";
    }).join("") + "</div></div>";
  }
  function suppStreak(id, t) {
    var on = {}; (S.rows.supp_log || []).forEach(function (r) { if (r.supp_id === id) on[r.date] = 1; });
    var d = on[t] ? t : L.addDays(t, -1), n = 0; while (on[d]) { n++; d = L.addDays(d, -1); }
    var best = 0, run = 0; for (var i = 119; i >= 0; i--) { if (on[L.addDays(t, -i)]) { run++; best = Math.max(best, run); } else run = 0; }
    var last30 = 0, grid = ""; for (var j = 29; j >= 0; j--) { var dd = L.addDays(t, -j); if (on[dd]) last30++; grid += '<i class="' + (on[dd] ? "on" : "") + (dd === t ? " now" : "") + '"></i>'; }
    return { streak: n, best: best, last30: last30, grid: grid };
  }
  function suppInfo(name) { var n = String(name || "").toLowerCase(); return SUPP_CAT.filter(function (c) { return n.indexOf(c.short.toLowerCase().split(" ")[0]) >= 0; })[0] || null; }
  function suppTab(d, t) {
    var list = activeSupps(), taken = {}, h = "";
    (S.rows.supp_log || []).forEach(function (r) { if (r.date === d) taken[r.supp_id] = 1; });
    if (list.length) {
      var hero = list.filter(function (x) { return /creatine/i.test(x.name); })[0] || list[0], st = suppStreak(hero.id, t), badges = [7, 14, 30, 60, 100], next = badges.filter(function (b) { return b > st.streak; })[0];
      h += '<div class="sheet suppHero"><div class="row"><div class="shRing">' + ring(next ? st.streak / next : 1, 96, 9, "var(--accent)", '<b>' + st.streak + "</b><span>days</span>") + '</div><div class="grow"><div class="lab">' + esc(hero.name) + ' streak</div><div class="t1 shBig">' +
        (next ? (next - st.streak) + " day" + (next - st.streak === 1 ? "" : "s") + " to your " + next + "-day badge" : "Every badge earned") + '</div><div class="facts"><div class="fact"><span>Best</span><b>' + st.best + (st.best === 1 ? ' day' : ' days') + '</b></div><div class="fact"><span>Last 30 days</span><b>' + st.last30 + " of 30</b></div></div></div></div>" +
        '<div class="hgrid shGrid">' + st.grid + "</div></div>";
      var n = list.filter(function (x) { return taken[x.id]; }).length;
      h += '<div class="cardHead" style="margin:4px 4px 8px"><h3>' + (d === t ? "Today" : esc(L.dayLabel(d))) + '</h3><span class="chip' + (n === list.length ? " on" : "") + '">' + n + " of " + list.length + " taken</span></div>";
      [["morning", "Morning"], ["any", "Any time"], ["night", "Night"]].forEach(function (sl) {
        var part = list.filter(function (x) { return (x.slot || "any") === sl[0]; }); if (!part.length) return;
        h += '<div class="sheet"><div class="lab" style="margin-bottom:6px">' + sl[1] + '</div><div class="supps">' + part.map(function (x) {
          var ss = suppStreak(x.id, t), info = suppInfo(x.name);
          return '<div class="suppRow' + (taken[x.id] ? " on" : "") + '"><button class="sbox" data-act="suppTick" data-id="' + esc(x.id) + '" data-d="' + d + '" aria-label="Took ' + esc(x.name) + '">' + (taken[x.id] ? svg("check") : "") + "</button>" +
            '<button class="grow sinfo" data-act="suppEdit" data-id="' + esc(x.id) + '"><b>' + esc(x.name) + "</b><i>" + esc([x.dose, ss.streak ? ss.streak + "-day streak" : "", ss.last30 + " of 30"].filter(Boolean).join(" · ")) + "</i>" + (info ? '<span class="swhy">' + esc(info.why) + "</span>" : "") + "</button>" + svg("chevR", "chev") + "</div>";
        }).join("") + "</div></div>";
      });
    } else h += '<div class="sheet"><div class="empty">No supplements yet. Add what you take and check them off here each day.</div></div>';
    var have = {}; list.forEach(function (x) { have[x.name.toLowerCase()] = 1; });
    var quick = SUPP_CAT.filter(function (c) { return !have[c.name.toLowerCase()] && !list.some(function (x) { return suppInfo(x.name) === c; }); });
    h += '<div class="sheet"><div class="cardHead"><h3>Add a supplement</h3></div>' + (quick.length ? '<div class="chips">' + quick.map(function (c) { return '<button class="chip' + (c.rec ? " on" : "") + '" data-act="suppQuick" data-v="' + c.k + '">+ ' + c.short + (c.rec ? " (recommended)" : "") + "</button>"; }).join("") + "</div>" : "") +
      '<button class="btn fill wide" style="margin-top:12px" data-act="suppEdit">+ Add your own</button></div>';
    return h + '<div class="hint" style="text-align:center">General information, not medical advice. Check doses with your doctor.</div>';
  }
  function suppModal(id) {
    var x = id ? (S.rows.supps || []).filter(function (r) { return r.id === id; })[0] : null, sl = x ? x.slot || "any" : "morning";
    openModal('<form class="f" data-form="supp">' + (x ? '<input type="hidden" name="id" value="' + esc(x.id) + '">' : "") + "<h3>" + (x ? "Edit supplement" : "Add a supplement") + '</h3><label class="fl">Name<input name="name" maxlength="60" required value="' + (x ? esc(x.name) : "") + '"></label>' +
      '<div class="f2"><label class="fl">Dose<input name="dose" maxlength="80" placeholder="e.g. 5 g" value="' + (x && x.dose ? esc(x.dose) : "") + '"></label><label class="fl">When<select name="slot">' + [["morning", "Morning"], ["any", "Any time"], ["night", "Night"]].map(function (o) { return '<option value="' + o[0] + '"' + (o[0] === sl ? " selected" : "") + ">" + o[1] + "</option>"; }).join("") + "</select></label></div>" +
      '<button class="btn fill wide" type="submit">Save</button>' + (x ? '<button class="btn ghost wide danger" type="button" data-act="suppOff" data-id="' + esc(x.id) + '">Stop taking this</button>' : "") + "</form>");
  }
  function weekStrip(t, sel) {
    var logged = {}; loggedDates().forEach(function (d) { logged[d] = 1; });
    var h = '<div class="week">';
    for (var i = 6; i >= 0; i--) {
      var d = L.addDays(t, -i), wd = new Date(L.dayNumber(d) * 864e5).toLocaleDateString("en-US", { weekday: "narrow", timeZone: "UTC" });
      h += '<button class="wday' + (d === sel ? " sel" : "") + '" data-act="pickDay" data-d="' + d + '"><div class="d">' + wd + '</div><div class="c' + (logged[d] ? " done" : "") + (d === t ? " today" : "") + '">' + (logged[d] ? svg("check") : d.slice(8).replace(/^0/, "")) + "</div></button>";
    }
    return h + "</div>";
  }
  function pill(href, color, pct, ic, label, value) {
    return '<a class="pill" href="' + href + '" style="--c:' + color + ";--p:" + Math.round(Math.max(0, Math.min(1, pct || 0)) * 100) + '%"><span class="pi">' + svg(ic) + '</span><span class="pt"><span>' + label + "</span><b>" + value + "</b></span></a>";
  }
  function habitGrid(title, days, t, href) {
    var set = {}, week = 0; days.forEach(function (d) { set[d] = 1; });
    for (var j = 0; j < 7; j++) if (set[L.addDays(t, -j)]) week++;
    var cells = "";
    for (var i = 29; i >= 0; i--) { var d = L.addDays(t, -i); cells += '<i class="' + (set[d] ? "on" : "") + (d === t ? " now" : "") + '"></i>'; }
    return '<a class="habit" href="' + href + '"><div class="hh">' + title + '</div><div class="hs">Last 30 days</div><div class="hgrid">' + cells + '</div><div class="hf"><b>' + week + "/7</b> this week " + svg("chevR", "chev") + "</div></a>";
  }
  function calorieCard(p, tot, compact) {
    var target = L.num(p.kcal_target) || 0, left = target - tot.kcal;
    function macro(label, v, tg, color) {
      var leftTxt = tg ? (v <= tg ? fmt(tg - v, 0) + " g left" : fmt(v - tg, 0) + " g over") : "no target";
      return '<div class="macro">' + ring(tg ? v / tg : 0, 64, 10, color, fmt(v, 0)) + '<div class="t1">' + label + '</div><div class="t2">' + leftTxt + "</div></div>";
    }
    return '<div class="sheet">' + ring(target ? tot.kcal / target : 0, 168, 9, left < 0 ? "var(--warm)" : "var(--accent)", '<div class="big" style="font-size:38px">' + fmt(Math.abs(left), 0) + '</div><div class="t2">' + (left >= 0 ? "kcal left" : "kcal over") + "</div>") +
      '<div class="row sp t2"><span>' + fmt(tot.kcal, 0) + " eaten</span><span>target " + fmt(target, 0) + "</span></div>" +
      (compact ? "" : '<div class="macros">' + macro("Protein", tot.p, L.num(p.protein_target), "var(--protein)") + macro("Carbs", tot.c, L.num(p.carb_target), "var(--carbs)") + macro("Fat", tot.f, L.num(p.fat_target), "var(--fat)") + "</div>") + "</div>";
  }

  function vHome() {
    var p = S.profile, t = today(), d = S.foodDate || t, ws = weightStats(), rows = foodOn(d), tot = L.dayTotals(rows);
    var streak = L.streak(loggedDates(), t), open = openSleep();
    var night = L.sleepByDay(S.rows.sleep_log, tz()).filter(function (n) { return n.date === d; })[0];
    var kt = L.num(p.kcal_target) || 0, left = kt - tot.kcal, need = L.num(p.sleep_need_h) || 8;
    var wkSets = {}; S.rows.sets.forEach(function (x) { if (x.date > L.addDays(t, -7)) wkSets[x.date] = 1; });
    var nW = Object.keys(wkSets).length, wDay = S.rows.weights.filter(function (w) { return w.date === d; })[0];
    var title = d === t ? "Today" : L.dayLabel(d);
    var h = '<div class="hd home"><div><div class="kick">' + esc(new Date(L.dayNumber(d) * 864e5).toLocaleDateString("en-US", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" })) + '</div><h2>' + esc(title) + '</h2></div><div class="row">' +
      (d !== t ? '<button class="chip" data-act="pickDay" data-d="' + t + '">Back to today</button>' : "") + '<a class="avatar" href="#/settings" aria-label="Settings">' + esc(first(p.display_name).charAt(0).toUpperCase()) + "</a></div></div>";
    h += weekStrip(t, d);
    h += '<div class="homeHero"><a class="heroRing" href="#/food">' + ring(kt ? tot.kcal / kt : 0, 168, 10, left < 0 ? "var(--warm)" : "var(--accent)", '<div class="big">' + fmt(Math.abs(left), 0) + '</div><div class="lab">' + (left >= 0 ? "kcal left" : "kcal over") + "</div>") + '</a><div class="pills">' +
      pill("#/food", "var(--protein)", L.num(p.protein_target) ? tot.p / L.num(p.protein_target) : 0, "bolt", "Protein", fmt(tot.p, 0) + "<small> / " + fmt(L.num(p.protein_target) || 0, 0) + " g</small>") +
      pill("#/weight", "var(--trend)", 1, "scale", "Weight", wDay ? fmt(L.num(wDay.lb)) + "<small> lb</small>" : ws.trendLb !== null ? fmt(ws.trendLb) + "<small> lb</small>" : "–") +
      pill("#/sleep", "var(--sleep)", night ? night.hours / need : 0, "moon", "Sleep", open ? "Asleep" : night ? L.fmtHours(night.hours) : "–") + "</div></div>";
    h += '<div class="pills two">' +
      pill("#/food", "var(--carbs)", L.num(p.carb_target) ? tot.c / L.num(p.carb_target) : 0, "grain", "Carbs", fmt(tot.c, 0) + "<small> / " + fmt(L.num(p.carb_target) || 0, 0) + " g</small>") +
      pill("#/food", "var(--fat)", L.num(p.fat_target) ? tot.f / L.num(p.fat_target) : 0, "drop", "Fat", fmt(tot.f, 0) + "<small> / " + fmt(L.num(p.fat_target) || 0, 0) + " g</small>") +
      pill("#/train", "var(--fat)", nW / 4, "dumbbell", "Workouts", nW + "<small> this week</small>") +
      pill("#/home", "var(--warm)", Math.min(1, streak / 30), "flame", "Streak", streak + "<small> days</small>") + "</div>";
    h += '<div class="actions"><a class="btn fill" href="#/food/add">+ Log food</a><a class="btn" href="#/train">Start workout</a>' +
      (open ? '<button class="btn" data-act="wake">I\'m awake</button>' : '<button class="btn" data-act="logWeight">Weigh in</button>') + "</div>";
    var rp = L.dayReport(S.rows, p, d, tz()), late = d !== t || new Date().getHours() >= 17;
    h += '<a class="sheet repCard" href="#/report"><div class="repTop">' + ring(rp.of ? rp.score / rp.of : 0, 64, 10, "var(--accent)", '<b class="rs">' + rp.score + "/" + rp.of + "</b>") + '<div class="grow"><div class="repKick">' + (late ? (d === t ? "Today's report" : "Report") : "Your day so far") + '</div><div class="repFix">' + esc(rp.fix) + "</div></div>" + svg("chevR", "chev") + "</div></a>";
    h += '<div class="sheet"><div class="cardHead"><h3>' + (d === t ? "Today's food" : "Food") + '</h3><a class="link" href="#/food">See all</a></div><div class="list">' + MEALS.map(function (m) {
      var mr = rows.filter(function (r) { return (MEALS.indexOf(r.meal) >= 0 ? r.meal : "Snack") === m; }), mt = L.dayTotals(mr);
      return '<a class="row" href="#/food/add?meal=' + m + '">' + icon(MEAL_IC[m][0], mr.length ? MEAL_IC[m][1] : "c2") + '<div class="grow"><div class="t1">' + m + '</div>' + (mr.length ? '<div class="t2">' + mealSummary(mr) + "</div>" : "") + '</div><div class="kc">' + (mr.length ? fmt(mt.kcal, 0) : '<span class="plus">+</span>') + "</div></a>";
    }).join("") + "</div></div>";
    var wDays = S.rows.weights.map(function (w) { return w.date; }), fDays = S.rows.food_log.map(function (r) { return r.date; });
    h += suppCard(d);
    h += '<div class="habits">' + habitGrid("Weigh-ins", wDays, t, "#/weight") + habitGrid("Food logging", fDays, t, "#/food") + "</div>";
    return h;
  }

  function dayNav(d, t) {
    return '<span class="daychip"><button data-act="foodDay" data-v="-1" aria-label="Previous day">‹</button><span>' + esc(prettyDate(d)) + '</span><button data-act="foodDay" data-v="1" aria-label="Next day"' + (d >= t ? " disabled" : "") + ">›</button></span>";
  }
  var MEAL_TINT = { Breakfast: "#F2A33A", Lunch: "#2FB58A", Dinner: "#6C5CE7", Snack: "#E8598B" };
  function vFood() {
    var p = S.profile, t = today(), d = S.foodDate || t, rows = foodOn(d), tot = L.dayTotals(rows), target = L.num(p.kcal_target) || 0;
    var h = header("Food", dayNav(d, t)) + weekStrip(t, d) + '<div style="margin:2px 0 14px">' + seg("foodTab", [["log", "Log"], ["supps", "Supplements"]], S.foodTab || "log") + "</div>";
    if (S.foodTab === "supps") return h + suppTab(d, t);
    h += calorieCard(p, tot);
    // last 7 days against the target
    var bars = "", hit = 0;
    for (var i = 6; i >= 0; i--) {
      var dd = L.addDays(d, -i), k = L.dayTotals(foodOn(dd)).kcal, pct = target ? Math.min(1.25, k / target) : 0, over = target && k > target * 1.05, ok = k && !over;
      if (ok) hit++;
      bars += '<button class="kbar' + (dd === d ? " sel" : "") + '" data-act="pickDay" data-d="' + dd + '"><span class="kcol"><i class="' + (over ? "over" : k ? "ok" : "") + '" style="height:' + Math.max(k ? 6 : 0, pct / 1.25 * 100).toFixed(0) + '%"></i></span><b>' + new Date(L.dayNumber(dd) * 864e5).toLocaleDateString("en-US", { weekday: "narrow", timeZone: "UTC" }) + "</b></button>";
    }
    h += '<div class="sheet"><div class="cardHead"><h3>This week</h3><span class="chip">' + hit + "/7 on target</span></div><div class=\"kbars\"><span class=\"kline\"></span>" + bars + "</div></div>";
    var yRows = foodOn(L.addDays(d, -1));
    MEALS.forEach(function (m) {
      var mr = rows.filter(function (r) { return (MEALS.indexOf(r.meal) >= 0 ? r.meal : "Snack") === m; }).sort(function (a, b) { return (a.time || "") < (b.time || "") ? -1 : 1; });
      var ym = yRows.filter(function (r) { return r.meal === m; }), mt = L.dayTotals(mr);
      h += '<div class="sheet meal" style="--mc:' + MEAL_TINT[m] + '"><div class="mealHead"><span class="mic">' + svg(MEAL_IC[m][0]) + '</span><div class="grow"><div class="mname">' + m + "</div>" +
        (mr.length ? '<div class="mmac"><span class="p">' + fmt(mt.p, 0) + 'P</span><span class="c">' + fmt(mt.c, 0) + 'C</span><span class="f">' + fmt(mt.f, 0) + "F</span></div>" : "") + "</div>" +
        (mr.length ? '<div class="mk"><b>' + fmt(mt.kcal, 0) + "</b>kcal</div>" : "") + '<a class="madd" href="#/food/add?meal=' + m + '" aria-label="Add to ' + m + '">' + svg("plus") + "</a></div>";
      if (mr.length) h += '<div class="mlist">' + mr.map(function (r) {
          return '<div class="mrow"><div class="grow"><div class="t1">' + esc(r.name) + '</div><div class="msub">' + (r.grams ? fmt(L.num(r.grams), 0) + " g · " : "") + fmt(L.num(r.p), 0) + " g protein</div></div><b class=\"num\">" + fmt(L.num(r.kcal), 0) + '</b><button class="x" data-act="del" data-t="food_log" data-id="' + r.id + '" aria-label="Delete">×</button></div>';
        }).join("") + "</div>";
      else if (ym.length) h += '<button class="btn ghost wide mcopy" data-act="copyMeal" data-v="' + m + '">Copy yesterday\'s ' + m.toLowerCase() + "</button>";
      h += "</div>";
    });
    return h;
  }

  function vFoodAdd() {
    var meal = (location.hash.match(/meal=(\w+)/) || [])[1] || S.addMeal || mealNow();
    if (MEALS.indexOf(meal) < 0) meal = mealNow(); S.addMeal = meal;
    var h = '<a class="back" href="#/food">‹ Food</a>' + header("Add food", "", "Adding to " + esc(meal) + (S.foodDate ? " on " + esc(L.dayLabel(S.foodDate)) : " today"));
    h += '<div class="search" style="margin-bottom:12px">' + svg("search") + '<input id="foodSearch" placeholder="Search your foods" autocomplete="off"></div>';
    h += '<div class="row" style="gap:8px;margin-bottom:12px"><button class="btn fill grow" data-act="scan">Scan barcode</button></div>';
    h += '<div style="margin-bottom:12px">' + seg("addMeal", MEALS.map(function (m) { return [m, m]; }), meal, "sm") + "</div>";
    var foods = S.rows.foods.slice().sort(function (a, b) { return a.name.localeCompare(b.name); });
    if (foods.length) h += '<div class="sheet"><div class="lab" style="margin-bottom:6px">Your foods</div><div class="list">' + foods.map(function (f) {
      return '<div class="row" data-name="' + esc(f.name.toLowerCase()) + '"><div class="grow"><div class="t1">' + esc(f.name) + '</div><div class="t2">' + esc(f.serving_name || "1 serving") + " · " + fmt(L.foodFor(f, f.serving_g || 100).kcal, 0) + ' kcal</div></div><button class="plus" data-act="logFood" data-id="' + f.id + '" aria-label="Log ' + esc(f.name) + '">' + svg("plus") + "</button></div>";
    }).join("") + "</div></div>";
    var recent = L.recentFoods(S.rows.food_log, 10);
    if (recent.length) h += '<div class="sheet"><div class="lab" style="margin-bottom:6px">Recent</div><div class="list">' + recent.map(function (r) {
      return '<div class="row" data-name="' + esc(r.name.toLowerCase()) + '"><div class="grow"><div class="t1">' + esc(r.name) + '</div><div class="t2">' + (r.grams ? fmt(L.num(r.grams), 0) + " g · " : "") + fmt(L.num(r.kcal), 0) + " kcal · " + fmt(L.num(r.p), 0) + ' g protein</div></div><button class="plus" data-act="relog" data-id="' + r.id + '" aria-label="Log ' + esc(r.name) + ' again">' + svg("plus") + "</button></div>";
    }).join("") + "</div></div>";
    h += '<form class="sheet f" data-form="quick"><h3>New food</h3>' +
      '<label class="fl">Name<input name="name" id="quickName" required placeholder="e.g. Chicken burrito bowl"></label>' +
      '<div class="f2"><label class="fl">Calories<input name="kcal" inputmode="numeric" required></label><label class="fl">Protein (g)<input name="p" inputmode="decimal"></label></div>' +
      '<div class="f2"><label class="fl">Carbs (g)<input name="c" inputmode="decimal"></label><label class="fl">Fat (g)<input name="f" inputmode="decimal"></label></div>' +
      '<label class="row t2" style="gap:10px"><input type="checkbox" name="save" checked> Save to my foods for next time</label>' +
      '<button class="btn fill wide" type="submit">Log it</button></form>';
    return h;
  }

  function bodySeg(cur) { return '<div style="margin:-4px 0 14px">' + seg("bodyTab", [["weight", "Weight"], ["sleep", "Sleep"]], cur) + "</div>"; }
  var RANGES = { "7D": 7, "30D": 30, "90D": 90, "1Y": 365, "All": 0 };
  function vWeight() {
    var p = S.profile, t = today(), ws = weightStats(), start = L.num(p.baseline_lb) || (ws.series[0] && ws.series[0].trend);
    var bestEver = L.dailyLowest(S.rows.weights).reduce(function (m, e) { return m === null || e.lb < m ? e.lb : m; }, null);
    // Happy Scale moves milestones on your best (lowest) weigh-in, not the moving average
    var ms = L.milestones(start, p.goal_lb, bestEver, 10), best = L.tenDayBest(S.rows.weights, t);
    var latest = S.rows.weights.slice().sort(function (a, b) { return a.date + (a.time || "") < b.date + (b.time || "") ? 1 : -1; })[0];
    var h = header("Weight", '<button class="chip" data-act="logWeight">+ Log</button>') + bodySeg("weight");
    // 1. Happy Scale's top row: latest weigh-in, moving average (the hero), 10-day best
    h += '<div class="sheet"><div class="hs3"><div><div class="lab">Latest</div><div class="v">' + (latest ? fmt(L.num(latest.lb)) : "–") + '</div><div class="t2">' + (latest ? esc(prettyDate(latest.date)) : "") + '</div></div>' +
      '<div class="hero"><div class="lab">Moving average</div><div class="big">' + (ws.trendLb !== null ? fmt(ws.trendLb) : "–") + '</div><div class="t2">' + (start && ws.trendLb !== null && ws.daysUsed > 1 ? fmt(Math.abs(start - ws.trendLb)) + " lb " + (ws.trendLb <= start ? "lost" : "gained") + " total" : "trend weight") + "</div></div>" +
      '<div><div class="lab">10-day best</div><div class="v">' + (best ? fmt(best.lb) : "–") + '</div><div class="t2">' + (best ? esc(L.dayLabel(best.date).replace(/^\w+, /, "")) : "") + "</div></div></div></div>";
    // 2. Milestone ring: progress through the current milestone; tap to cycle what the centre shows
    if (ms) {
      var view = S.msView || 0, centre;
      if (ms.next === null) centre = '<div class="lab">Goal reached</div><div class="big">' + fmt(ws.trendLb) + "</div>";
      else if (view === 0) centre = '<div class="lab">Milestone ' + ms.current + '</div><div class="big">' + Math.round(ms.progress * 100) + '<small>%</small></div><div class="t2">complete</div>';
      else if (view === 1) centre = '<div class="lab">Milestone ' + ms.current + '</div><div class="big">' + fmt(ms.toNext) + '<small>lb</small></div><div class="t2">to go to ' + fmt(ms.next) + "</div>";
      else centre = '<div class="lab">Goal ' + fmt(L.num(p.goal_lb)) + '</div><div class="big">' + Math.round(ms.overall * 100) + '<small>%</small></div><div class="t2">' + fmt(ms.toGoal) + " lb to go</div>";
      h += '<div class="sheet center"><div class="cardHead"><h3>Milestones</h3><span class="t2">' + ms.done + " of " + ms.total + " done</span></div>" +
        '<button class="ringBtn" data-act="msView" aria-label="Show another view">' + ring(ms.progress, 200, 8, "var(--accent)", centre) + "</button>" +
        '<div class="msdots">' + ms.list.map(function (x, i) { return '<i class="' + (i < ms.done ? "on" : i === ms.done ? "cur" : "") + '"></i>'; }).join("") + "</div>" +
        '<div class="msFoot"><div><b>' + fmt(ms.size) + '</b><span>lb each</span></div><div><b>' + fmt(start) + " → " + fmt(L.num(p.goal_lb)) + '</b><span>start → goal</span></div><div><b>' + fmt(bestEver) + "</b><span>best weigh-in</span></div></div></div>";
    } else {
      h += '<div class="sheet"><h3>Milestones</h3><div class="empty" style="margin-top:6px">Set a goal weight in <a class="link" href="#/settings">Settings</a> and your goal is split into 10 milestones.</div></div>';
    }
    // 3. Chart
    var days = RANGES[S.wRange] === undefined ? 90 : RANGES[S.wRange], from = days ? L.addDays(t, -days) : "0000-01-01";
    var sr = ws.series.filter(function (x) { return x.date >= from; }), readings = S.wMode === "readings";
    h += '<div class="sheet"><div class="cardHead"><h3>Weight chart</h3>' + seg("wMode", [["trend", "Trend"], ["readings", "Readings"]], readings ? "readings" : "trend", "sm") + "</div>" +
      (sr.length ? ecBox("ecWeight", 280, weightSpec(sr, readings, ms && ms.next !== null ? ms.next : null, ws.daysUsed >= 7 ? ws.pacePerWeek : 0, days, t),
        lineChart(sr.map(function (x) { return { date: x.date, y: x.lb }; }), readings ? [] : sr.map(function (x) { return { date: x.date, y: x.trend }; }), { dp: 0, readings: readings, label: "Weight", h: 260 })) : '<div class="empty">Log a weigh-in to see your chart.</div>') +
      seg("wRange", Object.keys(RANGES).map(function (r) { return [r, r]; }), S.wRange in RANGES ? S.wRange : "90D", "sm") + "</div>";
    // 4. Trends
    if (ws.series.length) {
      var now = ws.trendLb, first0 = ws.series[0].trend;
      var lost = function (n) { var v = n ? trendAt(ws.series, L.addDays(ws.series[ws.series.length - 1].date, -n)) : first0; if (v === null) v = first0; return v - now; };
      h += '<div class="sheet"><div class="cardHead"><h3>Weight trends</h3></div><div class="tiles">' +
        [[7, "7 days"], [30, "30 days"], [90, "90 days"], [0, "all time"]].map(function (x) { var v = lost(x[0]); return '<div><div class="v">' + fmt(Math.abs(v), 1) + '</div><div class="t2">' + (v < -0.05 ? "gained" : "lost") + ", " + x[1] + "</div></div>"; }).join("") + "</div></div>";
    }
    // 5. Predictions at three rates
    var rt = L.rates(ws.series, p.commit_rate === undefined || p.commit_rate === null ? 1 : p.commit_rate, ws.daysUsed >= 7 ? ws.pacePerWeek : null);
    var rk = S.rateKey || "commitment", rv = rt[rk];
    h += '<div class="sheet"><div class="cardHead"><h3>Predictions</h3><span class="t2">lb a week</span></div>' +
      '<div class="seg sm rates">' + [["commitment", "Commitment"], ["current", "Current"], ["overall", "Overall"]].map(function (x) { var v = rt[x[0]]; return '<button data-act="rateKey" data-v="' + x[0] + '" class="' + (rk === x[0] ? "on" : "") + '">' + x[1] + "<b>" + (v === null ? "–" : fmt(v, 2)) + "</b></button>"; }).join("") + "</div>";
    if (ms && ws.trendLb !== null) {
      var targets = ms.list.slice(ms.done, ms.done + 2); if (targets.indexOf(L.num(p.goal_lb)) < 0) targets.push(L.num(p.goal_lb));
      h += '<div class="list" style="margin-top:10px">' + targets.map(function (x, i) {
        var d = L.dateAt(ws.trendLb, x, rv, t);
        return '<div class="row sp"><div><div class="t1 num">' + fmt(x) + ' lb</div><div class="t2">' + (x === L.num(p.goal_lb) ? "Goal" : "Milestone " + (ms.done + 1 + i)) + '</div></div><div class="t2">' + (d ? esc(L.dayLabel(d)) + ", " + d.slice(0, 4) : rv === null ? "needs a week of data" : "not at this rate") + "</div></div>";
      }).join("") + "</div>";
    } else h += '<div class="empty" style="margin-top:8px">Set a goal to see when you\'ll reach each milestone.</div>';
    h += '<div class="hint" style="margin-top:8px">Commitment is the rate you set in Settings. Current is your last 3 weeks. Overall is since you started.</div></div>';
    // 6. Logbook (Happy Scale style, like the Personal App): last 7 weigh-ins, full list on its own screen
    h += '<div class="sheet"><div class="cardHead"><h3>Logbook</h3><a class="chip" href="#/logbook">See all</a></div>' + logRows(ws, 7, false) + "</div>";
    return h;
  }



  // ---------- Reports ----------
  function repLines(lines) {
    return '<div class="rlines">' + lines.map(function (l) { return '<div class="rline"><i class="dot ' + l.s + '"></i><div class="grow"><div class="rk">' + esc(l.k) + "</div>" + (l.note ? '<div class="rn">' + esc(l.note) + "</div>" : "") + '</div><b class="rv">' + esc(l.v) + "</b></div>"; }).join("") + "</div>";
  }
  function vReport() {
    var p = S.profile, t = today(), d = S.foodDate || t, mode = S.repMode || "day", h = header("Report", mode === "day" ? dayNav(d, t) : "") + seg("repMode", [["day", "Day"], ["week", "Week"]], mode);
    if (mode === "day") {
      var r = L.dayReport(S.rows, p, d, tz());
      h += '<div class="sheet repHero">' + ring(r.of ? r.score / r.of : 0, 120, 9, "var(--accent)", '<div class="big" style="font-size:34px">' + r.score + '<small>/' + r.of + "</small></div>") +
        '<div class="grow"><div class="lab">' + esc(prettyDate(d)) + '</div><div class="mid">' + (r.score >= r.of - 1 ? "Strong day" : r.score >= Math.ceil(r.of / 2) ? "Solid day" : "Room to improve") + "</div>" +
        (r.wins.length ? '<div class="wins">' + r.wins.map(function (w) { return '<span class="win">' + esc(w) + "</span>"; }).join("") + "</div>" : "") + "</div></div>";
      h += '<div class="sheet">' + repLines(r.lines) + "</div>";
      h += '<div class="sheet focus"><div class="lab">' + (d === t ? "For tomorrow" : "Next time") + '</div><div class="ft">' + esc(r.fix) + "</div></div>";
    } else {
      var w = L.weekReport(S.rows, p, t, tz()), f = function (x) { return new Date(L.dayNumber(x) * 864e5).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }); };
      h += '<div class="sheet repHero">' + ring(w.of ? w.score / w.of : 0, 120, 9, "var(--accent)", '<div class="big" style="font-size:34px">' + w.score + '<small>/' + w.of + "</small></div>") +
        '<div class="grow"><div class="lab">' + f(w.start) + " – " + f(w.end) + '</div><div class="mid">' + (w.score >= w.of - 1 ? "Strong week" : w.score >= Math.ceil(w.of / 2) ? "Solid week" : "Room to improve") + "</div>" +
        (w.wins.length ? '<div class="wins">' + w.wins.map(function (x) { return '<span class="win">' + esc(x) + "</span>"; }).join("") + "</div>" : "") + "</div></div>";
      h += '<div class="sheet"><div class="wdays">' + w.days.map(function (x) {
        var kT = L.num(p.kcal_target) || 0, st = !x.n ? "none" : x.t.kcal > kT * 1.1 ? "bad" : x.t.kcal < kT * 0.7 ? "ok" : "good";
        return '<button class="wd" data-act="repDay" data-d="' + x.d + '"><b>' + new Date(L.dayNumber(x.d) * 864e5).toLocaleDateString("en-US", { weekday: "short", timeZone: "UTC" }) + '</b><i class="dot big ' + st + '"></i><span>' + (x.n ? fmt(x.t.kcal, 0) : "–") + "</span></button>";
      }).join("") + "</div>" + (w.best ? '<div class="bestDay">Best day: <b>' + esc(prettyDate(w.best)) + "</b></div>" : "") + "</div>";
      h += '<div class="sheet">' + repLines(w.lines) + "</div>";
      h += '<div class="sheet focus"><div class="lab">Focus for next week</div><div class="ft">' + esc(w.focus) + "</div></div>";
    }
    return h;
  }

  // ---------- Logbook ----------
  var WDN = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"], MON = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
  function logRows(ws, limit, months) {
    var tr = {}; ws.series.forEach(function (x) { tr[x.date] = x.trend; });
    var list = S.rows.weights.slice().sort(function (a, b) { return a.date < b.date ? 1 : a.date > b.date ? -1 : (a.time || "") < (b.time || "") ? 1 : -1; });
    if (!list.length) return '<div class="empty">No weigh-ins yet.</div>';
    var rate = function (d) { var a = tr[d], b = trendAt(ws.series, L.addDays(d, -7)); return a === undefined || b === null || b === undefined ? null : a - b; };
    var h = '<div class="lbook"><div class="lhead"><span>Date</span><span>Weight</span><span>Average</span><span>Week</span></div>', lastM = "";
    list.slice(0, limit).forEach(function (w) {
      var p = w.date.split("-"), wd = WDN[new Date(Date.UTC(+p[0], +p[1] - 1, +p[2])).getUTCDay()], mk = p[0] + p[1], r = rate(w.date);
      if (months && mk !== lastM) { h += '<div class="lmonth">' + MON[+p[1] - 1] + " " + p[0] + "</div>"; lastM = mk; }
      var rv = r === null ? null : Math.round(r * 10) / 10;
      h += '<button class="lrow" data-act="editWeight" data-id="' + esc(w.id) + '"><span class="ld"><b>' + (+p[2]) + "</b>" + wd + (months ? "" : " · " + MON[+p[1] - 1].slice(0, 3)) + "</span><span>" + fmt(L.num(w.lb)) + '</span><span class="lavg">' + (tr[w.date] !== undefined ? fmt(tr[w.date]) : "–") + "</span><span>" +
        (rv === null ? '<span class="lrate">–</span>' : rv === 0 ? '<span class="lrate">0.0</span>' : '<span class="lrate ' + (rv > 0 ? "up" : "down") + '">' + (rv > 0 ? "↑ " : "↓ ") + fmt(Math.abs(rv), 1) + "</span>") + "</span>" +
        (w.note ? '<span class="lnote">' + esc(w.note) + "</span>" : "") + "</button>";
    });
    return h + "</div>";
  }
  function vLogbook() {
    var ws = weightStats(), n = S.lbN || 120;
    var h = '<a class="back" href="#/weight">‹ Weight</a>' + header("Logbook", '<button class="chip" data-act="logWeight">+ Log</button>') + '<div class="sheet">' + logRows(ws, n, true) + "</div>";
    if (S.rows.weights.length > n) h += '<button class="btn wide" data-act="lbMore">Show older</button>';
    return h;
  }

  function vSleep() {
    var p = S.profile, open = openSleep(), need = L.num(p.sleep_need_h) || 8, t = today(), Z = tz(), now = L.clockIn(new Date(), Z);
    var sd = L.sleepDebt(S.rows.sleep_log, Z, t, need, 14), usual = L.usualTimes(S.rows.sleep_log, Z, t, 14);
    var pl = L.sleepPlan(S.rows.sleep_log, Z, t, { wakeTarget: usual.wake, needH: need });
    var wake = sd.lastNight && sd.lastNight.date === t ? sd.lastNight.wake : usual.wake;
    var en = L.energySchedule({ wake: wake, bed: pl.tonightAsleep, needH: need, debtH: sd.debtH }), zone = L.energyZoneAt(en, now, pl.windDown);
    var delta = sd.prevDebtH === null ? null : Math.round((sd.debtH - sd.prevDebtH) * 10) / 10;
    var h = header("Sleep", '<span class="chip">' + esc(L.dayLabel(t)) + "</span>") + bodySeg("sleep");
    // Debt gauge
    h += '<div class="sheet center"><div class="gaugeWrap">' + ecBox("ecDebt", 170, debtSpec(sd.debtH, Math.max(14, Math.ceil(sd.debtH)))) +
      '<div class="gaugeC"><div class="big">' + (sd.nightsUsed ? fmt(sd.debtH, 1) : "–") + '<small> hrs</small></div><div class="lab">sleep debt</div></div></div>' +
      '<div class="facts"><div class="fact"><span>' + (delta === null ? "Nights logged" : "Since yesterday") + "</span><b>" + (delta === null ? sd.nightsUsed : (delta > 0 ? "+" : delta < 0 ? "−" : "") + fmt(Math.abs(delta), 1) + " hrs") + "</b></div>" +
      '<div class="fact"><span>Need</span><b>' + fmt(need) + " hrs a night</b></div></div>";
    if (open) {
      var hrs = (Date.now() - new Date(open.start_at)) / 3600000;
      h += '<div class="row sleepNow">' + icon("moon", "c4") + '<div class="grow"><div class="t1">Asleep since ' + esc(timeLabel(open.start_at)) + '</div><div class="wsub">' + L.fmtHours(hrs) + ' so far</div></div><button class="btn fill" data-act="wake">I\'m awake</button></div>' +
        '<button class="btn ghost" data-act="del" data-t="sleep_log" data-id="' + open.id + '">Cancel</button>';
    } else if (sd.lastNight) {
      h += '<button class="row wrow sleepNow" data-act="editSleep" data-id="' + esc(sd.lastNight.id) + '">' + icon("moon", "c4") + '<div class="grow"><div class="t1">' + L.fmtHours(sd.lastNight.min / 60) + ' in bed</div><div class="wsub">Last night · ' + clock12(sd.lastNight.bed) + " – " + clock12(sd.lastNight.wake) + "</div></div>" + svg("chevR", "chev") + "</button>";
    }
    // Tonight's plan
    if (pl.status === "shifting") h += '<div class="planBox"><b>Tonight: in bed by ' + clock12(pl.tonightBed) + "</b><span>Goal " + clock12(pl.targetBed) + " · wake " + clock12(pl.wakeTarget) + " every day" + (pl.stepsLeft ? " · " + pl.stepsLeft + " more night" + (pl.stepsLeft === 1 ? "" : "s") + " of moving earlier" : "") + "</span><span>Get outside light by " + clock12(pl.lightBy) + "</span>";
    else h += '<div class="planBox"><b>In bed by ' + clock12(pl.tonightBed) + "</b><span>Wake " + clock12(pl.wakeTarget) + (pl.status === "on track" ? " · on track" : pl.status === "start" ? " · log a few nights to tune this" : "") + "</span>";
    if (pl.chronotype) h += "<span>Your natural wake ≈ " + clock12(pl.chronotype.naturalWake) + (pl.chronotype.socialJetlagH ? " · weekend shift " + fmt(pl.chronotype.socialJetlagH, 1) + " h" : "") + "</span>";
    h += "</div>" + (open ? "" : '<button class="btn fill wide" style="margin-top:14px" data-act="sleepStart">Start sleep</button>') + "</div>";
    // Energy today
    h += '<div class="sheet"><div class="cardHead"><h3>Energy today</h3>' + (zone ? '<span class="chip on">Now: ' + esc(zone) + "</span>" : "") + "</div>" +
      ecBox("ecEnergy", 210, energySpec(en, now, pl), "") +
      '<div class="hint">An estimate from the two-process sleep model (sleep pressure + body clock), using your last ' + usual.nightsUsed + " nights. Sleep debt changes how strong the peaks and dips feel, not when they happen.</div></div>";
    // Habits
    var habits = [["Avoid caffeine", "after " + clock12(L.clockMinus(pl.tonightBed, 600)), "cup", "c1"], ["Last big meal", "by " + clock12(L.clockMinus(pl.tonightBed, 180)), "plate", "c1"],
      ["Wind down", "from " + clock12(pl.windDown), "moon", "c4"], ["Sleep window", clock12(pl.tonightBed) + " – " + clock12(pl.tonightAsleep), "moon", "c4"]];
    h += '<div class="sheet"><div class="cardHead"><h3>Habits for today</h3></div><div class="facts">' + habits.map(function (x) { return '<div class="fact"><span>' + x[0] + "</span><b>" + x[1] + "</b></div>"; }).join("") + "</div></div>";
    // Nights
    if (sd.list.length) {
      h += '<div class="sheet"><div class="cardHead"><h3>Last ' + sd.list.length + " nights</h3></div>" + ecBox("ecNights", 170, nightsSpec(sd.list, need), barChart(L.sleepByDay(S.rows.sleep_log, Z).filter(function (d) { return d.date > L.addDays(t, -14); }), need)) +
        '<div class="list">' + sd.list.slice(0, 7).map(function (x) {
          return '<button class="row wrow" data-act="editSleep" data-id="' + esc(x.id) + '"><div class="grow"><div class="t1">' + esc(L.dayLabel(x.date)) + '</div><div class="wsub">' + clock12(x.bed) + " – " + clock12(x.wake) + '</div></div><b class="num">' + L.fmtHours(x.min / 60) + "</b>" + svg("chevR", "chev") + "</button>";
        }).join("") + "</div></div>";
    } else h += '<div class="sheet"><div class="empty">Tap Start sleep at bedtime and I\'m awake in the morning. Your nights show up here.</div></div>';
    h += '<button class="btn ghost wide" data-act="editSleep">+ Add a night by hand</button>';
    return h;
  }
  function sleepModal(id) {
    var r = id ? S.rows.sleep_log.filter(function (x) { return x.id === id; })[0] : null, Z = tz();
    var loc = function (iso) { var d = new Date(iso); return L.dateIn(d, Z) + "T" + L.clockIn(d, Z); };
    openModal('<form class="f" data-form="sleepManual">' + (r ? '<input type="hidden" name="id" value="' + esc(r.id) + '">' : "") + "<h3>" + (r ? "Edit night" : "Add a night") + '</h3><div class="f2"><label class="fl">In bed<input name="start" type="datetime-local" required value="' + (r ? loc(r.start_at) : "") + '"></label><label class="fl">Woke up<input name="end" type="datetime-local" required value="' + (r && r.end_at ? loc(r.end_at) : "") + '"></label></div><button class="btn fill wide" type="submit">Save</button>' +
      (r ? '<button class="btn ghost wide danger" type="button" data-act="del" data-t="sleep_log" data-id="' + esc(r.id) + '">Delete this night</button>' : "") + "</form>");
  }
  function debtSpec(v, max) {
    return function () { var acc = cssv("--accent"), tr = cssv("--line");
      return { series: [{ type: "gauge", startAngle: 205, endAngle: -25, min: 0, max: max, radius: "96%", center: ["50%", "60%"], pointer: { show: false },
        progress: { show: true, roundCap: true, width: 16, itemStyle: { color: acc } }, axisLine: { roundCap: true, lineStyle: { width: 16, color: [[1, tr]] } },
        splitLine: { show: false }, axisTick: { show: false }, axisLabel: { show: false }, detail: { show: false }, data: [{ value: Math.max(0.05, Math.min(v, max)) }] }] }; };
  }
  function energySpec(e, now, pl) {
    return function () {
      var hrs = function (hm, base) { var q = hm.split(":"), x = +q[0] + +q[1] / 60; if (base !== undefined && x < base - 2) x += 24; return x; };
      var w = hrs(e.wake), data = e.curve.map(function (q) { return [q.m / 60, q.e]; }), mx = Math.max.apply(null, data.map(function (d) { return d[1]; })) || 1;
      data = data.map(function (d) { return [d[0], Math.round(d[1] / mx * 1000) / 1000]; });
      var acc = cssv("--accent"), mute = cssv("--mute"), warm = cssv("--protein"), font = "Outfit, system-ui, sans-serif";
      var zones = [["Groggy", w, hrs(e.groggyUntil, w), "rgba(120,130,150,.14)"]];
      if (e.morningPeak) zones.push(["Peak", hrs(e.morningPeak[0], w), hrs(e.morningPeak[1], w), "rgba(232,131,58,.18)"]);
      if (e.afternoonDip) zones.push(["Dip", hrs(e.afternoonDip[0], w), hrs(e.afternoonDip[1], w), "rgba(36,87,214,.14)"]);
      if (e.eveningPeak) zones.push(["Peak", hrs(e.eveningPeak[0], w), hrs(e.eveningPeak[1], w), "rgba(232,131,58,.18)"]);
      zones.push(["Sleep", hrs(pl.tonightBed, w), hrs(pl.tonightAsleep, w) + 0.5, "rgba(91,71,214,.18)"]);
      zones = zones.filter(function (z) { return z[2] - z[1] >= 0.66; });
      zones.forEach(function (z, i) { z.show = true; if (i && (z[1] + z[2]) / 2 - (zones[i - 1][1] + zones[i - 1][2]) / 2 < 1.9 && zones[i - 1].show) { if (zones[i - 1][0] === "Groggy") zones[i - 1].show = false; else z.show = false; } });
      var nx = hrs(now, w), lo = Math.floor(w), hi = Math.ceil(Math.max(data[data.length - 1][0], zones[zones.length - 1][2]) + 0.5), ny = 0;
      data.forEach(function (d) { if (Math.abs(d[0] - nx) < 0.13) ny = d[1]; });
      var hl = function (x) { var q = Math.floor(x + 1e-6) % 24; return (q % 12 || 12) + (q < 12 ? " AM" : " PM"); }, ticks = []; for (var tk = Math.ceil(lo / 4) * 4; tk <= hi; tk += 4) ticks.push(tk);
      var inRange = nx >= lo && nx <= hi;
      return { animationDuration: 600, grid: { left: 40, right: 12, top: 24, bottom: 26 },
        xAxis: { type: "value", min: lo, max: hi, axisLine: { lineStyle: { color: cssv("--line") } }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { color: mute, fontFamily: font, customValues: ticks, formatter: hl } },
        yAxis: { min: 0, max: 1, interval: 0.5, splitLine: { lineStyle: { color: cssv("--line") } }, axisLabel: { color: mute, fontFamily: font, formatter: function (v) { return v >= 0.99 ? "High" : v > 0.4 && v < 0.6 ? "Med" : v <= 0.01 ? "Low" : ""; } } },
        series: [{ type: "line", data: data, smooth: true, symbol: "none", lineStyle: { width: 3, color: acc }, areaStyle: { color: acc, opacity: 0.12 },
          markArea: { silent: true, label: { position: "top", color: mute, fontFamily: font, fontSize: 11, distance: 4 }, data: zones.map(function (z) { return [{ name: z[0], xAxis: z[1], itemStyle: { color: z[3] }, label: { show: z.show } }, { xAxis: z[2] }]; }) },
          markLine: inRange ? { silent: true, symbol: "none", lineStyle: { color: warm, width: 2, type: "solid" }, label: { show: false }, data: [{ xAxis: nx }] } : undefined,
          markPoint: inRange ? { symbol: "circle", symbolSize: 12, itemStyle: { color: warm, borderColor: cssv("--card"), borderWidth: 2 }, label: { show: false }, data: [{ coord: [nx, ny] }] } : undefined }] };
    };
  }
  function nightsSpec(list, need) {
    return function () {
      var l = list.slice().reverse(), acc = cssv("--accent"), warm = cssv("--protein"), mute = cssv("--mute"), font = "Outfit, system-ui, sans-serif";
      return { animationDuration: 500, grid: { left: 34, right: 8, top: 16, bottom: 24 },
        xAxis: { type: "category", data: l.map(function (x) { return ecMdy(ecTs(x.date)); }), axisTick: { show: false }, axisLine: { lineStyle: { color: cssv("--line") } }, axisLabel: { color: mute, fontFamily: font, hideOverlap: true } },
        yAxis: { min: 0, max: 10, interval: 2.5, splitLine: { lineStyle: { color: cssv("--line") } }, axisLabel: { color: mute, fontFamily: font, formatter: function (v) { return v % 5 === 0 ? v + "h" : ""; } } },
        series: [{ type: "bar", data: l.map(function (x) { return Math.round(x.min / 6) / 10; }), barWidth: "55%", itemStyle: { color: function (q) { return q.value >= need ? acc : warm; }, borderRadius: [4, 4, 0, 0] },
          markLine: { silent: true, symbol: "none", lineStyle: { color: cssv("--good"), type: "dashed" }, label: { formatter: "need " + need + "h", color: cssv("--good"), fontFamily: font, fontSize: 11, position: "insideEndTop" }, data: [{ yAxis: need }] } }] };
    };
  }

  function currentWorkout() {
    var t = today(), st = setsOn(t);
    var saved = JSON.parse(localStorage.getItem(k("workout")) || "null");
    if (saved && saved.date === t) return saved.name;
    return st.length ? st[st.length - 1].workout : null;
  }
  function exercisesFor(name) {
    var t = today(), list = (L.TEMPLATES[name] || []).slice();
    var extra = JSON.parse(localStorage.getItem(k("extraEx")) || "{}")[t] || [];
    setsOn(t).forEach(function (s) { if (list.indexOf(s.exercise) < 0) list.push(s.exercise); });
    extra.forEach(function (e) { if (list.indexOf(e) < 0) list.push(e); });
    var last = sessions().filter(function (x) { return x.workout === name && x.date !== t; })[0];
    if (last && name !== "Custom") last.sets.forEach(function (s) { if (list.indexOf(s.exercise) < 0) list.push(s.exercise); });
    var skip = JSON.parse(localStorage.getItem(k("skipEx")) || "{}")[t] || [], done = {};
    setsOn(t).forEach(function (s) { done[s.exercise] = 1; });
    return list.filter(function (e) { return done[e] || skip.indexOf(e) < 0; });
  }
  function vTrain() {
    var t = today(), w = currentWorkout(), h = header("Train", '<span class="chip">' + esc(L.dayLabel(t)) + "</span>");
    if (!w || S.trainPick) {
      if (w) h += '<button class="row wrow backW" data-act="pickW" data-v="0">' + svg("chevL", "chev") + '<div class="grow"><div class="t1">Back to ' + esc(w) + '</div><div class="wsub">' + setsOn(t).length + " sets logged today</div></div></button>";
      var rs = L.recommendSplit(S.rows.sets, S.rows.cardio, Date.now()), pick = rs.splits.filter(function (x) { return x.name === rs.pick; })[0];
      var when = function (d) { if (!d) return "Not yet"; var n = L.dayNumber(t) - L.dayNumber(d); return n === 0 ? "Today" : n === 1 ? "Yesterday" : n < 7 ? n + " days ago" : L.dayLabel(d); };
      var musc = function (ms) { return ms.map(function (m) { return L.MUSCLE_LABEL[m]; }).join(", "); };
      if (pick) h += '<div class="sheet upNext"><div class="lab">Up next</div><div class="big">' + esc(pick.name) + '</div><div class="facts"><div class="fact"><span>Trains</span><b>' + musc(pick.muscles) + '</b></div><div class="fact"><span>Last done</span><b>' + when(pick.lastDone) + "</b></div></div>" +
        '<button class="btn fill wide" style="margin-top:14px" data-act="startW" data-v="' + esc(pick.name) + '">Start ' + esc(pick.name) + "</button></div>";
      else { var soon = rs.splits.filter(function (x) { return x.name !== "Core"; }).sort(function (x, y) { return x.hoursLeft - y.hoursLeft; })[0];
        h += '<div class="sheet upNext"><div class="lab">Today</div><div class="big">Rest day</div><div class="facts"><div class="fact"><span>Next ready</span><b>' + esc(soon.name) + " in " + soon.hoursLeft + " h</b></div></div></div>"; }
      var nReady = rs.recovery.filter(function (r) { return r.ready; }).length;
      h += '<div class="sheet"><div class="cardHead"><h3>Recovery</h3><span class="chip">' + nReady + " of " + rs.recovery.length + ' ready</span></div><div class="rgrid">' + rs.recovery.map(function (r) {
        var col = r.ready ? "var(--good)" : r.pct > 0.5 ? "var(--warm)" : "var(--bad)";
        return '<div class="rcell">' + ring(r.pct, 58, 6, col, r.ready ? '<span class="rok">' + svg("check") + "</span>" : '<b class="rh">' + r.hoursLeft + "h</b>") + '<div class="rl">' + r.label + "</div></div>";
      }).join("") + "</div></div>";
      var stTxt = { ready: "Ready", partly: "Partly rested", recovering: "Resting" };
      h += '<div class="sheet"><div class="cardHead"><h3>All workouts</h3></div><div class="list">' + rs.splits.concat([{ name: "Custom", status: "", muscles: [] }]).map(function (x) {
        return '<button class="row wrow" data-act="startW" data-v="' + esc(x.name) + '">' + icon("dumbbell", "c3") + '<div class="grow"><div class="t1">' + esc(x.name) + '</div><div class="wsub">' + (x.muscles.length ? musc(x.muscles) : "Build your own") + "</div></div>" +
          (x.status ? '<span class="spill ' + x.status + '">' + stTxt[x.status] + (x.status !== "ready" ? " · " + x.hoursLeft + "h" : "") + "</span>" : "") + svg("chevR", "chev") + "</button>";
      }).join("") + "</div></div>";
    } else {
      var all = S.rows.sets, todays = setsOn(t);
      h += '<div class="sheet"><div class="row sp"><div><div class="lab">Today</div><div class="mid">' + esc(w) + '</div></div><div class="right"><div class="t1 num">' + todays.length + ' sets</div><div class="t2 num">' + fmt(L.volume(todays), 0) + " lb volume</div></div></div>" +
        '<button class="btn wide switchW" data-act="pickW" data-v="1">' + svg("dumbbell") + "Switch workout</button></div>";
      exercisesFor(w).forEach(function (ex) {
        var mine = todays.filter(function (s) { return s.exercise === ex; }).sort(function (a, b) { return a.set_no - b.set_no; });
        var last = L.lastTime(all, ex, t), prevLb = mine.length ? mine[mine.length - 1].lb : (last ? (all.filter(function (s) { return s.exercise === ex && s.date === last.date; })[0] || {}).lb : "");
        var prevReps = mine.length ? mine[mine.length - 1].reps : "";
        h += '<form class="sheet" data-form="set" data-ex="' + esc(ex) + '"><div class="cardHead" style="margin-bottom:2px"><span class="exHead">' + exThumb(ex) + '<span class="t1">' + esc(ex) + "</span></span>" + (mine.length ? '<span class="t2">' + mine.length + " set" + (mine.length === 1 ? "" : "s") + "</span>" : '<button class="x" type="button" data-act="skipEx" data-ex="' + esc(ex) + '" aria-label="Remove">×</button>') + "</div>" +
          '<div class="t2">' + (last ? "Last: " + esc(last.text) : "") + "</div>" +
          (mine.length ? '<div class="chips" style="margin:10px 0 2px">' + mine.map(function (s) { return '<span class="setchip">' + fmt(L.num(s.lb), 1) + " × " + s.reps + '<button class="x" type="button" data-act="del" data-t="sets" data-id="' + s.id + '" aria-label="Delete set">×</button></span>'; }).join("") + "</div>" : "") +
          '<div class="inline" style="margin-top:10px"><input name="lb" inputmode="decimal" placeholder="lb" value="' + esc(prevLb === null || prevLb === undefined ? "" : prevLb) + '" aria-label="Weight"><input name="reps" inputmode="numeric" placeholder="reps" value="' + esc(prevReps) + '" aria-label="Reps"><button class="btn fill" type="submit">Add set</button></div></form>';
      });
      h += '<button class="btn wide addEx" data-act="exPick">+ Add exercise</button>';
    }
    var cToday = S.rows.cardio.filter(function (c) { return c.date === t; });
    h += '<form class="sheet f" data-form="cardio"><div class="row">' + icon("run", "c1") + "<h3>Cardio</h3></div>" + (cToday.length ? '<div class="list">' + cToday.map(function (c) { return '<div class="row sp"><span>' + esc(c.kind) + " · " + fmt(L.num(c.minutes), 0) + " min" + (c.miles ? " · " + fmt(L.num(c.miles), 2) + " mi" : "") + '</span><button class="x" type="button" data-act="del" data-t="cardio" data-id="' + c.id + '" aria-label="Delete">×</button></div>'; }).join("") + "</div>" : "") +
      '<div class="f3"><select name="kind" aria-label="Kind"><option>Walk</option><option>Incline walk</option><option>Run</option><option>Bike</option><option>Basketball</option><option>Stairs</option><option>Other</option></select><input name="minutes" inputmode="numeric" placeholder="min" required aria-label="Minutes"><input name="miles" inputmode="decimal" placeholder="mi (opt)" aria-label="Miles"></div><button class="btn fill wide" type="submit">Log cardio</button></form>';
    // Progress by body part: every exercise you've logged, grouped, with its trend at a glance
    var PG = { chest: "Chest", back: "Back", shoulders: "Shoulders", biceps: "Arms", triceps: "Arms", legs: "Legs", core: "Core" }, groups = {};
    var exs = {}; S.rows.sets.forEach(function (s) { exs[s.exercise] = (exs[s.exercise] || 0) + 1; });
    Object.keys(exs).forEach(function (n) { var g = PG[L.musclesFor(n)[0]] || "Other"; (groups[g] = groups[g] || []).push(n); });
    var gOrder = ["Chest", "Back", "Shoulders", "Arms", "Legs", "Core", "Other"].filter(function (g) { return groups[g]; });
    if (gOrder.length) {
      var pg = S.progGroup && groups[S.progGroup] ? S.progGroup : gOrder[0];
      h += '<div class="sheet"><div class="cardHead"><h3>Progress</h3></div><div class="chips gchips">' + gOrder.map(function (g) { return '<button class="chip' + (g === pg ? " on" : "") + '" data-act="progGroup" data-v="' + g + '">' + g + "</button>"; }).join("") + '</div><div class="plist">' +
        groups[pg].sort(function (a, b) { return exs[b] - exs[a]; }).map(function (n) {
          var pr = L.exerciseProgress(S.rows.sets, n); if (!pr.length) return "";
          var best = pr.reduce(function (a, q) { return !a || q.e1rm > a.e1rm ? q : a; }, null), first = pr[0].e1rm, lastP = pr[pr.length - 1];
          var ch = pr.length > 1 && first ? Math.round((lastP.e1rm - first) / first * 100) : null, open = S.progEx === n;
          var ys = pr.slice(-20).map(function (q) { return q.e1rm; }), mn = Math.min.apply(null, ys), mx = Math.max.apply(null, ys);
          var spark = ys.length > 1 ? '<svg class="spark" viewBox="0 0 80 28" preserveAspectRatio="none"><polyline points="' + ys.map(function (y, i) { return (i / (ys.length - 1) * 78 + 1).toFixed(1) + "," + (mx === mn ? 14 : 26 - (y - mn) / (mx - mn) * 24).toFixed(1); }).join(" ") + '"/></svg>' : "";
          return '<div class="prow' + (open ? " open" : "") + '"><button class="prowBtn" data-act="progEx" data-v="' + esc(n) + '">' + exThumb(n) + '<div class="grow"><div class="t1">' + esc(n) + '</div><div class="pbest">Best ' + fmt(L.num(best.lb), 1) + " × " + best.reps + "</div></div>" + spark +
            (ch === null ? "" : '<span class="pch ' + (ch > 0 ? "up" : ch < 0 ? "down" : "") + '">' + (ch > 0 ? "+" : "") + ch + "%</span>") + "</button>" +
            (open ? '<div class="pdetail"><div class="facts"><div class="fact"><span>Est. 1-rep max</span><b>' + fmt(best.e1rm, 0) + ' lb</b></div><div class="fact"><span>Sessions</span><b>' + pr.length + '</b></div><div class="fact"><span>Last</span><b>' + fmt(L.num(lastP.lb), 1) + " × " + lastP.reps + ", " + esc(L.dayLabel(lastP.date)) + "</b></div></div>" +
              (pr.length > 1 ? ecBox("ecStrength", 200, strengthSpec(pr), lineChart([], pr.map(function (q) { return { date: q.date, y: q.e1rm }; }), { dp: 0, label: "Estimated 1-rep max" })) : "") + "</div>" : "") + "</div>";
        }).join("") + "</div></div>";
    }
    var hist = sessions().filter(function (x) { return x.date !== t; }).slice(0, 12);
    h += '<div class="sheet"><h3 style="margin-bottom:8px">History</h3><div class="list">' + (hist.length ? hist.map(function (x) {
      var byEx = {}; x.sets.forEach(function (s) { (byEx[s.exercise] = byEx[s.exercise] || []).push(s); });
      return '<details><summary class="row sp"><div><div class="t1">' + esc(L.dayLabel(x.date)) + " · " + esc(x.workout) + '</div><div class="t2">' + x.sets.length + " sets · " + fmt(L.volume(x.sets), 0) + " lb" + (x.cardio.length ? " · cardio" : "") + "</div></div>" + svg("chevD", "chev") + "</summary>" +
        Object.keys(byEx).map(function (e) { return '<div style="margin-top:8px"><div class="t2" style="margin-bottom:4px">' + esc(e) + '</div><div class="chips">' + byEx[e].sort(function (a, b) { return a.set_no - b.set_no; }).map(function (s) { return '<span class="setchip">' + fmt(L.num(s.lb), 1) + " × " + s.reps + '<button class="x" data-act="del" data-t="sets" data-id="' + s.id + '" aria-label="Delete set">×</button></span>'; }).join("") + "</div></div>"; }).join("") +
        x.cardio.map(function (c) { return '<div class="row sp" style="margin-top:6px"><span class="t2">' + esc(c.kind) + " · " + fmt(L.num(c.minutes), 0) + ' min</span><button class="x" data-act="del" data-t="cardio" data-id="' + c.id + '">×</button></div>'; }).join("") + "</details>";
    }).join("") : '<div class="empty">Your past workouts show up here.</div>') + "</div></div>";
    return h;
  }

  function suppSettings() {
    var list = activeSupps(), have = {}; list.forEach(function (x) { have[x.name] = 1; });
    var quick = SUPP_CAT.filter(function (c) { return !have[c.name]; });
    return '<div class="sheet"><h3>Supplements</h3><div class="list" style="margin-top:6px">' + (list.length ? list.map(function (x) { return '<div class="row sp"><div><div class="t1">' + esc(x.name) + '</div><div class="wsub">' + esc([x.dose, x.slot && x.slot !== "any" ? x.slot : ""].filter(Boolean).join(" · ")) + '</div></div><button class="x" data-act="suppOff" data-id="' + esc(x.id) + '" aria-label="Remove">×</button></div>'; }).join("") : '<div class="empty">None yet.</div>') + "</div>" +
      (quick.length ? '<div class="chips" style="margin-top:12px">' + quick.map(function (c) { return '<button class="chip' + (c.rec ? " on" : "") + '" data-act="suppQuick" data-v="' + c.k + '">+ ' + c.short + (c.rec ? " (recommended)" : "") + "</button>"; }).join("") + "</div>" : "") +
      '<form class="f" data-form="supp" style="margin-top:12px"><div class="f3"><input name="name" maxlength="60" placeholder="Other supplement" required aria-label="Name"><input name="dose" maxlength="80" placeholder="Dose" aria-label="Dose"><select name="slot" aria-label="When"><option value="morning">Morning</option><option value="any">Any time</option><option value="night">Night</option></select></div><button class="btn wide" type="submit">Add supplement</button></form></div>';
  }
  function vSettings() {
    var p = S.profile, zones = (Intl.supportedValuesOf ? Intl.supportedValuesOf("timeZone") : []);
    function inp(n, label, mode) { return '<label class="fl">' + label + '<input name="' + n + '" inputmode="' + (mode || "decimal") + '" value="' + esc(p[n] === null || p[n] === undefined ? "" : p[n]) + '"></label>'; }
    return header("Settings", '<a class="chip" href="#/home">Done</a>') +
      '<div class="sheet"><div class="cardHead"><h3>Appearance</h3></div>' + seg("theme", [["light", "Light"], ["dark", "Dark"], ["auto", "Match phone"]], themePref()) +
"</div>" +
      '<form class="sheet f" data-form="settings"><h3>Profile and targets</h3><label class="fl">Name<input name="display_name" value="' + esc(p.display_name || "") + '"></label>' +
      '<div class="f2">' + inp("goal_lb", "Goal weight (lb)") + inp("commit_rate", "Commitment (lb/week)") + "</div>" +
      '<div class="f2">' + inp("sleep_need_h", "Sleep need (h)") + "<div></div></div>" +
      '<div class="f2">' + inp("kcal_target", "Calories / day", "numeric") + inp("protein_target", "Protein (g)", "numeric") + "</div>" +
      '<div class="f2">' + inp("carb_target", "Carbs (g)", "numeric") + inp("fat_target", "Fat (g)", "numeric") + "</div>" +
      '<label class="fl">Time zone<input name="timezone" list="tzList" value="' + esc(p.timezone || "") + '"></label><datalist id="tzList">' + zones.map(function (z) { return '<option value="' + z + '">'; }).join("") + "</datalist>" +
      '<button class="btn fill wide" type="submit">Save</button></form>' +
      suppSettings() +
      '<div class="sheet"><h3>Account</h3><div class="list">' +
        '<div class="row sp"><div><div class="lab">Email</div><div class="t1">' + esc(S.user.email) + '</div></div><button class="link" data-act="acct" data-v="email">Change</button></div>' +
        '<div class="row sp"><div><div class="lab">Password</div><div class="t1">••••••••</div></div><button class="link" data-act="acct" data-v="password">Change</button></div>' +
        '<div class="row sp"><div class="t1">Sign out of ' + esc(C.name) + '</div><button class="link" data-act="signOut">Sign out</button></div></div></div>' +
      '<div class="hint" style="text-align:center">' + esc(C.name) + " v" + esc(C.version) + "</div>";
  }

  // ---------- modal ----------
  function openModal(html) {
    closeModal();
    var d = document.createElement("div"); d.className = "scrim"; d.id = "scrim";
    d.innerHTML = '<div class="modal" role="dialog" aria-modal="true"><div class="grab"></div>' + html + "</div>";
    d.addEventListener("click", function (e) { if (e.target === d) closeModal(); });
    document.body.appendChild(d);
    var inp = d.querySelector("input"); if (inp) setTimeout(function () { inp.focus(); }, 50);
  }
  function closeModal() { stopScan(); var s = document.getElementById("scrim"); if (s) s.remove(); }
  function weightModal(id) {
    var t = today(), w = id ? S.rows.weights.filter(function (x) { return x.id === id; })[0] : null;
    openModal('<form class="f" data-form="weight">' + (w ? '<input type="hidden" name="id" value="' + esc(w.id) + '">' : "") + "<h3>" + (w ? "Edit weigh-in" : "Log weight") + '</h3><div class="f2"><label class="fl">Weight (lb)<input name="lb" inputmode="decimal" required placeholder="e.g. 184.6" value="' + (w ? esc(String(w.lb)) : "") + '"></label><label class="fl">Date<input name="date" type="date" value="' + (w ? w.date : t) + '" max="' + t + '"></label></div><label class="fl">Note<input name="note" maxlength="140" placeholder="optional" value="' + (w && w.note ? esc(w.note) : "") + '"></label><button class="btn fill wide" type="submit">Save weigh-in</button>' +
      (w ? '<button class="btn ghost wide danger" type="button" data-act="del" data-t="weights" data-id="' + esc(w.id) + '">Delete this weigh-in</button>' : "") + "</form>");
  }


  // ---------- barcode scanning ----------
  // Camera: the browser's BarcodeDetector when it has one (Android Chrome), otherwise ZXing (iPhone Safari), loaded only when needed.
  // Lookup: your own foods first (instant, offline), then Open Food Facts (free, no key).
  var zxLoading = null, scanStop = null;
  function loadZX() {
    if (window.ZXing) return Promise.resolve();
    if (!zxLoading) zxLoading = new Promise(function (res, rej) { var sc = document.createElement("script"); sc.src = "js/vendor/zxing.min.js"; sc.onload = res; sc.onerror = function () { zxLoading = null; rej(new Error("scanner failed to load")); }; document.head.appendChild(sc); });
    return zxLoading;
  }
  function stopScan() { if (scanStop) { try { scanStop(); } catch (e) { } scanStop = null; } }
  function scanMsg(t) { var el = document.getElementById("scanMsg"); if (el) el.textContent = t; }
  async function startScan() {
    openModal('<h3 style="margin:0 0 12px">Scan a barcode</h3><div class="scanbox"><video id="scanVideo" playsinline muted autoplay></video><div class="scanline"></div></div>' +
      '<div class="t2" id="scanMsg" style="margin-top:10px">Point the camera at the barcode.</div>' +
      '<form class="inline" data-form="barcode" style="margin-top:12px"><input name="code" inputmode="numeric" placeholder="Or type the number" aria-label="Barcode number"><button class="btn fill" type="submit">Look up</button></form>');
    var video = document.getElementById("scanVideo");
    if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) { scanMsg("This browser can't use the camera. Type the number under the barcode instead."); return; }
    try {
      if ("BarcodeDetector" in window) {
        var det = new window.BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] });
        var stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
        video.srcObject = stream; await video.play();
        var alive = true; scanStop = function () { alive = false; stream.getTracks().forEach(function (t) { t.stop(); }); };
        var tick = async function () {
          if (!alive) return;
          try { var r = await det.detect(video); if (r.length) { gotCode(r[0].rawValue); return; } } catch (e) { }
          setTimeout(tick, 150);
        };
        tick();
      } else {
        scanMsg("Starting camera…");
        await loadZX();
        var Z = window.ZXing, hints = new Map();
        hints.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.EAN_13, Z.BarcodeFormat.EAN_8, Z.BarcodeFormat.UPC_A, Z.BarcodeFormat.UPC_E]);
        var reader = new Z.BrowserMultiFormatReader(hints, 200);
        scanStop = function () { reader.reset(); };
        await reader.decodeFromConstraints({ video: { facingMode: "environment" } }, video, function (res) { if (res) gotCode(res.getText()); });
        scanMsg("Point the camera at the barcode.");
      }
    } catch (e) { stopScan(); scanMsg(e && e.name === "NotAllowedError" ? "Camera access was blocked. Allow it in your browser settings, or type the number." : "Camera not available. Type the number under the barcode instead."); }
  }
  function gotCode(raw) { stopScan(); if (navigator.vibrate) navigator.vibrate(40); lookupBarcode(String(raw)); }
  function foodFromOFF(code, pr) {
    var n = pr.nutriments || {}, k = n["energy-kcal_100g"];
    if ((k === undefined || k === null || k === "") && n["energy_100g"]) k = n["energy_100g"] / 4.184;
    var sq = L.num(pr.serving_quantity);
    return { name: (pr.product_name || "").trim() || "Food " + code, brand: (pr.brands || "").split(",")[0].trim() || null, source: "barcode", fdc_id: code,
      serving_g: sq && sq > 0 ? sq : 100, serving_name: pr.serving_size || (sq ? sq + " g" : "100 g"),
      kcal100: L.round(L.num(k) || 0, 1), p100: L.num(n.proteins_100g) || 0, c100: L.num(n.carbohydrates_100g) || 0, f100: L.num(n.fat_100g) || 0 };
  }
  async function lookupBarcode(code) {
    code = code.replace(/\D/g, "");
    if (code.length < 6) { scanMsg("That number looks too short."); return; }
    var mine = S.rows.foods.filter(function (f) { return f.fdc_id === code; })[0];
    if (mine) { showProduct(mine); return; }
    if (!document.getElementById("scanMsg")) openModal('<h3 style="margin:0 0 8px">Looking up</h3><div class="t2" id="scanMsg"></div>');
    scanMsg("Looking up " + code + "…");
    try {
      var r = await fetch("https://world.openfoodfacts.org/api/v2/product/" + code + ".json?fields=product_name,brands,serving_size,serving_quantity,nutriments");
      var j = await r.json();
      if (j.status !== 1 || !j.product) {
        openModal('<h3 style="margin:0 0 8px">Not in the database yet</h3><div class="t2">Barcode ' + esc(code) + " isn't in Open Food Facts. Add it once from the label and it's saved for next time.</div>" +
          '<button class="btn fill wide" style="margin-top:14px" data-act="newFromCode" data-v="' + esc(code) + '">Enter it from the label</button>');
        return;
      }
      showProduct(foodFromOFF(code, j.product));
    } catch (e) { scanMsg("Couldn't reach the food database. Check your connection and try again."); }
  }
  function scanPreview(f, g) { var m = L.foodFor(f, g); return fmt(m.kcal, 0) + " kcal · " + fmt(m.p, 0) + " P · " + fmt(m.c, 0) + " C · " + fmt(m.f, 0) + " F"; }
  function showProduct(f) {
    S.scanned = f;
    openModal('<form class="f" data-form="logScanned"><div><div class="lab">' + esc(f.brand || "Scanned food") + '</div><h3 style="font-size:20px">' + esc(f.name) + '</h3><div class="t2">Per 100 g: ' + fmt(L.num(f.kcal100), 0) + " kcal · " + fmt(L.num(f.p100), 1) + " g protein</div></div>" +
      '<div class="f2"><label class="fl">Amount (g)<input name="grams" id="scanGrams" inputmode="decimal" value="' + esc(L.num(f.serving_g) || 100) + '"></label><label class="fl">Meal<select name="meal">' + MEALS.map(function (m) { return "<option" + (m === logMeal() ? " selected" : "") + ">" + m + "</option>"; }).join("") + "</select></label></div>" +
      '<div class="t2">1 serving = ' + esc(f.serving_name || (f.serving_g + " g")) + '</div><div class="t1" id="scanPrev">' + scanPreview(f, L.num(f.serving_g) || 100) + "</div>" +
      '<button class="btn fill wide" type="submit">Log it</button></form>');
  }

  // ---------- render ----------
  function vLoading() {
    return '<div class="ob welcome"><img class="logo" src="icon.svg" alt=""><h1>' + (S.loadErr ? "Can't reach your account" : "Loading your data…") + "</h1>" +
      (S.loadErr ? "<p>" + esc(S.loadErr) + '</p><button class="btn fill wide" data-act="retryLoad">Try again</button><button class="btn ghost wide" data-act="signOut">Sign out</button>' : "") + "</div>";
  }
  function route() { return (location.hash.replace(/^#\/?/, "") || "home").split("?")[0]; }
  function render() {
    var views = { home: vHome, food: vFood, "food/add": vFoodAdd, weight: vWeight, logbook: vLogbook, report: vReport, sleep: vSleep, train: vTrain, settings: vSettings };
    if (!S.user) { $tabs.hidden = true; $app.className = "app noTabs"; $app.innerHTML = S.authMode === "in" ? vAuth() : vOnboard(); return; }
    if ((!S.profile || !S.profile.onboarded_at) && !S.loaded) { $tabs.hidden = true; $app.className = "app noTabs"; $app.innerHTML = vLoading(); return; }
    if (!S.profile || !S.profile.onboarded_at) { $tabs.hidden = true; $app.className = "app noTabs"; $app.innerHTML = vOnboard(); return; }
    var r = views[route()] ? route() : "home";
    $app.className = "app"; $tabs.hidden = false; renderTabs(r);
    var search = document.getElementById("foodSearch"), q = search ? search.value : "";
    ecQueue = [];
    try { $app.innerHTML = views[r](); drawCharts(); }
    catch (e) { console.error(e); $app.innerHTML = header("Something broke") + '<div class="sheet"><div class="err">' + esc(e.message) + '</div><button class="btn wide" data-act="reload">Reload</button></div>'; }
    if (q && document.getElementById("foodSearch")) { document.getElementById("foodSearch").value = q; filterFoods(q); }
  }
  window.addEventListener("hashchange", function () { closeModal(); render(); window.scrollTo(0, 0); });
  // ---------- ECharts (Apache 2.0), lazy-loaded; the SVG chart shows until it's ready ----------
  var ecLoading = null, ecLive = [], ecQueue = [];
  function loadEC() {
    if (window.echarts) return Promise.resolve();
    if (!ecLoading) ecLoading = new Promise(function (res, rej) { var sc = document.createElement("script"); sc.src = "js/vendor/echarts.min.js"; sc.onload = res; sc.onerror = function () { ecLoading = null; rej(); }; document.head.appendChild(sc); });
    return ecLoading;
  }
  function ecBox(id, h, spec, fallback) { ecQueue.push({ id: id, spec: spec }); return '<div class="ec" id="' + id + '" style="height:' + h + 'px">' + (fallback || "") + "</div>"; }
  function cssv(n) { return getComputedStyle(document.documentElement).getPropertyValue(n).trim() || "#888"; }
  function drawCharts() {
    ecLive.forEach(function (c) { try { c.dispose(); } catch (e) {} }); ecLive = [];
    var q = ecQueue; ecQueue = []; if (!q.length) return;
    loadEC().then(function () {
      q.forEach(function (it) { var el = document.getElementById(it.id); if (!el) return; el.innerHTML = ""; var c = echarts.init(el, null, { renderer: "svg" }); c.setOption(it.spec()); ecLive.push(c); });
    }).catch(function () {});
  }
  window.addEventListener("resize", function () { ecLive.forEach(function (c) { try { c.resize({ animation: { duration: 0 } }); } catch (e) {} }); });
  var DAYMS = 864e5;
  function ecTs(d) { return new Date(d + "T12:00:00Z").getTime(); }
  function ecMdy(t) { return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric", timeZone: "UTC" }); }
  function ecBounds(vals) { var lo = Math.min.apply(null, vals), hi = Math.max.apply(null, vals), sp = hi - lo, st = sp > 60 ? 20 : sp > 24 ? 10 : sp > 12 ? 5 : sp > 5 ? 2 : 1; return { lo: Math.floor((lo - st * 0.3) / st) * st, hi: Math.ceil((hi + st * 0.3) / st) * st, st: st }; }
  function ecBase(fmtTip) {
    var mute = cssv("--mute"), line = cssv("--line"), font = "Outfit, system-ui, sans-serif";
    return { animationDuration: 600, grid: { left: 38, right: 12, top: 14, bottom: 26 },
      tooltip: { trigger: "axis", confine: true, backgroundColor: cssv("--ink"), borderWidth: 0, textStyle: { color: cssv("--card"), fontFamily: font }, formatter: fmtTip },
      xAxis: { type: "time", axisLine: { lineStyle: { color: line } }, axisTick: { show: false }, splitLine: { show: false }, axisLabel: { color: mute, fontFamily: font, hideOverlap: true } },
      yAxis: { type: "value", axisLabel: { color: mute, fontFamily: font }, splitLine: { lineStyle: { color: line } } } };
  }
  function weightSpec(pts, readings, ms, pace, days, t) {
    return function () {
      var acc = cssv("--accent"), good = cssv("--good"), bad = cssv("--bad"), warm = cssv("--warm");
      var today = ecTs(t), from = Math.max(days ? today - days * DAYMS : 0, ecTs(pts[0].date)), last = pts[pts.length - 1];
      var projDays = Math.max(4, Math.round((days || 180) * 0.2)), end = today + projDays * DAYMS, projLb = last.trend - (pace || 0) / 7 * projDays;
      var vals = []; pts.forEach(function (p) { vals.push(p.trend); if (readings) vals.push(p.lb); }); if (pace > 0) vals.push(projLb); if (ms !== null && ms >= Math.min.apply(null, vals) - 3) vals.push(ms);
      var b = ecBounds(vals), o = ecBase(function (ps) { var x = ps[0].value[0], r = null; pts.forEach(function (p) { if (ecTs(p.date) === x) r = p; }); return r ? "<b>" + ecMdy(x) + "</b><br>trend " + r.trend.toFixed(1) + "<br>scale " + Number(r.lb).toFixed(1) : "<b>" + ecMdy(x) + "</b><br>at this pace"; });
      o.xAxis.min = from; o.xAxis.max = end; o.xAxis.axisLabel.formatter = (end - from) / DAYMS <= 120 ? "{MMM} {d}" : "{MMM}"; o.xAxis.splitNumber = 4;
      o.yAxis.min = b.lo; o.yAxis.max = b.hi; o.yAxis.interval = b.st;
      o.series = [{ type: "line", data: pts.map(function (p) { return [ecTs(p.date), p.trend]; }), smooth: 0.3, symbol: "none", lineStyle: { width: 3, color: acc }, z: 3,
        areaStyle: readings ? undefined : { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: acc + "55" }, { offset: 1, color: acc + "00" }]) },
        markLine: ms !== null ? { silent: true, symbol: "none", lineStyle: { color: warm, type: "dashed", width: 1.5 }, label: { formatter: "next milestone " + ms, color: warm, position: "insideStartBottom" }, data: [{ yAxis: ms }] } : undefined },
        { type: "line", data: pace > 0 ? [[ecTs(last.date), last.trend], [end, projLb]] : [], symbol: "none", lineStyle: { width: 2, type: "dashed", color: acc }, z: 2 }];
      if (readings) {
        o.series.push({ type: "custom", z: 1, data: pts.map(function (p) { return [ecTs(p.date), p.lb, p.trend]; }), encode: { x: 0, y: [1, 2] },
          renderItem: function (pp, api) { var a = api.coord([api.value(0), api.value(1)]), q = api.coord([api.value(0), api.value(2)]); return { type: "line", shape: { x1: a[0], y1: a[1], x2: q[0], y2: q[1] }, style: { stroke: api.value(1) > api.value(2) ? bad : good, lineWidth: 1.5, opacity: 0.6 } }; } });
        o.series.push({ type: "scatter", data: pts.map(function (p) { return [ecTs(p.date), p.lb]; }), symbolSize: 6, z: 4, itemStyle: { color: function (q) { return q.value[1] > pts[q.dataIndex].trend ? bad : good; } } });
      }
      return o;
    };
  }
  function strengthSpec(prog) {
    return function () {
      var acc = cssv("--fat"), o = ecBase(function (ps) { return "<b>" + ecMdy(ps[0].value[0]) + "</b><br>est. 1-rep max " + Math.round(ps[0].value[1]) + " lb"; });
      var b = ecBounds(prog.map(function (q) { return q.e1rm; })); o.yAxis.min = b.lo; o.yAxis.max = b.hi; o.yAxis.interval = b.st; o.xAxis.axisLabel.formatter = "{MMM} {d}";
      o.series = [{ type: "line", data: prog.map(function (q) { return [ecTs(q.date), q.e1rm]; }), smooth: 0.25, symbol: "circle", symbolSize: 7, lineStyle: { width: 3, color: acc }, itemStyle: { color: acc },
        areaStyle: { color: new echarts.graphic.LinearGradient(0, 0, 0, 1, [{ offset: 0, color: acc + "44" }, { offset: 1, color: acc + "00" }]) } }];
      return o;
    };
  }
  function addExercise(ex) {
    var t = today(), extra = JSON.parse(localStorage.getItem(k("extraEx")) || "{}"); extra[t] = extra[t] || []; if (extra[t].indexOf(ex) < 0) extra[t].push(ex);
    localStorage.setItem(k("extraEx"), JSON.stringify(extra));
    var skip = JSON.parse(localStorage.getItem(k("skipEx")) || "{}"); skip[t] = (skip[t] || []).filter(function (e) { return e !== ex; }); localStorage.setItem(k("skipEx"), JSON.stringify(skip));
    render();
  }
  function exThumb(name, cls) {
    var e = window.EXLIB && EXLIB.find(name);
    return e && e.img ? '<img class="' + (cls || "exThumb") + '" loading="lazy" src="' + e.img + '" alt="">' : '<span class="' + (cls || "exThumb") + ' none">' + svg("dumbbell") + "</span>";
  }
  function exPicker() {
    var g = S.exGroup || "All", mine = {}; S.rows.sets.forEach(function (x) { mine[x.exercise] = 1; });
    var list = EXLIB.list.filter(function (e) { return g === "All" || e.group === g; }).sort(function (a, b) { return (b.common - a.common) || a.name.localeCompare(b.name); });
    openModal('<h3 style="margin-bottom:10px">Add exercise</h3><input id="exSearch" placeholder="Search ' + EXLIB.list.length + ' exercises" autocomplete="off">' +
      '<div style="margin:10px 0">' + seg("exGroup", [["All", "All"], ["Push", "Push"], ["Pull", "Pull"], ["Legs", "Legs"], ["Core", "Core"]], g, "sm") + "</div>" +
      '<div class="exList">' + list.map(function (e) {
        return '<button class="exRow" data-act="pickEx" data-v="' + esc(e.name) + '" data-name="' + esc(e.name.toLowerCase() + " " + e.muscle + " " + e.equip) + '">' + exThumb(e.name) +
          '<span class="grow"><b>' + esc(e.name) + "</b><span>" + esc(cap(e.muscle)) + " · " + esc(e.equip) + "</span></span></button>";
      }).join("") + '</div><form class="inline" data-form="addEx" style="margin-top:10px"><input name="ex" placeholder="Or type your own"><button class="btn" type="submit">Add</button></form>');
  }
  function cap(x) { x = String(x || ""); return x.charAt(0).toUpperCase() + x.slice(1); }
  function filterFoods(q) {
    q = q.trim().toLowerCase();
    document.querySelectorAll("[data-name]").forEach(function (el) { el.style.display = !q || el.dataset.name.indexOf(q) >= 0 ? "" : "none"; });
    var qn = document.getElementById("quickName"); if (qn && q && !qn.dataset.touched) qn.value = document.getElementById("foodSearch").value;
  }

  // ---------- actions ----------
  function val(fd, n) { return (fd.get(n) || "").toString().trim(); }
  function logDate() { return S.foodDate || today(); }
  function logMeal() { return route() === "food/add" ? S.addMeal : mealNow(); }
  var ACT = {
    retryLoad: function () { S.loadErr = null; render(); refresh().then(function () { if (!S.loaded && !S.loadErr) S.loadErr = "Check your connection and try again."; render(); }); },
    authMode: function (el) { S.authMode = el.dataset.v || (S.authMode === "in" ? "welcome" : "in"); render(); },
    wRange: function (el) { S.wRange = el.dataset.v; render(); },
    scan: function () { startScan(); },
    newFromCode: function (el) { S.pendingCode = el.dataset.v; closeModal(); if (route() !== "food/add") location.hash = "#/food/add?meal=" + logMeal(); else render(); var q = document.getElementById("quickName"); if (q) q.focus(); toast("Type it in from the label"); },
    obNext: function () { var ob = obState(); ob.i++; obSave(); render(); window.scrollTo(0, 0); },
    obBack: function () { var ob = obState(); ob.i = Math.max(0, ob.i - 1); obSave(); render(); },
    obSupp: function (el) { var ob = obState(), l = ob.a.supps || [], v = el.dataset.v, i = l.indexOf(v); if (i >= 0) l.splice(i, 1); else l.push(v); ob.a.supps = l; obSave(); render(); },
    obAddCreatine: function () { var ob = obState(); ob.a.supps = (ob.a.supps || []).concat(["creatine"]); obSave(); render(); },
    suppTick: function (el) { var d = el.dataset.d, id = el.dataset.id, ex = S.rows.supp_log.filter(function (r) { return r.supp_id === id && r.date === d; })[0];
      if (ex) del("supp_log", ex.id); else put("supp_log", { date: d, supp_id: id, time: d === today() ? clock() : null }); render(); },
    suppOff: function (el) { var sp = S.rows.supps.filter(function (x) { return x.id === el.dataset.id; })[0]; if (sp) { closeModal(); put("supps", Object.assign({}, sp, { active: false })); toast("Removed " + sp.name); render(); } },
    suppQuick: function (el) { var c = SUPP_CAT.filter(function (x) { return x.k === el.dataset.v; })[0]; if (c) { put("supps", { name: c.name, dose: c.dose, slot: c.slot, active: true }); toast("Added " + c.short); render(); } },
    obPick: function (el) {
      var ob = obState(), key = el.dataset.k, v = el.dataset.v;
      ob.a[key] = key === "rate" || (key === "sleep" && v !== "auto") ? Number(v) : v;
      ob.i++; obSave(); render(); window.scrollTo(0, 0);
    },
    pickDay: function (el) { var d = el.dataset.d; S.foodDate = d === today() ? null : d; render(); },
    acct: function (el) {
      var em = el.dataset.v === "email";
      openModal('<form class="f" data-form="acct" data-v="' + el.dataset.v + '"><h3>' + (em ? "Change email" : "Change password") + "</h3>" +
        (em ? '<label class="fl">New email<input name="a" type="email" autocomplete="email" required></label>' :
          '<label class="fl">New password<input name="a" type="password" minlength="8" autocomplete="new-password" required></label><label class="fl">Confirm new password<input name="b" type="password" minlength="8" autocomplete="new-password" required></label>') +
        '<div class="err" id="acctErr"></div><button class="btn fill wide" type="submit">Save</button></form>');
    },
    exPick: function () { exPicker(); },
    exGroup: function (el) { S.exGroup = el.dataset.v; exPicker(); },
    pickEx: function (el) { closeModal(); addExercise(el.dataset.v); },
    msView: function () { S.msView = ((S.msView || 0) + 1) % 3; render(); },
    rateKey: function (el) { S.rateKey = el.dataset.v; render(); },
    wMode: function (el) { S.wMode = el.dataset.v; render(); },
    bodyTab: function (el) { location.hash = "#/" + el.dataset.v; },
    addMeal: function (el) { S.addMeal = el.dataset.v; location.replace("#/food/add?meal=" + el.dataset.v); },
    theme: function (el) { localStorage.setItem("steady:theme", el.dataset.v); applyTheme(); render(); },
    del: function (el) { del(el.dataset.t, el.dataset.id); closeModal(); toast("Deleted"); render(); },
    fab: function () {
      var open = openSleep();
      openModal('<h3 style="margin:0 0 14px">Log something</h3><div class="actions">' +
        '<button data-act="logWeight">' + icon("scale", "c2") + "Weight</button>" +
        '<button data-act="goAdd">' + icon("bowl", "c1") + "Food</button>" +
        '<button data-act="goTrain">' + icon("dumbbell", "c3") + "Workout</button>" +
        (open ? '<button data-act="wake">' + icon("moon", "c4") + "I'm awake</button>" : '<button data-act="sleepStart">' + icon("moon", "c4") + "Start sleep</button>") + "</div>");
    },
    logWeight: function () { weightModal(); },
    editWeight: function (el) { weightModal(el.dataset.id); },
    repMode: function (el) { S.repMode = el.dataset.v; render(); },
    repDay: function (el) { var d = el.dataset.d; S.foodDate = d === today() ? null : d; S.repMode = "day"; render(); },
    progGroup: function (el) { S.progGroup = el.dataset.v; S.progEx = null; render(); },
    progEx: function (el) { S.progEx = S.progEx === el.dataset.v ? null : el.dataset.v; render(); },
    lbMore: function () { S.lbN = (S.lbN || 120) + 120; render(); },
    goAdd: function () { closeModal(); location.hash = "#/food/add?meal=" + mealNow(); },
    goTrain: function () { closeModal(); location.hash = "#/train"; },
    suppEdit: function (el) { suppModal(el.dataset.id); },
    foodTab: function (el) { S.foodTab = el.dataset.v; render(); },
    editSleep: function (el) { sleepModal(el.dataset.id); },
    pickW: function (el) { S.trainPick = el.dataset.v === "1"; render(); window.scrollTo(0, 0); },
    startW: function (el) { S.trainPick = false; localStorage.setItem(k("workout"), JSON.stringify({ date: today(), name: el.dataset.v })); render(); window.scrollTo(0, 0); },
    endW: function () { localStorage.removeItem(k("workout")); render(); },
    skipEx: function (el) {
      var t = today(), ex = el.dataset.ex;
      var extra = JSON.parse(localStorage.getItem(k("extraEx")) || "{}"); extra[t] = (extra[t] || []).filter(function (e) { return e !== ex; }); localStorage.setItem(k("extraEx"), JSON.stringify(extra));
      var skip = JSON.parse(localStorage.getItem(k("skipEx")) || "{}"); skip[t] = (skip[t] || []).concat([ex]); localStorage.setItem(k("skipEx"), JSON.stringify(skip));
      render();
    },
    foodDay: function (el) { var d = L.addDays(S.foodDate || today(), +el.dataset.v); if (d <= today()) { S.foodDate = d === today() ? null : d; render(); } },
    relog: function (el) {
      var r = S.rows.food_log.filter(function (x) { return x.id === el.dataset.id; })[0]; if (!r) return;
      put("food_log", { date: logDate(), time: clock(), meal: logMeal(), food_id: r.food_id, name: r.name, grams: r.grams, kcal: r.kcal, p: r.p, c: r.c, f: r.f });
      toast("Added " + r.name + " to " + logMeal()); S.openMeal = logMeal(); render();
    },
    logFood: function (el) {
      var food = S.rows.foods.filter(function (x) { return x.id === el.dataset.id; })[0]; if (!food) return;
      var g = L.num(food.serving_g) || 100, m = L.foodFor(food, g);
      put("food_log", { date: logDate(), time: clock(), meal: logMeal(), food_id: food.id, name: food.name, grams: g, kcal: m.kcal, p: m.p, c: m.c, f: m.f });
      toast("Added " + food.name + " to " + logMeal()); S.openMeal = logMeal(); render();
    },
    copyMeal: function (el) {
      var d = logDate(), m = el.dataset.v, y = foodOn(L.addDays(d, -1)).filter(function (r) { return r.meal === m; });
      y.forEach(function (r) { put("food_log", { date: d, time: r.time, meal: r.meal, food_id: r.food_id, name: r.name, grams: r.grams, kcal: r.kcal, p: r.p, c: r.c, f: r.f }); });
      toast("Copied " + y.length + " item" + (y.length === 1 ? "" : "s")); render();
    },
    sleepStart: function () { closeModal(); put("sleep_log", { start_at: new Date().toISOString(), end_at: null }); toast("Good night"); render(); },
    wake: function () {
      closeModal();
      var o = openSleep(); if (!o) return;
      var row = Object.assign({}, o, { end_at: new Date().toISOString() });
      if (L.sleepHours(row) === null) { toast("That sleep is over 24 hours. Delete it and add the night by hand.", true); return; }
      put("sleep_log", row); toast("Slept " + L.fmtHours(L.sleepHours(row))); render();
    },
    signOut: async function () { await sb.auth.signOut(); },
    reload: function () { location.reload(); }
  };
  document.addEventListener("click", function (e) {
    var el = e.target.closest("[data-act]"); if (!el || !ACT[el.dataset.act]) return;
    e.preventDefault(); e.stopPropagation(); ACT[el.dataset.act](el, e);
  });
  document.addEventListener("toggle", function (e) { var m = e.target.dataset && e.target.dataset.meal; if (m) S.openMeal = e.target.open ? m : (S.openMeal === m ? null : S.openMeal); }, true);
  document.addEventListener("change", function (e) { if (e.target.dataset.actChange === "progEx") { S.progEx = e.target.value; render(); } });
  document.addEventListener("input", function (e) {
    if (e.target.id === "foodSearch") filterFoods(e.target.value);
    if (e.target.id === "exSearch") { var q = e.target.value.trim().toLowerCase(); document.querySelectorAll(".exRow").forEach(function (el) { el.style.display = !q || el.dataset.name.indexOf(q) >= 0 ? "" : "none"; }); }
    if (e.target.id === "scanGrams" && S.scanned) { var pv = document.getElementById("scanPrev"); if (pv) pv.textContent = scanPreview(S.scanned, L.num(e.target.value) || 0); }
    if (e.target.id === "quickName") e.target.dataset.touched = "1";
  });
  document.addEventListener("keydown", function (e) { if (e.key === "Escape") closeModal(); });

  var FORMS = {
    auth: async function (f, fd) {
      var err = document.getElementById("authErr"), btn = f.querySelector("[type=submit]");
      err.textContent = ""; btn.disabled = true;
      try {
        var email = val(fd, "email"), password = val(fd, "password"), res;
        if (S.authMode === "up") {
          res = await sb.auth.signUp({ email: email, password: password });
          if (res.error) throw res.error;
          if (res.data.user && res.data.user.identities && res.data.user.identities.length === 0) { err.className = "err"; err.textContent = "That email already has an account. Sign in with it instead."; S.authMode = "in"; return; }
          if (!res.data.session) { err.className = "hint"; err.textContent = "Check your email for a link to confirm your account, then sign in here."; S.authMode = "in"; }
        } else {
          var lock = JSON.parse(localStorage.getItem("steady:authLock") || '{"n":0,"until":0}');
          if (lock.until > Date.now()) throw new Error("Too many tries. Wait " + Math.ceil((lock.until - Date.now()) / 1000) + " seconds and try again.");
          res = await sb.auth.signInWithPassword({ email: email, password: password });
          if (res.error) { lock.n++; if (lock.n >= 5) { lock.until = Date.now() + 30000 * Math.pow(2, Math.min(4, lock.n - 5)); } localStorage.setItem("steady:authLock", JSON.stringify(lock)); throw res.error; }
          localStorage.removeItem("steady:authLock");
        }
      } catch (e) { err.className = "err"; err.textContent = e.message || String(e); }
      finally { btn.disabled = false; }
    },
    ob: function (f, fd) {
      var ob = obState(), a = ob.a, key = f.dataset.k;
      if (key === "height") {
        var ft = L.num(val(fd, "ft")), inch = L.num(val(fd, "in")) || 0;
        if (!ft || ft < 3 || ft > 8 || inch < 0 || inch >= 12) { toast("Enter feet and inches, like 5 and 10", true); return; }
        a.heightIn = ft * 12 + inch;
      } else if (key === "display_name") {
        if (!val(fd, key)) return; a.display_name = val(fd, key);
      } else {
        var n = L.num(val(fd, key));
        var ok = key === "age" ? n >= 13 && n <= 100 : n >= 50 && n <= 1000;
        if (!ok) { toast(key === "age" ? "Enter your age in years" : "Enter a weight in pounds", true); return; }
        if (key === "goalLb" && a.goal === "lose" && n >= a.lb) { toast("For losing weight, pick a goal below " + fmt(a.lb) + " lb", true); return; }
        if (key === "goalLb" && a.goal === "gain" && n <= a.lb) { toast("For gaining, pick a goal above " + fmt(a.lb) + " lb", true); return; }
        a[key] = n;
      }
      ob.i++; obSave(); render(); window.scrollTo(0, 0);
    },
    onboard: function (f, fd) {
      var a = obState().a, pl = obPlan(a); if (!pl) return;
      a.adj = { kcal: L.num(val(fd, "kcal_target")) || pl.kcal, protein: L.num(val(fd, "protein_target")) || pl.protein, sleep: L.num(val(fd, "sleep_need_h")) || 8 };
      if (!S.user) { obState().i++; obSave(); render(); window.scrollTo(0, 0); return; }
      finishOnboard(a); location.hash = "#/home"; render();
    },
    acct: async function (f, fd) {
      var em = f.dataset.v === "email", err = document.getElementById("acctErr");
      if (!em && val(fd, "a") !== val(fd, "b")) { err.textContent = "The passwords don't match."; return; }
      var res = await sb.auth.updateUser(em ? { email: val(fd, "a") } : { password: val(fd, "a") });
      if (res.error) { err.textContent = res.error.message; return; }
      closeModal(); toast(em ? "Check your new inbox to confirm the change" : "Password updated");
    },
    obAccount: async function (f, fd) {
      var err = document.getElementById("authErr"), btn = f.querySelector("[type=submit]"), a = obState().a;
      if (val(fd, "password") !== val(fd, "password2")) { err.textContent = "The passwords don't match."; return; }
      a.display_name = val(fd, "name") || a.display_name; obSave();
      err.textContent = ""; btn.disabled = true;
      try {
        localStorage.setItem("steady:pending", JSON.stringify(Object.assign({}, a, { email: String(val(fd, "email") || "").trim().toLowerCase() })));
        var res = await sb.auth.signUp({ email: val(fd, "email"), password: val(fd, "password") });
        if (res.error) { localStorage.removeItem("steady:pending"); throw res.error; }
        if (res.data.user && res.data.user.identities && res.data.user.identities.length === 0) { localStorage.removeItem("steady:pending"); throw new Error("That email already has an account. Sign in instead."); }
        if (!res.data.session) { err.className = "hint"; err.textContent = "Check your email to confirm your account, then sign in. Your plan is saved."; }
      } catch (e) { err.className = "err"; err.textContent = e.message || String(e); }
      finally { btn.disabled = false; }
    },
    supp: function (f, fd) { var name = (val(fd, "name") || "").trim(), id = val(fd, "id"); if (!name) return;
      var old = id ? S.rows.supps.filter(function (x) { return x.id === id; })[0] : null;
      put("supps", Object.assign({}, old || {}, { name: name.slice(0, 60), dose: (val(fd, "dose") || "").slice(0, 80) || null, slot: val(fd, "slot") || "any", active: true })); closeModal(); toast((old ? "Saved " : "Added ") + name); render(); },
    weight: function (f, fd) {
      var lb = L.num(val(fd, "lb")); if (!lb || lb < 50 || lb > 1000) { toast("That doesn't look like a weight in pounds", true); return; }
      var d = val(fd, "date") || today();
      var wid = val(fd, "id"), old = wid ? S.rows.weights.filter(function (x) { return x.id === wid; })[0] : null;
      put("weights", { id: wid || undefined, date: d, lb: lb, time: old ? old.time : d === today() ? clock() : null, note: val(fd, "note") || null });
      closeModal(); toast("Saved " + fmt(lb) + " lb"); render();
    },
    set: function (f, fd) {
      var reps = L.num(val(fd, "reps")), lb = L.num(val(fd, "lb"));
      if (!reps || reps <= 0) { toast("Enter reps", true); return; }
      var ex = f.dataset.ex, t = today(), n = setsOn(t).filter(function (s) { return s.exercise === ex; }).length;
      put("sets", { date: t, workout: currentWorkout() || "Custom", exercise: ex, set_no: n + 1, lb: lb || 0, reps: Math.round(reps) });
      render();
      var again = document.querySelector('form[data-ex="' + CSS.escape(ex) + '"] input[name=reps]'); if (again) again.focus({ preventScroll: true });
    },
    addEx: function (f, fd) { var ex = val(fd, "ex"); if (ex) { addExercise(ex); closeModal(); } },
    cardio: function (f, fd) {
      var m = L.num(val(fd, "minutes")); if (!m || m <= 0) { toast("Enter minutes", true); return; }
      put("cardio", { date: today(), kind: val(fd, "kind"), minutes: m, miles: L.num(val(fd, "miles")) });
      toast("Cardio logged"); render();
    },
    quick: function (f, fd) {
      var name = val(fd, "name"), kcal = L.num(val(fd, "kcal")); if (!name || kcal === null) { toast("Enter a name and calories", true); return; }
      var meal = logMeal();
      var row = { date: logDate(), time: clock(), meal: meal, name: name, grams: null, kcal: kcal, p: L.num(val(fd, "p")) || 0, c: L.num(val(fd, "c")) || 0, f: L.num(val(fd, "f")) || 0 };
      if (fd.get("save")) {
        var food = put("foods", { name: name, source: S.pendingCode ? "barcode" : "manual", fdc_id: S.pendingCode || null, serving_g: 100, serving_name: "1 serving", kcal100: row.kcal, p100: row.p, c100: row.c, f100: row.f });
        row.food_id = food.id; row.grams = null;
      }
      S.pendingCode = null; put("food_log", row); toast("Added " + name + " to " + meal); S.openMeal = meal; location.hash = "#/food";
    },
    barcode: function (f, fd) { lookupBarcode(val(fd, "code")); },
    logScanned: function (f, fd) {
      var sf = S.scanned; if (!sf) return; var g = L.num(val(fd, "grams")); if (!g || g <= 0) { toast("Enter an amount in grams", true); return; }
      var food = sf.id ? sf : put("foods", { name: sf.name, brand: sf.brand, source: "barcode", fdc_id: sf.fdc_id, serving_g: sf.serving_g, serving_name: sf.serving_name, kcal100: sf.kcal100, p100: sf.p100, c100: sf.c100, f100: sf.f100 });
      var m = L.foodFor(food, g), meal = val(fd, "meal") || logMeal();
      put("food_log", { date: logDate(), time: clock(), meal: meal, food_id: food.id, name: food.name, grams: g, kcal: m.kcal, p: m.p, c: m.c, f: m.f });
      S.scanned = null; closeModal(); toast("Added " + food.name + " to " + meal); S.openMeal = meal; location.hash = "#/food";
    },
    sleepManual: function (f, fd) {
      var s = new Date(val(fd, "start")), e = new Date(val(fd, "end"));
      var row = { start_at: s.toISOString(), end_at: e.toISOString() }, id = val(fd, "id"); if (id) row.id = id;
      if (!(e > s) || L.sleepHours(row) === null) { toast("Wake time must be after sleep time, within 24 hours", true); return; }
      if (e > new Date(Date.now() + 5 * 60000)) { toast("Wake time is in the future", true); return; }
      put("sleep_log", row); closeModal(); toast("Saved " + L.fmtHours(L.sleepHours(row))); render();
    },
    settings: function (f, fd) {
      var tzv = val(fd, "timezone"); try { new Intl.DateTimeFormat("en-US", { timeZone: tzv }); } catch (e) { toast("Unknown time zone", true); return; }
      putProfile({ display_name: val(fd, "display_name"), goal_lb: L.num(val(fd, "goal_lb")), commit_rate: L.num(val(fd, "commit_rate")), sleep_need_h: L.num(val(fd, "sleep_need_h")) || 8,
        kcal_target: L.num(val(fd, "kcal_target")), protein_target: L.num(val(fd, "protein_target")), carb_target: L.num(val(fd, "carb_target")), fat_target: L.num(val(fd, "fat_target")), timezone: tzv });
      toast("Saved"); location.hash = "#/home";
    }
  };
  document.addEventListener("submit", function (e) {
    var f = e.target, name = f.dataset.form; if (!FORMS[name]) return;
    e.preventDefault(); FORMS[name](f, new FormData(f));
  });

  // ---------- boot ----------
  async function setUser(user) {
    if ((S.user && user && S.user.id === user.id) || (!S.user && !user && S.booted)) return;
    S.user = user || null; S.profile = null; S.loaded = false; S.loadErr = null; if (user) localStorage.setItem("steady:seen", "1");
    if (!user && localStorage.getItem("steady:seen")) S.authMode = "in"; TABLES.forEach(function (t) { S.rows[t] = []; });
    if (!S.user) { render(); return; }
    loadCache(); if (S.profile && S.profile.onboarded_at) S.loaded = true;
    var pend = null; try { pend = JSON.parse(localStorage.getItem("steady:pending") || "null"); } catch (e) {}
    if (pend && pend.email && pend.email !== (user.email || "").toLowerCase()) { localStorage.removeItem("steady:pending"); pend = null; }
    if (pend) { finishOnboard(pend); location.hash = "#/home"; }
    render();
    try { await flush(); await loadServer(); }
    catch (e) { S.loadErr = isTransient(e) ? "Check your connection and try again." : e.message; if (!isTransient(e)) toast("Couldn't load your data: " + e.message, true); }
    render();
  }
  sb.auth.onAuthStateChange(function (ev, session) { setTimeout(function () { setUser(session ? session.user : null); }, 0); });
  sb.auth.getSession().then(function (r) { S.booted = true; setUser(r.data.session ? r.data.session.user : null); if (!r.data.session) render(); });
  setInterval(function () { if (S.user && route() === "sleep" && openSleep() && !document.getElementById("scrim")) render(); }, 60000);
})();
