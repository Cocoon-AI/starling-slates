// Subversion connector for Starling: the `scm` role, protocol 1.
//
// The second connector, and deliberately unlike the first: Subversion does
// not need files opened before they change, so this one is not
// `checkoutRequired`. What it adds instead is `svn:needs-lock`: such a file
// is read-only until locked, and `prepareEdit` "edit" takes the lock. Reads
// work offline (a working copy knows its own changes); only out-of-date and
// other people's locks need the server, and those are read at most once a
// minute. Runs as the user with the user's own svn auth cache; never asks
// for or stores a password.
//
// Ops:
//   detect({ root })               is `root` inside a Subversion working copy?
//   snapshot({ root, scan })       the contract's StatusSnapshot for `root`
//   prepareEdit({ root, op, paths }) op "edit": lock needs-lock files
//   agentContext({ root })         { brief, env }
// Panel reads: panelState, panelDiff, panelRevision. No panel writes.
//
// stdout is the protocol; log with console.error.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// ── svn ────────────────────────────────────────────────────────────────────

const FAILS = [
  ["no-workspace", /E155007|E155010|is not a working copy/i],
  ["unreachable", /E170013|E731001|E670002|E175002|E120108|E000111|Unable to connect|could not connect|timed out/i],
  ["auth", /E170001|E215004|Authentication failed|No more credentials|authorization failed/i],
];

function classify(r) {
  if (r.missing) return { code: "tool-missing", message: "svn is not installed or not on PATH" };
  if (r.timedOut) return { code: "unreachable", message: `svn ${r.cmd}: no answer in ${r.ms} ms` };
  if (r.status === 0) return null;
  const text = r.err || r.out;
  for (const [code, re] of FAILS) {
    if (re.test(text)) return { code, message: `svn ${r.cmd}: ${text.trim().split("\n").slice(0, 2).join(" ")}` };
  }
  return { code: "failed", message: `svn ${r.cmd}: ${text.trim().split("\n")[0] || "exit " + r.status}` };
}

const fail = (c) => Object.assign(new Error(c.message), { code: c.code });

function svn(args, cwd, { killMs = 30000 } = {}) {
  return new Promise((resolve) => {
    const t0 = performance.now();
    const child = spawn("svn", ["--non-interactive", ...args], { cwd, windowsHide: true });
    let out = "", err = "", timedOut = false;
    const timer = killMs ? setTimeout(() => { timedOut = true; child.kill(); }, killMs) : null;
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("error", (e) => {
      if (timer) clearTimeout(timer);
      resolve({ out: "", err: String(e.message), missing: e.code === "ENOENT", status: -1, ms: 0, cmd: args[0] });
    });
    child.on("close", (status) => {
      if (timer) clearTimeout(timer);
      resolve({ out, err: err.trim(), status, timedOut, ms: Math.round(performance.now() - t0), cmd: args[0] });
    });
  });
}

async function run(args, cwd, opts) {
  const r = await svn(args, cwd, opts);
  const c = classify(r);
  if (c) throw fail(c);
  return r.out;
}

// ── a small XML reader: svn's --xml output is regular enough ──────────────

const unxml = (s) => String(s ?? "")
  .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'")
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, "&");
const attr = (tag, name) => { const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`)); return m ? unxml(m[1]) : undefined; };
const text = (xml, name) => { const m = xml.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`)); return m ? unxml(m[1]) : undefined; };
const blocks = (xml, name) => [...xml.matchAll(new RegExp(`<${name}\\b([^>]*)>([\\s\\S]*?)</${name}>`, "g"))].map((m) => ({ head: m[1], body: m[2] }));

const slash = (p) => p.replace(/\\/g, "/");
// A working-copy path as an svn target. svn reads a name's last `@` as a peg
// revision (`icon@2x.png`), so a trailing `@` ends it; `--` keeps a name
// that starts with `-` from reading as an option. `svn diff` takes neither
// peg nor trailing `@` and gets the bare name after `--`.
const target = (p) => p + "@";
// `svn status .` from the root prints paths relative to it.
const relOf = (p) => { const r = slash(p).replace(/^\.\/?/, ""); return r && !r.startsWith("../") && !path.isAbsolute(r) ? r : null; };

