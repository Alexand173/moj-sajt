"""What the Soundcharts storage state actually contains, and whether it can log in.

The weekly capture authenticates by replaying a Playwright storage state exported
from a signed-in Soundcharts tab. Two things went wrong with that arrangement and
both were invisible until the data was already stale:

1. **The blob need not contain a session at all.** The state committed to this
   repository on 2026-11-01 holds 23 cookies and not one of them authenticates:
   `_clck`, `_clsk`, `_twpid`, `_twsid` and mixpanel are analytics, `NID` and
   `__Host-GAPS` are Google's, and the rest belong to bing, clarity.ms and twitter.
   `origins` is empty, so there is no localStorage session either. A browser
   restored from it is simply logged out — which is why the hosted capture failed
   at `Verify Soundcharts session` on 2026-12-04 while the desktop path kept working
   off the live Chrome profile.

2. **Nothing watched the expiry**, so a session that *was* valid could die between
   two Fridays without a warning.

This module answers both questions from the blob alone: does it authenticate, and
when does that end. It is pure, so both the audit CLI and the export script use the
same judgement.
"""

from __future__ import annotations

import re
from datetime import datetime, timezone
from typing import Any

APP_DOMAIN = "soundcharts"
"""Cookies and localStorage under this domain belong to the app itself."""

# The session is a `soundcharts_token` that lives exactly seven days. A warning
# threshold of seven days therefore fires on a freshly exported secret, every day,
# which is noise that teaches people to ignore the audit. Two days is late enough to
# be a real signal before a capture, and early enough to refresh calmly.
WARN_DAYS_DEFAULT = 2.0

# Names that carry a login. Next-Auth (`__Secure-next-auth.session-token`), Supabase
# (`sb-<ref>-auth-token`), Firebase, and the older generic `token`/`sid` shapes.
SESSION_COOKIE_PATTERN = re.compile(
    r"next-auth|session|token|auth|sso|jwt|^sid$|[-_.]sid$|sb-|__host-|connect\.sid",
    re.IGNORECASE,
)

# Cookies that are never a login, whatever the pattern above says. Without this the
# audit called a healthy session "expired": `_clsk` is Cloudflare analytics with a
# one-day life, so it always looked like the earliest death date.
VENDOR_COOKIE_PATTERN = re.compile(
    r"^_cl|^_ga|^_gid|^_tw|^mp_|mixpanel|^ajs_|intercom|hubspot|^__cf_bm$|^NID$|"
    r"^MUID$|clarity|^ANONCHK$|^SM$|^SRM_B$|^MR$|guest_id|personalization_id|"
    r"^muc_ads$|^CLID$|^__Host-GAPS$|^1P_JAR$|^SIDCC$",
    re.IGNORECASE,
)

# localStorage keys that carry an app login when the app keeps its session there
# instead of in a cookie (Supabase and Firebase both do).
#
# `user` is deliberately absent: it matched `ajs_user_id`, a Segment analytics id
# that Soundcharts writes on the login page before anyone signs in, so a logged-out
# state passed the export's gate and produced a secret that could not authenticate.
# Every real shape names the mechanism — `auth`, `token`, `session`, `sb-`,
# `firebase` — and none of them needs the word "user".
SESSION_STORAGE_PATTERN = re.compile(
    r"auth|token|session|sb-|firebase|jwt",
    re.IGNORECASE,
)

# Analytics libraries that write localStorage keys of their own. Same reasoning as
# VENDOR_COOKIE_PATTERN: they must never be mistaken for a session.
VENDOR_STORAGE_PATTERN = re.compile(
    r"^ajs[_:]|^mp_|^_cltk$|^_ga|^_gid|mixpanel|segment|amplitude|^dd_|hotjar",
    re.IGNORECASE,
)


def _domain(cookie: dict[str, Any]) -> str:
    return str(cookie.get("domain") or "").lower()


def _expiry(cookie: dict[str, Any]) -> datetime | None:
    """Playwright stores `expires` as a unix timestamp; -1 means a session cookie."""
    value = cookie.get("expires")
    if value is None:
        return None
    try:
        timestamp = float(value)
    except (TypeError, ValueError):
        return None
    if timestamp <= 0:
        return None
    try:
        return datetime.fromtimestamp(timestamp, tz=timezone.utc)
    except (OverflowError, OSError, ValueError):
        return None


def is_session_cookie(cookie: dict[str, Any]) -> bool:
    name = str(cookie.get("name") or "")
    if not name or VENDOR_COOKIE_PATTERN.search(name):
        return False
    return bool(SESSION_COOKIE_PATTERN.search(name))


def _storage_keys(payload: dict[str, Any], *, exclude_vendor: bool = True) -> list[str]:
    """localStorage key names recorded for the app's origin.

    `exclude_vendor` drops analytics keys (`ajs_user_id`, `mp_*`, `_cltk`). It is a
    parameter only so the report can still count everything the blob contains.
    """
    origins = payload.get("origins")
    if not isinstance(origins, list):
        return []

    keys: list[str] = []
    for entry in origins:
        if not isinstance(entry, dict):
            continue
        if APP_DOMAIN not in str(entry.get("origin") or "").lower():
            continue
        for item in entry.get("localStorage") or []:
            if not (isinstance(item, dict) and item.get("name")):
                continue
            name = str(item["name"])
            if exclude_vendor and VENDOR_STORAGE_PATTERN.search(name):
                continue
            keys.append(name)
    return keys


