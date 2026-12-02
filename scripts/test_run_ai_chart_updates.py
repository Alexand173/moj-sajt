from __future__ import annotations

import importlib.util
import io
import json
import os
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from types import ModuleType
from unittest.mock import patch

# The runner keeps its dashed CLI filename, so it has to be loaded by path.
_RUNNER_PATH = Path(__file__).with_name("run-ai-chart-updates.py")


def _load_runner() -> ModuleType:
    spec = importlib.util.spec_from_file_location("run_ai_chart_updates", _RUNNER_PATH)
    if spec is None or spec.loader is None:  # pragma: no cover - broken checkout
        raise RuntimeError(f"Could not load {_RUNNER_PATH}")
    module = importlib.util.module_from_spec(spec)
    sys.modules[spec.name] = module
    spec.loader.exec_module(module)
    return module


runner = _load_runner()


def _load_scraper() -> ModuleType:
    """The scraper lives beside the tests and imports its optional deps lazily."""
    scripts_dir = str(Path(__file__).parent)
    if scripts_dir not in sys.path:
        sys.path.insert(0, scripts_dir)
    import ai_scraper

    return ai_scraper


def passed(preset: str) -> dict[str, object]:
    return {"preset": preset, "status": "passed", "rows": 50, "capturedAt": "2026-12-01T00:00:00Z"}


def failed(preset: str, failure: str = "data", detail: str = "[AI Agent] Error: table empty") -> dict[str, object]:
    return {
        "preset": preset,
        "status": "failed",
        "failure": failure,
        "reason": "scraper exited with code 1",
        "detail": detail,
        "tail": [detail],
    }


class ClassifyFailureTests(unittest.TestCase):
    def test_expired_session_is_auth(self) -> None:
        log = "[AI Agent] Error: Soundcharts redirected to authentication. Refresh the storage-state secret."
        self.assertEqual(runner.classify_failure(log), "auth")

    def test_missing_storage_state_is_auth(self) -> None:
        self.assertEqual(
            runner.classify_failure("Soundcharts browser storage state was not found: /tmp/x.json"),
            "auth",
        )

    def test_openai_key_rejection_is_auth(self) -> None:
        self.assertEqual(
            runner.classify_failure("[AI Agent] Error: OpenAI Vision request failed: Error code: 401"),
            "auth",
        )

    def test_browser_and_network_noise_is_transient(self) -> None:
        self.assertEqual(
            runner.classify_failure("Timed out opening chart URL: https://app.soundcharts.com"),
            "transient",
        )
        self.assertEqual(
            runner.classify_failure("playwright._impl._errors.TargetClosedError: Page crashed"),
            "transient",
        )

    def test_short_chart_is_data(self) -> None:
        self.assertEqual(
            runner.classify_failure("germany-rock: artifact validation failed: rows=12"),
            "data",
        )

    def test_unknown_text_stays_unknown(self) -> None:
        self.assertEqual(runner.classify_failure("something nobody wrote"), "unknown")

    def test_incomplete_chart_is_data_not_unknown(self) -> None:
        log = (
            "[AI Agent] Error: Refusing Supabase upload for incomplete chart: "
            "expected 50 rows, got 48; missing ranks=[14, 15], duplicate ranks=[], "
            "invalid ranks=[], rows without YouTube ID=0."
        )
        self.assertEqual(runner.classify_failure(log), "data")

    def test_rejected_supabase_write_is_auth(self) -> None:
        self.assertEqual(
            runner.classify_failure("[AI Agent] Error: HTTP 401 from https://x.supabase.co/rest/v1/songs"),
            "auth",
        )


class LogScanTests(unittest.TestCase):
    def test_error_is_found_even_when_stdout_lines_follow_it(self) -> None:
        with tempfile.TemporaryDirectory() as temp_dir:
            path = Path(temp_dir) / "run.log"
            lines = ["[AI Agent] Error: missing ranks=[14, 15]"]
            lines += [f"[AI Agent] YouTube embed found: Artist {n} - Song {n}" for n in range(250)]
            path.write_text("\n".join(lines), encoding="utf-8")

            detail = runner._first_meaningful_line(runner.tail_lines(path, runner.LOG_SCAN_LINES))

        self.assertEqual(detail, "[AI Agent] Error: missing ranks=[14, 15]")