// Not a working copy: say which folders one level down are, since adding a
// parent folder (the one holding the checkout) is the usual mistake.
function notACopy(root) {
  let inside = [];
  try {
    inside = fs.readdirSync(root, { withFileTypes: true })
      .filter((d) => d.isDirectory() && fs.existsSync(path.join(root, d.name, ".svn")))
      .map((d) => d.name).slice(0, 5);
  } catch {}
  return inside.length
    ? `This folder isn't a Subversion working copy, but ${inside.length === 1 ? "this folder inside it is" : "these folders inside it are"}: ${inside.join(", ")}. Add ${inside.length === 1 ? "it" : "one of them"} as the project instead.`
    : "This folder isn't inside a Subversion working copy.";
}

async function info(root, target = ".") {
  const xml = await run(["info", "--xml", target], root);
  const e = blocks(xml, "entry")[0];
  if (!e) throw fail({ code: "failed", message: "svn info answered nothing" });
  return {
    revision: Number(attr(e.head, "revision")),
    url: text(e.body, "url"),
    relativeUrl: text(e.body, "relative-url"),
    repoRoot: text(e.body, "root"),
    wcRoot: text(e.body, "wcroot-abspath"),
    lastRev: Number(attr(blocks(e.body, "commit")[0]?.head ?? "", "revision")) || null,
    lastAuthor: text(e.body, "author"),
    lastDate: text(e.body, "date"),
  };
}

// The branch as people say it: `^/trunk`, `^/branches/foo` → trunk, foo.
function labelOf(rel) {
  const r = String(rel ?? "^/").replace(/^\^\/?/, "");
  const m = r.match(/^(?:branches|tags)\/([^/]+)/);
  return m ? m[1] : r.split("/")[0] || "/";
}

// ── ops ────────────────────────────────────────────────────────────────────

async function detect({ root }) {
  const r = await svn(["info", "--xml", "."], root, { killMs: 15000 });
  const c = classify(r);
  if (c?.code === "no-workspace") return { ok: false, message: notACopy(root) };
  if (c) return { ok: null, reason: c.code, message: c.message };
  const e = blocks(r.out, "entry")[0];
  return { ok: true, settings: {}, url: text(e?.body ?? "", "url"), wcRoot: text(e?.body ?? "", "wcroot-abspath") };
}

// What the server says, per root, read at most once a minute (or on a
// scan): which files have newer revisions, and who else holds a lock. A
// working copy reads fine without it, so an outage only ages this.
const remote = new Map(); // root → { at, outOfDate: Set, locks: Map<path, owner>, error }
const REMOTE_EVERY = 60_000;

async function readRemote(root, force) {
  const had = remote.get(root);
  if (had && !force && Date.now() - had.at < REMOTE_EVERY) return had;
  const r = await svn(["status", "--xml", "-u", "."], root, { killMs: 20000 });
  const c = classify(r);
  const next = { at: Date.now(), outOfDate: new Set(), locks: new Map(), error: c };
  if (!c) {
    for (const e of blocks(r.out, "entry")) {
      const p = relOf(attr(e.head, "path") ?? "");
      const rs = blocks(e.body, "repos-status")[0];
      if (!p || !rs) continue;
      const item = attr(rs.head, "item");
      if (item && item !== "none" && item !== "normal") next.outOfDate.add(p);
      const lock = blocks(rs.body, "lock")[0];
      const ours = blocks(blocks(e.body, "wc-status")[0]?.body ?? "", "lock")[0];
      // Our own lock is listed by the server too; only someone else's counts.
      if (lock && text(lock.body, "token") !== (ours && text(ours.body, "token"))) {
        const owner = text(lock.body, "owner") ?? "someone";
        const me = (process.env.USERNAME ?? process.env.USER ?? "").toLowerCase();
        next.locks.set(p, me && owner.toLowerCase() === me ? "you, in another working copy" : owner);
      }
    }
  } else if (had) {
    // Keep what was known; say it is stale through `error`.
    next.outOfDate = had.outOfDate; next.locks = had.locks;
  }
  remote.set(root, next);
  return next;
}

// Which files carry svn:needs-lock. Asking about the whole copy walks every
// file, so a snapshot reads that at most once a minute (or on a scan);
// prepareEdit asks only about the files being saved. `-R` on a file is what
// keeps a file without the property from being an error.
const lockProps = new Map(); // root → { at, set }

