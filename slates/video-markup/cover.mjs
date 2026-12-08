// cover.mjs: the marketplace cover, from the real slate.html with a stub
// bridge, a made-up screen recording and made-up comments. Never installed
// (catalog dev.files). Needs ffmpeg with libvpx for the sample clip.
//
//   node cover.mjs slate.html /tmp/cover.html
//   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
//     --hide-scrollbars --force-device-scale-factor=1.5 --window-size=920,400 \
//     --autoplay-policy=no-user-gesture-required \
//     --virtual-time-budget=6000 --screenshot=cover.png file:///tmp/cover.html
//
// 920×400 at 1.5× is the 1380×600 the catalog asks for. Colours are the Paper
// palette's.
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const [, , src, out] = process.argv;
const slate = readFileSync(src, "utf8");

// A 48-second "screen recording" of an app that doesn't exist: boxes only.
const box = (x, y, w, h, c) => `drawbox=x=${x}:y=${y}:w=${w}:h=${h}:color=${c}:t=fill`;
const bars = [52, 82, 102, 62, 90, 42, 72, 96, 56, 78, 38];
const filter = [
  "color=c=0xf4f1ea:s=960x540:d=48:r=24",
  box(0, 0, 960, 52, "0x23324a"), box(24, 18, 110, 16, "0xe8edf5"), box(780, 14, 150, 24, "0x3f7be0"),
  box(0, 52, 200, 488, "0xe6e1d6"),
  box(24, 84, 140, 12, "0xb9b1a2"), box(24, 114, 120, 12, "0xb9b1a2"), box(24, 144, 132, 12, "0xb9b1a2"),
  box(16, "'76+30*mod(floor(t/8)\\,4)'", 168, 28, "0x3f7be0@0.25"),
  box(232, 84, 320, 22, "0x2b2b2b"), box(232, 122, 480, 10, "0xb9b1a2"),
  ...[232, 472, 712].flatMap((x, i) => [
    box(x, 168, 220, 150, "0xffffff"), box(x, 168, 220, 70, ["0xe9a23b", "0x56a38a", "0x9a6fd0"][i]),
    box(x + 16, 256, [150, 170, 130][i], 10, "0x555555"), box(x + 16, 280, [110, 90, 120][i], 8, "0xb9b1a2"),
  ]),
  box(232, 346, 700, 160, "0xffffff"),
  ...bars.map((h, i) => box(252 + i * 60, 482 - h, 40, h, "0xd7dde8")),
  box("'252+60*mod(floor(t/4)\\,11)'", 372, 40, 110, "0x3f7be0"),
].join(",");
const tmp = mkdtempSync(join(tmpdir(), "vm-cover-"));
const clip = join(tmp, "sample.webm");
execFileSync("ffmpeg", ["-hide_banner", "-loglevel", "error", "-y", "-f", "lavfi", "-i", filter,
  "-c:v", "libvpx-vp9", "-b:v", "150k", "-pix_fmt", "yuv420p", clip]);
const VIDEO = readFileSync(clip).toString("base64");
rmSync(tmp, { recursive: true });

// Made-up comments on it: nothing here is anyone's data.
const PATH = "~/Movies/dashboard-walkthrough.webm";
const e = (text, by = "me", sent = false) => ({ id: Math.random().toString(36).slice(2, 8), text, by, at: 0, sent });
const notes = [
  { id: "c1", t: 3.2, entries: [e("Logo is blurry at this size", "me", true)] },
  { id: "c2", t: 9.6, entries: [e("Sidebar highlight lags a beat behind the click", "me", true),
    e("Transition is 300 ms; dropping it to 120 ms.", "agent", true)] },
  { id: "c3", t: 17.4, entries: [e("Cards should line up with the title, not the sidebar")] },
  { id: "c4", t: 21.0, entries: [e("Check the purple against the dark theme")] },
  { id: "c5", t: 29.8, entries: [e("Chart animation could start sooner", "agent", true)] },
  { id: "c6", t: 38.5, entries: [e("Last bar clips the frame on narrow screens"),
    e("Same on the export view")] },
];

const tokens = `
  --bg-window:#fffdf8; --bg-surface:#f7f3ea; --bg-raised:#f1ece1; --bg-input:#fffdf8;
  --border-subtle:#ded7c8; --border-strong:#c6bcaa;
  --text-primary:#403a31; --text-secondary:#7c7264; --text-muted:#a49a8b; --text-strong:#1e1b16;
  --accent-default:#a2631f; --on-fill:#fffdf8;
  --status-error:#b1442d; --status-warn:#8a6410; --status-info:#2c5f96;
  --radius-sm:4px; --radius-input:6px; --radius-chip:4px; --radius-panel:8px;
  --font-ui: "Inter", -apple-system, "Helvetica Neue", sans-serif;
  --font-reading: "New York", ui-serif, Georgia, serif;
  --font-code: ui-monospace, "SF Mono", Menlo, monospace;`;

const stub = `
<script>
  const VIDEO = "${VIDEO}";
  const state = { current: ${JSON.stringify(PATH)}, recentPaths: [${JSON.stringify(PATH)}],
    ${JSON.stringify("notes:" + PATH)}: ${JSON.stringify(notes)} };
  const noop = () => {};
  window.slate = {
    readState: () => state,
    writeState: (k, v) => { state[k] = v; },
    on: () => noop, setTitle: noop, copy: noop, saveImage: async () => ({ path: "" }),
    sendToClaude: async () => ({ status: "accepted" }),
    tools: { define: noop },
    agent: { status: () => ({ mode: "connected", session: { alive: true, label: "dashboard polish" } }), connect: noop },
    backend: {
      call: async (op, input = {}) => {
        if (op === "stat") return { path: ${JSON.stringify(PATH)}, name: "dashboard-walkthrough.webm",
          size: Math.floor(VIDEO.length * 3 / 4), mtime: 0, mime: "video/webm" };
        if (op === "read") {
          const bin = atob(VIDEO), from = input.offset, to = Math.min(bin.length, from + input.length);
          return { data: btoa(bin.slice(from, to)) };
        }
        if (op === "list") return { videos: [] };
        return {};
      },
    },
  };
  // Once it can show a frame, open comment 2: your note and the agent's reply.
  const ready = setInterval(() => {
    const flag = document.querySelector('.flag[data-id="c2"]');
    if (!flag || document.getElementById("video").readyState < 2) return;
    clearInterval(ready);
    flag.click();
  }, 50);
</script>`;

writeFileSync(out, `<!doctype html><html><head><meta charset="utf-8">
<style>:root{${tokens}}</style>
${stub}</head><body>${slate.replace(/^[\s\S]*?<body>|<\/body>[\s\S]*$/g, "")}
<style>${slate.match(/<style>([\s\S]*?)<\/style>/)[1]}</style></body></html>`);
