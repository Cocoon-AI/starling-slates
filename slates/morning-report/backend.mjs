// backend.mjs: the Morning Report's clock, its gatherer and its agent run.
//
// Starling has no way yet for a slate to run on a schedule, so this program
// keeps the clock itself. It runs while Starling is open and the slate is
// loaded (an app-context slate's primary frame stays loaded while hidden).
// A time missed while the computer slept or Starling was closed runs the next
// time this program sees it, the same day.
//
// A run, in order:
//   1. gather: read the agent transcripts, git state and GitHub pull requests
//      of the projects the person chose, and nothing else, into digest.json;
//   2. think: start one headless agent (Claude Code, Codex, Grok or OpenCode)
//      in a run folder under this slate's data folder. It cannot write.
//      Claude, Grok and OpenCode can read only the run folder and the chosen
//      projects; Codex runs read-only shell commands in its sandbox and can
//      read anywhere. It answers with JSON;
//   3. compose: check that answer against the digest (every project, session
//      and pull request it names must be in it), keep the report in the data
//      folder, and hand it to the page.
//
// What it reads: ~/.claude/projects and ~/.codex/sessions (only transcripts
// whose folder is a chosen project's), git in the chosen projects, and `gh pr
// list` for their GitHub repositories. What it writes: its own data folder.
// What it starts: the login shell once (for its PATH), git, gh, and the
// agent CLI. Network: none of its own; gh and
// the agent CLI talk to their own services.
//
// Protocol: the slate guide's `packages` topic. stdout is the protocol, so
// diagnostics go to stderr.

import { spawn } from "node:child_process";
import { createReadStream, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync, openSync, closeSync, unlinkSync, renameSync } from "node:fs";
import { homedir } from "node:os";
import { basename, delimiter, dirname, join, resolve, sep } from "node:path";
import { createInterface } from "node:readline";

const HOME = homedir();
const WIN = process.platform === "win32";
const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
const AGENT_TIMEOUT_MS = 45 * 60_000;
const KEEP_RUNS_DAYS = 30;
const MARKER = "[morning-report]";

let context = null;
let dataDir = null;

// ---- protocol -------------------------------------------------------------

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}
function emit(name, data) {
  send({ t: "event", name, data });
}
function log(...args) {
  process.stderr.write(args.map(String).join(" ") + "\n");
}
function fail(code, message) {
  return Object.assign(new Error(message), { code });
}

// ---- persisted state ------------------------------------------------------
//
// scheduler.json holds the settings the page last pushed (the page owns them,
// in state.json), the last snapshot of Starling's projects and sessions, and
// how the last run went. It lets the clock run between page syncs.

const DEFAULT_CONFIG = {
  enabled: true,
  days: ["mon", "tue", "wed", "thu", "fri"],
  time: "07:00",
  harness: "claude",
  model: "haiku",
  models: {},
  projects: [],
  focus: "",
  maxTodos: 0,   // 0: no limit; the agent lists every real to-do
};
// Each agent starts on a quick, inexpensive model; reading and ranking a day's work doesn't need the top one.
const DEFAULT_MODELS = { claude: "haiku", codex: "gpt-6.2-sol", grok: "grok-4.7", opencode: "opencode/deepseek-v4.1-flash-free" };
const MODEL_ID = /^[\w.:\/\[\]-]{1,80}$/;

// attempted: the day the last run started. inFlight: the day of a run still
// going (left set if the program died mid-run). since: when the page first
// synced; a slot before it is not "missed".
let saved = { config: { ...DEFAULT_CONFIG }, snapshot: null, last: null, attempted: null, inFlight: null, since: null, names: {} };
let running = null; // { phase, startedAt, trigger, child, date, cancelled }