async function needsLockAll(root, force) {
  const had = lockProps.get(root);
  if (had && !force && Date.now() - had.at < REMOTE_EVERY) return had.set;
  const set = await needsLock(root, ["."]);
  lockProps.set(root, { at: Date.now(), set });
  return set;
}

async function needsLock(root, targets) {
  const out = await run(["propget", "svn:needs-lock", "-R", "--xml", "--", ...targets], root);
  // propget names each file by its absolute path.
  return new Set(blocks(out, "target").map((t) => relOf(path.relative(root, attr(t.head, "path") ?? ""))).filter(Boolean));
}

function kindOf(item, props) {
  switch (item) {
    case "added": return "added";
    case "deleted": case "missing": return "deleted";
    case "conflicted": return "conflicted";
    case "unversioned": return "untracked";
    case "ignored": return "ignored";
    case "modified": case "replaced": case "obstructed": return "modified";
    default: return props === "modified" || props === "conflicted" ? "modified" : "unchanged";
  }
}

async function snapshot({ root, scan = false }) {
  const [wc, xml, locked] = await Promise.all([
    info(root),
    run(["status", "--xml", "."], root),
    needsLockAll(root, scan),
  ]);
  const srv = await readRemote(root, scan);

  const groups = [{ id: "wc", title: "Changes" }];
  const changes = [];
  const seen = new Set();
  const push = (c) => { const k = c.group + "\n" + c.path; if (!seen.has(k)) { seen.add(k); changes.push(c); } };

  // Entries outside any changelist sit under <target>; each changelist is
  // its own <changelist name="…"> block.
  const sections = [{ group: "wc", body: blocks(xml, "target").map((t) => t.body).join("\n") }];
  for (const cl of blocks(xml, "changelist")) {
    const name = attr(cl.head, "name") ?? "";
    groups.push({ id: "cl:" + name, title: name });
    sections.push({ group: "cl:" + name, body: cl.body });
  }
  groups.push(
    { id: "unversioned", title: "Not under version control" },
    { id: "missing", title: "Missing" },
    { id: "locks", title: "Locked" },
    { id: "sync", title: "Out of date" },
  );

  const listed = new Set();
  for (const s of sections) {
    for (const e of blocks(s.body, "entry")) {
      const p = relOf(attr(e.head, "path") ?? "");
      const ws = blocks(e.body, "wc-status")[0];
      if (!p || !ws) continue;
      const item = attr(ws.head, "item");
      if (item === "external" || item === "ignored") continue;
      // A move shows on its destination, with where it came from.
      if (attr(ws.head, "moved-to")) continue;
      listed.add(p);
      const flags = {};
      const mine = blocks(ws.body, "lock")[0];
      if (mine) flags.lockedBy = "you";
      else if (srv.locks.has(p)) flags.lockedBy = srv.locks.get(p);
      if (locked.has(p)) flags.exclusive = true;
      if (srv.outOfDate.has(p)) flags.outOfDate = true;
      const tree = attr(ws.head, "tree-conflicted") === "true";
      let kind = tree ? "conflicted" : kindOf(item, attr(ws.head, "props"));
      const from = attr(ws.head, "moved-from");
      if (from && kind === "added") kind = "renamed";
      const group = item === "unversioned" ? "unversioned" : item === "missing" ? "missing" : kind === "unchanged" ? (flags.lockedBy ? "locks" : "sync") : s.group;
      // A needs-lock file changed without its lock is the edit most at risk.
      if (kind === "modified" && flags.exclusive && !mine) flags.opened = false;
      push({ path: p, kind, group, ...(from && relOf(from) ? { originalPath: relOf(from) } : {}), flags });
    }
  }
  // Files the server knows more about that the working copy has no word on.
  for (const p of srv.outOfDate) {
    if (listed.has(p)) continue;
    const flags = { outOfDate: true };
    if (srv.locks.has(p)) flags.lockedBy = srv.locks.get(p);
    if (locked.has(p)) flags.exclusive = true;
    push({ path: p, kind: "unchanged", group: "sync", flags });
  }
  for (const [p, owner] of srv.locks) {
    if (listed.has(p) || srv.outOfDate.has(p)) continue;
    push({ path: p, kind: "unchanged", group: "locks", flags: { lockedBy: owner, ...(locked.has(p) ? { exclusive: true } : {}) } });
  }

  const cursor = createHash("sha256").update(JSON.stringify(changes)).digest("hex").slice(0, 12);
  const summary = {};
  if (srv.error) summary.serverUnreachable = 1;
  return {
    root,
    label: labelOf(wc.relativeUrl),
    revision: "r" + wc.revision,
    cursor,
    groups,
    changes,
    conflicts: changes.filter((c) => c.kind === "conflicted").map((c) => c.path),
    sync: { outOfDate: srv.outOfDate.size },
    summary,
  };
}

