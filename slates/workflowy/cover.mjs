// cover.mjs: the marketplace cover, from the real slate.html with a stub
// bridge and a made-up outline. Never installed (catalog dev.files).
//
//   node cover.mjs slate.html /tmp/cover.html
//   "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" --headless=new \
//     --hide-scrollbars --force-device-scale-factor=1.5 --window-size=920,400 \
//     --virtual-time-budget=3000 --screenshot=cover.png file:///tmp/cover.html
//
// 920×400 at 1.5× is the 1380×600 the catalog asks for. Colours are the Paper
// palette's.
import { readFileSync, writeFileSync } from "node:fs";
const [, , src, out] = process.argv;
const slate = readFileSync(src, "utf8");

// A made-up outline: nothing here is anyone's data.
let seq = 0;
const nodes = {};
const kids = {};
function add(parent, name, opts = {}) {
  const id = opts.id ?? "n" + ++seq;
  nodes[id] = { id, name, note: opts.note ?? "", completed: !!opts.done, layout: opts.layout ?? "bullets", parent };
  (kids[parent] ??= []).push(id);
  kids[id] ??= [];
  return id;
}
const work = add("None", "Bakery", { id: "work" });
add("None", "Home");
add("None", "Reading list");
add("None", "Ideas");
const week = add(work, "Week 47 (11/16)", { id: "week" });
const launch = add(week, "Winter menu launch", { id: "launch" });
add(launch, "Finalize the <b>cardamom bun</b> recipe", { done: true });
add(launch, "Photograph the new pastries for the website", { done: true });
add(launch, "Print table cards — check spelling of <i>kouign-amann</i>");
add(launch, "Send the menu to the supplier", { note: "Ask about the price of butter in December" });
const ops = add(week, "Shop", { id: "ops" });
add(ops, "Fix the walk-in fridge door seal", { layout: "todo", done: true });
add(ops, "Schedule weekend shifts", { layout: "todo" });
add(ops, "Order flour: <code>T65 × 25 kg</code>", { layout: "todo" });
const ideas = add(week, "Ideas", { id: "ideas" });
add(ideas, "Sourdough class on Saturday mornings?");
add(ideas, "A loyalty card that stamps itself");

const rec = (id) => ({ ...nodes[id], kids: [...kids[id]] });
const DATA = { nodes, kids };

const tokens = `
  --bg-surface:#fffdf8; --bg-raised:#f1ece1; --bg-input:#fffdf8;
  --border-subtle:#ded7c8; --border-strong:#c6bcaa;
  --text-primary:#403a31; --text-secondary:#7c7264; --text-muted:#a49a8b; --text-strong:#1e1b16;
  --accent-default:#a2631f; --status-error:#b1442d; --status-warn:#8a6410; --status-info:#2c5f96;
  --agent-code-bg:#f1ece1; --agent-code-fg:#7a4a12;
  --radius-sm:4px; --radius-input:6px; --radius-chip:4px; --radius-panel:8px;
  --font-ui: "Inter", -apple-system, "Helvetica Neue", sans-serif;
  --font-mono: ui-monospace, "SF Mono", Menlo, monospace;`;

const stub = `
<script>
  const DATA = ${JSON.stringify(DATA)};
  const rec = (id) => ({ ...DATA.nodes[id], kids: [...(DATA.kids[id] ?? [])] });
  const view = (root, expanded) => {
    const out = [], lists = {};
    if (DATA.nodes[root]) out.push(rec(root));
    let frontier = [root];
    while (frontier.length) {
      const next = [];
      for (const p of frontier) {
        lists[p] = [...(DATA.kids[p] ?? [])];
        for (const c of lists[p]) { out.push(rec(c)); if (expanded.includes(c)) next.push(c); }
      }
      frontier = next;
    }
    return { root, nodes: out, lists, missing: [], full: true, exportState: "ready", loadedAt: Date.now() };
  };
  const state = { zoom: [{ id: "None" }, { id: "work" }, { id: "week" }], expanded: ["launch", "ops", "ideas"], showDone: true };
  const noop = () => {};
  window.slate = {
    readState: () => state, writeState: noop, on: () => noop,
    readPreferences: () => ({ fonts: { session: { family: '"New York", ui-serif, Georgia, serif', size: 16, codeFamily: 'ui-monospace, Menlo, monospace' } } }),
    readTabSettings: () => ({ apiKey: { set: true } }), sidebarTab: () => ({ id: "t1", label: "Workflowy" }),
    openTabSettings: noop, openLauncher: async () => {}, copy: noop, openPanel: async () => {},
    backend: {
      on: () => noop,
      call: async (op, input = {}) => {
        if (op === "useTab") return { changed: false, replaced: false };
        if (op === "status") return { hasKey: true, full: true, exportState: "ready", streamer: { on: false } };
        if (op === "view") return view(input.root, input.expanded ?? []);
        if (op === "children") { const out = [], lists = {}; for (const p of input.parents) { lists[p] = [...(DATA.kids[p] ?? [])]; out.push(...lists[p].map(rec)); } return { nodes: out, lists }; }
        if (op === "sync") return { skipped: true };
        if (op === "records") return { nodes: input.ids.filter((id) => DATA.nodes[id]).map(rec), missing: [] };
        return {};
      },
    },
  };
</script>`;

writeFileSync(out, `<!doctype html><html><head><meta charset="utf-8">
<style>:root{${tokens}} html,body{margin:0;background:var(--bg-surface);} #__cf_root{padding:0}</style>
${stub}</head><body><div id="__cf_root">${slate}</div></body></html>`);