function file(name) {
  return join(dataDir, name);
}
function readJson(path, fallback = null) {
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    return fallback;
  }
}
function writeJson(path, value) {
  mkdirSync(dirname(path), { recursive: true });
  // Into place whole: another window's program may be reading it.
  const tmp = `${path}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(value, null, 1));
  renameSync(tmp, path);
}
// Every window's program shares scheduler.json. The run fields are written
// only under the run lock (or when its holder is gone) and read back before
// any decision; the rest is this window's own.
const RUN_FIELDS = ["attempted", "inFlight", "last"];
function persist(fields = ["config", "snapshot", "names", "since"]) {
  const disk = readJson(file("scheduler.json")) || {};
  for (const k of fields) disk[k] = saved[k] ?? null;
  writeJson(file("scheduler.json"), disk);
}
function persistRun() { persist(RUN_FIELDS); }
/** The run fields as the last run (from any window) left them. */
function loadRun() {
  const disk = readJson(file("scheduler.json"));
  for (const k of RUN_FIELDS) saved[k] = disk?.[k] ?? null;
}

function cleanConfig(c = {}) {
  const out = { ...DEFAULT_CONFIG };
  if (typeof c.enabled === "boolean") out.enabled = c.enabled;
  if (Array.isArray(c.days)) out.days = DAYS.filter((d) => c.days.includes(d));
  if (typeof c.time === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(c.time)) out.time = c.time;
  if (Object.hasOwn(ADAPTERS, c.harness)) out.harness = c.harness;
  // One remembered model per agent; `model` is the chosen agent's.
  out.models = {};
  for (const [h, m] of Object.entries(c.models && typeof c.models === "object" ? c.models : {})) {
    if (Object.hasOwn(ADAPTERS, h) && typeof m === "string" && MODEL_ID.test(m)) out.models[h] = m;
  }
  if (!out.models[out.harness] && typeof c.model === "string" && MODEL_ID.test(c.model)) out.models[out.harness] = c.model;
  out.model = out.models[out.harness] || DEFAULT_MODELS[out.harness] || "default";
  if (Array.isArray(c.projects)) out.projects = c.projects.filter((x) => typeof x === "string").slice(0, 400);
  if (typeof c.focus === "string") out.focus = c.focus.slice(0, 4000);
  if (Number.isInteger(c.maxTodos) && c.maxTodos >= 0) out.maxTodos = Math.min(c.maxTodos, 50);
  return out;
}

// ---- time -----------------------------------------------------------------

const pad = (n) => String(n).padStart(2, "0");
const dateKey = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const hhmm = (d) => `${pad(d.getHours())}:${pad(d.getMinutes())}`;
const dayLabel = (d) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric" });
const shortStamp = (d) => `${d.toLocaleDateString("en-US", { weekday: "short" })} ${hhmm(d)}`;

function slotOn(day, time) {
  const [h, m] = time.split(":").map(Number);
  const d = new Date(day);
  d.setHours(h, m, 0, 0);
  return d;
}

/** The next scheduled slot from now, or null when the schedule is off. */
function nextSlot(now = new Date()) {
  const c = saved.config;
  if (!c.enabled || !c.days.length || !c.projects.length) return null;
  for (let i = 0; i < 8; i++) {
    const day = new Date(now);
    day.setDate(now.getDate() + i);
    if (!c.days.includes(DAYS[day.getDay()])) continue;
    // Today counts only while nothing has run today; a slot that has passed
    // is then due at once (a missed one runs late rather than not at all).
    if (i === 0 && (saved.attempted === dateKey(now) || reportFor(dateKey(now)))) continue;
    const slot = slotOn(day, c.time);
    // Not one that passed before the slate was added.
    if (i === 0 && saved.since && slot < saved.since) continue;
    return slot;
  }
  return null;
}

function due(now = new Date()) {
  const slot = nextSlot(now);
  return !!slot && slot <= now;
}

// ---- reports on disk -----------------------------------------------------

function runDir(date) {
  return file(join("runs", date));
}
function reportFor(date) {
  return readJson(join(runDir(date), "report.json"));
}
function latestReport() {
  const dir = file("runs");
  if (!existsSync(dir)) return null;
  const dates = readdirSync(dir).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort().reverse();
  for (const d of dates) {
    const r = reportFor(d);
    if (r) return r;
  }
  return null;
}
function pruneRuns() {
  const dir = file("runs");
  if (!existsSync(dir)) return;
  const cutoff = dateKey(new Date(Date.now() - KEEP_RUNS_DAYS * 86_400_000));
  for (const d of readdirSync(dir)) {
    if (/^\d{4}-\d{2}-\d{2}$/.test(d) && d < cutoff) rmSync(join(dir, d), { recursive: true, force: true });
  }
}

// ---- status ---------------------------------------------------------------

function status() {
  const next = nextSlot();
  return {
    running: running ? { phase: running.phase, startedAt: running.startedAt, trigger: running.trigger } : null,
    last: saved.last,
    next: next ? next.getTime() : null,
    config: saved.config,
    agents: Object.fromEntries(Object.entries(ADAPTERS).map(([id, a]) => [id, { name: a.name, scope: a.scope, models: a.models || id }])),
  };
}
function announce() {
  emit("status", status());
}
function phase(p) {
  if (!running) return;
  running.phase = p;
  announce();
}

// ---- finding programs -----------------------------------------------------
//
// Starling may be started from the Dock with a short PATH, so the login
// shell's PATH is asked for once and the usual install folders are added.

let searchPath = null;
async function loginPath() {
  if (searchPath) return searchPath;
  const dirs = new Set((process.env.PATH || "").split(delimiter).filter(Boolean));
  if (!WIN) {
    const shell = process.env.SHELL || "/bin/zsh";
    const out = await exec(shell, ["-ilc", 'printf "\\n@@PATH@@%s@@PATH@@\\n" "$PATH"'], { timeoutMs: 8000 }).catch(() => null);
    const m = out?.stdout.match(/@@PATH@@(.*)@@PATH@@/);
    if (m) for (const d of m[1].split(":")) if (d) dirs.add(d);
    for (const d of [join(HOME, ".local", "bin"), "/opt/homebrew/bin", "/usr/local/bin", join(HOME, ".npm-global", "bin"), join(HOME, ".bun", "bin")]) dirs.add(d);
  } else {
    for (const d of [join(HOME, ".local", "bin"), join(process.env.APPDATA || "", "npm")]) dirs.add(d);
  }
  searchPath = [...dirs].join(delimiter);
  return searchPath;
}
async function which(name) {
  const path = await loginPath();
  const exts = WIN ? [".exe", ".cmd", ".bat", ""] : [""];
  for (const dir of path.split(delimiter)) {
    for (const ext of exts) {
      const p = join(dir, name + ext);
      try {
        if (statSync(p).isFile()) return p;
      } catch {}
    }
  }
  return null;
}

/** An npm `.cmd` shim, run as the Node script it wraps: going through cmd.exe
 *  would split arguments at spaces, quotes and `|`, and the brief and the
 *  person's own text are full of those. Anything else runs as itself. */
function direct(cmd, args) {
  if (!WIN || !/\.(cmd|bat)$/i.test(cmd)) return [cmd, args];
  let target = null, viaNode = false;
  try {
    const text = readFileSync(cmd, "utf8");
    // The last %dp0%-relative path that isn't node.exe is what the shim runs.
    const hits = [...text.matchAll(/"%~?dp0%?\\([^"%]+)"/gi)].map((m) => m[1]).filter((t) => !/(^|\\)node\.exe$/i.test(t));
    if (hits.length) target = join(dirname(cmd), hits[hits.length - 1]);
    viaNode = /node(\.exe)?"/i.test(text);
  } catch {}
  if (target && existsSync(target)) {
    if (/\.exe$/i.test(target)) return [target, args];
    if (viaNode) return [process.execPath, [target, ...args]];
  }
  throw fail("no-agent", `${basename(cmd)} is a script Morning Report can't start safely`);
}

function exec(cmd, args, { cwd, env, timeoutMs = 60_000, input } = {}) {
  return new Promise((resolvePromise, reject) => {
    let child;
    try {
      const [file, argv] = direct(cmd, args);
      child = spawn(file, argv, {
        cwd, env: env ?? process.env, windowsHide: true,
        stdio: [input == null ? "ignore" : "pipe", "pipe", "pipe"],
      });
    } catch (e) {
      return reject(e);
    }
    let stdout = "", stderr = "";
    child.stdout.on("data", (b) => { if (stdout.length < 8_000_000) stdout += b; });
    child.stderr.on("data", (b) => { if (stderr.length < 200_000) stderr += b; });
    const timer = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => { clearTimeout(timer); resolvePromise({ code, stdout, stderr }); });
    if (input != null) child.stdin.end(input);
  });
}

async function toolEnv(extra = {}) {
  const env = { ...process.env, PATH: await loginPath(), ...extra };
  // A Starling-launched process may carry markers of an enclosing agent session.
  delete env.CLAUDECODE;
  delete env.CLAUDE_CODE_ENTRYPOINT;
  return env;
}

// ---- git ------------------------------------------------------------------

let GIT = null;
async function git(cwd, args, timeoutMs = 20_000) {
  GIT ??= (await which("git")) || "git";
  const r = await exec(GIT, args, { cwd, env: await toolEnv(), timeoutMs }).catch(() => null);
  return r && r.code === 0 ? r.stdout.trim() : null;
}

async function gitState(cwd) {
  if (!existsSync(cwd)) return { exists: false };
  const top = await git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!top) return { exists: true, git: false };
  const [branch, dirty, ab, last] = await Promise.all([
    git(cwd, ["branch", "--show-current"]),
    git(cwd, ["status", "--porcelain"]),
    git(cwd, ["rev-list", "--left-right", "--count", "@{upstream}...HEAD"]),
    git(cwd, ["log", "-1", "--format=%cd|%s", "--date=format-local:%Y-%m-%d %H:%M"]),
  ]);
  let behind = null, ahead = null;
  if (ab && ab.split(/\s+/).length === 2) [behind, ahead] = ab.split(/\s+/).map(Number);
  return {
    exists: true, git: true, branch: branch || null,
    dirty_files: dirty ? dirty.split("\n").length : 0,
    ahead, behind, has_upstream: ab != null, last_commit: last,
  };
}

