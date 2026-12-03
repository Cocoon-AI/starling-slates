// docker.mjs — backend for the `docker` slate.
//
// Talks to the Docker CLI on this machine (`docker` on PATH: Docker Desktop,
// Docker Engine, Colima, OrbStack…). Ops:
//
//   list                          every compose project + its containers,
//                                 plus containers that belong to no project;
//                                 a container killed for running out of
//                                 memory carries `oomKilled: true`
//   stats                         CPU / memory per running container
//   logs { name, tail }           the last <tail> lines of one container
//   projectLogs { name, file, tail }
//                                 the last <tail> lines of every service in a
//                                 compose project, interleaved, "svc-1  | …"
//   worktrees                     the active project's git worktrees, so the
//                                 slate can pin the stacks started from them
//   act { kind, name, verb, file }
//                                 kind "container": docker <verb> <name>, verb
//                                   start | stop | restart | rm (rm -f)
//                                 kind "project": docker compose -p <name> <verb>
//                                   verb start | stop | restart | down work
//                                   from the project name alone (Compose
//                                   finds the containers by label); up and
//                                   build need `file`, the compose file
//   open { url }                  open http://localhost:<port> in the browser
//   desktop                       { installed }: whether Docker Desktop is here
//   startDesktop                  launch Docker Desktop when the daemon is down
//
// Projects live on both Windows and WSL paths and only one of those is
// reachable from this process, so `list` reports a `composeFile` only when
// the file can be seen from here (translating the other side's path first).
//
// stdout is the protocol; use console.error for any debugging.

import { spawn, execFile } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";

const TIMEOUT_MS = 60_000;
const LONG_TIMEOUT_MS = 10 * 60_000; // `up --build` pulls and builds
const PROJECT_VERBS = new Set(["start", "stop", "restart", "up", "build", "down"]);
const CONTAINER_VERBS = new Set(["start", "stop", "restart", "rm"]);
const NAME_RE = /^[A-Za-z0-9][A-Za-z0-9_.-]*$/;
const PROJECT_LABEL = "com.docker.compose.project";
const SERVICE_LABEL = "com.docker.compose.service";

const IS_WSL = process.platform === "linux" && /microsoft/i.test(readSafe("/proc/version"));
const DESKTOP_EXE =
  process.platform === "win32" ? "C:\\Program Files\\Docker\\Docker\\Docker Desktop.exe"
  : IS_WSL ? "/mnt/c/Program Files/Docker/Docker/Docker Desktop.exe"
  : null;

// Where Docker Desktop installs by default, per platform.
function desktopInstalled() {
  if (process.platform === "darwin") return existsSync("/Applications/Docker.app");
  if (DESKTOP_EXE) return existsSync(DESKTOP_EXE);
  return process.platform === "linux" && existsSync("/opt/docker-desktop");
}

function readSafe(p) {
  try { return readFileSync(p, "utf8"); } catch { return ""; }
}

// `merge` folds stderr into the result in arrival order — `docker logs`
// replays the container's stderr on stderr, and `compose up` narrates there.
function run(args, { signal, timeout = TIMEOUT_MS, merge = false } = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn("docker", args, { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`docker ${args.slice(0, 2).join(" ")} timed out after ${timeout / 1000}s`));
    }, timeout);
    signal?.addEventListener("abort", () => child.kill(), { once: true });
    child.stdout.on("data", (d) => (out += d));
    child.stderr.on("data", (d) => (merge ? (out += d) : (err += d)));
    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e.code === "ENOENT" ? Object.assign(new Error("docker is not on PATH"), { code: "ENOENT" }) : e);
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(err.trim() || out.trim() || `docker exited ${code}`));
    });
  });
}

// A stopped Docker Desktop shows up three ways: the named pipe / socket is
// gone, the engine refuses, or — inside WSL, where Desktop injects the
// binary — `docker` itself vanishes from PATH. No `docker` and no Desktop
// to start is a machine without Docker.
function daemonDown(e) {
  const m = String(e?.message ?? e);
  if (e?.code === "ENOENT" && !desktopInstalled()) {
    return Object.assign(new Error("Docker isn't installed — docker is not on PATH"), { code: "not-installed" });
  }
  if (
    e?.code === "ENOENT" ||
    /error during connect|Cannot connect to the Docker daemon|docker_engine|docker\.sock|is the docker daemon running|could not be found in this WSL/i.test(m)
  ) {
    return Object.assign(new Error(`Docker isn't running — ${m.split("\n")[0]}`), { code: "daemon-down" });
  }
  return e;
}

