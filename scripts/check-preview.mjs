// Optional browser checks for the design tools. Run with --help for dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { buildPreview, extractDesign } from "../design-tools/build-preview.mjs";
import { readStarlingThemes } from "../design-tools/read-starling-palettes.mjs";
import { checkFossilColors, exerciseView, selectDiff, verifyDiff } from "./lib/check-fossil-demo.mjs";
import { previewInput } from "./lib/preview-input.mjs";
import { mountDesign } from "./lib/mount-design.mjs";

const options = {
  starling: { type: "string" },
  chromium: { type: "string" },
  playwright: { type: "string" },
  design: { type: "string" },
  "fossil-demo": { type: "boolean" },
  screenshots: { type: "boolean" },
  webkit: { type: "boolean" },
  help: { type: "boolean" },
};
// Load one explicit set of arguments. Never merge a local file into other runs.
let args = process.argv.slice(2);
if (args[0] === "--local") {
  assert.equal(args.length, 1, "Use --local on its own.");
  const file = new URL("../design-tools/preview.local.json", import.meta.url);
  args = JSON.parse(readFileSync(file, "utf8"));
  assert.ok(Array.isArray(args) && args.every(arg => typeof arg === "string"),
    "Expected a JSON array of command-line arguments in preview.local.json.");
}
const { values } = parseArgs({ options, args });
if (values.help) {
  console.log(`Usage: node scripts/check-preview.mjs [--starling FILE] [--chromium FILE]
       [--playwright PACKAGE_DIR] [--design HTML|project:NAME] [--screenshots] [--fossil-demo]
   or: node scripts/check-preview.mjs --webkit --design HTML|project:NAME
   or: node scripts/check-preview.mjs --local

--local reads arguments from design-tools/preview.local.json. See design-tools/README.md.

--design tests a trusted, wrapped design as supplied. Use --fossil-demo only
for this project's sample Fossil checkout. Chromium requires Playwright.
Use --webkit for an offscreen WebKitGTK check on Linux.`);
  process.exit(0);
}

const { palettes, initial } = readStarlingThemes(values.starling);
const fossilDemo = values["fossil-demo"];
if (values.webkit || fossilDemo) assert.ok(values.design, "Supply --design project:NAME or --design FILE.");
const saved = values.design && readFileSync(previewInput(values.design), "utf8");
if (values.design !== undefined) {
  assert.ok(saved && extractDesign(saved) !== saved, "Expected a wrapped design. Build and publish the preview first.");
}
if (values.webkit) {
  const mount = `
    const errors = [];
    window.addEventListener("error", event => errors.push(event.message));
    (${mountDesign})(${JSON.stringify(saved)});`;
  const check = `
    (() => {
      const host = document.querySelector("theme-preview-tools");
      const shadow = host?.shadowRoot;
      const button = shadow?.querySelector("#themeButton");
      const rect = button?.getBoundingClientRect();
      const visible = rect && rect.width > 0 && rect.height > 0 &&
        shadow.elementFromPoint(rect.x + rect.width/2, rect.y + rect.height/2)?.closest("button") === button;
      const palette = () => document.documentElement.dataset.palette;
      const start = palette();
      button?.click();
      const menu = shadow?.querySelector("#themeMenu");
      const choices = menu?.querySelectorAll(".option");
      const count = menu?.getBoundingClientRect().height > 0 ? choices.length : 0;
      if (count) Array.from(choices).find(el => el.dataset.key !== start)?.click();
      const changed = palette();
      shadow?.querySelector("#restoreTheme")?.click();
      return JSON.stringify({ errors, visible, count, start, changed, reset: palette(),
        host: !!host, shadow: !!shadow, registered: !!customElements.get("theme-preview-tools"),
        bodyScripts: document.querySelectorAll("#__cf_root script").length,
        files: document.querySelectorAll(".file").length });
    })()`;
  const report = JSON.parse(execFileSync("python3", [join(import.meta.dirname, "lib/check-webkit.py")], {
    input: JSON.stringify([mount, check]), encoding: "utf8", timeout: 16000,
  }));
  console.log("WebKitGTK checked", values.design, report);
  assert.deepEqual(report.errors, []);
  assert.equal(report.visible, true);
  assert.equal(report.count, palettes.length);
  assert.equal(report.start, initial.key);
  assert.ok(palettes.some(t => t.key === report.changed && t.key !== initial.key));
  assert.equal(report.reset, initial.key);
  if (fossilDemo) assert.equal(report.files, 8);
  process.exit(0);
}
const playwright = values.playwright === undefined ? "playwright" : resolve(values.playwright);
const { chromium } = createRequire(import.meta.url)(playwright);
const desktop = { width: 1200, height: 800 };
let archive;
if (values.screenshots) {
  const temp = realpathSync(tmpdir());
  const repo = resolve(import.meta.dirname, "..");
  assert.ok(temp !== repo && !temp.startsWith(repo + sep), "Set TMPDIR outside the repository.");
  archive = mkdtempSync(join(temp, "starling-check-"));
  console.log("Screenshots in", archive);
}

