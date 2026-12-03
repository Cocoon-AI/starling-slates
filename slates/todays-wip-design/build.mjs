// Generates slate.html for the Work in Progress design board (the slate in ../todays-wip).
//
//   node build.mjs   → slate.html (then `node sync.mjs` pushes it into Starling)
//
// The board mounts the real slate: ../todays-wip/ui.js and ui.css, through
// parts.mjs, with a stub bridge over sample data instead of the helper. So
// what's on the board is what ships, and a change to the slate shows up here
// on the next build. The sample days are relative to when you look at it.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { face, fontCss, fontLicense, sprite, uiCss, uiJs } from "../todays-wip/parts.mjs";

const here = dirname(fileURLToPath(import.meta.url));

// The board's own type: headings in Newsreader 700, Inter for app chrome, and
// Inconsolata standing in for the app's monospace.
const boardFonts = [fontLicense("Inter"), fontLicense("Inconsolata"), ...[
  ["Newsreader", "newsreader-latin-700-normal", 700],
  ["Public Sans", "public-sans-latin-700-normal", 700],
  ["Inter", "inter-latin-400-normal", 400], ["Inter", "inter-latin-500-normal", 500], ["Inter", "inter-latin-600-normal", 600],
  ["Inconsolata", "inconsolata-latin-400-normal", 400], ["Inconsolata", "inconsolata-latin-600-normal", 600],
].map((f) => face(...f))].join("\n");

const css = String.raw`
/* Starling's palette tokens, which a design canvas doesn't get. Paper is the
   one you run (src/styles/palettes.ts); dark is CodeForge's. */
:root{
  --canvas:#e6e0d4;--chrome:#efeae0;
  --bg-window:#f7f4ee;--bg-surface:#fffdf8;--bg-raised:#f1ece1;--bg-input:#fffdf8;
  --border-subtle:#ded7c8;--border-strong:#c6bcaa;
  --text-strong:#1e1b16;--text-primary:#403a31;--text-secondary:#7c7264;--text-muted:#a49a8b;
  --accent-default:#a2631f;--status-success:#4d7a41;--status-error:#b1442d;--status-warn:#8a6410;--status-info:#2c5f96;
  --font-ui:Inter,system-ui,"Segoe UI",sans-serif;--font-mono:Inconsolata,"JetBrains Mono",Consolas,monospace;
  --shadow-panel:0 1px 0 rgba(0,0,0,.02),0 8px 24px rgba(0,0,0,.13);
}
[data-palette=dark]{
  --canvas:#050506;--chrome:#16161a;
  --bg-window:#0a0a0c;--bg-surface:#16161a;--bg-raised:#1c1c22;--bg-input:#16161a;
  --border-subtle:#303039;--border-strong:#42424e;
  --text-strong:#ffffff;--text-primary:#e8e8ec;--text-secondary:#a6a6b2;--text-muted:#84848f;
  --accent-default:#7dd3fc;--status-success:#4ade80;--status-error:#f87171;--status-warn:#fbbf24;--status-info:#58a6ff;
  --shadow-panel:0 1px 0 rgba(255,255,255,.02),0 8px 24px rgba(0,0,0,.35);--shadow-card:none;
}
body{background:var(--canvas)}

/* ── Board ── */
.board{display:flex;flex-direction:column;gap:72px;padding:56px 64px 110px;width:max-content;font-family:var(--font-ui)}
.board-head{display:grid;grid-template-columns:760px 560px;gap:64px;align-items:start}
.kicker{font:600 12px/1 var(--font-mono);letter-spacing:.14em;text-transform:uppercase;color:var(--accent);margin-bottom:14px}
.board-head h1{font:700 42px/1.08 var(--font-prose);letter-spacing:-.022em;color:var(--text-strong)}
.lede{font:400 18.5px/1.5 var(--font-prose);color:var(--text-secondary);margin-top:14px}
.lede b{color:var(--text-primary);font-weight:600}
.changes{margin:18px 0 0;padding-left:20px;font:400 14.5px/1.5 var(--font-sess);color:var(--text-secondary)}
.changes li+li{margin-top:5px}
.changes b{color:var(--text-primary);font-weight:600}
.pal{display:inline-flex;align-items:center;gap:4px;margin-top:22px;font:600 11px/1 var(--font-mono);letter-spacing:.1em;text-transform:uppercase;color:var(--text-muted)}
.pal button{font:500 12px/1 var(--font-sess);letter-spacing:0;text-transform:none;border:1px solid var(--border-subtle);background:var(--bg-surface);color:var(--text-secondary);border-radius:5px;padding:6px 10px;cursor:pointer;margin-left:6px}
.pal button.on{border-color:var(--accent);color:var(--text-strong)}
.qs{font:400 14px/1.5 var(--font-sess);color:var(--text-secondary);border-top:3px solid var(--accent);padding-top:14px}
.qs > b{display:block;font:600 11px/1 var(--font-mono);letter-spacing:.12em;text-transform:uppercase;color:var(--text-primary);margin-bottom:10px}
.qs ol{padding-left:20px;margin:0}
.qs li+li{margin-top:8px}
.qs em{font-style:normal;color:var(--text-primary);font-weight:600}
.vtag{font:600 13px/1 var(--font-mono);color:var(--accent);border:1px solid color-mix(in srgb,var(--accent) 40%,transparent);border-radius:4px;padding:4px 8px;transform:translateY(-4px)}
.sec-head{display:flex;align-items:baseline;gap:14px;flex-wrap:wrap}
.sec-head h2{font:600 28px/1.1 var(--font-prose);letter-spacing:-.015em;color:var(--text-strong)}
.sec-head p{flex-basis:100%;font:400 14px/1.45 var(--font-sess);color:var(--text-secondary);margin:4px 0 20px;max-width:680px}
.stills{display:flex;gap:40px;align-items:flex-start}
.still h3{font:600 17px/1.2 var(--font-prose);color:var(--text-strong);margin-bottom:4px}
.still p{font:400 13px/1.45 var(--font-sess);color:var(--text-secondary);margin:0 0 14px;max-width:440px}

/* ── A dock panel around each mounted list ── */
.frame{position:relative;background:var(--bg-window);border:1px solid var(--border-subtle);border-radius:8px;box-shadow:var(--shadow-panel);overflow:hidden;resize:horizontal;min-width:340px;max-width:1400px}
.frame-tabs{display:flex;gap:2px;padding:0 8px;background:var(--chrome);border-bottom:1px solid var(--border-subtle);height:34px;align-items:flex-end}
.ftab{display:flex;align-items:center;font:500 12.5px/1 var(--font-ui);color:var(--text-muted);padding:0 12px;height:28px;border-radius:6px 6px 0 0}
.ftab.on{background:var(--bg-window);color:var(--text-strong);box-shadow:inset 0 2px 0 var(--accent)}
.frame-body{position:relative;min-height:240px}
.frame-body.tall{min-height:860px}
#m-live,#m-closed{width:600px}
.frame .wip{min-height:0}
.frame .scrim{position:absolute}
.frame .wip-toast{position:absolute}
`;

