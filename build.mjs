// npm run build: one build into dist/.
// npm run dev:   rebuilds on every change in src/ or static/, and the loaded
//                extension reloads itself (see src/devreload.ts).
import { context } from 'esbuild';
import { cpSync, mkdirSync, rmSync, watch, writeFileSync } from 'node:fs';

const dev = process.argv.includes('--watch');

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist', { recursive: true });

const copyStatic = () => cpSync('static', 'dist', { recursive: true });
/** The dev build polls this file and reloads when it changes. */
const stamp = () => dev && writeFileSync('dist/dev-reload.txt', String(Date.now()));

const ctx = await context({
  entryPoints: ['src/background.ts', 'src/content.ts', 'src/nebulatrack.ts', 'src/app.ts'],
  bundle: true,
  format: 'iife',
  target: 'firefox142',
  outdir: 'dist',
  logLevel: 'info',
  define: { __DEV__: String(dev) },
  plugins: [{ name: 'stamp', setup: (b) => b.onEnd((r) => { if (!r.errors.length) { copyStatic(); stamp(); } }) }],
});

if (dev) {
  await ctx.watch();
  let timer;
  watch('static', { recursive: true }, () => {
    clearTimeout(timer);
    timer = setTimeout(() => { copyStatic(); stamp(); console.log('static/ copied'); }, 100);
  });
  console.log(
    'Watching src/ and static/. Load dist/manifest.json once in about:debugging; after that it reloads itself.',
  );
} else {
  await ctx.rebuild();
  await ctx.dispose();
}
