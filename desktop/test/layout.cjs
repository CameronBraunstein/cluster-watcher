'use strict';

const { renderStatus } = require('../../vscode/renderers');

/** Check responsive shared-dashboard geometry in an actual Electron renderer. */
async function assertDashboardLayout(contents) {
  const tunnelHost = 'a-very-long-workstation-name.with-a-very-long-domain.example.org';
  const statusHtml = renderStatus({ clusters: [] }, {}, {}, { service: {
    state: 'offline', tunnels: [{ name: 'workstation', host: tunnelHost }],
  } });
  const tunnelRow = statusHtml.match(/<div class="service-summary tunnel-summary">.*?<\/div>/s)[0];
  await contents.executeJavaScript(`(async () => {
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const settle = () => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const status = document.getElementById('status-pane').getBoundingClientRect();
    const jobs = document.getElementById('jobs-pane').getBoundingClientRect();
    check(status.bottom <= jobs.top && Math.abs(status.width - jobs.width) < 1,
      'Cluster Status must be full-width above My Jobs');
    for (const [frameId, gridSelector] of [['jobs-frame', '.job-card-grid'], ['status-frame', '.partition-card-grid']]) {
      const frame = document.getElementById(frameId);
      const doc = frame.contentDocument;
      const group = doc.querySelector(gridSelector).closest('details');
      const wasOpen = group.open;
      group.open = true;
      const grid = doc.querySelector(gridSelector);
      const card = grid.querySelector('.card');
      const clone = card.cloneNode(true);
      clone.removeAttribute('data-job-ref');
      clone.removeAttribute('data-disclosure-key');
      grid.append(clone);
      const originalWidth = frame.style.width;
      frame.style.width = '600px';
      await settle();
      if (frameId === 'jobs-frame') {
        const label = group.querySelector(':scope > summary').getBoundingClientRect();
        const gap = card.getBoundingClientRect().top - label.bottom;
        // Rect subtraction can round by a layout subpixel (1/64 CSS pixel).
        check(gap >= 6 - 1 / 64 && gap <= 7 + 1 / 64, 'Job section labels should have a six-pixel gap before their cards');
      }
      check(Math.abs(card.getBoundingClientRect().top - clone.getBoundingClientRect().top) < 1,
        frameId + ': cards should share a row at wider widths');
      if (frameId === 'jobs-frame') {
        const height = clone.getBoundingClientRect().height;
        card.open = true;
        await settle();
        check(Math.abs(clone.getBoundingClientRect().height - height) < 1,
          'Opening a card must not stretch its neighbor');
        clone.classList.add('flash');
        const jumpAnimation = frame.contentWindow.getComputedStyle(clone);
        const jumpDuration = jumpAnimation.animationDuration;
        const jumpName = jumpAnimation.animationName;
        clone.classList.remove('flash');
        clone.classList.add('layout-flash');
        const toggleAnimation = frame.contentWindow.getComputedStyle(clone);
        check(jumpDuration === '0.9s' && toggleAnimation.animationDuration === jumpDuration
          && toggleAnimation.animationName === jumpName, 'Navigation and disclosure highlights must match');
      }
      frame.style.width = '180px';
      await settle();
      check(clone.getBoundingClientRect().top >= card.getBoundingClientRect().bottom,
        frameId + ': narrow cards must stack');
      if (frameId === 'jobs-frame') {
        // Check the whole action row, including End, at normal and large text sizes.
        for (const fontSize of ['13px', '20px']) {
          const previousSize = doc.body.style.fontSize;
          doc.body.style.fontSize = fontSize;
          let wideTextSize;
          for (const width of [480, 320, 280, 240, 200, 180, 160, 140]) {
            frame.style.width = width + 'px';
            await settle();
            const bounds = card.getBoundingClientRect();
            const buttons = [...card.querySelectorAll('.actions > *')];
            const first = buttons[0].getBoundingClientRect();
            const center = first.top + first.height / 2;
            const textButton = card.querySelector('.actions > .secondary');
            const textSize = parseFloat(frame.contentWindow.getComputedStyle(textButton).fontSize);
            check(textSize >= 8 && textSize <= 10, 'Button text should stay within the even size range');
            const actionGap = parseFloat(frame.contentWindow.getComputedStyle(card.querySelector('.actions')).columnGap);
            check(actionGap >= 1, 'Actions must retain at least one pixel of separation');
            if (width === 320) {
              check(actionGap >= 6, 'Roomy cards should leave six pixels between actions');
              wideTextSize = textSize;
              check(textSize >= 9.9 && textSize <= 10 && textButton.getBoundingClientRect().height >= 22,
                'Roomy cards should have larger text and button padding');
              check(card.querySelector('.actions .action-icon').getBoundingClientRect().width >= 16 - 1 / 64,
                'Roomy cards should have a larger archive icon');
            } else if (width === 140) {
              check(actionGap <= 1, 'Narrow cards should reduce action gaps before shrinking text');
              check(textSize >= 8, 'Narrow buttons should use the larger eight-pixel minimum');
              check(wideTextSize - textSize <= 2, 'Button text should have a restrained size range');
              check(textSize < wideTextSize, 'Buttons must shrink with narrow cards');
            }
            for (const button of buttons) {
              const box = button.getBoundingClientRect();
              check(box.left >= bounds.left && box.right <= bounds.right,
                'Job action overflows a narrow card: ' + button.textContent);
              check(Math.abs(box.top + box.height / 2 - center) < 1, 'Job actions must remain on the same row');
              check(Math.abs(box.height - first.height) < 1, 'Archive and other buttons must have equal heights');
              check(button.scrollWidth <= button.clientWidth + 1,
                'Job action label should fit without ellipsis: ' + button.textContent + ' at ' + width + 'px');
              const color = frame.contentWindow.getComputedStyle(button).backgroundColor;
              check(color !== 'rgba(0, 0, 0, 0)' && color !== 'transparent',
                'Job actions must have a visible background');
            }
          }
          doc.body.style.fontSize = previousSize;
        }
        // Preserve the familiar job-control palette even when theme colors are missing.
        const theme = doc.createElement('style');
        theme.textContent = ':root{--vscode-button-background:initial!important;--vscode-button-secondaryBackground:initial!important}';
        doc.head.append(theme);
        check(frame.contentWindow.getComputedStyle(card.querySelector('.actions > .secondary')).backgroundColor
          === 'rgb(58, 61, 65)', 'Log/script buttons should remain neutral gray');
        check(frame.contentWindow.getComputedStyle(card.querySelector('.end-job')).backgroundColor
          === 'rgb(90, 29, 29)', 'End should retain its dark red background');
        const hold = card.querySelector('.hold-job');
        check(hold.nextElementSibling.classList.contains('end-job'), 'Hold must be immediately before End');
        check(frame.contentWindow.getComputedStyle(hold).backgroundColor
          === 'rgb(166, 139, 67)', 'Hold should be muted yellow');
        check(frame.contentWindow.getComputedStyle(card.querySelector('.archive-action')).backgroundColor
          === 'rgb(54, 93, 145)', 'Archive should retain its muted blue background');
        check(frame.contentWindow.getComputedStyle(card.querySelector('.job-id')).backgroundColor
          === 'rgb(77, 77, 77)', 'Job ID should remain neutral gray');
        theme.remove();
        card.open = false;
      } else {
        doc.body.insertAdjacentHTML('beforeend', ${JSON.stringify(tunnelRow)});
        const row = doc.body.lastElementChild;
        const label = row.querySelector('strong');
        const toggle = row.querySelector('.service-toggle');
        await settle();
        const box = label.getBoundingClientRect();
        check(label.textContent === 'tunnel to ' + ${JSON.stringify(tunnelHost)}, 'Tunnel labels must retain the full hostname');
        check(box.height > toggle.getBoundingClientRect().height * 2, 'Long tunnel names must wrap on narrow views');
        check(label.scrollWidth <= label.clientWidth + 1, 'Wrapped tunnel names must not overflow');
        check(box.left >= toggle.getBoundingClientRect().right && box.right <= frame.clientWidth,
          'Toggle should stay to the left of the wrapped label within the view');
        check(frame.contentWindow.getComputedStyle(label).textOverflow !== 'ellipsis', 'Tunnel names must not use ellipses');
        row.remove();
      }
      clone.remove();
      frame.style.width = originalWidth;
      group.open = wasOpen;
      await settle();
    }
  })()`);
}

module.exports = { assertDashboardLayout };
