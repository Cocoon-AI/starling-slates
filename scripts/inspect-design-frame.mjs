// Inspect the installed design loader as text when its behavior changes.
import { parseArgs } from "node:util";
import { readStarlingBundle } from "../design-tools/read-starling-palettes.mjs";

const { values, positionals } = parseArgs({
  options: { starling: { type: "string" }, context: { type: "string", default: "350" } },
  allowPositionals: true,
});
const size = Number(values.context);
if (!Number.isSafeInteger(size) || size < 0 || positionals.length > 1) {
  throw Error("Usage: node scripts/inspect-design-frame.mjs [TEXT] [--context N] [--starling FILE]");
}
const [needle = "__cf_root"] = positionals;
if (!needle) throw Error("Search text must be nonempty.");
const source = readStarlingBundle(values.starling);
let offset = source.indexOf(needle);
if (offset < 0) throw Error("No match in Starling's installed UI.");
while (offset >= 0) {
  console.log(offset, source.slice(Math.max(0, offset - size), offset + needle.length + size));
  offset = source.indexOf(needle, offset + needle.length);
}
