'use strict';

/** Launch Electron normally even from a VS Code terminal with Node mode set. */
const { spawn } = require('node:child_process');
const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
const child = spawn(require('electron'), process.argv.length > 2 ? process.argv.slice(2) : ['.'], {
  env, stdio: 'inherit', windowsHide: false,
});
child.once('error', (error) => { console.error(error.message); process.exitCode = 1; });
child.once('exit', (code) => { process.exitCode = code ?? 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => child.kill(signal));
