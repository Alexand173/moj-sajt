"""Run the OpenAI Vision chart scraper sequentially for GitHub Actions.

The hosted mode uses Playwright Chromium with an encrypted Soundcharts storage
state. It keeps screenshot-based AI scraping sequential and writes isolated
logs/artifacts per preset. The scraper still reads each supplied chart URL from
top to bottom and never uses a Soundcharts API.

A single bad preset must not cancel the other twenty-three. Run #31
(2026-11-28) stopped on its first preset, `germany-rock`, and returned
immediately: none of the twenty-four charts reached the `songs` table. Because
the schedule offered one attempt per week, the table did not move for sixteen
weeks while every run reported the same unhelpful line.

So the run now:
  * records a failed preset and moves on to the next one;
  * classifies the failure from the preset's own log (auth, transient, data);
  * stops early only for `auth`, where every remaining preset would fail the
    same way, and says which secret to refresh;
  * writes the pass/fail table to the job summary and the reason inline.

Exit code stays non-zero when anything failed, so the run is still visibly red.
"""

from __future__ import annotations

import argparse
import json
import os
import signal
import subprocess
import sys
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

SUPPORTED_PRESETS = (
    "germany-rock",
    "germany-pop",
    "germany-hip-hop",
    "germany-rb-soul",
    "germany-metal",
    "germany-dance-electronic",
    "france-rock",
    "france-pop",
    "france-hip-hop",
    "france-rb-soul",
    "france-metal",
    "france-dance-electronic",
    "italy-rock",
    "italy-pop",
    "italy-hip-hop",
    "italy-rb-soul",
    "italy-metal",
    "italy-dance-electronic",
    "poland-rock",
    "poland-pop",
    "poland-hip-hop",
    "poland-rb-soul",
    "poland-metal",
    "poland-dance-electronic",
)

# Failure families, in match order. The markers are the scraper's and the
# browser bridge's own wording, read out of the preset log — the only place the
# reason is ever written.
FAILURE_MARKERS: tuple[tuple[str, tuple[str, ...]], ...] = (
    (
        "auth",
        (
            "refresh the storage-state secret",
            "redirected to authentication",
            "session is unavailable",
            "storage state was not found",
            "storage state is not valid json",
            "must be a json object",
            "incorrect api key",
            "invalid_api_key",
            "error code: 401",
            "insufficient_quota",
            "exceeded your current quota",
            "http 401 from",
            "http 403 from",
        ),
    ),
    (
        "transient",
        (
            "timed out",
            "timeout",
            "net::err_",
            "econnreset",
            "connection reset",
            "connection refused",
            "target closed",
            "targetclosederror",
            "browser has been closed",
            "executable doesn't exist",
            "could not start hosted chromium",
            "could not reach",
            "service unavailable",
            "gateway timeout",
            "http 500",
            "http 502",
            "http 503",
            "http 504",
            "invalid chart partition",
        ),
    ),
    (
        "data",
        (
            "artifact validation failed",
            "does not contain a rows array",
            "returned no chart rows",
            "returned invalid coordinates",
            "table is still loading",
            "did not create",
            "uploaded_to_supabase",
            # Vision missed a row or two while paging the table, so the chart is
            # genuinely short and the scraper refuses to write it. That is a
            # capture problem to retry, not a session problem.
            "refusing supabase upload for incomplete chart",
            "missing ranks=",
        ),
    ),
)

# How much of a preset log to scan for the reason. A fifty-row chart writes a few
# hundred lines of YouTube output, and stderr can land before any of it.
LOG_SCAN_LINES = 600

AUTH_ACTION = (
    "Refresh SOUNDCHARTS_STORAGE_STATE_B64: run "
    "`python scripts/export-soundcharts-storage-state.py`, sign in to Soundcharts, "
    "press Enter once the chart table is visible, then paste the new base64 blob "
    "into the repository secret. Remaining presets were skipped because they would "
    "fail the same way."
)

READY_TO_PUSH_ACTION = (
    "The Soundcharts session and the chart URLs are working, so this is a capture "
    "problem: open the preset's run.log artifact and look for the last `[AI Agent]` line."
)


def parse_presets(value: str | None) -> list[str]:
    requested = [item.strip().lower() for item in (value or "").split(",") if item.strip()]
    if not requested:
        return list(SUPPORTED_PRESETS)

    unsupported = sorted(set(requested) - set(SUPPORTED_PRESETS))
    if unsupported:
        raise ValueError(
            "Unsupported preset(s): "
            + ", ".join(unsupported)
            + ". Supported presets: "
            + ", ".join(SUPPORTED_PRESETS)
        )
    return requested


