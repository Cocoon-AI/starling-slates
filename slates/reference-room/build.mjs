// Build from any working directory. Node built-ins only; no install step.
import { readFileSync, writeFileSync } from 'node:fs';

const read = name => readFileSync(new URL(name, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
let html = read('layout.html');
for (const [marker, content] of [
  ['<!-- REFERENCE_ROOM_STYLES -->', '<style>\n' + read('ui.css').trimEnd() + '\n</style>'],
  ['<!-- REFERENCE_ROOM_SCRIPT -->', '<script>\n' + read('ui.js').trimEnd() + '\n</script>'],
]) {
  if (html.split(marker).length !== 2) throw new Error('Expected exactly one ' + marker);
  html = html.replace(marker, () => content);
}
writeFileSync(new URL('slate.html', import.meta.url), html.trimEnd() + '\n');
console.log('Built Reference Room.');
