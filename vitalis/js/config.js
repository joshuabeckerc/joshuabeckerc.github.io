// Public settings. The publishable key is safe to ship in a web page: Row Level Security on every table
// means a signed-in user can only read and write their own rows. Never put the service-role key here.
window.APP_CONFIG = {
  name: "Vitalis",     // app name; change in one place
  version: "0.07",
  theme: "auto",       // default look: "light", "dark" or "auto" (match the phone); users can switch in Settings
  palette: { light: "violet", dark: "graphite" },  // Josh 2026-12-08: violet in light mode, graphite in dark
  url: "https://vsbwvorsibamfxcfqkvm.supabase.co",
  key: "sb_publishable_Ph8y1iDwp0HU6kQcqMdO7g_00nKjZkN"
};
