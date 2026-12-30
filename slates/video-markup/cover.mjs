// cover.mjs: the marketplace cover, from the real slate.html with a stub
// bridge, a made-up screen recording and made-up comments. Never installed
// (catalog dev.files). Needs ffmpeg with libvpx for the sample clip.
//
//   node cover.mjs slate.html /tmp/cover.html
//   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
//     --hide-scrollbars --force-device-scale-factor=0.8 --window-size=1725,750 \
//     --autoplay-policy=no-user-gesture-required \
//     --virtual-time-budget=6000 --screenshot=cover.png file:///tmp/cover.html
//
// 1725×750 at 0.8× is the 1380×600 the catalog asks for. Colours are the Paper palette's.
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
  box(16, 106, 168, 28, "0x3f7be0@0.25"),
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

// A made-up narration for the transcript panel: each word's start time.
const said = [
  [0.6, "Here's the new dashboard, starting from the overview."],
  [4.2, "The logo up top still looks soft at this size."],
  [8.1, "Clicking down the sidebar, watch the highlight follow."],
  [13.0, "It trails the click by a beat, which feels slow."],
  [17.2, "The three cards line up under the title."],
  [22.4, "Purple is the new accent for reports."],
  [27.5, "Below that, the weekly chart animates in."],
  [33.0, "It waits a moment before it starts."],
  [38.2, "On a narrow window the last bar gets clipped."],
];
const segments = said.map(([s, text], i) => {
  const ws = text.split(" "), e = i < said.length - 1 ? said[i + 1][0] - 0.4 : 44;
  return { s, e, text, w: ws.map((_, k) => Math.round((s + (k * (e - s - 0.6)) / ws.length) * 100) / 100) };
});

// Made-up comments on it: nothing here is anyone's data.
const PATH = "~/Movies/dashboard-walkthrough.webm";
const e = (text, by = "me", sent = false) => ({ id: Math.random().toString(36).slice(2, 8), text, by, at: 0, sent });
const notes = [
  { id: "c1", t: 3.2, entries: [e("Logo is blurry at this size", "me", true)] },
  { id: "c2", t: 9.6, entries: [{ ...e("Sidebar highlight lags a beat behind the click", "me", true),
      // drawn over the frame: a box round the highlight, an arrow at it
      marks: [{ k: "rect", c: "#ff3b30", w: 0.009, a: [0.008, 0.18], b: [0.205, 0.27] },
        { k: "arrow", c: "#ff3b30", w: 0.009, a: [0.36, 0.40], b: [0.22, 0.25] }] },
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
  const state = { current: ${JSON.stringify(PATH)}, recentPaths: [${JSON.stringify(PATH)}], showTranscript: true,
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
      on: noop,
      call: async (op, input = {}) => {
        if (op === "transcript") return { segments: ${JSON.stringify(segments)}, next: null, model: "", at: 0 };
        if (op === "transcriber") return { ok: true };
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
