// Work in Progress — the slate's helper process (a Starling slate package).
//
// Answers one question: which agent sessions did you send a message to on a
// day, and what is each one doing now? Read-only; it never writes outside
// dataDir.
//
// Starling's projects and session history come from the slate, which gets
// them from the bridge (listProjects, listHistory, slate API 13) and hands
// them over with each call. Then the helper never reads workspace.json,
// agent_history.json or a layout.json: those hold every project, and the
// bridge's lists leave out the ones streamer mode hides. When the slate
// can't get those lists (an older Starling, or the slate open on a phone)
// it hands over nothing and calls `watch`, and the helper reads those files
// itself, leaving out what streamer mode hides (see "Reading Starling's
// files" below). What the bridge has no verb for is read here, by the
// ids the slate handed over:
//
//   Starling    summaries.sqlite     the one-line summary of each turn
//   Claude      ~/.claude/projects/*/<id>.jsonl
//   Codex       ~/.codex/sessions/YYYY/MM/DD/rollout-*-<id>.jsonl
//   Grok        ~/.grok/sessions/<cwd>/<id>/{events,chat_history}.jsonl
//
// Those don't last: Starling keeps its newest 200 sessions, and Claude Code
// deletes transcripts after 30 days. So the helper keeps its own archive of
// every session it has described (sessions.sqlite in its dataDir), and a day
// long gone still shows what was on it.
//
// stdout is the protocol (newline-delimited JSON); log with console.error.

import { existsSync, mkdirSync, openSync, readSync, closeSync, readdirSync, readFileSync, statSync, watch } from "node:fs";
import { execFile, spawn } from "node:child_process";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";

const HOME = homedir();
const APP_DATA = process.platform === "win32" ? process.env.APPDATA ?? join(HOME, "AppData", "Roaming")
  : process.platform === "darwin" ? join(HOME, "Library", "Application Support")
  : process.env.XDG_DATA_HOME || join(HOME, ".local", "share");
// Starling (formerly CodeForge) moved the app's data to com.cocoon-ai.starling;
// a machine that hasn't run Starling yet still has CodeForge's folder.
let CF = ["com.cocoon-ai.starling", "com.secondthoughtstudios.codeforge"].map((d) => join(APP_DATA, d))
  .find((p) => existsSync(p)) ?? join(APP_DATA, "com.cocoon-ai.starling");

// ── Small file helpers ──────────────────────────────────────────────────

function readJson(path, fallback) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return fallback; }
}

/** The last `bytes` of a file as whole lines (the first, partial one dropped). */
function tailLines(path, bytes = 262144) {
  let fd;
  try {
    const size = statSync(path).size;
    const start = Math.max(0, size - bytes);
    const buf = Buffer.alloc(size - start);
    fd = openSync(path, "r");
    readSync(fd, buf, 0, buf.length, start);
    const lines = buf.toString("utf8").split("\n");
    if (start > 0) lines.shift();
    return lines.filter((l) => l.trim());
  } catch {
    return [];
  } finally {
    if (fd !== undefined) closeSync(fd);
  }
}

function parseLines(lines) {
  const out = [];
  for (const l of lines) { try { out.push(JSON.parse(l)); } catch { /* a line mid-write */ } }
  return out;
}

const mtime = (p) => { try { return statSync(p).mtimeMs; } catch { return 0; } };
const clip = (t, n = 400) => { const s = String(t ?? "").replace(/\s+/g, " ").trim(); return s.length > n ? s.slice(0, n - 1) + "…" : s; };

// ── Finding each harness's transcript (cached; they don't move) ─────────

const pathCache = new Map();

function claudeTranscript(id) {
  const root = join(HOME, ".claude", "projects");
  for (const d of safeReaddir(root)) {
    const p = join(root, d, id + ".jsonl");
    if (existsSync(p)) return p;
  }
  return null;
}

function codexTranscript(id) {
  const root = join(HOME, ".codex", "sessions");
  // Newest days first: a session is filed under the day it started.
  for (const y of safeReaddir(root).sort().reverse())
    for (const m of safeReaddir(join(root, y)).sort().reverse())
      for (const d of safeReaddir(join(root, y, m)).sort().reverse()) {
        const hit = safeReaddir(join(root, y, m, d)).find((f) => f.endsWith(id + ".jsonl"));
        if (hit) return join(root, y, m, d, hit);
      }
  return null;
}

