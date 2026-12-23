import { build } from 'esbuild';
import { mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const out = join(here, '..', 'public', 'live-map');
await mkdir(out, { recursive: true });
// Only this build's own files are replaced.
for (const f of await readdir(out)) if (/^(app|worker|style)-[A-Z0-9]{8}\.(js|css)$|^index\.html$/.test(f)) await rm(join(out, f));

const common = { bundle: true, minify: true, target: ['es2020', 'chrome87', 'safari15'], outdir: out, entryNames: '[name]-[hash]', metafile: true, legalComments: 'none', absWorkingDir: here };
const named = (r, ext) => basename(Object.keys(r.metafile.outputs).find((f) => f.endsWith(ext)));

const worker = named(await build({ ...common, entryPoints: { worker: 'node_modules/maplibre-gl/dist/maplibre-gl-worker.mjs' }, format: 'iife' }), '.js');
const app = named(await build({ ...common, entryPoints: { app: 'src/app.js' }, format: 'esm', define: { __WORKER__: JSON.stringify(worker) } }), '.js');
const css = named(await build({ ...common, entryPoints: { style: 'src/style.css' } }), '.css');
const html = (await readFile(join(here, 'src', 'index.html'), 'utf8')).replace('__CSS__', css).replace('__JS__', app);
await writeFile(join(out, 'index.html'), html);
console.log('public/live-map:', app, worker, css);