// Sample days around today: sessions (what the helper would say), your
// to-dos, cards and each day's list. The names are made up.
const data = String.raw`
const DAYKEY = (t = Date.now()) => { const d = new Date(t); return d.getFullYear() + "-" + String(d.getMonth() + 1).padStart(2, "0") + "-" + String(d.getDate()).padStart(2, "0"); };
const TODAY = DAYKEY();
const D = (n) => { const d = new Date(); d.setHours(12, 0, 0, 0); d.setDate(d.getDate() + n); return DAYKEY(d.getTime()); };
const at = (n, hm) => { const [h, m] = hm.split(":").map(Number); const d = new Date(); d.setDate(d.getDate() + n); d.setHours(h, m, 0, 0); return d.getTime(); };
const ago = (m) => Date.now() - m * 60_000;
const offset = (day) => { const [y, m, d] = day.split("-").map(Number), [ty, tm, td] = TODAY.split("-").map(Number); return Math.round((new Date(y, m - 1, d) - new Date(ty, tm - 1, td)) / 86_400_000); };

const PROJECTS = [
  { id: "p-cf", name: "Starling", path: "~/dev/starling", lastOpenedAt: ago(10), defaults: { claude: "opus" } },
  { id: "p-slates", name: "starling-slates", path: "~/dev/starling-slates", lastOpenedAt: ago(4) },
  { id: "p-idea", name: "ideas", path: "~/dev/ideas", lastOpenedAt: ago(30) },
  { id: "p-game", name: "game", path: "~/dev/game", lastOpenedAt: ago(1500) },
  { id: "p-metrics", name: "metrics", path: "~/dev/metrics", lastOpenedAt: ago(3000) },
  { id: "p-tennis", name: "tennis-sim", path: "~/dev/tennis-sim", lastOpenedAt: ago(9000) },
];
const pname = Object.fromEntries(PROJECTS.map((p) => [p.id, p.name]));
const S = (id, projectId, name, harness, branch, on, last, state, since, summary, reply) =>
  ({ id, projectId, project: pname[projectId], name, harness, branch, on, createdAt: last - 3_600_000, lastUserInputAt: last, state, since, summary, reply });
const SESSIONS = [
  S("wip", "p-slates", "Work in Progress: day by day", "claude", null, [0], ago(4), "working", ago(4), "Rework the list to keep days and page through them", null),
  S("wf", "p-cf", "Outliner API Slate", "claude", "feat/outliner-api-slate", [-1, 0], ago(15), "replied", ago(9),
    "Add settings panel with starred nodes and hide-completed toggle", "Settings and Folders are in. Close and reopen the slate, then approve its program again, since its files changed."),
  S("lsd", "p-cf", "Left Shelf Drag Fix", "claude", "fix/left-shelf-drag-left", [0], ago(38), "needs", ago(3),
    "Fix left shelf separator drag stuck state", "I found the cause and made a fix. Can I run the app's test build to try it?"),
  S("grok", "p-idea", "Grok · ideas", "grok", null, [0], ago(26), "working", ago(26), "Sketch a landing page for the docs site", null),
  S("lst", "p-cf", "Left Shelf Toggle", "claude", "feat/key-toggle-left-shelf", [0], ago(70), "replied", ago(52),
    "Add key toggle and vertical tab to hide/show left shelf", "The left sidebar can now be hidden and shown with Ctrl+Shift+B, or by clicking a vertical tab on its edge."),
  S("notes", "p-cf", "Notes Panel Collapse", "claude", "feat/notes-panel-collapse", [-1, 0], ago(130), "replied", ago(118),
    "Clarify scope of notes panel collapse feature changes", "I've committed and pushed feat/notes-panel-collapse and opened PR #1680."),
  S("asset", "p-game", "Asset Provenance Tracking", "codex", null, [-2, -1], at(-1, "16:40"), "replied", at(-1, "16:52"),
    "Confirm removal of embedded viewer code", "It's close. The core functionality is there, and the editor build plus all nine tests passed. I'd finish these before calling it ready…"),
  S("opus", "p-idea", "Logo study - first attempt", "claude", null, [-1], at(-1, "11:20"), "replied", at(-1, "11:31"),
    "Start a design slate with three logo directions", "The slate is up as logo-study, next to the Codex one."),
  S("astra", "p-idea", "Logo study - second attempt", "codex", null, [-2], at(-2, "9:34"), "replied", at(-2, "9:50"),
    "Design identity and typography slates for three logo directions", "Opened logo-study-motion, titled “Logo study / In motion.”"),
  S("ppd", "p-idea", "Product Page Design", "codex", null, [-2], at(-2, "15:10"), "replied", at(-2, "15:25"),
    "Update the hero copy and the pricing table", "Updated the hero copy and the pricing table."),
  // Older sessions on no recent day's list; Link a session offers them too.
  S("bmac", "p-game", "Build machine SSH check", "claude", null, [], at(-3, "14:12"), "replied", at(-3, "14:30"),
    "Check SSH access to the build machine", "SSH works with the new key; Xcode command line tools are installed."),
  S("alerts", "p-metrics", "Metrics: alert routing", "codex", "feat/alert-routing", [], at(-5, "10:40"), "replied", at(-5, "11:02"),
    "Route alerts by severity to the right channel", "Severity routing is in, with a test for each channel."),
  S("serve", "p-tennis", "Serve physics tuning", "claude", null, [], at(-9, "16:20"), "replied", at(-9, "16:41"),
    "Tune the serve's spin and arc", "The serve now curves with spin; I left the old curve behind a flag."),
];
// Sessions whose tabs are closed in Starling: everything from earlier days,
// the two done today, and Outliner, finished but not checked off.
const CLOSED = new Set(["wf", "lst", "notes", "asset", "opus", "astra", "ppd", "bmac", "alerts", "serve"]);
const SEED = {
  "wip:prefs": { text: "summary", filter: "all", sort: "recent", folded: false, branches: true },
  "wip:todos": {
    "t-rename": { title: "Write up the logo decision", createdAt: ago(200) },
    "t-ffprobe": { title: "Look into the flaky ffprobe test on CI", createdAt: ago(90) },
    "t-sam": { title: "Reply about the release notes", createdAt: at(-1, "17:30") },
    "t-arm": { title: "Order the new monitor arm", createdAt: at(-2, "8:50") },
    "t-cert": { title: "Renew the Apple developer certificate", createdAt: at(-1, "10:05") },
  },
  "wip:cards": {
    "t-rename": { priority: "high", note: "Pull from both logo studies." },
    "t-sam": { priority: "med" },
    wf: { priority: "high", note: "Re-approve after reopening, then try starring a folder." },
    lsd: { priority: "med", note: "Needs a manual test: drag the separator with a slate docked." },
    grok: { priority: "low" },
    asset: { priority: "med" },
    lst: { note: "Try it on the laptop screen too." },
    notes: { note: "PR #1680 is up." },
  },
  ["wip:" + D(-2)]: { ids: ["astra", "ppd", "asset", "t-arm"], done: ["astra", "ppd", "t-arm"], pending: null },
  ["wip:" + D(-1)]: { ids: ["wf", "asset", "opus", "notes", "t-cert"], done: ["asset", "opus"], pending: null },
  ["wip:" + D(0)]: { ids: ["wip", "wf", "lsd", "grok", "lst", "notes", "t-rename", "t-ffprobe"], done: ["lst", "notes"], pending: null },
  ["wip:" + D(1)]: { ids: ["t-sam"], done: [], pending: null },
};
const MODELS = {
  claude: [{ id: "opus", label: "Opus 5.5", isDefault: true }, { id: "sonnet", label: "Sonnet 5.5", isDefault: false }, { id: "haiku", label: "Haiku 5.5", isDefault: false }],
  codex: [{ id: "gpt-6-astra", label: "GPT-6 Astra", isDefault: true }, { id: "gpt-5.6-sol", label: "GPT-5.6 Sol", isDefault: false }],
  grok: [{ id: "grok-4.7", label: "Grok 4.7", isDefault: true }],
};

// The slate's bridge, over the sample: state in memory, the helper answering
// from SESSIONS. Each list on the board gets its own.
function bridge(prefs = {}) {
  const state = structuredClone(SEED);
  Object.assign(state["wip:prefs"], prefs);
  const strip = ({ on, ...s }) => s;
  return {
    readState: () => state,
    writeState: (k, v) => { state[k] = structuredClone(v); },
    backend: {
      async call(op, input = {}) {
        await new Promise((r) => setTimeout(r, 40));
        if (op === "today") {
          const n = offset(input.day), ids = new Set(input.ids || []);
          return { day: input.day, now: Date.now(), projects: PROJECTS, sessions: SESSIONS.filter((s) => s.on.includes(n) || ids.has(s.id)).map(strip) };
        }
        if (op === "options") return { branches: ["main", "feat/notes-panel-collapse", "fix/left-shelf-drag-left"], current: "main",
          worktrees: [{ path: (PROJECTS.find((p) => p.id === input.projectId) || {}).path, branch: "main", main: true }] };
        if (op === "models") return MODELS;
        if (op === "recent") return SESSIONS.map(strip).sort((a, b) => b.lastUserInputAt - a.lastUserInputAt);
        return PROJECTS;
      },
      on() {},
    },
    // Starling's running-session list; the board fires slate:sessions itself.
    listSessions: async () => SESSIONS.filter((x) => !CLOSED.has(x.id)).map((x) => ({ sessionId: x.id, fleetId: "agent-" + x.id, projectId: x.projectId, name: x.name, harness: x.harness, bucket: x.state === "working" ? "processing" : x.state === "needs" ? "inputNeeded" : "finished" })),
    // Slate API 13: the window's projects, none hidden by streamer mode here.
    listProjects: async () => ({ projects: PROJECTS.map((p) => ({ id: p.id, name: p.name, nickname: null, path: p.path, host: "macos", active: false, lastOpenedAt: p.lastOpenedAt ?? 0 })), hidden: false }),
    // Slate API 11: Starling's session history, and renaming a session.
    listHistory: async () => SESSIONS.map((x) => ({ sessionId: x.id, fleetId: null, projectId: x.projectId, name: x.name, harness: x.harness,
      cwd: (PROJECTS.find((p) => p.id === x.projectId) || {}).path, branch: x.branch, presentation: "visual",
      createdAt: x.createdAt, lastUserInputAt: x.lastUserInputAt, lastActivityAt: x.since })),
    renameSession: async ({ sessionId, name }) => { const x = SESSIONS.find((y) => y.id === sessionId); if (!x) throw Object.assign(new Error("unknown-session"), { code: "unknown-session" }); x.name = name; },
    // What Starling's own sessionOptions answers: the agents enabled in
    // Settings (Brain among them; the slate leaves it out), models, defaults.
    sessionOptions: async ({ projectId }) => ({
      harnesses: [{ id: "claude", name: "Claude", available: true }, { id: "codex", name: "Codex", available: true },
        { id: "grok", name: "Grok", available: true }, { id: "brain", name: "Brain", available: true }],
      models: MODELS, defaults: { harness: "claude", model: null, base: "main" },
      branches: [{ name: "main", current: true }, { name: "feat/notes-panel-collapse", current: false }, { name: "fix/left-shelf-drag-left", current: false }],
      worktrees: [{ path: (PROJECTS.find((p) => p.id === projectId) || {}).path, branch: "main", main: true }],
    }),
    openSession: async () => {}, openProject: async () => {}, openPanel: async () => {}, copy: async () => {},
  };
}
`;

