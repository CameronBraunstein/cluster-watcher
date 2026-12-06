'use strict';

/**
 * Install dashboard-wide, 100 ms hover/focus descriptions. Event delegation also
 * covers future controls and newly inserted content without per-element listeners.
 * Ordinary title attributes are adopted to suppress the slower native
 * popup. Frame titles remain intact because they name embedded documents.
 * Keep this function self-contained: the sidebar embeds its source in its CSP script.
 */
function installFastTooltips(document) {
  if (document.getElementById('cluster-watcher-tooltip')) return;
  const window = document.defaultView;
  const FAST_HOVER_DELAY_MS = 100;
  const style = document.createElement('style');
  style.textContent = '.fast-tooltip{position:fixed;z-index:100;display:none;box-sizing:border-box;width:max-content;max-width:min(220px,calc(100vw - 8px));overflow-wrap:anywhere;padding:3px 5px;border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));outline:1px solid #fff;border-radius:2px;background:var(--vscode-editorHoverWidget-background,var(--vscode-sideBar-background));color:var(--vscode-editorHoverWidget-foreground,var(--vscode-foreground));font-size:11px;font-weight:400;line-height:1.25;white-space:pre-line;pointer-events:none}';
  document.head.appendChild(style);
  const fastTooltip = document.createElement('div');
  fastTooltip.id = 'cluster-watcher-tooltip';
  fastTooltip.className = 'fast-tooltip';
  fastTooltip.setAttribute('role', 'tooltip');
  document.body.appendChild(fastTooltip);
  let activeTarget;
  let fastHoverTimer;

  const hideFastTooltip = () => {
    window.clearTimeout(fastHoverTimer);
    fastTooltip.style.display = 'none';
    if (activeTarget) {
      const ids = (activeTarget.getAttribute('aria-describedby') || '').split(/\s+/)
        .filter((id) => id && id !== fastTooltip.id);
      if (ids.length) activeTarget.setAttribute('aria-describedby', ids.join(' '));
      else activeTarget.removeAttribute('aria-describedby');
    }
    activeTarget = undefined;
  };
  const tooltipText = (target) => {
    if (target.hasAttribute('title')) {
      const previous = target.dataset.hoverTitle;
      target.dataset.hoverTitle = target.getAttribute('title');
      target.removeAttribute('title');
      // Preserve the title's accessible description even before focus/hover.
      if (!target.hasAttribute('aria-description') || target.getAttribute('aria-description') === previous) {
        target.setAttribute('aria-description', target.dataset.hoverTitle);
      }
    }
    if (target.hasAttribute('data-fast-tooltip')) return target.dataset.fastTooltip;
    if (target.hasAttribute('data-hover-title')) return target.dataset.hoverTitle;
    return target.closest('.card')?.open ? '' : target.dataset.fullName;
  };
  const adoptTitles = (node) => {
    if (node.nodeType !== 1) return;
    if (node.hasAttribute('title') && node.tagName !== 'IFRAME') tooltipText(node);
    node.querySelectorAll('[title]:not(iframe)').forEach(tooltipText);
  };
  adoptTitles(document.body);
  // Observe only titles and inserted content; style/geometry changes do not feed back.
  new window.MutationObserver((records) => {
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.target.hasAttribute('title') && record.target.tagName !== 'IFRAME') tooltipText(record.target);
      } else record.addedNodes.forEach(adoptTitles);
    }
  }).observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ['title'] });
  const findTarget = (node) => {
    let target = node?.closest?.('[data-fast-tooltip],[title],[data-hover-title],[data-full-name]');
    while (target) {
      if (target.tagName !== 'IFRAME' && tooltipText(target)) return target;
      target = target.parentElement?.closest('[data-fast-tooltip],[title],[data-hover-title],[data-full-name]');
    }
    return undefined;
  };
  const showFor = (target) => {
    if (target === activeTarget) return;
    hideFastTooltip();
    if (!target) return;
    activeTarget = target;
    fastHoverTimer = window.setTimeout(() => {
      if (!target.isConnected || !target.getClientRects().length || !tooltipText(target)) {
        hideFastTooltip();
        return;
      }
      fastTooltip.textContent = tooltipText(target);
      // Tooltips within a modal must participate in that dialog's top layer.
      (target.closest('dialog[open]') || document.body).appendChild(fastTooltip);
      const viewportWidth = document.documentElement.clientWidth;
      fastTooltip.style.maxWidth = Math.max(0, Math.min(220, viewportWidth - 8)) + 'px';
      fastTooltip.style.display = 'block';
      const targetBounds = target.getBoundingClientRect();
      const tooltipBounds = fastTooltip.getBoundingClientRect();
      fastTooltip.style.left = Math.max(4, Math.min(targetBounds.left, viewportWidth - tooltipBounds.width - 4)) + 'px';
      const below = targetBounds.bottom + 4;
      fastTooltip.style.top = (below + tooltipBounds.height <= window.innerHeight ? below : Math.max(4, targetBounds.top - tooltipBounds.height - 4)) + 'px';
      const ids = (target.getAttribute('aria-describedby') || '').split(/\s+/).filter(Boolean);
      target.setAttribute('aria-describedby', [...new Set([...ids, fastTooltip.id])].join(' '));
    }, FAST_HOVER_DELAY_MS);
  };
  document.addEventListener('mouseover', (event) => showFor(findTarget(event.target)));
  document.addEventListener('mouseout', (event) => showFor(findTarget(event.relatedTarget)));
  document.addEventListener('focusin', (event) => showFor(findTarget(event.target)));
  document.addEventListener('focusout', hideFastTooltip);
  document.addEventListener('click', hideFastTooltip);
  document.addEventListener('keydown', (event) => { if (event.key === 'Escape') hideFastTooltip(); });
  window.addEventListener('scroll', hideFastTooltip, true);
  window.addEventListener('resize', hideFastTooltip);
  window.addEventListener('blur', hideFastTooltip);
}

module.exports = { installFastTooltips };
