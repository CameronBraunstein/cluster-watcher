'use strict';

/** Bundle existing shared modules; copy the same HTML/renderer the backend serves. */
const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'desktop/build');
fs.mkdirSync(output, { recursive: true });
esbuild.buildSync({ entryPoints: [path.join(root, 'desktop/main.cjs')],
  outfile: path.join(output, 'main.cjs'), bundle: true, platform: 'node',
  format: 'cjs', target: 'node22', external: ['electron'] });
esbuild.buildSync({ entryPoints: [path.join(root, 'vscode/browser-entry.js')],
  outfile: path.join(output, 'browser-ui.js'), bundle: true, platform: 'browser',
  format: 'iife', target: 'es2022', external: ['node:crypto'], legalComments: 'none' });
for (const [source, target] of [
  ['clusterwatcher/storage-analysis.html', 'storage-analysis.html'],
  ['clusterwatcher/storage-analysis.js', 'storage-analysis.js'],
  ['clusterwatcher/browser.html', 'browser.html'], ['desktop/preload.cjs', 'preload.cjs'],
  ['desktop/prompt-preload.cjs', 'prompt-preload.cjs'], ['desktop/assets/prompt.html', 'prompt.html'],
  ['desktop/assets/prompt.js', 'prompt.js'], ['desktop/assets/icon.png', 'icon.png'],
  ['desktop/assets/LICENSE.txt', 'ICON-LICENSE.txt'], ['LICENSE', 'LICENSE'],
  ['clusters.example.toml', 'clusters.example.toml'],
]) fs.copyFileSync(path.join(root, source), path.join(output, target));
console.log('Built desktop host with the shared dashboard and service controller.');
