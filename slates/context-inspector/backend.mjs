// Context Inspector — the helper behind the slate.
//
// Scans what Claude Code, Codex and Muse load: your ~/.claude, the plugins you have installed,
// your Starling projects, and every git repo inside any extra folders you add. It also makes
// the few edits the slate offers: turning a plugin on or off in a repo's
// .claude/settings.json, and changing a skill's or agent's frontmatter. Every
// write keeps a backup in the slate's data folder, and the last writes can be undone.
//
// Protocol: newline-delimited JSON on stdin/stdout (see Starling's slate_guide
// `packages`). stdout is the protocol, so log with console.error only.

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import os from "node:os";
import crypto from "node:crypto";
import { spawn, execFile } from "node:child_process";

const HOME = os.homedir();
const CLAUDE = path.join(HOME, ".claude");
const tilde = (p) => (p && p.startsWith(HOME) ? "~" + p.slice(HOME.length) : p);
const expand = (p) => (p.startsWith("~") ? path.join(HOME, p.slice(1)) : p);
const tok = (bytes) => Math.round(bytes / 4);

let context = null;
let lastScan = null;
// Paths the slate may read or write: everything the last scan reported, nothing else.
let readable = new Set();
let writable = new Set();
// A scan collects into these and swaps them in when it's done, so the allowlists are never empty mid-scan.
let R = new Set(), W = new Set();
const undoStack = [];

// ── small fs helpers ─────────────────────────────────────────────────────────
async function exists(p) { try { await fsp.access(p); return true; } catch { return false; } }
async function isDir(p) { try { return (await fsp.stat(p)).isDirectory(); } catch { return false; } }
async function readText(p) { try { return await fsp.readFile(p, "utf8"); } catch { return null; } }
async function readJson(p) { const t = await readText(p); if (t == null) return null; try { return JSON.parse(t); } catch { return { __unparsed: true }; } }
async function ls(p) { try { return await fsp.readdir(p, { withFileTypes: true }); } catch { return []; } }
const hash = (s) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 7);
const lines = (s) => (s ? s.split("\n").length - (s.endsWith("\n") ? 1 : 0) : 0);

