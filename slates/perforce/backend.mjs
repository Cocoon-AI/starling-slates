// Perforce connector for Starling: the `scm` role, protocol 1.
//
// Reads, plus the bookkeeping for file operations Starling does natively:
// `prepareEdit` opens a file for edit before a save, for add after a
// create, for delete before a delete and for move before a rename, all in
// the default changelist, never touching the files themselves (`-k`).
// None of that submits or syncs: only the panel's own verbs do (check out,
// move to a changelist, new changelist, revert, sync, resolve, submit), each
// on a person's click. Runs as the user, with the user's own p4 settings
// and ticket: it never asks for or stores a password.
//
// Ops:
//   detect({ root, settings })   is `root` inside a Perforce workspace?
//   snapshot({ root, settings }) the contract's StatusSnapshot for `root`
//   prepareEdit({ root, settings, op, paths, to })
//                                op: edit | add | delete | move (paths relative
//                                to root); answers { opened, refused:
//                                [{ path, reason }], unversioned }
//   agentContext({ root, settings })
//                                { brief, env }: what an agent started here is
//                                told, and its P4CLIENT / P4PORT / P4USER
//
// stdout is the protocol; log with console.error.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

// ── p4 ─────────────────────────────────────────────────────────────────────

// Failure classes the contract names. A dead server, an expired ticket and an
// unknown client must never read as a clean workspace.
const FAILS = [
  ["unreachable", /Connect to server failed|TCP (connect|receive|send)|WSAE\w+|exceeded maximum configured duration|Partner exited unexpectedly/i],
  ["auth", /session has expired|P4PASSWD\) invalid or unset|please login|Perforce password/i],
  ["no-workspace", /Client '[^']*' unknown|is not under client's root/i],
];

function classify(r) {
  if (r.missing) return { code: "tool-missing", message: "p4 is not installed or not on PATH" };
  if (r.timedOut) return { code: "unreachable", message: `p4 ${r.cmd}: no answer in ${r.ms} ms` };
  const text = [r.err, ...r.msgs].join("\n");
  for (const [code, re] of FAILS) {
    if (re.test(text)) return { code, message: `p4 ${r.cmd}: ${text.trim().split("\n").slice(0, 2).join(" ")}` };
  }
  return null;
}

const fail = (c) => Object.assign(new Error(c.message), { code: c.code });

/** Run one p4 command from `cwd`, tagged JSON out. */
function p4(args, { cwd, client }, { maxwait = 60, killMs = 0, input = null, raw = false } = {}) {
  return new Promise((resolve) => {
    // p4 on Windows resolves relative paths and P4CONFIG from PWD.
    const env = { ...process.env, PWD: cwd };
    if (client) env.P4CLIENT = client;
    const t0 = performance.now();
    const tagged = raw ? [] : ["-ztag", "-Mj"];
    // `-c`, not only P4CLIENT: a P4CONFIG file outranks the environment, so
    // a `.p4config` naming another client would win over the binding's.
    const pin = client ? ["-c", client] : [];
    const child = spawn("p4", [...pin, `-vnet.maxwait=${maxwait}`, ...tagged, ...(input !== null ? ["-x", "-"] : []), ...args], { cwd, env, windowsHide: true });
    if (input !== null) child.stdin.end(input);
    let out = "", err = "", timedOut = false;
    const timer = killMs ? setTimeout(() => { timedOut = true; child.kill(); }, killMs) : null;
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (err += d));
    child.on("error", (e) => {
      if (timer) clearTimeout(timer);
      resolve({ rows: [], msgs: [], err: String(e.message), missing: e.code === "ENOENT", ms: 0, cmd: args[0] });
    });
    child.on("close", () => {
      if (timer) clearTimeout(timer);
      const rows = [], msgs = [];
      for (const line of out.split("\n")) {
        if (!line.trim()) continue;
        let o;
        try { o = JSON.parse(line); } catch { msgs.push(line); continue; }
        if (o.severity !== undefined && o.data !== undefined && !o.depotFile) msgs.push(String(o.data).trim());
        else rows.push(o);
      }
      resolve({ rows, msgs, err: err.trim(), timedOut, ms: Math.round(performance.now() - t0), cmd: args[0], ...(raw ? { text: out } : {}) });
    });
  });
}

// Reachable, and the ticket is good, with short limits: a blackholed host
// otherwise costs ~21 s per command and a hung server waits forever.
async function preflight(o) {
  return classify(await p4(["login", "-s"], o, { maxwait: 5, killMs: 10000 }));
}

// `fstat -T otherOpen` gives only the count; the names are indexed fields
// that have to be asked for one by one.
const OTHERS = Array.from({ length: 10 }, (_, i) => `otherOpen${i}`).join(",");

const norm = (p) => path.resolve(p).replace(/\\/g, "/").toLowerCase();

