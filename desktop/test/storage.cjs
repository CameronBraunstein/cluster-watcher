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
    for (const expanded of [false, true]) {
      group.open = expanded;
      for (const width of [180, 600]) {
        frame.style.width = width + 'px';
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        const row = doc.querySelector('.storage-row');
        const bounds = row.getBoundingClientRect();
        const name = doc.querySelector('.cluster-summary-name').getBoundingClientRect();
        const storageName = row.querySelector('.storage-name');
        check(Math.abs(storageName.getBoundingClientRect().left - name.left) < .1,
          'Storage names must align with cluster names at width ' + width);
        check(row.querySelector('.storage-name').textContent === 'scratch', 'Storage must show its name');
        check(!row.querySelector('.storage-track'), 'Storage must not show a bar');
        const circle = row.querySelector('.storage-circle');
        const circleBox = circle.getBoundingClientRect();
        const disclosure = group.querySelector(':scope > summary > .cluster-disclosure');
        const triangleBox = disclosure.getBoundingClientRect();
        check(Math.abs(circleBox.left + circleBox.width / 2 - triangleBox.left - triangleBox.width / 2) < .1,
          'Storage circles must share the dropdown triangle center column');
        check(disclosure.getAttribute('aria-hidden') === 'true', 'Decorative triangle must not add an accessibility stop');
        const triangleStyle = doc.defaultView.getComputedStyle(disclosure, '::before');
        check(expanded ? triangleStyle.transform !== 'none' : triangleStyle.transform === 'none',
          'Triangle direction must follow native details expansion');
        check(Math.abs(name.left - circleBox.right - 4) < .1 && circleBox.left >= 0,
          'Storage circle must fit to the left of the name with a four-pixel gap');
        check(Math.abs(circleBox.width - 14) < .1 && Math.abs(circleBox.height - 14) < .1
          && Math.abs(circleBox.width - circleBox.height) < .1, 'Storage icon must remain circular: ' + circleBox.width + 'x' + circleBox.height);
        check(doc.defaultView.getComputedStyle(circle).backgroundImage.includes('conic-gradient'),
          'Storage indicator must render its clockwise fill');
        check(row.querySelector('.storage-text').getAttribute('aria-valuenow') === '60', 'Occupancy must be accessible');
        check(row.querySelector('.storage-value').textContent === '58.8 TB free', 'Storage must show available space only');
        check(!row.querySelector('.storage-directory, .storage-quota'), 'Usage detail belongs in the tooltip only');
        check(!/Directory|Quota|quota/.test(row.querySelector('.storage-text').getAttribute('aria-label')), 'Storage tooltip must omit retired usage readings');
        check(row.querySelector('.storage-text').getAttribute('aria-label').split('\\n').length === 4, 'Storage tooltip must contain only path, used, available, and total');
        check(row.getClientRects().length > 0, 'Storage must remain visible in a collapsed cluster');
        check(row.querySelector('.storage-text').getAttribute('aria-label').includes('Used: 88.2 TB'), 'Capacity must be available to assistive technology');
        for (const child of row.children) {
          const box = child.getBoundingClientRect();
          check(box.left >= bounds.left - .1 && box.right <= bounds.right + .1,
            'Storage content must fit the row at width ' + width);
        }
        // Wrapped names and unnamed storage must keep the same text indentation.
        const label = storageName.textContent;
        storageName.textContent = 'a-very-long-storage-space-name-that-wraps-at-narrow-widths';
        check(Math.abs(storageName.getBoundingClientRect().left - name.left) < .1
          && row.scrollWidth <= row.clientWidth + 1, 'Wrapped storage names must stay aligned and fit');
        storageName.remove();
        check(Math.abs(row.querySelector('.storage-value').getBoundingClientRect().left - name.left) < .1,
          'Unnamed storage capacity must align with cluster names too');
        row.querySelector('.storage-text').prepend(storageName);
        storageName.textContent = label;
      }
    }
    frame.style.width = original;
    group.open = open;
  })()`);
}

module.exports = { assertStorageLayout };
