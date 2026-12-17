// Optional browser checks for the design tools. Run with --help for dependencies.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";
import { buildPreview } from "../design-tools/build-preview.mjs";
import { readStarlingPalettes } from "../design-tools/read-starling-palettes.mjs";
import { exerciseView, selectDiff, verifyDiff } from "./lib/check-the-view.mjs";

const { values } = parseArgs({
  options: {
    theme: { type: "string" },
    starling: { type: "string" },
    chromium: { type: "string" },
    "the-view": { type: "string" },
    screenshots: { type: "boolean" },
    help: { type: "boolean" },
  },
});
if (values.help || !values.theme) {
  console.log(`Usage: node scripts/check-preview.mjs --theme KEY [--starling FILE] [--chromium FILE]
       [--the-view HTML] [--screenshots]

Requires Playwright, Chromium and Starling. Use design-tools/build-preview.mjs
--list-themes to choose the starting palette. Supply a trusted local copy of
The View to also exercise the Fossil design. Screenshots go to a fresh temporary directory.`);
  process.exit(values.help ? 0 : 1);
}

const palettes = readStarlingPalettes(values.starling);
const initial = palettes.find(t => t.key === values.theme);
assert.ok(initial, "Unknown --theme. List keys with node design-tools/build-preview.mjs --list-themes");
const { chromium } = createRequire(import.meta.url)("playwright");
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
  async function open(html) {
    const page = await browser.newPage({ viewport: desktop });
    page.setDefaultTimeout(5000);
    page.on("pageerror", err => errors.push(err));
    await page.route("**/*", route => route.abort());
    await page.setContent(html);
    return page;
  }

  // Overlapping IDs exercise Shadow DOM isolation on a page independent of Fossil.
  const probe = '<!doctype html><html><head><title>Probe</title></head><body>' +
    '<input id="themeButton"><button id="restoreTheme">Untouched</button></body></html>';
  const page = await open(buildPreview(probe, initial.key, palettes));
  await checkToolbar(page, screenshots(page, "toolbar"), false);
  await page.locator("body > input").press("t");
  assert.equal(await page.locator("theme-preview-tools").isVisible(), true);
  assert.equal(await page.locator("body > button").innerText(), "Untouched");
  console.log(`Checked ${palettes.length} installed palettes, menu sizing, keyboard and isolation.`);

  if (values["the-view"]) {
    // Exercise the current source against the saved design, ignoring its older wrapper.
    const design = readFileSync(values["the-view"], "utf8")
      .replace(/<!-- BEGIN DESIGN-ONLY PREVIEW (HOST|TOOLS) -->[\s\S]*?<!-- END DESIGN-ONLY PREVIEW \1 -->/g, "");
    const view = await open(buildPreview(design, initial.key, palettes));
    const capture = screenshots(view, "view");
    await checkToolbar(view, capture, true);
    await exerciseView(view, capture);
    const clean = await open(design);
    assert.equal(await clean.locator("theme-preview-tools").count(), 0);
    await selectDiff(clean);
    await exerciseView(clean, async () => {});
    console.log("Checked The View with and without preview tools.");
  }
  if (errors.length) throw new AggregateError(errors, "Browser errors");
} finally {
  await browser.close();
}