// `--format json` prints one object per line for `ps` and `stats`, a single
// array for `compose ls`. Accept either.
function parseJsonLines(text) {
  const t = text.trim();
  if (!t) return [];
  if (t.startsWith("[")) return JSON.parse(t);
  return t.split("\n").filter((l) => l.trim()).map((l) => JSON.parse(l));
}

// "412.3MiB" / "1.9GiB" / "512kB" → bytes.
function toBytes(s) {
  const m = /^([\d.]+)\s*([KMGT]?i?B)$/i.exec(String(s).trim());
  if (!m) return 0;
  const unit = m[2].toUpperCase();
  const pow = { B: 0, KB: 1, KIB: 1, MB: 2, MIB: 2, GB: 3, GIB: 3, TB: 4, TIB: 4 }[unit] ?? 0;
  return Number.parseFloat(m[1]) * (unit.includes("I") ? 1024 : 1000) ** pow;
}

function labelsOf(c) {
  const map = {};
  for (const kv of String(c.Labels ?? "").split(",")) {
    const ix = kv.indexOf("=");
    if (ix > 0) map[kv.slice(0, ix)] = kv.slice(ix + 1);
  }
  return map;
}

// The default WSL distro, for reaching a Linux-side compose file from a
// Windows-side process as \\wsl.localhost\<distro>\…  `wsl -l -q` prints
// UTF-16LE with the default distro first.
let distroPromise = null;
function wslDistro() {
  if (process.platform !== "win32") return Promise.resolve(null);
  distroPromise ??= new Promise((resolve) => {
    execFile("wsl.exe", ["-l", "-q"], { encoding: "buffer", windowsHide: true, timeout: 5000 }, (e, buf) => {
      if (e || !buf) return resolve(null);
      const text = buf.includes(0) ? buf.toString("utf16le") : buf.toString("utf8");
      resolve(text.split(/\r?\n/).map((l) => l.replace(/\0/g, "").trim()).find(Boolean) ?? null);
    });
  });
  return distroPromise;
}

// The compose file as THIS process can reach it, or null.
async function reachableComposeFile(configFiles) {
  const first = String(configFiles ?? "").split(",")[0].trim();
  if (!first) return null;
  if (existsSync(first)) return first;
  const isWin = /^[A-Za-z]:/.test(first);
  if (process.platform === "win32" && !isWin) {
    const distro = await wslDistro();
    if (!distro) return null;
    const p = `\\\\wsl.localhost\\${distro}${first.replace(/\//g, "\\")}`;
    return existsSync(p) ? p : null;
  }
  if (process.platform === "linux" && isWin) {
    const p = `/mnt/${first[0].toLowerCase()}${first.slice(2).replace(/\\/g, "/")}`;
    return existsSync(p) ? p : null;
  }
  return null;
}

function detach(cmd, args, opts = {}) {
  const child = spawn(cmd, args, { detached: true, stdio: "ignore", windowsHide: true, ...opts });
  child.on("error", () => {});
  child.unref();
}