def write_artifact(path: Path, *, rows: int, uploaded: int, unresolved: int = 0) -> None:
    payload_rows = [
        {
            "rank": rank,
            "title": f"Song {rank}",
            "artist_name": f"Artist {rank}",
            "youtube_id": "" if rank <= unresolved else f"video{rank}",
        }
        for rank in range(1, rows + 1)
    ]
    path.write_text(
        json.dumps({"rows": payload_rows, "uploaded_to_supabase": uploaded, "captured_at": "2026-12-02T00:00:00Z"}),
        encoding="utf-8",
    )


class ArtifactValidationTests(unittest.TestCase):
    """A missing video must not discard a whole ranked chart."""

    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.path = Path(self.temp_dir.name) / "chart-data.json"

    def test_rows_without_a_video_still_pass_and_are_reported(self) -> None:
        write_artifact(self.path, rows=5, uploaded=5, unresolved=2)

        result = runner.validate_artifact(self.path, preset="germany-rock", target_rows=5)

        self.assertEqual(result["rows"], 5)
        self.assertEqual(result["rowsWithoutYoutubeId"], 2)

    def test_a_missing_rank_still_fails(self) -> None:
        self.path.write_text(
            json.dumps(
                {
                    "rows": [
                        {"rank": 1, "youtube_id": "a"},
                        {"rank": 3, "youtube_id": "b"},
                    ],
                    "uploaded_to_supabase": 2,
                }
            ),
            encoding="utf-8",
        )

        with self.assertRaisesRegex(RuntimeError, "missing ranks"):
            runner.validate_artifact(self.path, preset="germany-rock", target_rows=2)

    def test_a_rank_collapsed_onto_a_repeated_release_is_not_a_gap(self) -> None:
        # The Italian R&B chart listed one track at ranks 8, 14 and 15; the table
        # can only store it once, so those ranks are legitimately absent.
        self.path.write_text(
            json.dumps(
                {
                    "rows": [
                        {"rank": 1, "youtube_id": "a"},
                        {"rank": 3, "youtube_id": "b"},
                    ],
                    "uploaded_to_supabase": 2,
                    "collapsed_duplicate_ranks": [2],
                }
            ),
            encoding="utf-8",
        )

        result = runner.validate_artifact(self.path, preset="italy-rb-soul", target_rows=3)

        self.assertEqual(result["rows"], 2)
        self.assertEqual(result["collapsedReleases"], 1)

    def test_a_partial_upload_still_fails(self) -> None:
        write_artifact(self.path, rows=5, uploaded=3)

        with self.assertRaisesRegex(RuntimeError, "artifact validation failed"):
            runner.validate_artifact(self.path, preset="germany-rock", target_rows=5)