def output_root() -> Path:
    configured = os.getenv("AI_SCRAPER_OUTPUT_ROOT", "").strip()
    if configured:
        return Path(configured).expanduser().resolve()

    runner_temp = os.getenv("RUNNER_TEMP", "").strip()
    base = Path(runner_temp) if runner_temp else Path(".tmp")
    timestamp = datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ")
    return (base / "musictop-ai-scraper" / timestamp).resolve()


def classify_failure(text: str) -> str:
    """Name the family a failed preset belongs to: auth, transient, data, unknown."""
    haystack = (text or "").lower()
    for kind, markers in FAILURE_MARKERS:
        if any(marker in haystack for marker in markers):
            return kind
    return "unknown"


def validate_artifact(path: Path, *, preset: str, target_rows: int) -> dict[str, Any]:
    if not path.exists():
        raise RuntimeError(f"{preset}: scraper did not create {path}.")

    try:
        artifact = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError as error:
        raise RuntimeError(f"{preset}: invalid JSON artifact: {error}") from error

    rows = artifact.get("rows") if isinstance(artifact, dict) else None
    if not isinstance(rows, list):
        raise RuntimeError(f"{preset}: artifact does not contain a rows array.")

    ranks: list[int] = []
    invalid_rank_rows = 0
    for row in rows:
        if not isinstance(row, dict) or row.get("rank") is None:
            invalid_rank_rows += 1
            continue
        try:
            ranks.append(int(row["rank"]))
        except (TypeError, ValueError):
            invalid_rank_rows += 1

    # A trending chart lists one release more than once; the songs table holds it
    # once, so those ranks are collapsed deliberately and are not a gap.
    collapsed = {
        int(rank)
        for rank in (artifact.get("collapsed_duplicate_ranks") or [])
        if isinstance(rank, (int, str)) and str(rank).lstrip("-").isdigit()
    }
    expected_ranks = [rank for rank in range(1, target_rows + 1) if rank not in collapsed]
    duplicate_ranks = sorted({rank for rank in ranks if ranks.count(rank) > 1})
    missing_ranks = sorted(set(expected_ranks) - set(ranks))
    rows_without_youtube = sum(
        1
        for row in rows
        if not isinstance(row, dict) or not str(row.get("youtube_id") or "").strip()
    )

    # A missing video does not invalidate a ranked chart: the YouTube Data API
    # allows roughly a hundred searches a day, so anything beyond that falls back
    # to public search and some lookups come back empty. Refusing the upload then
    # discarded every other row of that chart. The rank structure has to be whole;
    # the video is an enrichment that a later run can fill in.
    if (
        len(rows) != len(expected_ranks)
        or sorted(ranks) != expected_ranks
        or invalid_rank_rows
        or duplicate_ranks
        or missing_ranks
        or artifact.get("uploaded_to_supabase") != len(expected_ranks)
    ):
        raise RuntimeError(
            f"{preset}: artifact validation failed: rows={len(rows)}, "
            f"invalid rank rows={invalid_rank_rows}, missing ranks={missing_ranks}, "
            f"duplicate ranks={duplicate_ranks}, uploaded={artifact.get('uploaded_to_supabase')}."
        )

    if rows_without_youtube:
        print(
            f"[{preset}] WARNING: {rows_without_youtube}/{len(expected_ranks)} rows uploaded "
            "without a YouTube ID.",
            flush=True,
        )

    if collapsed:
        print(
            f"[{preset}] {len(collapsed)} rank(s) {sorted(collapsed)} repeated a song already "
            "in the chart and were collapsed.",
            flush=True,
        )

    return {
        "preset": preset,
        "artifact": str(path),
        "rows": len(rows),
        "ranks": f"1-{target_rows}",
        "collapsedReleases": len(collapsed),
        "rowsWithoutYoutubeId": rows_without_youtube,
        "uploadedToSupabase": artifact.get("uploaded_to_supabase"),
        "capturedAt": artifact.get("captured_at"),
    }


def write_summary(path: Path, summary: dict[str, Any]) -> None:
    path.write_text(json.dumps(summary, ensure_ascii=False, indent=2), encoding="utf-8")


