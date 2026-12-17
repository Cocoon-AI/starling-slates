import { existsSync, readFileSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { NAME_RE } from "./slate.mjs";

export function starlingDataDir() {
  return join(homedir(), ".local/share/com.cocoon-ai.starling");
}

function projectSlates(project) {
  if (!project || !NAME_RE.test(project)) throw Error("A valid STARLING_PROJECT_ID is required for project slates.");
  return join(starlingDataDir(), "projects", project, "slates");
}

export function listDesigns(project = process.env.STARLING_PROJECT_ID) {
  const root = projectSlates(project);
  const designs = [];
  for (const entry of readdirSync(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || !NAME_RE.test(entry.name)) continue;
    const manifest = join(root, entry.name, "slate.json");
    if (!existsSync(manifest)) continue;
    const { design, name } = JSON.parse(readFileSync(manifest, "utf8"));
    if (design && existsSync(join(root, entry.name, "slate.html"))) {
      designs.push({ id: entry.name, name });
    }
  }
  return designs;
}

// Both the builder and browser checks accept a file or a saved Linux project slate.
export function previewInput(input, project = process.env.STARLING_PROJECT_ID) {
  if (!input.startsWith("project:")) return resolve(input);
  const name = input.slice("project:".length);
  if (!NAME_RE.test(name)) throw Error("Expected project:SLATE_NAME.");
  return join(projectSlates(project), name, "slate.html");
}