// The only file operation Subversion needs told about before it happens:
// a needs-lock file is read-only until locked, so "edit" takes the lock.
// Anything else is plain: Subversion notices adds, deletes and moves at
// commit time, and the host does not ask a non-checkout provider about them.
async function prepareEdit({ root, op, paths }) {
  if (op !== "edit") throw Object.assign(new Error(`prepareEdit: ${op} is not something Subversion records ahead of time`), { code: "unsupported" });
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 50) {
    throw Object.assign(new Error("prepareEdit: between 1 and 50 paths"), { code: "failed" });
  }
  const locked = await needsLock(root, paths.map((rel) => target(path.join(root, rel))));
  const out = { opened: [], refused: [], unversioned: [] };
  const toLock = [];
  for (const rel of paths) {
    const st = await svn(["status", "--xml", "-v", "--depth", "empty", "--", target(rel)], root);
    const c = classify(st);
    if (c) throw fail(c);
    const ws = blocks(st.out, "wc-status")[0];
    const item = attr(ws?.head ?? "", "item");
    if (!item || item === "unversioned") { out.unversioned.push(rel); continue; }
    const mine = ws && blocks(ws.body, "lock").length > 0;
    if (locked.has(slash(rel)) && !mine) toLock.push(rel);
    else out.opened.push(rel); // nothing to do: it is writable already
  }
  for (const rel of toLock) {
    const r = await svn(["lock", "-m", "Locked from Starling to edit", "--", target(rel)], root, { killMs: 20000 });
    const c = classify(r);
    if (c && c.code !== "failed") throw fail(c);
    const said = (r.err || r.out).trim();
    if (!c && /locked by user/i.test(said)) out.opened.push(rel);
    else {
      const by = said.match(/already locked by user '([^']+)'/i);
      const reason = by ? `${by[1]} holds its lock (svn lock)` : said.split("\n")[0].replace(/^svn: (warning: )?[EW]\d+: /, "").trim();
      out.refused.push({ path: rel, reason: (reason || "Subversion did not lock it").slice(0, 300) });
    }
  }
  return out;
}

async function agentContext({ root }) {
  let where = "";
  try { const i = await info(root); where = ` (${i.relativeUrl} in ${i.repoRoot})`; } catch {}
  const brief =
    `This folder is a Subversion working copy${where}, not a git repository: use svn, and never run git init here. ` +
    "Files with the svn:needs-lock property are read-only until locked: run `svn lock <file>` before changing one, " +
    "and if svn says someone else holds the lock, stop and tell the user. Never clear a read-only attribute another way. " +
    "Adds, deletes and moves go through `svn add`, `svn delete` and `svn move`. Do not commit unless the project's own instructions say to. " +
    "When you mention a revision to the user, write it as `r42`: Starling links that to its Subversion panel.";
  return { brief, env: {} };
}

// ── the panel (reads only) ─────────────────────────────────────────────────

let context = null;
const projectRoot = () => {
  const r = context?.project?.root;
  if (!r) throw Object.assign(new Error("This slate has no project"), { code: "no-workspace" });
  return r;
};

async function panelState() {
  const root = projectRoot();
  const wc = await info(root).catch((e) => {
    if (e.code === "no-workspace") e.message = notACopy(root);
    throw e;
  });
  const snap = await snapshot({ root });
  const srv = remote.get(root);
  let log = [], head = null, logError = null;
  const lr = await svn(["log", "--xml", "-l", "15", wc.url], root, { killMs: 20000 });
  const lc = classify(lr);
  if (lc) logError = lc;
  else {
    log = blocks(lr.out, "logentry").map((e) => ({
      rev: Number(attr(e.head, "revision")), author: text(e.body, "author") ?? "", date: text(e.body, "date") ?? "",
      msg: (text(e.body, "msg") ?? "").trim().split("\n")[0],
    }));
    head = log[0]?.rev ?? null;
  }
  return {
    who: { url: wc.url, relativeUrl: wc.relativeUrl, repoRoot: wc.repoRoot, label: snap.label, revision: wc.revision },
    head, log, logError,
    server: srv?.error ? { code: srv.error.code, message: srv.error.message } : null,
    groups: snap.groups, changes: snap.changes,
  };
}

