import { readdirSync, readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';
const files = readdirSync('dist/assets');
const idx = files.find(f => /^index-.*\.js$/.test(f));
const react = files.find(f => f.startsWith('vendor-react'));
let total = 0;
for (const f of [idx, react]) { if (f) { const s = gzipSync(readFileSync('dist/assets/' + f)).length; total += s; console.log(f, s); } }
console.log('initial gzip bytes', total);
if (total > 260000) { console.error('BUDGET EXCEEDED'); process.exit(1); }