class ScraperUploadGuardTests(unittest.TestCase):
    """The scraper-side guard must agree with the runner-side one."""

    def records(self, *, unresolved: int) -> list[dict[str, object]]:
        return [
            {
                "rank": rank,
                "title": f"Song {rank}",
                "artist_name": f"Artist {rank}",
                "youtube_id": "" if rank <= unresolved else f"video{rank}",
                "slika_url": "",
                "region": "GERMANY",
                "genre_id": 1,
                "genre": "rock",
            }
            for rank in range(1, 4)
        ]

    def test_unresolved_videos_are_counted_not_refused(self) -> None:
        scraper = _load_scraper()
        unresolved = scraper.validate_uploaded_chart_records(self.records(unresolved=2), target_rows=3)
        self.assertEqual(unresolved, 2)

    def test_duplicate_ranks_are_still_refused(self) -> None:
        scraper = _load_scraper()
        records = self.records(unresolved=0)
        records[2]["rank"] = 2

        with self.assertRaisesRegex(RuntimeError, "duplicate ranks"):
            scraper.validate_uploaded_chart_records(records, target_rows=3)

    def test_repeated_release_is_collapsed_and_its_rank_reported(self) -> None:
        scraper = _load_scraper()
        records = [
            {"rank": 8, "title": "Same Song", "artist_name": "Same Artist", "region": "ITALY", "genre_id": 4},
            {"rank": 9, "title": "Other", "artist_name": "Other", "region": "ITALY", "genre_id": 4},
            {"rank": 14, "title": "same song", "artist_name": "Same Artist", "region": "ITALY", "genre_id": 4},
        ]

        unique, collapsed = scraper.deduplicate_chart_records(records)

        self.assertEqual([row["rank"] for row in unique], [8, 9])
        self.assertEqual(collapsed, [14])

    def test_collapsed_ranks_satisfy_the_upload_guard(self) -> None:
        scraper = _load_scraper()
        records = self.records(unresolved=0)[:2]  # ranks 1 and 2
        records[0]["rank"] = 1
        records[1]["rank"] = 3

        unresolved = scraper.validate_uploaded_chart_records(
            records, target_rows=3, collapsed_ranks=[2]
        )
        self.assertEqual(unresolved, 0)

        with self.assertRaisesRegex(RuntimeError, "missing ranks=\\[2\\]"):
            scraper.validate_uploaded_chart_records(records, target_rows=3)

    def test_payloads_never_send_null_video_or_image(self) -> None:
        scraper = _load_scraper()
        records = self.records(unresolved=1)
        records[2]["slika_url"] = None

        payloads = scraper._song_payloads(records, year=2026)

        self.assertEqual(payloads[0]["youtube_id"], "")
        self.assertEqual(payloads[2]["slika_url"], "")


class PruneTests(unittest.TestCase):
    """Pruning must use the same key as the upsert, which is case-sensitive."""

    def test_a_case_drifted_duplicate_is_deleted(self) -> None:
        scraper = _load_scraper()
        records = [
            {
                "rank": 16,
                "title": "TSUNAMI",
                "artist_name": "wiśniosz",
                "region": "POLAND",
                "genre_id": 1,
            }
        ]
        existing = [
            {"id": "stale", "title": "TSUNAMI", "artist_name": "Wiśniosz"},
            {"id": "current", "title": "TSUNAMI", "artist_name": "wiśniosz"},
        ]
        deleted: list[str] = []

        def fake_request(url: str, *, method: str = "GET", **_kwargs):
            if method == "GET":
                return existing
            deleted.append(url)
            return None

        with patch.dict(
            os.environ,
            {"SUPABASE_URL": "https://example.supabase.co", "SUPABASE_SERVICE_ROLE_KEY": "key"},
        ), patch.object(scraper, "_http_json_request", side_effect=fake_request):
            pruned = scraper.prune_stale_chart_rows(records)

        self.assertEqual(pruned, 1)
        self.assertEqual(len(deleted), 1)
        self.assertIn("stale", deleted[0])
        self.assertNotIn("current", deleted[0])


