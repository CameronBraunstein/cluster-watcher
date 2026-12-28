'use strict';

const { escapeHtml } = require('./format');

const CAPACITY_UNITS = ['B', 'KB', 'MB', 'GB', 'TB', 'PB', 'EB'];

/** Choose a decimal capacity unit for one byte count. */
function capacityUnit(total) {
  let index = 0;
  while (total >= 1000 && index < CAPACITY_UNITS.length - 1) { total /= 1000; index += 1; }
  return index;
}

/** Format decimal disk space with three significant digits, promoting rounded units. */
function formatBytes(value) {
  if (!Number.isFinite(value) || value < 0) return 'Unavailable';
  if (value === 0) return '0 B';
  let index = capacityUnit(value);
  let scaled = value / 1000 ** index;
  if (Number(scaled.toPrecision(3)) >= 1000 && index < CAPACITY_UNITS.length - 1) {
    index += 1;
    scaled /= 1000;
  }
  return `${scaled.toLocaleString(undefined, { minimumSignificantDigits: 3, maximumSignificantDigits: 3 })} ${CAPACITY_UNITS[index]}`;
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
    const quota = row.usage_source === 'quota';
    const known = typeof row.used_percent === 'number' && Number.isFinite(row.used_percent)
      && row.used_percent >= 0 && row.used_percent <= 100
      && [row.used_bytes, row.available_bytes, row.total_bytes].every(n => typeof n === 'number' && Number.isFinite(n) && n >= 0)
      && row.total_bytes > 0 && (quota || row.used_bytes <= row.total_bytes);
    const name = typeof row.name === 'string' ? row.name.trim() : '';
    const exceeded = known && quota && row.used_bytes > row.total_bytes;
    const over = exceeded ? formatBytes(row.used_bytes - row.total_bytes) : '';
    const value = exceeded ? `${over} over` : known ? `${formatBytes(row.available_bytes)} free`
      : row.status === 'loading' ? 'Loading…' : 'Unavailable';
    const unavailable = row.status === 'loading' ? 'Loading…' : 'Unavailable';
    const lines = [String(row.path || ''),
      `${quota ? 'Quota used' : 'Used'}: ${known ? formatBytes(row.used_bytes) : unavailable}`,
      `${quota ? 'Quota available' : 'Available'}: ${known ? formatBytes(row.available_bytes) : unavailable}`,
      `${quota ? 'Quota total' : 'Total'}: ${known ? formatBytes(row.total_bytes) : unavailable}`];
    const title = escapeHtml(lines.filter(Boolean).join('\n'));
    const accessibleTitle = exceeded ? `${title}\nQuota exceeded by ${over}` : title;
    // A conic gradient begins at twelve o'clock and advances clockwise. Its
    // entire occupied sector shares one color, moving from green to red.
    const indicator = exceeded
      ? '<span class="storage-over" aria-hidden="true">❗</span>' : known
      ? `<span class="storage-circle" aria-hidden="true" style="--storage-fill:${row.used_percent}%;--storage-color:${occupancyColor(row.used_percent)}"></span>`
      : '<span class="storage-circle storage-unknown" aria-hidden="true"></span>';
    const semantics = known
      ? `role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${row.used_percent}" aria-valuetext="${accessibleTitle}"`
      : 'role="group"';
    const warningText = row.error ? escapeHtml(`Storage refresh failed: ${String(row.error)}${known ? `\nShowing the last known ${quota ? 'quota' : 'filesystem'} reading.` : ''}`) : '';
    const warning = warningText ? `<span class="storage-warning" tabindex="0" role="img" aria-label="${warningText}" data-fast-tooltip="${warningText}">⚠</span>` : '';
    const nameLabel = name ? `<span class="storage-name">${escapeHtml(name)}</span>` : '';
    const scan = /^[a-f0-9]{64}$/.test(row.analysis_id || '')
      ? `<button type="button" class="storage-scan" aria-label="Analyze disk usage for ${escapeHtml(row.path)}" data-command="clusterWatcher.storageAnalysis" data-args="${escapeHtml(JSON.stringify([row.analysis_id]))}">${indicator}</button>`
      : indicator;
    return `<span class="storage-row${row.stale ? ' storage-stale' : ''}">${scan}<span class="storage-text" data-storage="${escapeHtml(row.path)}" tabindex="0" ${semantics} aria-label="${accessibleTitle}" data-fast-tooltip="${title}">${nameLabel}<span class="storage-value">${value}</span></span>${warning}</span>`;
  }).join('');
}

const STORAGE_CSS = `
.cluster-storage{display:grid;gap:4px;margin:3px 0 0 -18px;min-width:0}
.storage-row{position:relative;display:flex;flex-wrap:wrap;align-items:center;gap:4px;padding-left:18px;min-height:14px;font-size:10px;font-weight:400;min-width:0}
.storage-text{display:inline-flex;flex-wrap:wrap;gap:4px;max-width:100%;min-width:0;cursor:help}
.storage-scan{position:absolute;left:0;top:0;width:14px;height:14px;border:0;padding:0;background:transparent;cursor:pointer}
.storage-value{min-width:0;max-width:100%;overflow-wrap:anywhere}
.storage-name{min-width:0;max-width:100%;overflow-wrap:anywhere}
.storage-circle{position:absolute;left:0;top:0;display:block;width:14px;height:14px;border-radius:50%;background:conic-gradient(from 0deg,var(--storage-color) 0% var(--storage-fill),color-mix(in srgb,var(--vscode-foreground) 18%,transparent) var(--storage-fill) 100%)}
.storage-over{position:absolute;left:0;top:0;display:flex;align-items:center;justify-content:center;width:14px;height:14px;font-size:12px;line-height:1}
.storage-unknown{background:repeating-linear-gradient(135deg,transparent 0 3px,color-mix(in srgb,var(--vscode-foreground) 30%,transparent) 3px 5px)}
.storage-stale .storage-value,.storage-stale .storage-circle,.storage-stale .storage-over{opacity:.65}
.storage-warning{color:var(--vscode-editorWarning-foreground,#d9a400);margin-left:3px}.storage-scan:focus-visible,.storage-text:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:1px}
`;

module.exports = { storageRows, STORAGE_CSS, formatBytes };
