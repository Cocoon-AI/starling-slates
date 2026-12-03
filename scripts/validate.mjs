#!/usr/bin/env node
// Checks the catalog and every slate folder against the rules in CONTRIBUTING.md.
// Node built-ins only, so it runs the same in CI and on your machine:
//
//   node scripts/validate.mjs               everything, including dev builds
//   node scripts/validate.mjs --no-build    skip running dev.build scripts
//   node scripts/validate.mjs --base main   also check that every slate whose
//       shipped files changed since main has a higher version (CI passes the
//       pull request's base; without --base that check is skipped), and
//       that no slate already on the base changed its id
//
// Exits 1 when anything fails. A dev build that changes slate.html is
// reported and the committed file is put back, so a local run never edits
// your checkout.
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, lstatSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { validateSchema } from "./lib/schema.mjs";
import {
  compareVersions, COVERS, declaredFiles, describePermissions, fetchKind, isDeclarableFile,
  isIconValue, isSlateId, MAX_FILE_BYTES, MAX_FILES, NAME_RE, parsePermissions, parseVersion,
  SHAREABLE, shippedFiles, SLATE_API_VERSION,
} from "./lib/slate.mjs";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const SLATES = join(ROOT, "slates");
const args = process.argv.slice(2);
const runBuilds = !args.includes("--no-build");
const baseRef = args.includes("--base") ? args[args.indexOf("--base") + 1] : null;
const inCi = !!process.env.GITHUB_ACTIONS;

const problems = [];
const folders = new Set();
function fail(where, message) {
  problems.push({ where, message });
}

const readJson = (path) => JSON.parse(readFileSync(path, "utf8"));
const rel = (p) => relative(ROOT, p).split(sep).join("/");
const git = (...a) => execFileSync("git", ["-C", ROOT, ...a], { encoding: "utf8", maxBuffer: 64 << 20, stdio: ["ignore", "pipe", "pipe"] });
const show = (rev, path) => {
  try { return git("show", `${rev}:${path}`); } catch { return null; }
};

// ── the base, for the version-bump check ─────────────────────────────────

// The merge base with --base, and every path under slates/ that differs from
// it in the working tree (committed or not, untracked included).
let mergeBase = null;
const changedSinceBase = new Set();
if (args.includes("--base")) {
  try {
    if (!baseRef || baseRef.startsWith("--")) throw new Error("--base needs a ref, such as main or origin/main");
    mergeBase = git("merge-base", baseRef, "HEAD").trim();
    const paths = git("diff", "--name-only", "--no-renames", mergeBase, "--", "slates/").split("\n")
      .concat(git("ls-files", "--others", "--exclude-standard", "--", "slates/").split("\n"));
    for (const p of paths) if (p) changedSinceBase.add(p);
  } catch (e) {
    fail("--base", `can't compare with ${baseRef ? JSON.stringify(baseRef) : "nothing"}: ${(e.stderr || e.message || "").toString().trim().split("\n")[0]}`);
    report();
  }
}

// ── curators ─────────────────────────────────────────────────────────────

