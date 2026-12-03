#!/usr/bin/env node
// What a pull request changes about each slate, one report per changed slate:
// its version before → after (and a flag when shipped files changed without a
// bump), its access before → after in the install sheet's words, a loud flag on
// a new or changed program, who the change reaches, and the files it touches.
//
//   node scripts/pr-report.mjs --base main --head HEAD    print the reports
//   node scripts/pr-report.mjs --base <sha> --head <sha> --post
//       post them on the pull request (CI: GITHUB_TOKEN, GITHUB_REPOSITORY,
//       PR_NUMBER), editing its own earlier comments rather than adding more
//
// It reads both sides with `git show` and never runs anything from either, so
// CI can run the base branch's copy of this script over an untrusted head.
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  compareVersions, DECLARES_NOTHING, declaredFiles, describePermissions, parsePermissions,
  parseVersion, reachesOffMachine, shippedFiles,
} from "./lib/slate.mjs";

const args = process.argv.slice(2);
const opt = (name, fallback) => {
  const i = args.indexOf(name);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const REPO = opt("--repo", join(dirname(fileURLToPath(import.meta.url)), ".."));
const BASE = opt("--base", "origin/main");
const HEAD = opt("--head", "HEAD");
const POST = args.includes("--post");

const git = (...a) => execFileSync("git", ["-C", REPO, ...a], { encoding: "utf8", maxBuffer: 64 << 20 });
const show = (rev, path) => {
  try { return git("show", `${rev}:${path}`); } catch { return null; }
};
const json = (text) => {
  try { const v = JSON.parse(text); return v && typeof v === "object" && !Array.isArray(v) ? v : {}; } catch { return {}; }
};

const mb = git("merge-base", BASE, HEAD).trim();
const catalogBefore = json(show(mb, "catalog.json") ?? "{}");
const catalogAfter = json(show(HEAD, "catalog.json") ?? "{}");
const entryOf = (catalog, name) => (catalog.slates && typeof catalog.slates === "object" ? catalog.slates[name] : undefined);

// Changed slates: any file under slates/<name>/, or its catalog entry.
const changed = new Set();
for (const path of git("diff", "--name-only", "--no-renames", mb, HEAD, "--", "slates/").split("\n")) {
  const m = /^slates\/([^/]+)\//.exec(path);
  if (m) changed.add(m[1]);
}
for (const name of new Set([...Object.keys(catalogBefore.slates ?? {}), ...Object.keys(catalogAfter.slates ?? {})])) {
  if (JSON.stringify(entryOf(catalogBefore, name)) !== JSON.stringify(entryOf(catalogAfter, name))) changed.add(name);
}

function side(rev, catalog, name) {
  const html = show(rev, `slates/${name}/slate.html`);
  const manifest = json(show(rev, `slates/${name}/slate.json`) ?? "{}");
  const files = declaredFiles(manifest.files);
  const permissions = parsePermissions(manifest);
  return {
    exists: html !== null,
    manifest,
    files,
    permissions,
    lines: describePermissions(permissions, files),
    entry: entryOf(catalog, name),
  };
}

function fileStat(name) {
  const status = new Map();
  for (const line of git("diff", "--name-status", "--no-renames", mb, HEAD, "--", `slates/${name}/`).split("\n").filter(Boolean)) {
    const [s, path] = line.split("\t");
    status.set(path, { A: "added", M: "modified", D: "deleted", T: "type changed" }[s[0]] ?? s);
  }
  const rows = [];
  for (const line of git("diff", "--numstat", "--no-renames", mb, HEAD, "--", `slates/${name}/`).split("\n").filter(Boolean)) {
    const [add, del, path] = line.split("\t");
    rows.push({ file: path.slice(`slates/${name}/`.length), change: status.get(path) ?? "modified", add, del });
  }
  return rows;
}

const counts = (r) => (r.add === "-" ? "binary" : `+${r.add} −${r.del}`);

function report(name) {
  const before = side(mb, catalogBefore, name);
  const after = side(HEAD, catalogAfter, name);
  const label = after.manifest.name || before.manifest.name || name;
  const out = [`<!-- slate-report:${name} -->`];

  if (!after.exists) {
    out.push(`### ${label} (\`slates/${name}\`) is removed`, "");
    out.push("Pulling a slate stops new installs. People who installed it keep their copy until they uninstall it.");
    return out.join("\n");
  }

  const added = after.lines.filter((l) => !before.lines.includes(l));
  const removed = before.lines.filter((l) => !after.lines.includes(l));
  const stat = fileStat(name);
  const changedFiles = new Set(stat.map((r) => r.file));

  // The program: one file to run plus the helpers it ships beside it.
  const b0 = before.permissions.backend, b1 = after.permissions.backend;
  const programFiles = b1 ? [...new Set([b1.entry, ...after.files])] : [];
  const programChanges = stat.filter((r) => programFiles.includes(r.file));
  let programFlag = null;
  if (b1 && !b0) programFlag = `**New program.** This slate now ships a helper program, \`${b1.entry}\`, run with ${b1.runtime || "no runtime"}.`;
  else if (b1 && b0 && (b0.entry !== b1.entry || b0.runtime !== b1.runtime)) programFlag = `**Changed program.** Its helper program is now \`${b1.entry}\` with ${b1.runtime} (was \`${b0.entry}\` with ${b0.runtime}).`;
  else if (b1 && programChanges.length) programFlag = `**Changed program.** ${programChanges.map((r) => `\`${r.file}\` ${counts(r)}`).join(", ")}.`;

  const headline = !before.exists ? "is new"
    : added.length ? "asks for more access"
      : removed.length ? "asks for less access"
        : "asks for the same access";
  out.push(`### ${label} (\`slates/${name}\`) ${headline}`, "");

  // The version: what tells an installed copy there is something newer.
  const shownVersion = (m) => (typeof m.version === "string" ? m.version : "none");
  const v0 = parseVersion(before.manifest.version), v1 = parseVersion(after.manifest.version);
  const id = typeof after.manifest.id === "string" ? `\`${after.manifest.id}\` ` : "";
  if (!before.exists) {
    out.push(`**Version:** ${id}${shownVersion(after.manifest)}, new`, "");
  } else {
    const shipped = shippedFiles(before.files, after.files);
    const touched = stat.map((r) => r.file).filter((f) => shipped.has(f.toLowerCase()));
    const bumped = v1 && compareVersions(v1, v0 ?? [0, 0, 0]) > 0;
    out.push(`**Version:** ${id}${shownVersion(before.manifest)} → ${shownVersion(after.manifest)}`, "");
    if (touched.length && !bumped) {
      out.push("> [!WARNING]", `> **No version bump.** ${touched.map((f) => `\`${f}\``).join(", ")} changed, so \`version\` in slate.json must go above ${v0 ? v0.join(".") : "0.0.0"}. \`validate\` fails until it does, and people who installed it would not be offered the change.`, "");
    }
    const id0 = before.manifest.id, id1 = after.manifest.id;
    if (typeof id0 === "string" && id0 !== id1) {
      out.push("> [!CAUTION]", `> **Id changed.** It goes from \`${id0}\` to \`${typeof id1 === "string" ? id1 : "none"}\`, which would split everyone who installed \`${id0}\` off into a different slate. \`validate\` fails until \`id\` is \`${id0}\` again. A rename that is really intended is a new slate in a new folder, with a curator's OK.`, "");
    }
  }

  if (programFlag) {
    out.push("> [!CAUTION]", `> ${programFlag} A program runs as the user, and nothing limits what it reads, writes or sends. Read every line of it before approving.`, "");
  } else if (b0 && !b1) {
    out.push("It no longer ships a helper program.", "");
  }

  out.push("**Access**, as the install sheet will list it:", "");
  if (!before.lines.length && !after.lines.length) {
    out.push(`> ${DECLARES_NOTHING}`);
  } else {
    if (before.exists && !before.lines.length) out.push(`Before: ${DECLARES_NOTHING}`, "");
    out.push("```diff");
    for (const l of after.lines) out.push(`${added.includes(l) ? "+" : " "} ${l}`);
    for (const l of removed) out.push(`- ${l}`);
    out.push("```");
    if (!after.lines.length) out.push("", `After: ${DECLARES_NOTHING}`);
  }
  if (reachesOffMachine(after.permissions)) {
    out.push("", "> [!WARNING]", "> It asks to reach a host off this machine: every slate can already read this project's files, so allowing that lets it read your project and send the contents away. A granted origin covers every path under it.");
  }
  if (added.length) out.push("", "Every **+** line needs a one-sentence reason in the pull request description.");
  out.push("");

  // Who the change reaches.
  const internal = after.entry?.internal === true;
  let reaches;
  if (internal) {
    reaches = "nobody through the Marketplace: it is internal. Anyone who adds this repo as a library today still sees it in Get more slates…";
  } else if (!before.exists) {
    reaches = "nobody until they install it.";
  } else {
    // A changed declared set takes the grant back; a program's approval is bound
    // to the digest of every shipped file.
    const shipped = ["slate.html", "slate.json", "README.md", ...after.files];
    const again = [];
    if (added.length || removed.length) again.push("consent to its access again");
    if (b1 && shipped.some((f) => changedFiles.has(f))) again.push("approve its program again");
    reaches = "everyone who installed it, when they pull." + (again.length ? ` Each of them is asked to ${again.join(" and ")}.` : "");
  }
  if (!internal && after.entry?.default === true && before.entry?.default !== true) {
    reaches += " It is now marked **default**: once defaults ship, new users get it on first run.";
  }
  out.push(`**Reaches:** ${reaches}`, "");

  if (JSON.stringify(before.entry) !== JSON.stringify(after.entry)) {
    out.push("**Catalog entry:**", "", "```diff");
    if (before.entry !== undefined) out.push(`- ${JSON.stringify(before.entry)}`);
    if (after.entry !== undefined) out.push(`+ ${JSON.stringify(after.entry)}`);
    out.push("```", "");
  }

  if (stat.length) {
    out.push("**Files:**", "", "| File | Change | Lines |", "|---|---|---|");
    for (const r of stat) out.push(`| \`${r.file}\` | ${r.change} | ${counts(r)} |`);
  } else {
    out.push("**Files:** none changed; only the catalog entry.");
  }
  return out.join("\n");
}