// p4 reads @ # % * in a file argument as revision or wildcard syntax, so a
// file named `icon@2x.png` has to be written `icon%402x.png` (append `...`
// after escaping, never before). `reconcile` is the exception: it refuses
// such a name unless given `-f`, and then takes the path as typed. p4 prints
// a local path (`clientFile`) as typed too; only depot paths come escaped.
const esc = (p) => p.replace(/%/g, "%25").replace(/@/g, "%40").replace(/#/g, "%23").replace(/\*/g, "%2A");

// ── ops ────────────────────────────────────────────────────────────────────

async function detect({ root, settings = {} }) {
  const o = { cwd: root, client: settings.client };
  const pre = await preflight(o);
  // Unknown is not "no": an outage must never look like "not a Perforce
  // workspace", or the host would fall back to git.
  if (pre && pre.code !== "no-workspace") return { ok: null, reason: pre.code, message: pre.message };
  const info = (await p4(["info"], o)).rows[0] ?? {};
  const within = (r) => Boolean(r) && (norm(root) + "/").startsWith(norm(r) + "/");
  const known = info.clientName && info.clientName !== "*unknown*";
  if (known && within(info.clientRoot)) {
    return found(info.clientName, info.clientRoot, info.clientStream, info);
  }
  // No P4CLIENT or P4CONFIG names one (common with P4V): look for the
  // user's own client on this machine whose root holds the folder. The
  // deepest root wins; two at the same depth is ambiguous and says so.
  const mine = (await p4(["clients", "-u", info.userName ?? ""], o)).rows.filter(
    (c) => (!c.Host || c.Host.toLowerCase() === String(info.clientHost ?? "").toLowerCase()) && within(c.Root),
  );
  mine.sort((a, b) => norm(b.Root).length - norm(a.Root).length);
  if (mine.length && (mine.length === 1 || norm(mine[0].Root) !== norm(mine[1].Root))) {
    return found(mine[0].client, mine[0].Root, mine[0].Stream, info);
  }
  return {
    ok: false,
    message: mine.length
      ? `More than one of your Perforce workspaces has its root here: ${mine.map((c) => c.client).join(", ")}. Set P4CLIENT or a P4CONFIG file to pick one.`
      : "No Perforce workspace of yours has its root at or above this folder.",
  };
}

// Files a reconcile found changed and not opened, per root, kept across
// reads: the host passes only what the watcher saw since the last read, so
// a file stays listed here until a reconcile stops reporting it (opened,
// reverted or submitted).
const dirty = new Map();

const FSTAT_FIELDS = `depotFile,clientFile,haveRev,headRev,headAction,headType,action,change,type,movedFile,ourLock,otherLock,unresolved,otherOpen,${OTHERS}`;
const WHOLE_EVERY = 60_000;
const wholeCache = new Map(); // root → { at, rows, have }

/** Every file under `root` with its revisions, and the newest change it has. */
async function wholeTree(root, under, run, force) {
  const had = wholeCache.get(root);
  if (had && !force && Date.now() - had.at < WHOLE_EVERY) return had;
  const [fstat, have] = await Promise.all([
    run(["fstat", "-T", FSTAT_FIELDS, under]),
    run(["changes", "-m1", `${under}#have`]),
  ]);
  const next = { at: Date.now(), rows: fstat.rows, have };
  wholeCache.set(root, next);
  return next;
}

function found(client, clientRoot, stream, info) {
  return {
    ok: true,
    settings: { client },
    clientRoot,
    stream,
    server: info.serverAddress,
    user: info.userName,
  };
}

function kindOf(action) {
  switch (action) {
    case "add": case "branch": case "import": return "added";
    case "delete": return "deleted";
    case "move/add": return "renamed";
    default: return "modified";
  }
}

async function snapshot({ root, settings = {}, scan = false, touched = [] }) {
  const pending = dirty.get(root) ?? new Set();
  dirty.set(root, pending);
  for (const t of touched) pending.add(t);
  const o = { cwd: root, client: settings.client };
  const pre = await preflight(o);
  if (pre) throw fail(pre);
  const run = async (args) => {
    const r = await p4(args, o);
    const c = classify(r);
    if (c) throw fail(c);
    return r;
  };

  const spec = (await run(["client", "-o"])).rows[0] ?? {};
  const cl = spec.Client;
  // `client -o` answers with a fresh default spec for a client that does
  // not exist; only a real one has been accessed.
  if (!spec.Access) throw fail({ code: "no-workspace", message: `Perforce client ${cl} does not exist` });
  // Everything is scoped to `root`, which may be a folder inside the client.
  const under = path.join(esc(root), "...");
  // Your own opened files are read every time, which is cheap. Every file's
  // have and head revisions, and other people's opens, mean a pass over the
  // whole tree on the server, so that is read at most once a minute (or on
  // a scan), and an opened file's fresh row replaces its row from that pass.
  const [changelists, opened, whole] = await Promise.all([
    run(["changes", "-s", "pending", "-c", cl]),
    run(["fstat", "-Ro", "-T", FSTAT_FIELDS, under]),
    wholeTree(root, under, run, scan),
  ]);
  const fresh = new Map(opened.rows.filter((f) => f.depotFile).map((f) => [f.depotFile, f]));
  const fstat = { rows: [...fresh.values()] };
  for (const f of whole.rows) {
    if (!f.depotFile || fresh.has(f.depotFile)) continue;
    // Opened a minute ago and not now: reverted or submitted since.
    const { action, change, type, movedFile, ourLock, unresolved, ...rest } = f;
    fstat.rows.push(rest);
  }
  const have = whole.have;
  // A whole-workspace scan stalls an agent's own p4 commands for as long as
  // it runs, so the host asks for one only when the copy is idle.
  // Otherwise only the files known or seen to have changed, which costs
  // milliseconds.
  const runList = async (args, files) => {
    const r = await p4(args, o, { input: files.join("\n") + "\n" });
    const c = classify(r);
    if (c) throw fail(c);
    return r;
  };
  // What this reconcile answers for: a path another read adds while it runs
  // stays pending for the next one.
  const asked = [...pending];
  const rec = scan
    ? await run(["reconcile", "-n", "-f", "-e", "-a", "-d", path.join(root, "...")])
    : asked.length
      ? await runList(["reconcile", "-n", "-f", "-e", "-a", "-d"], asked.map((r) => path.join(root, r)))
      : null;

  const groups = [{ id: "cl:default", title: "Default changelist" }];
  for (const c of changelists.rows) {
    groups.push({ id: `cl:${c.change}`, title: `${c.change} ${String(c.desc ?? "").trim().split("\n")[0]}` });
  }
  groups.push(
    { id: "elsewhere", title: "Opened in other workspaces" },
    { id: "sync", title: "Out of date" },
    { id: "reconcile", title: "Changed, not opened" },
  );
  const known = new Set(groups.map((g) => g.id));

  // A path the contract accepts, or null for one outside `root`.
  const rel = (cf) => {
    if (!cf) return null;
    const r = path.relative(root, cf).replace(/\\/g, "/");
    return !r || r.startsWith("../") || r === ".." || path.isAbsolute(r) ? null : r;
  };
  const clientOf = new Map(fstat.rows.map((f) => [f.depotFile, f.clientFile]));
  const statOf = new Map(fstat.rows.map((f) => [f.depotFile, f]));
  const isExclusive = (f) => /\+\w*l/.test(f?.type ?? f?.headType ?? "");
  const changes = [];
  const seen = new Set();
  const push = (c) => {
    const key = `${c.group}\n${c.path}`;
    if (seen.has(key)) return;
    seen.add(key);
    changes.push(c);
  };
  let notSynced = 0, synced = 0, outside = 0;
  for (const f of fstat.rows) {
    if (!f.depotFile) continue;
    const haveRev = Number(f.haveRev ?? 0), headRev = Number(f.headRev ?? 0);
    if (!haveRev && !f.action) {
      if (f.headAction !== "delete" && f.headAction !== "move/delete") notSynced++;
      continue;
    }
    synced++;
    const p = rel(f.clientFile);
    if (!p) { outside++; continue; }
    const flags = {};
    if (haveRev && headRev > haveRev) flags.outOfDate = true;
    const exclusive = isExclusive(f);
    const others = Object.keys(f).filter((k) => /^otherOpen\d+$/.test(k)).map((k) => String(f[k]));
    if (others.length) flags.openedElsewhere = others;
    // `p4 lock` sets ourLock/otherLock; an exclusive (+l) open sets neither.
    if (f.ourLock !== undefined || (f.action && exclusive)) flags.lockedBy = "you";
    if (f.otherLock !== undefined) flags.lockedBy = "another workspace";
    else if (exclusive && others.length) flags.lockedBy = others[0];
    if (f.action) {
      if (f.action === "move/delete") continue; // shown as the move/add's originalPath
      flags.opened = true;
      if (f.action === "integrate" || f.action === "branch") flags.integrated = true;
      const group = known.has(`cl:${f.change}`) ? `cl:${f.change}` : "cl:default";
      const from = f.movedFile ? rel(clientOf.get(f.movedFile)) : null;
      push({
        path: p,
        kind: f.unresolved !== undefined ? "conflicted" : kindOf(f.action),
        group,
        ...(from ? { originalPath: from } : {}),
        flags,
      });
    } else if (flags.openedElsewhere || flags.lockedBy) {
      push({ path: p, kind: "unchanged", group: "elsewhere", flags });
    } else if (flags.outOfDate) {
      push({ path: p, kind: "unchanged", group: "sync", flags });
    }
  }
  if (rec) {
    for (const p of asked) pending.delete(p);
    for (const r of rec.rows) {
      const p = rel(r.clientFile);
      if (!p) continue;
      pending.add(p);
      // An edit nobody opened to a file whose type takes an exclusive lock:
      // the host warns at once, before someone else takes the lock.
      const f = statOf.get(r.depotFile);
      const flags = { opened: false };
      if (isExclusive(f)) flags.exclusive = true;
      const others = f ? Object.keys(f).filter((k) => /^otherOpen\d+$/.test(k)).map((k) => String(f[k])) : [];
      if (others.length) flags.openedElsewhere = others;
      if (f?.otherLock !== undefined) flags.lockedBy = "another workspace";
      else if (flags.exclusive && others.length) flags.lockedBy = others[0];
      push({ path: p, kind: kindOf(r.action), group: "reconcile", flags });
    }
    // A changed file another workspace holds exclusively is not a row: p4
    // refuses to plan opening it and says so. That is the edit most at risk.
    for (const m of rec.msgs) {
      const hit = m.match(/^(\/\/.+?) - can't edit exclusive file already opened/);
      if (!hit) continue;
      const f = statOf.get(hit[1]);
      const p = rel(f?.clientFile);
      if (!p) continue;
      pending.add(p);
      const others = Object.keys(f).filter((k) => /^otherOpen\d+$/.test(k)).map((k) => String(f[k]));
      push({
        path: p,
        kind: "modified",
        group: "reconcile",
        flags: { opened: false, exclusive: true, lockedBy: others[0] ?? "another workspace", ...(others.length ? { openedElsewhere: others } : {}) },
      });
    }
  }

  const cursor = createHash("sha256").update(JSON.stringify(changes)).digest("hex").slice(0, 12);
  // fstat also lists files deleted at head, which no workspace holds; they
  // are neither synced nor waiting to be, so they are not counted as mapped.
  const summary = { mapped: synced + notSynced, synced, notSynced };
  if (outside) summary.outsideRoot = outside;
  return {
    root,
    label: spec.Stream ?? cl,
    ...(have.rows[0]?.change ? { revision: `@${have.rows[0].change}` } : {}),
    cursor,
    groups,
    changes,
    conflicts: changes.filter((c) => c.kind === "conflicted").map((c) => c.path),
    sync: { outOfDate: changes.filter((c) => c.flags.outOfDate).length },
    summary,
  };
}

// The Perforce side of a file operation the host is about to do, or has
// just done. The host does the disk work; this records it in a changelist
// (the default one), so nothing lands as a change no changelist knows:
//
//   edit    before a write: p4 edit
//   add     after a create: p4 reconcile -a (honours P4IGNORE)
//   delete  before a delete: p4 delete -k (keeps the file for the host)
//   move    before a rename: p4 edit, then p4 move -k (server side only)
//
// Answers { opened, refused: [{ path, reason }], unversioned }: a path
// Perforce does not track is unversioned, and the host goes ahead with it
// as a plain file. A refusal (another client's exclusive lock, a file
// opened for something that cannot change) stops the host.
// What a delete let go of first (an open for edit or add), by the spec it
// was asked about, so taking the delete back can open it again.
const releasedBeforeDelete = new Map();

async function prepareEdit({ root, settings = {}, op, paths, to }) {
  if (!Array.isArray(paths) || paths.length === 0 || paths.length > 50) {
    throw Object.assign(new Error("prepareEdit: between 1 and 50 paths"), { code: "failed" });
  }
  const o = { cwd: root, client: settings.client };
  const bad = await preflight(o);
  if (bad) throw fail(bad);
  const run = async (args, files) => {
    const r = await p4(args, o, files ? { input: files.join("\n") } : {});
    const c = classify(r);
    if (c) throw fail(c);
    // p4's info and warning lines: some arrive with a severity, some (an
    // already-open file) only as { data, level }.
    r.lines = [...r.msgs, ...r.rows.filter((x) => x.data !== undefined && !x.clientFile).map((x) => String(x.data).trim())];
    return r;
  };
  // A folder stands for everything under it.
  const spec = (rel, typed = false) => {
    const abs = path.join(root, rel);
    const e = typed ? abs : esc(abs);
    let dir = false;
    try { dir = fs.statSync(abs).isDirectory(); } catch {}
    return dir ? path.join(e, "...") : e;
  };
  // Is this p4-printed file the one at `rel`, or under it when it is a folder?
  const isAt = (cf, rel) => {
    const f = norm(cf), mine = norm(path.join(root, rel));
    return f === mine || f.startsWith(mine + "/");
  };
  const out = { opened: [], refused: [], unversioned: [] };
  // The messages that name this file: its name as a whole path segment, as
  // typed or as p4 escapes it, so `a.txt` does not claim `data.txt`'s.
  const about = (lines, rel) => {
    const name = path.basename(rel);
    const alt = [name, esc(name)].map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const re = new RegExp(`(^|[\\\\/])(${alt})($|[\\s#\\\\/])`, "i");
    return lines.filter((m) => re.test(m));
  };
  const NOT_VERSIONED = /file\(s\) not on client|no such file|not in client view|file\(s\) not opened on this client/i;

  if (op === "edit") {
    const r = await run(["edit"], paths.map((rel) => spec(rel)));
    for (const rel of paths) {
      const lines = about(r.lines, rel);
      const done = r.rows.some((x) => x.clientFile && isAt(x.clientFile, rel) && /^(edit|add)$/.test(x.action))
        // "currently opened for edit", or "can't edit (already opened for add)"
        // for a file created since the last submit and saved again.
        || lines.some((m) => /(currently|already) opened for (edit|add|move\/add|branch|integrate)/i.test(m));
      if (done) out.opened.push(rel);
      else if (lines.length && lines.every((m) => NOT_VERSIONED.test(m))) out.unversioned.push(rel);
      else out.refused.push({ path: rel, reason: (lines[0] || r.err || "Perforce did not open it").slice(0, 300) });
    }
    return out;
  }

  if (op === "add") {
    // After the host created the files. Ignored or already tracked files
    // are not opened, and that is not an error.
    const r = await run(["reconcile", "-f", "-a"], paths.map((rel) => spec(rel, true)));
    for (const rel of paths) {
      const added = r.rows.some((x) => x.clientFile && isAt(x.clientFile, rel) && x.action === "add");
      (added ? out.opened : out.unversioned).push(rel);
    }
    return out;
  }

  if (op === "delete") {
    for (const rel of paths) {
      const target = spec(rel);
      let r = await run(["delete", "-k", target]);
      let lines = r.lines;
      // Opened for edit or add: let go of the open (keeping the file), then
      // delete what the depot has.
      const held = lines.map((m) => m.match(/already opened for (edit|add)/i)).find(Boolean);
      if (held) {
        releasedBeforeDelete.set(target, held[1].toLowerCase());
        await run(["revert", "-k", target]);
        r = await run(["delete", "-k", target]);
        lines = r.lines;
      }
      if (r.rows.some((x) => x.action === "delete")) out.opened.push(rel);
      else if (!lines.length || lines.every((m) => NOT_VERSIONED.test(m))) out.unversioned.push(rel);
      else out.refused.push({ path: rel, reason: lines[0].slice(0, 300) });
    }
    return out;
  }

  if (op === "move") {
    if (paths.length !== 1 || typeof to !== "string" || !to) {
      throw Object.assign(new Error("prepareEdit move: one path and a destination"), { code: "failed" });
    }
    const rel = paths[0];
    const from = spec(rel);
    const dest = from.endsWith("...") ? path.join(esc(path.join(root, to)), "...") : esc(path.join(root, to));
    const e = await run(["edit", from]);
    const opened = e.rows.some((x) => x.clientFile && /^(edit|add)$/.test(x.action))
      || e.lines.some((m) => /(currently|already) opened for (edit|add|move\/add)/i.test(m));
    if (!opened) {
      if (!e.lines.length || e.lines.every((m) => NOT_VERSIONED.test(m))) out.unversioned.push(rel);
      else out.refused.push({ path: rel, reason: e.lines[0].slice(0, 300) });
      return out;
    }
    const m = await run(["move", "-k", from, dest]);
    // A file opened for add stays an add under its new name.
    if (m.rows.some((x) => x.action === "move/add" || x.action === "add")) out.opened.push(rel);
    else out.refused.push({ path: rel, reason: (m.lines[0] || m.err || "Perforce did not move it").slice(0, 300) });
    return out;
  }

  // The host's native delete or move failed after this recorded it (a file
  // another program holds, on Windows): take the record back, files
  // untouched, so the depot does not show a change the disk never made.
  if (op === "undo-delete") {
    for (const rel of paths) {
      const target = spec(rel);
      const r = await run(["revert", "-k", target]);
      const kind = releasedBeforeDelete.get(target);
      releasedBeforeDelete.delete(target);
      if (kind) await run([kind, target]);
      if (r.rows.some((x) => x.clientFile) || r.lines.every((m) => /not opened/i.test(m))) out.opened.push(rel);
      else out.refused.push({ path: rel, reason: (r.lines[0] || r.err || "Perforce did not take the delete back").slice(0, 300) });
    }
    return out;
  }

  if (op === "undo-move") {
    if (paths.length !== 1 || typeof to !== "string" || !to) {
      throw Object.assign(new Error("prepareEdit undo-move: one path and a destination"), { code: "failed" });
    }
    const rel = paths[0];
    // The source is still on disk (the rename failed), so it says whether
    // this was a folder.
    const from = spec(rel);
    const dest = from.endsWith("...") ? path.join(esc(path.join(root, to)), "...") : esc(path.join(root, to));
    const m = await run(["move", "-k", dest, from]);
    if (m.rows.some((x) => x.clientFile)) out.opened.push(rel);
    else out.refused.push({ path: rel, reason: (m.lines[0] || m.err || "Perforce did not take the move back").slice(0, 300) });
    return out;
  }

  throw Object.assign(new Error(`prepareEdit: ${op} is not supported`), { code: "unsupported" });
}

// What an agent started in this workspace is told, and the variables its
// own p4 commands need. P4CLIENT is the binding's client, because the
// user's global default is wrong for any second workspace; P4PORT and
// P4USER are what this program resolves, set explicitly because some
// agent sandboxes filter p4's configuration out.
async function agentContext({ root, settings = {} }) {
  const r = await p4(["set", "-q"], { cwd: root, client: settings.client }, { maxwait: 5, killMs: 10000 });
  const set = Object.fromEntries(
    r.msgs.map((l) => l.trim().match(/^(P4PORT|P4USER)=(.+)$/)).filter(Boolean).map((m) => [m[1], m[2].trim()]),
  );
  const env = {};
  if (settings.client) env.P4CLIENT = settings.client;
  if (set.P4PORT) env.P4PORT = set.P4PORT;
  if (set.P4USER) env.P4USER = set.P4USER;
  const where = settings.client ? ` (client ${settings.client}${set.P4PORT ? ` on ${set.P4PORT}` : ""})` : "";
  const brief =
    `This folder is a Perforce workspace${where}. Files are read-only until opened. ` +
    (settings.client
      ? `Run every p4 command as \`p4 -c ${settings.client} …\`: a .p4config here can name another workspace, and it outranks P4CLIENT. `
      : "") +
    "Before changing a file, run `p4 edit <file>`; if you create, remove or rename files, do it with `p4 add`, `p4 delete` or `p4 move`. " +
    "Never clear the read-only attribute or replace a read-only file another way. " +
    "Files with an exclusive-lock type (+l, common for binary assets such as .uasset) can be open for one person at a time: " +
    "if `p4 edit` says someone else has one open, stop and tell the user. " +
    "Which changelist to use, and whether you may delete, move or submit, is the project's call: follow its own instructions. " +
    "Without any, use a new pending changelist (`p4 change`) and do not submit. " +
    "When you mention a changelist to the user, write it as `CL 255`: Starling links that to its Perforce panel. " +
    "That panel (the user slate `perforce`) already shows checked-out files, diffs, submits, shelves and what Get latest would bring: " +
    "to show the user any of that, open it with `open_slate` (name `perforce`, scope `user`) rather than building a Perforce slate of your own.";
  return { brief, env };
}

// ── the panel ──────────────────────────────────────────────────────────────
//
// The ops the connector's own page calls. They act on the project this
// program was started for (`hello`'s context), never on a root the page
// names. Reads: panelState, panelDiff, panelDescribe, panelSyncPreview,
// panelOthers, panelShelves, panelStream. Writes, each from a person's click
// in the panel (CLAUDE.md, "The Perforce connector's panel"): panelCheckout,
// panelReopen, panelNewChange, panelSetDesc, panelRevert, panelSync,
// panelResolve, panelMergeTool, panelSubmit. Paths are relative to the
// project root, with forward slashes.

let context = null;
const clients = new Map(); // root → client, from detect

async function bound() {
  const root = context?.project?.root;
  if (!root) throw Object.assign(new Error("This slate has no project"), { code: "no-workspace" });
  // The project's binding names its client (a Starling newer than 0.284.2 tells
  // this program in `hello`); before that, work it out as detect does.
  let client = context?.project?.scm?.settings?.client ?? clients.get(root);
  if (!client) {
    const d = await detect({ root });
    if (d.ok === null) throw Object.assign(new Error(d.message), { code: d.reason });
    if (!d.ok) throw Object.assign(new Error(d.message), { code: "no-workspace" });
    client = d.settings.client;
    clients.set(root, client);
  }
  const o = { cwd: root, client };
  const run = async (args, opts = {}) => {
    const r = await p4(args, o, opts);
    const c = classify(r);
    if (c) throw fail(c);
    r.lines = [...r.msgs, ...r.rows.filter((x) => x.data !== undefined && !x.clientFile && !x.depotFile).map((x) => String(x.data).trim())];
    return r;
  };
  const abs = (rel) => {
    if (typeof rel !== "string" || !rel || rel.includes("\0")) throw Object.assign(new Error("not a path"), { code: "failed" });
    const a = path.resolve(root, rel);
    const r = path.relative(root, a);
    if (!r || r.startsWith("..") || path.isAbsolute(r)) throw Object.assign(new Error("outside the project"), { code: "failed" });
    return a;
  };
  // The same file as a p4 argument.
  const arg = (rel) => esc(abs(rel));
  const rel = (cf) => {
    const r = cf ? path.relative(root, cf).replace(/\\/g, "/") : "";
    return !r || r.startsWith("../") || path.isAbsolute(r) ? null : r;
  };
  return { root, client, o, run, abs, arg, rel };
}

const changeArg = (c) => (c === "default" ? "default" : String(Number(c)));
const firstLine = (s) => String(s ?? "").trim();

async function panelState() {
  const { root, client, o, run, rel } = await bound();
  const login = (await p4(["login", "-s"], o, { maxwait: 5, killMs: 10000 }));
  const lc = classify(login);
  if (lc && lc.code !== "auth") throw fail(lc);
  const info = (await p4(["info"], o)).rows[0] ?? {};
  const who = {
    user: info.userName, client, server: info.serverAddress,
    stream: info.clientStream ?? null,
    login: lc ? "expired" : "ok",
    ticketSeconds: lc ? 0 : Number(login.rows[0]?.TicketExpiration ?? 0) || null,
  };
  if (lc) return { who };

  const all = `//${client}/...`;
  const [pending, opened, have, head] = await Promise.all([
    run(["changes", "-l", "-s", "pending", "-c", client]),
    run(["fstat", "-Ro", "-T", `depotFile,clientFile,haveRev,headRev,action,change,type,headType,movedFile,ourLock,otherLock,unresolved,otherOpen,${OTHERS}`, all]),
    run(["changes", "-m1", `${all}#have`]),
    run(["changes", "-m1", "-s", "submitted", all]),
  ]);
  const haveCl = Number(have.rows[0]?.change ?? 0);
  const headCl = Number(head.rows[0]?.change ?? 0);

  const isBinary = (f) => /binary|apple|resource/.test(String(f.type ?? f.headType ?? ""));
  const exclusive = (f) => /\+\w*l/.test(String(f.type ?? f.headType ?? ""));
  const others = (f) => Object.keys(f).filter((k) => /^otherOpen\d+$/.test(k)).map((k) => String(f[k]));
  const byDepot = new Map(opened.rows.map((f) => [f.depotFile, f]));
  // `outside`: files open in the list but outside this project's folder (it
  // can be a folder inside the client). The panel doesn't list them, but a
  // submit sends them, so the confirm has to say so.
  const lists = [{ id: "default", num: null, desc: "", files: [], outside: 0 }];
  for (const c of pending.rows) lists.push({ id: String(c.change), num: Number(c.change), desc: firstLine(c.desc), files: [], outside: 0 });
  const listOf = (ch) => lists.find((l) => l.id === (ch === "default" ? "default" : String(ch))) ?? lists[0];
  const staleFiles = [];
  for (const f of opened.rows) {
    if (!f.depotFile || f.action === "move/delete") continue;
    const p = rel(f.clientFile);
    if (!p) { listOf(f.change).outside++; continue; }
    const a = f.action === "move/add" ? "move" : f.action === "delete" ? "delete" : /^(add|branch|import)$/.test(f.action) ? "add" : "edit";
    const row = { p, a };
    const haveRev = Number(f.haveRev ?? 0), headRev = Number(f.headRev ?? 0);
    if (haveRev) row.rev = haveRev;
    if (f.movedFile) { const from = rel(byDepot.get(f.movedFile)?.clientFile); if (from) row.from = from; }
    if (haveRev && headRev > haveRev) { row.stale = true; staleFiles.push(f); }
    if (f.unresolved !== undefined) row.resolve = true;
    if (f.ourLock !== undefined || exclusive(f)) row.lock = "you";
    const o2 = others(f);
    if (o2.length) row.others = o2;
    if (isBinary(f)) row.bin = true;
    listOf(f.change).files.push(row);
  }

  // Changes submitted since this workspace last got latest, newest 40, and
  // which of them touch a file it has open. Up to date, the last 15 instead,
  // all at or below `have`, so the strip still shows the stream's pace.
  let incoming = [];
  if (headCl) {
    const ch = headCl > haveCl
      ? await run(["changes", "-s", "submitted", "-m", "40", `${all}@${haveCl + 1},@${headCl}`])
      : await run(["changes", "-s", "submitted", "-m", "15", all]);
    incoming = ch.rows.map((c) => ({ cl: Number(c.change), user: c.user, desc: firstLine(c.desc).split("\n")[0], files: 0, touch: false })).reverse();
    if (incoming.length) {
      const d = await run(["describe", "-s", "-m", "60", ...incoming.map((c) => String(c.cl))]);
      for (const r of d.rows) {
        const c = incoming.find((x) => x.cl === Number(r.change));
        if (c) c.files = Object.keys(r).filter((k) => /^depotFile\d+$/.test(k)).length;
      }
    }
    for (const f of staleFiles.slice(0, 20)) {
      const t = await run(["changes", "-s", "submitted", `${f.depotFile}#${Number(f.haveRev) + 1},#head`]);
      for (const r of t.rows) { const c = incoming.find((x) => x.cl === Number(r.change)); if (c) c.touch = true; }
    }
  }

  // Changed and not checked out: what the reconcile the host keeps up to
  // date has found (the watcher feeds it).
  const snap = await snapshot({ root, settings: { client } }).catch(() => null);
  const nco = (snap?.changes ?? []).filter((c) => c.group === "reconcile").map((c) => ({
    p: c.path, a: "disk", ...(c.flags.lockedBy ? { lockedBy: c.flags.lockedBy } : {}),
  }));
  return { who, have: haveCl, head: headCl, incoming, lists, nco };
}

/** The unified diff of one file, as rows the panel draws. */
function parseDiff(text, cap = 1500) {
  const out = [];
  let o = 0, n = 0;
  for (const line of text.split(/\r?\n/)) {
    if (out.length >= cap) { out.push("@@ (cut here: the rest is longer than the panel shows) @@"); break; }
    const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/);
    if (h) { o = Number(h[1]); n = Number(h[2]); out.push(`@@ lines ${n}+ @@`); continue; }
    if (!o && !n) continue; // headers before the first hunk
    if (line.startsWith("\\")) continue;
    const t = line[0], x = line.slice(1);
    if (t === "+") out.push({ o: null, n: n++, t: "+", x });
    else if (t === "-") out.push({ o: o++, n: null, t: "-", x });
    else if (t === " ") out.push({ o: o++, n: n++, t: " ", x });
  }
  return out;
}

async function panelDiff({ path: p }) {
  const { o, run, abs, arg } = await bound();
  const file = abs(p);
  const st = (await run(["fstat", "-Ol", "-T", "action,type,headType,haveRev,fileSize", arg(p)])).rows[0] ?? {};
  let size = null;
  try { size = fs.statSync(file).size; } catch {}
  if (/binary|apple|resource/.test(String(st.type ?? st.headType ?? ""))) {
    return { binary: { before: st.fileSize ? Number(st.fileSize) : null, after: size } };
  }
  if (st.action === "delete") return { deleted: true };
  if (st.action === "add" || st.action === "branch" || (!st.haveRev && !st.action)) {
    let text = "";
    try { text = fs.readFileSync(file, "utf8"); } catch {}
    const lines = text.split(/\r?\n/).slice(0, 1500);
    return { lines: ["@@ new file @@", ...lines.map((x, i) => ({ o: null, n: i + 1, t: "+", x }))] };
  }
  // Opened files diff against the revision they came from; a file changed
  // without being checked out is diffed the same way, forced.
  const r = await p4(["diff", "-du3", ...(st.action ? [] : ["-f"]), arg(p)], o, { raw: true });
  const c = classify(r);
  if (c) throw fail(c);
  const lines = parseDiff(r.text ?? "");
  return { lines: lines.length ? lines : ["@@ no changes to its text @@"] };
}

// One changelist, any one: what a `CL 255` link in a session opens when the
// change is not one of this workspace's pending lists. Read only.
async function panelDescribe({ change }) {
  const { run } = await bound();
  const n = Number(change);
  if (!Number.isInteger(n) || n <= 0) throw Object.assign(new Error("not a changelist number"), { code: "failed" });
  let r = await run(["describe", "-s", "-m", "200", String(n)]);
  let row = r.rows.find((x) => x.change);
  if (!row) throw Object.assign(new Error(said(r) || `There is no changelist ${n}.`), { code: "failed" });
  // A shelf lists no files until asked for its shelved ones.
  const shelved = row.shelved !== undefined && row.status === "pending";
  if (shelved && row.depotFile0 === undefined) {
    r = await run(["describe", "-s", "-S", "-m", "200", String(n)]);
    row = r.rows.find((x) => x.change) ?? row;
  }
  const files = [];
  for (let i = 0; row["depotFile" + i] !== undefined; i++) {
    files.push({ depot: row["depotFile" + i], a: row["action" + i], rev: Number(row["rev" + i]) || null });
  }
  return {
    change: Number(row.change), user: row.user, client: row.client, status: shelved ? "shelved" : row.status,
    time: Number(row.time) || null, desc: String(row.desc ?? "").trim(), files,
  };
}

// What Get latest would bring, without bringing it: `sync -n`. A file of
// yours that is open and behind comes back as a message, not a row, so
// those are collected by depot path and marked.
async function panelSyncPreview() {
  const { client, run } = await bound();
  const r = await run(["sync", "-n", `//${client}/...`], { maxwait: 120 });
  const yours = new Set();
  for (const m of r.lines) {
    const hit = /^(\/\/[^#]+)#\d+ - must resolve/.exec(m);
    if (hit) yours.add(hit[1]);
  }
  const rows = r.rows.filter((x) => x.depotFile && x.action);
  const files = rows.slice(0, 500).map((x) => ({
    depot: x.depotFile, a: x.action, rev: Number(x.rev) || null,
    size: x.fileSize ? Number(x.fileSize) : null, yours: yours.has(x.depotFile),
  }));
  for (const d of yours) if (!rows.some((x) => x.depotFile === d)) files.push({ depot: d, a: "opened", rev: null, size: null, yours: true });
  return { files, total: rows.length };
}

// Files in this workspace's view that someone else has open, from any
// client: whose, where, for what, and whether they hold its lock.
async function panelOthers() {
  const { client, run } = await bound();
  const r = await run(["opened", "-a", `//${client}/...`], { maxwait: 120 });
  const rows = r.rows.filter((x) => x.depotFile && x.client !== client);
  return {
    total: rows.length,
    files: rows.slice(0, 500).map((x) => ({
      depot: x.depotFile, user: x.user, client: x.client, a: x.action,
      change: x.change, lock: /\+\w*l/.test(String(x.type ?? "")) || x.ourLock !== undefined,
    })),
  };
}

// One stream: what it is and its latest submits. What a `//Runner/main` link
// in a session opens. Read only.
async function panelStream({ stream }) {
  const { o, run } = await bound();
  if (typeof stream !== "string" || !/^\/\/[A-Za-z0-9_][\w.-]*\/[A-Za-z0-9_][\w.-]*$/.test(stream)) {
    throw Object.assign(new Error("not a stream name"), { code: "failed" });
  }
  const spec = (await p4(["stream", "-o", stream], o)).rows[0] ?? {};
  // `stream -o` of an unknown name answers a template; a real one has been updated.
  if (!spec.Update) throw Object.assign(new Error(`There is no stream ${stream}.`), { code: "failed" });
  const r = await run(["changes", "-s", "submitted", "-l", "-m", "30", `${stream}/...`]);
  return {
    stream, type: spec.Type ?? null, parent: spec.Parent && spec.Parent !== "none" ? spec.Parent : null,
    changes: r.rows.filter((x) => x.change).map((x) => ({
      change: Number(x.change), user: x.user, time: Number(x.time) || null, desc: String(x.desc ?? "").trim(),
    })),
  };
}

// Shelved changelists that touch this workspace's files, anyone's, newest
// first. Read only: shelving and unshelving are not panel verbs.
async function panelShelves() {
  const { client, run } = await bound();
  const r = await run(["changes", "-s", "shelved", "-l", "-m", "50", `//${client}/...`]);
  return r.rows.filter((x) => x.change).map((x) => ({
    change: Number(x.change), user: x.user, client: x.client,
    time: Number(x.time) || null, desc: String(x.desc ?? "").trim(),
  }));
}

// ── panel writes: each one a person's click ──
const said = (r) => r.lines.filter(Boolean).slice(0, 3).join(" ");

async function panelCheckout({ paths }) {
  const { run, abs } = await bound();
  if (!Array.isArray(paths) || !paths.length || paths.length > 200) throw Object.assign(new Error("between 1 and 200 files"), { code: "failed" });
  // `reconcile` opens each file for what happened to it: edit, add or delete.
  const r = await run(["reconcile", "-f", "-e", "-a", "-d"], { input: paths.map(abs).join("\n") + "\n" });
  return { opened: r.rows.filter((x) => x.clientFile).length, said: said(r) };
}

async function panelReopen({ path: p, change }) {
  const { run, arg } = await bound();
  const r = await run(["reopen", "-c", changeArg(change), arg(p)]);
  if (!r.rows.some((x) => x.depotFile)) throw Object.assign(new Error(said(r) || "Perforce did not move it"), { code: "failed" });
  return { said: said(r) };
}

async function changeSpec(run, change, desc) {
  const spec = (await run(["change", "-o", ...(change ? [String(Number(change))] : [])])).rows[0];
  if (!spec) throw Object.assign(new Error("Perforce gave no changelist form"), { code: "failed" });
  const files = Object.keys(spec).filter((k) => /^Files\d+$/.test(k)).map((k) => spec[k]);
  const form = [
    `Change: ${spec.Change}`, `Client: ${spec.Client}`, `User: ${spec.User}`, `Status: ${spec.Status}`,
    "Description:", ...String(desc).trim().split(/\r?\n/).map((l) => "\t" + l),
    ...(change && files.length ? ["Files:", ...files.map((f) => "\t" + f)] : []),
    "",
  ].join("\n");
  return form;
}

async function panelNewChange({ desc }) {
  const { run } = await bound();
  const form = await changeSpec(run, null, desc || "New changelist");
  const r = await pipe(["change", "-i"], form);
  const m = r.match(/Change (\d+) created/);
  if (!m) throw Object.assign(new Error(r.trim() || "Perforce did not make the changelist"), { code: "failed" });
  return { change: Number(m[1]) };
}

async function panelSetDesc({ change, desc }) {
  const { run } = await bound();
  if (change === "default") return { kept: true }; // p4 keeps no description on the default changelist
  if (!String(desc ?? "").trim()) throw Object.assign(new Error("A changelist needs a description"), { code: "failed" });
  const form = await changeSpec(run, change, desc);
  const r = await pipe(["change", "-i"], form);
  if (!/Change \d+ updated/.test(r)) throw Object.assign(new Error(r.trim() || "Perforce did not save it"), { code: "failed" });
  return { said: r.trim() };
}

/** Feed `input` to a p4 command's stdin, plain text out (`change -i`). */
async function pipe(args, input) {
  const { root, client } = await bound();
  return new Promise((resolve) => {
    const env = { ...process.env, PWD: root, P4CLIENT: client };
    const child = spawn("p4", ["-c", client, "-vnet.maxwait=60", ...args], { cwd: root, env, windowsHide: true });
    let out = "";
    // A server that accepts the connection and then hangs: stop it.
    const timer = setTimeout(() => { out += "\np4 did not answer in 90 seconds"; child.kill(); }, 90000);
    child.stdout.setEncoding("utf8").on("data", (d) => (out += d));
    child.stderr.setEncoding("utf8").on("data", (d) => (out += d));
    child.on("error", (e) => { clearTimeout(timer); resolve(String(e.message)); });
    child.on("close", () => { clearTimeout(timer); resolve(out); });
    child.stdin.end(input);
  });
}

async function panelRevert({ path: p }) {
  const { run, arg } = await bound();
  const r = await run(["revert", arg(p)]);
  if (!r.rows.some((x) => x.depotFile)) throw Object.assign(new Error(said(r) || "Perforce did not revert it"), { code: "failed" });
  return { said: said(r) };
}

async function panelSync() {
  const { client, run, rel } = await bound();
  const r = await run(["sync", `//${client}/...`], { maxwait: 600 });
  wholeCache.clear();
  const got = r.rows.filter((x) => x.depotFile).length;
  const u = await run(["fstat", "-Ru", "-Ro", "-T", "clientFile", `//${client}/...`]);
  return { files: got, resolve: u.rows.map((x) => rel(x.clientFile)).filter(Boolean), said: got ? "" : said(r) };
}

async function panelResolve({ path: p }) {
  const { run, arg } = await bound();
  const file = arg(p);
  await run(["resolve", "-am", file]);
  const left = (await run(["fstat", "-Ru", "-T", "clientFile", file])).rows.length > 0;
  return { merged: !left, conflict: left };
}

// A real conflict: write the three versions out and open the user's merge
// tool (P4MERGE, else p4merge on PATH). When it closes with the merged file
// saved, the panel accepts it (`resolve -ay`, the workspace file now being
// the merge). Nothing is accepted if the tool is closed without saving.
async function panelMergeTool({ path: p }) {
  const { run, abs, arg, o } = await bound();
  const file = abs(p);
  const pre = (await run(["resolve", "-n", arg(p)])).rows.find((x) => x.clientFile || x.fromFile) ?? {};
  if (!pre.fromFile) throw Object.assign(new Error("Nothing to resolve in this file"), { code: "failed" });
  // Never the package's own folder: a file left there changes its digest.
  const dataDir = context.slate?.dataDir;
  if (!dataDir) throw Object.assign(new Error("This program has no data folder for the merge"), { code: "failed" });
  fs.mkdirSync(dataDir, { recursive: true });
  const dir = fs.mkdtempSync(path.join(dataDir, "merge-"));
  const base = path.join(dir, "base"), theirs = path.join(dir, "theirs");
  const tool = process.env.P4MERGE || "p4merge";
  let code, before;
  try {
    await run(["print", "-q", "-o", base, `${pre.baseFile ?? pre.fromFile}#${pre.baseRev ?? pre.startFromRev}`]);
    await run(["print", "-q", "-o", theirs, `${pre.fromFile}#${pre.endFromRev}`]);
    before = fs.statSync(file).mtimeMs;
    code = await new Promise((resolve) => {
      const child = spawn(tool, [base, theirs, file, file], { cwd: o.cwd, windowsHide: false });
      child.on("error", () => resolve(-1));
      child.on("close", (c) => resolve(c));
    });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  if (code === -1) throw Object.assign(new Error(`Could not start ${tool}. Install P4Merge, or set P4MERGE to your merge tool.`), { code: "tool-missing" });
  if (fs.statSync(file).mtimeMs === before) return { merged: false };
  await run(["resolve", "-ay", arg(p)]);
  return { merged: true };
}

async function panelSubmit({ change, desc }) {
  const { run } = await bound();
  const text = String(desc ?? "").trim();
  if (!text) throw Object.assign(new Error("A submit needs a description"), { code: "failed" });
  const r = change === "default"
    ? await run(["submit", "-d", text], { maxwait: 600 })
    : (await panelSetDesc({ change, desc: text }), await run(["submit", "-c", changeArg(change)], { maxwait: 600 }));
  wholeCache.clear();
  const done = r.rows.find((x) => x.submittedChange);
  if (!done) throw Object.assign(new Error(said(r) || "Perforce did not submit it"), { code: "failed" });
  return { change: Number(done.submittedChange) };
}

// ── protocol ───────────────────────────────────────────────────────────────

const ops = {
  detect, snapshot, prepareEdit, agentContext,
  panelState, panelDiff, panelDescribe, panelSyncPreview, panelOthers, panelShelves, panelStream,
  panelCheckout, panelReopen, panelNewChange, panelSetDesc, panelRevert, panelSync, panelResolve, panelMergeTool, panelSubmit,
};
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