// The GitHub logins CODEOWNERS names, lowercased: their slates may use the
// `starling.` prefix. Read from the base when there is one, so a pull request
// can't make its own author a curator.
function codeOwners() {
  const owners = new Set();
  for (const path of [".github/CODEOWNERS", "CODEOWNERS", "docs/CODEOWNERS"]) {
    const text = mergeBase ? show(mergeBase, path)
      : existsSync(join(ROOT, path)) ? readFileSync(join(ROOT, path), "utf8") : null;
    if (text === null) continue;
    for (const line of text.split(/\r?\n/)) {
      const tokens = line.replace(/(^|\s)#.*$/, "").trim().split(/\s+/).slice(1);
      for (const t of tokens) if (/^@[A-Za-z0-9-]+$/.test(t)) owners.add(t.slice(1).toLowerCase());
    }
    break; // GitHub reads the first of these that exists
  }
  return owners;
}
const curators = codeOwners();
const FIRST_PARTY = "starling";

// ── the catalog ───────────────────────────────────────────────────────────

let catalog;
try {
  catalog = readJson(join(ROOT, "catalog.json"));
} catch (e) {
  fail("catalog.json", `does not parse: ${e.message}`);
  report();
}

const schema = readJson(join(ROOT, "schema", "catalog.schema.json"));
for (const e of validateSchema(schema, catalog)) fail("catalog.json", e);

const entries = catalog && typeof catalog.slates === "object" && catalog.slates && !Array.isArray(catalog.slates)
  ? catalog.slates : {};

// The schema already refuses unknown fields; these get a sentence of their own.
for (const [name, entry] of Object.entries(entries)) {
  for (const k of ["permissions", "trusted", "verified", "name", "description", "icon", "backend", "apiVersion"]) {
    if (entry && typeof entry === "object" && k in entry) {
      fail(`catalog.json slates.${name}`, `"${k}" never goes in the catalog: it comes from the slate's own slate.json, and the catalog grants nothing`);
    }
  }
}

const categoryIds = new Set();
for (const c of Array.isArray(catalog?.categories) ? catalog.categories : []) {
  if (categoryIds.has(c?.id)) fail("catalog.json categories", `duplicate category id "${c.id}"`);
  categoryIds.add(c?.id);
}

// slates.json is what today's library reader takes its display name from.
try {
  const label = readJson(join(ROOT, "slates.json"));
  const keys = label && typeof label === "object" ? Object.keys(label) : [];
  if (keys.length !== 1 || keys[0] !== "name") fail("slates.json", 'must be exactly { "name": … }');
  else if (label.name !== catalog?.name) fail("slates.json", `name "${label.name}" differs from catalog.json's "${catalog?.name}"`);
} catch (e) {
  fail("slates.json", `missing or does not parse: ${e.message}`);
}

// The app also lists slate folders at a library's root, so none may sit there.
for (const d of readdirSync(ROOT, { withFileTypes: true })) {
  if (d.isDirectory() && existsSync(join(ROOT, d.name, "slate.html"))) {
    fail(d.name, "a slate folder at the repo root: slates live under slates/<name>/");
  }
}

// ── folders ⇄ entries ────────────────────────────────────────────────────

for (const d of existsSync(SLATES) ? readdirSync(SLATES, { withFileTypes: true }) : []) {
  if (d.isDirectory() && !d.isSymbolicLink()) folders.add(d.name);
  else fail(`slates/${d.name}`, "only slate folders belong in slates/");
}
const lowered = new Map();
for (const f of folders) {
  if (!NAME_RE.test(f)) fail(`slates/${f}`, "a slate's folder name is letters, digits, '.', '_' or '-', starting with a letter or digit, at most 64 characters");
  if (lowered.has(f.toLowerCase())) fail(`slates/${f}`, `differs from slates/${lowered.get(f.toLowerCase())} only in case`);
  lowered.set(f.toLowerCase(), f);
  if (!(f in entries)) fail(`slates/${f}`, "has no catalog entry: add one to catalog.json (internal: true if it should not be listed)");
}
for (const name of Object.keys(entries)) {
  if (!folders.has(name)) fail(`catalog.json slates.${name}`, `has no folder: slates/${name}/ does not exist`);
}

// ── each slate ───────────────────────────────────────────────────────────

/** Every file under `dir`, relative, with "/" separators. Symlinks are refused. */
function walk(dir, where) {
  const out = [];
  for (const d of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, d.name);
    if (d.isSymbolicLink()) fail(rel(p), "is a symbolic link; slates ship plain files");
    else if (d.isDirectory()) out.push(...walk(p, where));
    else out.push(relative(where, p).split(sep).join("/"));
  }
  return out;
}

const builds = [];
const ids = new Map();