const reports = [...changed].sort().map((name) => ({ name, body: report(name) }));

if (process.env.GITHUB_STEP_SUMMARY) {
  appendFileSync(process.env.GITHUB_STEP_SUMMARY, reports.length
    ? reports.map((r) => r.body).join("\n\n---\n\n") + "\n"
    : "No slate changed.\n");
}

if (!POST) {
  console.log(reports.length ? reports.map((r) => r.body).join("\n\n---\n\n") : "No slate changed.");
} else {
  await post(reports);
}

async function post(list) {
  const { GITHUB_TOKEN: token, GITHUB_REPOSITORY: repo, PR_NUMBER: pr } = process.env;
  if (!token || !repo || !pr) throw new Error("--post needs GITHUB_TOKEN, GITHUB_REPOSITORY and PR_NUMBER");
  const api = async (method, path, body) => {
    const res = await fetch(`https://api.github.com${path}`, {
      method,
      headers: {
        authorization: `Bearer ${token}`,
        accept: "application/vnd.github+json",
        "x-github-api-version": "2022-11-28",
        ...(body ? { "content-type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    if (!res.ok) {
      const err = new Error(`${method} ${path}: ${res.status} ${await res.text()}`);
      err.status = res.status;
      throw err;
    }
    return res.json();
  };

  // Our own earlier comments, by marker.
  const mine = new Map();
  for (let page = 1; ; page++) {
    const batch = await api("GET", `/repos/${repo}/issues/${pr}/comments?per_page=100&page=${page}`);
    for (const c of batch) {
      const m = /^<!-- slate-report:([^ ]+) -->/.exec(c.body ?? "");
      if (m && c.user?.type === "Bot") mine.set(m[1], c);
    }
    if (batch.length < 100) break;
  }

  try {
    for (const { name, body } of list) {
      const old = mine.get(name);
      if (!old) await api("POST", `/repos/${repo}/issues/${pr}/comments`, { body });
      else if (old.body !== body) await api("PATCH", `/repos/${repo}/issues/comments/${old.id}`, { body });
      console.log(`${old ? (old.body === body ? "unchanged" : "updated") : "posted"}  ${name}`);
    }
    // A slate this pull request no longer touches keeps its comment, saying so.
    for (const [name, old] of mine) {
      if (list.some((r) => r.name === name)) continue;
      const body = `<!-- slate-report:${name} -->\n\`slates/${name}\` is no longer changed by this pull request.`;
      if (old.body !== body) await api("PATCH", `/repos/${repo}/issues/comments/${old.id}`, { body });
      console.log(`cleared  ${name}`);
    }
  } catch (e) {
    // A pull request from a fork gets a read-only token: the report is still in the job summary.
    if (e.status === 403) {
      console.log("::warning::Can't comment with this token (a fork's pull request?). The report is in the job summary.");
      return;
    }
    throw e;
  }
}