// ── frontmatter ──────────────────────────────────────────────────────────────
// Where the value starting on line i ends: indented lines continue it, and so do blank lines that
// more indented lines follow (a paragraph break inside a > or | block). Returns the next line's index.
function valueEnd(body, i) {
  let j = i + 1;
  while (j < body.length) {
    if (/^\s+\S/.test(body[j])) { j++; continue; }
    if (/^\s*$/.test(body[j])) { let k = j; while (k < body.length && /^\s*$/.test(body[k])) k++; if (k < body.length && /^\s+\S/.test(body[k])) { j = k; continue; } }
    break;
  }
  return j;
}
function frontmatter(text) {
  const out = {};
  if (!text || !text.startsWith("---")) return out;
  const end = text.indexOf("\n---", 3);
  if (end < 0) return out;
  const body = text.slice(text.indexOf("\n") + 1, end).split("\n");
  for (let i = 0; i < body.length; i++) {
    const m = /^([A-Za-z][\w-]*):\s*(.*)$/.exec(body[i]);
    if (!m) continue;
    let [, key, val] = m;
    if (val === ">" || val === "|" || val === ">-" || val === "|-") {
      const end = valueEnd(body, i), lines = body.slice(i + 1, end).map((l) => l.trim());
      i = end - 1;
      val = val.startsWith(">") ? lines.join(" ").replace(/ {2,}/g, " ").trim() : lines.join("\n");
    } else if (val !== "" && /^\s+\S/.test(body[i + 1] ?? "") && !/^["'\[]/.test(val)) {
      // A plain scalar that wraps onto indented lines.
      const end = valueEnd(body, i), parts = [val, ...body.slice(i + 1, end).map((l) => l.trim()).filter(Boolean)];
      i = end - 1;
      val = parts.join(" ");
    } else if (val === "" && /^\s+-\s/.test(body[i + 1] ?? "")) {
      const items = [];
      while (i + 1 < body.length && /^\s+-\s/.test(body[i + 1])) items.push(body[++i].replace(/^\s+-\s+/, "").replace(/^["']|["']$/g, ""));
      val = items;
    } else if (/^\[.*\]$/.test(val)) {
      val = val.slice(1, -1).split(",").map((x) => x.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
    } else if (/^".*"$/.test(val)) {
      try { val = JSON.parse(val); } catch { val = val.slice(1, -1); }
    } else if (/^'.*'$/.test(val)) {
      val = val.slice(1, -1).replace(/''/g, "'");
    }
    out[key] = val;
  }
  return out;
}

// One markdown item (a skill's SKILL.md, an agent, a command, an output style).
async function mdItem(kind, name, file, extra = {}) {
  const text = await readText(file);
  if (text == null) return null;
  const fm = frontmatter(text);
  R.add(file);
  return {
    kind, name: fm.name && kind !== "command" ? fm.name : name, file: tilde(file), abs: file, real: await fsp.realpath(file).catch(() => file),
    description: fm.description ?? "", hash: hash(text), lines: lines(text), bytes: Buffer.byteLength(text),
    mtime: (await fsp.stat(file)).mtimeMs, ...extra,
  };
}

async function skillsIn(dir, extra) {
  const out = [];
  for (const d of await ls(dir)) {
    if (!d.isDirectory() && !d.isSymbolicLink()) continue;
    const f = path.join(dir, d.name, "SKILL.md");
    const it = await mdItem("skill", d.name, f, { ...extra, files: (await ls(path.join(dir, d.name))).length });
    if (it) out.push(it);
  }
  return out;
}
async function mdFilesIn(dir, kind, extra) {
  const out = [];
  for (const d of await ls(dir)) {
    if (!d.isFile() || !d.name.endsWith(".md")) continue;
    const it = await mdItem(kind, d.name.replace(/\.md$/, ""), path.join(dir, d.name), extra);
    if (it) out.push(it);
  }
  return out;
}

// Hooks from a settings.json or a plugin's hooks.json.
function hooksFrom(json, source, root) {
  const out = [];
  const hooks = json?.hooks && typeof json.hooks === "object" ? json.hooks : {};
  for (const [event, groups] of Object.entries(hooks)) {
    for (const g of Array.isArray(groups) ? groups : []) {
      for (const h of Array.isArray(g?.hooks) ? g.hooks : []) {
        const cmd = String(h.command ?? h.url ?? "");
        const script = (cmd.match(/[\w.-]+\.(?:sh|mjs|js|py|ts|ps1)/) ?? [cmd.split(/\s+/)[0]])[0];
        // ${CLAUDE_PLUGIN_ROOT} and $CLAUDE_PROJECT_DIR are where the script lives; resolve them when we can.
        const m = cmd.match(/(?:\$\{?CLAUDE_PLUGIN_ROOT\}?|\$\{?CLAUDE_PROJECT_DIR\}?|~)?\/?[\w./-]+\.(?:sh|mjs|js|py|ts|ps1)/);
        let file = null;
        if (m && root) file = m[0].replace(/^\$\{?CLAUDE_(?:PLUGIN_ROOT|PROJECT_DIR)\}?/, root).replace(/^~/, HOME);
        if (file && !path.isAbsolute(file)) file = path.join(root, file);
        if (file && fs.existsSync(file)) R.add(file); else file = null;
        // What a SessionStart or UserPromptSubmit hook prints on stdout is added to the conversation.
        out.push({ kind: "hook", name: script, event, matcher: g.matcher ?? "", command: cmd, source, file: file ? tilde(file) : null, addsContext: event === "SessionStart" || event === "UserPromptSubmit" });
      }
    }
  }
  return out;
}

// Instruction files and their first-level @imports.
async function instructions(root) {
  const files = [];
  for (const rel of ["CLAUDE.md", "AGENTS.md", "CLAUDE.local.md", ".claude/CLAUDE.md"]) {
    const abs = path.join(root, rel);
    const text = await readText(abs);
    if (text == null) continue;
    R.add(abs);
    const imports = [];
    for (const m of text.matchAll(/(?:^|\s)@((?:~\/|\.{0,2}\/)?[\w./-]+\.\w+)/gm)) {
      const target = m[1].startsWith("~/") ? expand(m[1]) : path.resolve(root, m[1]);
      const t = await readText(target);
      if (t != null) R.add(target);
      imports.push({ ref: m[1], file: tilde(target), abs: target, exists: t != null, bytes: t ? Buffer.byteLength(t) : 0, lines: lines(t), hash: t ? hash(t) : null,
        mtime: t ? (await fsp.stat(target)).mtimeMs : null, shared: target.startsWith(root + path.sep) ? path.relative(root, target) : tilde(target) });
    }
    const bytes = Buffer.byteLength(text);
    files.push({ rel, file: tilde(abs), abs, bytes, lines: lines(text), hash: hash(text), imports,
      stub: lines(text) <= 8 && imports.length > 0 });
  }
  return files;
}

// .claude/rules/**/*.md load on their own. A rule with `paths:` in its frontmatter loads only
// while Claude works on matching files; one without loads at the start of every session.
async function rulesIn(dir, base = dir) {
  const out = [];
  for (const d of (await ls(dir)).sort((a, b) => a.name.localeCompare(b.name))) {
    const f = path.join(dir, d.name);
    if (d.isDirectory()) { out.push(...(await rulesIn(f, base))); continue; }
    if (!d.name.endsWith(".md")) continue;
    const text = await readText(f);
    if (text == null) continue;
    R.add(f);
    const fm = frontmatter(text);
    const paths = fm.paths ?? fm.globs ?? null;
    out.push({ kind: "rule", name: path.relative(base, f), rel: ".claude/rules/" + path.relative(base, f), file: tilde(f), abs: f, bytes: Buffer.byteLength(text), lines: lines(text), hash: hash(text),
      paths: paths ? [].concat(paths) : null, startup: !paths });
  }
  return out;
}
const memSlug = (abs) => abs.replace(/[^a-zA-Z0-9]/g, "-");
async function memory(abs) {
  const dir = path.join(CLAUDE, "projects", memSlug(abs), "memory");
  const files = [];
  for (const d of await ls(dir)) {
    if (!d.isFile()) continue;
    const f = path.join(dir, d.name);
    const st = await fsp.stat(f);
    R.add(f);
    files.push({ name: d.name, file: tilde(f), abs: f, bytes: st.size, mtime: st.mtimeMs });
  }
  return { dir: tilde(dir), abs: dir, files: files.sort((a, b) => (b.name === "MEMORY.md") - (a.name === "MEMORY.md") || a.name.localeCompare(b.name)) };
}

// MCP servers a project entry in ~/.claude.json carries. Starling adds its own
// two (loopback http) to every project it opens; those are reported apart.
function localMcp(entry) {
  const own = [], starling = [];
  for (const [name, cfg] of Object.entries(entry?.mcpServers ?? {})) {
    const url = String(cfg?.url ?? "");
    if (/^http:\/\/127\.0\.0\.1:\d+\/(starling|mcp)\//.test(url)) starling.push(name);
    else own.push({ name, type: cfg?.type ?? (cfg?.command ? "stdio" : "?"), source: "local" });
  }
  return { own, starling };
}

// ── plugins ──────────────────────────────────────────────────────────────────
async function pluginContents(installPath) {
  if (!installPath || !(await isDir(installPath))) return null;
  const src = "plugin";
  const hooksJson = await readJson(path.join(installPath, "hooks", "hooks.json"));
  if (hooksJson) R.add(path.join(installPath, "hooks", "hooks.json"));
  return {
    skills: await skillsIn(path.join(installPath, "skills"), { scope: src }),
    agents: await mdFilesIn(path.join(installPath, "agents"), "agent", { scope: src }),
    commands: await mdFilesIn(path.join(installPath, "commands"), "command", { scope: src }),
    styles: await mdFilesIn(path.join(installPath, "output-styles"), "style", { scope: src }),
    hooks: hooksFrom(hooksJson, "plugin", installPath),
  };
}

// ── other agents: Codex and Muse ─────────────────────────────────────────────
// What each one reads was checked by asking the agent itself in a real repo
// (Codex 0.164, Muse Code 1.4): Codex reads AGENTS.md, not CLAUDE.md; Muse reads
// AGENTS.md, else CLAUDE.md, and only in a workspace you have trusted.
function onPath(bin) {
  const dirs = (process.env.PATH ?? "").split(path.delimiter).concat(["/opt/homebrew/bin", "/usr/local/bin", path.join(HOME, ".local/bin")]);
  for (const dir of dirs) { try { fs.accessSync(path.join(dir, bin), fs.constants.X_OK); return path.join(dir, bin); } catch {} }
  return null;
}
function run(bin, args, timeout = 8000) {
  return new Promise((resolve) => execFile(bin, args, { timeout, cwd: os.tmpdir(), maxBuffer: 16 << 20 }, (err, stdout) => resolve(err ? null : stdout)));
}
async function pool(items, n, fn) {
  let i = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => { while (i < items.length) await fn(items[i++]); }));
}
async function fileInfo(abs) {
  const text = await readText(abs);
  if (text == null) return null;
  R.add(abs);
  return { rel: path.basename(abs), file: tilde(abs), abs, bytes: Buffer.byteLength(text), lines: lines(text), hash: hash(text), mtime: (await fsp.stat(abs)).mtimeMs };
}
// Just enough TOML for Codex's config: top-level keys and [table] / [table."quoted"] headers.
function tomlLite(text) {
  const out = { top: {}, tables: {} };
  let cur = out.top;
  for (const raw of (text ?? "").split("\n")) {
    const line = raw.trim();
    if (!line || line.startsWith("#")) continue;
    const h = /^\[([^\]]+)\]$/.exec(line);
    if (h) { cur = out.tables[h[1]] = {}; continue; }
    const kv = /^([\w.-]+|"[^"]+")\s*=\s*(.+)$/.exec(line);
    if (kv) { let v = kv[2].trim(); try { v = JSON.parse(v); } catch {} cur[kv[1].replace(/"/g, "")] = v; }
  }
  return out;
}

async function codexGlobal() {
  const bin = onPath("codex"), home = path.join(HOME, ".codex");
  if (!bin && !(await isDir(home))) return null;
  const cfgPath = path.join(home, "config.toml");
  const cfg = tomlLite(await readText(cfgPath));
  R.add(cfgPath);
  const mcp = [], trust = {};
  for (const [t, v] of Object.entries(cfg.tables)) {
    let m = /^mcp_servers\.("?)(.+)\1$/.exec(t);
    if (m) mcp.push({ name: m[2], type: v.url ? "http" : "stdio", source: "~/.codex/config.toml", starling: /127\.0\.0\.1:\d+\/starling\//.test(String(v.url ?? "")) });
    m = /^projects\."(.+)"$/.exec(t);
    if (m) trust[m[1]] = v.trust_level ?? null;
  }
  let instructions = [];
  for (const rel of ["AGENTS.override.md", "AGENTS.md"]) { const it = await fileInfo(path.join(home, rel)); if (it) { instructions = [it]; break; } }
  return {
    installed: !!bin, bin: tilde(bin), home: "~/.codex", config: tilde(cfgPath), model: cfg.top.model ?? null,
    docCap: Number(cfg.top.project_doc_max_bytes) || 32768, instructions, mcp, trust,
    skills: [...(await skillsIn(path.join(home, "skills", ".system"), { scope: "built-in", from: "~/.codex/skills/.system" })),
      ...editable(await skillsIn(path.join(home, "skills"), { scope: "user", from: "~/.codex/skills" })),
      ...editable(await skillsIn(path.join(HOME, ".agents", "skills"), { scope: "user", from: "~/.agents/skills" }))],
  };
}
async function codexRepo(abs, g) {
  let instructions = [];
  for (const rel of ["AGENTS.override.md", "AGENTS.md"]) { const it = await fileInfo(path.join(abs, rel)); if (it) { instructions = [it]; break; } }
  const cfgPath = path.join(abs, ".codex", "config.toml");
  const text = await readText(cfgPath);
  const cfg = text == null ? null : tomlLite(text);
  if (cfg) R.add(cfgPath);
  const trusted = g.trust[abs] === "trusted";
  return {
    trusted, trust: g.trust[abs] ?? null, instructions, truncated: instructions.some((f) => f.bytes > g.docCap),
    config: cfg ? { file: tilde(cfgPath), abs: cfgPath, keys: Object.keys(cfg.top), applies: trusted } : null,
    mcp: cfg ? Object.keys(cfg.tables).filter((t) => t.startsWith("mcp_servers.")).map((t) => ({ name: t.slice(12).replace(/"/g, ""), source: ".codex/config.toml" })) : [],
    skills: await editable(await skillsIn(path.join(abs, ".agents", "skills"), { scope: "repo", from: ".agents/skills" })),
  };
}
const editable = (items) => { for (const it of items) W.add(it.abs); return items; };

// Muse reports its own skills, with what each costs at startup; ask it rather than guess.
async function museSkills(bin, workspace, trustIt) {
  const args = ["skills", "list", "--json"];
  if (workspace) args.push("--workspace", workspace);
  if (trustIt) args.push("--trust-workspace");
  const out = await run(bin, args);
  if (!out) return null;
  try {
    return JSON.parse(out).skills.map((s) => {
      let file = s.path && s.path !== "built-in" ? s.path.replace(/^\$HOME/, HOME) : null;
      if (file && !path.isAbsolute(file)) file = workspace ? path.join(workspace, file) : null;
      if (file) R.add(file);
      const real = file ? fs.realpathSync.native?.(file) ?? file : null;
      return { real, kind: "skill", name: s.name, scope: s.scope === "bundled" ? "built-in" : s.scope, activation: s.activation, description: s.description ?? "",
        tokens: s.context_cost?.startup_estimated_tokens ?? null, file: file ? tilde(file) : null, abs: file };
    });
  } catch { return null; }
}
async function museGlobal() {
  const bin = onPath("muse");
  if (!bin) return null;
  const projects = (await readJson(path.join(HOME, ".config", "muse", "trust.json")))?.projects ?? {};
  const trust = Object.fromEntries(Object.entries(projects).map(([p, v]) => [p, v?.decision ?? null]));
  const skills = ((await museSkills(bin, null, false)) ?? []).filter((s) => s.scope !== "project");
  return { installed: true, bin: tilde(bin), trust, skills, config: "~/.config/muse" };
}
async function museRepo(abs, g) {
  const trusted = g.trust[abs] === "trusted";
  const bin = expand(g.bin);
  const actual = (await museSkills(bin, abs, false)) ?? [];
  const potential = trusted ? actual : ((await museSkills(bin, abs, true)) ?? []);
  let file = null;
  for (const rel of ["AGENTS.md", "CLAUDE.md"]) { file = await fileInfo(path.join(abs, rel)); if (file) break; }
  return {
    trusted, trust: g.trust[abs] ?? null,
    instructions: trusted && file ? [file] : [], wouldRead: !trusted && file ? [file] : [],
    skills: actual.filter((s) => s.scope === "project"), wouldSkills: trusted ? [] : potential.filter((s) => s.scope === "project"),
  };
}

// Claude Code's own list is the only place claude.ai connectors (from your account) show up. It starts
// your MCP servers to check their health, so it runs only when you ask, and the answer is kept.
async function checkConnectors() {
  const all = await claudeMcpList();
  if (!all) throw Object.assign(new Error("claude mcp list didn't answer"), { code: "failed" });
  const list = all.filter((m) => m.connector);
  const out = { at: Date.now(), list };
  await fsp.mkdir(dataDir(), { recursive: true });
  await fsp.writeFile(path.join(dataDir(), "connectors.json"), JSON.stringify(out));
  if (scanning) await scanning.catch(() => {});
  if (lastScan) { lastScan.agents.claude.connectors = list; lastScan.agents.claude.connectorsCheckedAt = out.at; }
  return out;
}
async function claudeMcpList() {
  const bin = onPath("claude");
  if (!bin) return null;
  const out = await run(bin, ["mcp", "list"], 30000);
  if (!out) return null;
  return out.split("\n").map((l) => /^(.+?): (.+?) - (✔|✗|⚠|!)\s*(.*)$/.exec(l.trim())).filter(Boolean).map(([, name, target, mark, status]) => ({
    name, connector: name.startsWith("claude.ai "), url: name.startsWith("claude.ai ") ? target.replace(/\s*\(HTTP\)$/, "") : null, status: mark === "✔" ? "connected" : status.toLowerCase() || "failed",
  }));
}

// Ask the agent itself what it was given, so the slate's picture can be checked against the real thing.
async function checkAgent({ repo, agent = "claude", roots }) {
  await ensureScan({ roots });
  if (!["claude", "codex", "muse"].includes(agent)) throw Object.assign(new Error(`unknown agent ${agent}`), { code: "unknown-agent" });
  const r = lastScan.repos.find((x) => x.id === repo);
  if (!r) throw Object.assign(new Error(`unknown repo ${repo}`), { code: "unknown-repo" });
  // Starting an agent in a repo runs that repo's hooks, as working there would. Do it only in
  // repos you've added to Starling, not in every repo inside an extra folder.
  if (r.from !== "starling") throw Object.assign(new Error(`${r.id} isn't one of your Starling projects; add it as a project to check it`), { code: "not-a-project" });
  const prompt = agent === "claude"
    ? 'Do not use tools. List every path that appears right after "Contents of " in your context, in order, one per line, including duplicates. Then a line with exactly ---. Then list, one per line, the other sources of instructions you can see in order: the output style by name, each MCP server that gave instructions, whether a skills list is present, and any hook output with its event name. Nothing else.'
    : "Answer only from what you were given at startup; do not run commands or read files. List the full path (or file name if you don't know the path) of every instruction document you were given, in order, one per line. Then a line with exactly ---. Then list any skills you can see, comma-separated. Nothing else.";
  const bin = onPath(agent);
  if (!bin) throw Object.assign(new Error(`${agent} isn't installed`), { code: "no-agent" });
  // It has to start in the repo's folder (that's what decides what the agent loads), but it must leave
  // nothing behind there: no saved session in the repo's history, nothing to resume later.
  const args = agent === "claude" ? ["-p", prompt, "--max-turns", "1", "--no-session-persistence", "--tools", "", "--strict-mcp-config"]
    : agent === "codex" ? ["exec", "--ephemeral", "--sandbox", "read-only", "--skip-git-repo-check", prompt]
    : ["exec", "--no-session-log", "--disable-shell", "--disable-write", "--disable-web-tools", prompt];
  const t0 = Date.now();
  const out = await new Promise((resolve) => execFile(bin, args, { cwd: r.abs, timeout: 180000, maxBuffer: 4 << 20 }, (err, stdout) => resolve(err && !stdout ? null : stdout)));
  if (out == null) throw Object.assign(new Error(`${agent} didn't answer`), { code: "failed" });
  const [head, tail = ""] = out.trim().split(/\n---\n/);
  return { agent, repo, ms: Date.now() - t0, files: head.split("\n").map((x) => x.trim().replace(/^[-*\d.)\s]+(?=\/|~|\w)/, "")).filter(Boolean).map((x) => tilde(x)), other: tail.split("\n").map((x) => x.trim()).filter(Boolean), at: Date.now() };
}

// ── the scan ─────────────────────────────────────────────────────────────────
// Overlapping requests share the scan that's already running, so two never fill the allowlists at once.
let scanning = null;
function scan(input) { return (scanning ??= runScan(input).finally(() => { scanning = null; })); }
async function runScan({ roots = [] } = {}) {
  const t0 = Date.now();
  mcpCache.clear();
  R = new Set();
  W = new Set();

  const claudeJson = (await readJson(path.join(HOME, ".claude.json"))) ?? {};
  const userSettingsPath = path.join(CLAUDE, "settings.json");
  const userSettings = (await readJson(userSettingsPath)) ?? {};
  R.add(userSettingsPath);
  W.add(userSettingsPath);

  // Installed plugins and what each one carries.
  const installed = (await readJson(path.join(CLAUDE, "plugins", "installed_plugins.json")))?.plugins ?? {};
  const plugins = {};
  for (const [key, list] of Object.entries(installed)) {
    const entries = Array.isArray(list) ? list : [];
    const user = entries.find((e) => e.scope === "user") ?? entries[0];
    const [name, marketplace] = key.split("@");
    plugins[key] = { key, name, marketplace, version: user?.version ?? null, installPath: tilde(user?.installPath ?? ""),
      installedFor: entries.map((e) => (e.scope === "user" ? "user" : tilde(e.projectPath))),
      contents: await pluginContents(user?.installPath) };
  }
  const ensurePlugin = (key) => {
    if (!plugins[key]) { const [name, marketplace] = key.split("@"); plugins[key] = { key, name, marketplace, version: null, installPath: null, installedFor: [], contents: null, missing: true }; }
    return plugins[key];
  };
  const enabled = (settings) => Object.entries(settings?.enabledPlugins ?? {}).map(([key, on]) => { ensurePlugin(key); return { key, on: !!on }; });

  // You.
  const userMemoryNote = await readText(path.join(CLAUDE, "CLAUDE.md"));
  const user = {
    path: "~/.claude",
    instructions: userMemoryNote == null ? [] : [{ rel: "CLAUDE.md", file: "~/.claude/CLAUDE.md", abs: path.join(CLAUDE, "CLAUDE.md"), bytes: Buffer.byteLength(userMemoryNote), lines: lines(userMemoryNote), hash: hash(userMemoryNote), imports: [] }],
    skills: await skillsIn(path.join(CLAUDE, "skills"), { scope: "user" }),
    agents: await mdFilesIn(path.join(CLAUDE, "agents"), "agent", { scope: "user" }),
    commands: await mdFilesIn(path.join(CLAUDE, "commands"), "command", { scope: "user" }),
    styles: await mdFilesIn(path.join(CLAUDE, "output-styles"), "style", { scope: "user" }),
    rules: await rulesIn(path.join(CLAUDE, "rules")),
    plugins: enabled(userSettings),
    hooks: hooksFrom(userSettings, "user", CLAUDE),
    mcp: Object.entries(claudeJson.mcpServers ?? {}).map(([name, cfg]) => ({ name, type: cfg?.type ?? (cfg?.command ? "stdio" : "?"), source: "user" })),
    settings: { file: "~/.claude/settings.json", abs: userSettingsPath, defaultMode: userSettings.permissions?.defaultMode ?? null,
      allow: (userSettings.permissions?.allow ?? []).length, outputStyle: userSettings.outputStyle ?? null, model: userSettings.model ?? null },
  };
  if (userMemoryNote != null) R.add(path.join(CLAUDE, "CLAUDE.md"));
  for (const it of [...user.skills, ...user.agents, ...user.commands, ...user.styles]) W.add(it.abs);

  // Repos: your Starling projects, plus every git repo directly inside each extra folder you add.
  // Worktrees (<repo>.worktrees/…) are counted on their repo rather than listed.
  const candidates = new Map();
  const isRepo = async (abs) => (await exists(path.join(abs, ".git"))) && !/\.worktrees(\/|$)/.test(abs);
  for (const p of (await readJson(path.join(appDir(), "workspace.json")))?.projects ?? []) {
    if (p?.path && (await isRepo(p.path))) candidates.set(p.path, { abs: p.path, root: path.dirname(p.path), from: "starling" });
  }
  for (const r of roots) {
    const root = expand(r);
    for (const d of await ls(root)) {
      const abs = path.join(root, d.name);
      if (d.isDirectory() && !d.name.startsWith(".") && !candidates.has(abs) && (await isRepo(abs))) candidates.set(abs, { abs, root, from: "root" });
    }
  }
  const repos = [];
  let starlingMcp = new Set();
  const taken = new Map();
  for (const c of [...candidates.values()].sort((x, y) => path.basename(x.abs).localeCompare(path.basename(y.abs)))) {
    try {
      const abs = c.abs, root = c.root;
      // Two repos with the same folder name get their parent folder added to tell them apart,
      // then a number if that still collides.
      let id = path.basename(abs);
      if (taken.has(id)) id = `${id} (${path.basename(root)})`;
      for (let n = 2; taken.has(id); n++) id = `${path.basename(abs)} (${path.basename(root)} ${n})`;
      taken.set(id, abs);
      const d = { name: id };
      const settingsPath = path.join(abs, ".claude", "settings.json");
      const localPath = path.join(abs, ".claude", "settings.local.json");
      const settings = await readJson(settingsPath);
      const local = await readJson(localPath);
      if (settings) { R.add(settingsPath); }
      W.add(settingsPath); // enabling a plugin may create it
      if (local) R.add(localPath);
      const mcpJson = await readJson(path.join(abs, ".mcp.json"));
      if (mcpJson) R.add(path.join(abs, ".mcp.json"));
      const lm = localMcp(claudeJson.projects?.[abs]);
      lm.starling.forEach((n) => starlingMcp.add(n));
      const wtDir = abs + ".worktrees";
      const worktrees = (await ls(wtDir)).filter((x) => x.isDirectory()).length;
      const repo = {
        id: d.name, name: d.name, path: tilde(abs), abs, root: tilde(root),
        instructions: await instructions(abs),
        skills: await skillsIn(path.join(abs, ".claude", "skills"), { scope: "repo", repo: d.name }),
        agents: await mdFilesIn(path.join(abs, ".claude", "agents"), "agent", { scope: "repo", repo: d.name }),
        commands: await mdFilesIn(path.join(abs, ".claude", "commands"), "command", { scope: "repo", repo: d.name }),
        plugins: [...enabled(settings).map((p) => ({ ...p, file: "settings.json" })), ...enabled(local).map((p) => ({ ...p, file: "settings.local.json" }))],
        hooks: [...hooksFrom(settings, "settings.json", abs), ...hooksFrom(local, "settings.local.json", abs)],
        mcp: [...Object.keys(mcpJson?.mcpServers ?? {}).map((name) => ({ name, source: ".mcp.json" })), ...lm.own],
        rules: await rulesIn(path.join(abs, ".claude", "rules")),
        outputStyle: local?.outputStyle ? { value: local.outputStyle, from: "settings.local.json" } : settings?.outputStyle ? { value: settings.outputStyle, from: "settings.json" } : userSettings.outputStyle ? { value: userSettings.outputStyle, from: "~/.claude/settings.json" } : null,
        settings: settings ? { file: tilde(settingsPath), abs: settingsPath, keys: Object.keys(settings) } : null,
        local: local ? { file: tilde(localPath), abs: localPath, keys: Object.keys(local), allow: (local.permissions?.allow ?? []).length } : null,
        settingsPath, memory: await memory(abs), worktrees,
      };
      for (const it of [...repo.skills, ...repo.agents, ...repo.commands]) W.add(it.abs);
      repo.from = c.from;
      repos.push(repo);
    } catch (e) {
      console.error("skipped", c.abs, e);
    }
  }
  for (const p of Object.values(plugins)) {
    for (const k of ["skills", "agents", "commands", "styles"]) for (const it of p.contents?.[k] ?? []) R.add(it.abs);
    const ip = p.installPath && expand(p.installPath);
    // A plugin's own docs: its manifest and any markdown at its top level.
    const docs = ip ? [".claude-plugin/plugin.json", ...(await ls(ip)).filter((d) => d.isFile() && d.name.endsWith(".md")).map((d) => d.name).sort((a, b) => (b === "README.md") - (a === "README.md") || a.localeCompare(b))] : [];
    for (const f of docs) if (await exists(path.join(ip, f))) { R.add(path.join(ip, f)); (p.docs ??= []).push(p.installPath + "/" + f); }
  }

  // A broken @import shaped like <marketplace>/<plugin>/<file> was probably meant to load
  // that file out of an installed plugin; say where it actually is.
  for (const repo of repos) for (const f of repo.instructions) for (const i of f.imports) {
    if (i.exists) continue;
    const m = /^([\w.-]+)\/([\w.-]+)\/(.+)$/.exec(i.ref);
    const p = m && plugins[`${m[2]}@${m[1]}`];
    if (p?.installPath && (await exists(path.join(expand(p.installPath), m[3])))) {
      i.pluginGuess = { plugin: p.key, file: p.installPath + "/" + m[3] };
      R.add(path.join(expand(p.installPath), m[3]));
    }
  }

  const managed = [];
  for (const f of ["/Library/Application Support/ClaudeCode/CLAUDE.md", "/Library/Application Support/ClaudeCode/managed-settings.json", "/etc/claude-code/CLAUDE.md", "/etc/claude-code/managed-settings.json"]) {
    const it = await fileInfo(f); if (it) managed.push(it);
  }
  const [codex, muse] = await Promise.all([codexGlobal(), museGlobal()]);
  const connectors = (await readJson(path.join(dataDir(), "connectors.json"))) ?? null;
  await pool(repos, 8, async (repo) => {
    if (codex) repo.codex = await codexRepo(repo.abs, codex);
    if (muse) repo.muse = await museRepo(repo.abs, muse);
  });
  const starlingProjects = (await readJson(path.join(appDir(), "workspace.json")))?.projects?.map((x) => ({ id: x.id, name: x.name, path: x.path })) ?? [];
  const agents = { claude: { installed: !!onPath("claude"), name: "Claude Code", managed, connectors: connectors?.list ?? [], connectorsCheckedAt: connectors?.at ?? null }, codex: codex && { ...codex, name: "Codex" }, muse: muse && { ...muse, name: "Muse" } };

  readable = R;
  writable = W;
  lastScan = { scannedAt: Date.now(), ms: Date.now() - t0, roots, home: "~", user, starling: { mcp: [...starlingMcp] }, plugins, repos, agents, starlingProjects: starlingProjects.map((x) => ({ ...x, path: tilde(x.path) })),
    project: context?.project?.root ?? null };
  return lastScan;
}

// ── edits ────────────────────────────────────────────────────────────────────
function dataDir() { return context?.slate?.dataDir ?? path.join(os.tmpdir(), "context-inspector"); }
async function backup(abs, before) {
  const dir = path.join(dataDir(), "backups");
  await fsp.mkdir(dir, { recursive: true });
  const name = `${new Date().toISOString().replace(/[:.]/g, "-")}-${memSlug(abs).slice(-80)}`;
  await fsp.writeFile(path.join(dir, name), before ?? "", "utf8");
  return path.join(dir, name);
}
async function write(abs, after, label) {
  if (!writable.has(abs)) { const e = new Error(`${tilde(abs)} is not something this slate edits`); e.code = "not-allowed"; throw e; }
  const before = await readText(abs);
  const bak = await backup(abs, before);
  await fsp.mkdir(path.dirname(abs), { recursive: true });
  await fsp.writeFile(abs, after, "utf8");
  undoStack.push({ abs, before, label, at: Date.now(), backup: bak });
  if (undoStack.length > 20) undoStack.shift();
  return { file: tilde(abs), backup: tilde(bak), label, undo: undoStack.length };
}

async function setPlugin({ target, key, on, roots }) {
  // target: "user" or a repo id from the last scan.
  await ensureScan({ roots });
  const abs = target === "user" ? path.join(CLAUDE, "settings.json") : lastScan.repos.find((r) => r.id === target)?.settingsPath;
  if (!abs) throw Object.assign(new Error(`unknown repo ${target}`), { code: "unknown-repo" });
  const text = await readText(abs);
  let json = {};
  if (text != null) { try { json = JSON.parse(text); } catch { throw Object.assign(new Error(`${tilde(abs)} isn't valid JSON; not touching it`), { code: "bad-json" }); } }
  json.enabledPlugins = { ...(json.enabledPlugins ?? {}), [key]: !!on };
  const indent = /^\{\n( +|\t)/.exec(text ?? "")?.[1] ?? "  ";
  const res = await write(abs, JSON.stringify(json, null, indent) + "\n", `${on ? "Enabled" : "Disabled"} ${key} in ${target === "user" ? "~/.claude" : target}`);
  emit("changed", { file: res.file });
  return res;
}

async function setFrontmatter({ file, fields, roots }) {
  await ensureScan({ roots });
  const abs = expand(file);
  if (!writable.has(abs)) throw Object.assign(new Error(`${tilde(abs)} is not something this slate edits`), { code: "not-allowed" });
  const text = await readText(abs);
  if (text == null || !text.startsWith("---")) throw Object.assign(new Error("no frontmatter to edit"), { code: "no-frontmatter" });
  const end = text.indexOf("\n---", 3);
  const head = text.slice(0, text.indexOf("\n") + 1);
  let body = text.slice(text.indexOf("\n") + 1, end).split("\n");
  for (const [key, value] of Object.entries(fields)) {
    if (!["name", "description"].includes(key)) continue;
    const line = `${key}: ${JSON.stringify(String(value))}`;
    const ix = body.findIndex((l) => l.startsWith(key + ":"));
    if (ix < 0) { body.push(line); continue; }
    // Drop the value's continuation lines (a folded or literal block, or a plain value that wraps) along with the key line.
    const n = valueEnd(body, ix) - ix;
    body.splice(ix, n, line);
  }
  const res = await write(abs, head + body.join("\n") + text.slice(end), `Edited ${Object.keys(fields).join(" and ")} of ${tilde(abs)}`);
  emit("changed", { file: res.file });
  return res;
}

async function undo() {
  const last = undoStack.pop();
  if (!last) throw Object.assign(new Error("nothing to undo"), { code: "empty" });
  if (last.before == null) await fsp.rm(last.abs, { force: true });
  else await fsp.writeFile(last.abs, last.before, "utf8");
  emit("changed", { file: tilde(last.abs) });
  return { undid: last.label, file: tilde(last.abs), remaining: undoStack.length };
}

// ── reading and comparing ────────────────────────────────────────────────────
// The helper restarts when the package changes; rescan before trusting an empty allowlist.
async function ensureScan(input) { if (scanning) await scanning; else if (!lastScan) await scan({ roots: input?.roots ?? [] }); }

async function read({ file, roots }) {
  await ensureScan({ roots });
  const abs = expand(file);
  if (!readable.has(abs)) throw Object.assign(new Error(`${file} wasn't in the last scan`), { code: "not-allowed" });
  const text = await readText(abs);
  return { file: tilde(abs), text: text ?? "", bytes: text ? Buffer.byteLength(text) : 0 };
}

// A line diff (LCS), enough for instruction files and skills.
async function diff({ a, b, roots }) {
  const [A, B] = await Promise.all([read({ file: a, roots }), read({ file: b, roots })]);
  const x = A.text.split("\n"), y = B.text.split("\n");
  if (x.length * y.length > 9e6) throw Object.assign(new Error("files too large to compare here"), { code: "too-large" });
  const m = x.length, n = y.length;
  const dp = Array.from({ length: m + 1 }, () => new Uint32Array(n + 1));
  for (let i = m - 1; i >= 0; i--) for (let j = n - 1; j >= 0; j--) dp[i][j] = x[i] === y[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
  const ops = [];
  let i = 0, j = 0;
  while (i < m && j < n) {
    if (x[i] === y[j]) { ops.push([" ", x[i]]); i++; j++; }
    else if (dp[i + 1][j] >= dp[i][j + 1]) ops.push(["-", x[i++]]);
    else ops.push(["+", y[j++]]);
  }
  while (i < m) ops.push(["-", x[i++]]);
  while (j < n) ops.push(["+", y[j++]]);
  // Keep changed lines with two lines of context; collapse the rest.
  const keep = ops.map((o, k) => o[0] !== " " || ops.slice(Math.max(0, k - 2), k + 3).some((p) => p[0] !== " "));
  const hunks = [];
  let skipped = 0;
  ops.forEach((o, k) => { if (keep[k]) { if (skipped) hunks.push(["…", `${skipped} unchanged lines`]); skipped = 0; hunks.push(o); } else skipped++; });
  if (skipped) hunks.push(["…", `${skipped} unchanged lines`]);
  return { a: A.file, b: B.file, added: ops.filter((o) => o[0] === "+").length, removed: ops.filter((o) => o[0] === "-").length, lines: hunks };
}

// Show a file or folder in Finder. Files are read in the slate itself, never handed
// to whatever app the OS associates with .md.
async function reveal({ file, roots }) {
  await ensureScan({ roots });
  const abs = expand(file);
  if (!readable.has(abs) && !writable.has(abs) && !(await isDir(abs))) throw Object.assign(new Error("not in the last scan"), { code: "not-allowed" });
  const cmd = process.platform === "darwin" ? "open" : process.platform === "win32" ? "explorer" : "xdg-open";
  const args = process.platform === "darwin" ? ["-R", abs] : [path.dirname(abs)];
  const child = spawn(cmd, args, { detached: true, stdio: "ignore" });
  child.on("error", (e) => console.error("reveal:", e.message));
  child.unref();
  return { revealed: tilde(abs) };
}

// ── Starling ─────────────────────────────────────────────────────────────────
// The app's data folder holds workspace.json (projects) and mcp-endpoint.json (the
// MCP server Starling gives every agent). The slate's own folder sits inside it.
function appDir() {
  for (let d = context?.slate?.dir; d && d !== path.dirname(d); d = path.dirname(d)) if (fs.existsSync(path.join(d, "workspace.json"))) return d;
  return context?.slate?.dir ?? os.tmpdir();
}
async function starlingTool(name, args) {
  const ep = await readJson(path.join(appDir(), "mcp-endpoint.json"));
  if (!ep?.port || !ep?.token) throw Object.assign(new Error("Starling's MCP endpoint isn't available"), { code: "no-endpoint" });
  const c = await mcpHttp(`http://127.0.0.1:${ep.port}/starling/${ep.token}`);
  try {
    const r = await c.rpc("tools/call", { name, arguments: args });
    const text = (r?.content ?? []).map((x) => x.text).join("\n");
    if (r?.isError) throw new Error(text || "failed");
    return text;
  } finally { c.close(); }
}
// Starling's own command-line tool: `starling <path>` opens any file in the running Starling, in
// the project that holds it or, for a file outside every project, in a tab of its own.
async function starlingCli() {
  const cands = [];
  const ep = await readJson(path.join(appDir(), "cli-endpoint.json"));
  if (ep?.pid) { const exe = (await run("/bin/ps", ["-o", "comm=", "-p", String(ep.pid)], 3000))?.trim(); if (exe && path.isAbsolute(exe)) cands.push(path.join(path.dirname(exe), "starling")); }
  const onp = onPath("starling");
  if (onp) cands.push(onp);
  cands.push("/Applications/Starling.app/Contents/MacOS/starling", path.join(HOME, "Applications", "Starling.app", "Contents", "MacOS", "starling"));
  for (const c of cands) { try { fs.accessSync(c, fs.constants.X_OK); return c; } catch {} }
  return null;
}
// Open a file in Starling's editor: through the CLI when it's there, else through the project's MCP tool.
async function openInStarling({ file, roots }) {
  await ensureScan({ roots });
  const abs = expand(file);
  if (!readable.has(abs) && !writable.has(abs)) throw Object.assign(new Error(`${tilde(abs)} wasn't in the last scan`), { code: "not-allowed" });
  const cli = await starlingCli();
  if (cli) {
    const res = await new Promise((resolve) => execFile(cli, [abs], { timeout: 15000 }, (err, _o, se) => resolve(err ? String(se || err.message) : null)));
    if (res == null) return { file: tilde(abs), via: "cli" };
    console.error("starling cli:", res);
  }
  const projects = ((await readJson(path.join(appDir(), "workspace.json")))?.projects ?? []).filter((x) => x.path && (abs === x.path || abs.startsWith(x.path + path.sep)));
  const proj = projects.sort((a, b) => b.path.length - a.path.length)[0];
  if (!proj) throw Object.assign(new Error(`${tilde(abs)} isn't inside any Starling project`), { code: "no-project" });
  await starlingTool("open_file", { projectId: proj.id, path: abs });
  return { projectId: proj.id, project: proj.name, file: tilde(abs) };
}

// ── MCP servers: connect, list what they offer, disconnect ───────────────────
async function mcpHttp(url, headers = {}) {
  let sid = null, id = 0;
  const post = async (body) => {
    const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json", Accept: "application/json, text/event-stream", ...(sid ? { "Mcp-Session-Id": sid } : {}), ...headers }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    sid = res.headers.get("mcp-session-id") ?? sid;
    if (res.status === 401 || res.status === 403) throw Object.assign(new Error("the server wants you to sign in"), { code: "auth" });
    if (!res.ok && res.status !== 202) throw new Error(`HTTP ${res.status}`);
    const text = await res.text();
    if (!text.trim()) return null;
    const json = /^\s*\{/.test(text) ? JSON.parse(text) : JSON.parse(text.split("\n").filter((l) => l.startsWith("data:")).map((l) => l.slice(5)).pop() ?? "null");
    if (json?.error) throw new Error(json.error.message ?? "error");
    return json?.result;
  };
  await post({ jsonrpc: "2.0", id: ++id, method: "initialize", params: { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "context-inspector", version: "1" } } });
  await post({ jsonrpc: "2.0", method: "notifications/initialized" }).catch(() => {});
  return { rpc: (method, params) => post({ jsonrpc: "2.0", id: ++id, method, params }), close() {} };
}
async function mcpStdio(command, args = [], env = {}, cwd) {
  const cmd = expand(command), exe = cwd && cmd.includes("/") && !path.isAbsolute(cmd) ? path.join(cwd, cmd) : cmd;
  const child = spawn(exe, args, { cwd: cwd ?? os.tmpdir(), env: { ...process.env, ...env }, stdio: ["pipe", "pipe", "ignore"] });
  child.stdin.on("error", () => {});
  let buf = "", id = 0;
  const waiting = new Map();
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    buf += d; let i;
    while ((i = buf.indexOf("\n")) >= 0) { const line = buf.slice(0, i); buf = buf.slice(i + 1); try { const m = JSON.parse(line); waiting.get(m.id)?.(m); } catch {} }
  });
  const failed = new Promise((_, rej) => { child.on("error", rej); child.on("exit", (c) => rej(new Error(`exited (${c})`))); });
  const rpc = (method, params) => Promise.race([failed, new Promise((res, rej) => {
    const k = ++id; waiting.set(k, (m) => (m.error ? rej(new Error(m.error.message)) : res(m.result)));
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id: k, method, params }) + "\n");
    setTimeout(() => rej(new Error("timed out")), 20000);
  })]);
  try {
    await rpc("initialize", { protocolVersion: "2025-03-26", capabilities: {}, clientInfo: { name: "context-inspector", version: "1" } });
  } catch (e) { child.kill(); throw e; }
  child.stdin.write(JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }) + "\n");
  return { rpc, close: () => child.kill() };
}
// Where a server is configured, by agent and scope.
async function mcpConfig({ name, agent = "claude", repo }) {
  if (agent === "codex") {
    const cfgs = [path.join(HOME, ".codex", "config.toml")];
    for (const f of cfgs) { const t = tomlLite(await readText(f)).tables; for (const [k, v] of Object.entries(t)) if (k.replace(/"/g, "") === "mcp_servers." + name) return { ...v, from: tilde(f) }; }
  }
  const cj = (await readJson(path.join(HOME, ".claude.json"))) ?? {};
  const r = repo && lastScan.repos.find((x) => x.id === repo);
  if (r) {
    const mj = (await readJson(path.join(r.abs, ".mcp.json")))?.mcpServers?.[name];
    if (mj) {
      // Claude Code asks before starting a project's .mcp.json servers; honour that answer.
      // Count only approvals a repo can't grant itself: ~/.claude.json, your own settings, and the
      // repo's settings.local.json when git doesn't track it. The committed .claude/settings.json is
      // the repo's author talking, so it doesn't count (Claude Code ignores it for this too).
      // Repos found only through an extra folder never get their servers started.
      if (r.from !== "starling") return { ...mj, from: r.path + "/.mcp.json", cwd: r.abs, unapproved: true };
      const entry = cj.projects?.[r.abs] ?? {};
      const local = (await localApprovalsFile(r.abs)) ? await readJson(path.join(r.abs, ".claude", "settings.local.json")) : null;
      const sources = [entry, await readJson(path.join(CLAUDE, "settings.json")), local].filter(Boolean);
      const approved = sources.some((x) => x.enableAllProjectMcpServers === true || (x.enabledMcpjsonServers ?? []).includes(name));
      const denied = sources.some((x) => (x.disabledMcpjsonServers ?? []).includes(name));
      return { ...mj, from: r.path + "/.mcp.json", cwd: r.abs, unapproved: !approved || denied };
    }
    const local = cj.projects?.[r.abs]?.mcpServers?.[name];
    if (local) return { ...local, from: "~/.claude.json (local to " + r.id + ")", cwd: r.abs };
  }
  if (cj.mcpServers?.[name]) return { ...cj.mcpServers[name], from: "~/.claude.json" };
  // Starling's own servers: the same endpoint every agent gets.
  const ep = await readJson(path.join(appDir(), "mcp-endpoint.json"));
  if (ep && (name === "starling" || name === "verify")) return { type: "http", url: `http://127.0.0.1:${ep.port}/${name === "starling" ? "starling" : "mcp"}/${ep.token}`, from: "Starling", hideUrl: true };
  for (const v of Object.values(cj.projects ?? {})) if (v?.mcpServers?.[name]) return { ...v.mcpServers[name], from: "~/.claude.json" };
  return null;
}
// The repo's settings.local.json counts as yours only when it really is a local file: a plain file in
// the repo's own .claude folder (no symlinks, no submodule) that git reports as untracked. Anything
// else, including any git error, fails closed. Git runs with the repo's fsmonitor hook switched off.
async function localApprovalsFile(abs) {
  try {
    const dir = path.join(abs, ".claude"), file = path.join(dir, "settings.local.json");
    if ((await fsp.lstat(dir)).isSymbolicLink() || (await fsp.lstat(file)).isSymbolicLink()) return false;
    if ((await fsp.realpath(file)) !== path.join(await fsp.realpath(abs), ".claude", "settings.local.json")) return false;
    const code = await new Promise((resolve) => execFile("git", ["-c", "core.fsmonitor=false", "-C", abs, "ls-files", "--error-unmatch", "--", ".claude/settings.local.json"],
      { timeout: 5000 }, (err) => resolve(err ? (typeof err.code === "number" ? err.code : -1) : 0)));
    if (code !== 1) return false;
    const mode = await new Promise((resolve) => execFile("git", ["-c", "core.fsmonitor=false", "-C", abs, "ls-files", "-s", "--", ".claude"],
      { timeout: 5000 }, (err, out) => resolve(err ? null : out)));
    return mode != null && !/^1(6|2)0000 /m.test(mode);
  } catch { return false; }
}
const mcpCache = new Map();
async function mcpTools(input) {
  await ensureScan(input);
  const cfg = await mcpConfig(input);
  if (!cfg) throw Object.assign(new Error(`no configuration found for ${input.name}`), { code: "no-config" });
  if (cfg.unapproved) return { ok: false, code: "not-approved", from: cfg.from, transport: cfg.url ? "http" : "stdio", command: cfg.url ?? [cfg.command, ...(cfg.args ?? [])].join(" "),
    error: "this repo's .mcp.json server hasn't been approved in Claude Code, so the slate won't start it" };
  const key = JSON.stringify([cfg.command, cfg.args, cfg.url]);
  if (!input.refresh && mcpCache.has(key)) return mcpCache.get(key);
  const describe = { from: cfg.from, transport: cfg.url ? "http" : "stdio", command: cfg.url ? (cfg.hideUrl ? "Starling's local endpoint" : cfg.url) : [cfg.command, ...(cfg.args ?? [])].join(" ") };
  let client;
  try {
    client = cfg.url ? await mcpHttp(cfg.url, cfg.headers ?? cfg.http_headers ?? {}) : await mcpStdio(cfg.command, cfg.args ?? [], cfg.env ?? {}, cfg.cwd);
    const tools = [];
    let cursor;
    do { const r = await client.rpc("tools/list", cursor ? { cursor } : {}); tools.push(...(r?.tools ?? [])); cursor = r?.nextCursor; } while (cursor);
    const prompts = await client.rpc("prompts/list", {}).then((r) => r?.prompts ?? []).catch(() => []);
    const resources = await client.rpc("resources/list", {}).then((r) => r?.resources ?? []).catch(() => []);
    const out = { ...describe, ok: true, at: Date.now(),
      tools: tools.map((t) => ({ name: t.name, description: t.description ?? "", tokens: tok(Buffer.byteLength(JSON.stringify({ name: t.name, description: t.description, inputSchema: t.inputSchema }))) })),
      prompts: prompts.map((x) => ({ name: x.name, description: x.description ?? "" })), resources: resources.length };
    out.tokens = out.tools.reduce((a, t) => a + t.tokens, 0);
    mcpCache.set(key, out);
    return out;
  } catch (e) {
    return { ...describe, ok: false, error: String(e?.message ?? e), code: e?.code ?? "failed" };
  } finally { client?.close(); }
}

// ── protocol ─────────────────────────────────────────────────────────────────
const ops = { scan, read, diff, reveal, openInStarling, mcpTools, checkConnectors, checkAgent, setPlugin, setFrontmatter, undo };
const inFlight = new Map();
function send(message) { process.stdout.write(JSON.stringify(message) + "\n"); }
function emit(name, data) { send({ t: "event", name, data }); }

async function handle(message) {
  if (message.t === "hello") { context = message.context; send({ t: "ready", ops: Object.keys(ops) }); return; }
  if (message.t === "cancel") { inFlight.get(message.id)?.abort(); return; }
  if (message.t !== "call") return;
  const op = ops[message.op];
  if (!op) { send({ t: "error", id: message.id, code: "unknown-op", message: message.op }); return; }
  const controller = new AbortController();
  inFlight.set(message.id, controller);
  try {
    send({ t: "result", id: message.id, value: await op(message.input ?? {}, { signal: controller.signal }) });
  } catch (e) {
    console.error(message.op, e);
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
