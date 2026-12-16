'use strict';

/** Check the shared circular storage indicator at narrow and wide dashboard sizes. */
async function assertStorageLayout(contents) {
  await contents.executeJavaScript(`(async () => {
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const frame = document.getElementById('status-frame');
    const doc = frame.contentDocument;
    const original = frame.style.width;
    const group = doc.querySelector('.cluster-group');
    const open = group.open;
    group.open = false;
    for (const width of [180, 600]) {
      frame.style.width = width + 'px';
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      const row = doc.querySelector('.storage-row');
      const bounds = row.getBoundingClientRect();
      const job = doc.querySelector('.cluster-job-track').getBoundingClientRect();
      check(Math.abs(bounds.left - job.left) < .1,
        'Storage text and job bars must share a left edge at width ' + width);
      check(row.querySelector('.storage-name').textContent === 'scratch', 'Storage must show its name');
      check(!row.querySelector('.storage-track'), 'Storage must not show a bar');
      const circle = row.querySelector('.storage-circle');
      const circleBox = circle.getBoundingClientRect();
      check(Math.abs(circleBox.width - 14) < .1 && Math.abs(circleBox.height - 14) < .1
        && Math.abs(circleBox.width - circleBox.height) < .1, 'Storage icon must remain circular: ' + circleBox.width + 'x' + circleBox.height);
      check(doc.defaultView.getComputedStyle(circle).backgroundImage.includes('conic-gradient'),
        'Storage indicator must render its clockwise fill');
      check(row.getAttribute('aria-valuenow') === '60', 'Occupancy must be accessible');
      check(row.querySelector('.storage-value').textContent === '147 TB total · 88 TB filesystem used', 'Storage must distinguish filesystem capacity and usage');
      check(row.querySelector('.storage-directory').textContent === '· 420 GB directory', 'Directory usage must be shown separately');
      check(row.querySelector('.storage-quota').textContent === '· 500 GB user usage', 'Quota must be labelled as user usage');
      check(row.getClientRects().length > 0, 'Storage must remain visible in a collapsed cluster');
      check(row.getAttribute('aria-label').includes('88 TB used'), 'Capacity must be available to assistive technology');
      for (const child of row.children) {
        const box = child.getBoundingClientRect();
        check(box.left >= bounds.left - .1 && box.right <= bounds.right + .1,
          'Storage content must fit the row at width ' + width);
      }
    }
    frame.style.width = original;
    group.open = open;
  })()`);
}

module.exports = { assertStorageLayout };
