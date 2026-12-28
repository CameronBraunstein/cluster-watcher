'use strict';

/** Shared controls for the sidebar modal and standalone storage page. */
const explorerControls = `<p id="root"></p>
<button id="start" disabled>Start scan</button> <button id="stop" disabled>Stop scan</button>
<p id="progress" role="status">Connecting…</p>
<button id="up" hidden>Up one directory</button><p id="directory"></p>
<table hidden><thead><tr><th>Entry</th><th>Disk usage</th></tr></thead><tbody></tbody></table>
<p id="detail"></p>`;

/** Mount a scan browser. Disposing its polling timer leaves the remote scan running. */
function mountStorageExplorer(root, request) {
  const get = name => root.querySelector('#' + name);
  const stack = [{ id: 0, name: '' }];
  let timer, revision = 0, generation, rendered;
  const format = bytes => {
    const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];
    let i = 0;
    while (bytes >= 1000 && i < units.length - 1) { bytes /= 1000; i++; }
    return bytes.toLocaleString(undefined, { maximumSignificantDigits: 3 }) + ' ' + units[i];
  };

  function showPage(page) {
    const key = JSON.stringify([stack, page]);
    if (rendered === key) return;
    rendered = key;
    get('up').hidden = stack.length === 1;
    get('directory').textContent = stack.slice(1).map(entry => entry.name).join('/');
    const body = root.querySelector('tbody');
    body.replaceChildren();
    root.querySelector('table').hidden = !page;
    get('detail').textContent = '';
    if (!page) return;
    for (const [bytes, name, directory, child] of page.rows) {
      const row = body.insertRow(), label = row.insertCell(), size = row.insertCell();
      if (child !== null) {
        const button = document.createElement('button');
        button.textContent = name + '/';
        button.onclick = () => { stack.push({ id: child, name }); void refresh(); };
        label.append(button);
      } else label.textContent = name + (directory ? '/' : '');
      size.textContent = format(bytes);
      const meter = document.createElement('meter');
      meter.max = Math.max(1, page.total);
      meter.value = bytes;
      meter.setAttribute('aria-label', 'Share of directory usage');
      size.append(meter);
    }
    get('detail').textContent = format(page.total) + ' in this directory · Showing ' +
      page.rows.length + ' of ' + page.children + ' entries.';
  }

  async function refresh(action) {
    clearTimeout(timer);
    const current = ++revision;
    if (action) get('start').disabled = get('stop').disabled = true;
    try {
      if (action) await request(action);
      if (current !== revision) return;
      const data = await request('read', stack[stack.length - 1].id);
      if (current !== revision) return;
      if (generation !== data.started && stack.length > 1) {
        generation = data.started;
        stack.splice(1);
        return void refresh();
      }
      generation = data.started;
      const active = ['running', 'stopping'].includes(data.state);
      get('root').textContent = data.cluster + ' · ' + data.path;
      get('start').disabled = active;
      get('start').textContent = data.state === 'idle' ? 'Start scan' : 'Scan again';
      get('stop').disabled = data.state !== 'running';
      const status = { idle: 'Ready to scan', running: 'Scanning…', stopping: 'Stopping…',
        stopped: 'Stopped', failed: 'Scan failed', complete: 'Complete' }[data.state];
      const p = data.progress;
      get('progress').textContent = [status, data.started && new Date(data.started).toLocaleString(),
        p.entries !== undefined && (p.entries.toLocaleString() + ' entries · ' + format(p.bytes)),
        p.skipped && (p.skipped + ' unreadable or vanished entries'), data.error].filter(Boolean).join(' · ');
      showPage(data.page);
      timer = setTimeout(refresh, active ? 1500 : 5000);
    } catch (error) {
      if (current !== revision) return;
      get('progress').textContent = error.message;
      timer = setTimeout(refresh, 3000);
    }
  }
  get('start').onclick = () => { stack.splice(1); void refresh('start'); };
  get('stop').onclick = () => { void refresh('stop'); };
  get('up').onclick = () => { stack.pop(); void refresh(); };
  void refresh();
  return () => { ++revision; clearTimeout(timer); };
}

module.exports = { explorerControls, mountStorageExplorer };
