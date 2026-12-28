'use strict';

const { explorerControls } = require('./storage-explorer');

/** Build the extension's native HTML modal using the SSH Sessions layout. */
function storageDialog() {
  return `<dialog class="sessions-dialog storage-dialog" aria-labelledby="storage-dialog-title">
    <div class="sessions-dialog-header"><button class="sessions-dialog-close" type="button" aria-label="Close storage analysis">×</button><h2 id="storage-dialog-title">Storage analysis</h2></div>
    <div class="storage-explorer">${explorerControls}</div></dialog>`;
}

/** Wire a sidebar dialog to the extension host, which owns the loopback/tunnel connection. */
function bindStorageDialog(api, mount) {
  const dialog = document.querySelector('.storage-dialog');
  if (!dialog) return null;
  let id, dispose, seq = 0;
  const pending = new Map();
  window.addEventListener('message', ({ data }) => {
    if (data?.type !== 'storageReply' || data.id !== id) return;
    const waiter = pending.get(data.seq);
    if (!waiter) return;
    pending.delete(data.seq);
    if (data.error) waiter.reject(new Error(data.error));
    else waiter.resolve(data.result);
  });
  const request = (action, page) => new Promise((resolve, reject) => {
    pending.set(++seq, { resolve, reject });
    api.postMessage({ type: 'storageRequest', id, seq, action, page });
  });
  dialog.querySelector('.sessions-dialog-close').onclick = () => dialog.close();
  dialog.addEventListener('close', () => {
    dispose?.();
    for (const waiter of pending.values()) waiter.reject(new Error('Closed'));
    pending.clear();
    api.postMessage({ type: 'storageDialog', id, open: false });
    id = undefined;
  });
  return scanId => {
    if (dialog.open || !/^[a-f0-9]{64}$/.test(scanId)) return;
    id = scanId;
    dialog.showModal();
    api.postMessage({ type: 'storageDialog', id, open: true });
    dispose = mount(dialog.querySelector('.storage-explorer'), request);
  };
}

module.exports = { storageDialog, bindStorageDialog };
