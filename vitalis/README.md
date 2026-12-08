# Vitalis (multi-user Personal App, IDE 314 Launchpad project)

Static site + Supabase. No build step: open `index.html` through any static server.

- `js/config.js` app name, version, Supabase URL and publishable key (safe to publish; RLS protects data).
- `js/logic.js` pure logic (trend weight, food totals, sleep, strength). Tests: `node tests/logic.test.js`.
- `js/app.js` UI, auth, local outbox (saves retry until the server accepts them).
- `js/vendor/supabase.js` supabase-js 2.120.0 UMD, vendored so the app does not depend on a CDN.
- `supabase/*.sql` migrations, already applied to project "Claude Code" (vsbwvorsibamfxcfqkvm).

Local preview: `python -m http.server 8080` in this folder, then http://localhost:8080.
