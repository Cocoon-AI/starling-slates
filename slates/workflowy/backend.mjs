// backend.mjs — every request to workflowy.com is made here.
//
// The API key is the sidebar tab's "secret" setting, which Starling keeps in
// the OS credential store. The page never sees it: it passes its tab id with
// every call, and this program asks the host for the key ({"t":"secret"})
// when it needs it. Nothing here writes it to disk, logs it or returns it.
// Protocol: the slate guide's `packages` topic, "Secret tab settings".
//
// The outline lives here, in memory. The slate asks for what it shows and
// sends edits as ops; this side applies each op to its copy at once (so the
// next read agrees with the screen) and replays them against the API one at
// a time, in order.
//
// Two facts about the API shape the write path:
//   - A bullet can only be placed at the "top" or "bottom" of its parent, so
//     putting one anywhere else takes one move per sibling on the shorter
//     side (`place`).
//   - The full export is ~15 MB for a large account and takes seconds, so the
//     first screen comes from per-parent listings and the export fills in
//     behind it (child counts, search).

import { readFileSync, watch } from "node:fs";
import { basename, dirname, join } from "node:path";

const API = "https://workflowy.com/api/v1";
const TIMEOUT_MS = 30_000;
const EXPORT_TIMEOUT_MS = 180_000;
const ROOT = "None";
const VIEW_BUDGET = 700_000; // bytes of records per reply, under the 1 MiB line cap

let context = null;
let currentTab = null;  // the sidebar tab the latest call came from
// One Workflowy tab at a time: the outline here is one account's, so a second
// tab is refused ("other-tab") until it takes over with useTab({ takeover }).
let ownerTab = null;
let lastKey = null;     // the key the model was loaded with, to spot a new one

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

function send(message) {
  process.stdout.write(JSON.stringify(message) + "\n");
}

function emit(name, data) {
  send({ t: "event", name, data });
}

// ---- the key ------------------------------------------------------------

let secretSeq = 0;
const secretWaits = new Map();

// Ask the host for a secret tab setting. Its "not set" is our "no-key".
function secret(tab, key) {
  if (!tab) return Promise.reject(fail("no-tab", "Workflowy reads its key from a sidebar tab's settings"));
  const id = ++secretSeq;
  send({ t: "secret", id, tab, key });
  return new Promise((resolve, reject) => secretWaits.set(id, { resolve, reject }));
}

function onSecret(message) {
  const wait = secretWaits.get(message.id);
  secretWaits.delete(message.id);
  if (!wait) return;
  if (!message.error) return wait.resolve(String(message.value ?? "").trim());
  const code = message.error.code === "not-set" ? "no-key" : message.error.code;
  wait.reject(fail(code, message.error.message ?? code));
}

// One request to the host per tab, shared by every API call: the host
// refuses more than four secret requests at once ("busy"), and a refresh
// makes six calls in parallel. Dropped on a settings change (useTab) and
// when Workflowy rejects it, so a replaced or cleared key is asked for again.
let keyPromise = null;
let keyTab = null;
function apiKey() {
  if (!keyPromise || keyTab !== currentTab) {
    keyTab = currentTab;
    const p = (keyPromise = secret(currentTab, "apiKey"));
    p.catch(() => { if (keyPromise === p) keyPromise = null; });
  }
  return keyPromise;
}
const forgetKey = () => { keyPromise = null; };

// ---- streamer mode ------------------------------------------------------
//
// While Starling's Streamer mode is on, the names of the projects it hides
// (their name, nickname and folder name) are masked in everything this
// program hands the page, so they never reach the screen. Starling keeps no
// slate verb for this on purpose (the page is never told which projects are
// hidden), so this program reads the app's own settings.json and
// workspace.json, as the slate guide says a helper may. The model keeps the
// real text; a masked bullet comes to the page read-only, and an edit
// carrying the mask is refused, so masking can never be written back.

const MASK = "▒▒▒▒";
let streamer = { on: false, count: 0, pattern: null, sig: "" };

// The profile's data folder: a user slate lives in its `slates/<name>/`.
const appDir = () => (context?.slate?.dir ? dirname(dirname(context.slate.dir)) : null);

function readJson(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); } catch { return null; }
}

// "acme-app" also matches "acme app", "acme_app" and "AcmeApp".
const namePattern = (name) =>
  name.split(/[-_\s]+/).filter(Boolean).map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("[-_\\s]?");