function grokDir(id) {
  const root = join(HOME, ".grok", "sessions");
  for (const d of safeReaddir(root)) {
    const p = join(root, d, id);
    if (existsSync(p)) return p;
  }
  return null;
}

function safeReaddir(p) { try { return readdirSync(p); } catch { return []; } }

function locate(harness, id) {
  const key = harness + ":" + id;
  if (pathCache.has(key)) return pathCache.get(key);
  const p = harness === "claude" ? claudeTranscript(id) : harness === "codex" ? codexTranscript(id) : harness === "grok" ? grokDir(id) : null;
  if (p) pathCache.set(key, p);
  return p;
}

// ── What each session is doing, from its transcript ─────────────────────
// Returns { state: "working" | "replied" | "needs", since, reply, prompted }.
// `since` is when that state began (turn start, or the reply's time).
// `prompted` is when you last sent it a message. agent_history.json's
// lastUserInputAt can't answer that: CodeForge bumps it on every session it
// restores at startup.

const liveCache = new Map(); // path → { mtime, value }

function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) return content.filter((c) => c && c.type === "text").map((c) => c.text).join(" ");
  return "";
}

/** Records from the end of a file, reading further back until `enough(recs)`. */
function tailRecords(path, enough) {
  let recs = [];
  for (const bytes of [262144, 4194304, 33554432]) {
    recs = parseLines(tailLines(path, bytes));
    if (enough(recs) || bytes >= mtimeSize(path)) break;
  }
  return recs;
}
const mtimeSize = (p) => { try { return statSync(p).size; } catch { return 0; } };

const isPrompt = (r) => {
  if (r.type !== "user" || r.isMeta || r.isCompactSummary) return false;
  const c = r.message?.content;
  if (Array.isArray(c) && c.some((x) => x && x.type === "tool_result")) return false;
  const t = textOf(c).trim();
  return !!t && !t.startsWith("<") && !t.startsWith("[Request interrupted");
};

