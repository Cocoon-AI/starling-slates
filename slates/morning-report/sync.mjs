// sync.mjs: installs this folder over Starling's user slate "morning-report",
// for working on the slate. Copies the shipped files only; the slate's
// state.json and its program's data folder are left alone. Starling asks to
// approve the changed program on its next call unless Slate Manager has
// "I'm developing this slate" on for it. Never installed (catalog dev.files).
//
//   node sync.mjs
import { cpSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const appData = process.platform === "win32" ? process.env.APPDATA
  : process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
  : process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
const dest = join(appData, "com.cocoon-ai.starling", "slates", "morning-report");
mkdirSync(dest, { recursive: true });
for (const f of ["slate.html", "slate.json", "README.md", "backend.mjs", "cover.png"]) {
  if (existsSync(join(here, f))) cpSync(join(here, f), join(dest, f));
}
console.log("synced to", dest);
