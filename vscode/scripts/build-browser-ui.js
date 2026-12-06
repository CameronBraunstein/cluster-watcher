'use strict';

/** Compile the VS Code renderer and browser host into the Python package. */

const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');

const root = path.resolve(__dirname, '../..');
const output = path.join(root, 'clusterwatcher', 'browser-ui.js');
const result = esbuild.buildSync({
  // Keep module paths and generated output identical from npm and repo-root builds.
  absWorkingDir: root,
  entryPoints: [path.join(root, 'vscode', 'browser-entry.js')],
  outfile: output,
  bundle: true,
  platform: 'browser',
  format: 'iife',
  target: 'es2022',
  // The renderer's Node 18 fallback stays behind a browser Crypto check.
  external: ['node:crypto'],
  legalComments: 'none',
  write: false,
});
const compiled = Buffer.from(result.outputFiles[0].contents);

if (process.argv.includes('--check')) {
  if (!fs.existsSync(output) || !compiled.equals(fs.readFileSync(output))) {
    process.stderr.write('Browser bundle is stale; run npm run build:browser in vscode/.\n');
    process.exitCode = 1;
  }
} else {
  fs.writeFileSync(output, compiled);
  process.stdout.write(`Updated ${path.relative(root, output)}.\n`);
}
