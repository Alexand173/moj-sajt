"""Export a manually authenticated Soundcharts Playwright storage state.

Run locally, complete the login in the visible browser, and press Enter after
the chart page is accessible. Treat the output as a password and never commit
or print it.
"""

from __future__ import annotations

import argparse
import base64
import json
import os
from datetime import datetime, timezone
from pathlib import Path

from playwright.sync_api import Error as PlaywrightError, sync_playwright

from soundcharts_session import WARN_DAYS_DEFAULT, render, summarise_session


OUTPUT = Path(".tmp/soundcharts-storage-state.json")
# The secret is this file's contents, base64-encoded. Writing it beside the JSON
# means a refresh is one copy-paste instead of a hand-run base64 command — the
# missing step that made rotating the session a chore, so it was not done.
BASE64_OUTPUT = Path(".tmp/soundcharts-storage-state.b64")
CHROME_USER_DATA_DIR = Path(
    os.getenv("LOCALAPPDATA", str(Path.home() / "AppData" / "Local"))
) / "Google" / "Chrome" / "User Data"
# Profile 1 is the Chrome profile mapped to okrenisebre@gmail.com.
CHROME_PROFILE_DIR = os.getenv("SOUNDCHARTS_CHROME_PROFILE", "Profile 1")
EXPECTED_CHROME_EMAIL = os.getenv(
    "SOUNDCHARTS_CHROME_EMAIL", "okrenisebre@gmail.com"
).strip().lower()
CONFIGURED_CHROME_CDP_URL = os.getenv("SOUNDCHARTS_CHROME_CDP_URL", "").strip()
DEFAULT_CHROME_CDP_URL = "http://127.0.0.1:9222"
GERMANY_ROCK_URL = (
    "https://app.soundcharts.com/app/market/tracks?filters="
    "eyJzIjoiY3VzdG9tLnNjX3RyZW5kaW5nX3Njb3JlfGRlc2N8bW9udGh8dG90YWwiLCJmIjp7"
    "ImZjIjoiREUiLCJmdHNnIjoicm9jayIsImZyZCI6IkxUXzYiLCJkc3RyOjppbiI6WyJBTEwiXSw"
    "iZmFyZyI6InJvY2sifSwibWkiOltbImF1ZGllbmNlLnNwb3RpZnkudG90YWwiLHsibW0iOiIifV1dfQ%3D%3D"
)


def verify_chrome_profile() -> None:
    local_state_path = CHROME_USER_DATA_DIR / "Local State"
    try:
        local_state = json.loads(local_state_path.read_text(encoding="utf-8"))
    except (OSError, json.JSONDecodeError) as error:
        raise SystemExit(f"Could not read Chrome profile metadata: {local_state_path}") from error

    profile = local_state.get("profile", {}).get("info_cache", {}).get(CHROME_PROFILE_DIR, {})
    actual_email = str(profile.get("user_name") or "").strip().lower()
    if actual_email != EXPECTED_CHROME_EMAIL:
        raise SystemExit(
            f"Chrome profile {CHROME_PROFILE_DIR!r} is mapped to {actual_email or 'no Gmail account'}, "
            f"not {EXPECTED_CHROME_EMAIL}. Set SOUNDCHARTS_CHROME_PROFILE to the correct profile."
        )


with sync_playwright() as playwright:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument(
        "--print-base64",
        action="store_true",
        help="Also print the base64 blob, for pasting straight into the repository secret.",
    )
    args = parser.parse_args()

    persistent_context = False
    browser = None
    cdp_url = CONFIGURED_CHROME_CDP_URL or DEFAULT_CHROME_CDP_URL

    # Automatically attach when Chrome was started with port 9222. If the
    # port is not available, fall back to reopening Profile 1 after validating
    # that it belongs to okrenisebre@gmail.com.
    try:
        browser = playwright.chromium.connect_over_cdp(cdp_url)
    except PlaywrightError as error:
        if CONFIGURED_CHROME_CDP_URL:
            raise SystemExit(
                f"Could not attach to Google Chrome at {CONFIGURED_CHROME_CDP_URL}. "
                "Start Chrome with --remote-debugging-port and try again."
            ) from error

    if browser is not None:
        contexts = browser.contexts
        if not contexts:
            raise SystemExit("Connected to Chrome, but no browser context is available.")
        context = contexts[0]
    else:
        # Default mode: reopen the user's saved Chrome profile after all Chrome
        # windows are closed. Existing Google/Soundcharts cookies are reused;
        # no empty isolated login session is created.
        verify_chrome_profile()
        try:
            context = playwright.chromium.launch_persistent_context(
                user_data_dir=str(CHROME_USER_DATA_DIR),
                channel="chrome",
                headless=False,
                args=[f"--profile-directory={CHROME_PROFILE_DIR}"],
                viewport={"width": 1440, "height": 1000},
            )
        except PlaywrightError as error:
            raise SystemExit(
                "Could not open the saved Chrome profile. Close all Chrome windows "
                "or start Chrome with --remote-debugging-port=9222."
            ) from error
        persistent_context = True

    pages = context.pages
    page = next((candidate for candidate in pages if "soundcharts.com" in candidate.url), None)
    if page is None:
        page = pages[0] if pages else context.new_page()
    page.goto(GERMANY_ROCK_URL, wait_until="domcontentloaded", timeout=60_000)
    input("Confirm the already logged-in Germany Rock page, then press Enter here: ")
    OUTPUT.parent.mkdir(parents=True, exist_ok=True)
    context.storage_state(path=str(OUTPUT))
    if persistent_context:
        context.close()
    else:
        browser.close()

# Refuse to hand over a blob that cannot log in. The state committed in November
# held 23 cookies — analytics, Google and ad-network ones — and no Soundcharts
# session at all, so the hosted capture could never authenticate while the export
# reported success.
summary = summarise_session(
    json.loads(OUTPUT.read_text(encoding="utf-8")),
    now=datetime.now(timezone.utc),
)
if not summary["hasAppSession"]:
    OUTPUT.unlink(missing_ok=True)
    print(
        "The exported state is not logged in: no Soundcharts session cookie and no app "
        f"localStorage entry among {summary['cookies']} cookies.\n"
        "Sign in to Soundcharts in the browser this script opened, wait until the chart "
        "table is visible, and run it again. Nothing was saved.",
    )
    raise SystemExit(1)

for line in render(summary, warn_days=WARN_DAYS_DEFAULT, label="freshly exported"):
    print(line)

encoded = base64.b64encode(OUTPUT.read_bytes())
BASE64_OUTPUT.write_bytes(encoded)

print(f"Saved browser storage state to {OUTPUT.resolve()}")
print(f"Base64 blob (the SOUNDCHARTS_STORAGE_STATE_B64 secret): {BASE64_OUTPUT.resolve()}")
print("Both files are gitignored under .tmp/; never commit them.")
if args.print_base64:
    print(encoded.decode("ascii"))