class ResilientRunTests(unittest.TestCase):
    def setUp(self) -> None:
        self.temp_dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp_dir.cleanup)
        self.root = Path(self.temp_dir.name)
        self.summary_path = self.root / "run-summary.json"
        self.addCleanup(os.environ.pop, "GITHUB_STEP_SUMMARY", None)

    def run_main(self, argv: list[str]) -> tuple[int, str, str]:
        stdout, stderr = io.StringIO(), io.StringIO()
        with redirect_stdout(stdout), redirect_stderr(stderr):
            code = runner.main(argv)
        return code, stdout.getvalue(), stderr.getvalue()

    def base_args(self, presets: str) -> list[str]:
        return ["--presets", presets, "--output-root", str(self.root), "--max-rows", "50"]

    def test_one_bad_preset_does_not_cancel_the_rest(self) -> None:
        presets = "germany-rock,france-pop,italy-pop"
        with patch.object(
            runner,
            "run_preset",
            side_effect=[failed("germany-rock"), passed("france-pop"), passed("italy-pop")],
        ) as mocked:
            code, _stdout, stderr = self.run_main(self.base_args(presets))

        self.assertEqual(mocked.call_count, 3)
        self.assertEqual(code, 1)
        self.assertIn("2/3 charts updated", stderr)

        summary = json.loads(self.summary_path.read_text(encoding="utf-8"))
        self.assertFalse(summary["success"])
        self.assertEqual(summary["passed"], 2)
        self.assertEqual(summary["failed"], 1)
        self.assertNotIn("aborted", summary)

    def test_failed_preset_reason_is_printed_inline(self) -> None:
        with patch.object(runner, "run_preset", return_value=failed("germany-rock")):
            _code, _stdout, stderr = self.run_main(self.base_args("germany-rock,france-pop"))

        self.assertIn("FAILED germany-rock [data]", stderr)
        self.assertIn("[AI Agent] Error: table empty", stderr)

    def test_expired_session_stops_the_run_immediately(self) -> None:
        with patch.object(
            runner,
            "run_preset",
            side_effect=[failed("germany-rock", failure="auth", detail="Refresh the storage-state secret.")],
        ) as mocked:
            code, _stdout, stderr = self.run_main(self.base_args("germany-rock,france-pop,italy-pop"))

        self.assertEqual(mocked.call_count, 1, "the remaining presets must not be attempted")
        self.assertEqual(code, 1)
        self.assertIn("STOPPING", stderr)
        self.assertIn("SOUNDCHARTS_STORAGE_STATE_B64", stderr)

        summary = json.loads(self.summary_path.read_text(encoding="utf-8"))
        self.assertEqual(summary["aborted"], "auth")

    def test_all_passing_presets_exit_zero(self) -> None:
        with patch.object(runner, "run_preset", side_effect=lambda preset, **_: passed(preset)):
            code, stdout, _stderr = self.run_main(self.base_args("germany-rock,france-pop"))

        self.assertEqual(code, 0)
        self.assertIn("All 2 chart presets passed", stdout)
        summary = json.loads(self.summary_path.read_text(encoding="utf-8"))
        self.assertTrue(summary["success"])

    def test_remaining_presets_are_deferred_when_the_budget_runs_out(self) -> None:
        # The clock jumps past the budget between the first and second preset.
        clock = iter([0.0, 0.0, 10_000.0, 10_000.0, 10_000.0, 10_000.0])
        with patch.object(runner, "run_preset", side_effect=lambda preset, **_: passed(preset)), patch.object(
            runner.time, "monotonic", side_effect=lambda: next(clock, 10_000.0)
        ):
            code, _stdout, stderr = self.run_main(
                self.base_args("germany-rock,france-pop,italy-pop") + ["--budget-minutes", "1"]
            )

        self.assertEqual(code, 1)
        self.assertIn("DEFERRED", stderr)
        summary = json.loads(self.summary_path.read_text(encoding="utf-8"))
        statuses = [row["status"] for row in summary["results"]]
        self.assertEqual(statuses, ["passed", "deferred", "deferred"])

    def test_step_summary_names_the_failure_and_the_fix(self) -> None:
        summary_file = self.root / "step-summary.md"
        os.environ["GITHUB_STEP_SUMMARY"] = str(summary_file)

        with patch.object(
            runner,
            "run_preset",
            side_effect=[
                failed("germany-rock", failure="auth", detail="Refresh the storage-state secret."),
            ],
        ):
            self.run_main(self.base_args("germany-rock,france-pop"))

        written = summary_file.read_text(encoding="utf-8")
        self.assertIn("germany-rock", written)
        self.assertIn("failed (auth)", written)
        self.assertIn("Refresh SOUNDCHARTS_STORAGE_STATE_B64", written)


if __name__ == "__main__":
    unittest.main()
