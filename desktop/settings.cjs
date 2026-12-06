'use strict';

const fs = require('node:fs');
const path = require('node:path');

/** Validate an API endpoint before granting the desktop host network access. */
function localEndpoint(value) {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)
      || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new Error('Use an HTTP loopback address, for example http://127.0.0.1:8080/. Use a configured SSH tunnel for remote servers.');
  }
  return url.href;
}

/** Persist desktop preferences only; passwords and OTPs never enter this store. */
class Settings {
  constructor(filename) {
    this.filename = filename;
    this.values = { executable: '', configPath: '', backendUrl: 'http://127.0.0.1:8080/' };
    if (fs.existsSync(filename)) {
      const saved = JSON.parse(fs.readFileSync(filename, 'utf8'));
      for (const key of Object.keys(this.values)) if (typeof saved[key] === 'string') this.values[key] = saved[key];
      this.values.backendUrl = localEndpoint(this.values.backendUrl);
    }
  }

  set(key, value) {
    if (!(key in this.values) || typeof value !== 'string') throw new Error('Invalid desktop setting');
    const next = { ...this.values, [key]: key === 'backendUrl' ? localEndpoint(value) : value };
    fs.mkdirSync(path.dirname(this.filename), { recursive: true, mode: 0o700 });
    fs.writeFileSync(`${this.filename}.new`, `${JSON.stringify(next, null, 2)}\n`, { mode: 0o600 });
    fs.renameSync(`${this.filename}.new`, this.filename);
    this.values = next;
  }
}

module.exports = { Settings, localEndpoint };
