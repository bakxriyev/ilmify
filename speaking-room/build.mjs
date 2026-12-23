import { build } from 'esbuild';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public', 'speaking-room');
await mkdir(out, { recursive: true });
// Only this build's own files are replaced.
for (const f of await readdir(out)) if (/^(app|style|complete|pick)-[A-Z0-9]{8}\.(js|css|wav)$|^index\.html$/.test(f)) await rm(join(out, f));

const common = {
  bundle: true, minify: true, target: ['es2020', 'chrome87', 'safari15'], outdir: out, entryNames: '[name]-[hash]', assetNames: '[name]-[hash]',
  loader: { '.wav': 'file' }, metafile: true, legalComments: 'none', absWorkingDir: here,
};
const named = (r, ext) => basename(Object.keys(r.metafile.outputs).find((f) => f.endsWith(ext)));
const app = named(await build({ ...common, entryPoints: { app: 'src/app.js' }, format: 'esm' }), '.js');
const css = named(await build({ ...common, entryPoints: { style: 'src/style.css' } }), '.css');
const html = (await readFile(join(here, 'src', 'index.html'), 'utf8')).replace('__CSS__', css).replace('__JS__', app);
await writeFile(join(out, 'index.html'), html);
console.log('public/speaking-room:', app, css);
