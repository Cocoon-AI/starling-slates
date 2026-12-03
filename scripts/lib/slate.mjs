// What Starling itself decides about a slate folder, ported from the app so CI
// judges a slate the way the app will. Keep it in step with the app:
//
//   SLATE_API_VERSION, icons      src/panels/Slate/slateManifest.ts
//   shippable files, name rule    src/panels/Slate/slates.ts, src-tauri/src/commands/slate_share.rs
//   permission parsing + wording  src/panels/Slate/slatePermissions.ts (describePermissions)
//
// Ported from Starling 0.236.17 (CodeForge 41185a23).

/**
 * The newest RELEASED Starling's slate API version. A slate declaring more
 * draws but cannot run its helper on that release, so the catalog refuses it.
 * Bump by hand when a Starling release raises SLATE_API_VERSION.
 */
export const SLATE_API_VERSION = 11;

/** Per-file cap and per-slate file count (slate_share.rs MAX_FILE, MAX_DECLARED_FILES). */
export const MAX_FILE_BYTES = 2 * 1024 * 1024;
export const MAX_FILES = 32;

/** Always shipped (slate.html required, the other two optional). */
export const SHAREABLE = ["slate.html", "slate.json", "README.md"];
/** Marketplace art: never installed, read by the Marketplace tab. */
export const COVERS = ["cover.png", "cover.svg"];
/** A slate's own data and provenance. Never shipped, never declarable. */
const PRIVATE = ["state.json", "inbox.jsonl", "install.json", "comments.json"];
const RESERVED_DIRS = ["instances"];

export const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
const same = (a, b) => a.toLowerCase() === b.toLowerCase();

/** Whether a manifest may list `name` under `files` (isShippableExtraFile). */
export function isDeclarableFile(name) {
  return typeof name === "string" && NAME_RE.test(name)
    && !SHAREABLE.some((n) => same(n, name))
    && !PRIVATE.some((n) => same(n, name))
    && !RESERVED_DIRS.some((n) => same(n, name));
}

/** The legacy lucide names `icon` may hold (SLATE_ICON_GROUPS); anything else is `ph:<name>`. */
const ICON_NAMES = new Set([
  "timer", "alarm-clock", "clock", "hourglass", "calendar", "calendar-clock",
  "calendar-days", "history", "play", "pause", "square", "rotate-cw",
  "refresh-cw", "loader", "gauge", "trending-up", "trending-down", "activity",
  "waves", "bell", "bell-ring", "bell-off", "check", "check-check",
  "check-square", "circle-check", "circle-alert", "triangle-alert",
  "octagon-alert", "info", "circle-help", "shield", "shield-check",
  "shield-alert", "lock", "unlock", "eye", "eye-off", "flame", "zap",
  "sparkles", "list", "list-checks", "list-todo", "list-ordered",
  "clipboard-list", "clipboard-check", "notebook-pen", "sticky-note",
  "bookmark", "flag", "target", "goal", "milestone", "kanban",
  "square-check-big", "pin", "bar-chart", "bar-chart-2", "bar-chart-3",
  "pie-chart", "line-chart", "area-chart", "chart-no-axes-column", "table",
  "table-2", "database", "hard-drive", "server", "sigma", "percent",
  "calculator", "binary", "scale", "file", "file-text", "file-code",
  "file-json", "file-search", "files", "folder", "folder-open", "folder-tree",
  "book", "book-open", "library", "newspaper", "scroll", "archive",
  "paperclip", "image", "file-diff", "code", "code-xml", "terminal",
  "square-terminal", "braces", "brackets", "bug", "hammer", "wrench", "cog",
  "settings", "settings-2", "package", "package-open", "boxes", "box",
  "container", "component", "puzzle", "blocks", "cpu", "microchip",
  "memory-stick", "test-tube", "flask-conical", "beaker", "git-branch",
  "git-commit-horizontal", "git-merge", "git-pull-request", "git-compare",
  "git-fork", "workflow", "network", "share-2", "split", "merge", "route",
  "waypoints", "link", "message-square", "message-circle", "messages-square",
  "mail", "send", "inbox", "users", "user", "user-check", "bot", "brain",
  "megaphone", "phone", "at-sign", "hash", "quote", "map", "map-pin",
  "compass", "navigation", "globe", "rocket", "plane", "car", "truck", "ship",
  "anchor", "mountain", "tent", "home", "building", "factory", "warehouse",
  "star", "heart", "award", "trophy", "crown", "gem", "gift", "key", "coffee",
  "music", "headphones", "camera", "video", "mic", "lightbulb", "battery",
  "plug", "wifi", "cloud", "sun", "moon", "cloud-rain", "snowflake", "leaf",
  "tree-pine", "flower", "bird", "cat", "dog", "fish", "bone", "pizza",
  "apple", "cake", "utensils", "shopping-cart", "credit-card", "wallet",
  "banknote", "receipt", "tag", "tags", "ticket", "layers", "layout-grid",
  "layout-list", "grid-3x3", "columns-3", "rows-3", "sidebar", "panel-left",
  "maximize", "minimize", "move", "ruler", "scissors", "pencil", "pen-tool",
  "brush", "palette", "pipette", "eraser", "stamp", "magnet", "microscope",
  "telescope", "atom", "dna", "radar", "satellite", "radio", "rss", "search",
  "filter", "funnel", "sliders-horizontal", "toggle-left", "circle-dot", "dot",
  "asterisk", "command", "keyboard", "mouse-pointer", "hand", "thumbs-up",
  "smile", "trash-2", "recycle", "wand-2", "shuffle", "repeat", "infinity",
]);