function claudeLive(path) {
  const recs = tailRecords(path, (rs) => rs.some(isPrompt)).filter((r) => (r.type === "assistant" || r.type === "user") && !r.isMeta);
  let last = null, reply = null, prompt = null;
  for (let i = recs.length - 1; i >= 0 && !(last && reply && prompt); i--) {
    const r = recs[i];
    last ??= r;
    if (!reply && r.type === "assistant") { const t = textOf(r.message?.content); if (t.trim()) reply = t; }
    if (!prompt && isPrompt(r)) prompt = r;
  }
  if (!last) return null;
  const at = Date.parse(last.timestamp) || 0;
  const prompted = prompt ? Date.parse(prompt.timestamp) || null : null;
  const done = (last.type === "assistant" && last.message?.stop_reason === "end_turn") || /^\[Request interrupted/.test(last.type === "user" ? textOf(last.message?.content) : "");
  return done ? { state: "replied", since: at, reply, prompted } : { state: "working", since: prompted ?? at, reply, prompted };
}

function codexLive(path) {
  // A turn starts only when you send a message, so task_started is the prompt.
  const recs = tailRecords(path, (rs) => rs.some((r) => r.type === "event_msg" && r.payload?.type === "task_started"));
  let state = null, since = null, reply = null, prompted = null;
  for (let i = recs.length - 1; i >= 0 && !(state && prompted); i--) {
    const p = recs[i].payload ?? {}, at = Date.parse(recs[i].timestamp) || 0;
    if (recs[i].type === "event_msg" && (p.type === "task_complete" || /abort/.test(p.type ?? ""))) {
      if (!state) { state = "replied"; since = at; reply ??= p.last_agent_message ?? null; }
    } else if (recs[i].type === "event_msg" && p.type === "task_started") {
      if (!state) { state = "working"; since = at; }
      prompted ??= at;
    } else if (!reply && recs[i].type === "response_item" && p.type === "message" && p.role === "assistant") {
      reply = (p.content ?? []).map((c) => c.text ?? "").join(" ");
    }
  }
  return state ? { state, since, reply, prompted } : null;
}

function grokLive(dir) {
  const events = tailRecords(join(dir, "events.jsonl"), (rs) => rs.some((e) => e.type === "turn_started"));
  let state = null, since = 0, pending = 0, prompted = null;
  for (let i = events.length - 1; i >= 0 && !(state && prompted); i--) {
    const e = events[i], at = Date.parse(e.ts) || 0;
    if (e.type === "turn_started") prompted ??= at;
    if (state) continue;
    if (e.type === "permission_resolved") pending--;
    if (e.type === "permission_requested" && ++pending > 0) { state = "needs"; since = at; }
    if (e.type === "turn_ended") { state = "replied"; since = at; }
    if (e.type === "turn_started") { state = "working"; since = at; }
  }
  const chat = parseLines(tailLines(join(dir, "chat_history.jsonl"), 131072));
  let reply = null;
  for (let i = chat.length - 1; i >= 0 && !reply; i--) if (chat[i].type === "assistant" && String(chat[i].content ?? "").trim()) reply = chat[i].content;
  return state ? { state, since, reply, prompted } : null;
}

function live(harness, id) {
  const p = locate(harness, id);
  if (!p) return null;
  const file = harness === "grok" ? join(p, "events.jsonl") : p;
  const m = mtime(file) + (harness === "grok" ? mtime(join(p, "chat_history.jsonl")) : 0);
  const hit = liveCache.get(p);
  if (hit && hit.mtime === m) return hit.value;
  let value = null;
  try { value = harness === "claude" ? claudeLive(p) : harness === "codex" ? codexLive(p) : grokLive(p); } catch (e) { console.error("live", harness, id, e.message); }
  // A turn that has gone quiet for half an hour was interrupted or crashed.
  if (value?.state === "working" && Date.now() - mtime(file) > 30 * 60_000) value = { ...value, state: "replied", since: mtime(file) };
  if (value) value.reply = value.reply ? clip(value.reply) : null;
  liveCache.set(p, { mtime: m, value });
  return value;
}

// ── CodeForge's summary line for each session's latest turn ─────────────

let sqlite = null;
async function summaries(ids) {
  if (!ids.length) return {};
  try {
    sqlite ??= new (await import("node:sqlite")).DatabaseSync(join(CF, "summaries.sqlite"), { readOnly: true });
    const q = sqlite.prepare(`select line from turn_lines where session_id = ? and failed = 0 and line <> '' order by at desc limit 1`);
    const fb = sqlite.prepare(`select short_summary from session_accounts where session_id = ?`);
    const out = {};
    for (const id of ids) out[id] = q.get(id)?.line || fb.get(id)?.short_summary || null;
    return out;
  } catch (e) {
    console.error("summaries:", e.message);
    sqlite = null;
    return {};
  }
}

// ── The models each agent CLI offers ────────────────────────────────────
// Asked the way CodeForge's own model picker asks (commands/agent.rs,
// agent__model_options): Claude's stream-json initialize, Codex's
// app-server model/list, Grok's ACP initialize. Nothing here is hardcoded.

const MODEL_TTL = 30 * 60_000;
let modelCache = null; // { at, value: Promise }

/** Kill a probe and everything it started: Grok brings up its MCP servers. */
function killTree(p) {
  if (p.exitCode !== null) return;
  if (process.platform === "win32") execFile("taskkill", ["/pid", String(p.pid), "/T", "/F"], { windowsHide: true }, () => {});
  else p.kill();
}

/** Start `cmd`, send `requests` as JSON lines, resolve with the first reply `pick` accepts. */
function probe(cmd, args, requests, pick, { staged = false, ms = 20_000 } = {}) {
  return new Promise((resolve) => {
    let p;
    try { p = spawn(cmd, args, { cwd: HOME, stdio: ["pipe", "pipe", "ignore"], windowsHide: true }); }
    catch (e) { console.error("probe", cmd, e.message); return resolve(null); }
    const done = (v) => { clearTimeout(timer); killTree(p); resolve(v); };
    const timer = setTimeout(() => { console.error("probe", cmd, "timed out"); done(null); }, ms);
    p.on("error", (e) => { console.error("probe", cmd, e.message); done(null); });
    p.stdin.on("error", () => {});
    // Codex drops requests sent before its initialize reply, so it gets them in two goes.
    let rest = staged ? requests.slice(1) : [];
    for (const r of staged ? requests.slice(0, 1) : requests) p.stdin.write(JSON.stringify(r) + "\n");
    createInterface({ input: p.stdout }).on("line", (line) => {
      let v; try { v = JSON.parse(line); } catch { return; }
      if (rest.length && v.id === 0) { for (const r of rest) p.stdin.write(JSON.stringify(r) + "\n"); rest = []; return; }
      const got = pick(v);
      if (got) done(got);
    });
  });
}

async function claudeModels() {
  const list = await probe("claude",
    ["-p", "--input-format", "stream-json", "--output-format", "stream-json", "--verbose", "--permission-prompt-tool", "stdio", "--no-session-persistence", "--tools", ""],
    [{ type: "control_request", request_id: "wip-models", request: { subtype: "initialize" } }],
    (v) => v.response?.request_id === "wip-models" && v.response.response?.models);
  if (!list) return null;
  // "default" is an alias for whichever model the CLI would pick; show that model instead.
  const def = list.find((m) => m.value === "default")?.resolvedModel;
  const out = list.filter((m) => m.value !== "default").map((m) => ({ id: m.value, label: m.displayName || m.value, resolved: m.resolvedModel, isDefault: false }));
  const hit = out.find((m) => m.resolved === def) ?? out[0];
  if (hit) hit.isDefault = true;
  return out.map(({ resolved, ...m }) => m);
}

async function codexModels() {
  const data = await probe("codex", ["app-server"],
    [{ id: 0, method: "initialize", params: { clientInfo: { name: "todays-wip", title: "Work in Progress", version: "1" }, capabilities: { experimentalApi: true } } },
      { method: "initialized" }, { id: 1, method: "model/list", params: { includeHidden: false } }],
    (v) => v.id === 1 && v.result?.data, { staged: true });
  if (!data) return null;
  const out = data.filter((m) => !m.hidden).map((m) => ({ id: m.id ?? m.model, label: m.displayName || m.id || m.model, isDefault: !!m.isDefault }));
  if (out.length && !out.some((m) => m.isDefault)) out[0].isDefault = true;
  return out;
}

async function grokModels() {
  const state = await probe("grok", ["agent", "stdio"],
    [{ jsonrpc: "2.0", id: 0, method: "initialize", params: { protocolVersion: 1, clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false }, clientInfo: { name: "todays-wip", title: "Work in Progress", version: "1" } } }],
    (v) => v.id === 0 && v.result?._meta?.modelState);
  if (!state) return null;
  return (state.availableModels ?? []).map((m) => ({ id: m.modelId, label: m.name || m.modelId, isDefault: m.modelId === state.currentModelId }));
}

