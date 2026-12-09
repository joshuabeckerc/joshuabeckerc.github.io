// Pure logic: dates, weight trend, food totals, sleep, strength. No DOM, no network, so it can be tested in Node.
// Dates are "YYYY-MM-DD" strings in the USER's time zone; days are counted in UTC so DST never shifts them.
(function (root) {
  var L = {};

  L.dayNumber = function (s) { var p = s.split("-"); return Math.round(Date.UTC(+p[0], +p[1] - 1, +p[2]) / 86400000); };
  L.diffDays = function (a, b) { return L.dayNumber(b) - L.dayNumber(a); };
  L.addDays = function (s, n) { return new Date((L.dayNumber(s) + n) * 86400000).toISOString().slice(0, 10); };
  L.isDate = function (s) { return typeof s === "string" && /^\d{4}-\d{2}-\d{2}$/.test(s); };

  function parts(d, tz, opts) {
    var o = {};
    new Intl.DateTimeFormat("en-CA", Object.assign({ timeZone: tz }, opts)).formatToParts(d).forEach(function (p) { o[p.type] = p.value; });
    return o;
  }
  /** Calendar date for an instant in a time zone. */
  L.dateIn = function (d, tz) { var o = parts(d, tz, { year: "numeric", month: "2-digit", day: "2-digit" }); return o.year + "-" + o.month + "-" + o.day; };
  /** Clock time "HH:MM" for an instant in a time zone. */
  L.clockIn = function (d, tz) { var o = parts(d, tz, { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }); return o.hour + ":" + o.minute; };
  L.num = function (v) {
    if (v === null || v === undefined || v === "") return null;
    var n = typeof v === "number" ? v : parseFloat(String(v).replace(/,/g, ""));
    return isFinite(n) ? n : null;
  };
  L.round = function (n, d) { var m = Math.pow(10, d || 0); return Math.round(n * m) / m; };

  /** "Mon 3" style label for a date string. */
  L.dayLabel = function (s) {
    var d = new Date(L.dayNumber(s) * 86400000);
    return d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
  };

  // ---------- weight ----------
  /** One entry per date (the lowest that day), sorted by date. */
  L.dailyLowest = function (entries) {
    var by = {};
    (entries || []).forEach(function (e) {
      var lb = L.num(e.lb);
      if (!L.isDate(e.date) || lb === null || lb <= 0) return;
      if (!(e.date in by) || lb < by[e.date]) by[e.date] = lb;
    });
    return Object.keys(by).sort().map(function (d) { return { date: d, lb: by[d] }; });
  };
  /** Exponential smoothing, 10% per day (Happy Scale family). A gap of n days moves the trend n daily steps. */
  L.trendSeries = function (entries, alpha) {
    var a = alpha === undefined ? 0.1 : alpha, out = [], trend = null, prev = null;
    L.dailyLowest(entries).forEach(function (e) {
      if (trend === null) trend = e.lb;
      else trend += (1 - Math.pow(1 - a, L.diffDays(prev, e.date))) * (e.lb - trend);
      prev = e.date;
      out.push({ date: e.date, lb: e.lb, trend: trend });
    });
    return out;
  };
  L.weightStats = function (entries, opts) {
    opts = opts || {};
    var s = L.trendSeries(entries);
    var r = { trendLb: null, scaleLb: null, changeFromStart: null, pacePerWeek: null, projectedDate: null, daysUsed: s.length, series: s };
    if (!s.length) return r;
    var last = s[s.length - 1];
    r.trendLb = last.trend; r.scaleLb = last.lb;
    var base = s[0];
    if (opts.baselineDate) for (var i = 0; i < s.length; i++) { if (s[i].date >= opts.baselineDate) { base = s[i]; break; } }
    r.changeFromStart = last.trend - base.trend;
    var cutoff = L.addDays(last.date, -21);
    var recent = s.filter(function (p) { return p.date >= cutoff; });
    var span = L.diffDays(recent[0].date, last.date);
    if (span >= 1) r.pacePerWeek = (recent[0].trend - last.trend) / (span / 7); // positive = losing
    var goal = L.num(opts.goalLb);
    if (goal !== null && s.length >= 7 && r.pacePerWeek !== null && r.pacePerWeek > 0 && last.trend > goal) {
      var days = Math.ceil((last.trend - goal) / (r.pacePerWeek / 7));
      if (days < 3650) r.projectedDate = L.addDays(opts.today || last.date, days);
    }
    return r;
  };
  /** Range filter for charts. range: "1M" | "3M" | "6M" | "ALL" */
  L.rangeStart = function (range, today) {
    var days = { "1M": 30, "3M": 91, "6M": 182 }[range];
    return days ? L.addDays(today, -days) : "0000-01-01";
  };

  // ---------- food ----------
  /** Macros for a grams amount of a food (food values are per 100 g). */
  L.foodFor = function (food, grams) {
    var g = L.num(grams) || 0, k = g / 100;
    return {
      kcal: L.round((L.num(food.kcal100) || 0) * k, 0),
      p: L.round((L.num(food.p100) || 0) * k, 1),
      c: L.round((L.num(food.c100) || 0) * k, 1),
      f: L.round((L.num(food.f100) || 0) * k, 1)
    };
  };
  L.dayTotals = function (rows) {
    var t = { kcal: 0, p: 0, c: 0, f: 0, items: 0 };
    (rows || []).forEach(function (r) {
      t.kcal += L.num(r.kcal) || 0; t.p += L.num(r.p) || 0; t.c += L.num(r.c) || 0; t.f += L.num(r.f) || 0; t.items++;
    });
    t.kcal = L.round(t.kcal, 0); t.p = L.round(t.p, 1); t.c = L.round(t.c, 1); t.f = L.round(t.f, 1);
    return t;
  };
  /** Default calorie/protein suggestion from current weight (lb) and goal. A starting point, not medical advice. */
  L.suggestTargets = function (currentLb, goalLb) {
    var cur = L.num(currentLb) || 0, goal = L.num(goalLb);
    var losing = goal !== null && goal < cur;
    var maintenance = cur * 14;          // rough maintenance for a lightly active adult
    var kcal = Math.round((losing ? maintenance - 500 : maintenance) / 50) * 50;
    var protein = Math.round(((goal && goal > 0) ? goal : cur) * 0.8 / 5) * 5; // ~0.8 g per lb of goal weight
    return { kcal: Math.max(1200, kcal), protein: Math.max(60, protein) };
  };
  /** Starting plan from body stats, like MacroFactor / MyFitnessPal: Mifflin-St Jeor BMR x activity, minus the pace.
   *  a = { sex: "m"|"f"|"x", age, heightIn, lb, activity: 1.2..1.725, goal: "lose"|"maintain"|"gain", goalLb, rate (lb/week) } */
  L.ACTIVITY = { low: 1.2, light: 1.375, active: 1.55, very: 1.725 };
  L.planTargets = function (a) {
    var kg = L.num(a.lb) * 0.4536, cm = L.num(a.heightIn) * 2.54, age = L.num(a.age);
    if (!kg || !cm || !age) return null;
    var bmr = 10 * kg + 6.25 * cm - 5 * age + (a.sex === "m" ? 5 : a.sex === "f" ? -161 : -78);
    var tdee = bmr * (L.ACTIVITY[a.activity] || 1.375);
    var rate = a.goal === "maintain" ? 0 : Math.max(0, L.num(a.rate) || 0);
    var delta = rate * 500 * (a.goal === "gain" ? 1 : -1);
    var floor = a.sex === "m" ? 1500 : 1200;
    var kcal = Math.max(floor, Math.round((tdee + delta) / 50) * 50);
    var basis = a.goal !== "maintain" && L.num(a.goalLb) ? L.num(a.goalLb) : L.num(a.lb);
    var protein = Math.max(60, Math.round(basis * 0.8 / 5) * 5);
    var fat = Math.round(kcal * 0.28 / 9 / 5) * 5, carbs = Math.max(0, Math.round((kcal - protein * 4 - fat * 9) / 4 / 5) * 5);
    var gap = L.num(a.goalLb) !== null ? Math.abs(L.num(a.lb) - L.num(a.goalLb)) : 0;
    return { bmr: Math.round(bmr), maintenance: Math.round(tdee / 50) * 50, kcal: kcal, protein: protein, carbs: carbs, fat: fat,
             floored: kcal === floor && tdee + delta < floor, weeks: rate > 0 && gap ? Math.ceil(gap / rate) : null };
  };
  /** Recommended sleep range by age (National Sleep Foundation). */
  L.sleepRange = function (age) {
    age = L.num(age) || 25;
    return age < 18 ? [8, 10] : age < 26 ? [7, 9] : age < 65 ? [7, 9] : [7, 8];
  };
  /** Recent distinct foods from the log, newest first. */
  L.recentFoods = function (logRows, limit) {
    var seen = {}, out = [];
    (logRows || []).slice().sort(function (a, b) { return (b.date + (b.time || "")) < (a.date + (a.time || "")) ? -1 : 1; }).forEach(function (r) {
      var k = (r.food_id || "") + "|" + r.name;
      if (seen[k]) return; seen[k] = true; out.push(r);
    });
    return out.slice(0, limit || 12);
  };

  // ---------- sleep ----------
  L.sleepHours = function (s) {
    if (!s.end_at) return null;
    var h = (new Date(s.end_at) - new Date(s.start_at)) / 3600000;
    return h > 0 && h < 24 ? h : null;
  };
  /** Sleep belongs to the date you woke up. Returns [{date, hours}] oldest first, summing naps and night sleep per day. */
  L.sleepByDay = function (rows, tz) {
    var by = {};
    (rows || []).forEach(function (s) {
      var h = L.sleepHours(s); if (h === null) return;
      var d = L.dateIn(new Date(s.end_at), tz);
      by[d] = (by[d] || 0) + h;
    });
    return Object.keys(by).sort().map(function (d) { return { date: d, hours: L.round(by[d], 2) }; });
  };
  L.fmtHours = function (h) {
    if (h === null || h === undefined) return "–";
    var m = Math.round(h * 60); return Math.floor(m / 60) + "h " + ("0" + (m % 60)).slice(-2) + "m";
  };
  L.average = function (arr) { return arr.length ? arr.reduce(function (a, b) { return a + b; }, 0) / arr.length : null; };

  // ---------- training ----------
  /** Epley estimated one-rep max. */
  L.est1RM = function (lb, reps) { var w = L.num(lb), r = L.num(reps); return (w && r) ? w * (1 + r / 30) : null; };
  /** Best set per date for one exercise (by estimated 1RM), oldest first. */
  L.exerciseProgress = function (sets, exercise) {
    var by = {};
    (sets || []).forEach(function (s) {
      if (s.exercise !== exercise) return;
      var e = L.est1RM(s.lb, s.reps); if (e === null) return;
      if (!by[s.date] || e > by[s.date].e1rm) by[s.date] = { date: s.date, lb: s.lb, reps: s.reps, e1rm: e };
    });
    return Object.keys(by).sort().map(function (d) { return by[d]; });
  };
  /** Last logged sets for an exercise before a date, as "135 x 8, 135 x 7". */
  L.lastTime = function (sets, exercise, beforeDate) {
    var dates = {};
    (sets || []).forEach(function (s) { if (s.exercise === exercise && s.date < beforeDate) dates[s.date] = 1; });
    var ds = Object.keys(dates).sort(); if (!ds.length) return null;
    var d = ds[ds.length - 1];
    var rows = sets.filter(function (s) { return s.exercise === exercise && s.date === d; }).sort(function (a, b) { return a.set_no - b.set_no; });
    return { date: d, text: rows.map(function (s) { return (L.num(s.lb) || 0) + " x " + (s.reps || 0); }).join(", ") };
  };
  L.volume = function (rows) { return (rows || []).reduce(function (a, s) { return a + (L.num(s.lb) || 0) * (L.num(s.reps) || 0); }, 0); };
  /** Consecutive days up to today (or yesterday) with at least one entry. */
  L.streak = function (dates, today) {
    var set = {}; (dates || []).forEach(function (d) { set[d] = 1; });
    var d = set[today] ? today : L.addDays(today, -1), n = 0;
    while (set[d]) { n++; d = L.addDays(d, -1); }
    return n;
  };


  // ---------- Happy Scale-style progress ----------
  /** The goal split into `count` equal milestones from the start weight down to the goal (Happy Scale uses 10). */
  L.milestones = function (startLb, goalLb, trendLb, count) {
    var a = L.num(startLb), g = L.num(goalLb), t = L.num(trendLb), n = count || 10;
    if (a === null || g === null || t === null || g >= a) return null;
    var step = (a - g) / n, list = [];
    for (var i = 1; i <= n; i++) list.push(L.round(a - step * i, 1));
    list[n - 1] = g;
    var done = list.filter(function (x) { return t <= x + 1e-9; }).length;
    var next = done < n ? list[done] : null, prev = done ? list[done - 1] : a;
    return {
      list: list, size: L.round(step, 1), done: done, current: Math.min(done + 1, n), total: n, next: next,
      toNext: next === null ? 0 : L.round(Math.max(0, t - next), 1),
      progress: next === null ? 1 : Math.max(0, Math.min(1, (prev - t) / (prev - next))),
      overall: Math.max(0, Math.min(1, (a - t) / (a - g))), toGoal: L.round(Math.max(0, t - g), 1), lost: L.round(a - t, 1)
    };
  };
  /** Lowest single weigh-in in the last 10 days (Happy Scale's "10-day best"). */
  L.tenDayBest = function (entries, today) {
    var from = L.addDays(today, -9), best = null;
    L.dailyLowest(entries).forEach(function (e) { if (e.date >= from && e.date <= today && (best === null || e.lb < best.lb)) best = e; });
    return best;
  };
  /** Rates in lb lost per week: commitment (set by the user), current (last 3 weeks of trend), overall (since the start). */
  L.rates = function (series, commitment, pace) {
    var overall = null;
    if (series.length >= 2) { var d = L.diffDays(series[0].date, series[series.length - 1].date); if (d >= 7) overall = (series[0].trend - series[series.length - 1].trend) / (d / 7); }
    return { commitment: L.num(commitment), current: pace === undefined ? null : pace, overall: overall };
  };
  /** Date the trend reaches `targetLb` at `rate` lb/week, or null if it never will. */
  L.dateAt = function (fromLb, targetLb, rate, today) {
    if (rate === null || rate === undefined || !(rate > 0) || fromLb <= targetLb) return null;
    var days = Math.ceil((fromLb - targetLb) / (rate / 7));
    return days < 3650 ? L.addDays(today, days) : null;
  };

  // ---------- sleep patterns ----------
  function minsIn(iso, tz) { var hm = L.clockIn(new Date(iso), tz).split(":"); return +hm[0] * 60 + +hm[1]; }
  function median(a) { if (!a.length) return null; var s = a.slice().sort(function (x, y) { return x - y; }), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; }
  function sd(a) { if (a.length < 2) return null; var m = a.reduce(function (x, y) { return x + y; }, 0) / a.length; return Math.sqrt(a.reduce(function (x, y) { return x + (y - m) * (y - m); }, 0) / (a.length - 1)); }
  /** "HH:MM" (24h) from minutes after midnight, wrapping. */
  L.clockFromMins = function (m) { m = ((Math.round(m) % 1440) + 1440) % 1440; return ("0" + Math.floor(m / 60)).slice(-2) + ":" + ("0" + (m % 60)).slice(-2); };
  /**
   * Patterns from the last `days` nights: usual bedtime and wake time, how regular bedtime is, weekday vs weekend sleep,
   * sleep debt, and a suggested bedtime tonight (usual wake time minus need, earlier when in debt).
   */
  L.sleepPatterns = function (rows, tz, needH, today, days) {
    days = days || 14; var need = L.num(needH) || 8, from = L.addDays(today, -(days - 1));
    var nights = (rows || []).filter(function (s) { return s.end_at && L.sleepHours(s) !== null && L.sleepHours(s) >= 3; })
      .map(function (s) { return { s: s, wake: L.dateIn(new Date(s.end_at), tz), h: L.sleepHours(s) }; })
      .filter(function (n) { return n.wake >= from && n.wake <= today; });
    var out = { nights: nights.length, need: need, ready: nights.length >= 5 };
    if (!nights.length) return out;
    // bedtimes as minutes after noon so 11 PM and 1 AM sort correctly
    var beds = nights.map(function (n) { var m = minsIn(n.s.start_at, tz); return m < 720 ? m + 720 : m - 720; });
    var wakes = nights.map(function (n) { return minsIn(n.s.end_at, tz); });
    out.bedtime = L.clockFromMins(median(beds) + 720); out.wake = L.clockFromMins(median(wakes));
    out.bedSpread = sd(beds) === null ? null : Math.round(sd(beds));
    out.avg = L.average(nights.map(function (n) { return n.h; }));
    var byDay = L.sleepByDay(nights.map(function (n) { return n.s; }), tz);
    out.debt = Math.max(0, byDay.reduce(function (a, d) { return a + (need - d.hours); }, 0));
    var wk = [], we = [];
    nights.forEach(function (n) { var dow = new Date(L.dayNumber(n.wake) * 86400000).getUTCDay(); (dow === 0 || dow === 6 ? we : wk).push(n.h); });
    out.weekday = L.average(wk); out.weekend = L.average(we);
    out.consistency = out.bedSpread === null ? null : out.bedSpread <= 30 ? "steady" : out.bedSpread <= 60 ? "a bit irregular" : "irregular";
    var extra = Math.min(60, out.debt > 5 ? 45 : out.debt > 2 ? 30 : 0);
    out.extraMin = extra;
    out.suggestBed = L.clockFromMins(median(wakes) - need * 60 - extra);
    out.windDown = L.clockFromMins(median(wakes) - need * 60 - extra - 45);
    return out;
  };


  // ---- Recovery (ported from the Personal App): each muscle group needs ~48 h after hard sets (core 36 h).
  L.MUSCLES = ["chest", "back", "shoulders", "biceps", "triceps", "legs", "core"];
  L.MUSCLE_LABEL = { chest: "Chest", back: "Back", shoulders: "Shoulders", biceps: "Biceps", triceps: "Triceps", legs: "Legs", core: "Core" };
  L.RECOVER_H = { chest: 48, back: 48, shoulders: 48, biceps: 48, triceps: 48, legs: 48, core: 36 };
  var LIB_GROUP = { chest: "chest", shoulders: "shoulders", triceps: "triceps", lats: "back", "middle back": "back", "lower back": "back", traps: "back",
    biceps: "biceps", forearms: "biceps", quadriceps: "legs", hamstrings: "legs", calves: "legs", glutes: "legs", abductors: "legs", adductors: "legs", abdominals: "core" };
  var EX_EXTRA = { "bench press": ["chest", "triceps", "shoulders"], "incline dumbbell press": ["chest", "shoulders", "triceps"], "overhead press": ["shoulders", "triceps"],
    "dumbbell shoulder press": ["shoulders", "triceps"], dips: ["chest", "triceps"], "pull-ups": ["back", "biceps"], "lat pulldown": ["back", "biceps"],
    "barbell row": ["back", "biceps"], "seated cable row": ["back", "biceps"], "one-arm dumbbell row": ["back", "biceps"], "face pull": ["shoulders", "back"],
    squat: ["legs", "core"], "romanian deadlift": ["legs", "back"], deadlift: ["legs", "back"], plank: ["core"], "hanging leg raise": ["core"] };
  L.SPLIT_MUSCLES = { Push: ["chest", "shoulders", "triceps"], Pull: ["back", "biceps"], Legs: ["legs"], Upper: ["chest", "back", "shoulders", "biceps", "triceps"],
    Lower: ["legs", "core"], "Full body": ["chest", "back", "shoulders", "legs"], Core: ["core"] };
  L.musclesFor = function (name) {
    var n = String(name || "").toLowerCase();
    if (EX_EXTRA[n]) return EX_EXTRA[n];
    var lib = (typeof EXLIB !== "undefined" ? EXLIB : (typeof require === "function" ? (function () { try { return require("./exercises.js"); } catch (e) { return null; } })() : null));
    var e = lib && lib.find(name), g = e && LIB_GROUP[e.muscle];
    return g ? [g] : [];
  };
  var LEG_CARDIO = { run: 42, basketball: 42, stairs: 30, bike: 24, "incline walk": 18 };
  /** Hours left before each muscle group is ready. Sessions count as ending at 7 PM local on their date. */
  L.recovery = function (sets, cardio, nowMs) {
    var last = {}, why = {}, at = function (d) { return new Date(d + "T19:00:00").getTime(); };
    (sets || []).forEach(function (r) {
      if (!r.date || !(Number(r.reps) > 0)) return;
      L.musclesFor(r.exercise).forEach(function (m) {
        var ready = at(r.date) + L.RECOVER_H[m] * 3600000;
        if (!last[m] || ready > last[m]) { last[m] = ready; why[m] = r.workout || "lifting"; }
      });
    });
    (cardio || []).forEach(function (c) {
      var h = LEG_CARDIO[String(c.kind || "").toLowerCase()], min = Number(c.minutes) || 0;
      if (!c.date || !h || min < 30) return;
      var ready = at(c.date) + h * 3600000;
      if (!last.legs || ready > last.legs) { last.legs = ready; why.legs = String(c.kind).toLowerCase(); }
    });
    return L.MUSCLES.map(function (m) {
      var left = last[m] ? Math.max(0, Math.ceil((last[m] - nowMs) / 3600000)) : 0;
      return { muscle: m, label: L.MUSCLE_LABEL[m], hoursLeft: left, ready: left === 0, pct: left ? Math.max(0.05, 1 - left / Math.max(L.RECOVER_H[m], left)) : 1, from: why[m] || "" };
    });
  };
  /** Status of every workout and today's pick: all its muscles rested, then the one done longest ago, then list order. */
  L.recommendSplit = function (sets, cardio, nowMs) {
    var rec = L.recovery(sets, cardio, nowMs), by = {}, lastDone = {};
    rec.forEach(function (r) { by[r.muscle] = r; });
    (sets || []).forEach(function (s) { if (s.workout && (!lastDone[s.workout] || s.date > lastDone[s.workout])) lastDone[s.workout] = s.date; });
    var names = Object.keys(L.SPLIT_MUSCLES);
    var splits = names.map(function (n, i) {
      var ms = L.SPLIT_MUSCLES[n], ready = ms.filter(function (m) { return by[m].ready; }).length;
      var wait = Math.max.apply(null, ms.map(function (m) { return by[m].hoursLeft; }));
      return { name: n, muscles: ms, status: ready === ms.length ? "ready" : ready === 0 ? "recovering" : "partly", hoursLeft: wait, lastDone: lastDone[n] || null, order: i };
    });
    var cmp = function (a, b) { var x = a.lastDone || "0", y = b.lastDone || "0"; return x < y ? -1 : x > y ? 1 : a.order - b.order; };
    var main = ["Push", "Pull", "Legs"], used = main.some(function (n) { return lastDone[n]; }) ? main : ["Push", "Pull", "Legs", "Upper", "Lower", "Full body"];
    var pick = splits.filter(function (s) { return s.status === "ready" && used.indexOf(s.name) >= 0; }).sort(cmp)[0]
      || splits.filter(function (s) { return s.status === "ready" && s.name !== "Core"; }).sort(cmp)[0]
      || splits.filter(function (s) { return s.status === "ready"; })[0] || null;
    return { recovery: rec, splits: splits, pick: pick ? pick.name : null };
  };

  L.TEMPLATES = {
    Push: ["Bench press", "Incline dumbbell press", "Overhead press", "Lateral raise", "Cable fly", "Dips", "Triceps pushdown", "Overhead triceps extension"],
    Pull: ["Pull-ups", "Lat pulldown", "Barbell row", "Seated cable row", "One-arm dumbbell row", "Face pull", "Barbell curl", "Hammer curl"],
    Legs: ["Squat", "Romanian deadlift", "Leg press", "Walking lunge", "Leg extension", "Leg curl", "Hip thrust", "Calf raise"],
    Upper: ["Bench press", "Barbell row", "Overhead press", "Lat pulldown", "Incline dumbbell press", "Seated cable row", "Barbell curl", "Triceps pushdown"],
    Lower: ["Squat", "Romanian deadlift", "Leg press", "Hip thrust", "Leg curl", "Leg extension", "Calf raise", "Hanging leg raise"],
    "Full body": ["Squat", "Bench press", "Barbell row", "Overhead press", "Romanian deadlift", "Pull-ups", "Plank"],
    Core: ["Plank", "Hanging leg raise", "Cable crunch", "Ab wheel", "Russian twist"],
    Custom: []
  };

  if (typeof module !== "undefined" && module.exports) module.exports = L; else root.L = L;
})(typeof window !== "undefined" ? window : this);
