'use strict';

/** Compile the VS Code renderer and browser host into the Python package. */

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'clusterwatcher');
const result = esbuild.buildSync({
  // Keep module paths and generated output identical from npm and repo-root builds.
  absWorkingDir: root,
  entryPoints: { 'browser-ui': 'vscode/browser-entry.js', 'storage-analysis': 'vscode/storage-analysis-page.js' },
  outdir: output,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  // The renderer's Node 18 fallback stays behind a browser Crypto check.
  external: ['node:crypto'],
  legalComments: 'none',
  write: false,
});
for (const file of result.outputFiles) {
  const compiled = Buffer.from(file.contents);
  const name = path.relative(root, file.path);
  if (process.argv.includes('--check')) {
    if (!fs.existsSync(file.path) || !compiled.equals(fs.readFileSync(file.path))) {
      process.stderr.write(`${name} is stale; run npm run build:browser in vscode/.\n`);
      process.exitCode = 1;
    }
  } else {
    fs.writeFileSync(file.path, compiled);
    process.stdout.write(`Updated ${name}.\n`);
  }
}