def tail_lines(path: Path, count: int = 12) -> list[str]:
    if not path.exists():
        return []
    return path.read_text(encoding="utf-8", errors="replace").splitlines()[-count:]


def _kill_process_tree(process: subprocess.Popen[Any]) -> None:
    """Kill a timed-out preset and the Chromium it started.

    `subprocess.run` only kills the direct child. A surviving Chromium keeps a
    session open and makes the very next preset fail, so the whole group goes.
    """
    try:
        if os.name == "nt":
            process.kill()
        else:
            os.killpg(os.getpgid(process.pid), signal.SIGKILL)
    except (OSError, ProcessLookupError):
        try:
            process.kill()
        except OSError:
            pass

    try:
        process.wait(timeout=15)
    except subprocess.TimeoutExpired:
        pass


def _first_meaningful_line(lines: list[str]) -> str:
    """The scraper writes its reason on stderr as `[AI Agent] Error: ...`."""
    for line in reversed(lines):
        stripped = line.strip()
        if stripped.startswith("[AI Agent] Error:"):
            return stripped
    for line in reversed(lines):
        stripped = line.strip()
        if stripped:
            return stripped
    return "no output was written"


def run_preset(
    preset: str,
    *,
    index: int,
    total: int,
    args: argparse.Namespace,
    root: Path,
    scraper_path: Path,
    repository_root: Path,
) -> dict[str, Any]:
    """Capture one preset, retrying it, and return its result record."""
    preset_root = root / preset
    preset_root.mkdir(parents=True, exist_ok=True)
    log_path = preset_root / "run.log"
    artifact_path = preset_root / "chart-data.json"
    command = [
        sys.executable,
        str(scraper_path),
        "--preset",
        preset,
        "--upload",
        "--replace-chart",
        "--output-dir",
        str(preset_root),
        "--wait-seconds",
        str(args.wait_seconds),
        "--max-rows",
        str(args.max_rows),
    ]

    reason = "the scraper did not run"
    failure = "unknown"

    for attempt in range(1, args.attempts + 1):
        artifact_path.unlink(missing_ok=True)
        print(f"[{index}/{total}] START {preset} (attempt {attempt}/{args.attempts})", flush=True)

        returncode: int | None = None
        timed_out = False
        popen_options: dict[str, Any] = {}
        if os.name != "nt":
            # Its own process group, so a timeout can take Chromium down with it.
            popen_options["start_new_session"] = True

        with log_path.open("w", encoding="utf-8") as log:
            process = subprocess.Popen(
                command,
                cwd=repository_root,
                env=os.environ.copy(),
                stdout=log,
                stderr=subprocess.STDOUT,
                **popen_options,
            )
            try:
                returncode = process.wait(timeout=args.preset_timeout_seconds)
            except subprocess.TimeoutExpired:
                # A wedged browser must not eat the whole job budget.
                timed_out = True
                _kill_process_tree(process)

        if timed_out:
            reason = f"preset exceeded its {args.preset_timeout_seconds:.0f}s time limit"
            failure = "transient"
        elif returncode == 0:
            try:
                result = validate_artifact(artifact_path, preset=preset, target_rows=args.max_rows)
            except RuntimeError as error:
                reason = str(error)
                failure = "data"
            else:
                result["status"] = "passed"
                result["attempt"] = attempt
                result["log"] = str(log_path)
                return result
        else:
            reason = f"scraper exited with code {returncode}"
            failure = classify_failure("\n".join(tail_lines(log_path, LOG_SCAN_LINES)))

        print(f"[{index}/{total}] RETRY {preset}: {reason}", flush=True)

    tail = tail_lines(log_path, 12)
    # The scraper's reason goes to stderr, which flushes ahead of buffered
    # stdout: in one real failure the error line sat above the YouTube lines that
    # followed it, so a twelve-line tail showed only video lookups. Scan the file.
    scanned = tail_lines(log_path, LOG_SCAN_LINES)
    if failure == "unknown":
        failure = classify_failure("\n".join(scanned))

    return {
        "preset": preset,
        "status": "failed",
        "attempts": args.attempts,
        "failure": failure,
        "reason": reason,
        "detail": _first_meaningful_line(scanned),
        "log": str(log_path),
        "tail": tail,
    }


def _escape_cell(value: object) -> str:
    return str(value).replace("|", "\\|").replace("\n", " ").strip() or "—"