async function models() {
  if (modelCache && Date.now() - modelCache.at < MODEL_TTL) return modelCache.value;
  const value = Promise.all([claudeModels(), codexModels(), grokModels()]).then(([claude, codex, grok]) => ({ claude, codex, grok }));
  modelCache = { at: Date.now(), value };
  // Don't keep a failure around for half an hour.
  value.then((v) => { if (!v.claude || !v.codex || !v.grok) modelCache.at = 0; });
  return value;
}

// ── The ops ─────────────────────────────────────────────────────────────

const startOfDay = (day) => { const [y, m, d] = day.split("-").map(Number); return new Date(y, m - 1, d).getTime(); };
const localDay = (t = Date.now()) => { const d = new Date(t); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };

// The host a project on this machine's own disk has (a WSL project's is "wsl").
const LOCAL_HOST = process.platform === "win32" ? "windows" : process.platform === "darwin" ? "macos" : "linux";

// The projects the slate handed over, from slate.listProjects(): streamer
// mode's hidden ones are already gone. Without them, workspace.json's.
function projectList(input) {
  if (!Array.isArray(input?.projects)) return fileProjects();
  return input.projects.map((p) => ({
    // The nickname you gave it in Starling, else the folder's name.
    id: p.id, name: p.nickname || p.name, path: p.path, host: p.host ?? LOCAL_HOST, lastOpenedAt: p.lastOpenedAt ?? 0,
  }));
}

