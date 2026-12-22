'use strict';

/** Check left-aligned shared capacity tracks and readable labels at tight widths. */
async function assertCapacityLayout(contents) {
  await contents.executeJavaScript(`(async () => {
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const frame = document.getElementById('status-frame');
    const doc = frame.contentDocument;
    const group = doc.querySelector('.cluster-group');
    const wasOpen = group.open;
    const originalWidth = frame.style.width;
    group.open = true;
    const card = doc.querySelector('.partition-card');
    const tracks = [...card.querySelectorAll('.fair-share-track, .partition-availability .availability')];
    const labels = [...card.querySelectorAll('.availability-count')];
    const originalText = labels.map(label => label.textContent);
    const originalCountWidth = card.style.getPropertyValue('--availability-count-width');
    let narrowWidth;
    try {
      for (const large of [false, true]) {
        if (large) {
          labels[0].textContent = '123456/1234567 GPUs free';
          labels[1].textContent = '12345/123456 nodes free';
          card.style.setProperty('--availability-count-width', '23ch');
        }
        for (const width of [180, 260, 600]) {
          frame.style.width = width + 'px';
          await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
          const box = card.getBoundingClientRect();
          const style = doc.defaultView.getComputedStyle(card);
          const left = box.left + parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft);
          const first = tracks[0].getBoundingClientRect();
          check(tracks.length === 3, 'Expected fair-share, GPU and node tracks');
          for (const track of tracks) {
            const rect = track.getBoundingClientRect();
            check(Math.abs(rect.left - left) < .1, 'Capacity tracks must start at the card content edge');
            check(Math.abs(rect.width - first.width) < .1, 'Capacity tracks should share a width');
            check(rect.width >= 20, 'Capacity tracks must remain visible at narrow widths');
          }
          const fairshare = card.querySelector('.fair-share-title');
          check(fairshare.textContent === 'Fairshare', 'Fairshare label spelling must be compact');
          const labelColor = doc.defaultView.getComputedStyle(fairshare).color;
          for (const label of card.querySelectorAll('.availability-count, .fair-share-title')) {
            check(doc.defaultView.getComputedStyle(label).color === labelColor,
              'GPU and node count text must share the muted Fairshare color');
            const rect = label.getBoundingClientRect();
            check(rect.left >= first.right + 3.9, 'Capacity labels must follow their tracks');
            check(rect.right <= box.right && label.scrollWidth <= label.clientWidth + 1,
              'Capacity labels must fit without horizontal overflow');
          }
          if (!large && width === 180) narrowWidth = first.width;
          if (!large && width === 600) check(first.width > narrowWidth, 'Capacity tracks should grow with the card');
        }
      }
    } finally {
      labels.forEach((label, index) => { label.textContent = originalText[index]; });
      card.style.setProperty('--availability-count-width', originalCountWidth);
      frame.style.width = originalWidth;
      group.open = wasOpen;
    }
  })()`);
}

module.exports = { assertCapacityLayout };
