// cover.mjs: the marketplace cover, from the real slate.html with a stub
// bridge and a made-up report. Never installed (catalog dev.files).
//
//   node cover.mjs slate.html /tmp/cover.html [report|settings|empty] [light|dark]
//   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
//     --hide-scrollbars --force-device-scale-factor=1.5 --window-size=920,400 \
//     --virtual-time-budget=3000 --screenshot=cover.png file:///tmp/cover.html
//
// 920×400 at 1.5× is the 1380×600 the catalog asks for. Colours are the Paper
// palette's (or a dark one, for checking).
import { readFileSync, writeFileSync } from "node:fs";
const [, , src, out, view = "report", mode = "light", width = ""] = process.argv;
const slate = readFileSync(src, "utf8");

// Made up: nothing here is anyone's data.
const P = {
  api: { id: "p-api", name: "atlas-api", path: "/home/you/dev/atlas-api" },
  web: { id: "p-web", name: "atlas-web", path: "/home/you/dev/atlas-web" },
  docs: { id: "p-docs", name: "field-guide", path: "/home/you/dev/field-guide" },
  game: { id: "p-game", name: "tidepool", path: "/home/you/dev/tidepool" },
};
const today = new Date();
const pad = (n) => String(n).padStart(2, "0");
const date = `${today.getFullYear()}-${pad(today.getMonth() + 1)}-${pad(today.getDate())}`;
const s = (label, projectId, live) => ({ kind: "session", label, id: label, harness: "claude", cwd: "", branch: "", projectId, live: live ? "agent-1" : null });
const pr = (n, projectId) => ({ kind: "pr", label: `#${n}`, number: n, projectId, url: "" });
const report = {
  version: 1, date, dateLabel: today.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" }),
  generated: "07:04", generatedAt: today.getTime(), window: "Fri 07:02 → Mon 07:04",
  headline: "The API shipped **rate limits for the public endpoints** and the web app is one review from its new billing page. Today is about **unblocking billing**: an agent is waiting on your call about proration, and the docs migration left work uncommitted.",
  projects: [P.api, P.web, P.docs, P.game].map(({ id, name }) => ({ id, name })),
  todos: [
    { id: "t1", projectId: P.web.id, projectName: P.web.name, text: "Decide how billing prorates a mid-month plan change", why: "The billing agent stopped to ask; both options are written up in its last message.", refs: [s("Billing page", P.web.id, true), pr(412, P.web.id)], carried: null },
    { id: "t2", projectId: P.api.id, projectName: P.api.name, text: "Review the webhook retry fix Sam asked you to look at", why: "Small, green, and blocking the partner rollout on Wednesday.", refs: [pr(1288, P.api.id)], carried: null },
    { id: "t3", projectId: P.api.id, projectName: P.api.name, text: "Merge the rate-limit headers change", why: "Reviewed and green since Friday; nothing else is waiting.", refs: [pr(1281, P.api.id), s("Rate limits", P.api.id)], carried: "2026-12-11" },
    { id: "t4", projectId: P.docs.id, projectName: P.docs.name, text: "Commit or discard the half-finished docs migration", why: "Uncommitted pages in a worktree whose session ended mid-run.", refs: [s("Docs migration", P.docs.id)], carried: null },
    { id: "t5", projectId: P.web.id, projectName: P.web.name, text: "Try the new onboarding flow on a phone", why: "Merged Saturday and nobody has opened it since.", refs: [pr(409, P.web.id)], carried: null },
    { id: "t6", projectId: P.game.id, projectName: P.game.name, text: "Close out the finished level-editor sessions", why: "Three sessions are done and unread; their branch merged.", refs: [s("Level editor", P.game.id)], carried: null },
  ],
  gaps: [], agent: { harness: "claude", model: "haiku" },
};
const config = { enabled: true, days: ["mon", "tue", "wed", "thu", "fri"], time: "07:00", harness: "claude", model: "haiku", models: { claude: "haiku" },
  projects: [P.api.id, P.web.id, P.docs.id, P.game.id], focus: "Billing is this month's priority. Keep the game project to anything broken." };
