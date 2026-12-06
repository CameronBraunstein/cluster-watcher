'use strict';

/** Exercise tooltip timing, accessibility and future controls in the shared DOM. */
async function assertDashboardTooltips(contents) {
  await contents.executeJavaScript(`(async () => {
    const check = (condition, message) => { if (!condition) throw new Error(message); };
    const jobs = document.getElementById('jobs-frame').contentDocument;
    const status = document.getElementById('status-frame').contentDocument;
    const hide = (doc) => doc.dispatchEvent(new doc.defaultView.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    const show = (target, expected, eventType = 'mouseover') => {
      const doc = target.ownerDocument, win = doc.defaultView;
      hide(doc);
      const originalTimeout = win.setTimeout;
      let scheduled;
      win.setTimeout = (callback, delay, ...args) => {
        if (delay === 100) { scheduled = callback; return 0; }
        return originalTimeout(callback, delay, ...args);
      };
      try {
        const event = eventType === 'focusin' ? new win.FocusEvent(eventType, { bubbles: true })
          : new win.MouseEvent(eventType, { bubbles: true });
        target.dispatchEvent(event);
      } finally { win.setTimeout = originalTimeout; }
      check(scheduled, 'Every tooltip must schedule the same 100 ms delay');
      const tooltip = doc.getElementById('cluster-watcher-tooltip');
      check(win.getComputedStyle(tooltip).display === 'none', 'Tooltip must wait for its delay');
      scheduled();
      check(tooltip.textContent === expected && win.getComputedStyle(tooltip).display === 'block',
        'Tooltip should show the requested text');
      check(!target.hasAttribute('title'), 'Native title popups must not duplicate fast tooltips');
      check(target.getAttribute('aria-describedby').includes(tooltip.id), 'Tooltip must describe its target');
      hide(doc);
      check(win.getComputedStyle(tooltip).display === 'none', 'Escape must dismiss tooltips');
      return tooltip;
    };
    const card = jobs.querySelector('.card');
    card.open = false;
    const heading = card.querySelector('[data-full-name]');
    show(heading, heading.dataset.fullName);
    const bar = status.querySelector('.cluster-job-running');
    show(bar, bar.dataset.fastTooltip);
    card.open = true;
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
    const log = card.querySelector('.actions > .secondary');
    show(log, 'Open .err log', 'focusin');
    const id = card.querySelector('.job-id');
    id.setAttribute('aria-describedby', 'existing-description');
    show(id, id.dataset.hoverTitle);
    check(id.getAttribute('aria-describedby') === 'existing-description', 'Existing accessibility descriptions must survive');
    id.removeAttribute('aria-describedby');
    const progress = card.querySelector('.progress-label');
    show(progress, progress.dataset.hoverTitle);
    const added = jobs.createElement('button');
    added.title = 'New control <img src=x onerror=alert(1)>';
    card.querySelector('.card-body').append(added);
    const tooltip = show(added, added.title);
    check(tooltip.childElementCount === 0, 'Descriptions must be rendered as text, never HTML');
    added.title = 'Updated description';
    await Promise.resolve();
    show(added, 'Updated description');
    check(added.getAttribute('aria-description') === 'Updated description', 'Updated titles must keep accessible descriptions current');
    added.remove();
    card.open = false;
    const refresh = document.getElementById('refresh-button');
    show(refresh, 'Refresh jobs and cluster status');
    check(document.getElementById('jobs-frame').title === 'My Jobs', 'Keep accessible iframe titles');
  })()`);
}

module.exports = { assertDashboardTooltips };
