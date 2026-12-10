import { build } from 'esbuild';
import fs from 'fs';
// dist/    = real app (Supabase login)     preview/ = demo build (login off, demo certificate)
for (const [out, preview] of [['dist', false], ['preview', true]]) {
  fs.mkdirSync(out, { recursive: true });
  for (const f of fs.readdirSync('public')) fs.copyFileSync('public/' + f, out + '/' + f);
  fs.copyFileSync('node_modules/pdfjs-dist/build/pdf.worker.min.mjs', out + '/pdf.worker.min.js');
  await build({ entryPoints: ['src/app.js'], bundle: true, format: 'esm', minify: true, outfile: out + '/app.js', target: 'es2020',
    define: { 'process.env.NODE_ENV': '"production"', __PREVIEW__: String(preview) }, logLevel: 'warning' });
  console.log(out, fs.readdirSync(out).map(f => f + ' ' + fs.statSync(out + '/' + f).size).join(', '));
}