async function worktreesOf(root) {
  const raw = await git(root, ["worktree", "list", "--porcelain"]);
  if (raw == null) return [];
  const out = [];
  let cur = {};
  for (const line of [...raw.split("\n"), ""]) {
    if (!line) { if (cur.path) out.push(cur); cur = {}; }
    else if (line.startsWith("worktree ")) cur.path = line.slice(9);
    else if (line.startsWith("branch ")) cur.branch = line.slice(7).replace(/^refs\/heads\//, "");
    else if (line === "detached") cur.branch = null;
    else if (line.startsWith("prunable")) cur.prunable = true;
  }
  return out.filter((w) => !w.prunable && existsSync(w.path));
}

async function defaultRef(root) {
  const head = await git(root, ["symbolic-ref", "--short", "refs/remotes/origin/HEAD"]);
  for (const ref of [head, "origin/main", "origin/master"].filter(Boolean)) {
    if (await git(root, ["rev-parse", "--verify", "--quiet", ref])) return ref;
  }
  return null;
}

// ---- gh -------------------------------------------------------------------
//
// Plain `gh` first, as the person set it up. When that fails for a repository
// (an organisation only another signed-in account can see), each other
// account gh knows is tried with its own token, read-only, without `gh auth
// switch`, so nothing about the person's gh setup changes.

let GH = undefined;
let ghAccounts = null;
const ghByOwner = new Map();

async function ghRun(cwd, args, owner) {
  if (GH === undefined) GH = await which("gh");
  if (!GH) return { ok: false, error: "gh is not installed" };
  const base = await toolEnv();
  const tries = [];
  const known = ghByOwner.get(owner);
  if (known !== undefined) tries.push(known);
  else {
    tries.push(null);
    if (ghAccounts === null) {
      const st = await exec(GH, ["auth", "status", "--json", "hosts"], { env: base, timeoutMs: 15_000 }).catch(() => null);
      ghAccounts = [];
      try {
        for (const [host, list] of Object.entries(JSON.parse(st.stdout).hosts || {})) {
          for (const a of list || []) if (a.login) ghAccounts.push({ host, login: a.login, active: !!a.active });
        }
      } catch {}
    }
    for (const a of ghAccounts.filter((a) => !a.active)) tries.push(a);
  }
  let error = "gh failed";
  for (const account of tries) {
    let env = base;
    if (account) {
      const clean = { ...base };
      delete clean.GH_TOKEN;
      delete clean.GITHUB_TOKEN;
      const tok = await exec(GH, ["auth", "token", "--hostname", account.host, "--user", account.login], { env: clean, timeoutMs: 15_000 }).catch(() => null);
      if (!tok || tok.code !== 0) continue;
      env = { ...clean, GH_TOKEN: tok.stdout.trim() };
    }
    const r = await exec(GH, args, { cwd, env, timeoutMs: 90_000 }).catch((e) => ({ code: -1, stderr: e.message }));
    if (r.code === 0) {
      ghByOwner.set(owner, account);
      return { ok: true, stdout: r.stdout };
    }
    error = (r.stderr || "").trim().split("\n").pop() || error;
  }
  return { ok: false, error };
}

function checksSummary(rollup) {
  if (!Array.isArray(rollup) || !rollup.length) return null;
  const s = rollup.map((c) => String(c.conclusion || c.state || c.status || "").toUpperCase());
  if (s.some((x) => ["FAILURE", "ERROR", "TIMED_OUT", "CANCELLED", "ACTION_REQUIRED"].includes(x))) return "failing";
  if (s.some((x) => ["PENDING", "IN_PROGRESS", "QUEUED", "EXPECTED", ""].includes(x))) return "pending";
  return "passing";
}

async function githubFor(root) {
  const url = await git(root, ["remote", "get-url", "origin"]);
  const m = url && url.match(/github\.com[:/]([^/]+)\/([^/]+?)(?:\.git)?$/);
  if (!m) return null;
  const owner = m[1];
  const fields = "number,title,state,isDraft,headRefName,url,reviewDecision,updatedAt,mergedAt,createdAt,statusCheckRollup";
  const [mine, reviews, all] = await Promise.all([
    ghRun(root, ["pr", "list", "--author", "@me", "--state", "all", "--limit", "40", "--json", fields], owner),
    ghRun(root, ["pr", "list", "--search", "review-requested:@me", "--state", "open", "--json", "number,title,url,author,updatedAt"], owner),
    ghRun(root, ["pr", "list", "--state", "all", "--limit", "200", "--json", "number,title,state,url,headRefName,updatedAt"], owner),
  ]);
  const parse = (r) => { try { return r.ok ? JSON.parse(r.stdout || "[]") : null; } catch { return null; } };
  const myPrs = parse(mine);
  return {
    repo: `${owner}/${m[2]}`,
    my_prs: myPrs ? myPrs.map(({ statusCheckRollup, ...p }) => ({ ...p, checks: checksSummary(statusCheckRollup) })) : null,
    review_requested: parse(reviews),
    by_branch: parse(all),
    error: [mine, reviews, all].find((r) => !r.ok)?.error ?? null,
  };
}

// ---- transcripts ----------------------------------------------------------

const NOISE = ["<command-", "<local-command", "<system-reminder", "<task-notification", "Caveat:",
  "[Request interrupted", "<recommended_plugins", "# AGENTS.md", "<environment_context",
  "<user_instructions", "<permissions"];
const AUTOMATED = /^(# Code review brief|# Review brief|Note: since the last review round|Reply (OK|with exactly)|List every skill name|Without using any tools|Do not use any tools)/i;

const clip = (s, n) => { s = String(s || "").trim(); return s.length <= n ? s : s.slice(0, n - 1) + "…"; };
const realPrompt = (t) => { t = String(t || "").trim(); return !!t && !NOISE.some((p) => t.startsWith(p)); };
function textOf(content) {
  if (typeof content === "string") return content;
  return (content || []).filter((c) => c && ["text", "input_text", "output_text"].includes(c.type)).map((c) => c.text || "").join("\n");
}
const norm = (p) => {
  const r = resolve(p).replace(/[\\/]+$/, "");
  return WIN ? r.toLowerCase() : r;
};
const within = (p, base) => p === base || p.startsWith(base + sep);

/** The chosen project a folder belongs to: its root, a sibling `<root>.worktrees`
 *  tree, or one of its git worktrees. Longest match wins. */
function ownerOf(cwd, scopes) {
  if (!cwd) return null;
  const p = norm(cwd);
  let best = null, len = -1;
  for (const s of scopes) {
    for (const base of s.bases) {
      if (within(p, base) && base.length > len) { best = s; len = base.length; }
    }
  }
  return best;
}

// Claude Code keeps a transcript folder per working directory, named by
// replacing every character that is not a letter or digit with "-".
const claudeDirName = (p) => p.replace(/[^A-Za-z0-9]/g, "-");

// The conversation itself, without tool calls or their output: what the run
// folder's transcripts/<id>.md holds, so no agent needs the transcript store.
const EXCERPT_TURNS = 80;
function excerpt(s, role, at, text) {
  s.turns_log.push({ role, at, text: clip(text, 1500) });
  if (s.turns_log.length > EXCERPT_TURNS) s.turns_log.shift();
}

async function eachLine(path, fn) {
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      if (!line) continue;
      let r;
      try { r = JSON.parse(line); } catch { continue; }
      if (fn(r) === false) break;
    }
  } finally {
    rl.close();
  }
}

async function parseClaude(path, scopes) {
  const s = { harness: "claude", id: path.split(sep).pop().replace(/\.jsonl$/, ""), file: path, cwd: null, branch: null,
    title: null, prs: [], prompts: [], first: null, active: null, final: null, turns: 0, turns_log: [] };
  let lastText = null, outside = false;
  await eachLine(path, (r) => {
    if (r.cwd && !s.cwd) {
      s.cwd = r.cwd;
      // Stop at the first sign the transcript belongs to a project not chosen.
      if (!ownerOf(r.cwd, scopes)) { outside = true; return false; }
    }
    if (r.timestamp) s.first ??= r.timestamp;
    if (r.gitBranch) s.branch = r.gitBranch;
    if (r.type === "ai-title" || r.type === "custom-title") s.title = r.customTitle || r.aiTitle || s.title;
    else if (r.type === "pr-link" && r.prUrl && !s.prs.includes(r.prUrl)) s.prs.push(r.prUrl);
    else if (r.type === "user" && !r.isSidechain && !r.isMeta) {
      const c = r.message?.content;
      if (Array.isArray(c) && c.some((x) => x?.type === "tool_result")) return;
      const t = textOf(c);
      if (realPrompt(t)) { s.turns++; s.active = r.timestamp || s.active; s.prompts.push({ at: r.timestamp, text: clip(t, 500) }); excerpt(s, "user", r.timestamp, t); }
    } else if (r.type === "assistant" && !r.isSidechain) {
      const t = textOf(r.message?.content);
      if (t.trim()) { lastText = t; s.active = r.timestamp || s.active; excerpt(s, "agent", r.timestamp, t); }
    }
  });
  if (outside || !s.cwd || !s.turns) return null;
  s.final = clip(lastText, 2500);
  return s;
}

