import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, resolve, sep } from "node:path";
import { parseArgs } from "node:util";

// Each runner owns its arguments. A local profile replaces the entire list.
export function browserOptions(profile, options) {
  let args = process.argv.slice(2);
  if (args[0] === "--local") {
    assert.equal(args.length, 1, "Use --local on its own.");
    args = JSON.parse(readFileSync(profile, "utf8"));
    assert.ok(Array.isArray(args) && args.every(arg => typeof arg === "string"),
      "Expected a JSON array of command-line arguments in " + profile.pathname);
  }
  return parseArgs({ args, options: {
    playwright: { type: "string" },
    chromium: { type: "string" },
    screenshots: { type: "boolean" },
    help: { type: "boolean" },
    ...options,
  } }).values;
}

export const desktop = { width: 1200, height: 800 };

export async function withChromium(values, run) {
  const playwright = values.playwright === undefined ? "playwright" : resolve(values.playwright);
  const { chromium } = createRequire(import.meta.url)(playwright);
  let archive;
  if (values.screenshots) {
    const temp = realpathSync(tmpdir());
    const repo = resolve(import.meta.dirname, "../..");
    assert.ok(temp !== repo && !temp.startsWith(repo + sep), "Set TMPDIR outside the repository.");
    archive = mkdtempSync(join(temp, "starling-check-"));
    console.log("Screenshots in", archive);
  }
  const browser = await chromium.launch({ executablePath: values.chromium });
  const errors = [];
  async function newPage(prefix) {
    const page = await browser.newPage({ viewport: desktop });
    page.setDefaultTimeout(5000);
    page.on("pageerror", err => errors.push(err));
    await page.route("**/*", route => route.abort());
    const capture = async name => {
      if (archive) await page.screenshot({ path: join(archive, prefix + "-" + name + ".png") });
    };
    return { page, capture };
  }
  try {
    await run(newPage);
    if (errors.length) throw new AggregateError(errors, "Browser errors");
  } finally {
    await browser.close();
  }
}
