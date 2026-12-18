from __future__ import annotations

import unittest
from datetime import datetime, timedelta, timezone

from soundcharts_session import render, summarise_session

NOW = datetime(2026, 12, 18, 12, 0, tzinfo=timezone.utc)


def _cookie(name: str, domain: str, expires_in_days: float | None) -> dict[str, object]:
    expires = -1 if expires_in_days is None else (NOW + timedelta(days=expires_in_days)).timestamp()
    return {"name": name, "domain": domain, "path": "/", "expires": expires}


def _state(*cookies: dict[str, object], storage: list[str] | None = None) -> dict[str, object]:
    origins = []
    if storage:
        origins.append(
            {
                "origin": "https://app.soundcharts.com",
                "localStorage": [{"name": key, "value": "x"} for key in storage],
            }
        )
    return {"cookies": list(cookies), "origins": origins}


class SummariseSessionTests(unittest.TestCase):
    def summarise(self, state: dict[str, object], warn_days: float = 7.0) -> dict[str, object]:
        return summarise_session(state, now=NOW, warn_days=warn_days)

    def test_the_real_november_blob_is_reported_as_logged_out(self) -> None:
        # The state committed on 2026-11-01, verbatim: analytics, Google and ad-network
        # cookies only, with no app session and no localStorage. The hosted capture
        # could never authenticate from it, which is why the weekly job failed at
        # "Verify Soundcharts session" while the desktop path kept working.
        state = _state(
            _cookie("_clck", ".soundcharts.com", 300),
            _cookie("_clsk", ".soundcharts.com", 1),
            _cookie("_twpid", ".soundcharts.com", 300),
            _cookie("mp_41908800_mixpanel", ".soundcharts.com", 300),
            _cookie("NID", ".google.com", 140),
            _cookie("__Host-GAPS", "accounts.google.com", 350),
            _cookie("MUID", ".bing.com", 300),
            _cookie("guest_id", ".twitter.com", 300),
        )

        summary = self.summarise(state)

        self.assertEqual(summary["verdict"], "no-app-session")
        self.assertEqual(summary["appCookies"], 4)
        self.assertEqual(summary["sessionCookies"], 0)
        self.assertFalse(summary["hasAppSession"])

    def test_a_real_app_session_cookie_is_recognised(self) -> None:
        state = _state(_cookie("__Secure-next-auth.session-token", "app.soundcharts.com", 20))

        summary = self.summarise(state)

        self.assertEqual(summary["verdict"], "ok")
        self.assertEqual(summary["sessionCookieNames"], ["__Secure-next-auth.session-token"])

    def test_a_supabase_style_cookie_also_counts(self) -> None:
        state = _state(_cookie("sb-abcd-auth-token", ".soundcharts.com", 20))

        self.assertEqual(self.summarise(state)["verdict"], "ok")

    def test_analytics_cookies_never_decide_the_verdict(self) -> None:
        # `_clsk` is Cloudflare analytics with a one-day life. Counting it made a
        # healthy session look "expired" every single day.
        state = _state(
            _cookie("__Secure-next-auth.session-token", "app.soundcharts.com", 20),
            _cookie("_clsk", ".soundcharts.com", 0.5),
        )

        summary = self.summarise(state)

        self.assertEqual(summary["verdict"], "ok")
        self.assertAlmostEqual(summary["daysRemaining"], 20, places=3)

    def test_an_expired_app_session_is_expired(self) -> None:
        state = _state(_cookie("session", ".soundcharts.com", -3))

        self.assertEqual(self.summarise(state)["verdict"], "expired")

    def test_a_session_inside_the_warning_window_is_expiring(self) -> None:
        state = _state(_cookie("session", ".soundcharts.com", 3))

        summary = self.summarise(state)

        self.assertEqual(summary["verdict"], "expiring")
        self.assertAlmostEqual(summary["daysRemaining"], 3, places=3)

    def test_a_session_stored_in_localstorage_counts(self) -> None:
        # An app that keeps its login in localStorage has no cookie to inspect, so
        # questioning only cookies would call a valid blob unusable.
        state = _state(storage=["sb-abcd-auth-token"])

        summary = self.summarise(state)

        self.assertTrue(summary["hasAppSession"])
        self.assertEqual(summary["verdict"], "session-only")

    def test_unrelated_localstorage_keys_are_not_a_session(self) -> None:
        state = _state(storage=["theme", "chart-filters"])

        self.assertEqual(self.summarise(state)["verdict"], "no-app-session")

    def test_segment_analytics_alone_is_not_a_session(self) -> None:
        # The export of 2026-12-18, taken from a Chrome window that was still at the
        # Google password prompt: 23 cookies, none of them a login, and one
        # localStorage key, `ajs_user_id`, which Segment writes before anyone signs
        # in. The pattern used to accept any key containing "user", so this logged-out
        # blob was reported as `session-only` and saved as a usable secret.
        state = _state(
            _cookie("_clck", ".soundcharts.com", 300),
            _cookie("_clsk", ".soundcharts.com", 1),
            _cookie("_twpid", ".soundcharts.com", 300),
            _cookie("_twsid", ".soundcharts.com", 300),
            _cookie("mp_41908800_mixpanel", ".soundcharts.com", 300),
            _cookie("mp_41908800_session_replay", ".soundcharts.com", 400),
            _cookie("NID", ".google.com", 140),
            _cookie("__Host-GAPS", "accounts.google.com", 350),
            _cookie("MUID", ".bing.com", 300),
            _cookie("guest_id", ".twitter.com", 300),
            storage=["ajs_user_id"],
        )

        summary = self.summarise(state)

        self.assertEqual(summary["verdict"], "no-app-session")
        self.assertFalse(summary["hasAppSession"])
        self.assertEqual(summary["sessionStorageKeys"], [])
        # The report still counts everything the blob holds.
        self.assertEqual(summary["storageKeys"], 1)

    def test_a_cookie_without_expiry_is_reported_as_unpredictable(self) -> None:
        state = _state(_cookie("session", ".soundcharts.com", None))

        self.assertEqual(self.summarise(state)["verdict"], "session-only")

    def test_malformed_payloads_do_not_crash(self) -> None:
        self.assertEqual(self.summarise({})["verdict"], "no-app-session")
        self.assertEqual(summarise_session("not-an-object", now=NOW)["verdict"], "no-app-session")


class RenderTests(unittest.TestCase):
    def test_a_logged_out_blob_names_the_recovery_command(self) -> None:
        summary = summarise_session(_state(_cookie("_clsk", ".soundcharts.com", 1)), now=NOW)

        text = "\n".join(render(summary, warn_days=7.0, label="SOUNDCHARTS_STORAGE_STATE_B64"))

        self.assertIn("not logged in", text)
        self.assertIn("export-soundcharts-storage-state.py", text)
        self.assertIn("soundcharts-storage-state.b64", text)

    def test_an_expired_session_is_reported_as_expired(self) -> None:
        summary = summarise_session(_state(_cookie("session", ".soundcharts.com", -1)), now=NOW)

        text = "\n".join(render(summary, warn_days=7.0, label="x"))

        self.assertIn("expired", text)


if __name__ == "__main__":
    unittest.main()