def write_step_summary(summary_path: Path, summary: dict[str, Any]) -> None:
    """Publish the result table where the engineer actually looks: the job page."""
    destination = os.getenv("GITHUB_STEP_SUMMARY", "").strip()
    if not destination:
        return

    results = summary.get("results") or []
    passed = [row for row in results if row.get("status") == "passed"]
    failed = [row for row in results if row.get("status") == "failed"]
    deferred = [row for row in results if row.get("status") == "deferred"]

    lines = [
        "## Music chart update",
        "",
        f"**{len(passed)} passed · {len(failed)} failed · {len(deferred)} deferred** "
        f"of {len(summary.get('presets') or [])} presets · rows per chart: {summary.get('targetRows')}",
        "",
    ]

    if failed or deferred:
        lines.extend(
            [
                "| Preset | Result | Reason |",
                "| --- | --- | --- |",
            ]
        )
        for row in failed:
            lines.append(
                f"| `{_escape_cell(row.get('preset'))}` | failed ({_escape_cell(row.get('failure'))}) "
                f"| {_escape_cell(row.get('detail') or row.get('reason'))} |"
            )
        for row in deferred:
            lines.append(
                f"| `{_escape_cell(row.get('preset'))}` | deferred | {_escape_cell(row.get('reason'))} |"
            )
        lines.append("")
        lines.append(
            f"**Action:** {AUTH_ACTION if summary.get('aborted') == 'auth' else READY_TO_PUSH_ACTION}"
        )
    else:
        lines.append("Every chart reached the `songs` table.")
        lines.append("")
        lines.append("| Preset | Rows | Rows without video | Captured |")
        lines.append("| --- | --- | --- | --- |")
        for row in passed:
            lines.append(
                f"| `{_escape_cell(row.get('preset'))}` | {_escape_cell(row.get('rows'))} "
                f"| {_escape_cell(row.get('rowsWithoutYoutubeId', 0))} "
                f"| {_escape_cell(row.get('capturedAt'))} |"
            )

    lines.append("")
    lines.append(f"Run summary: `{summary_path}`")

    with open(destination, "a", encoding="utf-8") as handle:
        handle.write("\n".join(lines) + "\n")


def build_parser() -> argparse.ArgumentParser:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--presets",
        default=os.getenv("AI_SCRAPER_PRESETS", ""),
        help="Comma-separated preset list; defaults to all supported country charts.",
    )
    parser.add_argument(
        "--output-root",
        default=os.getenv("AI_SCRAPER_OUTPUT_ROOT", ""),
        help="Root directory for logs and chart artifacts.",
    )
    parser.add_argument(
        "--wait-seconds",
        type=float,
        default=float(os.getenv("AI_SCRAPER_WAIT_SECONDS", "15")),
        help="Seconds to wait for Soundcharts after opening each preset.",
    )
    parser.add_argument(
        "--max-rows",
        type=int,
        default=int(os.getenv("AI_SCRAPER_MAX_ROWS", "50")),
        help="Required rows per chart; uploads fail when the chart is incomplete.",
    )
    parser.add_argument(
        "--attempts",
        type=int,
        default=int(os.getenv("AI_SCRAPER_ATTEMPTS", "2")),
        help="Fresh attempts per preset when a GUI capture or validation fails.",
    )
    parser.add_argument(
        "--preset-timeout-seconds",
        type=float,
        default=float(os.getenv("AI_SCRAPER_PRESET_TIMEOUT_SECONDS", "1800")),
        help="Kill one preset after this many seconds and carry on with the next.",
    )
    parser.add_argument(
        "--budget-minutes",
        type=float,
        default=float(os.getenv("AI_SCRAPER_BUDGET_MINUTES", "300")),
        help=(
            "Stop starting new presets after this many minutes and record the rest as "
            "deferred. Keep it below the workflow timeout so the summary is written."
        ),
    )
    parser.add_argument(
        "--fail-fast",
        action="store_true",
        help="Stop at the first failed preset instead of continuing (local debugging).",
    )
    parser.add_argument("--list-presets", action="store_true", help="Print supported presets and exit.")
    return parser