async function checkTheme(page, theme) {
  const actual = await page.evaluate(names => {
    const root = document.documentElement;
    const style = getComputedStyle(root);
    return {
      key: root.dataset.palette,
      mode: root.dataset.paletteMode,
      tokens: Object.fromEntries(names.map(name => [name, style.getPropertyValue(name).trim()])),
    };
  }, Object.keys(theme.tokens));
  assert.deepEqual(actual, { key: theme.key, mode: theme.mode, tokens: theme.tokens });
}

function screenshots(page, prefix) {
  return async name => {
    if (archive) await page.screenshot({ path: join(archive, prefix + "-" + name + ".png") });
  };
}

async function checkToolbar(page, capture, isView) {
  const tools = page.locator("theme-preview-tools");
  const trigger = tools.locator("#themeButton");
  const menu = tools.locator("#themeMenu");
  const click = id => tools.locator("#" + id).click();
  assert.equal(await menu.locator(".option").count(), palettes.length);
  await checkTheme(page, initial);
  await capture("desktop");
  if (isView) await selectDiff(page);

  for (const theme of palettes) {
    await trigger.click();
    await menu.locator(`[data-key="${theme.key}"]`).click();
    await checkTheme(page, theme);
    if (isView) await verifyDiff(page);
  }
  if (palettes.length > 1) {
    await click("themeNext");
    await checkTheme(page, palettes[0]);
    await click("themePrev");
    await checkTheme(page, palettes.at(-1));
    if (palettes.at(-1) === initial) await click("themeNext");
    await click("restoreTheme");
    await checkTheme(page, initial);
  }

  await trigger.focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  const order = await menu.locator(".option").evaluateAll(items => items.map(item => item.dataset.key));
  const keyboardChoice = palettes.find(t => t.key === order[1 % order.length]);
  await page.keyboard.press("Enter");
  await checkTheme(page, keyboardChoice);
  await click("hideTools");
  assert.equal(await tools.isVisible(), false);
  await capture("clean");
  await page.keyboard.press("t");
  assert.equal(await tools.isVisible(), true);
  await checkTheme(page, keyboardChoice);
  if (isView) await verifyDiff(page);

  for (const width of [320, 390, 530, 540, 700, 900, 1200]) {
    await page.setViewportSize({ width, height: 550 });
    await trigger.click();
    const box = await menu.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width &&
      box.y >= 0 && box.y + box.height <= 550, `Clipped menu at ${width}px`);
    if (width === 390) await capture("mobile-menu");
    await page.keyboard.press("Escape");
    assert.equal(await menu.isVisible(), false);
  }
  await page.setViewportSize(desktop);
}

const browser = await chromium.launch({ executablePath: values.chromium });
try {
  const errors = [];
  async function open(html, designFrame = false) {
    const page = await browser.newPage({ viewport: desktop });
    page.setDefaultTimeout(5000);
    page.on("pageerror", err => errors.push(err));
    await page.route("**/*", route => route.abort());
    if (designFrame) {
      // The design canvas copies head styles and body markup into its own document.
      // A standalone navigation also executes head scripts, hiding initialization bugs.
      await page.setContent('<!doctype html><body><div id="__cf_root"></div>');
      await page.evaluate(mountDesign, html);
    } else await page.setContent(html);
    return page;
  }

  // Overlapping IDs exercise Shadow DOM isolation on a page independent of Fossil.
  const probe = '<!doctype html><html><head><title>Probe</title></head><body>' +
    '<input id="themeButton"><button id="restoreTheme">Untouched</button></body></html>';
  const page = await open(buildPreview(probe, { initial, palettes }));
  await checkToolbar(page, screenshots(page, "toolbar"), false);
  await page.locator("body > input").press("t");
  assert.equal(await page.locator("theme-preview-tools").isVisible(), true);
  assert.equal(await page.locator("body > button").innerText(), "Untouched");
  console.log(`Checked ${palettes.length} installed palettes, menu sizing, keyboard and isolation.`);

  if (saved) {
    const view = await open(saved, true);
    const capture = screenshots(view, "view");
    if (fossilDemo) await checkFossilColors(view, initial.tokens);
    await checkToolbar(view, capture, fossilDemo);
    console.log("Checked the theme picker on", values.design);
    if (fossilDemo) {
      await exerciseView(view, capture);
      const clean = await open(extractDesign(saved));
      assert.equal(await clean.locator("theme-preview-tools").count(), 0);
      await selectDiff(clean);
      await exerciseView(clean, async () => {});
      console.log("Checked the Fossil demo with and without preview tools.");
    }
  }
  if (errors.length) throw new AggregateError(errors, "Browser errors");
} finally {
  await browser.close();
}