function parseDiff(text, cap = 1500) {
  const out = [];
  let o = 0, n = 0;
  for (const line of text.split(/\r?\n/)) {
    if (out.length >= cap) { out.push("@@ (cut here) @@"); break; }
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { o = Number(h[1]); n = Number(h[2]); out.push(`@@ lines ${n}+ @@`); continue; }
    if (!o && !n) continue;
    if (line.startsWith("\\")) continue;
    const t = line[0], x = line.slice(1);
    if (t === "+") out.push({ o: null, n: n++, t: "+", x });
    else if (t === "-") out.push({ o: o++, n: null, t: "-", x });
    else if (t === " ") out.push({ o: o++, n: n++, t: " ", x });
  }
  return out;
}

async function panelDiff({ path: p }) {
  const root = projectRoot();
  if (typeof p !== "string" || !p || p.includes("\0")) throw Object.assign(new Error("not a path"), { code: "failed" });
  const abs = path.resolve(root, p), r = path.relative(root, abs);
  if (!r || r.startsWith("..") || path.isAbsolute(r)) throw Object.assign(new Error("outside the project"), { code: "failed" });
  let isFile = false;
  try { isFile = fs.statSync(abs).isFile(); } catch {}
  const out = await run(["diff", "--internal-diff", "-x", "-U3", "--", r], root);
  if (/Cannot display: file marked as a binary type/.test(out)) return { binary: true };
  const lines = parseDiff(out);
  if (!lines.length && isFile) {
    const st = await run(["status", "--xml", "--depth", "empty", "--", target(r)], root);
    if (attr(blocks(st, "wc-status")[0]?.head ?? "", "item") === "unversioned") {
      const textOf = fs.readFileSync(abs, "utf8").split(/\r?\n/).slice(0, 1500);
      return { lines: ["@@ not under version control @@", ...textOf.map((x, i) => ({ o: null, n: i + 1, t: "+", x }))] };
    }
  }
  return { lines: lines.length ? lines : ["@@ no changes to its text @@"] };
}

async function panelRevision({ rev }) {
  const root = projectRoot();
  const n = Number(rev);
  if (!Number.isInteger(n) || n <= 0) throw Object.assign(new Error("not a revision number"), { code: "failed" });
  const wc = await info(root);
  const out = await run(["log", "--xml", "-v", "-r", String(n), wc.repoRoot], root, { killMs: 20000 });
  const e = blocks(out, "logentry")[0];
  if (!e) throw Object.assign(new Error(`There is no r${n}.`), { code: "failed" });
  return {
    rev: n, author: text(e.body, "author") ?? "", date: text(e.body, "date") ?? "", msg: (text(e.body, "msg") ?? "").trim(),
    paths: blocks(e.body, "path").map((x) => ({ a: attr(x.head, "action"), p: unxml(x.body), from: attr(x.head, "copyfrom-path") })),
  };
}

// ── protocol ───────────────────────────────────────────────────────────────

const ops = { detect, snapshot, prepareEdit, agentContext, panelState, panelDiff, panelRevision };
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(msg) {
  if (msg.t === "hello") { context = msg.context ?? null; send({ t: "ready", ops: Object.keys(ops) }); return; }
  if (msg.t !== "call") return;
  const op = ops[msg.op];
  if (!op) { send({ t: "error", id: msg.id, code: "unknown-op", message: msg.op }); return; }
  try {
    send({ t: "result", id: msg.id, value: await op(msg.input ?? {}) });
  } catch (e) {
    send({ t: "error", id: msg.id, code: e?.code ?? "failed", message: String(e?.message ?? e) });
  }
}

let buf = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (c) => {
  buf += c;
  let i;
  while ((i = buf.indexOf("\n")) >= 0) {
    const line = buf.slice(0, i);
    buf = buf.slice(i + 1);
    if (!line.trim()) continue;
    let msg;
    try { msg = JSON.parse(line); } catch { console.error("not a protocol line:", line.slice(0, 200)); continue; }
    void handle(msg);
  }
});
process.stdin.on("end", () => process.exit(0));