def main(argv: list[str] | None = None) -> int:
    args = build_parser().parse_args(argv)
    if args.list_presets:
        print("\n".join(SUPPORTED_PRESETS))
        return 0
    if args.max_rows < 1:
        raise ValueError("--max-rows must be greater than zero.")
    if args.attempts < 1:
        raise ValueError("--attempts must be greater than zero.")
    if args.wait_seconds < 0:
        raise ValueError("--wait-seconds cannot be negative.")
    if args.preset_timeout_seconds <= 0:
        raise ValueError("--preset-timeout-seconds must be greater than zero.")
    if args.budget_minutes < 0:
        raise ValueError("--budget-minutes cannot be negative.")

    presets = parse_presets(args.presets)
    root = Path(args.output_root).expanduser().resolve() if args.output_root else output_root()
    root.mkdir(parents=True, exist_ok=True)
    scraper_path = Path(__file__).with_name("ai_scraper.py").resolve()
    repository_root = scraper_path.parents[1]
    summary_path = root / "run-summary.json"
    summary: dict[str, Any] = {
        "startedAt": datetime.now(timezone.utc).isoformat(),
        "targetRows": args.max_rows,
        "presets": presets,
        "results": [],
        "success": False,
    }
    results: list[dict[str, Any]] = summary["results"]
    deadline = (
        time.monotonic() + args.budget_minutes * 60 if args.budget_minutes > 0 else None
    )

    def finish() -> int:
        passed = [row for row in results if row.get("status") == "passed"]
        failed = [row for row in results if row.get("status") == "failed"]
        deferred = [row for row in results if row.get("status") == "deferred"]
        summary["success"] = not failed and not deferred and len(passed) == len(presets)
        summary["passed"], summary["failed"], summary["deferred"] = (
            len(passed),
            len(failed),
            len(deferred),
        )
        summary["finishedAt"] = datetime.now(timezone.utc).isoformat()
        write_summary(summary_path, summary)
        write_step_summary(summary_path, summary)

        if summary["success"]:
            print(f"All {len(presets)} chart presets passed: {summary_path}", flush=True)
            return 0

        print(
            f"{len(passed)}/{len(presets)} charts updated; "
            f"{len(failed)} failed, {len(deferred)} deferred. Summary: {summary_path}",
            file=sys.stderr,
            flush=True,
        )
        if summary.get("aborted") == "auth":
            print(f"Session problem: {AUTH_ACTION}", file=sys.stderr, flush=True)
        return 1

    try:
        for index, preset in enumerate(presets, start=1):
            if deadline is not None and time.monotonic() >= deadline:
                remaining = presets[index - 1 :]
                results.extend(
                    {
                        "preset": name,
                        "status": "deferred",
                        "reason": (
                            f"the {args.budget_minutes:g}-minute run budget was used up "
                            "before this preset started"
                        ),
                    }
                    for name in remaining
                )
                print(
                    f"[{index}/{len(presets)}] DEFERRED {len(remaining)} preset(s): "
                    "run budget exhausted",
                    file=sys.stderr,
                    flush=True,
                )
                break

            result = run_preset(
                preset,
                index=index,
                total=len(presets),
                args=args,
                root=root,
                scraper_path=scraper_path,
                repository_root=repository_root,
            )
            results.append(result)
            write_summary(summary_path, summary)

            if result["status"] == "passed":
                # Report what landed, not the target: a repeated release or a
                # short capture legitimately writes fewer rows than max_rows.
                collapsed = result.get("collapsedReleases") or 0
                suffix = f" ({collapsed} repeated release(s) collapsed)" if collapsed else ""
                print(
                    f"[{index}/{len(presets)}] PASS {preset}: {result['rows']} rows{suffix}",
                    flush=True,
                )
                continue

            print(
                f"[{index}/{len(presets)}] FAILED {preset} [{result.get('failure')}]: "
                f"{result.get('reason')}",
                file=sys.stderr,
                flush=True,
            )
            for line in result.get("tail") or []:
                print(f"    {line}", file=sys.stderr, flush=True)

            if result.get("failure") == "auth":
                summary["aborted"] = "auth"
                print(
                    f"[{index}/{len(presets)}] STOPPING: the Soundcharts session is rejected, "
                    "so the remaining presets would fail identically.",
                    file=sys.stderr,
                    flush=True,
                )
                break

            if args.fail_fast:
                print("--fail-fast is set, so the remaining presets are skipped.", file=sys.stderr)
                break

        return finish()
    except Exception as error:
        summary["error"] = str(error)
        summary["finishedAt"] = datetime.now(timezone.utc).isoformat()
        write_summary(summary_path, summary)
        write_step_summary(summary_path, summary)
        print(f"Chart update failed: {error}", file=sys.stderr, flush=True)
        return 1


if __name__ == "__main__":
    raise SystemExit(main())