async function parseCodex(path, scopes) {
  const s = { harness: "codex", id: null, file: path, cwd: null, branch: null, title: null, prs: [], prompts: [],
    first: null, active: null, final: null, turns: 0, turns_log: [] };
  let outside = false, sawMeta = false;
  await eachLine(path, (r) => {
    const p = r.payload || {};
    if (r.timestamp) s.first ??= r.timestamp;
    if (r.type === "session_meta") {
      // A fork copies its parent's history, parent's session_meta included:
      // the first one is this rollout's own.
      if (sawMeta) return;
      sawMeta = true;
      // A sub-agent thread an agent spawned is part of that agent's session, not one of theirs.
      if (p.thread_source === "subagent" || p.source?.subagent) { outside = true; return false; }
      s.id = p.id || p.session_id;
      s.cwd = p.cwd;
      s.branch = p.git?.branch || null;
      if (!ownerOf(s.cwd, scopes)) { outside = true; return false; }
    } else if (!sawMeta) {
      // A rollout opens with its session_meta; without one it can't be placed.
      outside = true;
      return false;
    } else if (r.type === "response_item" && p.type === "message" && p.role === "user") {
      for (const c of p.content || []) {
        if (c?.type === "input_text" && realPrompt(c.text)) { s.turns++; s.active = r.timestamp || s.active; s.prompts.push({ at: r.timestamp, text: clip(c.text, 500) }); excerpt(s, "user", r.timestamp, c.text); }
      }
    } else if (r.type === "response_item" && p.type === "message" && p.role === "assistant") {
      const t = textOf(p.content);
      if (t.trim()) excerpt(s, "agent", r.timestamp, t);
    } else if (r.type === "event_msg" && p.type === "task_complete" && p.last_agent_message) {
      s.final = clip(p.last_agent_message, 2500);
      s.active = r.timestamp || s.active;
    }
  });
  if (outside || !s.cwd || !s.turns) return null;
  for (const m of String(s.final || "").matchAll(/https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+/g)) if (!s.prs.includes(m[0])) s.prs.push(m[0]);
  return s;
}

function filesUnder(dir, test, out = [], depth = 0) {
  if (depth > 5) return out;
  let entries = [];
  try { entries = readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = join(dir, e.name);
    if (e.isDirectory()) filesUnder(p, test, out, depth + 1);
    else if (test(e.name)) out.push(p);
  }
  return out;
}
const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return 0; } };

async function transcripts(scopes, since) {
  const out = [];
  // Claude Code: only the folders named after a chosen project's paths.
  const claudeRoot = join(HOME, ".claude", "projects");
  const prefixes = scopes.flatMap((s) => s.bases.map(claudeDirName));
  let dirs = [];
  try { dirs = readdirSync(claudeRoot, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name); } catch {}
  for (const name of dirs) {
    if (!prefixes.some((p) => name === p || name.startsWith(p + "-"))) continue;
    let files = [];
    try { files = readdirSync(join(claudeRoot, name)).filter((f) => f.endsWith(".jsonl")).map((f) => join(claudeRoot, name, f)); } catch {}
    for (const f of files) {
      if (mtime(f) < since) continue;
      const s = await parseClaude(f, scopes).catch(() => null);
      if (s) out.push(s);
    }
  }
  // Codex: rollouts are filed by date; each opens with its working directory.
  const codexRoot = join(HOME, ".codex", "sessions");
  for (const f of filesUnder(codexRoot, (n) => n.startsWith("rollout-") && n.endsWith(".jsonl"))) {
    if (mtime(f) < since) continue;
    const s = await parseCodex(f, scopes).catch(() => null);
    if (s) out.push(s);
  }
  return out;
}

// ---- gather ---------------------------------------------------------------

/** fn over items, at most `n` at a time, results in order. */
async function pool(items, n, fn) {
  const out = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) { const i = next++; out[i] = await fn(items[i], i); }
  }));
  return out;
}
const PARALLEL = 6;

function local(ts) {
  if (!ts) return null;
  const d = new Date(ts);
  return isNaN(d) ? ts : `${dateKey(d)} ${hhmm(d)}`;
}

async function gather({ projects, since, snapshot, dir }) {
  // Each chosen project's folders: its root, `<root>.worktrees`, and every git worktree.
  const scopes = await pool(projects, PARALLEL, async (p) => {
    const root = norm(p.path);
    const bases = new Set([root, root + ".worktrees"]);
    const wts = await worktreesOf(p.path);
    for (const w of wts) bases.add(norm(w.path));
    return { ...p, root, bases: [...bases], worktrees: wts };
  });
  phase("Reading sessions");
  const names = new Map(Object.entries(saved.names || {}));
  for (const h of snapshot?.history || []) if (h.sessionId && h.name) names.set(h.sessionId, h.name);
  // Only open sessions, and not one a running session started and manages
  // (a coordinator's worker): its questions go to that session, not to them.
  const live = new Map((snapshot?.sessions || []).filter((s) => s.sessionId && !s.startedBy).map((s) => [s.sessionId, s]));
  // An open session quiet since before the window may still be waiting on them.
  const openSince = since - 7 * 86_400_000;
  const found = (await transcripts(scopes, openSince)).filter((s) => {
    if (!live.has(s.id)) return false;
    if (s.prompts[0]?.text.startsWith(MARKER) || s.prompts[0]?.text.startsWith("[evening-report]")) return false;
    // Metadata appended to an old transcript moves its mtime; judge by the last real turn.
    return s.active && new Date(s.active).getTime() >= openSince;
  });
  // One row per session: its longest transcript.
  const byId = new Map();
  for (const s of found) if (!byId.has(s.id) || s.turns > byId.get(s.id).turns) byId.set(s.id, s);
  const raw = [...byId.values()];

  const sessions = [];
  const gitCache = new Map();
  mkdirSync(join(dir, "transcripts"), { recursive: true });
  const keys = [...new Set(raw.map((s) => norm(s.cwd)))];
  const states = await pool(keys, PARALLEL, (k) => gitState(k));
  keys.forEach((k, i) => gitCache.set(k, states[i]));
  for (const s of raw) {
    const tname = `transcripts/${String(s.id).replace(/[^\w.-]/g, "_")}.md`;
    writeFileSync(join(dir, tname), s.turns_log.map((t) => `## ${t.role === "user" ? "Person" : "Agent"} · ${local(t.at) || ""}\n\n${t.text}\n`).join("\n"));
    const owner = ownerOf(s.cwd, scopes);
    const key = norm(s.cwd);
    const prompts = s.prompts;
    const liveRow = live.get(s.id);
    sessions.push({
      id: s.id, harness: s.harness, projectId: owner.id, name: names.get(s.id) || s.title || null,
      cwd: s.cwd, branch: s.branch, transcript: tname, prs: s.prs, turns: s.turns,
      first: local(s.first), active: local(s.active),
      first_prompt: prompts[0] ? { at: local(prompts[0].at), text: prompts[0].text } : null,
      recent_prompts: prompts.length > 1 ? prompts.slice(-4).map((p) => ({ at: local(p.at), text: p.text })) : [],
      final: s.final, automated: !!(prompts[0] && AUTOMATED.test(prompts[0].text)),
      live: liveRow ? { fleetId: liveRow.fleetId, state: liveRow.bucket } : null,
      git: gitCache.get(key),
    });
  }
  sessions.sort((a, b) => String(b.active).localeCompare(String(a.active)));

  phase("Reading pull requests");
  const out = await pool(scopes, PARALLEL, async (s) => {
    const isGit = !!(await git(s.path, ["rev-parse", "--git-dir"]));
    const gh = isGit ? await githubFor(s.path) : null;
    const base = isGit ? await defaultRef(s.path) : null;
    const byBranch = new Map();
    for (const p of gh?.by_branch || []) {
      if (!byBranch.has(p.headRefName)) byBranch.set(p.headRefName, []);
      byBranch.get(p.headRefName).push(p);
    }
    const worktrees = [];
    for (const w of s.worktrees) {
      const [dirty, ahead, upstream, last] = await Promise.all([
        git(w.path, ["status", "--porcelain"]),
        base ? git(w.path, ["rev-list", "--count", `${base}..HEAD`]) : null,
        git(w.path, ["rev-parse", "--abbrev-ref", "@{upstream}"]),
        git(w.path, ["log", "-1", "--format=%cd|%s", "--date=format-local:%Y-%m-%d %H:%M"]),
      ]);
      const unpushed = upstream ? await git(w.path, ["rev-list", "--count", "@{upstream}..HEAD"]) : null;
      worktrees.push({
        path: w.path, branch: w.branch ?? null, base,
        dirty: dirty ? dirty.split("\n").slice(0, 15).map((l) => l.replace(/^\s*\S{1,2}\s+/, "")) : [],
        dirty_count: dirty ? dirty.split("\n").length : 0,
        ahead_of_base: ahead != null && /^\d+$/.test(ahead) ? Number(ahead) : null,
        upstream, unpushed: unpushed != null && /^\d+$/.test(unpushed) ? Number(unpushed) : null,
        last_commit: last,
        prs: (byBranch.get(w.branch) || []).map(({ number, state, title, url, updatedAt }) => ({ number, state, title, url, updatedAt })),
      });
    }
    return {
      id: s.id, name: s.name, path: s.path, git: isGit,
      last_commit: isGit ? await git(s.path, ["log", "-1", "--format=%cd|%s", "--date=format-local:%Y-%m-%d %H:%M"]) : null,
      github: gh ? { repo: gh.repo, my_prs: gh.my_prs, review_requested: gh.review_requested, error: gh.error } : null,
      worktrees,
    };
  });
  return { projects: out, sessions, scopes };
}

