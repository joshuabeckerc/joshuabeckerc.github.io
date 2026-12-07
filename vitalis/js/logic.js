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

  L.TEMPLATES = {
    Push: ["Bench press", "Incline dumbbell press", "Overhead press", "Lateral raise", "Triceps pushdown"],
    Pull: ["Lat pulldown", "Barbell row", "Seated cable row", "Face pull", "Biceps curl"],
    Legs: ["Squat", "Romanian deadlift", "Leg press", "Leg curl", "Calf raise"],
    Upper: ["Bench press", "Barbell row", "Overhead press", "Lat pulldown", "Biceps curl", "Triceps pushdown"],
    Lower: ["Squat", "Romanian deadlift", "Leg press", "Leg curl", "Calf raise"],
    Custom: []
  };

  if (typeof module !== "undefined" && module.exports) module.exports = L; else root.L = L;
})(typeof window !== "undefined" ? window : this);
