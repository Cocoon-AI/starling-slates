// Starling 0.284.23 on Linux embeds the palette table in its compressed UI bundle.
// Read literal data only. Never launch Starling or evaluate the bundled JavaScript.
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { delimiter, join } from "node:path";
import { brotliDecompressSync } from "node:zlib";
import { starlingDataDir } from "../scripts/lib/preview-input.mjs";

function findStarling() {
  for (const dir of process.env.PATH.split(delimiter)) {
    if (!dir) continue;
    const file = join(dir, "starling");
    try {
      accessSync(file, constants.X_OK);
      if (statSync(file).isFile()) return file;
    } catch {
      // PATH may contain files that cannot be executed by this user.
    }
  }
  throw Error("Starling is missing from PATH. Pass --starling /path/to/starling.");
}

const tokens = [
  "--bg-window", "--bg-surface", "--bg-raised", "--bg-input", "--border-subtle", "--border-strong",
  "--text-primary", "--text-secondary", "--text-muted", "--text-strong", "--accent-default",
  "--status-success", "--status-error", "--status-warn", "--status-info",
  "--agent-code-fg", "--agent-shadow", "--row-hover",
];

function parsePalettes(source) {
  const start = source.search(/\[\{key:`[^`]+`,label:`[^`]+`,hint:`[^`]+`,window:/);
  const end = source.indexOf("}]", start);
  if (start < 0 || end < 0) throw Error("Cannot locate the Starling palette table.");

  // Get the mapping from the app's CSS token declarations, independent of minified variable names.
  const mapping = source.match(/\{"--bg-window":[\s\S]*?"--agent-shadow":\w+\.\w+\}/);
  if (!mapping) throw Error("Cannot locate the Starling CSS token map.");
  const fields = new Map([...mapping[0].matchAll(/"(--[\w-]+)":\w+\.(\w+)(?=[,}])/g)]
    .map(([, token, field]) => [token, field]));

  const seen = new Set();
  return source.slice(start + 2, end).split("},{").map(entry => {
    const flat = entry.replace(/ansi:\{[^{}]*\},/, "");
    const data = Object.fromEntries([...flat.matchAll(/(?:^|,)(\w+):`([^`]*)`/g)]
      .map(([, field, value]) => [field, value]));
    const { key, label } = data;
    if (!key || !/^[a-z0-9_-]+$/.test(key) || seen.has(key) || !label) {
      throw Error("Invalid or duplicate Starling palette.");
    }
    seen.add(key);
    const light = flat.match(/,light:([^,]+)/)?.[1];
    if (light !== undefined && !["!0", "!1", "true", "false"].includes(light)) {
      throw Error(`Unsupported light flag for ${key}.`);
    }
    const mode = light === "!0" || light === "true" ? "light" : "dark";
    const colors = {};
    for (const token of tokens) {
      const value = data[fields.get(token)];
      if (!value || !/^(?:#[a-f0-9]{6}|rgba\([\d., ]+\))$/i.test(value)) {
        throw Error(`Missing or invalid ${token} for ${key}.`);
      }
      colors[token] = value;
    }
    return { key, label, mode, tokens: colors };
  });
}

export function readStarlingPalettes(file = findStarling()) {
  return parsePalettes(readStarlingBundle(file));
}

// Read the preference on every build and check. Only installed palette data
// goes into the preview. Never include settings contents in an error message.
export function readStarlingThemes(file, settingsFile = join(starlingDataDir(), "settings.json")) {
  const text = readFileSync(settingsFile, "utf8");
  let key;
  try {
    key = JSON.parse(text)?.appPalette;
  } catch {
    throw Error(`Invalid JSON in Starling settings at ${settingsFile}.`);
  }
  if (typeof key !== "string" || !key.trim()) {
    throw Error(`Missing or invalid appPalette in ${settingsFile}. Select a theme in Starling.`);
  }
  const palettes = readStarlingPalettes(file);
  const initial = palettes.find(p => p.key === key);
  if (!initial) throw Error("Starling's appPalette does not match an installed theme. Select a theme in Starling.");
  return { palettes, initial };
}

export function readStarlingBundle(file = findStarling()) {
  const binary = readFileSync(file);
  // The hashed asset name immediately precedes its Brotli stream.
  const prefix = "/assets/index-";
  let offset = binary.indexOf(prefix);
  while (offset !== -1) {
    const asset = binary.toString("latin1", offset, offset + 128).match(/^\/assets\/index-[\w-]+\.js/);
    if (asset) {
      const bundle = brotliDecompressSync(binary.subarray(offset + asset[0].length), {
        maxOutputLength: 32 * 1024 * 1024,
      });
      return bundle.toString("utf8");
    }
    offset = binary.indexOf(prefix, offset + prefix.length);
  }
  throw Error(`Cannot find the embedded Starling UI in ${file}.`);
}
