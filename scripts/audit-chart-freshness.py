"""Report how old the chart rows are, per region the weekly run covers.

The `songs` table is written only by the chart capture. When that capture stops
succeeding, nothing else in the product complains: the region pages keep serving
whatever they last received. The chart data sat at 2026-08-12 for sixteen weeks
this way, because the only signal was a red run nobody opened.

`updated_at` is bumped on every merge upsert, so it is the honest age of a
region's chart rather than the age of its first insert.

Exits 1 when any covered region is older than the threshold, so a scheduled job
can fail loudly.

    python scripts/audit-chart-freshness.py                     # 9-day threshold
    python scripts/audit-chart-freshness.py --max-age-days=30
    python scripts/audit-chart-freshness.py --regions GERMANY
"""

from __future__ import annotations

import argparse
import json
import os
import sys
from datetime import datetime, timezone
from pathlib import Path
from urllib.error import HTTPError, URLError
from urllib.parse import urlencode
from urllib.request import Request, urlopen

COVERED_REGIONS = ("GERMANY", "FRANCE", "ITALY", "POLAND")
DEFAULT_MAX_AGE_DAYS = 9
ENV_FILES = (".env.local", ".env")


def load_local_env() -> None:
    """Read the repository env files without adding a dotenv dependency."""
    for name in ENV_FILES:
        path = Path(__file__).resolve().parents[1] / name
        if not path.is_file():
            continue
        for raw_line in path.read_text(encoding="utf-8", errors="replace").splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            key, _, value = line.partition("=")
            key = key.strip()
            if key and key not in os.environ:
                os.environ[key] = value.strip().strip('"').strip("'")


def newest_chart_update(region: str, *, base_url: str, service_key: str) -> str | None:
    query = urlencode(
        {
            "select": "updated_at",
            "region": f"eq.{region}",
            "is_chart": "eq.true",
            "order": "updated_at.desc",
            "limit": "1",
        }
    )
    request = Request(
        f"{base_url}/rest/v1/songs?{query}",
        headers={
            "apikey": service_key,
            "Authorization": f"Bearer {service_key}",
            "Accept": "application/json",
        },
    )

    try:
        with urlopen(request, timeout=30) as response:
            rows = json.loads(response.read().decode("utf-8"))
    except HTTPError as error:
        detail = error.read().decode("utf-8", errors="replace")[:300]
        raise RuntimeError(f"HTTP {error.code} reading songs for {region}: {detail}") from error
    except URLError as error:
        raise RuntimeError(f"Could not reach Supabase for {region}: {error.reason}") from error

    if not isinstance(rows, list) or not rows:
        return None
    value = rows[0].get("updated_at") if isinstance(rows[0], dict) else None
    return str(value) if value else None


def age_in_days(value: str, *, now: datetime) -> float:
    parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
    if parsed.tzinfo is None:
        parsed = parsed.replace(tzinfo=timezone.utc)
    return (now - parsed).total_seconds() / 86_400


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--max-age-days",
        type=float,
        default=float(os.getenv("CHART_MAX_AGE_DAYS", str(DEFAULT_MAX_AGE_DAYS))),
        help="Fail when a region's newest chart row is older than this.",
    )
    parser.add_argument(
        "--regions",
        default="",
        help="Comma-separated regions to check; defaults to the four the weekly run covers.",
    )
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    load_local_env()

    base_url = (os.getenv("SUPABASE_URL") or os.getenv("NEXT_PUBLIC_SUPABASE_URL") or "").strip().rstrip("/")
    service_key = os.getenv("SUPABASE_SERVICE_ROLE_KEY", "").strip()
    if not base_url or not service_key:
        print(
            "Missing SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY; cannot read chart freshness.",
            file=sys.stderr,
        )
        return 1

    regions = tuple(
        region.strip().upper() for region in args.regions.split(",") if region.strip()
    ) or COVERED_REGIONS

    now = datetime.now(timezone.utc)
    stale: list[str] = []
    print(f"Chart data age (threshold {args.max_age_days:g} days, checked {now:%Y-%m-%d %H:%M} UTC)")

    for region in regions:
        newest = newest_chart_update(region, base_url=base_url, service_key=service_key)
        if not newest:
            stale.append(region)
            print(f"  {region:<9} no chart rows at all")
            continue

        age = age_in_days(newest, now=now)
        marker = "STALE" if age > args.max_age_days else "ok"
        if marker == "STALE":
            stale.append(region)
        print(f"  {region:<9} {newest}  {age:6.1f} days  {marker}")

    if stale:
        print(
            f"STALE: {len(stale)} of {len(regions)} regions have not been updated in "
            f"{args.max_age_days:g} days ({', '.join(stale)}).",
            file=sys.stderr,
        )
        print(
            "Next: open the most recent Weekly AI Music Chart Update capture run. The "
            "Soundcharts session audit in this job says whether the stored session is "
            "still valid; if it expired, refresh SOUNDCHARTS_STORAGE_STATE_B64 with "
            "`python scripts/export-soundcharts-storage-state.py`. A stale table with a "
            "valid session means the capture itself failed, and that run's step summary "
            "names the preset and the reason.",
            file=sys.stderr,
        )
        return 1

    print(f"All {len(regions)} regions updated within {args.max_age_days:g} days.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
