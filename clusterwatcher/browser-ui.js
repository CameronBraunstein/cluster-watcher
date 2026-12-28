"use strict";
(() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __require = /* @__PURE__ */ ((x) => typeof require !== "undefined" ? require : typeof Proxy !== "undefined" ? new Proxy(x, {
    get: (a, b) => (typeof require !== "undefined" ? require : a)[b]
  }) : x)(function(x) {
    if (typeof require !== "undefined") return require.apply(this, arguments);
    throw Error('Dynamic require of "' + x + '" is not supported');
  });
  var __commonJS = (cb, mod) => function __require2() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // vscode/message-dialog.js
  var require_message_dialog = __commonJS({
    "vscode/message-dialog.js"(exports, module) {
      "use strict";
      var MessageDialog = class {
        constructor(dialog, title, body) {
          Object.assign(this, { dialog, title, body });
          this.messages = /* @__PURE__ */ new Map();
          dialog.addEventListener("close", () => {
            if (!dialog.open) this.messages.clear();
          });
        }
        show(title, message) {
          if (!this.dialog.open) this.messages.clear();
          const key = JSON.stringify([String(title), String(message)]);
          this.messages.set(key, { title: String(title), message: String(message) });
          const entries = [...this.messages.values()];
          this.title.textContent = entries.length === 1 ? entries[0].title : `Cluster Watcher \u2014 ${entries.length} updates`;
          const scrollTop = this.body.scrollTop;
          this.body.textContent = entries.length === 1 ? entries[0].message : entries.map((entry) => `${entry.title}
${entry.message}`).join("\n\n");
          this.body.scrollTop = scrollTop;
          if (!this.dialog.open) this.dialog.showModal();
        }
      };
      module.exports = { MessageDialog };
    }
  });

  // vscode/format.js
  var require_format = __commonJS({
    "vscode/format.js"(exports, module) {
      "use strict";
      function escapeHtml(value) {
        return String(value ?? "").replace(/[&<>'"]/g, (character) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", "'": "&#39;", '"': "&quot;" })[character]);
      }
      function formatDuration(value) {
        if (value == null || !Number.isFinite(Number(value))) return "?";
        let seconds = Math.max(0, Math.floor(Number(value)));
        if (seconds === 0) return "now";
        const days = Math.floor(seconds / 86400);
        seconds %= 86400;
        const hours = Math.floor(seconds / 3600);
        seconds %= 3600;
        const minutes = Math.floor(seconds / 60);
        if (days) return `${days}d${hours ? ` ${hours}h` : ""}`;
        if (hours) return `${hours}h${minutes ? ` ${minutes}m` : ""}`;
        if (minutes) return `${minutes}m`;
        return "<1m";
      }
      module.exports = { escapeHtml, formatDuration };
    }
  });

  // vscode/sessions.js
  var require_sessions = __commonJS({
    "vscode/sessions.js"(exports, module) {
      "use strict";
      function sessionTimeLeft(seconds) {
        const totalMinutes = Math.floor(Math.max(0, Number(seconds)) / 60);
        const hours = Math.floor(totalMinutes / 60);
        const minutes = totalMinutes % 60;
        return `\u{1F552} ${String(hours).padStart(2, "0")}:${String(minutes).padStart(2, "0")} left`;
      }
      function sessionDialogEntries(inventory = {}) {
        const rows = (Array.isArray(inventory.machines) ? inventory.machines : []).map((session) => {
          const name = String(session.name || "Unknown cluster");
          const username = String(session.username || "Unknown account");
          const host = String(session.host || "Unknown host");
          const submissionHost = session.submission_host ? String(session.submission_host) : "";
          let remaining = "closed";
          if (session.session_open && session.control_persist_seconds == null) remaining = "no idle limit";
          else if (session.session_open && session.estimated_remaining_seconds != null && Number.isFinite(Number(session.estimated_remaining_seconds))) {
            remaining = sessionTimeLeft(session.estimated_remaining_seconds);
          } else if (session.session_open) remaining = "remaining time unknown";
          return { name, username, host, submissionHost, remaining };
        });
        return rows.map(({ name, username, host, submissionHost, remaining }) => `${name}: ${username}@${host}${submissionHost ? ` \u2192 ${submissionHost}` : ""}
${remaining}`);
      }
      function sessionDialogText(inventory) {
        return sessionDialogEntries(inventory).join("\n\n") || "No SSH sessions are available.";
      }
      module.exports = { sessionDialogEntries, sessionDialogText };
    }
  });

  // vscode/tooltips.js
  var require_tooltips = __commonJS({
    "vscode/tooltips.js"(exports, module) {
      "use strict";
      function installFastTooltips(document2) {
        if (document2.getElementById("cluster-watcher-tooltip")) return;
        const window2 = document2.defaultView;
        const FAST_HOVER_DELAY_MS = 100;
        const style = document2.createElement("style");
        style.textContent = ".fast-tooltip{position:fixed;z-index:100;display:none;box-sizing:border-box;width:max-content;max-width:min(220px,calc(100vw - 8px));overflow-wrap:anywhere;padding:3px 5px;border:1px solid var(--vscode-widget-border,var(--vscode-panel-border));outline:1px solid #fff;border-radius:2px;background:var(--vscode-editorHoverWidget-background,var(--vscode-sideBar-background));color:var(--vscode-editorHoverWidget-foreground,var(--vscode-foreground));font-size:11px;font-weight:400;line-height:1.25;white-space:pre-line;pointer-events:none}";
        document2.head.appendChild(style);
        const fastTooltip = document2.createElement("div");
        fastTooltip.id = "cluster-watcher-tooltip";
        fastTooltip.className = "fast-tooltip";
        fastTooltip.setAttribute("role", "tooltip");
        document2.body.appendChild(fastTooltip);
        let activeTarget;
        let fastHoverTimer;
        const hideFastTooltip = () => {
          window2.clearTimeout(fastHoverTimer);
          fastTooltip.style.display = "none";
          if (activeTarget) {
            const ids = (activeTarget.getAttribute("aria-describedby") || "").split(/\s+/).filter((id) => id && id !== fastTooltip.id);
            if (ids.length) activeTarget.setAttribute("aria-describedby", ids.join(" "));
            else activeTarget.removeAttribute("aria-describedby");
          }
          activeTarget = void 0;
        };
        const tooltipText = (target) => {
          if (target.hasAttribute("title")) {
            const previous = target.dataset.hoverTitle;
            target.dataset.hoverTitle = target.getAttribute("title");
            target.removeAttribute("title");
            if (!target.hasAttribute("aria-description") || target.getAttribute("aria-description") === previous) {
              target.setAttribute("aria-description", target.dataset.hoverTitle);
            }
          }
          if (target.hasAttribute("data-fast-tooltip")) return target.dataset.fastTooltip;
          if (target.hasAttribute("data-hover-title")) return target.dataset.hoverTitle;
          return target.closest(".card")?.open ? "" : target.dataset.fullName;
        };
        const adoptTitles = (node) => {
          if (node.nodeType !== 1) return;
          if (node.hasAttribute("title") && node.tagName !== "IFRAME") tooltipText(node);
          node.querySelectorAll("[title]:not(iframe)").forEach(tooltipText);
        };
        adoptTitles(document2.body);
        new window2.MutationObserver((records) => {
          for (const record of records) {
            if (record.type === "attributes") {
              if (record.target.hasAttribute("title") && record.target.tagName !== "IFRAME") tooltipText(record.target);
            } else record.addedNodes.forEach(adoptTitles);
          }
        }).observe(document2.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["title"] });
        const findTarget = (node) => {
          let target = node?.closest?.("[data-fast-tooltip],[title],[data-hover-title],[data-full-name]");
          while (target) {
            if (target.tagName !== "IFRAME" && tooltipText(target)) return target;
            target = target.parentElement?.closest("[data-fast-tooltip],[title],[data-hover-title],[data-full-name]");
          }
          return void 0;
        };
        const showFor = (target) => {
          if (target === activeTarget) return;
          hideFastTooltip();
          if (!target) return;
          activeTarget = target;
          fastHoverTimer = window2.setTimeout(() => {
            if (!target.isConnected || !target.getClientRects().length || !tooltipText(target)) {
              hideFastTooltip();
              return;
            }
            fastTooltip.textContent = tooltipText(target);
            (target.closest("dialog[open]") || document2.body).appendChild(fastTooltip);
            const viewportWidth = document2.documentElement.clientWidth;
            fastTooltip.style.maxWidth = Math.max(0, Math.min(220, viewportWidth - 8)) + "px";
            fastTooltip.style.display = "block";
            const targetBounds = target.getBoundingClientRect();
            const tooltipBounds = fastTooltip.getBoundingClientRect();
            fastTooltip.style.left = Math.max(4, Math.min(targetBounds.left, viewportWidth - tooltipBounds.width - 4)) + "px";
            const below = targetBounds.bottom + 4;
            fastTooltip.style.top = (below + tooltipBounds.height <= window2.innerHeight ? below : Math.max(4, targetBounds.top - tooltipBounds.height - 4)) + "px";
            const ids = (target.getAttribute("aria-describedby") || "").split(/\s+/).filter(Boolean);
            target.setAttribute("aria-describedby", [.../* @__PURE__ */ new Set([...ids, fastTooltip.id])].join(" "));
          }, FAST_HOVER_DELAY_MS);
        };
        document2.addEventListener("mouseover", (event) => showFor(findTarget(event.target)));
        document2.addEventListener("mouseout", (event) => showFor(findTarget(event.relatedTarget)));
        document2.addEventListener("focusin", (event) => showFor(findTarget(event.target)));
        document2.addEventListener("focusout", hideFastTooltip);
        document2.addEventListener("click", hideFastTooltip);
        document2.addEventListener("keydown", (event) => {
          if (event.key === "Escape") hideFastTooltip();
        });
        window2.addEventListener("scroll", hideFastTooltip, true);
        window2.addEventListener("resize", hideFastTooltip);
        window2.addEventListener("blur", hideFastTooltip);
      }
      module.exports = { installFastTooltips };
    }
  });

  // vscode/storage-explorer.js
  var require_storage_explorer = __commonJS({
    "vscode/storage-explorer.js"(exports, module) {
      "use strict";
      var explorerControls = `<p id="root"></p>
<button id="start" disabled>Start scan</button> <button id="stop" disabled>Stop scan</button>
<p id="progress" role="status">Connecting\u2026</p>
<button id="up" hidden>Up one directory</button><p id="directory"></p>
<table hidden><thead><tr><th>Entry</th><th>Disk usage</th></tr></thead><tbody></tbody></table>
<p id="detail"></p>`;
      function mountStorageExplorer(root, request) {
        const get = (name) => root.querySelector("#" + name);
        const stack = [{ id: 0, name: "" }];
        let timer, revision = 0, generation, rendered;
        const format = (bytes) => {
          const units = ["B", "KB", "MB", "GB", "TB", "PB", "EB"];
          let i = 0;
          while (bytes >= 1e3 && i < units.length - 1) {
            bytes /= 1e3;
            i++;
          }
          return bytes.toLocaleString(void 0, { maximumSignificantDigits: 3 }) + " " + units[i];
        };
        function showPage(page) {
          const key = JSON.stringify([stack, page]);
          if (rendered === key) return;
          rendered = key;
          get("up").hidden = stack.length === 1;
          get("directory").textContent = stack.slice(1).map((entry) => entry.name).join("/");
          const body = root.querySelector("tbody");
          body.replaceChildren();
          root.querySelector("table").hidden = !page;
          get("detail").textContent = "";
          if (!page) return;
          for (const [bytes, name, directory, child] of page.rows) {
            const row = body.insertRow(), label = row.insertCell(), size = row.insertCell();
            if (child !== null) {
              const button = document.createElement("button");
              button.textContent = name + "/";
              button.onclick = () => {
                stack.push({ id: child, name });
                void refresh();
              };
              label.append(button);
            } else label.textContent = name + (directory ? "/" : "");
            size.textContent = format(bytes);
            const meter = document.createElement("meter");
            meter.max = Math.max(1, page.total);
            meter.value = bytes;
            meter.setAttribute("aria-label", "Share of directory usage");
            size.append(meter);
          }
          get("detail").textContent = format(page.total) + " in this directory \xB7 Showing " + page.rows.length + " of " + page.children + " entries.";
        }
        async function refresh(action) {
          clearTimeout(timer);
          const current = ++revision;
          if (action) get("start").disabled = get("stop").disabled = true;
          try {
            if (action) await request(action);
            if (current !== revision) return;
            const data = await request("read", stack[stack.length - 1].id);
            if (current !== revision) return;
            if (generation !== data.started && stack.length > 1) {
              generation = data.started;
              stack.splice(1);
              return void refresh();
            }
            generation = data.started;
            const active = ["running", "stopping"].includes(data.state);
            get("root").textContent = data.cluster + " \xB7 " + data.path;
            get("start").disabled = active;
            get("start").textContent = data.state === "idle" ? "Start scan" : "Scan again";
            get("stop").disabled = data.state !== "running";
            const status = {
              idle: "Ready to scan",
              running: "Scanning\u2026",
              stopping: "Stopping\u2026",
              stopped: "Stopped",
              failed: "Scan failed",
              complete: "Complete"
            }[data.state];
            const p = data.progress;
            get("progress").textContent = [
              status,
              data.started && new Date(data.started).toLocaleString(),
              p.entries !== void 0 && p.entries.toLocaleString() + " entries \xB7 " + format(p.bytes),
              p.skipped && p.skipped + " unreadable or vanished entries",
              data.error
            ].filter(Boolean).join(" \xB7 ");
            showPage(data.page);
            timer = setTimeout(refresh, active ? 1500 : 5e3);
          } catch (error) {
            if (current !== revision) return;
            get("progress").textContent = error.message;
            timer = setTimeout(refresh, 3e3);
          }
        }
        get("start").onclick = () => {
          stack.splice(1);
          void refresh("start");
        };
        get("stop").onclick = () => {
          void refresh("stop");
        };
        get("up").onclick = () => {
          stack.pop();
          void refresh();
        };
        void refresh();
        return () => {
          ++revision;
          clearTimeout(timer);
        };
      }
      module.exports = { explorerControls, mountStorageExplorer };
    }
  });

  // vscode/storage-dialog.js
  var require_storage_dialog = __commonJS({
    "vscode/storage-dialog.js"(exports, module) {
      "use strict";
      var { explorerControls } = require_storage_explorer();
      function storageDialog() {
        return `<dialog class="sessions-dialog storage-dialog" aria-labelledby="storage-dialog-title">
    <div class="sessions-dialog-header"><button class="sessions-dialog-close" type="button" aria-label="Close storage analysis">\xD7</button><h2 id="storage-dialog-title">Storage analysis</h2></div>
    <div class="storage-explorer">${explorerControls}</div></dialog>`;
      }
      function bindStorageDialog(api, mount) {
        const dialog = document.querySelector(".storage-dialog");
        if (!dialog) return null;
        let id, dispose, seq = 0;
        const pending = /* @__PURE__ */ new Map();
        window.addEventListener("message", ({ data }) => {
          if (data?.type !== "storageReply" || data.id !== id) return;
          const waiter = pending.get(data.seq);
          if (!waiter) return;
          pending.delete(data.seq);
          if (data.error) waiter.reject(new Error(data.error));
          else waiter.resolve(data.result);
        });
        const request = (action, page) => new Promise((resolve, reject) => {
          pending.set(++seq, { resolve, reject });
          api.postMessage({ type: "storageRequest", id, seq, action, page });
        });
        dialog.querySelector(".sessions-dialog-close").onclick = () => dialog.close();
        dialog.addEventListener("close", () => {
          dispose?.();
          for (const waiter of pending.values()) waiter.reject(new Error("Closed"));
          pending.clear();
          api.postMessage({ type: "storageDialog", id, open: false });
          id = void 0;
        });
        return (scanId) => {
          if (dialog.open || !/^[a-f0-9]{64}$/.test(scanId)) return;
          id = scanId;
          dialog.showModal();
          api.postMessage({ type: "storageDialog", id, open: true });
          dispose = mount(dialog.querySelector(".storage-explorer"), request);
        };
      }
      module.exports = { storageDialog, bindStorageDialog };
    }
  });

  // vscode/storage.js
  var require_storage = __commonJS({
    "vscode/storage.js"(exports, module) {
      "use strict";
      var { escapeHtml } = require_format();
      var CAPACITY_UNITS = ["B", "KB", "MB", "GB", "TB", "PB", "EB"];
      function capacityUnit(total) {
        let index = 0;
        while (total >= 1e3 && index < CAPACITY_UNITS.length - 1) {
          total /= 1e3;
          index += 1;
        }
        return index;
      }
      function formatBytes(value) {
        if (!Number.isFinite(value) || value < 0) return "Unavailable";
        if (value === 0) return "0 B";
        let index = capacityUnit(value);
        let scaled = value / 1e3 ** index;
        if (Number(scaled.toPrecision(3)) >= 1e3 && index < CAPACITY_UNITS.length - 1) {
          index += 1;
          scaled /= 1e3;
        }
        return `${scaled.toLocaleString(void 0, { minimumSignificantDigits: 3, maximumSignificantDigits: 3 })} ${CAPACITY_UNITS[index]}`;
      }
      function occupancyColor(percent) {
        const green = [22, 163, 74], yellow = [234, 179, 8], red = [220, 38, 38];
        const [start, end, fraction] = percent <= 75 ? [green, yellow, percent / 75] : [yellow, red, (percent - 75) / 25];
        const channels = start.map((value, index) => Math.round(value + (end[index] - value) * fraction));
        return `rgb(${channels.join(",")})`;
      }
      function storageRows(rows = []) {
        return rows.map((row) => {
          const quota = row.usage_source === "quota";
          const known = typeof row.used_percent === "number" && Number.isFinite(row.used_percent) && row.used_percent >= 0 && row.used_percent <= 100 && [row.used_bytes, row.available_bytes, row.total_bytes].every((n) => typeof n === "number" && Number.isFinite(n) && n >= 0) && row.total_bytes > 0 && (quota || row.used_bytes <= row.total_bytes);
          const name = typeof row.name === "string" ? row.name.trim() : "";
          const exceeded = known && quota && row.used_bytes > row.total_bytes;
          const over = exceeded ? formatBytes(row.used_bytes - row.total_bytes) : "";
          const value = exceeded ? `${over} over` : known ? `${formatBytes(row.available_bytes)} free` : row.status === "loading" ? "Loading\u2026" : "Unavailable";
          const unavailable = row.status === "loading" ? "Loading\u2026" : "Unavailable";
          const lines = [
            String(row.path || ""),
            `${quota ? "Quota used" : "Used"}: ${known ? formatBytes(row.used_bytes) : unavailable}`,
            `${quota ? "Quota available" : "Available"}: ${known ? formatBytes(row.available_bytes) : unavailable}`,
            `${quota ? "Quota total" : "Total"}: ${known ? formatBytes(row.total_bytes) : unavailable}`
          ];
          const title = escapeHtml(lines.filter(Boolean).join("\n"));
          const accessibleTitle = exceeded ? `${title}
Quota exceeded by ${over}` : title;
          const indicator = exceeded ? '<span class="storage-over" aria-hidden="true">\u2757</span>' : known ? `<span class="storage-circle" aria-hidden="true" style="--storage-fill:${row.used_percent}%;--storage-color:${occupancyColor(row.used_percent)}"></span>` : '<span class="storage-circle storage-unknown" aria-hidden="true"></span>';
          const semantics = known ? `role="meter" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${row.used_percent}" aria-valuetext="${accessibleTitle}"` : 'role="group"';
          const warningText = row.error ? escapeHtml(`Storage refresh failed: ${String(row.error)}${known ? `
Showing the last known ${quota ? "quota" : "filesystem"} reading.` : ""}`) : "";
          const warning = warningText ? `<span class="storage-warning" tabindex="0" role="img" aria-label="${warningText}" data-fast-tooltip="${warningText}">\u26A0</span>` : "";
          const nameLabel = name ? `<span class="storage-name">${escapeHtml(name)}</span>` : "";
          const scan = /^[a-f0-9]{64}$/.test(row.analysis_id || "") ? `<button type="button" class="storage-scan" aria-label="Analyze disk usage for ${escapeHtml(row.path)}" data-command="clusterWatcher.storageAnalysis" data-args="${escapeHtml(JSON.stringify([row.analysis_id]))}">${indicator}</button>` : indicator;
          return `<span class="storage-row${row.stale ? " storage-stale" : ""}">${scan}<span class="storage-text" data-storage="${escapeHtml(row.path)}" tabindex="0" ${semantics} aria-label="${accessibleTitle}" data-fast-tooltip="${title}">${nameLabel}<span class="storage-value">${value}</span></span>${warning}</span>`;
        }).join("");
      }
      var STORAGE_CSS = `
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
    }
  });

  // vscode/launchability.js
  var require_launchability = __commonJS({
    "vscode/launchability.js"(exports, module) {
      "use strict";
      var { escapeHtml, formatDuration } = require_format();
      var WAIT_GPU_COUNTS = [1, 2, 4, 8, 16, 32, 64];
      var DEFAULT_WAIT_THRESHOLDS_MINUTES = [5, 30, 60, 120];
      var WAIT_ERROR_LABELS = {
        denied: "DENY",
        minimum: "min",
        limit: "limit",
        unavailable: "n/a",
        timeout: "ERR",
        error: "ERR",
        budget: "?"
      };
      function waitErrorKind(estimate) {
        if (estimate?.error_kind) return estimate.error_kind;
        return /permission denied|invalid account/i.test(estimate?.error || "") ? "denied" : "error";
      }
      function waitEstimate(partition, count) {
        const rows = (partition.wait_estimates || []).filter((row) => Number(row.gpus) === count);
        if (rows.length < 2) return rows[0];
        return [...rows].sort((left, right) => {
          const leftSeconds = Number(left.walltime_seconds) || 3600;
          const rightSeconds = Number(right.walltime_seconds) || 3600;
          return Math.abs(leftSeconds - 3600) - Math.abs(rightSeconds - 3600) || leftSeconds - rightSeconds;
        })[0];
      }
      function waitFits(partition, count) {
        return count <= (Number(partition.gpus?.total) || 0);
      }
      function waitCell(partition, count, pending = false) {
        const estimate = waitEstimate(partition, count);
        if (!waitFits(partition, count) && !estimate?.capacity_state) return "\u2014";
        if (!estimate) return pending ? "\u2026" : "?";
        if (estimate.capacity_state) return { free: "FREE", busy: "BUSY", multi_node: "MULTI" }[estimate.capacity_state] || "?";
        if (estimate.error) return WAIT_ERROR_LABELS[waitErrorKind(estimate)] || "ERR";
        return formatDuration(estimate.estimated_wait_seconds);
      }
      function waitColorIndex(seconds, thresholds = DEFAULT_WAIT_THRESHOLDS_MINUTES) {
        const limits = Array.isArray(thresholds) && thresholds.length ? thresholds.map(Number).filter((value) => Number.isFinite(value) && value > 0) : DEFAULT_WAIT_THRESHOLDS_MINUTES;
        const minutes = Math.max(0, Number(seconds) || 0) / 60;
        const bucket = limits.findIndex((limit) => minutes < limit);
        const index = bucket < 0 ? limits.length : bucket;
        return Math.round(index * 4 / limits.length);
      }
      function runtimeLabel(estimate) {
        const seconds = Number(estimate?.walltime_seconds) || 3600;
        return seconds < 3600 ? `${Math.round(seconds / 60)}m job` : "1h job";
      }
      function waitTitle(partition, count, pending = false) {
        const estimate = waitEstimate(partition, count);
        const label = `${count} GPU${count === 1 ? "" : "s"}${estimate?.capacity_state ? "" : ` \xB7 ${runtimeLabel(estimate)}`}`;
        if (!waitFits(partition, count) && !estimate?.capacity_state) return `${label}: exceeds the partition's ${Number(partition.gpus?.total) || 0} GPUs`;
        if (!estimate) return `${label}: ${pending ? "still checking" : "not probed"}`;
        if (estimate.capacity_state) return `${label}: ${estimate.error}`;
        if (estimate.error) return `${label}: ${estimate.error}`;
        return `${label}: ${formatDuration(estimate.estimated_wait_seconds)} estimated wait`;
      }
      function launchabilityStrip(partition, pending = false, asOf = Date.now(), thresholds = DEFAULT_WAIT_THRESHOLDS_MINUTES) {
        if (!(Number(partition.gpus?.total) > 0)) return "";
        const blocks = WAIT_GPU_COUNTS.map((count) => {
          const estimate = waitEstimate(partition, count);
          let state = "launch-missing";
          let content = "?";
          let dynamic = "";
          if (!waitFits(partition, count) && !estimate?.capacity_state) {
            state = "launch-unsupported";
            content = "\u2014";
          } else if (!estimate) {
            state = pending ? "launch-pending" : "launch-missing";
            content = pending ? "\u2026" : "?";
          } else if (estimate.capacity_state) {
            state = estimate.capacity_state === "free" ? "launch-wait-1" : estimate.capacity_state === "busy" ? "launch-wait-3" : "launch-unsupported";
            content = estimate.capacity_state === "free" ? "\u2713" : estimate.capacity_state === "busy" ? "\xB7" : "\u2014";
          } else if (estimate.error) {
            const kind = waitErrorKind(estimate);
            state = ["denied", "minimum", "limit"].includes(kind) ? "launch-blocked" : "launch-missing";
            content = state === "launch-blocked" ? "\xD7" : WAIT_ERROR_LABELS[kind] === "ERR" ? "!" : "?";
          } else {
            const seconds = Math.max(0, Number(estimate.estimated_wait_seconds) || 0);
            state = `launch-wait-${waitColorIndex(seconds, thresholds)}`;
            dynamic = ` data-launch-wait="${escapeHtml(JSON.stringify([seconds, asOf, `${count} GPU${count === 1 ? "" : "s"} \xB7 ${runtimeLabel(estimate)}`, thresholds]))}"`;
            content = "";
          }
          const title = waitTitle(partition, count, pending);
          return `<span class="launch-shape"><span class="launch-count">${count}</span><span class="launch-block ${state}" role="img" aria-label="${escapeHtml(title)}" data-fast-tooltip="${escapeHtml(title)}"${dynamic}>${content}</span></span>`;
        }).join("");
        const summary = WAIT_GPU_COUNTS.map((count) => `${count}: ${waitCell(partition, count, pending)}`).join(", ");
        const description = (partition.wait_estimates || []).some((row) => row.capacity_state) ? "Current single-host GPU capacity" : "Estimated launch wait by GPUs requested";
        return `<span class="launchability" role="group" aria-label="${description} (${escapeHtml(summary)})">${blocks}</span>`;
      }
      module.exports = {
        DEFAULT_WAIT_THRESHOLDS_MINUTES,
        WAIT_GPU_COUNTS,
        launchabilityStrip,
        runtimeLabel,
        waitCell,
        waitColorIndex,
        waitEstimate,
        waitFits,
        waitTitle
      };
    }
  });

  // vscode/renderers.js
  var require_renderers = __commonJS({
    "vscode/renderers.js"(exports, module) {
      "use strict";
      var { escapeHtml, formatDuration } = require_format();
      var { sessionDialogEntries } = require_sessions();
      var { installFastTooltips } = require_tooltips();
      var { mountStorageExplorer } = require_storage_explorer();
      var { storageDialog, bindStorageDialog } = require_storage_dialog();
      var { storageRows, STORAGE_CSS } = require_storage();
      var {
        DEFAULT_WAIT_THRESHOLDS_MINUTES,
        launchabilityStrip,
        waitCell,
        waitColorIndex
      } = require_launchability();
      var FAILURE_STATES = /* @__PURE__ */ new Set(["BOOT_FAIL", "DEADLINE", "FAILED", "NODE_FAIL", "OUT_OF_MEMORY", "PREEMPTED", "REVOKED", "SPECIAL_EXIT", "TIMEOUT"]);
      var PRIORITY_HELP = "Lower rank numbers are considered sooner, but QOS, reservations, resource fit, and backfill can change the start order.";
      var DEFAULT_DATE_FORMAT = "DD.MM.YYYY";
      var dateFormat = DEFAULT_DATE_FORMAT;
      function setDateFormat(pattern) {
        dateFormat = typeof pattern === "string" && pattern.trim() ? pattern.trim() : DEFAULT_DATE_FORMAT;
      }
      function localTime(value, withSeconds = false) {
        if (!value) return "Unavailable";
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) return "Unavailable";
        const pad = (number) => String(number).padStart(2, "0");
        const parts = { YYYY: String(parsed.getFullYear()), YY: pad(parsed.getFullYear() % 100), MM: pad(parsed.getMonth() + 1), DD: pad(parsed.getDate()) };
        const clock = `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}${withSeconds ? `:${pad(parsed.getSeconds())}` : ""}`;
        return `${dateFormat.replace(/YYYY|YY|MM|DD/g, (token) => parts[token])} ${clock}`;
      }
      function timeThenDate(value) {
        const formatted = localTime(value, true);
        const separator = formatted.lastIndexOf(" ");
        return separator < 0 ? formatted : `${formatted.slice(separator + 1)} ${formatted.slice(0, separator)}`;
      }
      function cardTime(value) {
        if (!value) return "Unavailable";
        const parsed = new Date(value);
        if (Number.isNaN(parsed.getTime())) return "Unavailable";
        const pad = (number) => String(number).padStart(2, "0");
        const clock = `${pad(parsed.getHours())}:${pad(parsed.getMinutes())}`;
        const day = pad(parsed.getDate());
        const month = pad(parsed.getMonth() + 1);
        const separator = dateFormat.match(/[./-]/)?.[0] || " ";
        const monthFirst = dateFormat.indexOf("MM") < dateFormat.indexOf("DD");
        return `${monthFirst ? `${month}${separator}${day}` : `${day}${separator}${month}`} ${clock}`;
      }
      function viewFreshness(updatedAt) {
        return updatedAt ? `Last update: ${localTime(updatedAt, true)}` : "";
      }
      function freshnessView(updatedAt) {
        const text = viewFreshness(updatedAt);
        return text ? `<p class="view-freshness">${escapeHtml(text)}</p>` : "";
      }
      function stateGroup(value) {
        const state = String(value || "UNKNOWN").toUpperCase();
        if (state === "RUNNING") return "RUNNING";
        if (["PENDING", "CONFIGURING", "REQUEUED", "REQUEUE_FED", "REQUEUE_HOLD", "RESV_DEL_HOLD", "RESIZING", "SIGNALING", "STAGE_OUT", "SUSPENDED"].includes(state)) return "PENDING";
        if (state === "COMPLETED") return "COMPLETED";
        if (state === "TIMEOUT") return "FAILED_TIMEOUT";
        if (FAILURE_STATES.has(state)) return "FAILED_EARLY";
        if (state === "CANCELLED") return "CANCELLED";
        return "OTHER";
      }
      function isHeldJob(job) {
        const state = String(job.state || "").toUpperCase();
        if (["HELD", "REQUEUE_HOLD", "RESV_DEL_HOLD"].includes(state)) return true;
        return ["PENDING", "CONFIGURING", "REQUEUED", "REQUEUE_FED"].includes(state) && /^JobHold|^JobHeld/i.test(String(job.reason || "").trim());
      }
      function hasFailedDependency(job) {
        if (stateGroup(job.state) !== "PENDING") return false;
        if (/dependency\s*never\s*satisfied/i.test(String(job.reason || ""))) return true;
        const expression = String(job.dependency || "");
        const clauses = parseDependency(expression);
        if (!clauses.length) return false;
        const failed = (clause) => /^(?:failed|invalid|never satisfied)$/i.test(clause.status.trim());
        return expression.includes("?") ? clauses.every(failed) : clauses.some(failed);
      }
      function waitsForDependency(job) {
        if (stateGroup(job.state) !== "PENDING") return false;
        const dependency = String(job.dependency || "").trim();
        return dependency && !["(null)", "NULL", "None", "N/A"].includes(dependency) || /^dependency(?:\s*:|$)/i.test(String(job.reason || "").trim());
      }
      function jobGroup(job) {
        if (isHeldJob(job)) return "HELD";
        if (hasFailedDependency(job)) return "FAILED_DEPENDENCY";
        return waitsForDependency(job) ? "DEPENDING" : stateGroup(job.state);
      }
      function isQueuedGroup(group) {
        return group === "PENDING" || group === "DEPENDING" || group === "HELD" || group === "FAILED_DEPENDENCY";
      }
      function relativeJobPriority(job, jobs = []) {
        if (job.priority == null || job.priority === "") return null;
        const priority = Number(job.priority);
        if (!Number.isFinite(priority)) return null;
        const peers = jobs.filter((candidate) => candidate.cluster === job.cluster && jobGroup(candidate) === "PENDING" && candidate.priority != null && candidate.priority !== "" && Number.isFinite(Number(candidate.priority)));
        if (!peers.length) return null;
        const values = peers.map((candidate) => Number(candidate.priority));
        const lower = values.filter((value) => value < priority).length;
        const equal = values.filter((value) => value === priority).length;
        const higher = values.length - lower - equal;
        const tie = equal > 1 ? ` (tied with ${equal - 1})` : "";
        const globalRank = Number(job.global_priority_rank);
        const globalTotal = Number(job.global_priority_total);
        const hasGlobalRank = Number.isInteger(globalRank) && globalRank > 0 && Number.isInteger(globalTotal) && globalTotal >= globalRank;
        const hasGlobalPosition = hasGlobalRank && globalTotal > 1;
        if (!hasGlobalPosition && peers.length < 2) return null;
        const userPercent = peers.length > 1 ? (lower + (equal - 1) / 2) / (values.length - 1) * 100 : 100;
        const global = hasGlobalRank ? `Global priority ${globalRank} / ${globalTotal}` : "Global priority unavailable";
        const percent = hasGlobalPosition ? (globalTotal - globalRank) / (globalTotal - 1) * 100 : userPercent;
        return {
          percent,
          title: `${global}
Your priority ${higher + 1} / ${values.length}${tie}`
        };
      }
      function priorityGauge(markers, title, prominent = false) {
        if (!markers.length) return "";
        const ticks = markers.map((percent) => `<i class="priority-marker" style="left:${Math.max(0, Math.min(100, percent))}%"></i>`).join("");
        return `<span class="priority-context${prominent ? " priority-prominent" : ""}">${priorityHelp()}<span class="priority-gauge" role="img" aria-label="${escapeHtml(title)}" data-fast-tooltip="${escapeHtml(title)}"><span class="priority-track">${ticks}</span></span></span>`;
      }
      function jobPriorityGauge(job, jobs, prominent = false) {
        const relative = relativeJobPriority(job, jobs);
        return relative ? priorityGauge([relative.percent], relative.title, prominent) : "";
      }
      function priorityHelp() {
        return `<span class="priority-help" aria-label="${escapeHtml(PRIORITY_HELP)}" data-fast-tooltip="${escapeHtml(PRIORITY_HELP)}">Priority</span>`;
      }
      function isFailureGroup(group) {
        return group === "FAILED_EARLY" || group === "FAILED_TIMEOUT";
      }
      function lifecycle(job, event) {
        const group = stateGroup(job.state);
        const applicable = event === "launched" ? group === "RUNNING" || group === "COMPLETED" || isFailureGroup(group) : group === "COMPLETED" || isFailureGroup(group);
        if (!applicable) return "\u2014";
        return localTime(event === "launched" ? job.start_at || job.start_time : job.end_at);
      }
      function jobKey(job) {
        const submitted = job.submit_at || job.submit_time || "";
        const parsed = new Date(submitted);
        const canonicalTime = submitted && !Number.isNaN(parsed.getTime()) ? parsed.toISOString() : String(submitted);
        return JSON.stringify([String(job.cluster || ""), String(job.job_id || job.id || ""), canonicalTime]);
      }
      function commandAttributes(command, args = []) {
        return `href="#" data-command="${escapeHtml(command)}" data-args="${escapeHtml(JSON.stringify(args))}"`;
      }
      function commandButtonAttributes(command, args = []) {
        return `type="button" data-command="${escapeHtml(command)}" data-args="${escapeHtml(JSON.stringify(args))}"`;
      }
      function metadataSameLine(previous, current) {
        return current.top < previous.bottom - 1 && current.left > previous.left;
      }
      function sessionsDialog(inventory) {
        const entries = sessionDialogEntries(inventory);
        const content = (entries.length ? entries : ["No SSH sessions are available."]).map((text) => `<pre class="sessions-dialog-text" tabindex="0">${escapeHtml(text)}</pre>`).join("");
        return `<dialog class="sessions-dialog" aria-labelledby="sessions-dialog-title"><div class="sessions-dialog-header"><button class="sessions-dialog-close" type="button" data-close-sessions aria-label="Close SSH Sessions">\xD7</button><h2 id="sessions-dialog-title">SSH Sessions</h2></div>${content}</dialog>`;
      }
      function clusterFooter(service = {}, sessions, updatedAt) {
        return `${serviceSummary(service)}${freshnessView(updatedAt)}<div class="cluster-footer-links"><button class="view-sessions" type="button" data-open-sessions>view sessions</button><span class="footer-divider" aria-hidden="true">|</span><button class="configure-clusters" data-scroll-anchor="configure-clusters" ${commandButtonAttributes("clusterWatcher.editConfig")}>configure clusters</button></div>${sessionsDialog(sessions)}`;
      }
      function progressSpec(job, asOf) {
        const group = stateGroup(job.state);
        const time = (value) => {
          const parsed = Date.parse(value || "");
          return Number.isFinite(parsed) ? parsed : null;
        };
        return {
          group,
          asOf: Number.isFinite(asOf) ? asOf : Date.now(),
          elapsed: Math.max(0, Number(job.elapsed_seconds) || 0),
          limit: Math.max(0, Number(job.time_limit_seconds) || 0),
          start: time(job.start_at || job.start_time),
          submit: time(job.submit_at || job.submit_time),
          expected: time(job.expected_start_at || job.start_at || job.start_time),
          reason: String(job.reason || "")
        };
      }
      function progressView(spec, now) {
        const jobDuration = (value) => {
          const formatted = formatDuration(value);
          return formatted === "now" ? "<1m" : formatted;
        };
        if (spec.group === "RUNNING") {
          const elapsed = spec.elapsed + Math.max(0, (now - spec.asOf) / 1e3);
          const percent = spec.limit ? Math.min(100, elapsed / spec.limit * 100) : 0;
          const label = spec.limit ? `${jobDuration(elapsed)} / ${jobDuration(spec.limit)}` : jobDuration(elapsed);
          return { fill: "running", percent, label };
        }
        if (spec.group === "PENDING") {
          const total = spec.expected != null && spec.submit != null ? spec.expected - spec.submit : NaN;
          const percent = Number.isFinite(total) && total > 0 ? Math.max(0, Math.min(100, (now - spec.submit) / total * 100)) : 0;
          const remaining = spec.expected != null ? Math.max(0, (spec.expected - now) / 1e3) : null;
          const label = remaining == null ? /^dependency:/i.test(spec.reason) ? "dependency" : "no estimate available" : `${jobDuration(remaining)} estimated wait`;
          return { fill: "pending", percent, label };
        }
        if (spec.group === "COMPLETED" || isFailureGroup(spec.group)) {
          const percent = spec.limit ? Math.min(100, spec.elapsed / spec.limit * 100) : 100;
          const label = spec.limit ? `${jobDuration(spec.elapsed)} / ${jobDuration(spec.limit)}` : jobDuration(spec.elapsed);
          return { fill: isFailureGroup(spec.group) ? "failed" : "completed", percent, label };
        }
        return { fill: spec.group.toLowerCase(), percent: 100, label: "" };
      }
      function pendingExplanation(job) {
        const rawDependency = String(job.dependency || "").trim();
        const dependency = ["(null)", "NULL", "None", "N/A"].includes(rawDependency) ? "" : rawDependency;
        const reasonMatch = /^dependency(?::\s*(.*))?$/i.exec(String(job.reason || "").trim());
        const expression = dependency || reasonMatch?.[1] || "";
        if (expression || reasonMatch) {
          const clauses = parseDependency(expression);
          const rendered = clauses.map((clause) => {
            const links = clause.ids.map((id) => dependencyJobLink(job, id)).join(",");
            return `${escapeHtml(clause.type)}${links ? ` ${links}` : ""}`;
          }).join(", ");
          return `dependency:${rendered || escapeHtml(expression)}`;
        }
        return "no estimate available";
      }
      function jobProgress(job, asOf, now = Date.now(), noEstimatePriority = "") {
        if (jobGroup(job) === "HELD") return '<span class="muted progress-message">held</span>';
        const frozen = Boolean(job.refresh_error);
        const lastObserved = Date.parse(job.last_success_at || "");
        const sampledAt = frozen && Number.isFinite(lastObserved) ? lastObserved : asOf;
        const spec = progressSpec(job, sampledAt);
        if (["DEPENDING", "FAILED_DEPENDENCY"].includes(jobGroup(job)) || spec.group === "PENDING" && spec.expected == null) {
          const explanation = pendingExplanation(job);
          if (explanation === "no estimate available" && noEstimatePriority) return noEstimatePriority;
          return `<span class="muted progress-message">${explanation}</span>`;
        }
        const view = progressView(spec, frozen ? sampledAt : now);
        const live = frozen ? "" : ` data-progress="${escapeHtml(JSON.stringify(spec))}"`;
        return `<span class="job-progress"${live}><span class="progress"><span class="progress-fill ${view.fill}" style="width:${view.percent}%"></span></span><span class="muted progress-label" title="${escapeHtml(view.label)}">${escapeHtml(view.label)}</span></span>`;
      }
      function runningLimitRow(job, asOf) {
        const spec = progressSpec(job, asOf);
        if (spec.group !== "RUNNING" || !spec.limit) return "";
        const startedAt = spec.start ?? spec.asOf - spec.elapsed * 1e3;
        return timeRow("Limit", new Date(startedAt + spec.limit * 1e3).toISOString());
      }
      function timeRow(label, value) {
        return `<div class="time-row"><dt>${escapeHtml(label)}</dt><dd>${escapeHtml(cardTime(value))}</dd></div>`;
      }
      function lifecycleRows(job, asOf) {
        const group = jobGroup(job);
        const rows = [timeRow("Submitted", job.submit_at || job.submit_time)];
        if (!isQueuedGroup(group)) rows.push(timeRow("Launched", job.start_at || job.start_time));
        if (group !== "RUNNING" && !isQueuedGroup(group)) rows.push(timeRow("Ended", job.end_at));
        const limit = runningLimitRow(job, asOf);
        if (limit) rows.push(limit);
        return rows.join("");
      }
      function archiveIcon() {
        return '<svg class="action-icon" viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M2 2.5h12v3H2zM3.5 5.5h9v8h-9zM6 8h4" fill="none" stroke="currentColor" stroke-linejoin="round"/></svg>';
      }
      function clusterLabelColumnWidth(nameWidths, rowWidth, hasWarning = false) {
        const widest = Math.max(0, ...nameWidths.map((width) => Number(width) || 0));
        return Math.max(0, Math.min(Math.ceil(widest), Math.floor(rowWidth) - (hasWarning ? 67 : 47)));
      }
      function document2(title, body, freshness = {}, inlineStorage = false) {
        const cryptoApi = globalThis.crypto?.getRandomValues ? globalThis.crypto : __require("node:crypto").webcrypto;
        const nonce = Array.from(
          cryptoApi.getRandomValues(new Uint8Array(16)),
          (byte) => byte.toString(16).padStart(2, "0")
        ).join("");
        return `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';"><meta name="viewport" content="width=device-width,initial-scale=1"><style>
:root{--cluster-watcher-green:#16a34a}
${STORAGE_CSS}
body{padding:0 10px 18px;color:var(--vscode-foreground);font-family:var(--vscode-font-family);font-size:var(--vscode-font-size)}.view-freshness{margin:0 0 7px;color:var(--vscode-descriptionForeground);font-size:.72em;white-space:nowrap}.meta,.muted{color:var(--vscode-descriptionForeground);font-size:.82em}.meta{margin:5px 0 9px}.job-group{margin:9px 0}.cluster-group{margin:4px 0}.job-group>summary,.cluster-group>summary{cursor:pointer;font-weight:600;font-size:11px;text-transform:none}.cluster-group>summary{margin-bottom:3px;min-width:0;position:relative;padding-left:18px;list-style:none}.cluster-group>summary::-webkit-details-marker{display:none}.cluster-disclosure{position:absolute;left:0;top:0;display:grid;place-items:center;width:14px;height:14px;pointer-events:none}.cluster-disclosure::before{content:"";width:8px;height:8px;clip-path:polygon(0 0,100% 50%,0 100%);background:currentColor}.cluster-group[open]>summary>.cluster-disclosure::before{transform:rotate(90deg)}.cluster-summary{box-sizing:border-box;display:inline-flex;flex-direction:column;gap:2px;width:100%;min-width:0;vertical-align:top}.cluster-summary-main{display:flex;align-items:center;gap:7px;min-width:0}.cluster-summary-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}.cluster-job-track{display:flex;flex:1 1 70px;max-width:140px;min-width:40px;height:6px;margin-left:auto;overflow:hidden;border-radius:4px;cursor:help}.cluster-job-track,.availability.empty-gpus{background:color-mix(in srgb,var(--vscode-foreground) 18%,transparent)}.cluster-job-running,.cluster-job-pending{display:block;height:100%}.cluster-job-running{background:#2563eb}.cluster-job-pending{background:var(--vscode-editorError-foreground)}.card{border:1px solid var(--vscode-panel-border);border-radius:0;margin:3px 0;background:var(--vscode-sideBar-background);min-width:0}.card>summary{position:relative;padding:4px 5px;cursor:pointer;list-style:none;min-width:0}.card>summary::-webkit-details-marker{display:none}.card[open]>summary{border-bottom:1px solid var(--vscode-panel-border)}.card-summary-title{position:relative;display:flex;min-width:0}.card-summary-progress{display:flex;align-items:center;gap:5px;min-width:0}.card-summary-progress>*{flex:1 1 auto;min-width:0}.job-progress{display:flex;flex-wrap:nowrap;align-items:center;column-gap:4px;min-width:0;max-width:100%}.job-progress>.progress{flex:1 1 auto;min-width:20px}.progress-label{flex:0 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:.72em}.progress-label:empty{display:none}.card-body{padding:0 8px 8px;min-width:0;container-type:inline-size}.card[open]>.card-body{padding-top:7px}@keyframes card-layout-flash{0%{border-color:var(--vscode-focusBorder);box-shadow:0 0 0 1px var(--vscode-focusBorder)}100%{border-color:var(--vscode-panel-border);box-shadow:none}}.card.layout-flash{animation:card-layout-flash .9s ease-out both}.row{display:flex;justify-content:space-between;gap:8px}.name{font-weight:600;font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1 1 auto;min-width:0}.badge{font-size:.72em;padding:1px 5px;border-radius:8px;background:var(--vscode-badge-background);color:var(--vscode-badge-foreground)}.job-id{background:#4d4d4d;color:#fff;font-family:var(--vscode-editor-font-family);white-space:nowrap;cursor:copy;border-radius:0}.card-meta{min-width:0;white-space:normal;overflow-wrap:anywhere}.job-id:hover{outline:1px solid var(--vscode-focusBorder)}.job-id.copied{background:var(--cluster-watcher-green)}.job-id.ending{background:var(--vscode-editorError-foreground)}.dep-link{color:var(--vscode-textLink-foreground);text-decoration:none;font-family:var(--vscode-editor-font-family)}.dep-link:hover{text-decoration:underline}.card.flash{animation:card-layout-flash .9s ease-out both}.button.danger{background:var(--vscode-inputValidation-errorBackground,var(--vscode-editorError-foreground));color:var(--vscode-button-foreground)}.progress,.availability{height:6px;border-radius:4px;overflow:hidden}.progress{display:block;margin:6px 0 3px;background:color-mix(in srgb,var(--vscode-foreground) 18%,transparent)}.progress-fill,.available,.unavailable{display:block;height:100%}.progress-fill.running{background:#2563eb}.progress-fill.failed,.progress-fill.cancelled{background:#60a5fa}.pending,.unavailable{background:var(--vscode-editorError-foreground)}.completed{background:var(--cluster-watcher-green)}.other{background:var(--vscode-descriptionForeground)}.availability-cell{display:flex;align-items:center;gap:2px;white-space:nowrap}.availability-cell>.availability{display:flex;flex:0 0 34px;margin:0;cursor:help}.availability-count{font-variant-numeric:tabular-nums;white-space:nowrap}.available{background:var(--cluster-watcher-green)}.allocated-mine{display:block;height:100%;background:#2563eb}.times{display:grid;grid-template-columns:auto minmax(0,1fr);gap:2px 4px;margin-top:6px;font-size:.72em;min-width:0}.times dt{color:var(--vscode-descriptionForeground);white-space:nowrap}.times dd{margin:0;min-width:0;white-space:normal;text-align:right}.times dd.dependency-value{overflow-wrap:anywhere}.actions{display:flex;flex-wrap:nowrap;align-items:stretch;gap:clamp(1px,calc(4cqi - 4px),6px);margin-top:8px;margin-inline:clamp(-6px,calc(20cqi - 24px),0px);min-width:0}.actions>.hold-job{margin-left:auto}.actions>.end-job{margin-left:auto}.actions>.hold-job+.end-job{margin-left:0}.actions>.compact-action{box-sizing:border-box;flex:0 1 auto;min-width:0;max-width:100%;padding:clamp(2px,1.5cqi,4px) clamp(0px,calc(3cqi - 3px),5px);font-size:clamp(8px,calc(6px + 2cqi),10px);line-height:1.4;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;text-align:center}.action-icon{display:block;width:11px;height:11px}.button{display:inline-block;padding:4px 7px;background:var(--vscode-button-background,#0e639c);color:var(--vscode-button-foreground,#fff);text-decoration:none;border-radius:2px}.button.secondary{background:var(--vscode-button-secondaryBackground,#3a3d41);color:var(--vscode-button-secondaryForeground,#fff)}.error{color:var(--vscode-errorForeground);white-space:pre-wrap}.aggregate{opacity:.78}.welcome p{margin:8px 0}.command-line{white-space:pre-wrap;overflow-wrap:anywhere;padding:6px;background:var(--vscode-textCodeBlock-background);font-family:var(--vscode-editor-font-family);font-size:.85em}.welcome-detail{margin-top:12px}.welcome-detail>summary{cursor:pointer}
.card-summary-progress>.summary-archive-action{box-sizing:border-box;display:inline-flex;align-items:center;justify-content:center;flex:0 0 auto;padding:2px 3px;line-height:1.4}
.cluster-job-running{background:#2563eb}.cluster-job-pending{background:#dc2626}.cluster-job-depending{display:block;height:100%;background:#6b1026}.cluster-job-held{display:block;height:100%;background:#eab308}.cluster-job-failed-dependency{display:block;height:100%;background:#c4c4c4}
.cluster-job-track>button{appearance:none;box-sizing:border-box;display:block;align-self:stretch;flex:0 1 auto;height:auto;min-height:0;min-width:5px;margin:0;padding:0;border:0;border-radius:0;line-height:0;cursor:pointer}.cluster-job-track>button:hover,.cluster-job-track>button:focus-visible{box-shadow:inset 0 0 0 1px #fff}
.availability>[data-fast-tooltip]{box-sizing:border-box;flex:0 1 auto;min-width:5px;cursor:help;outline:none}.availability>[data-fast-tooltip]:hover,.availability>[data-fast-tooltip]:focus-visible{box-shadow:inset 0 0 0 1px #fff}
.job-card-grid,.partition-card-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,230px),1fr));align-items:start;column-gap:6px;row-gap:4px}.job-card-grid>.card,.partition-card-grid>.card{margin:0}
.job-group>.job-card-grid{margin-top:6px}
.job-partition-link,.job-cluster-link{border:0;padding:0;background:none;color:var(--vscode-textLink-foreground);font:inherit;cursor:pointer}.job-partition-link:hover,.job-cluster-link:hover{text-decoration:underline}.job-gpu-count{cursor:help}
.card-meta{display:flex;flex-wrap:wrap;align-items:baseline;column-gap:7px;row-gap:1px}.meta-field{position:relative;flex:0 0 auto;max-width:100%}.meta-field.same-line::before{content:attr(data-separator);position:absolute;left:-5px}.meta-cluster,.meta-partition{overflow-wrap:anywhere}.meta-cluster button,.meta-partition button{max-width:100%;overflow-wrap:anywhere;text-align:left}.meta-nodes,.meta-accelerators,.meta-cpus,.job-gpu-count{white-space:nowrap}
.time-row{grid-column:1/-1;display:flex;justify-content:space-between;gap:4px;min-width:0;white-space:nowrap}.time-row dt{flex:0 0 auto}.time-row dd{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;text-align:right}
.view-freshness{margin:8px 0 0}

.card[open] .name{white-space:normal;overflow-wrap:anywhere}
.progress-message{display:block;max-width:100%;font-size:.72em;line-height:1.25;white-space:normal;overflow-wrap:anywhere}
.cluster-warning{flex:0 0 auto;color:var(--vscode-editorWarning-foreground,#d9a400);font-size:13px;line-height:1;cursor:help}.cluster-collecting{margin-left:auto;color:var(--vscode-descriptionForeground);font-size:.78em;font-weight:400;white-space:nowrap}
.cluster-summary-with-bar{display:grid;grid-template-columns:minmax(0,var(--cluster-label-column,46px)) minmax(40px,1fr);column-gap:7px}.cluster-summary-with-warning{grid-template-columns:minmax(0,var(--cluster-label-column,46px)) minmax(40px,1fr) 13px}.cluster-summary-with-bar .cluster-job-track{width:100%;min-width:0;max-width:none;margin-left:0}.cluster-warning-stale{color:var(--vscode-editorError-foreground,#f14c4c);font-size:15px;font-weight:800;text-align:center}
.job-connection-warning{position:relative;z-index:11;flex:0 0 auto;margin-left:3px;color:var(--vscode-editorWarning-foreground,#d9a400);font-size:12px;line-height:1;cursor:help}
.dependency-icon{display:inline-block;margin-left:2px;font-family:system-ui,sans-serif;font-weight:700;cursor:help}.dependency-icon.waiting{font-weight:400}.dependency-icon.satisfied{color:var(--cluster-watcher-green)}.dependency-icon.failed{color:var(--vscode-errorForeground)}
.priority-context{display:flex;align-items:center;gap:5px;margin-top:6px;min-width:0}.priority-gauge{display:flex;align-items:center;flex:1 1 auto;min-width:54px;max-width:150px;cursor:help}.priority-track{position:relative;display:block;flex:1 1 auto;height:4px;border-radius:3px;background:linear-gradient(90deg,var(--vscode-editorError-foreground),var(--vscode-descriptionForeground) 50%,var(--cluster-watcher-green))}.priority-marker{position:absolute;top:-3px;width:2px;height:10px;transform:translateX(-1px);background:var(--vscode-foreground);box-shadow:0 0 0 1px var(--vscode-sideBar-background)}.priority-prominent{margin-top:5px}.priority-prominent .priority-track{height:6px}.priority-prominent .priority-marker{top:-3px;height:12px}.card[open] .card-summary-progress>.priority-prominent{display:none}.priority-help{color:var(--vscode-descriptionForeground);font-size:.8em;cursor:help}
.partition-card:focus-visible,.cluster-warning:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:2px}
.partition-card{padding:5px;container-type:inline-size}.partition-title{align-items:center;flex-wrap:wrap;gap:4px 7px}.partition-title>.name{flex:0 1 auto;margin-right:auto}.partition-title>.cluster-job-track{flex:1 1 70px;max-width:none;min-width:40px}.partition-waits{display:flex;margin-top:6px;min-width:0}.partition-waits>.launchability{margin-left:0;flex-wrap:wrap}.cluster-service-separator{border:0;border-top:1px solid color-mix(in srgb,var(--vscode-foreground) 35%,transparent);margin:7px 0}.partition-specs{display:block;margin-top:3px;font-size:.72em;white-space:normal;overflow-wrap:anywhere}.gpu-model,.vram-spec,.thread-spec{cursor:help}.partition-availability{display:flex;align-items:center;gap:0;margin-top:4px;font-size:.72em}.partition-availability>.availability-cell{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,max-content);column-gap:4px;flex:1 1 auto;min-width:0}.partition-availability .availability-cell>.availability{width:100%;min-width:0}.partition-availability .availability-count,.fair-share-title{box-sizing:border-box;width:min(var(--availability-count-width,14ch),60cqw);min-width:0;max-width:100%;white-space:normal;overflow-wrap:anywhere}.times dd>.availability-cell{justify-content:flex-end}
.direct-member-card .direct-unknown{display:block;height:100%;background:color-mix(in srgb,var(--vscode-foreground) 28%,transparent)}.direct-member-card .direct-run-count{flex:0 0 auto;white-space:nowrap;font-size:.72em}
@keyframes partition-jump-highlight{0%,55%{box-shadow:0 0 0 2px #2563eb}100%{box-shadow:none}}.partition-card.jump-highlight{animation:partition-jump-highlight 1.5s ease-out both}
.launchability{display:flex;align-items:end;gap:2px;margin-left:auto;min-width:0}.launch-shape{display:grid;grid-template-rows:7px 9px;justify-items:center;gap:1px}.launch-count{color:var(--vscode-descriptionForeground);font-size:7px;line-height:7px}.launch-block{box-sizing:border-box;display:flex;align-items:center;justify-content:center;width:9px;height:9px;border:1px solid color-mix(in srgb,var(--vscode-foreground) 24%,transparent);border-radius:2px;color:#fff;font-size:7px;font-weight:700;line-height:1;cursor:help}.launch-wait-0{background:#15803d}.launch-wait-1{background:#22c55e}.launch-wait-2{background:#eab308;color:#111}.launch-wait-3{background:#f97316}.launch-wait-4{background:#dc2626}.launch-blocked{background:#111}.launch-missing,.launch-pending{background:#777}.launch-unsupported{color:var(--vscode-descriptionForeground);background:repeating-linear-gradient(135deg,transparent 0 2px,color-mix(in srgb,var(--vscode-descriptionForeground) 25%,transparent) 2px 4px)}
.job-id:hover,.job-id:focus-visible{outline:none;box-shadow:inset 0 0 0 1px var(--vscode-focusBorder)}
button.button{border:0;font:inherit;cursor:pointer}
/* Keep every job action on one line; scale to the card rather than the viewport. */
.actions>.archive-action,.actions>.hold-job,.actions>.end-job{flex-shrink:0}
.actions>.archive-action{display:flex;align-items:center;justify-content:center}
.actions .action-icon{width:clamp(9px,7cqi,16px);height:clamp(9px,7cqi,16px)}
.actions>.button,.summary-archive-action{background:#365d91;color:#fff}
.actions>.button.secondary{background:#3a3d41;color:#fff}
.actions>.button.danger{background:#5a1d1d;color:#fff}
.actions>.button.hold-job{background:#a68b43;color:#111}
.actions>.button:focus-visible{outline:2px solid var(--vscode-focusBorder,#007fd4);outline-offset:-2px}
.service-summary{display:flex;flex-wrap:wrap;align-items:center;gap:4px;margin:3px 0 5px;min-width:0;white-space:nowrap;font-size:.78em}.service-heading{display:inline-flex;align-items:center;gap:4px;flex:0 0 auto;max-width:100%;min-width:0}.service-heading>strong{flex:1 1 auto;min-width:0;overflow:hidden;text-overflow:ellipsis}.service-url{box-sizing:border-box;display:block;flex:0 0 auto;max-width:100%;min-width:0;margin:0;padding:0;overflow:hidden;border:0;background:none;color:var(--vscode-textLink-foreground);font:inherit;text-decoration:underline;text-overflow:ellipsis;white-space:nowrap;cursor:pointer}.service-toggle{position:relative;box-sizing:border-box;flex:0 0 22px;width:22px;height:12px;margin:0;padding:0;border:0;border-radius:999px;background:var(--vscode-descriptionForeground);cursor:pointer}.service-toggle::after{content:'';position:absolute;top:2px;left:2px;width:8px;height:8px;border-radius:50%;background:var(--vscode-sideBar-background);transition:left .12s ease}.service-toggle.on{background:var(--cluster-watcher-green)}.service-toggle.on::after{left:12px}.service-toggle:disabled{cursor:wait;opacity:.65}.cluster-login-actions{display:flex;flex:0 1 auto;flex-wrap:wrap;justify-content:flex-end;gap:3px;margin-left:auto}.cluster-login-actions>.compact-action{box-sizing:border-box;max-width:100%;padding:2px 4px;font-size:.68em;line-height:1.3;white-space:normal;overflow-wrap:anywhere;text-align:left}
.tunnel-summary .service-heading{flex-shrink:1;align-items:flex-start}.tunnel-summary .service-heading>strong{white-space:normal;overflow:visible;text-overflow:clip;overflow-wrap:anywhere}
.service-setup-actions{display:flex;flex-wrap:wrap;gap:4px;margin:6px 0 8px}.service-setup-actions>.button{box-sizing:border-box;max-width:100%;padding:3px 5px;font-size:.78em;white-space:normal;text-align:left}
.cluster-footer-links{display:flex;align-items:center;gap:3px;margin:4px 0 0;white-space:nowrap;font-size:.7em}.cluster-footer-links button{flex:0 0 auto;margin:0;padding:0;border:0;background:none;color:var(--vscode-textLink-foreground);font:inherit;text-align:left;text-decoration:none;cursor:pointer}.cluster-footer-links button:hover{text-decoration:underline}.footer-divider{color:var(--vscode-descriptionForeground)}
.partition-fair-share{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,max-content);align-items:center;column-gap:4px;margin-top:5px;font-size:.72em}.fair-share-title,.partition-availability .availability-count{color:var(--vscode-descriptionForeground)}.fair-share-bars{display:grid;min-width:0;gap:4px}.fair-share-row{min-width:0}.fair-share-track{box-sizing:border-box;position:relative;display:block;width:100%;height:6px;overflow:visible;border-radius:4px;background:linear-gradient(90deg,var(--vscode-editorError-foreground),var(--vscode-descriptionForeground) 50%,var(--cluster-watcher-green))}.fair-share-marker{position:absolute;top:-3px;width:2px;height:12px;transform:translateX(-1px);background:var(--vscode-foreground);box-shadow:0 0 0 1px var(--vscode-sideBar-background);cursor:help}.fair-share-marker::before{content:'';position:absolute;inset:-2px -3px}.fair-share-marker:hover{outline:1px solid var(--vscode-focusBorder)}.fair-share-track.unavailable{background:color-mix(in srgb,var(--vscode-foreground) 10%,transparent)}
.cluster-group+.cluster-group{border-top:1px solid color-mix(in srgb,var(--vscode-foreground) 35%,transparent);padding-top:4px}

.sessions-dialog{box-sizing:border-box;width:calc(100vw - 16px);max-width:none;inset:50% auto auto 50%;transform:translate(-50%,-50%);margin:0;height:fit-content;min-height:0;max-height:calc(100vh - 8px);overflow:auto;padding:4px 8px;border:1px solid var(--vscode-panel-border);border-left:6px solid #000;border-right:6px solid #000;border-radius:6px;background:var(--vscode-editorWidget-background,var(--vscode-sideBar-background));color:var(--vscode-descriptionForeground);font-size:.82em;box-shadow:0 8px 28px #0008}html:has(.sessions-dialog[open]){overflow:hidden}.sessions-dialog::backdrop{background:#0009}.sessions-dialog-header{display:flex;align-items:center;gap:8px;margin-bottom:4px}.sessions-dialog h2{margin:0;font-size:1em}.sessions-dialog-close{padding:0 2px;border:0;background:none;color:inherit;font:inherit;font-size:1.6em;cursor:pointer}.sessions-dialog-text{margin:0;padding:6px 0;border-top:1px solid color-mix(in srgb,var(--vscode-foreground) 35%,transparent);white-space:pre-wrap;overflow-wrap:anywhere;word-break:break-all;user-select:text;font:inherit;line-height:1.5}.sessions-dialog-text:last-of-type{padding-bottom:0}
.storage-explorer{overflow-wrap:anywhere}.storage-explorer button{font:inherit;color:var(--vscode-button-secondaryForeground);background:var(--vscode-button-secondaryBackground);border:0;padding:3px 6px;cursor:pointer}.storage-explorer button:disabled{opacity:.55;cursor:default}.storage-explorer table{width:100%;border-collapse:collapse}.storage-explorer th,.storage-explorer td{padding:3px 0;border-bottom:1px solid var(--vscode-panel-border);text-align:left}.storage-explorer th:last-child,.storage-explorer td:last-child{text-align:right}.storage-explorer td button{background:none;color:var(--vscode-textLink-foreground);text-align:left;overflow-wrap:anywhere}.storage-explorer meter{width:4ch;margin-left:3px}
</style></head><body>${body}${freshnessView(freshness.updatedAt)}<script nonce="${nonce}">
(() => {
  const api = acquireVsCodeApi();
  const savedViewport = api.getState() || {};
  ${clusterLabelColumnWidth.toString()}
  const alignClusterJobBars = () => {
    const row = document.querySelector('.cluster-summary-with-bar');
    if (!row) return;
    const canvas = document.createElement('canvas');
    const context = canvas.getContext('2d');
    const widths = [...document.querySelectorAll('.cluster-summary-name')].map((name) => {
      if (!context) return name.scrollWidth;
      context.font = getComputedStyle(name).font;
      return context.measureText(name.textContent || '').width;
    });
    const hasWarning = Boolean(document.querySelector('.cluster-summary-with-warning'));
    const width = clusterLabelColumnWidth(widths, row.getBoundingClientRect().width, hasWarning);
    document.documentElement.style.setProperty('--cluster-label-column', width + 'px');
  };
  alignClusterJobBars();
  window.addEventListener('resize', alignClusterJobBars);
  const openStorageDialog = ${inlineStorage ? `(${bindStorageDialog.toString()})(api, ${mountStorageExplorer.toString()})` : "null"};
  const sessionsDialog = document.querySelector('.sessions-dialog');
  if (sessionsDialog) {
    const saveDialogState = (open) => {
      api.setState({ ...(api.getState() || {}), sessionsOpen: open });
      api.postMessage({ type: 'sessionsDialog', open });
    };
    document.querySelector('[data-open-sessions]')?.addEventListener('click', () => {
      sessionsDialog.showModal();
      saveDialogState(true);
    });
    document.querySelector('[data-close-sessions]')?.addEventListener('click', () => sessionsDialog.close());
    sessionsDialog.addEventListener('close', () => saveDialogState(false));
    if (savedViewport.sessionsOpen) {
      sessionsDialog.showModal();
      api.postMessage({ type: 'sessionsDialog', open: true });
    }
  }
  const savedScrollY = Number(savedViewport.scrollY) || 0;
  const statusAnchor = document.querySelector('[data-scroll-anchor="configure-clusters"]');
  let restoringScroll = true;
  const visibleJobCards = () => [...document.querySelectorAll('[data-job-ref]')]
    .filter((card) => card.getClientRects().length);
  const rememberScroll = (excludedCard) => {
    const jobAnchor = visibleJobCards()
      .filter((card) => card !== excludedCard)
      .map((card) => ({ card, top: card.getBoundingClientRect().top }))
      .sort((left, right) => Math.abs(left.top) - Math.abs(right.top))[0];
    api.setState({
      ...(api.getState() || {}), scrollY: window.scrollY,
      anchorRef: jobAnchor?.card.dataset.jobRef,
      anchorKey: statusAnchor?.dataset.scrollAnchor,
      anchorTop: jobAnchor?.top ?? statusAnchor?.getBoundingClientRect().top,
    });
  };
  const restoreScroll = () => {
    const anchor = statusAnchor?.dataset.scrollAnchor === savedViewport.anchorKey
      ? statusAnchor
      : visibleJobCards().find((card) => card.dataset.jobRef === savedViewport.anchorRef);
    const anchorTop = Number(savedViewport.anchorTop);
    if (anchor && Number.isFinite(anchorTop)) {
      window.scrollBy(0, anchor.getBoundingClientRect().top - anchorTop);
    } else {
      window.scrollTo(0, savedScrollY);
    }
  };
  // A replaced webview document may settle over more than one layout frame.
  requestAnimationFrame(() => {
    restoreScroll();
    requestAnimationFrame(() => { restoreScroll(); restoringScroll = false; });
  });
  window.addEventListener('load', () => {
    restoringScroll = true;
    restoreScroll();
    requestAnimationFrame(() => {
      restoreScroll();
      requestAnimationFrame(() => {
        restoreScroll();
        restoringScroll = false;
        api.postMessage({ type: 'ready' });
      });
    });
  }, { once: true });
  let scrollFrame;
  window.addEventListener('scroll', () => {
    if (restoringScroll || scrollFrame) return;
    scrollFrame = requestAnimationFrame(() => { scrollFrame = undefined; rememberScroll(); });
  }, { passive: true });
  ${installFastTooltips.toString()}
  installFastTooltips(document);
  // Shared with the extension so the page keeps times current between refreshes.
  ${formatDuration.toString()}
  const DEFAULT_WAIT_THRESHOLDS_MINUTES = ${JSON.stringify(DEFAULT_WAIT_THRESHOLDS_MINUTES)};
  ${waitColorIndex.toString()}
  const dateFormat = ${JSON.stringify(dateFormat).replace(/</g, "\\u003c")};
  ${localTime.toString()}
  ${metadataSameLine.toString()}
  ${isFailureGroup.toString()}
  ${progressView.toString()}
  const tick = () => {
    const now = Date.now();
    document.querySelectorAll('.cluster-warning-recent[data-warning-since]').forEach((target) => {
      if (now - Number(target.dataset.warningSince) <= 3 * 60 * 1000) return;
      target.classList.replace('cluster-warning-recent', 'cluster-warning-stale');
      target.textContent = '!';
      target.dataset.fastTooltip = target.dataset.staleTooltip;
      target.setAttribute('aria-label', target.dataset.staleTooltip);
    });
    document.querySelectorAll('[data-progress]').forEach((element) => {
      const view = progressView(JSON.parse(element.dataset.progress), now);
      element.querySelector('.progress-fill').style.width = view.percent + '%';
      const label = element.querySelector('.progress-label');
      label.textContent = view.label;
      label.title = view.label;
    });
    document.querySelectorAll('[data-wait]').forEach((target) => {
      const [seconds, asOf, label] = JSON.parse(target.dataset.wait);
      target.dataset.fastTooltip = label + ': ' + formatDuration(Math.max(0, seconds - (now - asOf) / 1000));
    });
    document.querySelectorAll('[data-launch-wait]').forEach((target) => {
      const [seconds, asOf, label, thresholds] = JSON.parse(target.dataset.launchWait);
      const remaining = Math.max(0, seconds - (now - asOf) / 1000);
      target.className = target.className.replace(/launch-wait-d/g, 'launch-wait-' + waitColorIndex(remaining, thresholds));
      target.dataset.fastTooltip = label + ': ' + formatDuration(remaining) + ' estimated wait';
      target.setAttribute('aria-label', target.dataset.fastTooltip);
    });
  };
  setInterval(tick, 5000);
  const metadataRows = [...document.querySelectorAll('.card-meta')];
  const updateMetadataSeparators = (meta) => {
    const fields = [...meta.querySelectorAll('.meta-field')];
    fields.slice(1).forEach((field, index) => {
      field.classList.toggle('same-line', metadataSameLine(fields[index].getBoundingClientRect(), field.getBoundingClientRect()));
    });
  };
  metadataRows.forEach(updateMetadataSeparators);
  if (typeof ResizeObserver !== 'undefined') {
    const metadataObserver = new ResizeObserver((entries) => entries.forEach((entry) => updateMetadataSeparators(entry.target)));
    metadataRows.forEach((meta) => metadataObserver.observe(meta));
  }
  window.addEventListener('resize', () => metadataRows.forEach(updateMetadataSeparators));
  const partitionHighlightTimers = new WeakMap();
  let highlightedGroupCards = [];
  let groupHighlightTimer;
  // A not-modified check still prompts an immediate local progress update.
  window.addEventListener('message', (event) => {
    if (event.data?.type === 'checked') tick();
    if (event.data?.type === 'jumpPartition') {
      const { cluster, partition } = event.data;
      const group = [...document.querySelectorAll('details.cluster-group[data-disclosure-key]')]
        .find((details) => details.dataset.disclosureKey === 'cluster:' + cluster);
      if (!group) { api.postMessage({ type: 'missingPartition', cluster, partition }); return; }
      if (!partition) { group.scrollIntoView({ behavior: 'smooth', block: 'start' }); return; }
      if (!group.open) { group.open = true; remember(group); }
      const card = group && [...group.querySelectorAll('.partition-card[data-partition]')]
        .find((item) => item.dataset.partition === partition);
      if (!card) { api.postMessage({ type: 'missingPartition', cluster, partition }); return; }
      card.scrollIntoView({ behavior: 'smooth', block: 'start' });
      clearTimeout(partitionHighlightTimers.get(card));
      card.classList.remove('jump-highlight');
      void card.offsetWidth;
      card.classList.add('jump-highlight');
      partitionHighlightTimers.set(card, setTimeout(() => card.classList.remove('jump-highlight'), 1500));
      return;
    }
    if (event.data?.type !== 'jumpGroup') return;
    const { group, cluster, partition } = event.data;
    const target = [...document.querySelectorAll('details.job-group[data-disclosure-key]')]
      .find((details) => details.dataset.disclosureKey === 'group:active:' + group);
    if (!target) { api.postMessage({ type: 'missingGroup', group, cluster, partition }); return; }
    const clusterCards = [...target.querySelectorAll('details.card[data-job-ref]')]
      .filter((card) => card.dataset.jobRef.startsWith(cluster + '/')
        && (!partition || String(card.dataset.jobPartition || '').split(',')
          .some((name) => name.trim().replace(/\\*$/, '') === partition)));
    if (!clusterCards.length) { api.postMessage({ type: 'missingGroup', group, cluster, partition }); return; }
    if (!target.open) { target.open = true; remember(target); }
    clearTimeout(groupHighlightTimer);
    highlightedGroupCards.forEach((card) => card.classList.remove('flash'));
    highlightedGroupCards = clusterCards;
    // Flush once so repeated clicks restart the same blue outline immediately.
    void target.offsetWidth;
    clusterCards.forEach((card) => card.classList.add('flash'));
    groupHighlightTimer = setTimeout(() => {
      clusterCards.forEach((card) => card.classList.remove('flash'));
      highlightedGroupCards = [];
    }, 950);
    clusterCards[0].scrollIntoView({ behavior: 'smooth', block: 'start' });
  });
  document.addEventListener('click', (event) => {
    const button = event.target.closest('[data-command]');
    if (!button) return;
    event.preventDefault();
    if (button.closest('summary')) event.stopPropagation();
    const movesJob = ['clusterWatcher.archiveJob', 'clusterWatcher.restoreJob'].includes(button.dataset.command);
    rememberScroll(movesJob ? button.closest('[data-job-ref]') : undefined);
    let args = [];
    try { args = JSON.parse(button.dataset.args || '[]'); } catch (_error) { args = []; }
    if (openStorageDialog && button.dataset.command === 'clusterWatcher.storageAnalysis') openStorageDialog(args[0]);
    else api.postMessage({ type: 'command', command: button.dataset.command, args });
  });
  const remember = (details) => api.postMessage({ type: 'disclosure', key: details.dataset.disclosureKey, open: details.open });
  document.querySelectorAll('details[data-disclosure-key]').forEach((details) => {
    details.addEventListener('toggle', () => {
      remember(details);
      if (!details.classList.contains('card')) return;
      const meta = details.querySelector('.card-meta');
      if (meta && details.open) requestAnimationFrame(() => updateMetadataSeparators(meta));
      details.classList.remove('layout-flash');
      void details.offsetWidth;
      details.classList.add('layout-flash');
      setTimeout(() => details.classList.remove('layout-flash'), 950);
    });
  });
  // Copy a job ID from the expanded card's summary without toggling the card.
  const copy = (event, badge) => {
    event.preventDefault();
    event.stopPropagation();
    api.postMessage({ type: 'copy', text: badge.dataset.copy });
    badge.classList.add('copied');
    setTimeout(() => badge.classList.remove('copied'), 900);
  };
  document.querySelectorAll('[data-copy]').forEach((badge) => {
    badge.addEventListener('click', (event) => copy(event, badge));
    badge.addEventListener('keydown', (event) => { if (event.key === 'Enter' || event.key === ' ') copy(event, badge); });
  });
  // Reveal the card a dependency link points at, opening every enclosing group.
  document.querySelectorAll('[data-jump]').forEach((link) => {
    link.addEventListener('click', (event) => {
      event.preventDefault();
      event.stopPropagation();
      const target = link.dataset.jump;
      const cards = [...document.querySelectorAll('details.card[data-job-ref]')];
      const card = cards.find((candidate) => candidate.dataset.jobRef === target)
        || cards.find((candidate) => candidate.dataset.jobRef.startsWith(target + '_'));
      if (!card) {
        api.postMessage({ type: 'missingJob', ref: target });
        return;
      }
      for (let node = card; node; node = node.parentElement?.closest('details')) {
        if (!node.open) { node.open = true; remember(node); }
      }
      card.scrollIntoView({ behavior: 'smooth', block: 'center' });
      card.classList.add('flash');
      setTimeout(() => card.classList.remove('flash'), 950);
    });
  });
})();
<\/script></body></html>`;
      }
      function openAttribute(disclosures, key, defaultOpen) {
        const remembered = disclosures && Object.prototype.hasOwnProperty.call(disclosures, key) ? disclosures[key] : defaultOpen;
        return remembered ? " open" : "";
      }
      function renderMessage(title, message, action = "", freshness = {}) {
        return document2(title, `<p class="error">${escapeHtml(message)}</p>${action}`, freshness);
      }
      function serviceSummary(service = {}) {
        const state = String(service.state || "offline").toLowerCase();
        const serviceOn = ["running", "attached", "starting", "authenticating", "stopping"].includes(state);
        const serviceTransitioning = ["starting", "authenticating", "stopping"].includes(state);
        const toggleText = serviceOn ? "Stop local server" : "Start local server";
        const toggle = `<button class="service-toggle ${serviceOn ? "on" : "off"}" ${commandButtonAttributes(serviceOn ? "clusterWatcher.stopService" : "clusterWatcher.startService")} aria-pressed="${serviceOn}" aria-label="${toggleText}" data-fast-tooltip="${toggleText}"${serviceTransitioning ? " disabled" : ""}></button>`;
        const tunnels = Array.isArray(service.tunnels) ? service.tunnels : [];
        const selected = service.activeTunnel || service.connectingTunnel;
        const selectedProfile = tunnels.find((profile) => profile.name === selected);
        const serviceDetails = [
          selected ? `tunnel to ${selectedProfile?.host || selected}` : "local server",
          `Process: ${service.pid ?? "unavailable"}`,
          `Started: ${service.startedAt ? localTime(service.startedAt, true) : "unavailable"}`
        ].join("\n");
        const serviceDetailsAttribute = escapeHtml(serviceDetails).replace(/\n/g, "&#10;");
        const linkedUrl = service.url && ["running", "attached"].includes(state) ? `<button class="service-url" ${commandButtonAttributes("clusterWatcher.openDashboard")} aria-label="${escapeHtml(`${service.url}. `)}${serviceDetailsAttribute}" data-fast-tooltip="${serviceDetailsAttribute}">${escapeHtml(service.url)}</button>` : "";
        const tunnelRows = tunnels.filter((profile) => !selected || profile.name === selected).map((profile) => {
          const active = profile.name === selected;
          const host = profile.host || profile.name;
          const label = active ? `Disconnect tunnel to ${host}` : `Tunnel to ${host}`;
          const button = `<button class="service-toggle ${active ? "on" : "off"}" ${commandButtonAttributes("clusterWatcher.toggleTunnel", [profile.name])} aria-pressed="${active}" aria-label="${escapeHtml(label)}" data-fast-tooltip="${escapeHtml(label)}"${service.connectingTunnel ? " disabled" : ""}></button>`;
          const url = active && service.activeTunnel ? linkedUrl : "";
          return `<div class="service-summary tunnel-summary"><span class="service-heading">${button}${url ? "" : `<strong>tunnel to ${escapeHtml(host)}</strong>`}</span>${url}</div>`;
        }).join("");
        return `${selected ? "" : `<div class="service-summary"><span class="service-heading">${toggle}${linkedUrl ? "" : "<strong>local server</strong>"}</span>${linkedUrl}</div>`}${tunnelRows}`;
      }
      function withoutSshUsernames(message) {
        return String(message || "").replace(/\b[A-Za-z0-9_.-]+@(?=[A-Za-z0-9_.-]+)/g, "");
      }
      function serverNotices(server = {}) {
        const service = server.service || {};
        const activity = service.activity ? `<p class="muted">${escapeHtml(withoutSshUsernames(service.activity))}</p>` : "";
        const error = service.error ? `<p class="error">${escapeHtml(withoutSshUsernames(service.error))}</p>` : "";
        const sessionsError = server.sessionsError ? `<p class="error">Could not inspect SSH sessions: ${escapeHtml(withoutSshUsernames(server.sessionsError))}</p>` : "";
        const refreshError = server.refreshError ? `<p class="muted service-refresh-warning" role="status">Status check timed out; showing the last update.</p>` : "";
        return activity + error + sessionsError + refreshError;
      }
      function renderLoading(title, freshness = {}, connecting = false, server = {}) {
        const subject = title === "My Jobs" ? "jobs" : "cluster status";
        const message = connecting ? `Connecting to the local Cluster Watcher service to load ${subject}\u2026` : `Cluster Watcher is running. Loading ${subject}\u2026`;
        const controls = title === "Cluster Status" ? serverNotices(server) : "";
        const isStatus = title === "Cluster Status";
        const footer = isStatus ? clusterFooter(server.service, server.sessions, freshness.updatedAt) : "";
        return document2(title, `${controls}<p class="muted" role="status">${message}</p>${footer}`, isStatus ? {} : freshness);
      }
      function renderJobsApiDisabled(title, command, freshness = {}) {
        const body = `<div class="welcome"><p>The Cluster Watcher service is running, but it was started without <code>--jobs-api</code>, so your jobs cannot be shown. Cluster Status still works.</p><p>Stop that service (Ctrl-C in its terminal), then start it with:</p><pre class="command-line">${escapeHtml(command)}</pre><p class="actions"><a class="button" role="button" ${commandAttributes("clusterWatcher.copyServiceCommand")}>Copy restart command</a><a class="button secondary" role="button" ${commandAttributes("clusterWatcher.refresh")}>Retry</a></p><p class="muted">Or close it and use the <b>Cluster Status</b> toggle, which starts the service with the jobs API enabled.</p></div>`;
        return document2(title, body, freshness);
      }
      function renderWelcome(title, detail, freshness = {}, server = {}) {
        const controls = title === "Cluster Status" ? serverNotices(server) : "";
        const body = `${controls}<div class="welcome">` + (detail ? `<details class="welcome-detail"><summary class="muted">Connection details</summary><p class="error">${escapeHtml(detail)}</p></details>` : "") + `</div>${title === "Cluster Status" ? clusterFooter(server.service, server.sessions, freshness.updatedAt) : ""}`;
        return document2(title, body, title === "Cluster Status" ? {} : freshness);
      }
      function parseDependency(value) {
        const text = String(value ?? "").trim();
        if (!text || ["(null)", "NULL", "None", "N/A"].includes(text)) return [];
        return text.split(/[,?]/).map((clause) => clause.trim()).filter(Boolean).map((clause) => {
          const match = /^([A-Za-z_]+)(?::([^()]*))?(?:\(([^)]*)\))?$/.exec(clause);
          if (!match) return null;
          const ids = (match[2] || "").split(":").map((part) => part.replace(/\+\d+$/, "")).filter((part) => /^\d+(?:_(?:\d+|\*))?$/.test(part)).map((part) => part.replace(/_\*$/, ""));
          return { type: match[1], ids, status: match[3] || "" };
        }).filter(Boolean);
      }
      function referencedDependencyJob(owner, id, jobs) {
        const target = `${owner.cluster}/${id}`;
        return jobs.find((candidate) => jobRef(candidate) === target) || jobs.find((candidate) => jobRef(candidate).startsWith(target + "_"));
      }
      function dependencyStatus(owner, clause, id, jobs = []) {
        const annotation = String(clause.status || "").trim().toLowerCase();
        if (["failed", "invalid", "never satisfied"].includes(annotation)) return "failed";
        if (["satisfied", "fulfilled", "complete", "completed", "success"].includes(annotation)) return "satisfied";
        if (annotation) return "waiting";
        const referenced = referencedDependencyJob(owner, id, jobs);
        if (referenced) {
          const group = stateGroup(referenced.state);
          const terminal = ["COMPLETED", "FAILED_EARLY", "FAILED_TIMEOUT", "CANCELLED"].includes(group);
          const type = String(clause.type || "").toLowerCase();
          if (type === "afterany" && terminal) return "satisfied";
          if (type === "after" && (group === "RUNNING" || terminal)) return "satisfied";
          if (["afterok", "aftercorr"].includes(type)) {
            if (group === "COMPLETED") return "satisfied";
            if (terminal) return "failed";
          }
          if (type === "afternotok") {
            if (group === "COMPLETED") return "failed";
            if (terminal) return "satisfied";
          }
        }
        return hasFailedDependency(owner) ? "failed" : "waiting";
      }
      function dependencyJobLink(owner, id) {
        return `<a class="dep-link" href="#" data-jump="${escapeHtml(`${owner.cluster}/${id}`)}" title="Show job ${escapeHtml(id)}">${escapeHtml(id)}</a>`;
      }
      function dependencyStatusDescription(status, clause, id) {
        const annotation = String(clause.status || "").trim();
        const annotatedStatus = annotation ? annotation[0].toUpperCase() + annotation.slice(1) : "";
        const type = String(clause.type || "dependency");
        if (status === "satisfied") return `${annotatedStatus || "Satisfied"}: job ${id} satisfied ${type}`;
        if (status === "failed") return `${annotatedStatus || "Failed"}: job ${id} cannot satisfy ${type}`;
        return `${annotatedStatus || "Waiting"}: waiting for job ${id} to satisfy ${type}`;
      }
      function dependencyLink(owner, clause, id, jobs = []) {
        const status = dependencyStatus(owner, clause, id, jobs);
        const icons = { waiting: "\u23F3", satisfied: "\u2713", failed: "\u2715\uFE0E" };
        const description = dependencyStatusDescription(status, clause, id);
        return `${dependencyJobLink(owner, id)} <span class="dependency-icon ${status}" role="img" aria-label="${escapeHtml(description)}" data-fast-tooltip="${escapeHtml(description)}">${icons[status]}</span>`;
      }
      function dependencyLinks(job, jobs = []) {
        const clauses = parseDependency(job.dependency);
        if (!clauses.length) return "";
        const rendered = clauses.map((clause) => {
          const links = clause.ids.map((id) => dependencyLink(job, clause, id, jobs)).join(", ");
          return `${escapeHtml(clause.type)}${links ? ` ${links}` : ""}`;
        }).join("<br>");
        return `<dt>Depends on</dt><dd class="dependency-value">${rendered}</dd>`;
      }
      function jobRef(job) {
        return `${job.cluster}/${job.job_id || job.id || ""}`;
      }
      function jobCard(job, archived, disclosures, cancelling = /* @__PURE__ */ new Set(), asOf = Date.now(), jobs = [], priorityJobs = jobs) {
        const identifier = String(job.job_id || job.id || "unknown");
        const name = String(job.name || identifier);
        const hoverText = [job.cluster, identifier, name].filter(Boolean).join(" ");
        const warningText = job.refresh_error && !archived ? `Cluster connection issue.
Latest update: ${job.last_success_at ? timeThenDate(job.last_success_at) : "unavailable"}
${job.refresh_error}` : "";
        const warning = warningText ? `<span class="job-connection-warning fast-hover" role="img" aria-label="${escapeHtml(warningText)}" data-fast-tooltip="${escapeHtml(warningText)}">\u26A0</span>` : "";
        const nodes = Number(job.node_count) || (job.nodes || []).length;
        const totalGpus = Number(job.gpu_total ?? (stateGroup(job.state) === "RUNNING" || stateGroup(job.state) === "PENDING" ? (Number(job.gpus) || 0) * Math.max(1, nodes) : job.gpus)) || 0;
        const modelEntries = Array.isArray(job.gpu_models) ? job.gpu_models : [];
        const device = job.accelerator_type === "apu" ? "APU" : job.accelerator_type === "mixed" ? "GPU/APU" : "GPU";
        const modelsKnown = totalGpus > 0 && modelEntries.length && modelEntries.every((entry) => Number(entry.count) > 0) && modelEntries.reduce((sum, entry) => sum + Number(entry.count), 0) === totalGpus;
        const models = modelsKnown ? modelEntries.map((entry) => `${entry.name}${modelEntries.length > 1 ? `: ${entry.count}` : ""}`).join("\n") : totalGpus ? `${device} model unavailable` : `No ${device}s requested`;
        const gpuLabel = `<span class="job-gpu-count" data-fast-tooltip="${escapeHtml(models)}" aria-label="${escapeHtml(`${totalGpus} ${device}; ${models}`)}">${totalGpus} ${device}</span>`;
        const archiveCommand = archived ? "clusterWatcher.restoreJob" : "clusterWatcher.archiveJob";
        const key = jobKey(job);
        const quickArchive = !archived && !["RUNNING", "PENDING", "DEPENDING", "HELD"].includes(jobGroup(job));
        const archiveAction = archived ? `<a class="button compact-action" role="button" ${commandAttributes(archiveCommand, [key])} title="Restore job">Restore</a>` : `<a class="button compact-action archive-action${quickArchive ? " summary-archive-action" : ""}" role="button" ${commandAttributes(archiveCommand, [key])} title="Archive job" aria-label="Archive job">${archiveIcon()}</a>`;
        const actions = quickArchive ? [] : [archiveAction];
        if (!isQueuedGroup(jobGroup(job))) {
          const logs = ["condor", "direct"].includes(job.scheduler) ? job.log_paths_available : null;
          if (!logs || logs.err) {
            actions.push(
              `<button class="button secondary compact-action" ${commandButtonAttributes("clusterWatcher.openLog", [job.cluster, identifier, "err"])} title="Open .err log" aria-label="Open .err log">.err</button>`
            );
          }
          if (!logs || logs.out) actions.push(`<button class="button secondary compact-action" ${commandButtonAttributes("clusterWatcher.openLog", [job.cluster, identifier, "out"])} title="Open .out log" aria-label="Open .out log">.out</button>`);
        }
        if (job.scheduler === "slurm" || job.scheduler == null || job.script_available) actions.push(`<button class="button secondary compact-action" ${commandButtonAttributes("clusterWatcher.openScript", [job.cluster, identifier])} title="${job.scheduler === "condor" ? "Open current HTCondor submit file; it may have changed since submission" : job.scheduler === "direct" ? "Open current direct SSH script; it may have changed since submission" : "Open the Slurm batch script this job ran"}" aria-label="${job.scheduler === "condor" ? "Open submit file" : "Open batch script"}">script</button>`);
        const ending = cancelling.has(jobRef(job));
        if (!archived && ["slurm", "condor", void 0, null].includes(job.scheduler) && ["RUNNING", "PENDING", "DEPENDING"].includes(jobGroup(job)) && !ending && !job.refresh_error) {
          const running = jobGroup(job) === "RUNNING";
          const explanation = running ? "Stop and hold: stops current execution; unsaved progress is lost. Release schedules another attempt." : "Hold: prevent this job from starting until released; dependencies remain in place.";
          actions.push(`<button class="button compact-action hold-job" ${commandButtonAttributes("clusterWatcher.holdJob", [job.cluster, identifier, job.name || identifier, running])} title="${explanation}" aria-label="Hold job">Hold</button>`);
        }
        if (job.scheduler !== "direct" && ["RUNNING", "PENDING"].includes(stateGroup(job.state)) && !ending && !job.refresh_error) {
          actions.push(`<a class="button danger compact-action end-job" role="button" ${commandAttributes("clusterWatcher.cancelJob", [job.cluster, identifier, job.name || identifier])} title="End job" aria-label="End job">End</a>`);
        }
        const disclosureKey = `card:${archived ? "archive" : "active"}:${key}`;
        const partition = String(job.partition || "");
        const partitionLabel = partition ? `<button class="job-partition-link" ${commandButtonAttributes("clusterWatcher.showPartition", [job.cluster, partition])} aria-label="Show ${escapeHtml(partition)} in Cluster Status">${escapeHtml(partition)}</button>` : "no partition";
        const clusterLabel = `<button class="job-cluster-link" ${commandButtonAttributes("clusterWatcher.showCluster", [job.cluster])} aria-label="Show ${escapeHtml(job.cluster)} in Cluster Status">${escapeHtml(job.cluster)}</button>`;
        const idBadge = `<span class="badge job-id${ending ? " ending" : ""}" role="button" tabindex="0" data-copy="${escapeHtml(identifier)}" title="${escapeHtml(identifier)}${ending ? " \xB7 ending" : ""} \u2014 click to copy">${escapeHtml(identifier)}</span>`;
        const metadata = [
          idBadge,
          `<span class="meta-field meta-cluster">${clusterLabel}</span>`,
          `<span class="meta-field meta-partition" data-separator="/">${partitionLabel}</span>`,
          `<span class="meta-field meta-nodes" data-separator="\xB7">${nodes} node</span>`,
          `<span class="meta-field meta-accelerators" data-separator="\xB7">${gpuLabel}</span>`,
          `<span class="meta-field meta-cpus" data-separator="\xB7">${Number(job.cpus) || 0} CPU</span>`
        ].join("");
        const priority = !archived && !["condor", "direct"].includes(job.scheduler) && jobGroup(job) === "PENDING" ? jobPriorityGauge(job, priorityJobs) : "";
        const noEstimatePriority = priority && progressSpec(job, asOf).expected == null && pendingExplanation(job) === "no estimate available" ? jobPriorityGauge(job, priorityJobs, true) : "";
        const expandedPriority = priority;
        return `<details class="card" data-disclosure-key="${escapeHtml(disclosureKey)}" data-job-ref="${escapeHtml(jobRef(job))}" data-job-partition="${escapeHtml(job.partition || "")}"${openAttribute(disclosures, disclosureKey, false)}><summary><span class="card-summary-title" data-full-name="${escapeHtml(hoverText)}"><span class="name">${escapeHtml(name)}</span>${warning}</span><span class="card-summary-progress">${quickArchive ? archiveAction : ""}${jobProgress(job, asOf, Date.now(), noEstimatePriority)}</span></summary><div class="card-body"><div class="muted card-meta">${metadata}</div>${expandedPriority}<dl class="times">${lifecycleRows(job, asOf)}${dependencyLinks(job, jobs)}</dl><div class="actions">${actions.join("")}</div></div></details>`;
      }
      function renderJobs(payload, disclosures = {}, cancelling = /* @__PURE__ */ new Set(), freshness = {}) {
        const asOf = Date.parse(payload.generated_at || "") || Date.now();
        const ranks = new Map(["RUNNING", "PENDING", "DEPENDING", "HELD", "FAILED_DEPENDENCY", "COMPLETED", "FAILED_EARLY", "FAILED_TIMEOUT", "CANCELLED", "OTHER"].map((name, index) => [name, index]));
        const jobs = [...payload.jobs || []].sort((left, right) => {
          const leftGroup = jobGroup(left);
          const groupDifference = ranks.get(leftGroup) - ranks.get(jobGroup(right));
          if (groupDifference) return groupDifference;
          {
            const clusterDifference = String(left.cluster || "").localeCompare(String(right.cluster || ""), void 0, { sensitivity: "base", numeric: true });
            if (clusterDifference) return clusterDifference;
            const partitionDifference = String(left.partition || "").localeCompare(String(right.partition || ""), void 0, { sensitivity: "base", numeric: true });
            if (partitionDifference) return partitionDifference;
          }
          return String(right.submit_at || right.submit_time || "").localeCompare(String(left.submit_at || left.submit_time || "")) || jobKey(left).localeCompare(jobKey(right));
        });
        const labels = { RUNNING: "Running", PENDING: "Pending", DEPENDING: "Depending", HELD: "Held Jobs", FAILED_DEPENDENCY: "Failed Dependency", COMPLETED: "Completed", FAILED_EARLY: "Failed (Early)", FAILED_TIMEOUT: "Failed (Timeout)", CANCELLED: "Cancelled", OTHER: "Other" };
        const archived = payload.archived_jobs || [];
        const knownJobs = [...jobs, ...archived];
        const rows = [];
        for (const group of ranks.keys()) {
          const grouped = jobs.filter((job) => jobGroup(job) === group);
          if (grouped.length) {
            const cards = grouped.map((job) => jobCard(job, false, disclosures, cancelling, asOf, knownJobs, jobs)).join("");
            rows.push(`<details class="job-group" data-disclosure-key="group:active:${group}"${openAttribute(disclosures, `group:active:${group}`, true)}><summary>${labels[group]} (${grouped.length})</summary><div class="job-card-grid">${cards}</div></details>`);
          }
        }
        rows.push(`<details class="job-group archive" data-disclosure-key="group:archive"${openAttribute(disclosures, "group:archive", false)}><summary>Archive (${archived.length})</summary>${archived.length ? `<div class="job-card-grid">${archived.map((job) => jobCard(job, true, disclosures, cancelling, asOf, knownJobs)).join("")}</div>` : '<p class="muted">No archived jobs.</p>'}</details>`);
        if (!jobs.length && !archived.length) rows.unshift("<p>No jobs found in the last 24 hours.</p>");
        return document2("My Jobs", rows.join(""), freshness);
      }
      function bestGpu(partition) {
        return [...partition.gpus?.models || []].sort((left, right) => Number(right.vram_gb) - Number(left.vram_gb) || Number(right.fp16_bf16_tensor_tflops) - Number(left.fp16_bf16_tensor_tflops))[0];
      }
      function compactGpuName(value) {
        const name = String(value || "").trim();
        if (!name) return "\u2014";
        const patterns = [
          /\b((?:RTX|GTX)(?:\s+PRO)?\s+\d{3,4}(?:\s+Ti)?)\b/i,
          /\b((?:MI|GH|GB)\d{2,4}[A-Z]*|(?:H|A|B|L|T|V|P)\d{1,4}[A-Z]*)\b/i,
          /\b(Max\s+\d{3,4})\b/i,
          /\b(M\d(?:\s+(?:Pro|Max|Ultra))?)\b/i
        ];
        for (const pattern of patterns) {
          const match = name.match(pattern);
          if (match) return match[1].replace(/\s+/g, " ");
        }
        const withoutBrand = name.replace(/^(?:NVIDIA|AMD|Advanced Micro Devices|Intel)\s+/i, "").replace(/^(?:GeForce|Tesla|Quadro|Instinct|Data Center GPU)\s+/i, "");
        return withoutBrand.split(/\s+/).slice(0, 2).join(" ");
      }
      function availabilityStateLabel(state) {
        const value = String(state || "unknown").toLowerCase();
        if (value.includes("reserved")) return "reserved";
        if (value.includes("drain")) return "drained";
        if (value.includes("maint")) return "maintenance";
        if (value.includes("reboot")) return "rebooting";
        if (value.includes("power")) return "powered off";
        if (value.includes("down") || value.includes("fail") || value.includes("no_resp")) return "down";
        if (value.startsWith("alloc")) return "full";
        if (value.startsWith("idle")) return "idle";
        if (value.startsWith("mix")) return "mixed";
        return value.replace(/[+_]+/g, " ");
      }
      function availabilityTitle(partition, redOnly = false) {
        const categories = /* @__PURE__ */ new Map();
        let states = Object.entries(partition.node_states || {});
        if (!states.length && Array.isArray(partition.nodes)) {
          const counts = /* @__PURE__ */ new Map();
          for (const node of partition.nodes) {
            const state = String(node.state || "unknown");
            counts.set(state, (counts.get(state) || 0) + 1);
          }
          states = [...counts.entries()];
        }
        let ownedStates = partition.user_node_states;
        if (redOnly && !ownedStates && partition.nodes?.length && partition.nodes.every((node) => node.user_usage != null)) {
          ownedStates = {};
          for (const node of partition.nodes) {
            if (node.user_usage?.node) ownedStates[node.state] = (ownedStates[node.state] || 0) + 1;
          }
        }
        if (redOnly && !ownedStates && (partition.user_nodes?.full || partition.user_nodes?.partial)) {
          const { total, idle } = nodeAvailabilityCounts(partition);
          const count = Math.max(0, total - idle - (Number(partition.user_nodes?.full) || 0) - (Number(partition.user_nodes?.partial) || 0));
          return count ? `${count} unknown` : "Node state details unavailable";
        }
        if (!states.length && Number(partition.reported_nodes) > 0) states = [["unknown", partition.reported_nodes]];
        for (const [state, rawCount] of states) {
          const count = Math.max(0, (Number(rawCount) || 0) - (redOnly ? Number(ownedStates?.[state]) || 0 : 0));
          if (!count) continue;
          let label = availabilityStateLabel(state);
          if (redOnly && label === "idle") {
            if (partition.available !== false) continue;
            label = "partition unavailable";
          }
          if (redOnly && label === "full") label = "allocated";
          categories.set(label, (categories.get(label) || 0) + count);
        }
        const order = ["idle", "mixed", "full", "allocated", "reserved", "drained", "down", "maintenance", "rebooting", "powered off", "partition unavailable", "unknown"];
        const entries = [...categories.entries()].sort(([left], [right]) => {
          const leftIndex = order.indexOf(left), rightIndex = order.indexOf(right);
          return (leftIndex < 0 ? order.length : leftIndex) - (rightIndex < 0 ? order.length : rightIndex) || left.localeCompare(right);
        });
        const nodes = entries.map(([label, count]) => `${count} ${label}`).join(", ");
        return nodes || "Node state details unavailable";
      }
      function addAvailabilityCount(categories, label, rawCount) {
        const count = Math.max(0, Number(rawCount) || 0);
        if (count) categories.set(label, (categories.get(label) || 0) + count);
      }
      function gpuAvailabilityTitle(partition, redOnly = false) {
        const categories = /* @__PURE__ */ new Map();
        const nodes = Array.isArray(partition.nodes) ? partition.nodes : [];
        if (nodes.length) {
          for (const node of nodes) {
            const gpu = node.gpus || node.gpu || {};
            const total = Math.max(0, Number(gpu.total) || 0);
            const allocated = Math.min(total, Math.max(0, Number(gpu.allocated) || 0));
            const idle = Math.min(total - allocated, Math.max(0, Number(gpu.schedulable_idle) || 0));
            addAvailabilityCount(categories, "idle", idle);
            addAvailabilityCount(categories, "allocated", allocated);
            const restricted = Math.max(0, total - allocated - idle);
            if (restricted) {
              const state = availabilityStateLabel(node.state);
              const label = ["idle", "mixed", "full"].includes(state) ? "unavailable" : state;
              addAvailabilityCount(categories, label, restricted);
            }
          }
        } else {
          const gpu = partition.gpus || {};
          const total = Math.max(0, Number(gpu.total) || 0);
          const idle = Math.min(total, Math.max(0, Number(gpu.schedulable_idle) || 0));
          const allocated = Math.min(total - idle, Math.max(0, Number(gpu.allocated) || 0));
          addAvailabilityCount(categories, "idle", idle);
          addAvailabilityCount(categories, "allocated", allocated);
          const unavailableByState = Object.entries(gpu.unavailable_by_state || {});
          for (const [state, count] of unavailableByState) {
            const label = availabilityStateLabel(state);
            addAvailabilityCount(categories, ["idle", "mixed", "full"].includes(label) ? "unavailable" : label, count);
          }
          const classified = unavailableByState.reduce((sum, [, count]) => sum + Math.max(0, Number(count) || 0), 0);
          addAvailabilityCount(categories, "unavailable", Math.max(0, total - idle - allocated - classified));
        }
        if (redOnly) {
          categories.delete("idle");
          const mine = Math.max(0, Number(partition.gpus?.allocated_to_user) || 0);
          const others = Math.max(0, (categories.get("allocated") || 0) - mine);
          categories.delete("allocated");
          addAvailabilityCount(categories, "allocated", others);
        }
        const order = ["idle", "allocated", "reserved", "drained", "down", "maintenance", "rebooting", "powered off", "unavailable"];
        const entries = [...categories.entries()].sort(([left], [right]) => {
          const leftIndex = order.indexOf(left), rightIndex = order.indexOf(right);
          return (leftIndex < 0 ? order.length : leftIndex) - (rightIndex < 0 ? order.length : rightIndex) || left.localeCompare(right);
        });
        const details = entries.map(([label, count]) => `${count} ${label}`).join(", ");
        return details || "GPU availability details unavailable";
      }
      function nodeAvailabilityCounts(partition) {
        let idle = 0, total = 0;
        const states = Object.entries(partition.node_states || {});
        if (states.length) {
          for (const [state, rawCount] of states) {
            const count = Math.max(0, Number(rawCount) || 0);
            total += count;
            if (partition.available !== false && availabilityStateLabel(state) === "idle") idle += count;
          }
        } else if (Array.isArray(partition.nodes)) {
          total = partition.nodes.length;
          idle = partition.available === false ? 0 : partition.nodes.filter((node) => availabilityStateLabel(node.state) === "idle").length;
        } else {
          total = Math.max(0, Number(partition.reported_nodes) || 0);
        }
        return { idle, total };
      }
      function partitionSpecs(partition, profile) {
        const threads = Number(partition.cpus?.total) || 0;
        const threadLabel = `${threads.toLocaleString()} threads`;
        const thread = `<span class="thread-spec" data-fast-tooltip="CPU threads: ${escapeHtml(threadLabel)}" aria-label="CPU threads: ${escapeHtml(threadLabel)}">${escapeHtml(threadLabel)}</span>`;
        if (!profile) return `${Number(partition.gpus?.total) > 0 ? "GPU details unavailable" : "No GPUs"} \xB7 ${thread}`;
        const fullGpuName = profile.name || "\u2014";
        const vramAmount = profile.vram_gb == null ? "unavailable" : `${profile.vram_gb} GB`;
        const vram = `<span class="vram-spec" data-fast-tooltip="VRAM: ${escapeHtml(vramAmount)}" aria-label="VRAM: ${escapeHtml(vramAmount)}">${escapeHtml(vramAmount)}</span>`;
        const tflops = profile.fp16_bf16_tensor_tflops == null ? "\u2014" : escapeHtml(profile.fp16_bf16_tensor_tflops);
        return `<span class="gpu-model" data-fast-tooltip="${escapeHtml(fullGpuName)}" aria-label="${escapeHtml(fullGpuName)}">${escapeHtml(compactGpuName(fullGpuName))}</span> \xB7 ${vram} \xB7 ${tflops} TFLOPS/s \xB7 ${thread}`;
      }
      function emptyGpuBar() {
        return '<div class="availability-cell"><div class="availability empty-gpus" tabindex="0" role="img" aria-label="No GPUs" data-fast-tooltip="No GPUs"></div><span class="availability-count" title="0 GPUs">0 GPUs</span></div>';
      }
      function availabilityBar(idle, total, title, kind, owned = 0, partial = 0, redTitle = "") {
        const free = Math.max(0, Math.min(total, Number(idle) || 0));
        const unavailable = Math.max(0, total - free);
        const mine = Math.max(0, Math.min(unavailable, Number(owned) || 0));
        const shared = Math.max(0, Math.min(unavailable - mine, Number(partial) || 0));
        const others = unavailable - mine - shared;
        const units = (count) => count === 1 ? kind === "nodes" ? "node" : "GPU" : kind;
        const ownership = kind === "nodes" ? [
          shared ? `${shared} partially allocated` : "",
          mine ? `${mine} fully allocated` : ""
        ].filter(Boolean).join("\n") : `${mine} ${units(mine)} allocated to you`;
        const segment = (css, count, text) => count > 0 ? `<span class="${css}" style="width:${count / total * 100}%" tabindex="0" role="img" aria-label="${escapeHtml(text)}" data-fast-tooltip="${escapeHtml(text)}"></span>` : "";
        const segments = total > 0 ? segment("unavailable", others, redTitle || `${others} ${units(others)} allocated to others or unavailable`) + segment("allocated-mine", mine + shared, ownership) + segment("available", free, kind === "GPUs" ? `${free} idle` : `${free} ${units(free)} free`) : '<span class="direct-unknown" style="width:100%" tabindex="0" role="img" aria-label="No capacity reported" data-fast-tooltip="No capacity reported"></span>';
        const availability = escapeHtml(title);
        return `<div class="availability-cell"><div class="availability" role="group" data-availability="${availability}" aria-label="${availability}">${segments}</div><span class="availability-count" aria-label="${total} ${kind}" title="${total} ${kind}">${total} ${kind}</span></div>`;
      }
      function partitionCard(partition, pending, asOf, thresholds, shareError = null, scheduler = "slurm", condorPriority = [], cluster = "") {
        const profile = bestGpu(partition);
        const name = `${partition.name}${partition.aggregate ? " (aggregate)" : ""}`;
        const launchability = launchabilityStrip(partition, pending, asOf, thresholds);
        const gpuTotal = Math.max(0, Number(partition.gpus?.total) || 0);
        const idleGpus = Math.min(gpuTotal, Math.max(0, Number(partition.gpus?.schedulable_idle) || 0));
        const nodeCounts = nodeAvailabilityCounts(partition);
        const countWidth = Math.max("Fairshare".length, `${gpuTotal} GPUs`.length, `${nodeCounts.total} nodes`.length);
        const priority = scheduler === "condor" ? condorPoolShare(condorPriority) : partitionFairShare(partition.fair_share, shareError);
        return `<article class="card partition-card${partition.aggregate ? " aggregate" : ""}" data-partition="${escapeHtml(partition.name)}" tabindex="0" aria-label="${escapeHtml(name)} partition" style="--availability-count-width:${countWidth}ch"><div class="card-summary-title partition-title"><span class="name">${escapeHtml(name)}</span>${clusterJobRatio(partition.user_jobs, cluster, partition.user_gpu_hours, partition.name)}</div><div class="muted partition-specs">${partitionSpecs(partition, profile)}</div>${launchability ? `<div class="partition-waits">${launchability}</div>` : ""}${priority}<div class="partition-availability">${partition.gpus?.total === 0 ? emptyGpuBar() : availabilityBar(idleGpus, gpuTotal, gpuAvailabilityTitle(partition), "GPUs", partition.gpus?.allocated_to_user, 0, gpuAvailabilityTitle(partition, true))}</div><div class="partition-availability">${availabilityBar(nodeCounts.idle, nodeCounts.total, availabilityTitle(partition), "nodes", partition.user_nodes?.full, partition.user_nodes?.partial, availabilityTitle(partition, true))}</div></article>`;
      }
      function unknownAvailabilityBar(kind, total) {
        const count = total == null ? "?" : Math.max(0, Number(total) || 0);
        const label = `Free ${kind} unknown; ${count} declared. Direct SSH does not reserve resources.`;
        const escaped = escapeHtml(label);
        return `<div class="availability-cell"><div class="availability" role="group" aria-label="${escaped}"><span class="direct-unknown" style="width:100%" tabindex="0" role="img" aria-label="${escaped}" data-fast-tooltip="${escaped}"></span></div><span class="availability-count" aria-label="${escaped}">${count} ${kind}</span></div>`;
      }
      function directMemberCard(member, cluster = "") {
        const name = String(member.name || "unknown");
        const hardware = member.hardware || {};
        const profile = hardware.gpu_profile || {};
        const specs = [];
        const gpuName = hardware.gpu_model || profile.name;
        if (gpuName) specs.push(`<span class="gpu-model" data-fast-tooltip="${escapeHtml(gpuName)}">${escapeHtml(compactGpuName(gpuName))}</span>`);
        else if (hardware.gpu_count === 0) specs.push("No GPUs");
        else specs.push("GPU details unavailable");
        if (profile.vram_gb != null) specs.push(`<span class="vram-spec" data-fast-tooltip="VRAM: ${escapeHtml(profile.vram_gb)} GB">${escapeHtml(profile.vram_gb)} GB</span>`);
        if (profile.fp16_bf16_tensor_tflops != null) specs.push(`${escapeHtml(profile.fp16_bf16_tensor_tflops)} TFLOPS/s`);
        if (hardware.cpu_threads != null) specs.push(`<span class="thread-spec" data-fast-tooltip="CPU threads: ${escapeHtml(hardware.cpu_threads)}">${escapeHtml(Number(hardware.cpu_threads).toLocaleString())} threads</span>`);
        return `<article class="card partition-card direct-member-card" data-partition="${escapeHtml(name)}" tabindex="0" aria-label="${escapeHtml(name)} host" style="--availability-count-width:9ch"><div class="card-summary-title partition-title"><span class="name" title="${escapeHtml(name)}">${escapeHtml(name)}</span>${clusterJobRatio(member.user_jobs || { running: member.running }, cluster, member.user_gpu_hours, name)}</div><div class="muted partition-specs">${specs.join(" \xB7 ")}</div><div class="muted partition-specs">Direct SSH \xB7 fair share not applicable</div><div class="partition-availability">${hardware.gpu_count === 0 ? emptyGpuBar() : unknownAvailabilityBar("GPUs", hardware.gpu_count)}</div><div class="partition-availability">${unknownAvailabilityBar("nodes", 1)}</div></article>`;
      }
      function condorPoolShare(rows) {
        if (!Array.isArray(rows) || !rows.length) return '<div class="muted">Pool share unavailable</div>';
        return rows.map((row) => {
          const share = row.pool_share == null ? NaN : Number(row.pool_share);
          const percent = Number.isFinite(share) && share >= 0 && share <= 1 ? `${(share * 100).toFixed(1)}%` : "unavailable";
          const priority = row.effective_priority == null ? "unavailable" : Number(row.effective_priority).toLocaleString();
          const title = escapeHtml(`${row.submitter || "Submitter"}: pool-wide share, not reserved for this GPU model. Lower effective priority has precedence; matchmaking still applies.`);
          const marker = Number.isFinite(share) && share >= 0 && share <= 1 ? `<i class="fair-share-marker" style="left:${(share * 100).toFixed(2)}%"></i>` : "";
          return `<div class="partition-fair-share" title="${title}"><div class="fair-share-bars"><div class="fair-share-row"><div class="fair-share-track${marker ? "" : " unavailable"}" role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow="${Number.isFinite(share) ? share : 0}">${marker}</div></div></div><span class="fair-share-title">Pool share ${escapeHtml(percent)} \xB7 Effective priority ${escapeHtml(priority)}</span></div>`;
        }).join("");
      }
      function validFairShare(entry) {
        const factor = Number(entry.factor);
        const rank = Number(entry.rank), total = Number(entry.total);
        return entry.factor != null && Number.isFinite(factor) && factor >= 0 && factor <= 1 && Number.isInteger(rank) && Number.isInteger(total) && rank >= 1 && total >= rank;
      }
      function fairShareDetails(entry) {
        return `${entry.account}: ${entry.rank}/${entry.total}`;
      }
      function fairShareBar(entries) {
        if (!entries.length) return "";
        const role = entries.length === 1 ? `role="progressbar" aria-valuemin="0" aria-valuemax="1" aria-valuenow="${Number(entries[0].factor)}"` : 'role="img"';
        const markers = entries.map((entry) => {
          const tooltip = escapeHtml(fairShareDetails(entry)).replace(/\n/g, "&#10;");
          return `<i class="fair-share-marker" style="left:${(Number(entry.factor) * 100).toFixed(2)}%" role="img" aria-label="${tooltip}" data-fast-tooltip="${tooltip}"></i>`;
        }).join("");
        return `<div class="fair-share-row"><div class="fair-share-track" ${role} aria-label="Fair share for ${entries.length} account association${entries.length === 1 ? "" : "s"}">${markers}</div></div>`;
      }
      function partitionFairShare(entries, error = null) {
        const bars = fairShareBar((Array.isArray(entries) ? entries : []).filter(validFairShare));
        const explanation = escapeHtml(error || "No confirmed association match for this partition.").replace(/\n/g, "&#10;");
        const unavailable = `<div class="fair-share-row"><div class="fair-share-track unavailable" aria-label="${explanation}"></div></div>`;
        return `<div class="partition-fair-share"><div class="fair-share-bars">${bars || unavailable}</div><span class="fair-share-title">Fairshare</span></div>`;
      }
      function clusterJobRatio(counts = {}, cluster = "", gpuHours = {}, partition = "") {
        const count = (value) => Number.isFinite(Number(value)) ? Math.max(0, Math.floor(Number(value))) : 0;
        const running = count(counts.running);
        const pending = count(counts.pending);
        const depending = count(counts.depending);
        const held = count(counts.held);
        const failedDependency = count(counts.failed_dependency);
        const total = running + pending + depending + held + failedDependency;
        const runningPercent = total ? running / total * 100 : 0;
        const pendingPercent = total ? pending / total * 100 : 0;
        const dependingPercent = total ? depending / total * 100 : 0;
        const heldPercent = total ? held / total * 100 : 0;
        const failedDependencyPercent = total ? failedDependency / total * 100 : 0;
        const label = `${running} running, ${pending} pending, ${depending} depending${held ? `, ${held} held` : ""}, ${failedDependency} failed dependency`;
        const segments = [
          ["FAILED_DEPENDENCY", failedDependency, failedDependencyPercent],
          ["HELD", held, heldPercent],
          ["DEPENDING", depending, dependingPercent],
          ["PENDING", pending, pendingPercent],
          ["RUNNING", running, runningPercent]
        ].filter(([, number]) => number > 0).map(([group, number, percent]) => {
          const hours = gpuHours[group.toLowerCase()];
          const estimate = group === "FAILED_DEPENDENCY" ? "Dependencies cannot be satisfied" : group === "HELD" ? "Held; no start estimate" : hours == null || !Number.isFinite(Number(hours)) ? "GPU-hours unavailable" : `${Number(hours).toLocaleString(void 0, { maximumFractionDigits: 1 })} GPU-hours ${group === "RUNNING" ? "remaining" : "requested"}`;
          const groupName = group.toLowerCase().replace("_", " ");
          const tooltip = `${number} ${groupName} job${number === 1 ? "" : "s"}
${estimate}`;
          return `<button class="cluster-job-${group.toLowerCase().replace("_", "-")}" style="width:${percent}%" ${commandButtonAttributes("clusterWatcher.showJobsGroup", partition ? [group, cluster, partition] : [group, cluster])} aria-label="Show ${number} ${groupName} job${number === 1 ? "" : "s"} on ${escapeHtml(cluster)}${partition ? "/" + escapeHtml(partition) : ""} in My Jobs" data-fast-tooltip="${escapeHtml(tooltip)}"></button>`;
        }).join("");
        const empty = total === 0 ? ' data-fast-tooltip="No jobs running nor queued"' : "";
        return `<span class="cluster-job-track" role="group" aria-label="${escapeHtml(total ? label : "No jobs running nor queued")}"${empty}>${segments}</span>`;
      }
      function clusterLoggedOut(cluster, session) {
        if (cluster.scheduler === "direct" && cluster.reachable === true && !cluster.collecting) return false;
        if (/host key verification failed|remote host identification has changed/i.test(cluster.error || "")) return true;
        if (session) return !session.session_open;
        return Boolean(cluster.login_required);
      }
      function clusterLoginActions(cluster, session, groupLoginAvailable) {
        if (!clusterLoggedOut(cluster, session)) return "";
        const machine = String(session?.name || cluster.name);
        const buttons = [
          `<button class="button secondary compact-action" ${commandButtonAttributes("clusterWatcher.login", [machine, false])}>Log in</button>`
        ];
        if (session?.credential_group && groupLoginAvailable) {
          buttons.push(`<button class="button secondary compact-action" ${commandButtonAttributes("clusterWatcher.login", [machine, true])}>Log into all machines on ${escapeHtml(session.credential_group)}</button>`);
        }
        return `<span class="cluster-login-actions">${buttons.join("")}</span>`;
      }
      function clusterWarningSeverity(cluster, now = Date.now()) {
        if (cluster.scheduler === "direct" && cluster.reachable === true && cluster.resource_error) return "recent";
        const since = Date.parse(cluster.error_since || cluster.last_success_at || "");
        return Number.isFinite(since) && now - since <= 3 * 60 * 1e3 ? "recent" : "stale";
      }
      function clusterSummary(cluster, session, now, groupLoginAvailable = false) {
        const clusterName = escapeHtml(cluster.name);
        const loggedOut = clusterLoggedOut(cluster, session);
        const hasBar = !loggedOut && !cluster.collecting && !(cluster.reachable === false && !(cluster.partitions || []).length);
        const status = loggedOut ? clusterLoginActions(cluster, session, groupLoginAvailable) : cluster.collecting ? '<span class="cluster-collecting">Loading\u2026</span>' : hasBar ? clusterJobRatio(cluster.user_jobs, cluster.name, cluster.user_gpu_hours) : '<span class="cluster-collecting">Unavailable</span>';
        const error = cluster.error || cluster.resource_error;
        const warning = error ? (() => {
          const partial = cluster.scheduler === "direct" && cluster.reachable === true;
          const timeout = /timed?\s*out|timeout/i.test(String(error));
          const lead = partial ? "Some workstations could not be refreshed. Other hosts remain available." : timeout ? "Cluster refresh timed out." : "Cluster refresh failed.";
          const latest = `Latest update: ${timeThenDate(cluster.last_success_at)}`;
          const detail = timeout && !partial ? `${lead}
${latest}` : `${lead}
${latest}
${withoutSshUsernames(error)}`;
          const staleDetail = `${detail}
Refresh has failed for over 3 minutes.`;
          const severity = clusterWarningSeverity(cluster, now);
          const since = Date.parse(cluster.error_since || cluster.last_success_at || "");
          const sinceAttribute = !partial && Number.isFinite(since) ? ` data-warning-since="${since}"` : "";
          const tooltip = escapeHtml(severity === "stale" ? staleDetail : detail);
          return `<span class="cluster-warning cluster-warning-${severity} fast-hover" tabindex="0" role="img" aria-label="${tooltip}" data-fast-tooltip="${tooltip}" data-stale-tooltip="${escapeHtml(staleDetail)}"${sinceAttribute}>${severity === "stale" ? "!" : "\u26A0"}</span>`;
        })() : "";
        const mainClass = `cluster-summary-main${hasBar ? " cluster-summary-with-bar" : ""}${hasBar && warning ? " cluster-summary-with-warning" : ""}`;
        const storage = Array.isArray(cluster.storage) && cluster.storage.length ? `<span class="cluster-storage">${storageRows(cluster.storage)}</span>` : "";
        return `<span class="cluster-disclosure" aria-hidden="true"></span><span class="cluster-summary"><span class="${mainClass}"><span class="cluster-summary-name" title="${clusterName}">${clusterName}</span>${status}${warning}</span>${storage}</span>`;
      }
      function renderStatus(payload, disclosures = {}, freshness = {}, server = {}) {
        const asOf = Date.parse(payload.generated_at || "") || Date.now();
        const thresholds = payload.wait_threshold_minutes || DEFAULT_WAIT_THRESHOLDS_MINUTES;
        const sessions = new Map((server.sessions?.machines || []).map((session) => [String(session.name), session]));
        const closedByGroup = /* @__PURE__ */ new Map();
        for (const session of sessions.values()) {
          if (session.credential_group && session.session_open === false) {
            closedByGroup.set(session.credential_group, (closedByGroup.get(session.credential_group) || 0) + 1);
          }
        }
        const clusters = [];
        for (const cluster of payload.clusters || []) {
          const session = sessions.get(String(cluster.name));
          const summary = clusterSummary(
            cluster,
            session,
            Date.now(),
            session?.session_open === false && (closedByGroup.get(session.credential_group) || 0) > 1
          );
          const rawKey = `cluster:${cluster.name}`;
          const disclosureKey = escapeHtml(rawKey);
          const open = openAttribute(disclosures, rawKey, true);
          if (payload.overview_only) {
            clusters.push(`<details class="cluster-group" data-disclosure-key="${disclosureKey}"${open}><summary>${summary}</summary><p class="muted">Loading cluster details\u2026</p></details>`);
            continue;
          }
          if (cluster.collecting) {
            clusters.push(`<details class="cluster-group" data-disclosure-key="${disclosureKey}"${open}><summary>${summary}</summary><p class="muted">Collecting cluster data\u2026</p></details>`);
            continue;
          }
          const pending = !cluster.wait_estimates_updated_at;
          const partitions = [...cluster.partitions || []].sort((left, right) => (Number(left.rank) || 9999) - (Number(right.rank) || 9999) || String(left.name).localeCompare(String(right.name)));
          const cards = cluster.scheduler === "direct" ? (cluster.direct_members || []).map((member) => directMemberCard(member, cluster.name)).join("") : partitions.map((partition) => partitionCard(partition, pending, asOf, thresholds, cluster.fair_share?.mapping_error || cluster.fair_share?.error, cluster.scheduler, cluster.condor_priority, cluster.name)).join("");
          clusters.push(`<details class="cluster-group" data-disclosure-key="${disclosureKey}"${open}><summary>${summary}</summary>${cards ? `<div class="partition-card-grid">${cards}</div>` : '<p class="muted">No cluster status is available yet.</p>'}</details>`);
        }
        const content = clusters.join("") || "<p>No clusters returned.</p>";
        const body = serverNotices(server) + content + '<hr class="cluster-service-separator">' + clusterFooter(server.service, server.sessions, freshness.updatedAt);
        return document2("Cluster Status", body + (server.inlineStorage ? storageDialog() : ""), {}, server.inlineStorage);
      }
      module.exports = { DEFAULT_DATE_FORMAT, availabilityStateLabel, availabilityTitle, clusterWarningSeverity, clusterLabelColumnWidth, compactGpuName, gpuAvailabilityTitle, localTime, setDateFormat, progressSpec, progressView, commandAttributes, commandButtonAttributes, dependencyStatus, escapeHtml, hasFailedDependency, isFailureGroup, jobGroup, jobRef, launchabilityStrip, metadataSameLine, openAttribute, parseDependency, relativeJobPriority, formatDuration, jobKey, lifecycle, renderJobs, renderJobsApiDisabled, renderLoading, renderMessage, renderStatus, renderWelcome, stateGroup, viewFreshness, waitCell };
    }
  });

  // vscode/job-retention.js
  var require_job_retention = __commonJS({
    "vscode/job-retention.js"(exports, module) {
      "use strict";
      function retainJobsOnFailure(previous, incoming, connectionError) {
        const oldJobs = previous?.jobs || [];
        const oldClusters = new Map((previous?.clusters || []).map((cluster) => [cluster.name, cluster]));
        const previousClusters = oldClusters.size ? [...oldClusters.values()] : [...new Set(oldJobs.map((job) => job.cluster).filter(Boolean))].map((name) => ({ name }));
        const clusters = connectionError ? previousClusters.map((cluster) => ({ ...cluster, reachable: false, error: String(connectionError) })) : incoming.clusters || [];
        const failures = new Map(clusters.filter((cluster) => cluster.error || cluster.reachable === false).map((cluster) => [cluster.name, cluster]));
        const fresh = connectionError ? [] : incoming.jobs || [];
        const jobs = fresh.filter((job) => !failures.has(job.cluster));
        for (const [name, cluster] of failures) {
          const known = oldJobs.filter((job) => job.cluster === name);
          const source = known.length ? known : fresh.filter((job) => job.cluster === name);
          const lastSuccess = cluster.last_success_at || oldClusters.get(name)?.last_success_at || known[0]?.last_success_at || previous?.generated_at;
          for (const job of source) jobs.push({
            ...job,
            refresh_error: String(cluster.error || "Cluster disconnected"),
            last_success_at: lastSuccess
          });
        }
        return { ...incoming, clusters, jobs, generated_at: connectionError ? previous?.generated_at : incoming.generated_at };
      }
      module.exports = { retainJobsOnFailure };
    }
  });

  // vscode/job-actions.js
  var require_job_actions = __commonJS({
    "vscode/job-actions.js"(exports, module) {
      "use strict";
      async function requestJobHold(client, confirm2, cluster, jobId, name, running) {
        const stopRunning = running === true;
        const label = name && name !== jobId ? `"${name}" (${jobId})` : jobId;
        const detail = stopRunning ? "This stops the current execution and holds the job in the queue. Unsaved progress is lost. After release it must be scheduled again; resuming progress requires application checkpoints." : "This prevents the job from starting until it is released. Dependencies remain in place.";
        if (!await confirm2(`Hold job ${label} on ${cluster}?`, detail)) return false;
        await client.post(`/api/v1/jobs/${encodeURIComponent(cluster)}/${encodeURIComponent(jobId)}/hold`, {
          stop_running: stopRunning
        });
        return true;
      }
      module.exports = { requestJobHold };
    }
  });

  // vscode/browser-entry.js
  var require_browser_entry = __commonJS({
    "vscode/browser-entry.js"(exports, module) {
      var { MessageDialog } = require_message_dialog();
      var {
        jobKey,
        renderJobs,
        renderJobsApiDisabled,
        renderLoading,
        renderStatus,
        renderWelcome
      } = require_renderers();
      var { retainJobsOnFailure } = require_job_retention();
      var { installFastTooltips } = require_tooltips();
      var { requestJobHold } = require_job_actions();
      var ARCHIVE_KEY = "cluster-watcher.archived-jobs.v1";
      var VIEW_STATE_KEY = "cluster-watcher.shared-ui-state.v1";
      var FRAME_SOURCE = "cluster-watcher-browser-frame";
      var DESKTOP_COMMANDS = /* @__PURE__ */ new Set([
        "clusterWatcher.startService",
        "clusterWatcher.stopService",
        "clusterWatcher.login",
        "clusterWatcher.toggleTunnel",
        "clusterWatcher.openSettings",
        "clusterWatcher.runSetup",
        "clusterWatcher.openDashboard",
        "clusterWatcher.copyServiceCommand"
      ]);
      function scriptJson(value) {
        return JSON.stringify(value).replace(/[<>&\u2028\u2029]/g, (character) => ({
          "<": "\\u003c",
          ">": "\\u003e",
          "&": "\\u0026",
          "\u2028": "\\u2028",
          "\u2029": "\\u2029"
        })[character]);
      }
      var BROWSER_THEME = `
:root{color-scheme:dark;--vscode-foreground:#cccccc;--vscode-descriptionForeground:#9d9d9d;
--vscode-sideBar-background:#252526;--vscode-panel-border:#454545;
--vscode-font-family:system-ui,sans-serif;--vscode-font-size:13px;
--vscode-editor-font-family:ui-monospace,SFMono-Regular,monospace;
--vscode-badge-background:#4d4d4d;--vscode-badge-foreground:#fff;
--vscode-button-background:#0e639c;--vscode-button-foreground:#fff;
--vscode-button-secondaryBackground:#3a3d41;--vscode-button-secondaryForeground:#fff;
--vscode-editorHoverWidget-background:#252526;--vscode-editorHoverWidget-foreground:#cccccc;
--vscode-editorWidget-background:#252526;--vscode-widget-border:#454545;
--vscode-editorError-foreground:#f14c4c;--vscode-editorWarning-foreground:#cca700;
--vscode-errorForeground:#f14c4c;--vscode-focusBorder:#007fd4;
--vscode-inputValidation-errorBackground:#5a1d1d;
--vscode-textCodeBlock-background:#303030;--vscode-textLink-foreground:#4daafc}
html,body{overflow:hidden}body{background:var(--vscode-sideBar-background)}
`;
      function frameDocument(html, view, state = {}, parentNonce) {
        let nonce = /<script nonce="([a-f0-9]+)">/.exec(html)?.[1];
        if (!nonce || !["jobs", "status"].includes(view)) throw new Error("Sidebar document is missing its script nonce");
        if (parentNonce) {
          if (!/^[a-f0-9]{32}$/.test(parentNonce)) throw new Error("Invalid parent script nonce");
          html = html.replaceAll(nonce, parentNonce);
          nonce = parentNonce;
        }
        const bridge = `(() => {
    const view = ${scriptJson(view)};
    let state = ${scriptJson(state)};
    const send = (message) => parent.postMessage({ source: ${scriptJson(FRAME_SOURCE)}, view, message }, '*');
    window.acquireVsCodeApi = () => ({
      getState: () => state,
      setState: (next) => { state = next; send({ type: 'state', state: next }); },
      postMessage: (message) => send(message),
    });
    window.addEventListener('DOMContentLoaded', () => {
      let previousHeight = 0;
      let pending = false;
      const content = document.getElementById('browser-content');
      const reportHeight = () => {
        // Body height can be at least the iframe viewport height. The inner
        // wrapper follows actual content even when groups collapse.
        const body = document.body;
        const style = getComputedStyle(body);
        const height = Math.ceil(content.getBoundingClientRect().height
          + parseFloat(style.paddingTop || '0') + parseFloat(style.paddingBottom || '0')
          + parseFloat(style.marginTop || '0') + parseFloat(style.marginBottom || '0'));
        if (height !== previousHeight) { previousHeight = height; send({ type: 'height', height }); }
      };
      const scheduleHeight = () => {
        if (pending) return;
        pending = true;
        requestAnimationFrame(() => { pending = false; reportHeight(); });
      };
      new ResizeObserver(scheduleHeight).observe(content);
      document.addEventListener('toggle', scheduleHeight, true);
      scheduleHeight();
    });
  })();`;
        return html.replace("</head>", `<style>${BROWSER_THEME}</style><script nonce="${nonce}">${bridge}<\/script></head>`).replace("<body>", '<body><div id="browser-content">').replace(/<\/body>(?=<\/html>$)/, "</div></body>");
      }
      function readArchive(storage) {
        try {
          const value = JSON.parse(storage.getItem(ARCHIVE_KEY) || "{}");
          const rows = (items) => new Map((Array.isArray(items) ? items : []).filter((job) => job && typeof job === "object").map((job) => [jobKey(job), job]));
          return { archived: rows(value.jobs), restored: rows(value.restored_jobs) };
        } catch (_error) {
          return { archived: /* @__PURE__ */ new Map(), restored: /* @__PURE__ */ new Map() };
        }
      }
      async function pollJson(path, etag, fetcher = globalThis.fetch) {
        const controller = new AbortController();
        const timeout = setTimeout(() => controller.abort(), 12e3);
        try {
          const headers = { Accept: "application/json" };
          if (etag) headers["If-None-Match"] = etag;
          const response = await fetcher(path, { headers, signal: controller.signal });
          if (response.status === 304) return { notModified: true, etag };
          if (!response.ok) {
            const detail = await response.json().catch(() => ({}));
            const error = new Error(detail.error || `Request failed (${response.status}): ${path}`);
            error.status = response.status;
            throw error;
          }
          return { payload: await response.json(), etag: response.headers.get("ETag") };
        } finally {
          clearTimeout(timeout);
        }
      }
      async function startBrowser() {
        installFastTooltips(document);
        const frames = {
          jobs: document.getElementById("jobs-frame"),
          status: document.getElementById("status-frame")
        };
        if (!frames.jobs || !frames.status) return;
        const desktop = window.clusterWatcherDesktop;
        let hostState = desktop ? await desktop.getState() : null;
        const endpointKey = hostState?.endpointKey || "";
        const storage = desktop ? {
          getItem: (key) => localStorage.getItem(`desktop:${endpointKey}:${key}`),
          setItem: (key, value) => localStorage.setItem(`desktop:${endpointKey}:${key}`, value)
        } : localStorage;
        const panes = {
          jobs: document.getElementById("jobs-pane"),
          status: document.getElementById("status-pane")
        };
        const notice = document.getElementById("service-notice");
        const dialog = document.getElementById("browser-dialog");
        const dialogTitle = document.getElementById("browser-dialog-title");
        const dialogBody = document.getElementById("browser-dialog-body");
        const messages = new MessageDialog(dialog, dialogTitle, dialogBody);
        const configDialog = document.getElementById("config-dialog");
        const configText = document.getElementById("config-text");
        const configFeedback = document.getElementById("config-feedback");
        let configEtag = null;
        const archive = readArchive(storage);
        let saved = {};
        try {
          saved = JSON.parse(storage.getItem(VIEW_STATE_KEY) || "{}") || {};
        } catch (_error) {
          saved = {};
        }
        const frameStates = saved.frames && typeof saved.frames === "object" ? saved.frames : {};
        const disclosures = saved.disclosures && typeof saved.disclosures === "object" ? saved.disclosures : { jobs: {}, status: {} };
        for (const view of ["jobs", "status"]) {
          if (typeof saved.panes?.[view] === "boolean") panes[view].open = saved.panes[view];
          panes[view].addEventListener("toggle", persistState);
        }
        let jobsOpenWhenConnected = panes.jobs.open;
        let jobsPayload = null;
        let statusPayload = null;
        let service = hostState?.service || { state: "attached", url: location.href };
        let sessions = hostState?.sessions || {};
        let jobsDisabled = false;
        let jobsEtag = null;
        let statusEtag = null;
        let jobsError = null;
        const busy = { jobs: false, status: false };
        function persistState() {
          storage.setItem(VIEW_STATE_KEY, JSON.stringify({
            frames: frameStates,
            disclosures,
            panes: { jobs: desktop && !online() ? jobsOpenWhenConnected : panes.jobs.open, status: panes.status.open }
          }));
        }
        function persistArchive() {
          storage.setItem(ARCHIVE_KEY, JSON.stringify({
            version: 1,
            jobs: [...archive.archived.values()],
            restored_jobs: [...archive.restored.values()]
          }));
        }
        function showMessage(title, message) {
          messages.show(title, message);
        }
        function setFrame(view, html) {
          frames[view].srcdoc = frameDocument(
            html,
            view,
            frameStates[view] || {},
            document.querySelector('meta[name="cluster-watcher-frame-nonce"]')?.content
          );
        }
        function renderJobsView() {
          if (desktop && !online()) {
            setFrame("jobs", renderWelcome("My Jobs", ""));
            return;
          }
          if (jobsDisabled) {
            setFrame("jobs", renderJobsApiDisabled("My Jobs", "cluster-watcher serve --jobs-api"));
            return;
          }
          if (!jobsPayload) {
            setFrame("jobs", renderLoading("My Jobs"));
            return;
          }
          const combined = new Map(archive.restored);
          for (const job of jobsPayload.jobs || []) combined.set(jobKey(job), job);
          let updatedArchive = false;
          for (const [key, job] of archive.archived) {
            if (combined.has(key)) {
              archive.archived.set(key, { ...job, ...combined.get(key) });
              updatedArchive = true;
            }
          }
          if (updatedArchive) persistArchive();
          const visible = [...combined].filter(([key]) => !archive.archived.has(key)).map(([, job]) => job);
          setFrame("jobs", renderJobs(
            {
              ...jobsPayload,
              jobs: visible,
              archived_jobs: [...archive.archived.values()]
            },
            disclosures.jobs || {},
            /* @__PURE__ */ new Set(),
            { updatedAt: jobsPayload.generated_at }
          ));
        }
        function renderStatusView() {
          const server = { service, sessions, sessionsError: hostState?.sessionsError };
          if (desktop && !online()) {
            setFrame("status", renderWelcome("Cluster Status", "", {}, server));
            return;
          }
          if (!statusPayload) {
            setFrame("status", renderLoading("Cluster Status", {}, false, server));
            return;
          }
          setFrame("status", renderStatus(
            statusPayload,
            disclosures.status || {},
            { updatedAt: statusPayload.generated_at },
            server
          ));
        }
        function online() {
          return ["attached", "running"].includes(service.state);
        }
        function updateDesktop(next) {
          if (next.endpointKey !== endpointKey) {
            location.reload();
            return;
          }
          const wasOnline = online();
          const changed = JSON.stringify(hostState) !== JSON.stringify(next);
          hostState = next;
          service = next.service;
          sessions = next.sessions || {};
          notice.textContent = next.notice || "";
          if (changed) renderStatusView();
          if (wasOnline !== online()) {
            jobsDisabled = false;
            jobsEtag = null;
            statusEtag = null;
            renderJobsView();
            if (online()) {
              panes.jobs.open = jobsOpenWhenConnected;
              void refreshJobs();
              void refreshStatus();
            } else {
              jobsOpenWhenConnected = panes.jobs.open;
              panes.jobs.open = false;
            }
          }
        }
        async function getJson(path) {
          return (await pollJson(path)).payload;
        }
        async function postJson(path, body = {}) {
          const response = await fetch(path, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
          const payload = await response.json().catch(() => ({}));
          if (!response.ok) throw new Error(payload.error || `Request failed (${response.status}): ${path}`);
          return payload;
        }
        async function loadConfig() {
          configFeedback.textContent = "Loading configuration\u2026";
          const response = await fetch("/api/v1/config", { headers: { Accept: "application/json" } });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || `Configuration request failed (${response.status})`);
          configEtag = response.headers.get("ETag");
          configText.value = payload.content;
          document.getElementById("config-path").textContent = payload.path;
          configFeedback.textContent = "Changes are validated before saving. Restart the service to apply them.";
        }
        async function saveConfig() {
          configFeedback.textContent = "Validating and saving\u2026";
          const response = await fetch("/api/v1/config", {
            method: "PUT",
            headers: { "Content-Type": "application/json", "If-Match": configEtag || "" },
            body: JSON.stringify({ content: configText.value })
          });
          const payload = await response.json();
          if (!response.ok) throw new Error(payload.error || `Save failed (${response.status})`);
          configEtag = response.headers.get("ETag");
          configFeedback.textContent = "Saved. Restart Cluster Watcher to apply the new configuration.";
        }
        async function openConfig() {
          configDialog.showModal();
          try {
            await loadConfig();
          } catch (error) {
            configFeedback.textContent = error.message;
          }
        }
        async function refreshJobs() {
          if (busy.jobs || jobsDisabled || desktop && !online()) return;
          busy.jobs = true;
          try {
            const result = await pollJson("/api/v1/jobs", jobsEtag);
            if (result.notModified) return;
            jobsEtag = result.etag;
            jobsPayload = retainJobsOnFailure(jobsPayload, result.payload);
            jobsError = null;
            notice.textContent = "";
            renderJobsView();
          } catch (error) {
            jobsEtag = null;
            if (error.status === 404) {
              jobsDisabled = true;
              renderJobsView();
            } else if (error.status !== 503) {
              notice.textContent = `Jobs refresh failed: ${error.message}. Showing the last update.`;
              if (jobsPayload && jobsError !== error.message) {
                jobsPayload = retainJobsOnFailure(jobsPayload, jobsPayload, error.message);
                jobsError = error.message;
                renderJobsView();
              }
            }
          } finally {
            busy.jobs = false;
          }
        }
        async function refreshStatus() {
          if (busy.status || desktop && !online()) return;
          busy.status = true;
          try {
            const result = await pollJson("/api/v1/snapshot?detail=summary", statusEtag);
            if (result.notModified) return;
            statusEtag = result.etag;
            statusPayload = result.payload;
            notice.textContent = "";
            renderStatusView();
          } catch (error) {
            statusEtag = null;
            if (error.status !== 503) notice.textContent = `Status refresh failed: ${error.message}. Showing the last update.`;
          } finally {
            busy.status = false;
          }
        }
        async function refreshService() {
          if (desktop) {
            updateDesktop(await desktop.refresh());
            return;
          }
          const results = await Promise.allSettled([getJson("/api/v1/service"), getJson("/api/v1/sessions")]);
          let changed = false;
          if (results[0].status === "fulfilled") {
            const info = results[0].value;
            const next = { state: "attached", url: location.href, pid: info.pid, startedAt: info.started_at };
            changed = JSON.stringify(next) !== JSON.stringify(service);
            service = next;
          }
          if (results[1].status === "fulfilled") {
            const next = results[1].value;
            changed = changed || JSON.stringify(next) !== JSON.stringify(sessions);
            sessions = next;
          }
          if (changed && statusPayload) renderStatusView();
        }
        function jump(view, message) {
          panes[view].open = true;
          panes[view].scrollIntoView({ behavior: "smooth", block: "start" });
          frames[view].contentWindow?.postMessage(message, "*");
        }
        async function command(name, args) {
          if (desktop && (DESKTOP_COMMANDS.has(name) || name === "clusterWatcher.editConfig" && !online())) {
            await desktop.command(name, args);
            return;
          }
          const [first, second, third] = args;
          if (name === "clusterWatcher.storageAnalysis") {
            if (typeof first !== "string" || !/^[a-f0-9]{64}$/.test(first)) return;
            const analysis = document.getElementById("analysis-dialog");
            const frame = analysis.querySelector("iframe");
            frame.src = "storage-analysis?id=" + first;
            analysis.querySelector("#analysis-close").onclick = () => analysis.close();
            analysis.onclose = () => frame.removeAttribute("src");
            analysis.showModal();
            return;
          }
          if (name === "clusterWatcher.archiveJob" || name === "clusterWatcher.restoreJob") {
            const key = String(first || "");
            if (name === "clusterWatcher.archiveJob") {
              const job = (jobsPayload?.jobs || []).find((item) => jobKey(item) === key) || archive.restored.get(key);
              if (job) archive.archived.set(key, job);
              archive.restored.delete(key);
            } else {
              const job = archive.archived.get(key);
              archive.archived.delete(key);
              if (job) archive.restored.set(key, job);
            }
            persistArchive();
            renderJobsView();
          } else if (name === "clusterWatcher.showJobsGroup") jump("jobs", { type: "jumpGroup", group: first, cluster: second, partition: third });
          else if (name === "clusterWatcher.showPartition") jump("status", { type: "jumpPartition", cluster: first, partition: second });
          else if (name === "clusterWatcher.showCluster") jump("status", { type: "jumpPartition", cluster: first, partition: "" });
          else if (name === "clusterWatcher.refresh") {
            void refreshJobs();
            void refreshStatus();
            void refreshService();
          } else if (name === "clusterWatcher.openDashboard") window.scrollTo({ top: 0, behavior: "smooth" });
          else if (name === "clusterWatcher.openLog" || name === "clusterWatcher.openScript") {
            const cluster = encodeURIComponent(first), id = encodeURIComponent(second);
            const log = name === "clusterWatcher.openLog";
            const path = `/api/v1/jobs/${cluster}/${id}/${log ? `log?stream=${encodeURIComponent(third)}` : "script"}`;
            const payload = await getJson(path);
            showMessage(`${second} ${log ? `.${third}` : "script"}`, payload.content || JSON.stringify(payload, null, 2));
          } else if (name === "clusterWatcher.holdJob") {
            if (await requestJobHold({ post: postJson }, (message, detail) => confirm(`${message}

${detail}`), first, second, third, args[3])) {
              await Promise.all([refreshJobs(), refreshStatus()]);
            }
          } else if (name === "clusterWatcher.cancelJob") {
            if (confirm(`End job ${second} on ${first}?`)) {
              await postJson(`/api/v1/jobs/${encodeURIComponent(first)}/${encodeURIComponent(second)}/cancel`);
              await refreshJobs();
            }
          } else if (name === "clusterWatcher.stopService") {
            if (confirm("Stop the Cluster Watcher service? This page will stop updating.")) {
              await postJson("/api/v1/shutdown");
              showMessage("Service stopped", "Run cluster-watcher serve --jobs-api to start it again.");
            }
          } else if (name === "clusterWatcher.editConfig") {
            await openConfig();
          } else if (name === "clusterWatcher.login") {
            showMessage("Log in to a cluster", `Run cluster-watcher login ${first || "CLUSTER"} --only in a terminal, then refresh this page.`);
          } else if (name === "clusterWatcher.startService") {
            showMessage("Start Cluster Watcher", "Run cluster-watcher serve --jobs-api in a terminal.");
          } else if (name === "clusterWatcher.copyServiceCommand") {
            await navigator.clipboard.writeText("cluster-watcher serve --jobs-api");
          }
        }
        window.addEventListener("message", (event) => {
          const view = Object.keys(frames).find((key) => event.source === frames[key].contentWindow);
          if (!view || event.data?.source !== FRAME_SOURCE || event.data.view !== view) return;
          const message = event.data.message;
          if (message?.type === "height" && Number.isFinite(message.height)) {
            frames[view].style.height = `${Math.max(80, Math.min(1e6, message.height))}px`;
          } else if (message?.type === "state") {
            frameStates[view] = message.state;
            persistState();
          } else if (message?.type === "disclosure") {
            disclosures[view] = { ...disclosures[view] || {}, [message.key]: Boolean(message.open) };
            persistState();
          } else if (message?.type === "copy") {
            void (desktop ? desktop.copyText(message.text) : navigator.clipboard.writeText(message.text));
          } else if (message?.type === "command") {
            void command(message.command, Array.isArray(message.args) ? message.args : []).catch((error) => showMessage("Cluster Watcher", error.message));
          } else if (message?.type === "missingJob") showMessage("Job unavailable", `Job ${message.ref} is not in My Jobs.`);
          else if (message?.type === "missingGroup") showMessage("Jobs unavailable", `No visible ${message.group} jobs are on ${message.cluster}${message.partition ? "/" + message.partition : ""}.`);
          else if (message?.type === "missingPartition") showMessage("Partition unavailable", `${message.partition || "Cluster"} is unavailable on ${message.cluster}.`);
        });
        document.getElementById("refresh-button").addEventListener("click", () => {
          void refreshJobs();
          void refreshStatus();
          void refreshService();
        });
        document.getElementById("browser-dialog-close").addEventListener("click", () => dialog.close());
        document.getElementById("config-close").addEventListener("click", () => configDialog.close());
        document.getElementById("config-reload").addEventListener("click", () => {
          void loadConfig().catch((error) => {
            configFeedback.textContent = error.message;
          });
        });
        document.getElementById("config-save").addEventListener("click", () => {
          void saveConfig().catch((error) => {
            configFeedback.textContent = error.message;
          });
        });
        if (desktop) {
          desktop.onState(updateDesktop);
          updateDesktop(await desktop.getState());
          if (!online()) panes.jobs.open = false;
        }
        renderJobsView();
        renderStatusView();
        void refreshJobs();
        void refreshStatus();
        void refreshService();
        setInterval(() => {
          void refreshJobs();
          void refreshStatus();
        }, 15e3);
        setInterval(() => {
          void refreshService();
        }, 6e4);
      }
      if (typeof window !== "undefined") {
        if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", startBrowser);
        else startBrowser();
      }
      module.exports = { DESKTOP_COMMANDS, frameDocument, pollJson, readArchive, scriptJson };
    }
  });
  require_browser_entry();
})();
