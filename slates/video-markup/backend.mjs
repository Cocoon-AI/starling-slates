// Video Markup's helper: reads video files for the slate, which cannot reach the
// disk itself. stdout is the protocol (newline-delimited JSON); logs go to stderr.
//
//   stat({ path })                     -> { path, name, size, mtime, mime }
//   read({ path, offset, length })     -> { data }   base64, length <= 512 KiB
//   list({ dirs? })                    -> { videos: [{ path, name, size, mtime, dir, where }] }
//                                         recent videos under the home folder's Movies / Videos
//                                         (3 levels), Desktop and Downloads (1 level); `where` is
//                                         `dir` with the home folder shown as ~
//
// It reads only files with a video extension (.mp4 .m4v .mov .webm), writes nothing,
// starts nothing and makes no network requests.
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const EXT = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };
const MAX_CHUNK = 512 * 1024;

function resolve(p) {
  if (typeof p !== "string" || !p.trim()) throw Object.assign(new Error("no path"), { code: "bad-path" });
  p = p.trim();
  if (p === "~" || /^~[\\/]/.test(p)) p = path.join(os.homedir(), p.slice(1));
  if (!path.isAbsolute(p)) throw Object.assign(new Error(`not an absolute path: ${p}`), { code: "bad-path" });
  return path.normalize(p);
}

function videoType(p) {
  const t = EXT[path.extname(p).toLowerCase()];
  if (!t) throw Object.assign(new Error(`not a video this slate plays: ${path.basename(p)}`), { code: "not-video" });
  return t;
}

// The home folder as ~, with the platform's own separator after it.
function tilde(p) {
  const home = os.homedir();
  if (p === home) return "~";
  return p.startsWith(home + path.sep) ? "~" + p.slice(home.length) : p;
}

async function walk(dir, depth, out) {
  let ents;
  try { ents = await fs.readdir(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (e.name.startsWith(".") || e.name === "node_modules") continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { if (depth > 0) await walk(p, depth - 1, out); continue; }
    if (!EXT[path.extname(e.name).toLowerCase()]) continue;
    try {
      const st = await fs.stat(p);
      const dir = path.dirname(p);
      out.push({ path: p, name: e.name, size: st.size, mtime: st.mtimeMs, dir, where: tilde(dir) });
    } catch {}
  }
}

const ops = {
  async stat({ path: p }) {
    const abs = resolve(p);
    const mime = videoType(abs);
    let st;
    try { st = await fs.stat(abs); } catch { throw Object.assign(new Error(`no such file: ${abs}`), { code: "not-found" }); }
    if (!st.isFile()) throw Object.assign(new Error(`not a file: ${abs}`), { code: "not-found" });
    return { path: abs, name: path.basename(abs), size: st.size, mtime: st.mtimeMs, mime };
  },
  async read({ path: p, offset = 0, length = MAX_CHUNK }) {
    const abs = resolve(p);
    videoType(abs);
    const at = Math.max(0, Math.floor(Number(offset) || 0));
    const len = Math.min(MAX_CHUNK, Math.max(0, Math.floor(Number(length) || 0)));
    const fh = await fs.open(abs, "r");
    try {
      const buf = Buffer.alloc(len);
      const { bytesRead } = await fh.read(buf, 0, buf.length, at);
      return { data: buf.subarray(0, bytesRead).toString("base64") };
    } finally {
      await fh.close();
    }
  },
  async list({ dirs } = {}) {
    const home = os.homedir();
    // Movies on macOS, Videos on Windows and Linux; a folder that isn't there is skipped.
    const roots = (dirs?.length ? dirs.map(resolve).map((d) => [d, 3])
      : [["Movies", 3], ["Videos", 3], ["Desktop", 1], ["Downloads", 1]].map(([d, n]) => [path.join(home, d), n]));
    const out = [];
    for (const [d, depth] of roots) await walk(d, depth, out);
    out.sort((a, b) => b.mtime - a.mtime);
    return { videos: out.slice(0, 60) };
  },
};

let context = null;
const send = (m) => process.stdout.write(JSON.stringify(m) + "\n");

async function handle(m) {
  if (m.t === "hello") { context = m.context; send({ t: "ready", ops: Object.keys(ops) }); return; }
  if (m.t !== "call") return;
  const op = ops[m.op];
  if (!op) { send({ t: "error", id: m.id, code: "unknown-op", message: m.op }); return; }
  try {
    send({ t: "result", id: m.id, value: await op(m.input ?? {}, { context }) });
  } catch (e) {
    send({ t: "error", id: m.id, code: e?.code ?? "failed", message: String(e?.message ?? e) });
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
    let m;
    try { m = JSON.parse(line); } catch { console.error("video-markup: bad message"); continue; }
    void handle(m);
  }
});
process.stdin.on("end", () => process.exit(0));