// True when what is hidden changed.
function loadStreamer() {
  const dir = appDir();
  if (!dir) return false;
  const settings = readJson(join(dir, "settings.json")) ?? {};
  const on = settings.streamerMode === true;
  const ids = new Set(Array.isArray(settings.streamerHiddenProjects) ? settings.streamerHiddenProjects : []);
  const names = new Set();
  if (on && ids.size) {
    for (const p of readJson(join(dir, "workspace.json"))?.projects ?? []) {
      if (!ids.has(p.id)) continue;
      const folder = typeof p.path === "string" ? basename(p.path.replace(/[\\/]+$/, "")) : null;
      for (const n of [p.name, p.nickname, folder]) {
        if (typeof n === "string" && n.trim().length >= 3) names.add(n.trim().toLowerCase());
      }
    }
  }
  const list = [...names].sort((a, b) => b.length - a.length);
  const sig = `${on}|${list.join("\u0000")}`;
  if (sig === streamer.sig) return false;
  streamer = {
    on,
    sig,
    count: ids.size,
    pattern: list.length
      ? new RegExp(`(?<![\\p{L}\\p{N}])(?:${list.map(namePattern).join("|")})(?:['’]?s)?(?![\\p{L}\\p{N}])`, "giu")
      : null,
  };
  return true;
}

const maskText = (s) => (streamer.pattern && s ? String(s).replace(streamer.pattern, MASK) : s);

// The app rewrites both files through a rename, so watch the folder.
function watchStreamer() {
  loadStreamer();
  const dir = appDir();
  if (!dir) return;
  let timer = 0;
  try {
    watch(dir, (_event, file) => {
      if (file && file !== "settings.json" && file !== "workspace.json") return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        if (loadStreamer()) emit("streamer", { on: streamer.on, count: streamer.count, masking: !!streamer.pattern });
      }, 300);
    }).on("error", () => {});
  } catch {
    // No watcher: status() re-reads, so a reload still catches up.
  }
}

// ---- the API ------------------------------------------------------------

// ---- the rate limit -----------------------------------------------------
//
// Workflowy documents one limit: the export, once a minute. Everything else
// is undocumented; users measure about 60 requests a minute shared by every
// endpoint, answered with a 429 and a body like {"retry_after": 31}. So all
// requests share one budget a little under that, a 429 pauses everything for
// as long as it says and the same request is sent again (a 429 is a request
// Workflowy did not carry out), and the export waits out its own minute.

const RATE_MAX = 50;
const RATE_WINDOW_MS = 60_000;
const EXPORT_GAP_MS = 61_000;
const sentAt = [];
let pausedUntil = 0;
let lastExportAt = 0;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function budgetLeft(now = Date.now()) {
  while (sentAt.length && now - sentAt[0] >= RATE_WINDOW_MS) sentAt.shift();
  return now < pausedUntil ? 0 : RATE_MAX - sentAt.length;
}

async function slot(isExport) {
  for (;;) {
    const now = Date.now();
    budgetLeft(now);
    const wait = Math.max(
      pausedUntil - now,
      sentAt.length >= RATE_MAX ? sentAt[0] + RATE_WINDOW_MS - now : 0,
      isExport ? lastExportAt + EXPORT_GAP_MS - now : 0,
    );
    if (wait <= 0) {
      sentAt.push(now);
      if (isExport) lastExportAt = now;
      return;
    }
    await sleep(Math.min(wait, 5_000));
  }
}

function retryAfterMs(res, text) {
  let secs = Number(res.headers.get("retry-after"));
  try { secs = Number(JSON.parse(text).retry_after) || secs; } catch {}
  return Math.min(Math.max(Number.isFinite(secs) && secs > 0 ? secs : 30, 1), 120) * 1000;
}

