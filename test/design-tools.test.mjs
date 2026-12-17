import { test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Script } from "node:vm";
import { brotliCompressSync } from "node:zlib";
import { buildPreview } from "../design-tools/build-preview.mjs";
import { readStarlingPalettes } from "../design-tools/read-starling-palettes.mjs";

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
  return { file, install };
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
  const palettes = readStarlingPalettes(fixture(t).file);
  const preview = buildPreview(html, "two", palettes);
  assert.equal(preview, buildPreview(html, "two", palettes));
  assert.ok(preview.indexOf('dataset.palette = "two"') < preview.indexOf("const early"));
  assert.match(preview, /dataset.paletteMode = "light"/);
  assert.doesNotMatch(preview, /@font-face|data:font|woff2|font-licenses/);
  assert.equal(preview.match(/<theme-preview-tools>/g).length, 1);
  const choices = JSON.parse(preview.match(/<script type="application\/json">(.*?)<\/script>/)[1]);
  assert.deepEqual(choices.map(p => p.swatches[2]), ["#abcdef", "#012345"]);
  for (const [, script] of preview.matchAll(/<script>([\s\S]*?)<\/script>/g)) new Script(script);
  const clean = preview.replace(/\n<!-- BEGIN DESIGN-ONLY PREVIEW (HOST|TOOLS) -->[\s\S]*?<!-- END DESIGN-ONLY PREVIEW \1 -->\n/g, "");
  assert.equal(clean, html);
  const shipping = readFileSync(new URL("../slates/fossil/slate.html", import.meta.url), "utf8");
  assert.doesNotMatch(shipping, /theme-preview-tools|restoreTheme/);
});

test("missing or unknown themes, malformed sources and nested previews fail explicitly", t => {
  const palettes = readStarlingPalettes(fixture(t).file);
  assert.throws(() => buildPreview(html, undefined, palettes), /--theme/);
  assert.throws(() => buildPreview(html, "unknown", palettes), /--theme/);
  assert.throws(() => buildPreview("<div>partial</div>", "one", palettes), /HTML document/);
  assert.throws(() => buildPreview(buildPreview(html, "one", palettes), "two", palettes), /Already a preview/);
});

test("the CLI keeps generated palette data in a temporary directory outside the repository", t => {
  const { file } = fixture(t);
  const builder = fileURLToPath(new URL("../design-tools/build-preview.mjs", import.meta.url));
  const input = join(dirname(file), "draft.html");
  writeFileSync(input, html);
  const run = temp => execFileSync(process.execPath, [builder, input, "--theme", "one", "--starling", file], {
    env: { ...process.env, TMPDIR: temp }, encoding: "utf8", stdio: "pipe",
  }).trim();
  const output = run(dirname(file));
  assert.equal(dirname(dirname(output)), realpathSync(dirname(file)));
  assert.match(readFileSync(output, "utf8"), /--accent-default:#abcdef/);
  assert.equal(readFileSync(input, "utf8"), html);
  assert.throws(() => run(dirname(builder)), /outside the repository/);
});
