'use strict';

/** Keep concurrent browser/desktop messages in one scrollable dialog until closed. */
class MessageDialog {
  constructor(dialog, title, body) {
    Object.assign(this, { dialog, title, body });
    this.messages = new Map();
    dialog.addEventListener('close', () => { if (!dialog.open) this.messages.clear(); });
  }

  show(title, message) {
    // Closing and reopening can happen before the asynchronous close event.
    if (!this.dialog.open) this.messages.clear();
    const key = JSON.stringify([String(title), String(message)]);
    this.messages.set(key, { title: String(title), message: String(message) });
    const entries = [...this.messages.values()];
    this.title.textContent = entries.length === 1 ? entries[0].title : `Cluster Watcher — ${entries.length} updates`;
    const scrollTop = this.body.scrollTop;
    this.body.textContent = entries.length === 1 ? entries[0].message
      : entries.map((entry) => `${entry.title}\n${entry.message}`).join('\n\n');
    this.body.scrollTop = scrollTop;
    if (!this.dialog.open) this.dialog.showModal();
  }
}

module.exports = { MessageDialog };
