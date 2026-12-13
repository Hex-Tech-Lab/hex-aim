"""
Keep-alive probe for the school session. Pings the school every few minutes with the saved
profile and logs what it sees, so we learn how long a parent login actually lasts and whether
regular activity keeps it alive. Never logs cookie values or page content.

Usage: lms_keepalive.py [minutes_between_pings] [total_minutes]
Log: ~/.local/share/hex-aim-lms/keepalive.log
"""
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from lms_sync import BASE, PROFILE_DIR, STATE_DIR, _launch  # noqa: E402

LOG = STATE_DIR / "keepalive.log"
CALENDAR = "/en/Workload/GetWorkloadList?IsSupervisor=&start=2026-09-01&end=2026-12-31"


def log(line: str) -> None:
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")
    with LOG.open("a", encoding="utf-8") as f:
        f.write(f"{stamp} {line}\n")
    print(stamp, line, flush=True)


def main() -> int:
    every = float(sys.argv[1]) if len(sys.argv) > 1 else 5
    total = float(sys.argv[2]) if len(sys.argv) > 2 else 120
    from playwright.sync_api import sync_playwright

    STATE_DIR.mkdir(parents=True, exist_ok=True)
    start = time.time()
    with sync_playwright() as p:
        ctx = _launch(p, headless=True)
        page = ctx.new_page()
        while time.time() - start < total * 60:
            page.goto(f"{BASE}/en/workload/DashboardList?UseLayout=True", timeout=60000)
            on_login = "/Home/Login" in page.url
            r = ctx.request.get(f"{BASE}{CALENDAR}")
            is_json = "json" in (r.headers.get("content-type") or "")
            minutes = (time.time() - start) / 60
            log(f"t+{minutes:.0f}m dashboard_login={on_login} calendar={r.status} json={is_json}")
            if on_login:
                log("session ended: sign-in page returned; stopping probe")
                break
            time.sleep(every * 60)
        ctx.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