for (const name of [...folders].filter((f) => f in entries).sort()) {
  const entry = entries[name] ?? {};
  const dir = join(SLATES, name);
  const where = `slates/${name}`;
  const listed = entry.internal !== true;

  if (!existsSync(join(dir, "slate.html"))) fail(where, "has no slate.html");

  let manifest = {};
  if (existsSync(join(dir, "slate.json"))) {
    try {
      manifest = readJson(join(dir, "slate.json"));
      if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) {
        fail(`${where}/slate.json`, "must be a JSON object");
        manifest = {};
      }
    } catch (e) {
      fail(`${where}/slate.json`, `does not parse: ${e.message}`);
    }
  } else if (listed) {
    fail(where, "has no slate.json; a listed slate needs one for its description and icon");
  }

  // apiVersion: absent is 1. Newer than the newest release can't run its helper there.
  if ("apiVersion" in manifest) {
    const v = manifest.apiVersion;
    if (!Number.isInteger(v) || v < 1) fail(`${where}/slate.json`, `apiVersion must be a whole number from 1, got ${JSON.stringify(v)}`);
    else if (v > SLATE_API_VERSION) fail(`${where}/slate.json`, `apiVersion ${v} is newer than the newest released Starling (${SLATE_API_VERSION})`);
  }

  // id + version: what makes two copies of a slate the same slate, and which is newer.
  const id = isSlateId(manifest.id) ? manifest.id : null;
  const version = parseVersion(manifest.version);
  const login = typeof entry.author?.github === "string" ? entry.author.github.toLowerCase() : null;
  const slug = name.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+/, "") || "slate";
  if (!("id" in manifest)) fail(`${where}/slate.json`, `needs an "id", such as "${login ?? "<your-github-login>"}.${slug}"`);
  else if (!id) fail(`${where}/slate.json`, `id ${JSON.stringify(manifest.id)} is not valid: lowercase segments of letters, digits and '-' joined by '.', at least two, at most 100 characters`);
  if (!("version" in manifest)) fail(`${where}/slate.json`, 'needs a "version", MAJOR.MINOR.PATCH such as "1.0.0"');
  else if (!version) fail(`${where}/slate.json`, `version ${JSON.stringify(manifest.version)} is not MAJOR.MINOR.PATCH (whole numbers, no leading zeros, no suffix)`);
  if (id) {
    if (ids.has(id)) fail(`${where}/slate.json`, `id "${id}" is already slates/${ids.get(id)}'s: every slate needs its own`);
    else ids.set(id, name);
    const owner = id.split(".")[0];
    const allowed = [login, login && curators.has(login) ? FIRST_PARTY : null].filter(Boolean);
    if (login && !allowed.includes(owner)) {
      fail(`${where}/slate.json`, `id "${id}" starts with "${owner}", but the catalog's author is ${entry.author.github}: use "${login}.${id.split(".").slice(1).join(".")}"`
        + (owner === FIRST_PARTY ? ` ("${FIRST_PARTY}." is for slates written by a curator listed in CODEOWNERS)` : ""));
    }
  }

  // Compared with the base, matched by folder: a renamed folder is a new slate.
  if (mergeBase && show(mergeBase, `${where}/slate.html`) !== null) {
    let baseManifest = {};
    try { baseManifest = JSON.parse(show(mergeBase, `${where}/slate.json`) ?? "{}") ?? {}; } catch { /* unreadable: no version */ }

    // The id stays put: Starling keeps one installed copy per id, so a new id
    // splits everyone who installed the old one off from every later update.
    // A slate the base has without an id may gain one.
    const baseId = typeof baseManifest.id === "string" ? baseManifest.id : null;
    if (baseId && manifest.id !== baseId) {
      const now = typeof manifest.id === "string" ? `"${manifest.id}"` : "none";
      fail(`${where}/slate.json`, `id changed from "${baseId}" to ${now}: every installed copy is keyed on "${baseId}", so a different id would split installs into two slates. Keep "id": "${baseId}". If a rename is really intended, add the slate under a new folder as a new slate and ask a curator`);
    }

    // A change to anything that ships needs a higher version than the base's.
    const shipped = shippedFiles(declaredFiles(baseManifest.files), declaredFiles(manifest.files));
    const touched = [...changedSinceBase]
      .filter((p) => p.startsWith(`${where}/`))
      .map((p) => p.slice(where.length + 1))
      .filter((f) => shipped.has(f.toLowerCase()))
      .sort();
    const baseVersion = parseVersion(baseManifest.version);
    const was = baseVersion ? baseVersion.join(".") : "none (0.0.0)";
    if (touched.length && version && compareVersions(version, baseVersion ?? [0, 0, 0]) <= 0) {
      const next = baseVersion ? [baseVersion[0], baseVersion[1], baseVersion[2] + 1].join(".") : "1.0.0";
      fail(`${where}/slate.json`, `${touched.join(", ")} changed, so the version must go up: it is ${version.join(".")}, and ${was} on the base. Set "version" higher, such as "${next}" for a fix`);
    } else if (touched.length && version) {
      console.log(`ok  ${where}: ${was} → ${version.join(".")}`);
    }
  }

  if (listed) {
    if (typeof manifest.description !== "string" || !manifest.description.trim()) fail(`${where}/slate.json`, "a listed slate needs a description");
    if (!("icon" in manifest)) fail(`${where}/slate.json`, "a listed slate needs an icon");
    if (!entry.category) fail(`catalog.json slates.${name}`, "a listed slate needs a category");
    if (!Array.isArray(entry.tags) || entry.tags.length < 1) fail(`catalog.json slates.${name}`, "a listed slate needs at least one tag");
    if (!entry.author) fail(`catalog.json slates.${name}`, "a listed slate needs an author");
  } else if (entry.default === true) {
    fail(`catalog.json slates.${name}`, "an internal slate can't be a default");
  }
  if ("icon" in manifest && !isIconValue(manifest.icon)) {
    fail(`${where}/slate.json`, `icon ${JSON.stringify(manifest.icon)} is not one Starling can draw: use "ph:<phosphor-name>" or a legacy name`);
  }
  if (entry.category && !categoryIds.has(entry.category)) {
    fail(`catalog.json slates.${name}`, `category "${entry.category}" is not one of catalog.json's categories`);
  }

  // Declared files: the app silently drops a name it won't ship, so CI says so.
  const rawFiles = manifest.files;
  if (rawFiles !== undefined && !Array.isArray(rawFiles)) fail(`${where}/slate.json`, '"files" must be a list of filenames');
  for (const f of Array.isArray(rawFiles) ? rawFiles : []) {
    if (!isDeclarableFile(f)) fail(`${where}/slate.json`, `"files" entry ${JSON.stringify(f)} is not a file a slate can ship (one plain filename, not slate.html/slate.json/README.md or the slate's own data)`);
    else if (!existsSync(join(dir, f))) fail(`${where}/slate.json`, `"files" names ${f}, which is not in the folder`);
  }
  const files = declaredFiles(rawFiles);
  if (Array.isArray(rawFiles) && rawFiles.length > MAX_FILES) fail(`${where}/slate.json`, `"files" lists more than ${MAX_FILES}`);

  // Access that can never be granted is a broken slate, not a modest one.
  // The install sheet marks those lines "NOT granted"; quote them as it would.
  const permissions = parsePermissions(manifest);
  for (const raw of permissions.fetch ?? []) {
    if (fetchKind(raw) === "invalid") fail(`${where}/slate.json`, `fetch ${JSON.stringify(raw)} is not an origin (scheme://host[:port], no path)`);
  }
  for (const line of describePermissions(permissions, files)) {
    if (line.includes("NOT granted")) fail(`${where}/slate.json`, `the install sheet would say: ${line}`);
  }

  // dev.files: kept for development, never installed.
  const shipped = new Set([...SHAREABLE, ...COVERS, ...files].map((f) => f.toLowerCase()));
  const devFiles = entry.dev?.files ?? [];
  for (const f of devFiles) {
    if (typeof f !== "string") continue;
    if (shipped.has(f.toLowerCase())) fail(`catalog.json slates.${name}`, `dev.files lists ${f}, which already ships with the slate`);
    if (f.split("/").includes("..")) continue;
    if (!existsSync(join(dir, f))) fail(`catalog.json slates.${name}`, `dev.files lists ${f}, which is not in the folder`);
  }
  if (entry.dev?.build && !devFiles.includes(entry.dev.build)) {
    fail(`catalog.json slates.${name}`, `dev.build ${entry.dev.build} must also be listed in dev.files`);
  }

  // The folder holds the allowed set and nothing else, within the caps.
  const allowed = new Set([...shipped, ...devFiles.map((f) => String(f).toLowerCase())]);
  const present = walk(dir, dir);
  for (const f of present) {
    if (!allowed.has(f.toLowerCase())) {
      fail(`${where}/${f}`, "is not a file this slate may carry: slate.html, slate.json, README.md, cover.png, cover.svg, its manifest's \"files\", or its catalog entry's dev.files");
    }
    const size = lstatSync(join(dir, f)).size;
    if (size > MAX_FILE_BYTES) fail(`${where}/${f}`, `is ${(size / 1048576).toFixed(1)} MB; the cap is 2 MB`);
  }
  if (present.length > MAX_FILES) fail(where, `has ${present.length} files; the cap is ${MAX_FILES}`);

  if (entry.dev?.build && devFiles.includes(entry.dev.build)) builds.push({ name, dir, where, build: entry.dev.build });
}

