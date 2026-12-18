"""Report whether the stored Soundcharts session can log in, and for how long.

Runs in ten seconds, before the six-hour capture, on the same blob the runner
restores. It answers the question the weekly failure could not: is the secret
logged out, expired, or fine — and if it is fine, when does it die.

    python scripts/audit-soundcharts-session.py --state .tmp/soundcharts-storage-state.json
    python scripts/audit-soundcharts-session.py --state "$RUNNER_TEMP/state.json" --warn-days 10

Exit codes: 0 when the session can authenticate (an imminent expiry is reported as
a warning), 1 when it cannot — logged out, expired, or unreadable.
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path

from soundcharts_session import WARN_DAYS_DEFAULT, render, summarise_session

FAILING_VERDICTS = ("no-app-session", "expired")


def load_state(path: Path) -> object:
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except OSError as error:
        raise SystemExit(f"Could not read the storage state at {path}: {error}") from error
    except json.JSONDecodeError as error:
        raise SystemExit(f"The storage state at {path} is not valid JSON: {error}") from error


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--state",
        default=os.getenv("AI_SCRAPER_BROWSER_STORAGE_STATE", ""),
        help="Restored Playwright storage state (defaults to $AI_SCRAPER_BROWSER_STORAGE_STATE).",
    )
    parser.add_argument(
        "--warn-days",
        type=float,
        default=WARN_DAYS_DEFAULT,
        help="Warn when the session expires within this many days.",
    )
    parser.add_argument(
        "--label",
        default="SOUNDCHARTS_STORAGE_STATE_B64",
        help="Name of the secret being audited, for the report.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if not args.state.strip():
        print(
            "No storage state given: pass --state or set AI_SCRAPER_BROWSER_STORAGE_STATE.",
            file=sys.stderr,
        )
        return 1

    path = Path(args.state).expanduser()
    if not path.is_file():
        print(
            f"The storage state was not restored: {path} does not exist. The workflow writes it "
            "from the secret before this step, so the secret is missing or the decode failed.",
            file=sys.stderr,
        )
        return 1

    summary = summarise_session(load_state(path), now=datetime.now(timezone.utc), warn_days=args.warn_days)
    lines = render(summary, warn_days=args.warn_days, label=args.label)

    failing = summary["verdict"] in FAILING_VERDICTS
    print("\n".join(lines), file=sys.stderr if failing else sys.stdout)
    return 1 if failing else 0


if __name__ == "__main__":
    raise SystemExit(main())
