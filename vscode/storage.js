'use strict';

const { escapeHtml } = require('./format');

const CAPACITY_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];

/** Choose one decimal capacity unit based on the total filesystem size. */
function capacityUnit(total) {
  let index = 0;
  while (total >= 1000 && index < CAPACITY_UNITS.length - 1) { total /= 1000; index += 1; }
  return index;
}

/** Format decimal capacity units consistently with the compact used/total label. */
function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'Unavailable';
  const index = capacityUnit(value);
  return `${(value / 1000 ** index).toLocaleString(undefined, { maximumFractionDigits: 0 })} ${CAPACITY_UNITS[index]}`;
}

/** Sample the original storage-bar gradient in sRGB at a validated percentage. */
function occupancyColor(percent) {
  const green = [22, 163, 74], yellow = [234, 179, 8], red = [220, 38, 38];
  const [start, end, fraction] = percent <= 75
    ? [green, yellow, percent / 75]
    : [yellow, red, (percent - 75) / 25];
  const channels = start.map((value, index) => Math.round(value + (end[index] - value) * fraction));
  return `rgb(${channels.join(',')})`;
}

/** Render storage in the cluster summary so it remains visible when collapsed. */
function storageRows(rows = []) {
  return rows.map((row) => {
    const known = typeof row.used_percent === 'number' && Number.isFinite(row.used_percent)
      && row.used_percent >= 0 && row.used_percent <= 100
      && [row.used_bytes, row.available_bytes, row.total_bytes].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      && row.total_bytes > 0 && row.used_bytes <= row.total_bytes;
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    let value = known ? formatBytes(row.total_bytes)
      : row.status === 'loading' ? 'Loading…' : 'Unavailable';
    const lines = [name, 'Filesystem usage', String(row.path || ''),
      'Shared filesystem capacity; not a project quota or directory size.'];
    if (row.clusters?.length > 1 && row.collector) lines.push(`Checked via: ${String(row.collector)}`);
    if (!known) lines.push(row.status === 'loading' ? 'Loading…' : 'Unavailable');
    if (known) lines.push(`${formatBytes(row.used_bytes)} used; ${formatBytes(row.available_bytes)} available; ${formatBytes(row.total_bytes)} total`,
      'Utilization excludes space reserved from ordinary users.');
    if (row.updated_at && Number.isFinite(Date.parse(row.updated_at))) {
      lines.push(`Latest update: ${new Date(row.updated_at).toLocaleString()}`);
    }
    if (row.cached) lines.push(row.stale ? 'Cached filesystem reading; awaiting refresh.' : 'Filesystem reading restored from cache.');
    else if (row.stale) lines.push('Last known reading; the latest check failed.');
    if (row.error) lines.push(String(row.error));
    const directory = row.directory;
    let directoryLabel = '';
    if (directory) {
      const directoryKnown = Number.isFinite(directory.used_bytes) && directory.used_bytes >= 0;
      if (directory.status === 'skipped') {
        lines.push('Directory scan skipped: this path is a mount root.');
      } else if (directoryKnown) {
        lines.push(`Directory disk usage: ${formatBytes(directory.used_bytes)} (allocated blocks, same filesystem only).`);
        if (!known || directory.used_bytes !== row.used_bytes || directory.stale || row.stale) {
          if (known) value = `${formatBytes(row.total_bytes)} total · ${formatBytes(row.used_bytes)} filesystem used`;
          directoryLabel = `${formatBytes(directory.used_bytes)} directory`;
        }
      } else {
        directoryLabel = directory.status === 'loading' ? 'Directory loading…' : 'Directory unavailable';
        lines.push(directoryLabel);
      }
      if (directory.updated_at && Number.isFinite(Date.parse(directory.updated_at))) {
        lines.push(`Directory latest update: ${new Date(directory.updated_at).toLocaleString()}`);
      }
      if (directory.cached) lines.push(directory.stale ? 'Cached directory reading; awaiting refresh.' : 'Directory reading restored from cache.');
      else if (directory.stale) lines.push('Directory: last known reading; the latest scan failed.');
      if (directory.error) lines.push(`Directory: ${String(directory.error)}`);
    }
    const quota = row.quota;
    let quotaLabel = '';
    if (quota) {
      if (Number.isFinite(quota.used_bytes) && quota.used_bytes >= 0) {
        quotaLabel = `${formatBytes(quota.used_bytes)} user usage`;
        lines.push(`User quota accounting: ${String(quota.username || '')} on ${String(quota.filesystem || '')}.`,
          'Includes this user’s files across the filesystem, not just this directory.',
          `${formatBytes(quota.used_bytes)} used; soft limit: ${quota.soft_limit_bytes ? formatBytes(quota.soft_limit_bytes) : 'none'}; hard limit: ${quota.hard_limit_bytes ? formatBytes(quota.hard_limit_bytes) : 'none'}.`);
      } else {
        quotaLabel = quota.status === 'loading' ? 'User usage loading…' : 'User usage unavailable';
        lines.push(quotaLabel);
      }
      if (quota.updated_at && Number.isFinite(Date.parse(quota.updated_at))) {
        lines.push(`Quota latest update: ${new Date(quota.updated_at).toLocaleString()}`);
      }
      if (quota.cached) lines.push(quota.stale ? 'Cached quota reading; awaiting refresh.' : 'Quota reading restored from cache.');
      else if (quota.stale) lines.push('Quota: last known reading; the latest check failed.');
      if (quota.error) lines.push(`Quota: ${String(quota.error)}`);
    }
    const title = escapeHtml(lines.filter(Boolean).join('\n'));
    // A conic gradient begins at twelve o'clock and advances clockwise. Its
    // entire occupied sector shares one color, moving from green to red.
    const indicator = known
      ? `<span class="storage-circle" aria-hidden="true" style="--storage-fill:${row.used_percent}%;--storage-color:${occupancyColor(row.used_percent)}"></span>`
      : '<span class="storage-circle storage-unknown" aria-hidden="true"></span>';
    const semantics = known
      ? `role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${row.used_percent}" aria-valuetext="${title}"`
      : 'role="group"';
    const warning = row.error || directory?.error || quota?.error ? '<span class="storage-warning" aria-hidden="true">⚠</span>' : '';
    const nameLabel = name ? `<span class="storage-name">${escapeHtml(name)}</span>` : '';
    const directoryText = directoryLabel ? `<span class="storage-directory${directory.stale ? ' storage-directory-stale' : ''}">· ${escapeHtml(directoryLabel)}</span>` : '';
    const quotaText = quotaLabel ? `<span class="storage-quota${quota.stale ? ' storage-directory-stale' : ''}">· ${escapeHtml(quotaLabel)}</span>` : '';
    return `<span class="storage-row${row.stale ? ' storage-stale' : ''}" data-storage="${escapeHtml(row.path)}" tabindex="0" ${semantics} aria-label="${title}" data-fast-tooltip="${title}">${indicator}${nameLabel}<span class="storage-value">${value}</span>${directoryText}${quotaText}${warning}</span>`;
  }).join('');
}