def storage_key_names(payload: dict[str, Any]) -> list[str]:
    """Every localStorage key the blob holds for the app, analytics included."""
    return _storage_keys(payload, exclude_vendor=False)


def summarise_session(
    payload: Any,
    *,
    now: datetime,
    warn_days: float = WARN_DAYS_DEFAULT,
) -> dict[str, Any]:
    """Decide whether a storage state can log in, and until when.

    `verdict` is one of:

      * `no-app-session` — nothing that could authenticate the app. The blob is
        unusable however recently it was exported.
      * `expired`        — the app session cookie is already in the past.
      * `expiring`       — within `warn_days`.
      * `session-only`   — the session cookie carries no expiry, so its death cannot
        be predicted; treat a later authentication failure as "refresh the secret".
      * `ok`
    """
    cookies = payload.get("cookies") if isinstance(payload, dict) else None
    if not isinstance(cookies, list):
        cookies = []

    app_cookies = [cookie for cookie in cookies if isinstance(cookie, dict) and APP_DOMAIN in _domain(cookie)]
    session_cookies = [cookie for cookie in app_cookies if is_session_cookie(cookie)]
    blob = payload if isinstance(payload, dict) else {}
    storage_keys = storage_key_names(blob)
    session_storage = [key for key in _storage_keys(blob) if SESSION_STORAGE_PATTERN.search(key)]

    has_app_session = bool(session_cookies) or bool(session_storage)

    expiries = [expiry for expiry in (_expiry(cookie) for cookie in session_cookies) if expiry is not None]
    earliest = min(expiries) if expiries else None
    days_remaining = (earliest - now).total_seconds() / 86_400 if earliest else None

    if not has_app_session:
        verdict = "no-app-session"
    elif earliest is None:
        verdict = "session-only"
    elif days_remaining <= 0:
        verdict = "expired"
    elif days_remaining <= warn_days:
        verdict = "expiring"
    else:
        verdict = "ok"

    return {
        "cookies": len(cookies),
        "appCookies": len(app_cookies),
        "sessionCookies": len(session_cookies),
        "sessionCookieNames": sorted({str(cookie.get("name")) for cookie in session_cookies}),
        "storageKeys": len(storage_keys),
        "sessionStorageKeys": sorted(set(session_storage)),
        "hasAppSession": has_app_session,
        "earliestExpiry": earliest,
        "daysRemaining": days_remaining,
        "verdict": verdict,
    }


def render(summary: dict[str, Any], *, warn_days: float, label: str) -> list[str]:
    earliest = summary["earliestExpiry"]
    remaining = summary["daysRemaining"]
    earliest_text = earliest.strftime("%Y-%m-%d %H:%M UTC") if earliest else "unknown"
    remaining_text = f"{remaining:.1f} days" if remaining is not None else "unknown"

    lines = [
        f"### Soundcharts session ({label})",
        "",
        f"- cookies in the blob: **{summary['cookies']}**, for soundcharts.com: **{summary['appCookies']}**",
        f"- cookies that can authenticate: **{summary['sessionCookies']}**"
        + (f" ({', '.join(summary['sessionCookieNames'])})" if summary["sessionCookieNames"] else ""),
        f"- localStorage entries for the app: **{summary['storageKeys']}**"
        + (f" ({', '.join(summary['sessionStorageKeys'])})" if summary["sessionStorageKeys"] else ""),
        f"- earliest session expiry: **{earliest_text}** ({remaining_text} from now)",
        f"- verdict: **{summary['verdict']}** (warn threshold {warn_days:g} days)",
    ]

    if summary["verdict"] == "no-app-session":
        lines += [
            "",
            "The blob is **not logged in**: it holds no Soundcharts session cookie and no app "
            "localStorage entry, so every chart preset would fail identically. Re-export it with "
            "`python scripts/export-soundcharts-storage-state.py`, signed in, with the chart table "
            "visible — the script now refuses to save a blob that cannot authenticate — then "
            "replace `SOUNDCHARTS_STORAGE_STATE_B64` with the contents of "
            "`.tmp/soundcharts-storage-state.b64`.",
        ]
    elif summary["verdict"] == "expired":
        lines += [
            "",
            "The stored Soundcharts session has expired, so every chart preset would fail "
            "identically. Run `python scripts/export-soundcharts-storage-state.py`, confirm the "
            "chart page in the browser it opens, then paste the contents of "
            "`.tmp/soundcharts-storage-state.b64` into the repository secret.",
        ]
    elif summary["verdict"] == "expiring":
        lines += [
            "",
            f"The session dies in {remaining_text}. Refresh `SOUNDCHARTS_STORAGE_STATE_B64` "
            "before the next weekly capture rather than after it fails.",
        ]
    elif summary["verdict"] == "session-only":
        lines += [
            "",
            "The session cookie has no expiry, so its death cannot be predicted. If the capture "
            "starts failing at `Verify Soundcharts session`, this secret is the first thing to "
            "refresh.",
        ]

    return lines
