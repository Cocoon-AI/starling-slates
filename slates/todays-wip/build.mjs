// Assembles slate.html from ui.css + ui.js (see parts.mjs).
//
//   node build.mjs   → slate.html
//
// To see a change before it ships, build the design board instead
// (../todays-wip-design): it mounts this same UI on sample data.
import { writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { fontCss, sprite, uiCss, uiJs } from "./parts.mjs";

const here = dirname(fileURLToPath(import.meta.url));

writeFileSync(join(here, "slate.html"), `<!doctype html>
<html lang="en"><head>
<meta charset="utf-8">
<title>Work in Progress</title>
<style>
${fontCss}
${uiCss}
</style>
</head>
<body>
${sprite}
<main class="wip" id="wip"></main>
<div class="scrim" id="scrim" hidden></div>
<script>
${uiJs}
mountWip(document.getElementById("wip"), document.getElementById("scrim"), window.slate);
</script>
</body></html>
`);
console.log("wrote slate.html");