const STORAGE_CSS = `
.cluster-storage{display:grid;gap:4px;margin:3px 0 0 calc(var(--cluster-label-column,46px) + 7px);min-width:0}
.storage-row{display:flex;flex-wrap:wrap;align-items:center;gap:4px;font-size:10px;font-weight:400;min-width:0;cursor:help}
.storage-value,.storage-directory,.storage-quota{min-width:0;max-width:100%;overflow-wrap:anywhere}
.storage-name{min-width:0;max-width:100%;overflow-wrap:anywhere}
.storage-circle{display:block;flex:0 0 14px;width:14px;height:14px;border-radius:50%;background:conic-gradient(from 0deg,var(--storage-color) 0% var(--storage-fill),color-mix(in srgb,var(--vscode-foreground) 18%,transparent) var(--storage-fill) 100%)}
.storage-unknown{background:repeating-linear-gradient(135deg,transparent 0 3px,color-mix(in srgb,var(--vscode-foreground) 30%,transparent) 3px 5px)}
.storage-stale .storage-value,.storage-stale .storage-circle,.storage-directory-stale{opacity:.65}
.storage-warning{color:var(--vscode-editorWarning-foreground,#d9a400);margin-left:3px}.storage-row:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:1px}
`;

module.exports = { storageRows, STORAGE_CSS, formatBytes };