async function wf(path, { method = "GET", body, key, signal, timeout = TIMEOUT_MS } = {}) {
  const isExport = path.startsWith("/nodes-export");
  for (let attempt = 0; ; attempt++) {
    await slot(isExport);
    const deadline = AbortSignal.timeout(timeout);
    let res;
    try {
      res = await fetch(API + path, {
        method,
        headers: {
          Authorization: `Bearer ${key ?? (await apiKey())}`,
          ...(body ? { "Content-Type": "application/json" } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
        signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
      });
    } catch (e) {
      if (e.code) throw e;   // ours: no key, a host refusal
      if (signal?.aborted) throw fail("cancelled", "Cancelled");
      throw fail(deadline.aborted ? "timeout" : "offline", `Couldn't reach workflowy.com (${e.cause?.code ?? e.name ?? e.message})`);
    }
    const text = await res.text();
    if (res.status === 429) {
      pausedUntil = Math.max(pausedUntil, Date.now() + retryAfterMs(res, text));
      emit("rate", { until: pausedUntil });
      if (attempt < 2) continue;
    }
    if (!res.ok) {
      if ((res.status === 401 || res.status === 403) && !key) forgetKey();
      const code =
        res.status === 401 || res.status === 403 ? "bad-key"
        : res.status === 404 ? "not-found"
        : res.status === 429 ? "rate-limited"
        : `http-${res.status}`;
      throw fail(code, `Workflowy ${method} ${path.split("?")[0]} → ${res.status} ${text.slice(0, 200)}`.trim());
    }
    return text ? JSON.parse(text) : {};
  }
}

// ---- the model ----------------------------------------------------------
//
// Every id on this side and the slate's is a LOCAL id: the server's id for
// anything loaded from Workflowy, or a "t…" id the slate minted for a bullet
// it created. `real()` translates at the API boundary. Ids never change, so
// undo records and queued edits stay valid across a create round-trip, and
// a deleted bullet restored by undo keeps its id while getting a new one on
// the server.

const nodes = new Map();    // id -> { id, name, note, completed, layout, parent }
const kidsO = new Map();    // parent -> ids, with every queued op applied
const kidsS = new Map();    // parent -> ids, as the server has them
const parentS = new Map();  // id -> parent, as the server has it
const toReal = new Map();
const toLocal = new Map();
const keyIds = new Map();   // target key ("inbox") -> node id, once learned
const trash = new Set();    // roots this program deleted, kept for undo
let full = false;
let exportState = "idle";
let loadedAt = 0;

const real = (id) => (id === ROOT ? "None" : toReal.get(id) ?? id);
const local = (serverId) => toLocal.get(serverId) ?? serverId;
const canon = (p) => keyIds.get(p) ?? p;
const nodePath = (id) => `/nodes/${encodeURIComponent(real(id))}`;
const byPriority = (a, b) => a.priority - b.priority;

function bind(id, serverId) {
  if (id !== serverId) toReal.set(id, serverId);
  toLocal.set(serverId, id);
}

function ingest(n) {
  const id = local(n.id);
  const parent = n.parent_id ? local(n.parent_id) : ROOT;
  if (!nodes.has(id)) {
    nodes.set(id, {
      id,
      name: n.name ?? "",
      note: n.note ?? "",
      completed: !!n.completed,
      layout: n.data?.layoutMode ?? "bullets",
      parent,
    });
  }
  if (!parentS.has(id)) parentS.set(id, parent);
  return id;
}

function record(id) {
  const n = nodes.get(id);
  if (!n) return null;
  const r = { ...n, kids: kidsO.get(id) ?? null };
  if (streamer.pattern) {
    const name = maskText(n.name);
    const note = maskText(n.note);
    if (name !== n.name || note !== n.note) Object.assign(r, { name, note, masked: true });
  }
  return r;
}

async function pool(items, n, fn) {
  const out = [];
  let i = 0;
  await Promise.all(
    Array.from({ length: Math.min(n, items.length) }, async () => {
      while (i < items.length) {
        const k = i++;
        out[k] = await fn(items[k]);
      }
    }),
  );
  return out;
}

const inflight = new Map();

async function fetchKids(p) {
  let list;
  try {
    ({ nodes: list } = await wf(`/nodes?parent_id=${encodeURIComponent(real(p))}`));
  } catch (e) {
    // A calendar key for a day nobody has written in yet. Creating under
    // the key makes the day, so an empty list is the honest answer.
    if (e.code !== "not-found" || nodes.has(p) || p === ROOT) throw e;
    list = [];
  }
  list.sort(byPriority);
  let at = p;
  // A target key ("inbox", a shortcut): its children name the real node.
  if (list.length && p !== ROOT && !nodes.has(p)) {
    at = local(list[0].parent_id);
    keyIds.set(p, at);
    if (kidsO.has(at)) return at;
  }
  const ids = list.map(ingest);
  if (!kidsS.has(at)) kidsS.set(at, ids);
  if (!kidsO.has(at)) kidsO.set(at, [...ids]);
  return at;
}

function ensureKids(p) {
  p = canon(p);
  if (kidsO.has(p)) return Promise.resolve(p);
  if (!inflight.has(p)) inflight.set(p, fetchKids(p).finally(() => inflight.delete(p)));
  return inflight.get(p);
}

async function ensureSubtree(id) {
  let frontier = [id];
  while (frontier.length) {
    await pool(frontier, 8, ensureKids);
    frontier = frontier.flatMap((p) => kidsO.get(canon(p)) ?? []);
  }
}

// Bullets asked for by id, loaded if we don't hold them yet. An id Workflowy
// no longer has comes back in the returned list rather than failing the call.
async function ensureNodes(ids) {
  const missing = [];
  await pool(ids.filter((id) => !nodes.has(id)), 8, async (id) => {
    try {
      ingest((await wf(nodePath(id))).node);
    } catch (e) {
      if (e.code !== "not-found") throw e;
      missing.push(id);
    }
  });
  return missing;
}

function descendants(id) {
  let count = 0;
  const stack = [...(kidsO.get(id) ?? [])];
  while (stack.length) {
    count++;
    stack.push(...(kidsO.get(stack.pop()) ?? []));
  }
  return count;
}

// ---- the export -----------------------------------------------------------

let exportPromise = null;
let exportReplaces = false;
let opsSeq = 0;   // ops ever enqueued: a read that spans a change can tell

// A replacing export asked for while a filling one is in flight runs after
// it — joining it would return without replacing anything, which is how a
// Reload used to leave stale bullets in place.
function startExport(replace = false) {
  if (exportPromise) {
    if (!replace || exportReplaces) return exportPromise;
    return exportPromise.catch(() => {}).then(() => startExport(true));
  }
  exportReplaces = replace;
  exportPromise = (async () => {
    exportState = "loading";
    emit("model", { state: exportState });
    const seqAtStart = opsSeq;
    try {
      const { nodes: list } = await wf("/nodes-export", { timeout: EXPORT_TIMEOUT_MS });
      // Only replace what we hold if nothing was written while the export
      // was in flight — otherwise the export may predate those writes, and
      // it only fills in what we don't know yet.
      const clean = replace && opsSeq === seqAtStart && idleNow();
      if (clean) {
        const keep = [...trash].flatMap((id) => [id, ...subtreeIds(id)]).map((id) => [id, nodes.get(id), kidsO.get(id)]);
        nodes.clear(); kidsO.clear(); kidsS.clear(); parentS.clear();
        for (const [id, n, kids] of keep) {
          if (n) nodes.set(id, n);
          if (kids) kidsO.set(id, kids);
        }
      }
      const byParent = new Map();
      for (const n of list) {
        const id = ingest(n);
        const p = parentS.get(id);
        if (!byParent.has(p)) byParent.set(p, []);
        byParent.get(p).push(n);
      }
      for (const [p, arr] of byParent) {
        arr.sort(byPriority);
        const ids = arr.map((n) => local(n.id));
        if (!kidsS.has(p)) kidsS.set(p, ids);
        if (!kidsO.has(p)) kidsO.set(p, [...ids]);
      }
      for (const n of list) {
        const id = local(n.id);
        if (!kidsS.has(id)) kidsS.set(id, []);
        if (!kidsO.has(id)) kidsO.set(id, []);
      }
      full = true;
      exportState = "ready";
      loadedAt = Date.now();
      emit("model", { state: exportState, nodes: list.length, replaced: clean });
      return { nodes: list.length, replaced: clean };
    } catch (e) {
      exportState = "failed";
      emit("model", { state: exportState, code: e.code, message: String(e.message) });
      if (e.code === "rate-limited") setTimeout(() => startExport(replace).catch(() => {}), 65_000);
      throw e;
    } finally {
      exportPromise = null;
    }
  })();
  return exportPromise;
}

// A new key may be a different account: nothing we hold carries over.
function resetModel() {
  for (const m of [nodes, kidsO, kidsS, parentS, toReal, toLocal, keyIds]) m.clear();
  trash.clear();
  full = false;
  exportState = "idle";
}

function subtreeIds(id) {
  const out = [];
  const stack = [...(kidsO.get(id) ?? [])];
  while (stack.length) {
    const c = stack.pop();
    out.push(c);
    stack.push(...(kidsO.get(c) ?? []));
  }
  return out;
}

// ---- writes -----------------------------------------------------------------

const queue = [];
let running = false;
let failure = null;
const idleWaiters = [];

const idleNow = () => !running && queue.length === 0;

function idle() {
  return idleNow() ? Promise.resolve() : new Promise((r) => idleWaiters.push(r));
}

function insert(list, index, id) {
  list.splice(Math.max(0, Math.min(index, list.length)), 0, id);
}

function remove(list, id) {
  const i = list.indexOf(id);
  if (i >= 0) list.splice(i, 1);
}

function listO(p) {
  if (!kidsO.has(p)) kidsO.set(p, []);
  return kidsO.get(p);
}

// The same op, applied the same way on the slate's side.
function applyO(op) {
  const n = nodes.get(op.id);
  if (!n && op.t !== "create") throw fail("unknown-node", `No bullet ${op.id} here`);
  switch (op.t) {
    case "create":
      nodes.set(op.id, {
        id: op.id, name: op.name ?? "", note: op.note ?? "",
        completed: !!op.completed, layout: op.layout ?? "bullets", parent: op.parent,
      });
      kidsO.set(op.id, []);
      insert(listO(op.parent), op.index, op.id);
      break;
    case "edit":
      Object.assign(n, op.fields);
      break;
    case "layout":
      n.layout = op.layout;
      break;
    case "complete":
      n.completed = op.completed;
      break;
    case "move":
      remove(listO(n.parent), op.id);
      insert(listO(op.parent), op.index, op.id);
      n.parent = op.parent;
      break;
    case "delete":
      remove(listO(n.parent), op.id);
      break;
    case "restore":
      insert(listO(op.parent), op.index, op.id);
      n.parent = op.parent;
      break;
    default:
      throw fail("bad-op", `Unknown op ${op.t}`);
  }
}

async function serverKids(p) {
  if (!kidsS.has(canon(p))) await ensureKids(p);
  return kidsS.get(canon(p)) ?? [];
}

const update = (id, fields) => wf(nodePath(id), { method: "POST", body: fields });
const setDone = (id, done) => wf(`${nodePath(id)}/${done ? "complete" : "uncomplete"}`, { method: "POST" });
const moveTo = (id, parent, position) =>
  wf(`${nodePath(id)}/move`, { method: "POST", body: { parent_id: real(parent), position } });

// Put `id` where `order` says, using only top/bottom: move (or create) it at
// the nearer end, then move every sibling between it and that end past it.
async function place(parent, order, id, create) {
  const k = order.indexOf(id);
  const top = k <= order.length - 1 - k;
  const position = top ? "top" : "bottom";
  if (create) {
    const { item_id } = await wf("/nodes", {
      method: "POST",
      body: { parent_id: real(parent), name: "", position },
    });
    bind(id, item_id);
  } else {
    await moveTo(id, parent, position);
  }
  for (const other of top ? order.slice(0, k).reverse() : order.slice(k + 1)) {
    await moveTo(other, parent, position);
  }
  kidsS.set(canon(parent), order);
  parentS.set(id, canon(parent));
}

// Names go in by update, never create: create parses Markdown, update doesn't.
async function fill(id, n) {
  const fields = {};
  if (n.name) fields.name = n.name;
  if (n.note) fields.note = n.note;
  if (n.layout && !/^bullets?$/.test(n.layout)) fields.layoutMode = n.layout;
  if (Object.keys(fields).length) await update(id, fields);
  if (n.completed) await setDone(id, true);
}

// From kidsS, the subtree exactly as it was deleted: kidsO may already hold
// moves queued after the restore, which run against the recreated bullets.
async function recreateKids(id) {
  const kids = kidsS.get(id) ?? [];
  for (const c of kids) {
    const { item_id } = await wf("/nodes", {
      method: "POST",
      body: { parent_id: real(id), name: "", position: "bottom" },
    });
    bind(c, item_id);
    parentS.set(c, id);
    await fill(c, nodes.get(c));
  }
  kidsS.set(id, [...kids]);
  for (const c of kids) await recreateKids(c);
}

async function placed(op) {
  const list = (await serverKids(op.parent)).filter((x) => x !== op.id);
  insert(list, op.index, op.id);
  return list;
}

async function perform(op) {
  switch (op.t) {
    case "create":
      await place(op.parent, await placed(op), op.id, true);
      kidsS.set(op.id, []);
      await fill(op.id, { name: op.name, note: op.note, layout: op.layout, completed: op.completed });
      break;
    case "edit":
      await update(op.id, op.fields);
      break;
    case "layout":
      await update(op.id, { layoutMode: op.layout });
      break;
    case "complete":
      await setDone(op.id, op.completed);
      break;
    case "move": {
      const from = parentS.get(op.id);
      if (kidsS.has(from)) kidsS.set(from, kidsS.get(from).filter((x) => x !== op.id));
      await place(op.parent, await placed(op), op.id, false);
      break;
    }
    case "delete": {
      // Undo recreates from what we hold, so hold all of it first.
      await ensureSubtree(op.id);
      await wf(nodePath(op.id), { method: "DELETE" });
      const from = parentS.get(op.id);
      if (kidsS.has(from)) kidsS.set(from, kidsS.get(from).filter((x) => x !== op.id));
      trash.add(op.id);
      break;
    }
    case "restore":
      await place(op.parent, await placed(op), op.id, true);
      await fill(op.id, nodes.get(op.id));
      await recreateKids(op.id);
      trash.delete(op.id);
      break;
  }
}

async function pump() {
  if (running) return;
  running = true;
  while (queue.length && !failure) {
    const op = queue[0];
    op.started = true;
    try {
      await perform(op);
      queue.shift();
    } catch (e) {
      failure = { code: e.code ?? "failed", message: String(e.message ?? e), op: op.t, id: op.id };
      queue.length = 0;
    }
    emit("sync", { pending: queue.length, error: failure });
  }
  running = false;
  if (idleNow()) idleWaiters.splice(0).forEach((r) => r());
}

// ---- markdown, for handing a subtree to an agent --------------------------

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', "#39": "'", nbsp: " " };

function plain(html) {
  return String(html ?? "")
    .replace(/<[^>]+>/g, "")
    .replace(/&(amp|lt|gt|quot|#39|nbsp);/g, (_, e) => ENTITIES[e])
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n)));
}

function inline(html) {
  return plain(
    String(html ?? "")
      .replace(/<a\s[^>]*href="([^"]*)"[^>]*>(.*?)<\/a>/gi, "[$2]($1)")
      .replace(/<\/?b>/gi, "**")
      .replace(/<\/?i>/gi, "*")
      .replace(/<\/?s>/gi, "~~")
      .replace(/<\/?code>/gi, "`"),
  );
}

