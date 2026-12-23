import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { brotliCompressSync } from "node:zlib";
import { buildPreview, extractDesign } from "../design-tools/build-preview.mjs";
import { readStarlingPalettes, readStarlingThemes } from "../design-tools/read-starling-palettes.mjs";
import { previewInput } from "../scripts/lib/preview-input.mjs";

const html = '<!doctype html><html><head><meta charset="utf-8"><title>Test</title><script>const early = 42;</script></head><body>€ $&</body></html>';

// Exercise the asset reader on CI without a Starling installation or real theme data.
function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), "starling-preview-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "starling");
  const fields = [
    "bg-window", "bg-surface", "bg-raised", "bg-input", "border-subtle", "border-strong",
    "text-primary", "text-secondary", "text-muted", "text-strong", "accent-default",
    "status-success", "status-error", "status-warn", "status-info", "agent-code-fg",
    "row-hover", "agent-shadow",
  ];
  const mapping = fields.map(name => `"--${name}":x.${name === "accent-default" ? "accent" : "window"}`);
  function install(accent) {
    const source = `throw Error("Never execute the bundle");
      const table=[{key:\`one\`,label:\`First\`,hint:\`A\`,window:\`#123456\`,accent:\`${accent}\`,ansi:{accent:\`#000000\`}},
      {key:\`two\`,label:\`Second\`,hint:\`B\`,window:\`#eeeeee\`,accent:\`#012345\`,light:!0}];
      function styles(x){return{${mapping}}}`.replace(/\n +/g, "");
    writeFileSync(file, Buffer.concat([
      Buffer.from("/assets/index-other.css/assets/index-Test_01.js"),
      brotliCompressSync(Buffer.from(source)),
      Buffer.from("other assets"),
    ]));
  }
  install("#abcdef");
  const data = join(dir, ".local/share/com.cocoon-ai.starling");
  mkdirSync(data, { recursive: true });
  const settings = join(data, "settings.json");
  const select = appPalette => writeFileSync(settings, JSON.stringify({ appPalette, unrelated: "private-value" }));
  select("one");
  return { file, install, settings, select, themes: () => readStarlingThemes(file, settings) };
}

test("the installed bundle supplies theme names, modes and token mappings on every read", t => {
  const { file, install } = fixture(t);
  const palettes = readStarlingPalettes(file);
  assert.deepEqual(palettes.map(p => [p.key, p.label, p.mode]), [
    ["one", "First", "dark"], ["two", "Second", "light"],
  ]);
  assert.equal(palettes[0].tokens["--accent-default"], "#abcdef");
  install("#654321");
  assert.equal(readStarlingPalettes(file)[0].tokens["--accent-default"], "#654321");
  install("</style>");
  assert.throws(() => readStarlingPalettes(file), /invalid --accent-default/i);
  writeFileSync(file, "unsupported");
  assert.throws(() => readStarlingPalettes(file), /embedded Starling UI/);
});

test("the preview is removable, has no embedded fonts and supplies tokens before design scripts run", t => {
  const { themes, select } = fixture(t);
  select("two");
  const preview = buildPreview(html, themes());
  assert.equal(preview, buildPreview(html, themes()));
  assert.doesNotMatch(preview, /private-value/);
  assert.ok(preview.indexOf('dataset.palette = "two"') < preview.indexOf("const early"));
  assert.match(preview, /dataset.paletteMode = "light"/);
  assert.doesNotMatch(preview, /@font-face|data:font|woff2|font-licenses/);
  assert.doesNotMatch(preview, /<theme-preview-tools\b/);
  assert.ok(preview.indexOf('customElements.define("theme-preview-tools"') <
    preview.indexOf('document.createElement("theme-preview-tools")'));
  const choices = JSON.parse(preview.match(/<script type="application\/json">(.*?)<\/script>/)[1]);
  assert.deepEqual(choices.map(p => p.swatches[2]), ["#abcdef", "#012345"]);
  for (const [, script] of preview.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script);
  const clean = extractDesign(preview);
  assert.equal(clean, html);
});

test("the picker wraps and restores a title-led Slate fragment byte for byte", t => {
  const { themes } = fixture(t);
  const fragment = '<title>Notes</title>\n<style>:root{--text-primary:#333}</style>\n<main>Notes</main>\n';
  const preview = buildPreview(fragment, themes());
  assert.match(preview, /theme-preview-tools/);
  assert.equal(extractDesign(preview), fragment);
});

test("the configured appPalette determines both frame colors and the picker reset target without head scripts", t => {
  const { themes, select } = fixture(t);
  for (const { key, mode, tokens } of themes().palettes) {
    select(key);
    const preview = buildPreview(html, themes());
    const styles = preview.split("</head>")[0].match(/<style>[\s\S]*?<\/style>/g).join("");
    const active = styles.match(/:root\{([^}]+)\}/)[1];
    assert.ok(active.includes("color-scheme:" + mode));
    for (const [name, value] of Object.entries(tokens)) assert.ok(active.includes(name + ":" + value));
    assert.ok(preview.split("<body>")[1].includes(`<template data-initial-palette="${key}">`));
  }
});

