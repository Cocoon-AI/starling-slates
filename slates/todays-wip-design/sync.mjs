// Copies this folder's slate.html into Starling's slate store, where the open
// panel picks it up. The slate must already exist there (created once with
// update_slate, design: true, in the project named by STARLING_PROJECT_ID).
import { cpSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const SLATE = "todays-wip-design";

const here = dirname(fileURLToPath(import.meta.url));
const appData = process.platform === "win32" ? process.env.APPDATA
  : process.platform === "darwin" ? join(homedir(), "Library", "Application Support")
  : process.env.XDG_DATA_HOME || join(homedir(), ".local", "share");
// Starling (formerly CodeForge) moved the app's data to com.cocoon-ai.starling;
// a machine that hasn't run Starling yet still has CodeForge's folder.
const CF = ["com.cocoon-ai.starling", "com.secondthoughtstudios.codeforge"].map((d) => join(appData, d))
  .find((p) => existsSync(p)) ?? join(appData, "com.cocoon-ai.starling");
// The project the board lives in. A Starling session has it in its
// environment; elsewhere, set it by hand (workspace.json in Starling's data
// folder maps project paths to ids).
const PROJECT_ID = process.env.STARLING_PROJECT_ID;
if (!PROJECT_ID) throw new Error("set STARLING_PROJECT_ID to the Starling project the board lives in");

const dest = join(CF, "projects", PROJECT_ID, "slates", SLATE);
if (!existsSync(dest)) throw new Error(`no slate at ${dest}; create it with update_slate (design: true) first`);
cpSync(join(here, "slate.html"), join(dest, "slate.html"));
console.log("synced to", dest);