// ---- the agent ------------------------------------------------------------

const REPORT_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["headline", "todos", "gaps"],
  properties: {
    headline: { type: "string" },
    todos: {
      type: "array",
      items: {
        type: "object",
        additionalProperties: false,
        required: ["text", "why", "projectId", "refs", "carried"],
        properties: {
          text: { type: "string" },
          why: { type: "string" },
          projectId: { type: "string" },
          refs: {
            type: "array",
            items: {
              type: "object",
              additionalProperties: false,
              required: ["kind", "projectId", "number", "sessionId"],
              properties: {
                kind: { type: "string", enum: ["pr", "session"] },
                projectId: { type: "string" },
                number: { type: ["integer", "null"] },
                sessionId: { type: ["string", "null"] },
              },
            },
          },
          carried: { type: ["string", "null"] },
        },
      },
    },
    gaps: { type: "array", items: { type: "string" } },
  },
};

function brief({ digestPath, focus, today, previous, maxTodos }) {
  return `${MARKER} Build today's Morning Report (${today}) for the person whose agent sessions and pull requests are in ${digestPath}. They are not here to answer questions: make the call, and where the evidence is thin say so in the to-do.

The report is a short headline and a ranked to-do list that clears their backlog before they pick their own work for the day.

## What you have

- ${digestPath}: \`projects\` (each chosen project's id, name, path, GitHub pull requests by them and asking for their review, and every worktree with uncommitted files, commits not on the default branch, push state and the branch's PRs), \`sessions\` (their OPEN agent sessions, as of \`sessions_as_of\`, including ones quiet since before the window: project, name, harness, cwd, branch, first prompt, last prompts, final assistant message, PR links, \`automated\`, git state, and \`live\`, its state now — \`state\` "inputNeeded" means an agent is waiting on them, "finished" means it is done and unread; closed sessions, and sessions another running session started and manages, are left out on purpose), and \`previous\` (the last report's to-dos and which they ticked).
- \`transcripts/\` beside the digest: each session's conversation without tool output (\`transcript\` names its file), for when a final message doesn't settle something. And read access to each chosen project's folders. Read only what you need.
- Nothing else: no commands, no network, no writes, and no folders beyond these. The digest is fresh; trust its PR states.

## How to find the to-dos

Work in workstreams: group sessions by branch, issue or PR. A branch with an implementing session plus \`automated\` reviewer sessions is ONE workstream. Drop one-shot probes and test chatter.

A good to-do is something the PERSON should act on: a question an agent is waiting on, a review requested of them, a decision, merging or unblocking a green PR, testing merged work nobody checked, committing or discarding stranded changes (uncommitted or unpushed work, a finished branch with no PR), closing out finished sessions and worktrees. A previous to-do whose session isn't in \`sessions\` any more was closed or handed off: drop it unless a worktree or PR in the digest still needs them. Things an agent is still happily doing are not to-dos. Merged work that needs nothing is not a to-do. \`review/pr-*\` worktrees are checkouts of other people's PRs, not their work.

Carry forward the previous report's unticked to-dos that are still true: set \`carried\` to the date they first appeared (their own \`carried\`, else the previous report's date). Drop ones that are done or moot.

## What to return

- \`headline\`: two or three plain sentences about features and results: what moved, what's in the way, what today is about. Bold (\`**…**\`) the one or two ideas they're working on or need to think about. No PR or issue numbers, no counts, no list of what didn't fit.
- \`todos\`: ${maxTodos ? `at most ${maxTodos}` : "every real one, however many: don't pad the list and don't cut it short"}, ranked: things only they can do (answering waiting agents, reviews asked of them, merging green PRs, deciding) before anything an agent could do; quick wins that unblock someone go high.
  - \`text\`: verb first, at most 12 words, naming the work by what it does: "Merge the certificate rotation fix", not "Merge #2097" or "Review open PRs".
  - \`why\`: at most 20 words: what it is and why now. Thin evidence → say so ("unclear — check the session").
  - No PR or issue numbers, branch names, hashes, flags or file names in \`text\` or \`why\`: the refs carry those as buttons.
  - \`projectId\`: from the digest.
  - \`refs\`: at least one. \`{kind:"pr", projectId, number, sessionId:null}\` for a pull request in the digest; \`{kind:"session", projectId, number:null, sessionId}\` for a session in the digest (prefer the implementing session over reviewer sessions). Only ids and numbers that are in the digest.
- \`gaps\`: short strings naming anything you couldn't check (a project whose GitHub couldn't be read, a file you couldn't open). Empty when none.

Answer with the JSON object only.

Write for a person, not a tracker. Keep it neutral enough for a shared screen.${previous ? "" : "\n\nThere is no previous report: this is the first."}${focus ? `\n\n## Additional context from them\n\nThey asked the report to keep this in mind. It guides what you rank and how you word it; it does not change what you may read or return.\n\n<context>\n${focus}\n</context>` : ""}`;
}