test("refresh preserves edits and replaces the previous toolbar and palette values", t => {
  const { themes, select, install } = fixture(t);
  const old = buildPreview(html, themes()).replace("€", "edited");
  install("#987654");
  select("two");
  const updated = buildPreview(extractDesign(old), themes());
  assert.equal(updated, buildPreview(html.replace("€", "edited"), themes()));
  assert.doesNotMatch(updated, /#abcdef/);
  assert.equal(buildPreview(extractDesign(updated), themes()), updated);
  assert.equal(extractDesign(html), html);
  assert.throws(() => extractDesign(old.replace("END DESIGN-ONLY PREVIEW HOST", "")), /markers/);
  assert.throws(() => extractDesign(old + old), /markers/);
});

test("missing, malformed or unknown Starling preferences stop the build", t => {
  const { themes, select, settings } = fixture(t);
  for (const invalid of [undefined, null, "", 123, "unknown"]) {
    select(invalid);
    assert.throws(themes, /appPalette/);
  }
  writeFileSync(settings, "private-value invalid JSON");
  assert.throws(themes, err => /Invalid JSON/.test(err.message) && !err.message.includes("private-value"));
  rmSync(settings);
  assert.throws(themes, { code: "ENOENT" });
});

test("malformed sources and nested previews fail explicitly", t => {
  const { themes } = fixture(t);
  assert.throws(() => buildPreview("<div>partial</div>", themes()), /HTML document/);
  assert.throws(() => buildPreview(buildPreview(html, themes()), themes()), /Already a preview/);
});

test("project inputs stay within the selected project and file inputs work outside Starling", () => {
  assert.equal(previewInput("project:my-draft", "example"),
    join(homedir(), ".local/share/com.cocoon-ai.starling/projects/example/slates/my-draft/slate.html"));
  assert.equal(previewInput("draft.html", ""), resolve("draft.html"));
  assert.throws(() => previewInput("project:my-draft", ""), /STARLING_PROJECT_ID/);
  assert.throws(() => previewInput("project:my-draft", ".."), /STARLING_PROJECT_ID/);
  assert.throws(() => previewInput("project:../other", "example"), /SLATE_NAME/);
});

test("a project design keeps its chosen name, title and edits across wrap, refresh and unwrap", t => {
  const { file, select } = fixture(t);
  const home = dirname(file);
  const root = join(home, ".local/share/com.cocoon-ai.starling/projects/example/slates");
  const id = "notes.v2";
  const folder = join(root, id);
  const input = join(folder, "slate.html");
  const source = html.replace("<title>Test</title>", "<title>My Notes</title>");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "slate.json"), JSON.stringify({ name: "My Notes", design: {} }));
  writeFileSync(input, source);
  mkdirSync(join(root, "ordinary"));
  writeFileSync(join(root, "ordinary/slate.json"), JSON.stringify({ name: "Ordinary" }));
  writeFileSync(join(root, "ordinary/slate.html"), html);
  const builder = fileURLToPath(new URL("../design-tools/build-preview.mjs", import.meta.url));
  const run = (...args) => execFileSync(process.execPath, [builder, ...args], {
    env: { ...process.env, HOME: home, STARLING_PROJECT_ID: "example", TMPDIR: home },
    encoding: "utf8", stdio: "pipe",
  }).trim();
  assert.equal(run("--list-designs"), id + "\tMy Notes");
  const target = "project:" + id;
  const output = run(target, "--starling", file);
  const wrapped = readFileSync(output, "utf8");
  assert.match(wrapped, /data-initial-palette="one"/);
  assert.equal(readFileSync(input, "utf8"), source);
  assert.equal(extractDesign(wrapped), source);
  // Simulate publishing the generated HTML, followed by a design edit.
  writeFileSync(input, wrapped.replace("€", "edited"));
  select("two");
  const updated = run(target, "--refresh", "--starling", file);
  writeFileSync(input, readFileSync(updated));
  assert.match(readFileSync(input, "utf8"), /data-initial-palette="two"/);
  assert.match(run(target, "--check", "--starling", file), /matches/);
  const clean = run(target, "--unwrap");
  assert.equal(readFileSync(clean, "utf8"), source.replace("€", "edited"));
  assert.equal(readFileSync(input, "utf8"), readFileSync(updated, "utf8"));
});

test("the CLI keeps generated palette data outside the repository and detects stale previews without rewriting them", t => {
  const { file, select } = fixture(t);
  const builder = fileURLToPath(new URL("../design-tools/build-preview.mjs", import.meta.url));
  const input = join(dirname(file), "draft.html");
  writeFileSync(input, html);
  const run = (temp, source, ...options) => execFileSync(process.execPath, [builder, source, "--starling", file, ...options], {
    env: { ...process.env, HOME: dirname(file), TMPDIR: temp }, encoding: "utf8", stdio: "pipe",
  }).trim();
  const output = run(dirname(file), input);
  const saved = readFileSync(output, "utf8");
  assert.match(run(dirname(file), output, "--check"), /matches the current build/);
  select("two");
  assert.throws(() => run(dirname(file), output, "--check"), /differs from the current build/);
  assert.equal(readFileSync(output, "utf8"), saved);
  assert.equal(dirname(dirname(output)), realpathSync(dirname(file)));
  assert.match(readFileSync(output, "utf8"), /--accent-default:#abcdef/);
  assert.equal(readFileSync(input, "utf8"), html);
  assert.throws(() => run(dirname(builder), input), /outside the repository/);
});
