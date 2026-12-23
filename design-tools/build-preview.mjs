// Build a standalone design preview. Nothing in the installed slate imports this code.
import { mkdtempSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, parse, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { readStarlingPalettes, readStarlingThemes } from "./read-starling-palettes.mjs";
import { listDesigns, previewInput } from "../scripts/lib/preview-input.mjs";

const assets = join(import.meta.dirname, "theme-preview");
const read = file => readFileSync(join(assets, file), "utf8");
const marker = "<!-- BEGIN DESIGN-ONLY PREVIEW HOST -->";

// Preserve edits to the design outside the two generated blocks.
export function extractDesign(html) {
  const markers = [...html.matchAll(/<!-- (BEGIN|END) DESIGN-ONLY PREVIEW (HOST|TOOLS) -->/g)];
  if (!markers.length) return html;
  const order = markers.map(m => m[1] + " " + m[2]).join(",");
  if (order !== "BEGIN HOST,END HOST,BEGIN TOOLS,END TOOLS") {
    throw Error("Incomplete or duplicate preview markers. Check the saved design.");
  }
  return html.replace(/\r?\n?<!-- BEGIN DESIGN-ONLY PREVIEW (HOST|TOOLS) -->[\s\S]*?<!-- END DESIGN-ONLY PREVIEW \1 -->\r?\n?/g, "");
}

function declarations({ mode, tokens }) {
  return [`color-scheme:${mode}`, ...Object.entries(tokens).map(([key, value]) => key + ":" + value)].join(";");
}

export function buildPreview(html, { palettes, initial } = readStarlingThemes()) {
  if (html.includes(marker)) throw Error("Already a preview. Use --refresh to replace the preview tools.");
  // Keep the source's encoding declaration ahead of the preview styles.
  // Some Slates start with a title and rely on the browser's implicit head and body.
  const fragment = /^\s*<title\b[^>]*>.*?<\/title>/is.exec(html);
  const head = fragment ?? /<head(?:\s[^>]*)?>(?:\s*(?:<meta\b[^>]*>|<!--.*?-->|<title>.*?<\/title>))*/is.exec(html);
  const end = fragment ? html.length : html.search(/<\/body\s*>\s*(?:<\/html\s*>)?\s*$/i);
  if (!head || end < head.index) throw Error("Expected an HTML document with head and closing body, or a fragment starting with <title>.");

  // Starling mounts head styles and body content, omitting head scripts.
  // Keep preview colors ahead of a design's own :root defaults, including on Reset.
  const styles = palettes.map(p => {
    const selector = p === initial ? "html:root" : `html:root[data-palette="${p.key}"]`;
    return `${selector}{${declarations(p)}}`;
  });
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
<template data-initial-palette="${initial.key}">
    <style>
      :host { ${declarations(initial)} }
      ${read("component.css")}
    </style>
    ${read("component.html")}
  <script type="application/json">${JSON.stringify(choices).replaceAll("<", "\\u003c")}</script>
</template>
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
    options: {
      starling: { type: "string" },
      "list-themes": { type: "boolean" }, refresh: { type: "boolean" },
      check: { type: "boolean" }, unwrap: { type: "boolean" },
      "list-designs": { type: "boolean" }, help: { type: "boolean" },
    },
    allowPositionals: true,
  });
  const usage = `Usage: node design-tools/build-preview.mjs --list-designs | --list-themes
       node design-tools/build-preview.mjs INPUT [--refresh | --check] [--starling FILE]
       node design-tools/build-preview.mjs INPUT --unwrap

INPUT is project:NAME or a local HTML file. Builds print a temporary HTML path.
The picker starts and resets to the theme selected in Starling at build time.
Use mcp__starling__update_slate to publish the file contents to Starling.`;
  if (values.help) return console.log(usage);
  if (values["list-designs"]) {
    const designs = listDesigns();
    if (!designs.length) console.log("No design slates found in this project.");
    for (const { id, name } of designs) console.log(`${id}\t${name}`);
    return;
  }
  if (values["list-themes"]) {
    for (const { key, label, mode } of readStarlingPalettes(values.starling)) console.log(`${key}\t${mode}\t${label}`);
    return;
  }
  const modes = [values.check, values.refresh, values.unwrap].filter(Boolean).length;
  if (positionals.length !== 1 || modes > 1 || (values.unwrap && values.starling)) throw Error(usage);
  const input = previewInput(positionals[0]);
  const html = readFileSync(input, "utf8");
  const design = modes ? extractDesign(html) : html;
  if (modes && design === html) throw Error("No preview markers found. Use INPUT alone to add the toolbar.");
  const preview = values.unwrap ? design : buildPreview(design, readStarlingThemes(values.starling));
  if (values.check) {
    if (preview !== html) throw Error("Saved preview differs from the current build. Refresh and publish it.");
    console.log("Saved preview matches the current build:", input);
    return;
  }
  // Generated previews contain installed palette data. Keep them outside the checkout.
  const temp = realpathSync(tmpdir());
  const repository = resolve(import.meta.dirname, "..");
  if (temp === repository || temp.startsWith(repository + sep)) {
    throw Error("Set TMPDIR to a directory outside the repository before building a preview.");
  }
  const out = mkdtempSync(join(temp, "starling-preview-"));
  const file = join(out, parse(input).name + (values.unwrap ? ".clean.html" : ".preview.html"));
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