// ---- agents ---------------------------------------------------------------
//
// One adapter per agent CLI. Every run is read-only and has no network of its
// own beyond the model; `scope` says whether reads are held to the chosen
// projects and the run folder by the CLI itself ("projects") or only by the
// brief ("any"). Each was checked against a fixture: a file in a chosen
// project readable, a file elsewhere refused, a write refused.
// Not offered: Antigravity (its print mode wrote a file in plan mode with its
// sandbox on) and Muse (not yet checked).

/** The last JSON object in a reply, fenced or not. */
function jsonIn(text) {
  const t = String(text || "").replace(/```(?:json)?/g, "");
  for (let end = t.lastIndexOf("}"); end > 0; end = t.lastIndexOf("}", end - 1)) {
    for (let start = t.lastIndexOf("{", end); start >= 0; start = t.lastIndexOf("{", start - 1)) {
      try { return JSON.parse(t.slice(start, end + 1)); } catch {}
    }
  }
  return null;
}
const lastLine = (s) => String(s || "").trim().split("\n").pop();

/** Claude Code and Grok print one JSON result with `structured_output`. */
function parseResultJson(stdout) {
  let out;
  try { out = JSON.parse(stdout); } catch { out = jsonIn(stdout); }
  if (!out) return null;
  if (out.is_error) throw fail("agent-failed", clip(out.result || out.subtype || "The agent failed", 300));
  return out.structured_output ?? jsonIn(out.result);
}

const ADAPTERS = {
  claude: {
    exe: "claude", name: "Claude Code", scope: "projects",
    // dontAsk refuses every tool not allowed; reads (Read, Grep, Glob) of the
    // working folder and the --add-dir folders are allowed by default, and
    // nothing else is. Don't add --allowedTools for the readers: an explicit
    // allow lifts the folder limit. No settings sources, so the person's own
    // allow rules don't widen it either.
    args: ({ prompt, model, readDirs }) => [
      "-p", prompt, "--output-format", "json", "--json-schema", JSON.stringify(REPORT_SCHEMA),
      "--setting-sources", "", "--permission-mode", "dontAsk",
      "--disallowedTools", "Bash", "PowerShell", "Write", "Edit", "NotebookEdit", "WebFetch", "WebSearch",
      "--strict-mcp-config", "--no-session-persistence",
      ...readDirs.flatMap((d) => ["--add-dir", d]),
      ...(model && model !== "default" ? ["--model", model] : []),
    ],
    parse: ({ stdout }) => parseResultJson(stdout),
  },
  codex: {
    exe: "codex", name: "Codex", scope: "any",
    // Codex's read-only sandbox: no writes, no network; reads anywhere. Not the
    // person's config.toml (its MCP servers) or rules, and none of the tools
    // that reach outside the sandbox: apps, plugins, browser, computer use,
    // hooks, image generation, goals, web search.
    args: ({ prompt, model, cwd, schemaPath, outPath }) => [
      "exec", "--sandbox", "read-only", "--skip-git-repo-check", "--ephemeral",
      "--ignore-user-config", "--ignore-rules", "-c", 'web_search="disabled"',
      ...["apps", "plugins", "remote_plugin", "browser_use", "browser_use_external", "in_app_browser", "computer_use",
        "hooks", "image_generation", "goals", "skill_mcp_dependency_install"].flatMap((f) => ["--disable", f]),
      "-C", cwd, "--output-schema", schemaPath, "-o", outPath,
      ...(model && model !== "default" ? ["-m", model] : []), prompt,
    ],
    parse: ({ outPath }) => readJson(outPath),
  },
  grok: {
    exe: "grok", name: "Grok", scope: "projects",
    // Grok's OS sandbox, from a profile in the run folder: read the run folder
    // and the chosen projects, write nothing outside Grok's own folder, no
    // network for anything it starts.
    prepare: ({ cwd, readDirs }) => {
      mkdirSync(join(cwd, ".grok"), { recursive: true });
      writeFileSync(join(cwd, ".grok", "sandbox.toml"),
        `[profiles.morning-report]\nextends = "strict"\nrestrict_network = true\nread_only = [${readDirs.map((d) => JSON.stringify(d)).join(", ")}]\n`);
    },
    args: ({ prompt, model }) => [
      "-p", prompt, "--output-format", "json", "--json-schema", JSON.stringify(REPORT_SCHEMA),
      "--sandbox", "morning-report", "--permission-mode", "dontAsk",
      "--deny", "Bash", "--deny", "Write", "--deny", "Edit", "--disable-web-search",
      ...(model && model !== "default" ? ["-m", model] : []),
    ],
    parse: ({ stdout }) => parseResultJson(stdout),
  },
  opencode: {
    exe: "opencode", name: "OpenCode", scope: "projects", models: "acp-opencode",
    // OpenCode's permissions for this run only: every tool refused but its
    // readers (which leaves out edits, commands, code execution and the web),
    // and no folder outside the run folder but the chosen projects.
    env: ({ readDirs }) => ({
      OPENCODE_CONFIG_CONTENT: JSON.stringify({
        permission: {
          "*": "deny", read: "allow", grep: "allow", glob: "allow", list: "allow",
          external_directory: Object.fromEntries([["*", "deny"], ...readDirs.map((d) => [`${d.replace(/\\/g, "/")}/**`, "allow"])]),
        },
      }),
    }),
    args: ({ prompt, model }) => [
      "run", "--format", "json", "--archived", "--title", "Morning Report",
      ...(model && model !== "default" ? ["-m", model] : []), prompt,
    ],
    // JSON events; the answer is the last text part.
    parse: ({ stdout }) => {
      let text = null;
      for (const line of stdout.split("\n")) {
        try { const e = JSON.parse(line); if (e.type === "text" && e.part?.text) text = e.part.text; } catch {}
      }
      return jsonIn(text);
    },
  },
};

async function startAgent({ harness, model, cwd, prompt, readDirs, schemaPath, outPath }) {
  const a = ADAPTERS[harness];
  if (!a) throw fail("no-agent", `Unknown agent ${harness}`);
  const exe = await which(a.exe);
  if (!exe) throw fail("no-agent", `${a.name} isn't installed`);
  const ctx = { prompt, model, cwd, readDirs, schemaPath, outPath };
  a.prepare?.(ctx);
  const [file, argv] = direct(exe, a.args(ctx));
  const env = await toolEnv(a.env?.(ctx) ?? {});
  if (running?.cancelled) throw fail("cancelled", "Cancelled");
  return spawn(file, argv, { cwd, env, windowsHide: true, detached: !WIN, stdio: ["ignore", "pipe", "pipe"] });
}

/** Stop the agent and everything it started. `now`: no grace period (the program is exiting). */
function killTree(child, now = false) {
  if (!child?.pid) return;
  if (WIN) {
    if (child.exitCode == null) try { spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true }); } catch {}
    return;
  }
  // The agent leads its own process group; its children may outlive it.
  const hard = () => { try { process.kill(-child.pid, "SIGKILL"); } catch {} };
  if (now) return hard();
  try { process.kill(-child.pid, "SIGTERM"); } catch {}
  setTimeout(hard, 5000).unref();
}

// ---- compose --------------------------------------------------------------