function toMarkdown(id, depth, out, includeCompleted, budget) {
  const n = nodes.get(id);
  const pad = "  ".repeat(depth);
  const text = inline(n.name);
  const line =
    n.layout === "todo" ? `[${n.completed ? "x" : " "}] ${text}`
    : n.completed ? `${text} (completed)`
    : text;
  out.push(`${pad}- ${line}`);
  for (const l of String(n.note ?? "").split("\n")) if (l.trim()) out.push(`${pad}  ${inline(l)}`);
  for (const c of kidsO.get(id) ?? []) {
    if (out.length >= budget) return;
    if (nodes.get(c).completed && !includeCompleted) continue;
    toMarkdown(c, depth + 1, out, includeCompleted, budget);
  }
}

// ---- the protocol -------------------------------------------------------

const ops = {
  // This program outlives the panel, so a slate opened now may find a copy
  // loaded hours ago: anything older than five minutes is reloaded behind
  // the first screen.
  async status() {
    loadStreamer();
    const hasKey = lastKey !== null;
    if (hasKey && exportState === "idle") startExport().catch(() => {});
    else if (hasKey && full && Date.now() - loadedAt > 5 * 60_000 && idleNow()) startExport(true).catch(() => {});
    return { hasKey, platform: process.platform, full, exportState, streamer: { on: streamer.on, count: streamer.count, masking: !!streamer.pattern } };
  },

  // What is on screen, re-read live: the children of each of `parents` and
  // the bullets in `records` (a page title, the starred folders), written
  // over what we hold. Skipped rather than applied if a change of ours is
  // queued or was made while reading, since the server would not have it yet.
  async sync({ parents = [], records: ids = [] }) {
    if (!idleNow() || failure) return { skipped: true };
    // A refresh is optional; edits are not. Leave them the budget.
    if (budgetLeft() < parents.length + ids.length + 15) return { skipped: true, busy: true };
    const seq = opsSeq;
    const orNull = (e) => { if (e.code === "not-found") return null; throw e; };
    const lists = await pool(parents, 6, (p) =>
      wf(`/nodes?parent_id=${encodeURIComponent(real(p))}`).then((r) => [p, r.nodes], (e) => [p, orNull(e)]));
    const recs = await pool(ids, 6, (id) => wf(nodePath(id)).then((r) => r.node, orNull));
    if (opsSeq !== seq || !idleNow()) return { skipped: true };

    let changed = false;
    const touched = new Set();
    const touchedLists = new Set();
    const take = (n) => {
      const id = local(n.id);
      const cur = nodes.get(id);
      if (!cur) {
        ingest(n);
        changed = true;
      } else {
        const fresh = { name: n.name ?? "", note: n.note ?? "", completed: !!n.completed, layout: n.data?.layoutMode ?? "bullets" };
        for (const [k, v] of Object.entries(fresh)) if (cur[k] !== v) { cur[k] = v; changed = true; }
      }
      touched.add(id);
      return id;
    };
    const missing = [];
    recs.forEach((n, i) => (n ? take(n) : missing.push(ids[i])));
    for (const [asked, list] of lists) {
      if (!list) { missing.push(asked); continue; }
      list.sort(byPriority);
      if (list.length && asked !== ROOT && !nodes.has(asked) && !keyIds.has(asked)) keyIds.set(asked, local(list[0].parent_id));
      const p = canon(asked);
      const kids = list.map(take);
      for (const id of kids) {
        // Moved here from a list we hold: it leaves that one.
        const was = parentS.get(id);
        if (was !== undefined && was !== p) {
          for (const m of [kidsO, kidsS]) {
            const l = m.get(was);
            const at = l ? l.indexOf(id) : -1;
            if (at >= 0) { l.splice(at, 1); touchedLists.add(was); changed = true; }
          }
        }
        parentS.set(id, p);
        nodes.get(id).parent = p;
      }
      if ((kidsO.get(p) ?? []).join() !== kids.join()) changed = true;
      kidsO.set(p, [...kids]);
      kidsS.set(p, [...kids]);
      touchedLists.add(asked);
      touched.add(p);
    }
    if (!changed) return { changed, missing };
    return {
      changed,
      nodes: [...touched].filter((id) => nodes.has(id)).map(record),
      lists: Object.fromEntries([...touchedLists].map((p) => [p, kidsO.get(canon(p)) ?? []])),
      missing,
    };
  },

  // Read the tab's key (fresh: the page calls this when the tab's settings
  // change) and adopt it. A new key is checked against /targets first, so a
  // mistyped one is refused rather than adopted. `replaced` is a different
  // key taking over from one already in use this run, which may be another
  // account; the first key after a start is not, so the page keeps its place.
  async useTab({ tab, takeover = false } = {}) {
    if (ownerTab && tab !== ownerTab && !takeover) {
      throw fail("other-tab", "Workflowy is open in another sidebar tab");
    }
    // Read this tab's key fresh; the tab owns Workflowy only once it has one.
    keyTab = tab ?? null;
    const p = (keyPromise = secret(keyTab, "apiKey"));
    p.catch(() => { if (keyPromise === p) keyPromise = null; });
    const key = await p;
    if (!key) throw fail("no-key", "No Workflowy API key yet");
    ownerTab = currentTab = keyTab;
    if (key === lastKey) return { changed: false, replaced: false };
    await wf("/targets", { key });
    await idle();
    if (key === lastKey) return { changed: false, replaced: false };
    const replaced = lastKey !== null;
    lastKey = key;
    resetModel();
    startExport().catch(() => {});
    return { changed: true, replaced };
  },

  // Bullets by id: the slate's starred folders.
  async records({ ids }) {
    const missing = await ensureNodes(ids);
    return { nodes: ids.filter((id) => nodes.has(id)).map(record), missing };
  },

  // Everything the slate needs to draw `root`: its children, and the
  // children of every expanded one below it, breadth first, within budget.
  // With `roots` instead, the page is those bullets themselves — the
  // slate's Folders page — and expansion starts from them.
  async view({ root = ROOT, roots, expanded = [] }) {
    const open = new Set(expanded);
    const out = [];
    const lists = {};
    let size = 0;
    let r = null;
    let missing = [];
    let frontier;
    if (roots) {
      missing = await ensureNodes(roots);
      const present = roots.filter((id) => nodes.has(id));
      await pool(present, 8, ensureKids);
      for (const id of present) out.push(record(id));
      frontier = present.filter((id) => open.has(id));
    } else {
      r = await ensureKids(root);
      if (nodes.has(r)) out.push(record(r));
      frontier = [r];
    }
    while (frontier.length && size < VIEW_BUDGET) {
      await pool(frontier, 8, ensureKids);
      const next = [];
      for (const p of frontier) {
        lists[p] = kidsO.get(canon(p)) ?? [];
        for (const c of lists[p]) {
          const rec = record(c);
          out.push(rec);
          size += JSON.stringify(rec).length;
          if (open.has(c)) next.push(c);
        }
      }
      frontier = next;
    }
    return { root: r, nodes: out, lists, missing, full, exportState, loadedAt };
  },

  async children({ parents }) {
    const out = [];
    const lists = {};
    const resolved = await pool(parents, 8, ensureKids);
    resolved.forEach((p, i) => {
      lists[parents[i]] = lists[p] = kidsO.get(p) ?? [];
      if (nodes.has(p)) out.push(record(p));
      for (const c of lists[p]) out.push(record(c));
    });
    return { nodes: out, lists };
  },

  // Every term must appear, as in Workflowy. Returns the hits and every
  // bullet on the way down to them from `root` — or, given `roots`, from
  // each of those, the roots themselves included.
  async search({ root = ROOT, roots, query, limit = 300 }) {
    if (!full) throw fail("not-ready", "Search needs the whole outline, which is still loading");
    const terms = String(query ?? "").toLowerCase().split(/\s+/).filter(Boolean);
    if (!terms.length) return { hits: [], nodes: [] };
    const hits = [];
    const shown = new Set();
    const path = [];
    const test = (c) => {
      const n = nodes.get(c);
      if (!n || !terms.every((t) => `${plain(n.name)} ${n.note ?? ""}`.toLowerCase().includes(t))) return false;
      hits.push(c);
      for (const x of path) shown.add(x);
      return hits.length >= limit;
    };
    const walk = (id) => {
      for (const c of kidsO.get(id) ?? []) {
        path.push(c);
        if (test(c) || walk(c)) return true;
        path.pop();
      }
      return false;
    };
    const r = roots ? null : canon(root);
    for (const start of roots ?? [r]) {
      path.length = 0;
      if (roots) {
        if (!nodes.has(start)) continue;
        path.push(start);
        if (test(start)) break;
      }
      if (walk(start)) break;
    }
    let size = 0;
    const out = [];
    for (const id of shown) {
      const rec = record(id);
      size += JSON.stringify(rec).length;
      if (size > VIEW_BUDGET) break;
      out.push(rec);
    }
    return { hits, nodes: out, lists: r ? { [r]: kidsO.get(r) ?? [] } : {}, truncated: hits.length >= limit };
  },

  async enqueue({ ops: batch }) {
    // Never write the mask into Workflowy, whatever the page sent.
    for (const op of batch) {
      const f = op.t === "edit" ? op.fields : op.t === "create" ? op : null;
      if (f && [f.name, f.note].some((v) => typeof v === "string" && v.includes(MASK))) {
        throw fail("masked", "That bullet is hidden by Streamer mode, so it can't be edited here");
      }
    }
    if (failure) throw fail("sync-failed", "An earlier change failed; reload to resync");
    for (const op of batch) {
      applyO(op);
      opsSeq++;
      if (op.t === "edit") {
        const q = queue.find((o) => o.t === "edit" && o.id === op.id && !o.started);
        if (q) { Object.assign(q.fields, op.fields); continue; }
      }
      queue.push({ ...op });
    }
    emit("sync", { pending: queue.length, error: null });
    pump();
    return { pending: queue.length };
  },

  async flush() {
    await idle();
    return { pending: 0, error: failure };
  },

  // Throw away what we hold and load the outline fresh. Waits for pending
  // writes first; clears a sync failure, which is what it is for — only once
  // the fresh copy is in, so nothing is written on top of a stale one.
  async reload() {
    await idle();
    const r = await startExport(true);
    failure = null;
    return r;
  },

  async realId({ id }) {
    await idle();
    return real(id);
  },

  async count({ id }) {
    return full ? descendants(canon(id)) : null;
  },

  async markdown({ id, includeCompleted = false, maxLines = 400 }) {
    await ensureSubtree(id);
    const out = [];
    toMarkdown(id, 0, out, includeCompleted, maxLines);
    // The launcher shows it on screen, so it is masked like the page.
    return { markdown: maskText(out.join("\n")), truncated: out.length >= maxLines, masked: !!streamer.pattern };
  },
};

const inFlight = new Map();

async function handle(message) {
  if (message.t === "hello") {
    context = message.context;
    watchStreamer();
    send({ t: "ready", ops: Object.keys(ops) });
    return;
  }
  if (message.t === "cancel") {
    inFlight.get(message.id)?.abort();
    return;
  }
  if (message.t === "secret") return onSecret(message);
  if (message.t !== "call") return;
  const tab = message.input?.tab ? String(message.input.tab) : null;
  if (tab && ownerTab && tab !== ownerTab && message.op !== "useTab") {
    send({ t: "error", id: message.id, code: "other-tab", message: "Workflowy is open in another sidebar tab" });
    return;
  }
  if (tab && message.op !== "useTab") currentTab = tab;

  const op = ops[message.op];
  if (!op) {
    send({ t: "error", id: message.id, code: "unknown-op", message: message.op });
    return;
  }
  const controller = new AbortController();
  inFlight.set(message.id, controller);
  try {
    const value = await op(message.input ?? {}, { signal: controller.signal });
    send({ t: "result", id: message.id, value });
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
    if (line.trim()) void handle(JSON.parse(line));
  }
});
process.stdin.on("end", () => process.exit(0));
