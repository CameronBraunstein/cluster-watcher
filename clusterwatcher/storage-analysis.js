'use strict';

/** Browse one service-owned scan; navigation and polling only read cached results. */
(() => {
  const id = new URLSearchParams(location.search).get('id');
  const get = name => document.getElementById(name);
  if (!/^[a-f0-9]{64}$/.test(id || '')) {
    get('progress').textContent = 'Select a storage circle in Cluster Status.';
    return;
  }
  const api = 'api/v1/storage-analysis/' + id;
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
    const body = document.querySelector('tbody');
    body.replaceChildren();
    document.querySelector('table').hidden = !page;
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
      if (action) {
        const change = await fetch(api + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
        if (!change.ok) throw new Error('Scan request failed (' + change.status + ')');
      }
      const response = await fetch(api + '?page=' + stack[stack.length - 1].id, { cache: 'no-store' });
      if (!response.ok) throw new Error('Storage analysis unavailable (' + response.status + ')');
      const data = await response.json();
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
})();