const state = view === "empty" ? {} : { config, report, done: { [date]: { t3: true } } };
const projects = [...Object.values(P), { id: "p-x", name: "dotfiles", path: "/home/you/dotfiles" }, { id: "p-y", name: "scratch", path: "/home/you/scratch" }]
  .map((p) => ({ ...p, nickname: null, host: "macos", active: false }));
const next = new Date(today); next.setDate(today.getDate() + 1); next.setHours(7, 0, 0, 0);

const light = `--radius-input:6px; --bg-window:#f3eee3; --bg-surface:#fffdf8; --bg-raised:#f1ece1; --bg-input:#fffdf8; --border-subtle:#e6dfd0; --border-strong:#cdc3b0;
  --text-primary:#3a342b; --text-secondary:#6f6658; --text-muted:#9d9383; --accent-default:#a2631f; --status-error:#b1442d;
  --status-warn:#a06d0a; --status-success:#3f8a4f; color-scheme: light;`;
const dark = `--radius-input:6px; --bg-window:#121211; --bg-surface:#1a1a18; --bg-raised:#242421; --bg-input:#1f1f1d; --border-subtle:#2e2e2a; --border-strong:#45453f;
  --text-primary:#e8e6df; --text-secondary:#b2afa4; --text-muted:#86837a; --accent-default:#8c86ff; --status-error:#e2695c;
  --status-warn:#e0a83a; --status-success:#5cbf7a; color-scheme: dark;`;

const stub = `<style>:root{${mode === "dark" ? dark : light} --font-ui: "Inter", -apple-system, "Helvetica Neue", sans-serif;
  --font-reading: "New York", "Iowan Old Style", Georgia, serif; --font-code: ui-monospace, Menlo, monospace;}${width ? `html{width:${width}px;overflow:hidden;border-right:1px dashed #999}` : ""}</style>
<script>
  window.slate = (() => {
    let st = ${JSON.stringify(state)};
    const on = {};
    return {
      readState: () => st, writeState: (k, v) => { st = { ...st, [k]: v }; },
      on: (n, f) => { (on[n] ??= []).push(f); }, notify() {}, copy() {}, menu: { set() {} },
      listProjects: async () => ({ projects: ${JSON.stringify(projects)}, hidden: false }),
      listHistory: async () => [], listSessions: async () => [],
      sessionOptions: async () => ({ harnesses: ["claude", "codex", "grok", "acp-opencode"].map((id) => ({ id, available: true })),
        models: { claude: [{ id: "default", label: "Default (recommended) — Opus 5.5" }, { id: "opus", label: "Opus 5.5" }, { id: "sonnet", label: "Sonnet 5.5" }, { id: "haiku", label: "Haiku 5.5" }], codex: [{ id: "gpt-6.2-sol", label: "GPT-6.2-Sol — GPT 6.2 Sol" }] } }),
      backend: { on() {}, call: async () => ({ running: null, last: null, next: ${next.getTime()}, config: st.config, report: st.report || null }) },
    };
  })();
</script>`;
// The app draws data-cf-icon elements itself; a stand-in for the ones the page uses.
const ICONS = {
  play: '<polygon points="6 3 20 12 6 21 6 3"/>',
  folder: '<path d="M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.69-.9L9.6 3.9A2 2 0 0 0 7.93 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2Z"/>',
  "chevron-down": '<path d="m6 9 6 6 6-6"/>',
  settings: '<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>',
};
const icons = `<script>
  const ICONS = ${JSON.stringify(ICONS)};
  const draw = () => document.querySelectorAll("i[data-cf-icon]:empty").forEach((i) => {
    i.innerHTML = '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + (ICONS[i.dataset.cfIcon] || "") + "</svg>";
  });
  new MutationObserver(draw).observe(document.documentElement, { childList: true, subtree: true });
</script>`;
let html = slate.replace("<head>", "<head>" + stub + icons);
if (view === "settings") html = html.replace("</body>", `<script>setTimeout(() => document.getElementById("gear").click(), 50)</script></body>`);
writeFileSync(out, html);
