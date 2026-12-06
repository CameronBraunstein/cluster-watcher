"""Browser shell for the shared VS Code sidebar renderer.

The compiled JavaScript asset is produced from ``vscode/browser-entry.js``.
It renders the same job and cluster HTML as the extension, using the existing
local JSON APIs for data and a small browser bridge for actions.
"""

from pathlib import Path


BROWSER_PAGE = Path(__file__).with_name("browser.html").read_text(encoding="utf-8")


def browser_bundle() -> bytes:
    """Read the browser bundle shipped with source and PyInstaller builds."""
    return Path(__file__).with_name("browser-ui.js").read_bytes()
