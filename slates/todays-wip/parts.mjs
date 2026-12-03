// What both pages are made of: the slate (build.mjs) and the design board
// (../todays-wip-design/build.mjs), so the board always shows the real UI.
//
//   fontCss  the Newsreader and Public Sans faces, inlined (a slate frame has
//            no base URL, so fonts can't be files), after their licenses
//   sprite   the icons, as one inline <svg> of symbols (agent marks from marks.mjs)
//   uiCss    ui.css, plus the toast
//   uiJs     ui.js, which defines mountWip(root, scrim, bridge, opts)
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LICENSE, MARKS } from "./marks.mjs";

const here = dirname(fileURLToPath(import.meta.url));
const read = (f) => readFileSync(join(here, f), "utf8");
export const FONTS = join(here, "..", "todays-wip-design", "fonts");

export const face = (family, file, weight, style = "normal") =>
  `@font-face{font-family:"${family}";font-weight:${weight};font-style:${style};font-display:block;` +
  `src:url(data:font/woff2;base64,${readFileSync(join(FONTS, file + ".woff2")).toString("base64")}) format("woff2")}`;

/** A font's license as a CSS comment: the OFL travels with every copy. */
export const fontLicense = (name) =>
  `/*\n${readFileSync(join(here, "..", "..", "licenses", `${name}-OFL.txt`), "utf8").trim()}\n*/`;

export const fontCss = [fontLicense("Newsreader"), fontLicense("PublicSans"), ...[
  ["Newsreader", "newsreader-latin-400-normal", 400],
  ["Newsreader", "newsreader-latin-400-italic", 400, "italic"],
  ["Newsreader", "newsreader-latin-600-normal", 600],
  ["Public Sans", "public-sans-latin-400-normal", 400],
  ["Public Sans", "public-sans-latin-500-normal", 500],
  ["Public Sans", "public-sans-latin-600-normal", 600],
].map((f) => face(...f))].join("\n");

export const sprite = `<!--
${LICENSE}
-->
<svg width="0" height="0" style="position:absolute" aria-hidden="true">
${Object.entries(MARKS).map(([id, body]) => `  <symbol id="i-${id}" viewBox="0 0 24 24">${body}</symbol>`).join("\n")}
  <symbol id="i-term" viewBox="0 0 24 24"><path d="m4 17 6-6-6-6"/><path d="M12 19h8"/></symbol>
  <symbol id="i-spin" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9" opacity=".25"/><path d="M21 12a9 9 0 0 0-9-9"/></symbol>
  <symbol id="i-check" viewBox="0 0 24 24"><path d="M20 6 9 17l-5-5"/></symbol>
  <symbol id="i-pencil" viewBox="0 0 24 24"><path d="M17 3a2.85 2.85 0 1 1 4 4L7.5 20.5 2 22l1.5-5.5Z"/></symbol>
  <symbol id="i-pen" viewBox="0 0 24 24"><path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 0 1 3 3L7 19l-4 1 1-4Z"/></symbol>
  <symbol id="i-notep" viewBox="0 0 24 24"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/><path d="M12 7v6M9 10h6"/></symbol>
  <symbol id="i-chev" viewBox="0 0 24 24"><path d="m6 9 6 6 6-6"/></symbol>
  <symbol id="i-left" viewBox="0 0 24 24"><path d="m15 18-6-6 6-6"/></symbol>
  <symbol id="i-right" viewBox="0 0 24 24"><path d="m9 18 6-6-6-6"/></symbol>
  <symbol id="i-fold" viewBox="0 0 24 24"><path d="m7 20 5-5 5 5"/><path d="m7 4 5 5 5-5"/></symbol>
  <symbol id="i-unfold" viewBox="0 0 24 24"><path d="m7 15 5 5 5-5"/><path d="m7 9 5-5 5 5"/></symbol>
  <symbol id="i-plus" viewBox="0 0 24 24"><path d="M12 5v14M5 12h14"/></symbol>
  <symbol id="i-play" viewBox="0 0 24 24"><path d="M7 4.5v15l12-7.5z"/></symbol>
  <symbol id="i-folder" viewBox="0 0 24 24"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/></symbol>
  <symbol id="i-branch" viewBox="0 0 24 24"><circle cx="6" cy="5" r="2.2"/><circle cx="6" cy="19" r="2.2"/><circle cx="18" cy="7" r="2.2"/><path d="M6 7.2v9.6M18 9.2c0 5-6 4-11 7.6"/></symbol>
  <symbol id="i-search" viewBox="0 0 24 24"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></symbol>
  <symbol id="i-trash" viewBox="0 0 24 24"><path d="M4 7h16M10 11v6M14 11v6M6 7l1 13h10l1-13M9 7V4h6v3"/></symbol>
  <symbol id="i-alert" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 8v5M12 16h.01"/></symbol>
  <symbol id="i-flag" viewBox="0 0 24 24"><path d="M6 21V3.5"/><path d="M6 4h12.5l-3.5 4.75L18.5 13.5H6"/></symbol>
  <symbol id="i-clock" viewBox="0 0 24 24"><circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/></symbol>
  <symbol id="i-sort" viewBox="0 0 24 24"><path d="M7 4v16M3.5 16.5 7 20l3.5-3.5M13 6h8M13 12h6M13 18h4"/></symbol>
  <symbol id="i-link" viewBox="0 0 24 24"><path d="M10 13a5 5 0 0 0 7.5.5l3-3a5 5 0 0 0-7-7l-1.7 1.7"/><path d="M14 11a5 5 0 0 0-7.5-.5l-3 3a5 5 0 0 0 7 7l1.7-1.7"/></symbol>
  <symbol id="i-later" viewBox="0 0 24 24"><rect x="3.5" y="5" width="17" height="15" rx="2"/><path d="M3.5 10h17M8 3v4M16 3v4M10 15h5M13 13l2 2-2 2"/></symbol>
</svg>`;

export const uiCss = read("ui.css") + `
.wip-toast{position:fixed;left:50%;bottom:16px;transform:translateX(-50%);z-index:60;max-width:90%;display:flex;align-items:center;gap:12px;background:var(--ink);color:var(--bg-surface);font:500 12.5px/1.4 var(--font-sess);padding:8px 12px;border-radius:7px;box-shadow:0 8px 24px rgba(0,0,0,.2)}
.wip-toast[hidden]{display:none}
.wip-toast button{border:0;background:none;color:inherit;font:700 12.5px/1 var(--font-sess);text-decoration:underline;cursor:pointer;padding:0}`;

export const uiJs = read("ui.js");