export function isIconValue(v) {
  return typeof v === "string" && (ICON_NAMES.has(v) || /^ph:[a-z0-9-]+$/.test(v));
}

// ── permissions, as the install sheet words them ─────────────────────────

const GITHUB = ["labels", "milestone", "assign", "comment", "state"];
const MODEL = ["ask"];
const SESSIONS = ["start", "brain", "rename", "summaries"];
const LINKS = ["open"];

const field = (v) => (typeof v === "string" ? v.trim().slice(0, 512) : "");
function stringList(value) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const e of value) {
    if (typeof e !== "string") continue;
    const t = e.trim();
    if (!t || out.includes(t)) continue;
    out.push(t);
    if (out.length >= 32) break;
  }
  return out;
}

/** The manifest's `files` the app keeps (declaredFiles in slateManifest.ts). */
export function declaredFiles(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (!isDeclarableFile(item) || out.some((n) => same(n, item))) continue;
    out.push(item);
    if (out.length >= MAX_FILES) break;
  }
  return out;
}

function parseBackend(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const entry = field(raw.entry), runtime = field(raw.runtime).toLowerCase();
  return entry || runtime ? { entry, runtime } : undefined;
}

function parseFeed(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const action = field(raw.action), url = field(raw.url);
  if (!action && !url) return undefined;
  const probe = field(raw.probe);
  return { action, url, probe: probe ? (probe.startsWith("/") ? probe : "/" + probe) : "/" };
}

/** parseSlatePermissions: the declared set, with `feed` and `backend` folded in. */
export function parsePermissions(manifest) {
  const m = manifest && typeof manifest === "object" && !Array.isArray(manifest) ? manifest : {};
  const raw = m.permissions && typeof m.permissions === "object" && !Array.isArray(m.permissions) ? m.permissions : {};
  const p = {};
  const fetch = stringList(raw.fetch); if (fetch.length) p.fetch = fetch;
  const actions = stringList(raw.actions); if (actions.length) p.actions = actions;
  const github = stringList(raw.github).filter((x) => GITHUB.includes(x)); if (github.length) p.github = github;
  const model = stringList(raw.model).filter((x) => MODEL.includes(x)); if (model.length) p.model = model;
  const sessions = stringList(raw.sessions).filter((x) => SESSIONS.includes(x)); if (sessions.length) p.sessions = sessions;
  const links = stringList(raw.links).filter((x) => LINKS.includes(x)); if (links.length) p.links = links;
  const feed = parseFeed(m.feed); if (feed) p.feed = feed;
  const backend = parseBackend(m.backend); if (backend) p.backend = backend;
  return p;
}

function splitHostPort(authority) {
  const portOk = (port) => port === "*" || (/^[0-9]{1,5}$/.test(port) && Number(port) <= 65535);
  if (authority.startsWith("[")) {
    const close = authority.indexOf("]");
    if (close < 0) return null;
    const host = authority.slice(1, close).toLowerCase(), rest = authority.slice(close + 1);
    if (!host) return null;
    if (!rest) return { host, port: "" };
    if (!rest.startsWith(":")) return null;
    return portOk(rest.slice(1)) ? { host, port: rest.slice(1) } : null;
  }
  const ix = authority.lastIndexOf(":");
  if (ix < 0) return authority ? { host: authority.toLowerCase(), port: "" } : null;
  const host = authority.slice(0, ix).toLowerCase(), port = authority.slice(ix + 1);
  if (!host || host.includes(":")) return null;
  return portOk(port) ? { host, port } : null;
}