// ── dev builds reproduce slate.html ──────────────────────────────────────

if (runBuilds) {
  for (const { dir, where, build } of builds) {
    const target = join(dir, "slate.html");
    const before = existsSync(target) ? readFileSync(target) : null;
    const r = spawnSync(process.execPath, [build], { cwd: dir, encoding: "utf8", timeout: 120_000 });
    const after = existsSync(target) ? readFileSync(target) : null;
    if (before && (!after || !before.equals(after))) writeFileSync(target, before);
    if (r.status !== 0) {
      fail(`${where}/${build}`, `node ${build} failed (${r.error?.message ?? `exit ${r.status}`}): ${(r.stderr || "").trim().split("\n").slice(-3).join(" | ")}`);
    } else if (!before || !after || !before.equals(after)) {
      fail(`${where}/slate.html`, `differs from what node ${build} writes: run it in ${where} and commit slate.html with the sources`);
    } else {
      console.log(`ok  ${where}: node ${build} reproduces slate.html`);
    }
  }
}

report();

function report() {
  if (!mergeBase && !problems.length) console.log("note  no --base given, so the version-bump check was skipped");
  if (!problems.length) {
    console.log(`ok  catalog.json and ${folders.size} slate folder(s) pass`);
    process.exit(0);
  }
  for (const { where, message } of problems) {
    console.error(`FAIL ${where}: ${message}`);
    if (inCi) {
      const file = where.startsWith("catalog.json") ? "catalog.json" : where.split(" ")[0];
      console.log(`::error file=${file}::${message.replace(/\r?\n/g, " ")}`);
    }
  }
  console.error(`\n${problems.length} problem(s)`);
  process.exit(1);
}
