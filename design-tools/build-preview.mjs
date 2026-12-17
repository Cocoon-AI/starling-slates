// Build a standalone design preview. Nothing in the installed slate imports this code.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { readStarlingPalettes } from "./read-starling-palettes.mjs";

const assets = join(import.meta.dirname, "theme-preview");
const read = file => readFileSync(join(assets, file), "utf8");
const marker = "<!-- BEGIN DESIGN-ONLY PREVIEW HOST -->";

function declarations({ mode, tokens }) {
  return [`color-scheme:${mode}`, ...Object.entries(tokens).map(([key, value]) => key + ":" + value)].join(";");
}

export function buildPreview(html, theme, palettes = readStarlingPalettes()) {
  const initial = palettes.find(p => p.key === theme);
  if (!initial) throw Error("Select an installed palette with --theme. Use --list-themes for keys.");
  if (html.includes(marker)) throw Error("Already a preview. Build from the original HTML.");
  // Keep the source's encoding declaration ahead of the preview styles.
  const head = /<head(?:\s[^>]*)?>(?:\s*(?:<meta\b[^>]*>|<!--.*?-->|<title>.*?<\/title>))*/is.exec(html);
  const end = html.search(/<\/body\s*>\s*(?:<\/html\s*>)?\s*$/i);
  if (!head || end < head.index) throw Error("Expected a self-contained HTML document with head and closing body.");

  // Install tokens before the design's first script reads computed styles.
  const styles = palettes.map(p => `:root[data-palette="${p.key}"]{${declarations(p)}}`);
  const environment = `
${marker}
<style>
${styles.join("\n")}
${read("frame.css")}
</style>
<script>
document.documentElement.dataset.palette = ${JSON.stringify(initial.key)};
document.documentElement.dataset.paletteMode = ${JSON.stringify(initial.mode)};
</script>
<!-- END DESIGN-ONLY PREVIEW HOST -->
`;
  const swatches = ["--bg-window", "--bg-raised", "--accent-default", "--status-success", "--status-error"];
  const choices = palettes.map(({ key, label, mode, tokens }) => ({
    key, label, mode, swatches: swatches.map(name => tokens[name]),
  }));
  const toolbar = `
<!-- BEGIN DESIGN-ONLY PREVIEW TOOLS -->
<theme-preview-tools>
  <template>
    <style>
      :host { ${declarations(initial)} }
      ${read("component.css")}
    </style>
    ${read("component.html")}
  </template>
  <script type="application/json">${JSON.stringify(choices).replaceAll("<", "\\u003c")}</script>
</theme-preview-tools>
<script>
${read("component.js")}
</script>
<!-- END DESIGN-ONLY PREVIEW TOOLS -->
`;
  const start = head.index + head[0].length;
  return html.slice(0, start) + environment + html.slice(start, end) + toolbar + html.slice(end);
}

function main() {
  const { values, positionals } = parseArgs({
    options: { theme: { type: "string" }, starling: { type: "string" }, "list-themes": { type: "boolean" } },
    allowPositionals: true,
  });
  if (values["list-themes"]) {
    for (const { key, label, mode } of readStarlingPalettes(values.starling)) console.log(`${key}\t${mode}\t${label}`);
    return;
  }
  if (positionals.length !== 1 || !values.theme) {
    throw Error("Usage: node design-tools/build-preview.mjs <design.html> --theme <key> [--starling <file>]");
  }
  const input = resolve(positionals[0]);
  // Generated previews contain installed palette data. Keep them outside the checkout.
  const temp = realpathSync(tmpdir());
  const repository = resolve(import.meta.dirname, "..");
  if (temp === repository || temp.startsWith(repository + sep)) {
    throw Error("Set TMPDIR to a directory outside the repository before building a preview.");
  }
  const preview = buildPreview(readFileSync(input, "utf8"), values.theme, readStarlingPalettes(values.starling));
  const out = mkdtempSync(join(temp, "starling-preview-"));
  const file = join(out, parse(input).name + ".preview.html");
  writeFileSync(file, preview);
  console.log(file);
}

if (import.meta.main) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
