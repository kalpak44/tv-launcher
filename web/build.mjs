import * as esbuild from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

const watch = process.argv.includes('--watch');

rmSync('dist', { recursive: true, force: true });
mkdirSync('dist');
cpSync('public', 'dist', { recursive: true });

// Chrome 68 is the engine of webOS 5, the oldest LG browser this app targets.
const options = {
  entryPoints: {
    tv: 'src/tv/main.js',
    'tv-styles': 'src/tv/styles.css',
    manage: 'src/manage/main.js',
    'manage-styles': 'src/manage/styles.css',
  },
  bundle: true,
  minify: !watch,
  sourcemap: watch,
  target: ['chrome68'],
  outdir: 'dist',
  logLevel: 'info',
};

if (watch) {
  const ctx = await esbuild.context(options);
  await ctx.watch();
} else {
  await esbuild.build(options);
}
