// Copies the slate package into Starling's user slates (it's a user-scope,
// app-context slate: one browser for the whole window, across projects).
// The slate must already exist there (created once with update_slate,
// scope "user").
import { cpSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appData = process.platform === "win32" ? process.env.APPDATA
  : process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
  : process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
// Starling (formerly CodeForge) moved the app's data to com.cocoon-ai.starling;
// a machine that hasn't run Starling yet still has CodeForge's folder.
const CF = ["com.cocoon-ai.starling", "com.secondthoughtstudios.codeforge"].map((d) => join(appData, d))
  .find((p) => existsSync(p)) ?? join(appData, "com.cocoon-ai.starling");
const dest = join(CF, "slates", "chromium");
if (!existsSync(dest)) throw new Error(`no slate at ${dest}; create it with update_slate (scope "user") first`);
for (const f of ["slate.json", "backend.mjs", "slate.html", "README.md"]) cpSync(join(here, f), join(dest, f));
console.log("synced to", dest);
