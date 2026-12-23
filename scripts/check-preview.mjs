// Optional browser checks for the design tools. Run with --help for dependencies.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { buildPreview, extractDesign } from "../design-tools/build-preview.mjs";
import { readStarlingThemes } from "../design-tools/read-starling-palettes.mjs";
import { browserOptions, desktop, withChromium } from "./lib/browser.mjs";
import { previewInput } from "./lib/preview-input.mjs";
import { mountDesign } from "./lib/mount-design.mjs";

const values = browserOptions(new URL("../design-tools/preview.local.json", import.meta.url), {
  starling: { type: "string" },
  design: { type: "string" },
  webkit: { type: "boolean" },
});
if (values.help) {
  console.log(`Usage: node scripts/check-preview.mjs [--starling FILE] [--chromium FILE]
       [--playwright PACKAGE_DIR] [--design HTML|project:NAME] [--screenshots]
   or: node scripts/check-preview.mjs --webkit --design HTML|project:NAME
   or: node scripts/check-preview.mjs --local

--local reads arguments from design-tools/preview.local.json. See design-tools/README.md.

--design tests trusted HTML, adding the picker in memory if absent. Chromium requires Playwright.
Use --webkit for an offscreen WebKitGTK check on Linux.`);
  process.exit(0);
}

const { palettes, initial } = readStarlingThemes(values.starling);
if (values.webkit) assert.ok(values.design, "Supply --design project:NAME or --design FILE.");
const source = values.design && readFileSync(previewInput(values.design), "utf8");
const saved = source && extractDesign(source) === source ? buildPreview(source, { initial, palettes }) : source;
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
        bodyScripts: document.querySelectorAll("#__cf_root script").length });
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
  process.exit(0);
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

async function checkToolbar(page, capture) {
  const tools = page.locator("theme-preview-tools");
  const trigger = tools.locator("#themeButton");
  const menu = tools.locator("#themeMenu");
  const click = id => tools.locator("#" + id).click();
  assert.equal(await menu.locator(".option").count(), palettes.length);
  await checkTheme(page, initial);
  await capture("desktop");

  for (const theme of palettes) {
    await trigger.click();
    await menu.locator(`[data-key="${theme.key}"]`).click();
    await checkTheme(page, theme);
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

  for (const width of [320, 390, 530, 540, 700, 900, 1200]) {
    await page.setViewportSize({ width, height: 550 });
    await trigger.click();
    const box = await menu.boundingBox();
    assert.ok(box && box.x >= 0 && box.x + box.width <= width &&
      box.y >= 0 && box.y + box.height <= 550, `Clipped menu at ${width}px`);
    if (width === 390) await capture("mobile-menu");
    if (width <= 390 && palettes.length > 1) {
      const other = palettes.find(theme => theme !== initial);
      await menu.locator(`[data-key="${other.key}"]`).click();
      await checkTheme(page, other);
      await click("restoreTheme");
      await checkTheme(page, initial);
    } else await page.keyboard.press("Escape");
    assert.equal(await menu.isVisible(), false);
  }
  await page.setViewportSize(desktop);
}

await withChromium(values, async newPage => {
  // Give designs time to initialize while the independent probe runs.
  // Work in Progress opens and focuses a sample menu shortly after mounting,
  // which otherwise dismisses the theme picker during the first few clicks.
  const design = saved && await newPage("design");
  if (design) {
    await design.page.setContent('<!doctype html><body><div id="__cf_root"></div>');
    await design.page.evaluate(mountDesign, saved);
  }

  // Overlapping IDs exercise Shadow DOM isolation.
  const probe = '<!doctype html><html><head><title>Probe</title></head><body>' +
    '<input id="themeButton"><button id="restoreTheme">Untouched</button></body></html>';
  const { page, capture } = await newPage("toolbar");
  await page.setContent(buildPreview(probe, { initial, palettes }));
  await checkToolbar(page, capture);
  await page.locator("body > input").press("t");
  assert.equal(await page.locator("theme-preview-tools").isVisible(), true);
  assert.equal(await page.locator("body > button").innerText(), "Untouched");
  console.log(`Checked ${palettes.length} installed palettes, menu sizing, keyboard and isolation.`);

  if (design) {
    await design.page.bringToFront();
    await checkToolbar(design.page, design.capture);
    console.log("Checked the theme picker on", values.design);
  }
});
