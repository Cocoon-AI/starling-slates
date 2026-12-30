// Video Markup's helper: reads video files for the slate, which cannot reach the
// disk itself. stdout is the protocol (newline-delimited JSON); logs go to stderr.
//
//   stat({ path })                     -> { path, name, size, mtime, mime }
//   read({ path, offset, length })     -> { data }   base64, length <= 512 KiB
//   list({ dirs? })                    -> { videos: [{ path, name, size, mtime, dir, where }] }
//                                         recent videos under the home folder's Movies / Videos
//                                         (3 levels), Desktop and Downloads (1 level); `where` is
//                                         `dir` with the home folder shown as ~
//   imagePut({ id, ext, data, done })  -> { path? }  saves an image the page hands over
//                                         (a pasted picture, a comment's frame) in base64
//                                         pieces; on the last piece (`done`) it checks the
//                                         bytes are an image and answers its absolute path,
//                                         which the agent is given with the notes
//   transcriber()                      -> { ok, model?, reason? }  whether a transcript can be made here
//   transcribe({ path })               -> { started }  makes the video's transcript in the background;
//                                         `transcribe` events report { path, state, at, of, error? }
//   cancelTranscribe({ path })         -> {}
//   transcript({ path, from? })        -> { segments: [{ s, e, text, w }], next, model } | { none: true }
//                                         `w` is each word's start time; pages of segments, `next`
//                                         is where the next page starts (null at the end)
//
// It reads only files with a video extension (.mp4 .m4v .mov .webm), writes only into its own
// data folder (`images/`, `transcripts/`, and a WAV it removes again), and makes no network
// requests. To transcribe it runs two programs: macOS's afconvert (else ffmpeg) to copy out the
// video's sound, and Starling's own voice helper (starling-voice, beside the app) with the
// dictation model Starling installed, to turn that sound into text. It reads Starling's
// settings.json only for which dictation model is chosen.
import fs from "node:fs/promises";
import { existsSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import readline from "node:readline";
import { randomUUID, createHash } from "node:crypto";
import { spawn, execFileSync } from "node:child_process";

const EXT = { ".mp4": "video/mp4", ".m4v": "video/mp4", ".mov": "video/quicktime", ".webm": "video/webm" };
const MAX_CHUNK = 512 * 1024;
const IMAGE_EXT = ["png", "jpg", "webp", "gif"], MAX_IMAGE = 25 * 1024 * 1024;
const uploads = new Map();   // id -> { file, bytes }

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
  async imagePut({ id, ext, data, done }, { context }) {
    if (typeof id !== "string" || !/^[a-z0-9]{8,40}$/.test(id) || !IMAGE_EXT.includes(ext) || typeof data !== "string")
      throw Object.assign(new Error("bad image piece"), { code: "bad-request" });
    const base = context?.slate?.dataDir;
    if (!base) throw Object.assign(new Error("no data folder"), { code: "no-data-dir" });
    const dir = path.join(base, "images");
    await fs.mkdir(dir, { recursive: true });
    let up = uploads.get(id);
    if (!up) { up = { file: path.join(dir, `${id}-${randomUUID().slice(0, 8)}.part`), bytes: 0 }; uploads.set(id, up); }
    const buf = Buffer.from(data, "base64");
    up.bytes += buf.length;
    if (up.bytes > MAX_IMAGE) { uploads.delete(id); await fs.rm(up.file, { force: true }); throw Object.assign(new Error("image over 25 MB"), { code: "too-large" }); }
    await fs.appendFile(up.file, buf);
    if (!done) return {};
    uploads.delete(id);
    const fh = await fs.open(up.file, "r");
    const head = Buffer.alloc(12);
    try { await fh.read(head, 0, 12, 0); } finally { await fh.close(); }
    const isImage = (head[0] === 0x89 && head.toString("latin1", 1, 4) === "PNG") || (head[0] === 0xff && head[1] === 0xd8) ||
      head.toString("latin1", 0, 3) === "GIF" || (head.toString("latin1", 0, 4) === "RIFF" && head.toString("latin1", 8, 12) === "WEBP");
    if (!isImage) { await fs.rm(up.file, { force: true }); throw Object.assign(new Error("not an image"), { code: "not-image" }); }
    const final = up.file.replace(/\.part$/, "." + ext);
    await fs.rename(up.file, final);
    return { path: final };
  },
  async transcriber() {
    const model = findModel();
    if (!model) return { ok: false, reason: "Starling's dictation model isn't installed" };
    if (!findHelper()) return { ok: false, reason: "Starling's voice helper wasn't found" };
    if (!afconvert() && !findOnPath("ffmpeg")) return { ok: false, reason: "ffmpeg isn't installed" };
    return { ok: true, model: model.id };
  },
  async transcribe({ path: p }) {
    const abs = resolve(p);
    videoType(abs);
    if (jobs.has(abs)) return { started: false, running: true };
    const ctl = new AbortController();
    jobs.set(abs, ctl);
    transcribeJob(abs, ctl.signal).then(
      (n) => emit("transcribe", { path: abs, state: "done", segments: n }),
      (e) => emit("transcribe", { path: abs, state: ctl.signal.aborted ? "cancelled" : "failed", code: e?.code ?? "failed", error: String(e?.message ?? e) }),
    ).finally(() => jobs.delete(abs));
    return { started: true };
  },
  async cancelTranscribe({ path: p }) {
    jobs.get(resolve(p))?.abort();
    return {};
  },
  async transcript({ path: p, from = 0 }) {
    const abs = resolve(p);
    videoType(abs);
    let doc;
    try { doc = JSON.parse(await fs.readFile(await transcriptFile(abs), "utf8")); }
    catch { return { none: true, running: jobs.has(abs) }; }
    // a page stays well under the 1 MiB protocol line
    const out = [];
    let size = 0, i = Math.max(0, Math.floor(Number(from) || 0));
    for (; i < doc.segments.length && size < 600000; i++) { out.push(doc.segments[i]); size += Buffer.byteLength(JSON.stringify(doc.segments[i])); }
    return { segments: out, next: i < doc.segments.length ? i : null, model: doc.model, at: doc.at };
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
const emit = (name, data) => send({ t: "event", name, data });
const fail = (code, message) => Object.assign(new Error(message), { code });

// ---------- transcripts ----------
// Starling's voice helper does it: `starling-voice transcribe` reads the WAV and answers each word
// with its time. A helper from before that subcommand decodes only audio it is fed and answers
// text without times; then the helper here cuts the sound at pauses itself, feeds each piece, and
// spreads a piece's words over its loud frames, which drifts where there is music or noise.
const RATE = 16000, FRAME = 320;                 // 20 ms frames
const MODEL_ORDER = ["sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8", "sherpa-onnx-nemo-parakeet-tdt-0.6b-ultra-int8",
  "sherpa-onnx-qwen3-asr-0.6B-int8", "sherpa-onnx-x-asr-zipformer-transducer-zh-en-punct-int8"];
const familyOf = (id) => (/qwen3-asr/.test(id) ? "qwen3-asr" : /zipformer-transducer/.test(id) ? "transducer" : "nemo-transducer");
const jobs = new Map();                          // path -> AbortController
// What a job has running and on disk, so a helper told to go (stdin closed) leaves neither behind.
const children = new Set(), temps = new Set();
const track = (p) => { children.add(p); p.on("close", () => children.delete(p)); return p; };

// Starling's data folder: the one above this slate's own folders that holds voice/models.
function appDir() {
  for (const start of [context?.slate?.dataDir, context?.slate?.dir]) {
    let d = start;
    for (let i = 0; d && i < 8; i++) {
      if (existsSync(path.join(d, "voice", "models"))) return d;
      const up = path.dirname(d);
      if (up === d) break;
      d = up;
    }
  }
  return null;
}
function findModel() {
  const dir = appDir();
  if (!dir) return null;
  const models = path.join(dir, "voice", "models");
  let chosen = null;
  try { chosen = JSON.parse(readFileSync(path.join(dir, "settings.json"), "utf8")).voiceDictationModel || null; } catch {}
  // a model counts once its install finished: Starling writes <id>.json beside the folder last
  const ok = (id) => id && existsSync(path.join(models, id + ".json")) && existsSync(path.join(models, id, "tokens.txt"));
  const id = [chosen, ...MODEL_ORDER].find(ok);
  return id ? { id, dir: path.join(models, id), family: familyOf(id) } : null;
}
// starling-voice sits beside the app's executable, which is this program's parent. Asking the
// system for that (ps, powershell, readlink) stops once it has been found.
let helperPath = null;
function findHelper() {
  return helperPath || (helperPath = locateHelper());
}
function locateHelper() {
  const name = process.platform === "win32" ? "starling-voice.exe" : "starling-voice";
  if (process.env.STARLING_VOICE_HELPER && existsSync(process.env.STARLING_VOICE_HELPER)) return process.env.STARLING_VOICE_HELPER;
  const tries = [];
  try {
    let exe = "";
    if (process.platform === "darwin") exe = execFileSync("ps", ["-o", "comm=", "-p", String(process.ppid)], { encoding: "utf8", timeout: 3000 }).trim();
    else if (process.platform === "linux") exe = readlinkSafe(`/proc/${process.ppid}/exe`);
    else if (process.platform === "win32") exe = execFileSync("powershell", ["-NoProfile", "-Command", `(Get-Process -Id ${process.ppid}).Path`], { encoding: "utf8", windowsHide: true, timeout: 3000 }).trim();
    if (exe) tries.push(path.join(path.dirname(exe), name));
  } catch {}
  if (process.platform === "darwin") tries.push("/Applications/Starling.app/Contents/MacOS/" + name, path.join(os.homedir(), "Applications/Starling.app/Contents/MacOS", name));
  if (process.platform === "win32" && process.env.LOCALAPPDATA) tries.push(path.join(process.env.LOCALAPPDATA, "Starling", name), path.join(process.env.LOCALAPPDATA, "Programs", "Starling", name));
  return tries.find((p) => existsSync(p)) || null;
}
function readlinkSafe(p) { try { return execFileSync("readlink", ["-f", p], { encoding: "utf8", timeout: 3000 }).trim(); } catch { return ""; } }
function findOnPath(cmd) {
  const dirs = (process.env.PATH || "").split(path.delimiter).concat(["/opt/homebrew/bin", "/usr/local/bin", "/usr/bin"]);
  const names = process.platform === "win32" ? [cmd + ".exe"] : [cmd];
  for (const d of dirs) for (const n of names) if (d && existsSync(path.join(d, n))) return path.join(d, n);
  return null;
}
const afconvert = () => (process.platform === "darwin" && existsSync("/usr/bin/afconvert") ? "/usr/bin/afconvert" : null);

function run(cmd, args, signal) {
  return new Promise((res, rej) => {
    if (signal?.aborted) return rej(fail("cancelled", "cancelled"));
    const p = track(spawn(cmd, args, { stdio: ["ignore", "ignore", "pipe"], windowsHide: true }));
    let err = "";
    p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
    const stop = () => p.kill();
    signal?.addEventListener("abort", stop, { once: true });
    p.on("error", rej);
    p.on("close", (code) => { signal?.removeEventListener("abort", stop); code === 0 ? res() : rej(new Error(err.trim().split("\n").pop() || `${path.basename(cmd)} exited ${code}`)); });
  });
}
// The video's sound as a 16 kHz mono 16-bit WAV at `tmp`.
async function extractAudio(src, tmp, signal) {
  const af = afconvert(), ff = findOnPath("ffmpeg");
  let lastErr = null;
  if (af && !/\.webm$/i.test(src)) {
    try { await run(af, ["-f", "WAVE", "-d", `LEI16@${RATE}`, "-c", "1", src, tmp], signal); return; }
    catch (e) { if (signal?.aborted) throw e; lastErr = e; }
  }
  if (ff) {
    try { await run(ff, ["-v", "error", "-y", "-i", src, "-vn", "-ac", "1", "-ar", String(RATE), "-c:a", "pcm_s16le", "-f", "wav", tmp], signal); }
    catch (e) {
      if (signal?.aborted) throw e;
      // ffmpeg's way of saying there was no sound to copy
      if (/does not contain any stream|Error opening output file|matches no streams/i.test(e.message)) throw fail("no-audio", "This video has no sound");
      throw e;
    }
    return;
  }
  if (lastErr) throw fail("no-audio", /couldn't open input|dta\?/i.test(lastErr.message) ? "This video has no sound" : "Couldn't read the video's sound: " + lastErr.message);
  throw fail("no-extractor", "ffmpeg isn't installed");
}
function readWav(buf) {
  if (buf.toString("latin1", 0, 4) !== "RIFF" || buf.toString("latin1", 8, 12) !== "WAVE") throw fail("no-audio", "not a WAV");
  for (let o = 12; o + 8 <= buf.length;) {
    const id = buf.toString("latin1", o, o + 4), len = buf.readUInt32LE(o + 4);
    if (id === "data") {
      const end = Math.min(buf.length, o + 8 + len), start = o + 8;
      return new Int16Array(buf.buffer.slice(buf.byteOffset + start, buf.byteOffset + start + ((end - start) & ~1)));
    }
    o += 8 + len + (len & 1);
  }
  throw fail("no-audio", "This video has no sound");
}

// Pieces of speech: voiced runs (energy over the quiet floor), joined across short pauses,
// long ones cut at their quietest moment.
function pieces(pcm) {
  const n = Math.floor(pcm.length / FRAME), db = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let e = 0;
    for (let j = i * FRAME, k = j + FRAME; j < k; j++) e += pcm[j] * pcm[j];
    db[i] = 10 * Math.log10(e / FRAME / (32768 * 32768) + 1e-10);
  }
  const sorted = Array.from(db).sort((a, b) => a - b);
  const floor = sorted[Math.floor(n * 0.15)] ?? -90;
  const thr = Math.max(floor + 10, -55);
  const voiced = new Uint8Array(n);
  for (let i = 0; i < n; i++) voiced[i] = db[i] > thr ? 1 : 0;
  // runs, with gaps under 0.35 s filled and blips under 0.12 s dropped
  let runs = [];
  for (let i = 0; i < n;) {
    if (!voiced[i]) { i++; continue; }
    let j = i; while (j < n && voiced[j]) j++;
    if (runs.length && i - runs[runs.length - 1][1] < 18) runs[runs.length - 1][1] = j; else runs.push([i, j]);
    i = j;
  }
  runs = runs.filter(([a, b]) => b - a >= 6);
  // join neighbours under 0.8 s apart while the piece stays under 12 s
  const joined = [];
  for (const r of runs) {
    const last = joined[joined.length - 1];
    if (last && r[0] - last[1] < 40 && r[1] - last[0] <= 600) last[1] = r[1]; else joined.push([...r]);
  }
  // cut anything over 20 s at the quietest 0.2 s between 8 s and 20 s in
  const out = [];
  for (let [a, b] of joined) {
    while (b - a > 1000) {
      let best = a + 400, bestE = Infinity;
      for (let i = a + 400; i < a + 1000 - 10; i++) {
        let e = 0; for (let k = 0; k < 10; k++) e += db[i + k];
        if (e < bestE) { bestE = e; best = i + 5; }
      }
      out.push([a, best]); a = best;
    }
    out.push([a, b]);
  }
  // 0.15 s of lead-in and tail, without crossing a neighbour
  return out.map(([a, b], i) => {
    const lo = Math.max(i ? out[i - 1][1] : 0, a - 8), hi = Math.min(i < out.length - 1 ? out[i + 1][0] : n, b + 8);
    return { a: lo, b: hi, voiced: voiced.subarray(lo, hi) };
  });
}

// Each word's start, spread over the piece's voiced frames by its length.
function wordTimes(words, p) {
  const vf = [];
  for (let i = 0; i < p.voiced.length; i++) if (p.voiced[i]) vf.push(i);
  if (!vf.length) for (let i = 0; i < p.voiced.length; i++) vf.push(i);
  const total = words.reduce((k, w) => k + w.length + 1, 0);
  let acc = 0;
  return words.map((w) => {
    const f = vf[Math.min(vf.length - 1, Math.floor((acc / total) * vf.length))];
    acc += w.length + 1;
    return Math.round(((p.a + f) * FRAME / RATE) * 100) / 100;
  });
}

// One starling-voice for the job, fed a piece at a time.
function voice(helper, model) {
  const args = ["serve", "--model-dir", model.dir, "--family", model.family, "--final-only"];
  const p = track(spawn(helper, args, { stdio: ["pipe", "pipe", "pipe"], windowsHide: true }));
  let waiting = null, finals = [], readyRes, readyRej, err = "";
  const ready = new Promise((res, rej) => { readyRes = res; readyRej = rej; });
  p.stderr.on("data", (d) => { err = (err + d).slice(-2000); });
  p.on("error", (e) => { readyRej(e); waiting?.rej(e); });
  p.on("close", (code) => { const e = new Error(err.trim().split("\n").pop() || `voice helper exited ${code}`); readyRej(e); waiting?.rej(e); waiting = null; });
  readline.createInterface({ input: p.stdout }).on("line", (l) => {
    let e; try { e = JSON.parse(l); } catch { return; }
    if (e.type === "ready") readyRes(e);
    else if (e.type === "final" && e.text) finals.push(e.text);
    else if (e.type === "stopped" && waiting) { const w = waiting; waiting = null; w.res(finals.join(" ")); finals = []; }
    else if (e.type === "error" && waiting) { const w = waiting; waiting = null; w.rej(new Error(e.message)); }
  });
  const cmd = (o) => p.stdin.write(JSON.stringify(o) + "\n");
  return {
    ready,
    async decode(pcm, signal) {
      if (signal.aborted) throw fail("cancelled", "cancelled");
      const done = new Promise((res, rej) => { waiting = { res, rej }; });
      const stop = () => { const w = waiting; waiting = null; w?.rej(fail("cancelled", "cancelled")); };
      signal.addEventListener("abort", stop, { once: true });
      done.finally(() => signal.removeEventListener("abort", stop)).catch(() => {});
      cmd({ cmd: "start", feed: RATE });
      const pad = Buffer.alloc(RATE * 2 * 0.3);
      const bytes = Buffer.concat([pad, Buffer.from(pcm.buffer, pcm.byteOffset, pcm.byteLength), pad]);
      for (let i = 0; i < bytes.length; i += 96000) cmd({ cmd: "feed", pcm: bytes.subarray(i, i + 96000).toString("base64") });
      cmd({ cmd: "stop" });
      return done;
    },
    close() { try { p.stdin.end(); } catch {} setTimeout(() => p.kill(), 500).unref(); },
  };
}

async function transcriptFile(abs) {
  const st = await fs.stat(abs);
  const base = context?.slate?.dataDir;
  if (!base) throw fail("no-data-dir", "no data folder");
  const h = createHash("sha1").update(`v2\0${abs}\0${st.size}\0${Math.round(st.mtimeMs)}`).digest("hex").slice(0, 20);
  return path.join(base, "transcripts", h + ".json");
}

async function transcribeJob(abs, signal) {
  const model = findModel(), helper = findHelper();
  if (!model) throw fail("no-model", "Starling's dictation model isn't installed");
  if (!helper) throw fail("no-helper", "Starling's voice helper wasn't found");
  const file = await transcriptFile(abs);
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = path.join(path.dirname(file), `${randomUUID()}.wav`);
  temps.add(tmp);
  emit("transcribe", { path: abs, state: "running", at: 0, of: 1 });
  let segments;
  try {
    await extractAudio(abs, tmp, signal);
    if (signal.aborted) throw fail("cancelled", "cancelled");
    segments = await timedTranscript(helper, model, tmp, abs, signal);
    if (!segments) segments = await estimatedTranscript(helper, model, readWav(await fs.readFile(tmp)), abs, signal);
  } finally { await fs.rm(tmp, { force: true }); temps.delete(tmp); }
  await fs.writeFile(file, JSON.stringify({ path: abs, model: model.id, at: Date.now(), timed: !!segments.timed, segments }));
  return segments.length;
}

// Starling builds whose voice helper has `transcribe` give every word the model's own time.
// Null from an older helper, which doesn't know the subcommand.
function timedTranscript(helper, model, wav, abs, signal) {
  return new Promise((res, rej) => {
    const p = track(spawn(helper, ["transcribe", "--model-dir", model.dir, "--family", model.family, "--wav", wav], { stdio: ["ignore", "pipe", "pipe"], windowsHide: true }));
    const segments = [];
    let err = "", last = 0;
    const stop = () => p.kill();
    signal.addEventListener("abort", stop, { once: true });
    p.stderr.on("data", (d) => { err = (err + d).slice(-4000); });
    readline.createInterface({ input: p.stdout }).on("line", (l) => {
      let o; try { o = JSON.parse(l); } catch { return; }
      if (o.type === "segment") segments.push(...lines(o));
      else if (o.type === "progress" && Date.now() - last > 250) { last = Date.now(); emit("transcribe", { path: abs, state: "running", at: o.at, of: o.of || 1 }); }
    });
    p.on("error", rej);
    p.on("close", (code) => {
      signal.removeEventListener("abort", stop);
      if (signal.aborted) return rej(fail("cancelled", "cancelled"));
      if (code === 0) return res(Object.assign(segments, { timed: true }));
      if (!segments.length && /usage:/i.test(err)) return res(null);
      rej(new Error(err.trim().split("\n").pop() || `voice helper exited ${code}`));
    });
  });
}
// A helper segment runs until the speech detector closes it, which can be a while after its last
// word. A new line starts after a pause of 2.5 s, or 0.8 s after a sentence's end, so each
// line's time is when it's said.
function lines(o) {
  const words = o.words || [], out = [];
  const timed = words.length && words.every((w) => typeof w.start === "number");
  if (!timed) {
    const ws = (o.text || "").split(/\s+/).filter(Boolean);
    return ws.length ? [{ s: o.start, e: o.end, text: ws.join(" "), w: ws.map((_, i) => Math.round((o.start + (o.end - o.start) * i / ws.length) * 100) / 100) }] : [];
  }
  let cur = null;
  words.forEach((w, i) => {
    const gap = i ? w.start - words[i - 1].start : 0;
    if (!cur || gap > 2.5 || (gap > 0.8 && /[.?!…]["')\]]*$/.test(words[i - 1].w))) { if (cur) out.push(cur); cur = { s: w.start, e: o.end, ws: [], w: [] }; }
    cur.ws.push(w.w); cur.w.push(w.start);
  });
  out.push(cur);
  return out.map((c, i) => ({ s: c.s, e: i < out.length - 1 ? out[i + 1].s : c.e, text: c.ws.join(" "), w: c.w }));
}

// Older helpers: cut at pauses here, feed each piece, spread its words over its loud frames.
async function estimatedTranscript(helper, model, pcm, abs, signal) {
  const list = pieces(pcm);
  const v = voice(helper, model);
  const segments = [];
  try {
    await new Promise((res, rej) => {
      v.ready.then(res, rej);
      if (signal.aborted) rej(fail("cancelled", "cancelled"));
      signal.addEventListener("abort", () => rej(fail("cancelled", "cancelled")), { once: true });
    });
    let last = 0;
    for (let i = 0; i < list.length; i++) {
      if (signal.aborted) throw fail("cancelled", "cancelled");
      const p = list[i];
      const text = (await v.decode(pcm.subarray(p.a * FRAME, p.b * FRAME), signal)).replace(/\s+/g, " ").trim();
      if (text) {
        const words = text.split(" ");
        segments.push({ s: Math.round((p.a * FRAME / RATE) * 100) / 100, e: Math.round((p.b * FRAME / RATE) * 100) / 100, text, w: wordTimes(words, p) });
      }
      if (Date.now() - last > 250) { last = Date.now(); emit("transcribe", { path: abs, state: "running", at: p.b * FRAME, of: pcm.length }); }
    }
  } finally { v.close(); }
  return segments;
}

async function handle(m) {
  if (m.t === "hello") {
    context = m.context;
    send({ t: "ready", ops: Object.keys(ops) });
    // sound files a helper that was stopped mid-job left behind (old enough not to be another's)
    const dir = context?.slate?.dataDir && path.join(context.slate.dataDir, "transcripts");
    if (dir) fs.readdir(dir).then((names) => Promise.all(names.filter((n) => n.endsWith(".wav")).map(async (n) => {
      const f = path.join(dir, n);
      if (Date.now() - (await fs.stat(f)).mtimeMs > 6 * 3600e3) await fs.rm(f, { force: true });
    }).map((p) => p.catch(() => {})))).catch(() => {});
    return;
  }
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
process.stdin.on("end", () => {
  for (const c of children) { try { c.kill(); } catch {} }
  for (const t of temps) { try { rmSync(t, { force: true }); } catch {} }
  process.exit(0);
});