const ops = {
  async list(_input, { signal }) {
    let lsOut, psOut;
    try {
      [lsOut, psOut] = await Promise.all([
        run(["compose", "ls", "-a", "--format", "json"], { signal }),
        run(["ps", "-a", "--no-trunc", "--format", "json"], { signal }),
      ]);
    } catch (e) {
      throw daemonDown(e);
    }
    const byProject = new Map();
    const loose = [];
    const killed = [];
    for (const c of parseJsonLines(psOut)) {
      const labels = labelsOf(c);
      const row = {
        id: c.ID,
        name: c.Names,
        service: labels[SERVICE_LABEL] ?? null,
        image: c.Image,
        state: c.State, // running | exited | created | paused | restarting | dead
        status: c.Status, // "Up 4 days (healthy)", "Exited (0) 2 weeks ago"
        ports: c.Ports ?? "",
      };
      if (/^Exited \(137\)/.test(c.Status ?? "")) killed.push(row);
      const project = labels[PROJECT_LABEL];
      if (project) {
        if (!byProject.has(project)) byProject.set(project, []);
        byProject.get(project).push(row);
      } else loose.push(row);
    }
    // 137 is SIGKILL: an out-of-memory kill, or `docker stop` giving up on a
    // process that ignores SIGTERM. Only inspect tells them apart. A failed
    // inspect (a container removed in between) leaves them all unmarked
    // until the next poll.
    if (killed.length) {
      try {
        const out = await run(["inspect", "--format", "{{.Id}} {{.State.OOMKilled}}", ...killed.map((r) => r.id)], { signal });
        const oom = new Set(out.split("\n").filter((l) => / true$/.test(l.trim())).map((l) => l.trim().split(" ")[0]));
        for (const r of killed) if (oom.has(r.id)) r.oomKilled = true;
      } catch {}
    }
    const projects = await Promise.all(
      parseJsonLines(lsOut).map(async (p) => ({
        name: p.Name,
        status: p.Status, // "running(2)", "exited(2)", "running(1), exited(1)"
        configFiles: p.ConfigFiles,
        composeFile: await reachableComposeFile(p.ConfigFiles),
        containers: (byProject.get(p.Name) ?? []).sort((a, b) => a.name.localeCompare(b.name)),
      })),
    );
    // A project `compose ls` misses (rare) still shows if it has containers.
    for (const [name, containers] of byProject) {
      if (!projects.some((p) => p.name === name)) projects.push({ name, status: "", configFiles: "", composeFile: null, containers });
    }
    const rank = (p) => (p.containers.some((c) => c.state === "running") ? 0 : 1);
    projects.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
    loose.sort((a, b) => a.name.localeCompare(b.name));
    return { projects, loose, at: Date.now() };
  },

  // One sample per running container; `--no-stream` waits about a second
  // for the engine's first tick.
  async stats(_input, { signal }) {
    const out = await run(["stats", "--no-stream", "--format", "json"], { signal });
    const byName = {};
    for (const s of parseJsonLines(out)) {
      const mem = String(s.MemUsage).split("/")[0].trim();
      byName[s.Name] = {
        cpu: s.CPUPerc,
        mem,
        memPct: s.MemPerc,
        cpuNum: Number.parseFloat(s.CPUPerc) || 0,
        memBytes: toBytes(mem),
      };
    }
    return byName;
  },

  async projectLogs({ name, file, tail }, { signal }) {
    if (typeof name !== "string" || !NAME_RE.test(name)) throw Object.assign(new Error(`bad name "${name}"`), { code: "bad-name" });
    const n = Math.min(2000, Math.max(1, Number.parseInt(tail, 10) || 200));
    // Without the file Compose still finds the containers by label; with it,
    // services that never started are named too.
    const args = ["compose", "-p", name];
    if (typeof file === "string" && existsSync(file)) args.splice(1, 0, "-f", file);
    args.push("logs", "--no-color", "--timestamps", "--tail", String(n));
    const text = await run(args, { signal, merge: true });
    // Compose prints each service's block in turn; sort by the timestamp so
    // the tail reads as one timeline, then drop the timestamp again.
    const lines = text.split("\n").filter((l) => l.trim());
    const stamp = (l) => /\|\s(\d{4}-\d\d-\d\dT[\d:.]+Z)\s/.exec(l)?.[1] ?? "";
    lines.sort((a, b) => (stamp(a) < stamp(b) ? -1 : stamp(a) > stamp(b) ? 1 : 0));
    const out = lines.slice(-n).map((l) => l.replace(/(\|\s)\d{4}-\d\d-\d\dT[\d:.]+Z\s/, "$1")).join("\n");
    return { text: out.length > 200_000 ? out.slice(-200_000) : out, at: Date.now() };
  },

  // `git worktree list` in the project the slate is open in. Paths come back
  // in this host's form, the same form Compose records its config files in.
  async worktrees(_input, { signal, context }) {
    const root = context?.project?.root;
    if (!root) return { worktrees: [] };
    const out = await new Promise((resolve) => {
      const child = execFile("git", ["-C", root, "worktree", "list", "--porcelain"], { windowsHide: true, timeout: 10_000 }, (e, stdout) => resolve(e ? "" : stdout));
      signal?.addEventListener("abort", () => child.kill(), { once: true });
    });
    const worktrees = [];
    for (const block of String(out).split(/\r?\n\r?\n/)) {
      const path = /^worktree (.+)$/m.exec(block)?.[1];
      if (!path) continue;
      const branch = /^branch refs\/heads\/(.+)$/m.exec(block)?.[1] ?? (/^detached$/m.test(block) ? "(detached)" : null);
      worktrees.push({ path: path.trim(), branch: branch?.trim() ?? null, main: worktrees.length === 0 });
    }
    return { worktrees };
  },

  async logs({ name, tail }, { signal }) {
    if (typeof name !== "string" || !NAME_RE.test(name)) throw Object.assign(new Error(`bad name "${name}"`), { code: "bad-name" });
    const n = Math.min(2000, Math.max(1, Number.parseInt(tail, 10) || 200));
    const text = await run(["logs", "--tail", String(n), name], { signal, merge: true });
    return { text: text.length > 200_000 ? text.slice(-200_000) : text, at: Date.now() };
  },

  async act({ kind, name, verb, file }, { signal }) {
    if (typeof name !== "string" || !NAME_RE.test(name)) {
      throw Object.assign(new Error(`bad name "${name}"`), { code: "bad-name" });
    }
    if (kind === "container") {
      if (!CONTAINER_VERBS.has(verb)) throw Object.assign(new Error(`verb must be start, stop, restart or rm (got "${verb}")`), { code: "bad-verb" });
      // rm is forced: the slate already asked twice, and a running container
      // is what Docker Desktop's delete removes too.
      await run(verb === "rm" ? ["rm", "-f", name] : [verb, name], { signal });
    } else if (kind === "project") {
      if (!PROJECT_VERBS.has(verb)) throw Object.assign(new Error(`unknown project verb "${verb}"`), { code: "bad-verb" });
      if (verb === "up" || verb === "build") {
        if (typeof file !== "string" || !existsSync(file)) {
          throw Object.assign(new Error("the compose file isn't reachable from this side of the machine"), { code: "no-compose-file" });
        }
        const args = ["compose", "-f", file, "-p", name, "up", "-d"];
        if (verb === "build") args.push("--build");
        await run(args, { signal, timeout: LONG_TIMEOUT_MS, merge: true });
      } else {
        await run(["compose", "-p", name, verb], { signal, timeout: verb === "down" ? LONG_TIMEOUT_MS : TIMEOUT_MS });
      }
    } else throw Object.assign(new Error(`kind must be project or container`), { code: "bad-kind" });
    return { ok: true };
  },

  // Only a local port link — the slate builds the URL, this just refuses
  // anything else.
  async open({ url }) {
    if (typeof url !== "string" || !/^https?:\/\/(localhost|127\.0\.0\.1):\d{1,5}\/?$/.test(url)) {
      throw Object.assign(new Error(`refusing to open "${url}"`), { code: "bad-url" });
    }
    if (process.platform === "win32") detach("cmd", ["/c", "start", "", url]);
    else if (process.platform === "darwin") detach("open", [url]);
    else if (IS_WSL) detach("cmd.exe", ["/c", "start", "", url], { cwd: "/mnt/c" });
    else detach("xdg-open", [url]);
    return { ok: true };
  },

  async desktop() {
    return { installed: desktopInstalled() };
  },

  async startDesktop() {
    if (process.platform === "darwin" && desktopInstalled()) {
      detach("open", ["-a", "Docker"]);
    } else if (process.platform === "linux" && !IS_WSL && desktopInstalled()) {
      detach("systemctl", ["--user", "start", "docker-desktop"]);
    } else if (DESKTOP_EXE && existsSync(DESKTOP_EXE)) {
      detach(DESKTOP_EXE, [], IS_WSL ? { cwd: "/mnt/c" } : {});
    } else {
      throw Object.assign(new Error(`Docker Desktop not found${DESKTOP_EXE ? ` at ${DESKTOP_EXE}` : " on this platform"}`), { code: "no-desktop" });
    }
    return { ok: true };
  },
};

let context = null;
const inFlight = new Map();
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(message) {
  if (message.t === "hello") {
    context = message.context;
    send({ t: "ready", ops: Object.keys(ops) });
    return;
  }
  if (message.t === "cancel") {
    inFlight.get(message.id)?.abort();
    return;
  }
  if (message.t !== "call") return;
  const op = ops[message.op];
  if (!op) {
    send({ t: "error", id: message.id, code: "unknown-op", message: message.op });
    return;
  }
  const controller = new AbortController();
  inFlight.set(message.id, controller);
  try {
    const value = await op(message.input ?? {}, { signal: controller.signal, context });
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
    if (line.trim()) {
      try {
        void handle(JSON.parse(line));
      } catch (e) {
        console.error("bad protocol line:", e.message);
      }
    }
  }
});
process.stdin.on("end", () => process.exit(0));
