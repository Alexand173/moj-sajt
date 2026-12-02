"""Check the stored Soundcharts session before the six-hour capture starts.

The runner restores `SOUNDCHARTS_STORAGE_STATE_B64` from a repository secret.
That blob is a Google-authenticated browser session, and it expires: when it
does, every chart preset fails identically and the weekly job goes red with
nothing but `scraper exited with code 1` to show for it.

This script opens one chart URL in the same hosted Chromium the scraper uses.
A dead session is reported in about twenty seconds, with the remedy; a live one
also leaves a screenshot in the artifact folder for future triage.

Run locally before rotating the secret:

    python scripts/preflight-soundcharts-session.py
"""

from __future__ import annotations

import argparse
import sys
from pathlib import Path

try:
    from .chart_browser import ChartBrowser, ChartBrowserError
except ImportError:  # pragma: no cover - direct script execution
    from chart_browser import ChartBrowser, ChartBrowserError

PROBE_PRESET = "germany-rock"

SESSION_ACTION = (
    "Refresh SOUNDCHARTS_STORAGE_STATE_B64: run "
    "`python scripts/export-soundcharts-storage-state.py`, sign in to Soundcharts, "
    "press Enter once the chart table is visible, then paste the new base64 blob "
    "into the repository secret."
)


def probe_url() -> str:
    """Reuse the scraper's own preset URL so the probe cannot drift from it."""
    try:
        from .ai_scraper import CHART_PRESET_URLS
    except ImportError:  # pragma: no cover - direct script execution
        from ai_scraper import CHART_PRESET_URLS

    return CHART_PRESET_URLS[PROBE_PRESET]


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--url",
        default="",
        help=f"Chart URL to probe; defaults to the {PROBE_PRESET} preset.",
    )
    parser.add_argument(
        "--output-dir",
        default="",
        help="Where to keep preflight.png; skipped when empty.",
    )
    parser.add_argument(
        "--wait-seconds",
        type=float,
        default=8.0,
        help="Seconds to wait after the page loads before checking the session.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    url = args.url.strip() or probe_url()

    try:
        with ChartBrowser(headless=True) as browser:
            browser.open_chart(url, wait_seconds=max(args.wait_seconds, 0))
            if args.output_dir.strip():
                destination = Path(args.output_dir).expanduser() / "preflight.png"
                destination.parent.mkdir(parents=True, exist_ok=True)
                browser.screenshot(destination)
                print(f"Preflight screenshot: {destination}")
    except ChartBrowserError as error:
        print(f"[Preflight] Soundcharts session check failed: {error}", file=sys.stderr)
        print(f"[Preflight] {SESSION_ACTION}", file=sys.stderr)
        return 1

    print(f"[Preflight] Soundcharts session is valid; {url.split('?')[0]} rendered.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
