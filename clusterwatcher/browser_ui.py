"""Browser shell for the shared VS Code sidebar renderer.

The compiled JavaScript asset is produced from ``vscode/browser-entry.js``.
It renders the same job and cluster HTML as the extension, using the existing
local JSON APIs for data and a small browser bridge for actions.
"""

from pathlib import Path


BROWSER_PAGE = """<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Cluster Watcher</title>
<style>
:root{color-scheme:dark;font:13px system-ui,sans-serif;background:#1e1e1e;color:#ccc}
html{overflow-y:scroll}
body{max-width:1600px;margin:0 auto;padding:10px 12px 24px}
header{display:flex;align-items:center;gap:12px;margin-bottom:12px}
h1{flex:1;margin:0;font-size:19px;font-weight:600}
button{font:inherit;cursor:pointer}
#refresh-button{padding:4px 9px;border:1px solid #454545;border-radius:4px;background:#3a3d41;color:inherit}
#service-notice{margin:0 0 8px;color:#cca700}
#service-notice:empty{display:none}
main{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));align-items:start;gap:12px}
main>details{min-width:0;border:1px solid #454545;border-radius:4px;background:#252526}
main>details>summary{padding:8px 10px;font-size:15px;font-weight:600;cursor:pointer}
main>details[open]>summary{border-bottom:1px solid #454545}
iframe{display:block;width:100%;height:150px;border:0;background:#252526}
#browser-dialog,#config-dialog{box-sizing:border-box;width:min(760px,calc(100vw - 24px));max-height:calc(100vh - 24px);border:1px solid #555;border-radius:5px;background:#252526;color:#ccc}
#browser-dialog::backdrop,#config-dialog::backdrop{background:#0009}
#browser-dialog header{margin-bottom:8px}
#browser-dialog-title{font-size:15px}
#browser-dialog-body{max-height:70vh;overflow:auto;white-space:pre-wrap;overflow-wrap:anywhere;font:12px ui-monospace,monospace}
#config-dialog{width:min(980px,calc(100vw - 24px))}
#config-dialog header{margin-bottom:8px}
#config-dialog h2{flex:1;margin:0;font-size:15px}
#config-path{overflow-wrap:anywhere;color:#9d9d9d}
#config-text{box-sizing:border-box;display:block;width:100%;height:min(65vh,700px);padding:10px;resize:vertical;background:#1e1e1e;color:#ddd;border:1px solid #555;font:12px ui-monospace,SFMono-Regular,monospace;line-height:1.45;tab-size:2}
#config-feedback{min-height:1.4em;color:#cca700}
#config-actions{display:flex;justify-content:flex-end;gap:8px}
#config-actions button{padding:5px 12px;border:1px solid #555;border-radius:3px;background:#3a3d41;color:#fff}
#config-save{background:#0e639c!important}
@media(max-width:780px){main{grid-template-columns:minmax(0,1fr)}}
</style><script defer src="/assets/sidebar.js"></script></head>
<body><header><h1>Cluster Watcher</h1><button id="refresh-button" type="button" title="Refresh jobs and cluster status">↻ Refresh</button></header>
<p id="service-notice" role="status"></p>
<main>
  <details id="status-pane" open><summary>Cluster Status</summary><iframe id="status-frame" title="Cluster Status"></iframe></details>
  <details id="jobs-pane" open><summary>My Jobs</summary><iframe id="jobs-frame" title="My Jobs"></iframe></details>
</main>
<dialog id="browser-dialog" aria-labelledby="browser-dialog-title"><header><h2 id="browser-dialog-title"></h2><button id="browser-dialog-close" type="button">Close</button></header><pre id="browser-dialog-body"></pre></dialog>
<dialog id="config-dialog" aria-labelledby="config-title"><header><h2 id="config-title">Configure clusters</h2><button id="config-close" type="button">Close</button></header><p id="config-path"></p><textarea id="config-text" spellcheck="false" aria-label="clusters.toml content"></textarea><p id="config-feedback" role="status"></p><div id="config-actions"><button id="config-reload" type="button">Reload from disk</button><button id="config-save" type="button">Save</button></div></dialog>
</body></html>"""


def browser_bundle() -> bytes:
    """Read the browser bundle shipped with source and PyInstaller builds."""
    return Path(__file__).with_name("browser-ui.js").read_bytes()
