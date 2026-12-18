"""Deprecated: delegates to export-soundcharts-storage-state.py.

This script used to open an empty Playwright browser, ask for a manual login and
dump `context.storage_state()` to `soundcharts_state.json` with no checks. That is
how the blob committed in November 2026 came to contain 23 analytics, Google and
ad-network cookies and no Soundcharts session at all: pressing Enter before the
login had actually completed produced a file, and the file looked like success.

The export script does the same job against the saved Chrome profile, so the
existing login is reused rather than retyped, and it refuses to save a state that
cannot authenticate. Keeping both entry points alive means keeping the unsafe one,
so this file is now a shim:

    python scripts/refresh_session.py

Run it from the repository root. Close all Chrome windows first, or start Chrome
with --remote-debugging-port=9222 and the script attaches instead.
"""

from __future__ import annotations

import runpy
import sys
from pathlib import Path

EXPORT_SCRIPT = Path(__file__).with_name("export-soundcharts-storage-state.py")

if __name__ == "__main__":
    if not EXPORT_SCRIPT.is_file():
        raise SystemExit(f"Missing {EXPORT_SCRIPT.name}; run this from the repository.")
    print(f"{Path(__file__).name} now runs {EXPORT_SCRIPT.name} with --print-base64.")
    sys.argv = [str(EXPORT_SCRIPT), "--print-base64", *sys.argv[1:]]
    runpy.run_path(str(EXPORT_SCRIPT), run_name="__main__")
