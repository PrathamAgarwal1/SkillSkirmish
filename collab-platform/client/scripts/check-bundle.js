// How much does somebody download before the first page appears? Fails when it grows past the limit,
// which usually means that a page now imports the code editor directly. Run after "npm run build".
import { readFileSync } from 'node:fs';
import { gzipSync } from 'node:zlib';

const LIMIT_KB = 300;
const dist = new URL('../dist/', import.meta.url);
const html = readFileSync(new URL('index.html', dist), 'utf8');
const files = [...html.matchAll(/(?:src|href)="\/(assets\/[^"]+)"/g)].map(m => m[1]);
if (!files.length) throw new Error('No files found in dist/index.html');

let total = 0;
for (const file of files) {
    const kb = gzipSync(readFileSync(new URL(file, dist))).length / 1024;
    total += kb;
    console.log(`${kb.toFixed(0).padStart(6)} KB  ${file}`);
}
console.log(`${total.toFixed(0).padStart(6)} KB  compressed, before the first page (limit ${LIMIT_KB})`);
if (total > LIMIT_KB) {
    console.error('\nToo much. Load large parts with import() where they are needed, see src/utils/lazyPage.js.');
    process.exit(1);
}
