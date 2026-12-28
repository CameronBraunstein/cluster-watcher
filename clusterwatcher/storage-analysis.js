"use strict";
(() => {
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };

  // vscode/storage-explorer.js
  var require_storage_explorer = __commonJS({
    "vscode/storage-explorer.js"(exports, module) {
      "use strict";
      var explorerControls2 = `<p id="root"></p>
<button id="start" disabled>Start scan</button> <button id="stop" disabled>Stop scan</button>
<p id="progress" role="status">Connecting\u2026</p>
<button id="up" hidden>Up one directory</button><p id="directory"></p>
<table hidden><thead><tr><th>Entry</th><th>Disk usage</th></tr></thead><tbody></tbody></table>
<p id="detail"></p>`;
      function mountStorageExplorer2(root2, request) {
        const get = (name) => root2.querySelector("#" + name);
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
          const body = root2.querySelector("tbody");
          body.replaceChildren();
          root2.querySelector("table").hidden = !page;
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
      module.exports = { explorerControls: explorerControls2, mountStorageExplorer: mountStorageExplorer2 };
    }
  });

  // vscode/storage-analysis-page.js
  var { explorerControls, mountStorageExplorer } = require_storage_explorer();
  var root = document.getElementById("explorer");
  var id = new URLSearchParams(location.search).get("id");
  if (/^[a-f0-9]{64}$/.test(id || "")) {
    const api = "api/v1/storage-analysis/" + id;
    root.innerHTML = explorerControls;
    mountStorageExplorer(root, async (action, page) => {
      const response = action === "read" ? await fetch(api + "?page=" + page, { cache: "no-store" }) : await fetch(api + "/" + action, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
      if (!response.ok) throw new Error("Storage analysis unavailable (" + response.status + ")");
      return response.json();
    });
  } else root.textContent = "Select a storage circle in Cluster Status.";
})();
