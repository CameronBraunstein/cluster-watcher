'use strict';

const { explorerControls, mountStorageExplorer } = require('./storage-explorer');

const root = document.getElementById('explorer');
const id = new URLSearchParams(location.search).get('id');
if (/^[a-f0-9]{64}$/.test(id || '')) {
  const api = 'api/v1/storage-analysis/' + id;
  root.innerHTML = explorerControls;
  mountStorageExplorer(root, async (action, page) => {
    const response = action === 'read'
      ? await fetch(api + '?page=' + page, { cache: 'no-store' })
      : await fetch(api + '/' + action, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    if (!response.ok) throw new Error('Storage analysis unavailable (' + response.status + ')');
    return response.json();
  });
} else root.textContent = 'Select a storage circle in Cluster Status.';