function compose({ answer, digest, today, generated, windowStart, config }) {
  const projectById = new Map(digest.projects.map((p) => [p.id, p]));
  const sessionById = new Map(digest.sessions.map((s) => [s.id, s]));
  // Every PR number the digest knows, per project: theirs, review requests, by branch, each worktree's.
  const prsOf = new Map(digest.projects.map((p) => [p.id, new Set()]));
  const collect = (set, v) => {
    if (Array.isArray(v)) v.forEach((x) => collect(set, x));
    else if (v && typeof v === "object") { if (Number.isInteger(v.number)) set.add(v.number); Object.values(v).forEach((x) => collect(set, x)); }
  };
  for (const p of digest.projects) collect(prsOf.get(p.id), [p.github, p.worktrees]);
  // A session's PR links count when they point at its project's repository.
  for (const s of digest.sessions) {
    const repo = projectById.get(s.projectId)?.github?.repo?.toLowerCase();
    for (const u of s.prs || []) {
      const m = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)/.exec(u);
      if (m && repo && m[1].toLowerCase() === repo) prsOf.get(s.projectId)?.add(Number(m[2]));
    }
  }
  const todos = [];
  for (const t of Array.isArray(answer?.todos) ? answer.todos : []) {
    const project = projectById.get(t.projectId);
    if (!project || !t.text) continue;
    const refs = [];
    for (const r of t.refs || []) {
      if (r.kind === "session") {
        const s = sessionById.get(r.sessionId);
        if (!s) continue;
        refs.push({ kind: "session", label: sessionLabel(s), id: s.id, harness: s.harness,
          cwd: s.cwd, branch: s.branch, projectId: s.projectId, live: s.live?.fleetId ?? null });
      } else if (r.kind === "pr" && Number.isInteger(r.number)) {
        // Only a pull request the digest names: a made-up number would link to someone else's.
        const p = projectById.get(r.projectId) || project;
        if (!prsOf.get(p.id)?.has(r.number)) continue;
        const repo = p.github?.repo;
        refs.push({ kind: "pr", label: `#${r.number}`, number: r.number, projectId: p.id,
          url: repo ? `https://github.com/${repo}/pull/${r.number}` : null });
      }
    }
    todos.push({
      id: `t${todos.length + 1}`, projectId: project.id, projectName: project.name,
      text: clip(t.text, 160), why: clip(t.why, 280),
      refs, carried: typeof t.carried === "string" && /^\d{4}-\d{2}-\d{2}$/.test(t.carried) && t.carried < today ? t.carried : null,
    });
    if (todos.length >= (config.maxTodos || 100)) break;
  }

  // The counts come from the digest, never from the agent.
  const human = digest.sessions.filter((s) => !s.automated);
  const since = local(new Date(windowStart).toISOString());
  let merged = 0, openPrs = 0, reviews = 0, prKnown = false;
  for (const p of digest.projects) {
    if (p.github?.my_prs) {
      prKnown = true;
      merged += p.github.my_prs.filter((x) => x.mergedAt && local(x.mergedAt) >= since).length;
      openPrs += p.github.my_prs.filter((x) => x.state === "OPEN").length;
    }
    if (p.github?.review_requested) reviews += p.github.review_requested.length;
  }
  const split = digest.projects.map((p) => ({
    projectId: p.id, project: p.name,
    value: human.filter((s) => s.projectId === p.id).reduce((a, s) => a + (s.turns || 0), 0),
  }));
  const start = new Date(windowStart);
  return {
    version: 1,
    date: today, dateLabel: dayLabel(generated), generated: hhmm(generated), generatedAt: generated.getTime(),
    window: `${shortStamp(start)} → ${shortStamp(generated)}`, windowStart,
    headline: clip(answer?.headline, 900),
    stats: { sessions: human.length, merged: prKnown ? merged : null, openPrs: prKnown ? openPrs : null, reviews: prKnown ? reviews : null },
    split,
    projects: digest.projects.map((p) => ({ id: p.id, name: p.name })),
    todos,
    gaps: (Array.isArray(answer?.gaps) ? answer.gaps : []).filter((g) => typeof g === "string").slice(0, 8).map((g) => clip(g, 200)),
    agent: { harness: config.harness, model: config.model },
  };
}

// ---- a run ----------------------------------------------------------------

function lock() {
  const path = file("run.lock");
  mkdirSync(dataDir, { recursive: true });
  try {
    const fd = openSync(path, "wx");
    writeFileSync(fd, String(process.pid));
    closeSync(fd);
    return true;
  } catch {
    // Another window's program may be running a report. A stale lock (its
    // process gone) is taken over.
    const pid = Number(readFileSync(path, "utf8"));
    try { if (pid) { process.kill(pid, 0); return false; } } catch {}
    try { unlinkSync(path); } catch {}
    try { const fd = openSync(path, "wx"); writeFileSync(fd, String(process.pid)); closeSync(fd); return true; } catch { return false; }
  }
}
function unlock() {
  try { if (Number(readFileSync(file("run.lock"), "utf8")) === process.pid) unlinkSync(file("run.lock")); } catch {}
}

/** `held`: the caller already took the run lock. */
/** Starling's lists as of now: a page that synced in the last minute, or one
 *  that answers a sync request within 15s. False when no page answered (the
 *  tab isn't loaded), so the run can't say which sessions are running. */
async function freshSnapshot(maxWait = 15_000) {
  const asked = Date.now();
  if ((saved.snapshot?.at || 0) > asked - 60_000) return true;
  emit("sync-request", {});
  while (Date.now() - asked < maxWait && !running?.cancelled) {
    await new Promise((r) => setTimeout(r, 500));
    if ((saved.snapshot?.at || 0) >= asked) return true;
  }
  return false;
}