function isLoopbackHost(host) {
  const h = host.toLowerCase().replace(/^\[|\]$/g, "");
  if (h === "localhost" || h.endsWith(".localhost") || h === "::1" || h === "0:0:0:0:0:0:0:1") return true;
  const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h);
  if (!v4) return false;
  const parts = v4.slice(1).map(Number);
  return !parts.some((x) => x > 255) && parts[0] === 127;
}

/** classifyFetchPattern: "loopback" | "remote" | "unsupported" | "invalid". */
export function fetchKind(raw) {
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)$/i.exec(raw.trim());
  if (!m || m[2].includes("@")) return "invalid";
  const split = splitHostPort(m[2]);
  if (!split) return "invalid";
  const scheme = m[1].toLowerCase();
  if (scheme === "http" && isLoopbackHost(split.host)) return "loopback";
  return scheme === "https" ? "remote" : "unsupported";
}

function feedVerdict(p) {
  const feed = p.feed;
  if (!feed.action) return "it names no action to run";
  if (!(p.actions ?? []).includes(feed.action)) return 'the action it names is not listed under "actions"';
  if (!feed.url) return "it names no url to reach";
  const probe = feed.url.replace(/\/+$/, "") + feed.probe;
  const m = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)([/?#].*)?$/i.exec(probe.trim());
  const req = m && !m[2].includes("@") ? splitHostPort(m[2]) : null;
  if (!req || req.port === "*") return 'the url it names is not covered by "fetch"';
  const scheme = m[1].toLowerCase();
  const covering = (p.fetch ?? []).filter((raw) => {
    const pm = /^([a-z][a-z0-9+.-]*):\/\/([^/?#]+)$/i.exec(raw.trim());
    const ps = pm && !pm[2].includes("@") ? splitHostPort(pm[2]) : null;
    return ps && pm[1].toLowerCase() === scheme && ps.host === req.host && (ps.port === "*" || ps.port === req.port);
  });
  const allowed = covering.some((raw) => fetchKind(raw) === "loopback") && isLoopbackHost(req.host)
    || covering.some((raw) => fetchKind(raw) === "remote") && scheme === "https";
  if (!allowed) return 'the url it names is not covered by "fetch"';
  return isLoopbackHost(req.host) ? "ok" : "the url it names is not on this machine, and a feed is a local process";
}

/** classifySlateBackend, as text: "ok" or why the backend is inert. */
export function backendVerdict(p, files) {
  const b = p.backend;
  if (!b) return null;
  if (!b.entry) return "it names no file to run";
  if (!NAME_RE.test(b.entry)) return "the file it names is not a plain filename inside the slate";
  if (!(files ?? []).some((f) => same(f, b.entry))) return 'the file it names is not listed under "files"';
  if (!b.runtime) return "it names no runtime";
  return b.runtime === "node" ? "ok" : "it names a runtime this build cannot launch";
}

const GITHUB_TEXT = {
  labels: "Add and remove labels on this project's GitHub issues",
  milestone: "Set or clear the milestone on this project's GitHub issues",
  assign: "Assign people to this project's GitHub issues",
  comment: "Post comments on this project's GitHub issues",
  state: "Close and reopen this project's GitHub issues",
};
const MODEL_ASK_TEXT = "Ask Claude one-shot questions — runs claude -p with your fast model on text the slate composes; this spends tokens on your account, and a slate that can read the project can put project text in the prompt. No tools, no session saved";
const SESSIONS_START_TEXT = "Start agent sessions in any of your projects, up to 20 each time the slate is opened — with a prompt, agent, model and worktree the slate chooses, and it can create a new branch for one. Each session works with your usual tool permissions and spends tokens on your account";
const SESSIONS_BRAIN_TEXT = "Open a new matter with your Cocoon Habitat's agent, up to 20 each time the slate is opened — with a title and context the slate chooses, on the project that is the Habitat's own repository. The matter lands on your Habitat and its agent runs on your subscription under the Habitat's grants; the slate cannot send it a turn";
const SESSIONS_SUMMARIES_TEXT = "Read what each of your running agent sessions is working on: the one-line goal and latest-turn summaries the app writes. These are written from your conversations, so they can mention clients, people and code";
const SESSIONS_RENAME_TEXT = "Rename your agent sessions, up to 50 each time the slate is opened — running, parked or only in Agent history — on their tabs, in the Fleet and in Agent history. A name it sets is kept: the app stops naming that session itself";
const LINKS_OPEN_TEXT = "Open web addresses it chooses in your browser — each one is shown for you to confirm, and anything the slate puts in an address goes to that site";

/** What the install sheet's Permissions section lists when a slate declares nothing. */
export const DECLARES_NOTHING = "Declares nothing. It can draw, read this project's files and open its panels — what every slate can do.";

/** describePermissions(permissions, files): the install sheet's lines, in its order. */
export function describePermissions(p, files) {
  const lines = [];
  for (const raw of p.fetch ?? []) {
    const kind = fetchKind(raw);
    if (kind === "loopback") lines.push(`Reach ${raw} on this machine`);
    else if (kind === "remote") lines.push(`Send and receive data at ${raw} over the internet — any path under it`);
    else if (kind === "unsupported") lines.push(`Reach ${raw} — NOT granted; this build brokers https, and http to this machine only`);
    else lines.push(`${raw} — not a valid origin; ignored`);
  }
  for (const id of p.actions ?? []) lines.push(`Run your "${id}" action`);
  for (const cap of GITHUB) if (p.github?.includes(cap)) lines.push(GITHUB_TEXT[cap]);
  if (p.model?.includes("ask")) lines.push(MODEL_ASK_TEXT);
  if (p.sessions?.includes("start")) lines.push(SESSIONS_START_TEXT);
  if (p.sessions?.includes("brain")) lines.push(SESSIONS_BRAIN_TEXT);
  if (p.sessions?.includes("rename")) lines.push(SESSIONS_RENAME_TEXT);
  if (p.sessions?.includes("summaries")) lines.push(SESSIONS_SUMMARIES_TEXT);
  if (p.links?.includes("open")) lines.push(LINKS_OPEN_TEXT);
  if (p.feed) {
    const label = p.feed.action ? `your "${p.feed.action}" action` : "an action";
    const where = p.feed.url ? ` so it can answer on ${p.feed.url}` : "";
    const v = feedVerdict(p);
    lines.push(v === "ok"
      ? `Start a background process when you open it — ${label}${where} — and stop it when you close it`
      : `Start a background process when you open it — ${label} — NOT granted; ${v}`);
  }
  if (p.backend) {
    const v = backendVerdict(p, files);
    lines.push(v === "ok"
      ? `Run its own helper program "${p.backend.entry}" with ${p.backend.runtime} — asked for separately, because a helper runs as you and nothing here limits it`
      : `Run its own helper program — NOT granted; ${v}`);
  }
  return lines;
}

/** hasExfiltrationPair: it asks to reach off this machine, and every slate can read the project. */
export function reachesOffMachine(p) {
  return (p.fetch ?? []).some((raw) => ["remote", "unsupported"].includes(fetchKind(raw)));
}

// ── identity and version ─────────────────────────────────────────────────

/**
 * A slate's `id`: lowercase, dot-separated, at least two segments, each
 * `[a-z0-9][a-z0-9-]*`, at most 100 characters. The first segment is its
 * owner: `starling` for first-party slates, else the author's GitHub login.
 */
const ID_RE = /^[a-z0-9][a-z0-9-]*(\.[a-z0-9][a-z0-9-]*)+$/;
export const isSlateId = (v) => typeof v === "string" && v.length <= 100 && ID_RE.test(v);

/** `MAJOR.MINOR.PATCH` as three numbers, or null. No prerelease or build suffix. */
const VERSION_RE = /^(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})\.(0|[1-9]\d{0,14})$/;
export function parseVersion(v) {
  const m = typeof v === "string" ? VERSION_RE.exec(v) : null;
  return m ? m.slice(1).map(Number) : null;
}

/** Negative, zero or positive, as a is older than, the same as or newer than b. */
export function compareVersions(a, b) {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i] - b[i];
  return 0;
}

/**
 * The files that install with a slate, or show on its Marketplace page: a
 * change to any of them needs a new version. `dev.files` are not among them.
 * Pass the declared `files` of both sides so a helper dropped from the
 * manifest counts as a change too.
 */
export function shippedFiles(...declared) {
  return new Set([...SHAREABLE, ...COVERS, ...declared.flat()].map((f) => f.toLowerCase()));
}