// While streamer mode hides projects (listProjects' `hidden`), a project the
// list doesn't name may be a hidden one rather than a closed one, so the
// archive's sessions of it stay out too.
function hiddenFilter(input, projects) {
  // Reading the files: the projects streamer mode hides, by its own setting.
  if (!Array.isArray(input?.projects)) { const ids = streamerHidden(); return (projectId) => ids.has(projectId); }
  if (!input?.hidden) return () => false;
  const shown = new Set(projects.map((p) => p.id));
  return (projectId) => !shown.has(projectId);
}

// What the start-agent dialog offers for one project: its branches (most
// recently committed first) and its worktrees. Projects on this machine only;
// a WSL project's git lives inside the distro.
const git = (cwd, args) => new Promise((resolve) =>
  execFile("git", args, { cwd, windowsHide: true, timeout: 8000, maxBuffer: 4 << 20 }, (err, out) => resolve(err ? null : String(out))));

async function options(input = {}) {
  const p = projectList(input).find((x) => x.id === input.projectId);
  if (!p) throw Object.assign(new Error("no such project"), { code: "unknown-project" });
  if (p.host !== LOCAL_HOST || !existsSync(p.path)) return { branches: [], current: null, worktrees: [{ path: p.path, branch: null, main: true }] };
  const [refs, current, wts] = await Promise.all([
    git(p.path, ["for-each-ref", "--sort=-committerdate", "--count=60", "--format=%(refname:short)", "refs/heads"]),
    git(p.path, ["branch", "--show-current"]),
    git(p.path, ["worktree", "list", "--porcelain"]),
  ]);
  const worktrees = [];
  for (const block of String(wts ?? "").split(/\r?\n\r?\n/)) {
    const path = block.match(/^worktree (.+)$/m)?.[1];
    if (!path) continue;
    worktrees.push({ path: process.platform === "win32" ? path.replace(/\//g, "\\") : path, branch: block.match(/^branch refs\/heads\/(.+)$/m)?.[1] ?? null, main: !worktrees.length });
  }
  const cur = String(current ?? "").trim() || null;
  // The checked-out branch first, as "current"; then the rest by recency.
  const branches = String(refs ?? "").split(/\r?\n/).filter((b) => b && b !== cur);
  if (cur) branches.unshift(cur);
  return { branches, current: cur, worktrees: worktrees.length ? worktrees : [{ path: p.path, branch: cur, main: true }] };
}

// ── The archive: what each session was, after CodeForge forgets it ──────
// One row per session, rewritten only when what we'd show for it changes.

let archive = null; // { seen: Map id → json, put } once the hello names a dataDir

async function openArchive(dir) {
  try {
    const { DatabaseSync } = await import("node:sqlite");
    mkdirSync(dir, { recursive: true });
    const db = new DatabaseSync(join(dir, "sessions.sqlite"));
    db.exec("create table if not exists sessions (id text primary key, at integer not null, json text not null)");
    const seen = new Map(db.prepare("select id, json from sessions").all().map((r) => [r.id, r.json]));
    const put = db.prepare("insert into sessions (id, at, json) values (?, ?, ?) on conflict(id) do update set at = excluded.at, json = excluded.json");
    archive = { seen, put };
  } catch (e) {
    console.error("archive:", e.message);
  }
}
const recall = (id) => { const j = archive?.seen.get(id); return j ? JSON.parse(j) : null; };

// Keep what a card needs. A reply mid-turn is half-written, so a working
// session keeps the last finished one.
function remember(s) {
  if (!archive) return;
  const prev = recall(s.id);
  const keep = {
    id: s.id, projectId: s.projectId, project: s.project, name: s.name, harness: s.harness, branch: s.branch,
    createdAt: s.createdAt ?? prev?.createdAt ?? null,
    lastUserInputAt: Math.max(s.lastUserInputAt ?? 0, prev?.lastUserInputAt ?? 0) || null,
    summary: s.summary ?? prev?.summary ?? null,
    reply: (s.state === "working" ? prev?.reply : s.reply) ?? prev?.reply ?? null,
  };
  const json = JSON.stringify(keep);
  if (json === archive.seen.get(s.id)) return;
  try { archive.put.run(s.id, Date.now(), json); archive.seen.set(s.id, json); }
  catch (e) { console.error("remember:", e.message); }
}

// Everything Starling still remembers, so the archive starts out full. Once,
// from the first history the slate hands over.
let seeded = false;
async function seedArchive(input) {
  if (!archive || seeded) return;
  seeded = true;
  const projectBy = new Map(projectList(input).map((p) => [p.id, p]));
  const fresh = historyRows(input).filter((s) => !archive.seen.has(s.sessionId));
  const sums = await summaries(fresh.map((s) => s.sessionId));
  for (const s of fresh) remember({ ...describe(s, projectBy), lastUserInputAt: s.lastUserInputAt ?? null, state: "replied", summary: sums[s.sessionId] ?? null, reply: null });
}

// Starling's history as the slate handed it over (slate.listHistory()), one
// row per conversation: a session opened both as a visual session and in a
// terminal has two rows. Prefer the visual one.
function historyRows(input) {
  const rows = new Map();
  for (const s of Array.isArray(input?.history) ? input.history : fileHistory()) {
    if (!s.sessionId) continue;
    const had = rows.get(s.sessionId);
    if (!had || (s.presentation === "visual" && had.presentation !== "visual")) rows.set(s.sessionId, { ...s, name: s.name || had?.name });
  }
  return [...rows.values()];
}

// The sessions you messaged on `day`, plus any in `ids`: the slate keeps each
// day's list, and a session on an earlier day may have been messaged since.
// A past day the slate has a list for is looked up by id alone: reading every
// transcript CodeForge knows to find that day's would be slow and adds nothing.
async function today(input = {}) {
  let { day, ids } = input;
  day ??= localDay();
  await seedArchive(input).catch((e) => console.error("seed:", e.message));
  const from = startOfDay(day), to = from + 86_400_000;
  const want = new Set(ids ?? []);
  const byDate = !(day < localDay() && want.size);
  // Nothing on disk says which sessions have an open panel: fleet_sessions.json
  // is the fleet's restore record, written on roster changes and kept for
  // parked sessions too. So there's no "closed" state; openSession focuses a
  // running session or resumes one that isn't.
  const projects = projectList(input);
  const projectBy = new Map(projects.map((p) => [p.id, p]));
  const hidden = hiddenFilter(input, projects);

  const all = historyRows(input);
  const known = new Set(all.map((s) => s.sessionId));
  // lastUserInputAt is only a first cut (see live()); the transcript decides.
  // A session you started today and haven't messaged yet counts too: it has
  // no prompt at all, and its first activity is today.
  const at = (v) => Number(v) || 0;
  const touched = all.filter((s) => want.has(s.sessionId) || (byDate && Math.max(at(s.lastUserInputAt), at(s.lastActivityAt)) >= from))
    .map((s) => ({ s, lv: live(s.harness, s.sessionId) }))
    .map((x) => ({ ...x, prompted: x.lv?.prompted ?? (at(x.s.lastUserInputAt) || null) }))
    .filter((x) => want.has(x.s.sessionId) || (x.prompted ? x.prompted >= from && x.prompted < to : at(x.s.lastActivityAt) >= from && at(x.s.lastActivityAt) < to));

  const sums = await summaries(touched.map((x) => x.s.sessionId));
  const sessions = touched.map(({ s, lv, prompted }) => {
    const was = recall(s.sessionId);
    return {
      ...describe(s, projectBy),
      // The file's rows carry it only in their id's tail.
      createdAt: s.createdAt ?? (Number(String(s.id ?? "").split("-").pop()) || null),
      // Unmessaged: sorts as of when it started.
      lastUserInputAt: prompted ?? (Number(s.lastActivityAt) || null),
      state: lv?.state ?? "replied",
      since: lv?.since ?? s.lastActivityAt ?? null,
      // A transcript past its 30 days has no reply to read; the archive does.
      summary: sums[s.sessionId] ?? was?.summary ?? null,
      reply: lv?.reply ?? was?.reply ?? null,
    };
  });
  for (const s of sessions) remember(s);
  // On the list, but gone from Starling's history: as the archive last saw it.
  for (const id of want) {
    if (known.has(id)) continue;
    const a = recall(id);
    if (a && !hidden(a.projectId)) sessions.push({ ...a, project: projectBy.get(a.projectId)?.name ?? a.project, state: "replied", since: null, archived: true });
  }
  return { day, now: Date.now(), sessions, projects };
}

// What a history row says about its session, before the transcript is read.
function describe(s, projectBy) {
  const folder = String(s.cwd ?? "").split(/[\\/]/).filter(Boolean).pop() ?? "";
  return {
    id: s.sessionId,
    projectId: s.projectId,
    project: projectBy.get(s.projectId)?.name ?? folder,
    name: s.name || "Untitled session",
    harness: s.harness,
    // CodeForge records the folder name as the "branch" of a non-repo or
    // main-checkout session; only a real feature branch is worth showing.
    branch: s.branch && !["main", "master"].includes(s.branch) && s.branch.toLowerCase() !== folder.toLowerCase() ? s.branch : null,
  };
}

// Every session in the history, most recently used first, for linking a
// to-do to one that already exists. No transcripts are read, so the order
// is lastUserInputAt's, which a restore at startup can bump.
// Older ones come from the archive; the newest thousand is plenty to pick from.
async function recent(input = {}) {
  const projects = projectList(input);
  const projectBy = new Map(projects.map((p) => [p.id, p]));
  const hidden = hiddenFilter(input, projects);
  const list = historyRows(input).map((s) => ({ ...describe(s, projectBy), lastUserInputAt: s.lastUserInputAt ?? null }));
  const have = new Set(list.map((s) => s.id));
  for (const [id] of archive?.seen ?? []) {
    if (have.has(id)) continue;
    const { id: _, projectId, project, name, harness, branch, lastUserInputAt } = recall(id);
    if (hidden(projectId)) continue;
    list.push({ id, projectId, project: projectBy.get(projectId)?.name ?? project, name, harness, branch, lastUserInputAt });
  }
  return list.sort((a, b) => (b.lastUserInputAt ?? 0) - (a.lastUserInputAt ?? 0)).slice(0, 1000);
}

// Which session has the focus, and when anything changed, come from the
// bridge too (listSessions' `focused`, slate:sessions, slate:history,
// slate:projects): the slate asks again then, so the helper watches nothing,
// unless an older Starling's slate asks it to.
const ops = {
  today,
  recent,
  options,
  models,
  watch: async () => { startWatching(); return true; },
  focused: async () => ({ sessionId: focusedSession() }),
};

// ── Reading Starling's files ────────────────────────────────────────────
// When the slate can't get Starling's lists (a Starling before slate API 13,
// or a slate open on a phone, whose bridge doesn't carry them), it hands over
// nothing and the helper reads Starling's own files, as it always has. While
// streamer mode is on, the projects it hides are left out here too, with
// their sessions.

function streamerHidden() {
  const st = readJson(join(CF, "settings.json"), {});
  return new Set(st.streamerMode === true && Array.isArray(st.streamerHiddenProjects) ? st.streamerHiddenProjects : []);
}
function fileProjects() {
  const ws = readJson(join(CF, "workspace.json"), {});
  const recent = new Map((ws.recentProjects ?? []).map((r) => [String(r.path).toLowerCase(), r.lastOpenedAt ?? 0]));
  const hidden = streamerHidden();
  return (ws.projects ?? []).filter((p) => !hidden.has(p.id)).map((p) => ({
    id: p.id, name: (typeof p.nickname === "string" && p.nickname.trim()) || p.name, path: p.path, host: p.host ?? LOCAL_HOST,
    lastOpenedAt: p.lastOpenedAt ?? recent.get(String(p.path).toLowerCase()) ?? 0,
  }));
}
function fileHistory() {
  const hidden = streamerHidden();
  return (readJson(join(CF, "agent_history.json"), { sessions: [] }).sessions ?? []).filter((s) => !hidden.has(s.projectId));
}

// The session you're in: the agent tab active in the active project's
// focused pane. Starling saves the project's layout.json half a second after
// the focus moves. Anything else focused (this slate, an editor) is null, and
// the slate keeps what it had.
function focusedSession() {
  const ws = readJson(join(CF, "workspace.json"), {});
  if (!ws.activeProjectId || streamerHidden().has(ws.activeProjectId)) return null;
  const dock = readJson(join(CF, "projects", ws.activeProjectId, "layout.json"), {}).dockview;
  const leaves = [];
  const walk = (n) => { if (!n) return; if (n.type === "leaf") leaves.push(n.data); else for (const c of n.data ?? []) walk(c); };
  walk(dock?.grid?.root);
  // A floating or popped-out pane can have the focus too.
  for (const g of [...(dock?.floatingGroups ?? []), ...(dock?.popoutGroups ?? [])]) leaves.push(g?.data);
  const view = leaves.find((g) => g?.id === dock?.activeGroup)?.activeView;
  const id = dock?.panels?.[view]?.params?.sessionId;
  return typeof id === "string" ? id : null;
}

// No polling. Starling rewrites agent_history.json when you send a session a
// message, start one or rename one, and the watch below hears it.
let lastSig = "";
async function checkForChanges() {
  try {
    const snap = await today();
    const sig = JSON.stringify(snap.sessions.map((s) => [s.id, s.name, s.state, s.since, s.summary, s.reply, s.branch]));
    if (sig !== lastSig) { lastSig = sig; emit("changed", { day: snap.day }); }
  } catch (e) { console.error("check:", e.message); }
}
let debounce = null;
const soon = () => { clearTimeout(debounce); debounce = setTimeout(checkForChanges, 400); };

// Null counts as a change: leaving a session for this slate and coming back
// to it reports it again, so the mark goes back to its card.
let lastFocus = null;
function checkFocus() {
  try {
    const id = focusedSession();
    if (id !== lastFocus) { lastFocus = id; if (id) emit("focus", { sessionId: id }); }
  } catch (e) { console.error("focus:", e.message); }
}

let watching = false;
function startWatching() {
  if (watching) return;
  watching = true;
  try {
    watch(CF, (_, f) => {
      if (f && /^(agent_history|workspace|settings)\.json$/.test(f)) soon();
      if (f === "workspace.json") checkFocus();
    }).on("error", (e) => console.error("watch:", e.message));
  } catch (e) { console.error("watch:", e.message); }
  // Each project's layout.json, for which session has the focus.
  try {
    watch(join(CF, "projects"), { recursive: true }, (_, f) => { if (f && /layout\.json$/.test(f)) checkFocus(); })
      .on("error", (e) => console.error("watch projects:", e.message));
  } catch (e) { console.error("watch projects:", e.message); }
  void checkForChanges();
  checkFocus();
}

// ── Protocol ────────────────────────────────────────────────────────────

const inFlight = new Map();
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");
const emit = (name, data) => send({ t: "event", name, data });

async function handle(message) {
  if (message.t === "hello") {
    // The slate lives at <data>/slates/<name> (or a profile's); CodeForge's
    // files sit two levels up.
    const dir = message.context?.slate?.dir;
    if (dir && existsSync(join(dirname(dirname(dir)), "settings.json"))) CF = dirname(dirname(dir));
    const dataDir = message.context?.slate?.dataDir;
    if (dataDir) await openArchive(dataDir);
    send({ t: "ready", ops: Object.keys(ops) });
    return;
  }
  if (message.t === "cancel") { inFlight.get(message.id)?.abort(); return; }
  if (message.t !== "call") return;
  const op = ops[message.op];
  if (!op) { send({ t: "error", id: message.id, code: "unknown-op", message: message.op }); return; }
  const controller = new AbortController();
  inFlight.set(message.id, controller);
  try {
    send({ t: "result", id: message.id, value: await op(message.input ?? {}, { signal: controller.signal }) });
  } catch (e) {
    send({ t: "error", id: message.id, code: e?.code ?? "failed", message: String(e?.message ?? e) });
  } finally {
    inFlight.delete(message.id);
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
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { console.error("bad protocol line:", line.slice(0, 200)); continue; }
    void handle(message);
  }
});
process.stdin.on("end", () => process.exit(0));

// `node backend.mjs --dump input.json` prints one snapshot, for testing.
// input.json is what the slate sends: { day?, ids?, history, projects, hidden? },
// with history and projects as slate.listHistory() and listProjects() give them.
// Without history and projects (as an older Starling's slate sends it), the
// helper reads Starling's files.
if (process.argv[2] === "--dump") {
  today(readJson(process.argv[3], {})).then((v) => { console.error(JSON.stringify(v, null, 2)); process.exit(0); });
}