const frame = (id, { tall = false } = {}) => `<div class="frame" id="${id}"><div class="frame-tabs"><span class="ftab on">Work in Progress</span><span class="ftab">Fleet</span></div>
  <div class="frame-body${tall ? " tall" : ""}"><main class="wip"></main><div class="scrim" hidden></div></div></div>`;
const still = (id, title, sub, width) => `<div class="still" style="width:${width}px"><h3>${title}</h3><p>${sub}</p>${frame(id)}</div>`;

const html = `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<title>Work in Progress · design</title>
<style>
${fontCss}
${boardFonts}
${uiCss}
${css}
</style>
</head>
<body>
${sprite}
<main class="board">
  <header class="board-head" id="intro">
    <div>
      <p class="kicker">Slate design · Work in Progress · Round 5</p>
      <h1>Work in Progress, day by day</h1>
      <p class="lede">This is the slate as it runs today, with this round's changes on top. <b>Everything on this board is the real slate code</b> (todays-wip/ui.js) running on sample data, so the board and the slate can't drift apart. Every control works, and nothing here touches your real list.</p>
      <ol class="changes">
        <li><b>No board.</b> It's one list at every width, which stops growing past 860px.</li>
        <li><b>Days.</b> Use ‹ Today › to page back as far as you like, and forward as far as tomorrow. A session shows up on every day you message it.</li>
        <li><b>Do it tomorrow</b> is the calendar button in the header of any unfinished card on today's list (it shows when you hover there). It moves a session or a to-do to tomorrow, and the toast can undo it. Message a session you put off and it comes back to today, off tomorrow's list. On an earlier day the same button reads <b>Move to today</b>: the card joins today's list, and the earlier day keeps it, crossed out as carried.</li>
        <li><b>Live.</b> Nothing polls. Starting a session, messaging one or one finishing elsewhere in Starling updates the list as it happens, and the cards that changed flash once.</li>
        <li><b>Start new agent</b> offers the agents you've enabled in Starling's Settings: Claude and Codex as cards, the rest (Grok, today) in a pulldown in the third slot. One that isn't installed is greyed out.</li>
        <li><b>Link a session.</b> A to-do can become a session you've already started, as well as one you start from it. Pick from your sessions, newest first, with a search. The session takes the to-do's name, the card keeps its note and priority, and the toast can undo both.</li>
        <li><b>One name.</b> Renaming a session's card renames the session in Starling, and a rename in Starling renames the card.</li>
        <li><b>Carry-over.</b> A to-do still unchecked when its day ends comes forward to today on its own, marked "From yesterday". The old day keeps it as a record, crossed out and marked "Carried to today".</li>
        <li><b>Three states.</b> A card is a to-do (a note, no agent), in progress (it has a session), or done (you checked it). Done cards stay in the list, crossed out, below the open ones (within their group when sorted by project or priority). Check one off and it crosses out where it is, then slides down, so you can see where it went.</li>
        <li><b>Filters:</b> All, In Progress (to-dos and sessions not done yet), and Done.</li>
        <li><b>Sort</b> by Recent (the last message you sent a session; to-dos follow in the order you wrote them, so a new one lands by the add box), project, or priority. Project and priority sorts get group headings.</li>
        <li><b>Priority</b> is a High / Medium / Low chip. A card without one shows a faint flag. Click either to choose.</li>
      </ol>
      <div class="pal" id="pal">Palette <button type="button" class="on" data-pal="paper">Paper</button><button type="button" data-pal="dark">CodeForge (dark)</button></div>
    </div>
    <div class="qs">
      <b>Decisions for you</b>
      <ol>
        <li><em>Sessions don't carry over.</em> A session you didn't finish or put off stays on its day, and shows up again the next time you message it. Should unfinished sessions come forward too?</li>
        <li><em>One card, many days.</em> A card's title, note and priority follow it to every day it's on, but done is per day: checking a session off on Tuesday doesn't check it off on Monday. Is that right?</li>
        <li><em>Earlier days.</em> A past day shows what this slate recorded while it was running, plus any session whose last message was that day. Days from before this build will be thinner.</li>
      </ol>
    </div>
  </header>

  <section id="live">
    <div class="sec-head"><span class="vtag">Live</span><h2>Today</h2><p>Page to yesterday and tomorrow, check cards off, set priorities, sort, or hover a card's header and use the calendar to put it off to tomorrow. Drag the panel's bottom-right corner to resize it.</p></div>
    ${frame("m-live", { tall: true })}
  </section>

  <section id="closed">
    <div class="sec-head"><span class="vtag">Closed</span><h2>A session that's closed</h2><p>A session whose tab is closed in Starling gets an italic title and a Closed chip by the agent, whose icon fades. Outliner API Slate is closed but not checked off; Left Shelf Toggle and Notes Panel Collapse are closed and done.</p></div>
    ${frame("m-closed")}
  </section>

  <section id="stills">
    <div class="sec-head"><span class="vtag">Views</span><h2>The same list, other ways</h2><p>Each of these is a separate copy of the slate, opened on a different day or view.</p></div>
    <div class="stills">
      ${still("m-yesterday", "Yesterday, sorted by project", "Two of yesterday's sessions you messaged again today, so they're on both lists. Done is per day, so Notes Panel Collapse is still open here. The certificate to-do wasn't done, so it carried to today.", 460)}
      ${still("m-priority", "In Progress only, by priority", "Done cards hidden; High, Medium, Low, then cards with no priority.", 460)}
      ${still("m-pick", "Choosing a priority", "The flag on a card with no priority opens the same three choices. A card with a chip also gets No priority.", 460)}
      ${still("m-link", "Linking a session", "Link a session lists every session, newest first, with a search. Ones already on today's list say so.", 460)}
      ${still("m-tomorrow", "Tomorrow", "What you've put off. Only today's cards have the calendar, and › stops here.", 460)}
    </div>
  </section>
</main>
<script>
${uiJs}
${data}
const mount = (id, prefs, opts = {}) => {
  const f = document.getElementById(id);
  mountWip(f.querySelector(".wip"), f.querySelector(".scrim"), bridge(prefs), { toastHost: f, ...opts });
  return f;
};
mount("m-live");
mount("m-yesterday", { sort: "project" }, { day: D(-1) });
mount("m-priority", { sort: "priority", filter: "open" });
const pick = mount("m-pick", { text: "reply" });
setTimeout(() => pick.querySelector('[data-id="t-ffprobe"] [data-act="prio"]')?.click(), 300);
mount("m-tomorrow", {}, { day: D(1) });
mount("m-closed");
const lk = mount("m-link", { filter: "open", sort: "project" });
setTimeout(() => lk.querySelector('[data-id="t-cert"] [data-act="link"]')?.click(), 350);
// Folding is per card, so the priority view folds its cards the way you would.
setTimeout(() => document.querySelector("#m-priority [data-act=fold-all]")?.click(), 200);

document.getElementById("pal").addEventListener("click", (e) => {
  const b = e.target.closest("[data-pal]"); if (!b) return;
  if (b.dataset.pal === "paper") document.documentElement.removeAttribute("data-palette"); else document.documentElement.dataset.palette = b.dataset.pal;
  for (const x of document.querySelectorAll("#pal button")) x.classList.toggle("on", x === b);
});
</script>
</body></html>
`;

writeFileSync(join(here, "slate.html"), html);
console.log("wrote slate.html,", Math.round(html.length / 1024), "KB");