async function runReport(trigger, held = false) {
  if (running) { if (held) unlock(); return; }
  let config = saved.config;
  let snapshot = saved.snapshot;
  const now = new Date();
  const today = dateKey(now);
  if (!held && !lock()) return;
  // Another window may have run today's report since this one last looked.
  loadRun();
  if (trigger === "schedule" && !due(now)) { unlock(); return; }
  running = { phase: "Starting", startedAt: Date.now(), trigger, child: null, cancelled: false };
  saved.attempted = today;
  saved.inFlight = today;
  persistRun();
  announce();
  const dir = runDir(today);
  mkdirSync(dir, { recursive: true });
  let error = null, report = null;
  try {
    // Which sessions are running comes from the page; take a current list, or none.
    const liveKnown = await freshSnapshot();
    if (running.cancelled) throw fail("cancelled", "Cancelled");
    config = saved.config;
    snapshot = saved.snapshot;
    const known = new Map((snapshot?.projects || []).map((p) => [p.id, p]));
    const projects = config.projects.map((id) => known.get(id)).filter((p) => p && p.path && existsSync(p.path));
    if (!projects.length) throw fail("no-projects", "None of the chosen projects is open in Starling");

    // The window runs from the last report, between one and four days.
    const prev = latestReport();
    // A second run on the same day keeps that day's window.
    const prevAt = prev && prev.date !== today ? prev.generatedAt : prev?.windowStart;
    const since = Math.min(Date.now() - 24 * 3_600_000, Math.max(Date.now() - 96 * 3_600_000, prevAt || Date.now() - 72 * 3_600_000));

    phase("Gathering");
    const g = await gather({ projects, since, snapshot, dir });
    if (running.cancelled) throw fail("cancelled", "Cancelled");
    const prevForDigest = prev ? {
      date: prev.date,
      todos: (prev.todos || []).map((t) => ({ text: t.text, why: t.why, projectId: t.projectId, carried: t.carried,
        done: !!snapshot?.done?.[prev.date]?.[t.id], refs: t.refs })),
    } : null;
    const digest = { generated: `${today} ${hhmm(now)}`, window_start: local(new Date(since).toISOString()),
      sessions_as_of: snapshot?.at ? `${local(new Date(snapshot.at).toISOString())}${liveKnown ? "" : " (Starling's page didn't answer; this list may be out of date)"}` : null,
      projects: g.projects, sessions: g.sessions, previous: prevForDigest };
    const digestPath = join(dir, "digest.json");
    writeJson(digestPath, digest);
    const schemaPath = join(dir, "schema.json");
    writeJson(schemaPath, REPORT_SCHEMA);
    const outPath = join(dir, "answer.json");
    try { unlinkSync(outPath); } catch {}

    phase("Writing");
    const prompt = brief({ digestPath, focus: config.focus.trim(), today, previous: !!prevForDigest, maxTodos: config.maxTodos });
    const readDirs = [...new Set(g.scopes.flatMap((s) => [s.path, ...s.worktrees.map((w) => w.path)]))];
    const child = await startAgent({ harness: config.harness, model: config.model, cwd: dir, prompt, readDirs, schemaPath, outPath });
    running.child = child;
    let stdout = "", stderr = "";
    child.stdout.on("data", (b) => { if (stdout.length < 20_000_000) stdout += b; });
    child.stderr.on("data", (b) => { if (stderr.length < 2_000_000) stderr += b; });
    const timer = setTimeout(() => { running && (running.timedOut = true); killTree(child); }, AGENT_TIMEOUT_MS);
    const code = await new Promise((r) => { child.on("close", r); child.on("error", (e) => { stderr += e.message; r(-1); }); });
    clearTimeout(timer);
    writeFileSync(join(dir, "agent.log"), `$ ${config.harness} (${config.model})\n--- stdout\n${stdout}\n--- stderr\n${stderr}\n--- exit ${code}\n`);
    if (running.cancelled) throw fail("cancelled", "Cancelled");
    if (running.timedOut) throw fail("timeout", `The agent took longer than ${AGENT_TIMEOUT_MS / 60_000} minutes`);

    const answer = ADAPTERS[config.harness].parse({ stdout, outPath });
    if (!answer || typeof answer !== "object") throw fail("agent-failed", clip(lastLine(stderr) || `The agent exited ${code} without a report`, 300));

    phase("Composing");
    report = compose({ answer, digest, today, generated: new Date(), windowStart: since, config });
    if (!report.todos.length && !report.headline) throw fail("empty", "The agent's answer had no headline and no to-dos");
    writeJson(join(dir, "report.json"), report);
    pruneRuns();
  } catch (e) {
    error = { code: e.code || "failed", message: String(e.message || e) };
    log("run failed:", error.code, error.message);
  } finally {
    const r = running;
    running = null;
    saved.inFlight = null;
    saved.last = { date: today, trigger, ok: !error, error, startedAt: r.startedAt, finishedAt: Date.now() };
    persistRun();
    unlock();
    if (report) emit("report", report);
    announce();
  }
}

// ---- the clock ------------------------------------------------------------

function tick() {
  if (running) return;
  loadRun();
  if (due()) runReport("schedule");
}

/** A session's title: its Starling name, the agent's own title, then its branch; its first prompt only as a last resort. */
function sessionLabel(s) {
  if (s.name) return clip(s.name, 60);
  if (s.title) return clip(s.title, 60);
  if (s.branch && !/^(HEAD|main|master|trunk|develop)$/.test(s.branch)) return clip(s.branch, 60);
  return clip(s.first_prompt?.text || "Session", 40);
}

// ---- ops ------------------------------------------------------------------

const ops = {
  /** The page's settings and its view of Starling (projects, sessions, ticks). */
  async sync({ config, projects, history, sessions, done }) {
    if (config) saved.config = cleanConfig(config);
    if (config && !saved.since) saved.since = Date.now();
    if (Array.isArray(projects)) {
      saved.snapshot = {
        projects: projects.filter((p) => p && p.id && p.path).map(({ id, name, path }) => ({ id, name, path })),
        // A settings-only sync carries no history or sessions: keep the last ones.
        history: Array.isArray(history)
          ? history.filter((h) => h?.sessionId).map(({ sessionId, name, projectId }) => ({ sessionId, name, projectId })).slice(0, 400)
          : saved.snapshot?.history || [],
        sessions: Array.isArray(sessions)
          ? sessions.filter((s) => s?.sessionId).map(({ sessionId, fleetId, bucket, startedBy }) => ({ sessionId, fleetId, bucket, startedBy: startedBy || null }))
          : saved.snapshot?.sessions || [],
        done: done && typeof done === "object" ? done : saved.snapshot?.done || {},
        at: Date.now(),
      };
      // Starling's history keeps its newest 200 sessions; keep their names longer, for older sessions a report links.
      const names = { ...(saved.names || {}) };
      for (const h of saved.snapshot.history) if (h.name) { delete names[h.sessionId]; names[h.sessionId] = clip(h.name, 120); }
      const keys = Object.keys(names);
      saved.names = Object.fromEntries(keys.slice(Math.max(0, keys.length - 3000)).map((k) => [k, names[k]]));
    } else if (done && saved.snapshot) {
      saved.snapshot.done = done;
    }
    persist();
    setTimeout(tick, 0);
    return { ...status(), report: latestReport() };
  },
  async status() {
    return { ...status(), report: latestReport() };
  },
  async run() {
    if (running) throw fail("busy", "A report is already being written");
    if (!saved.config.projects.length) throw fail("no-projects", "No projects chosen");
    if (!lock()) throw fail("busy", "Another window is writing a report");
    runReport("manual", true);
    return status();
  },
  async cancel() {
    if (!running) return status();
    running.cancelled = true;
    killTree(running.child);
    return status();
  },
};

// ---- main loop ------------------------------------------------------------

async function handle(message) {
  if (message.t === "hello") {
    context = message.context;
    dataDir = context?.slate?.dataDir || join(HOME, ".morning-report");
    mkdirSync(dataDir, { recursive: true });
    const s = readJson(file("scheduler.json"));
    if (s) saved = { ...saved, ...s, config: cleanConfig(s.config) };
    // The program died mid-run (quit, crash): that day hasn't had its report.
    if (saved.inFlight && lock()) {
      loadRun();
      if (saved.inFlight) {
        if (saved.attempted === saved.inFlight && !reportFor(saved.inFlight)) saved.attempted = null;
        saved.inFlight = null;
        persistRun();
      }
      unlock();
    }
    send({ t: "ready", ops: Object.keys(ops) });
    setInterval(tick, 30_000);
    return;
  }
  if (message.t !== "call") return;
  const op = ops[message.op];
  if (!op) return send({ t: "error", id: message.id, code: "unknown-op", message: message.op });
  try {
    send({ t: "result", id: message.id, value: await op(message.input ?? {}) });
  } catch (e) {
    send({ t: "error", id: message.id, code: e?.code ?? "failed", message: String(e?.message ?? e) });
  }
}

let buffer = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => {
  buffer += chunk;
  let ix;
  while ((ix = buffer.indexOf("\n")) >= 0) {
    const line = buffer.slice(0, ix);
    buffer = buffer.slice(ix + 1);
    if (line.trim()) void handle(JSON.parse(line));
  }
});
function shutdown() {
  if (running) {
    running.cancelled = true;
    killTree(running.child, true);
    if (!reportFor(saved.inFlight) && saved.attempted === saved.inFlight) saved.attempted = null;
    saved.inFlight = null;
    try { persistRun(); } catch {}
  }
  unlock();
  process.exit(0);
}
process.stdin.on("end", shutdown);
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
