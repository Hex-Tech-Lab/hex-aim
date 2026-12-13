"""
LMS sync for the family's own school account (lms.astencollege.com).

Two modes:
  login  Opens a visible browser on the LMS login page. The parent types the
         password into the school's own page. Nothing is typed by this script,
         and no password is ever read, stored or logged here. The session is kept
         in a persistent browser profile outside the repo.
  sync   Headless, unattended. Reuses that profile to read the weekly plan
         (homework, quizzes, lesson plans) and the academic reports, and saves
         them locally. Exits with code 2 when the saved session has expired, so
         the scheduler can report it instead of failing silently.

Nothing downloaded here is committed to git: reports are grade data for children.
"""
from __future__ import annotations

import argparse
import glob
import json
import re
import sys
import time
from datetime import datetime, timezone
from pathlib import Path

BASE = "https://lms.astencollege.com"
HOME = Path.home()
STATE_DIR = HOME / ".local" / "share" / "hex-aim-lms"
PROFILE_DIR = STATE_DIR / "profile"
PDF_DIR = STATE_DIR / "pdfs"
REPO_PROGRESS = Path(__file__).resolve().parents[2] / "docs" / "progress"
CHROMIUM_GLOB = str(HOME / ".cache" / "ms-playwright" / "chromium-*" / "chrome-linux64" / "chrome")

HOMEWORK_COLOR = "#3dafe3"  # Assignment, confirmed by item counts (see docs/progress/*.psv header)
QUIZ_COLOR = "#e68957"      # Quiz, exact legend match
REPORT_IDS_FILE = STATE_DIR / "report_ids.json"

CHILDREN = {"Lara": 52, "Maya": 51}  # student IDs from the parent portal (parent UID 88)
KEEP_DAYS = 250  # lifetime written for the school's sign-in cookies after login

EXIT_OK = 0
EXIT_LOGIN_NEEDED = 2
EXIT_SERVER_ERROR = 3  # school server returned an error; partial results may still be saved


def filename_from_header(text: str, fallback_id: str) -> str:
    """Build a file name from the report header, e.g. 2025-2026_S1_Assessment_Lara_Y3A.pdf
    or 2025-2026_End_of_Year_Lara.pdf. Falls back to the report ID when the header is not recognised."""
    flat = re.sub(r"\s+", " ", text)
    year = re.search(r"(\d{4})\s*/\s*(\d{4})", flat)
    kind = re.search(r"\b(S[12]\s+ASSESSMENT\s+REPORT|S[12]|End Of Year)\b", flat, re.I)
    student = re.search(r"Student Name:?\s*([A-Za-z]+)", flat)
    grade = re.search(r"Grade:?\s*Year\s*\d+\s*-\s*Y\s*(\d+)\s*([A-Z])\b", flat, re.I)
    if not (year and kind and student):
        return f"report_{fallback_id}.pdf"
    term = re.sub(r"\s+", "_", kind.group(1).strip()).replace("ASSESSMENT_REPORT", "Assessment").replace("S1_Assessment", "S1_Assessment")
    term = re.sub(r"End_Of_Year", "End_of_Year", term, flags=re.I)
    suffix = f"Y{grade.group(1)}{grade.group(2).upper()}" if grade else "NoGrade"
    return f"{year.group(1)}-{year.group(2)}_{term}_{student.group(1)}_{suffix}.pdf"


def _chromium() -> str | None:
    hits = sorted(glob.glob(CHROMIUM_GLOB))
    return hits[-1] if hits else None


def _launch(p, headless: bool):
    PROFILE_DIR.mkdir(parents=True, exist_ok=True)
    PROFILE_DIR.chmod(0o700)
    return p.chromium.launch_persistent_context(
        str(PROFILE_DIR),
        headless=headless,
        executable_path=_chromium(),
        accept_downloads=True,
    )


def login_mode() -> int:
    """Visible browser for the parent to log in by hand. Stays open until Enter is pressed in the terminal,
    so the parent can see the result. Only the dashboard counts as success; any other page does not."""
    from playwright.sync_api import sync_playwright

    with sync_playwright() as p:
        ctx = _launch(p, headless=False)
        page = ctx.new_page()
        page.goto(f"{BASE}/en/Home/Login")
        print("Log in on the school page yourself, tick 'Remember me', and wait for the parent dashboard.")
        print("Then open Weekly Plan for Lara, and Weekly Plan for Maya, from that dashboard.")
        input("When both Weekly Plan pages have loaded, press Enter here (the window stays open until then)... ")
        page.goto(f"{BASE}/en/workload/DashboardList?UseLayout=True", timeout=60_000)
        logged_in = "/Home/Login" not in page.url
        # The school sets its sign-in cookies as session cookies, which the browser drops on close.
        # Re-write them with a fixed lifetime so the next headless run can reuse the same login.
        # Whether the school's server still accepts them after that is tested by the sync, not assumed.
        keep = {"ASP.NET_SessionId", "__RequestVerificationToken", ".ASPXAUTH", "LMSCookie"}
        lifetime = time.time() + KEEP_DAYS * 86400
        school = [c for c in ctx.cookies(BASE) if c["name"] in keep]
        if school:
            ctx.add_cookies([{**c, "expires": lifetime} for c in school])
        # Names and lifetimes only, never values.
        cookies = [(c["name"], "persistent" if c["expires"] and c["expires"] > 0 else "session")
                   for c in ctx.cookies(BASE)]
        ctx.close()
    print("Cookies for the school site (name, lifetime):", cookies or "none")
    if not logged_in:
        print("Not logged in: the page redirected to the login screen. Run login again.")
        return EXIT_LOGIN_NEEDED
    if not any(life == "persistent" for _, life in cookies):
        print("Logged in for this window only: no persistent cookie was kept, so the next headless run will fail.")
        return EXIT_LOGIN_NEEDED
    print("Session saved to", PROFILE_DIR, "- a persistent cookie is present.")
    return EXIT_OK


def _logged_in(page) -> bool:
    page.goto(f"{BASE}/en/workload/DashboardList?UseLayout=True", timeout=60_000)
    return "/Home/Login" not in page.url


def sync_mode() -> int:
    from playwright.sync_api import sync_playwright

    REPO_PROGRESS.mkdir(parents=True, exist_ok=True)
    PDF_DIR.mkdir(parents=True, exist_ok=True)
    stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%MZ")

    with sync_playwright() as p:
        ctx = _launch(p, headless=True)
        page = ctx.new_page()
        if not _logged_in(page):
            ctx.close()
            print(f"{stamp} login needed: run `lms_sync.py login` once to refresh the saved session.")
            return EXIT_LOGIN_NEEDED

        # 1. Weekly plan, per child. Each child's page is opened first (the school sets the active
        #    child that way), then the same calendar JSON the page loads is read. A failed or empty
        #    child is recorded and its saved files are left unchanged.
        calendar_errors = {}
        for child, sid in CHILDREN.items():
            page.goto(f"{BASE}/en/Workload/DashboardList?Sid={sid}&UseLayout=False", timeout=60000)
            page.wait_for_timeout(2000)  # the school sets the child on the server while the page settles
            r = ctx.request.get(f"{BASE}/en/Workload/GetWorkloadList?IsSupervisor=&start=2026-08-01&end=2027-07-01")
            if not r.ok or "json" not in (r.headers.get("content-type") or ""):
                calendar_errors[child] = f"calendar HTTP {r.status}"
                continue
            plan = r.json()
            if not plan:
                calendar_errors[child] = "calendar returned no items (saved files left unchanged)"
                continue
            short = [e for e in plan if (datetime.fromisoformat(e["end"]) - datetime.fromisoformat(e["start"])).days <= 14]
            homework = sorted((e for e in short if e["color"] == HOMEWORK_COLOR), key=lambda e: (e["start"], e["id"]))
            lines = [f"# Source: lms.astencollege.com /en/Workload/GetWorkloadList (child {child}, SID {sid}), color #3dafe3 = Assignment. Synced " + stamp,
                     "# Columns: lms_id|date|teacher|title"]
            for e in homework:
                m = re.match(r"^(.*?)\s*By (.*?)\s*(DN\d)?$", re.sub(r"\s+", " ", e["title"]))
                title, by = (m.group(1), m.group(2)) if m else (e["title"], "")
                lines.append(f"{e['id']}|{e['start'][:10]}|{by}|{title.strip()}")
            (REPO_PROGRESS / f"lms_homework_{child.lower()}_latest.psv").write_text("\n".join(lines) + "\n", encoding="utf-8")
            quizzes = [{"date": e["start"][:10], "title": re.sub(r"\s+", " ", e["title"])}
                       for e in short if e["color"] == QUIZ_COLOR]
            (REPO_PROGRESS / f"lms_quizzes_{child.lower()}_latest.json").write_text(
                json.dumps({"synced": stamp, "child": child, "quizzes": quizzes}, ensure_ascii=False, indent=1) + "\n", encoding="utf-8")
            print(f"{child}: {len(homework)} homework, {len(quizzes)} quizzes")
        calendar_error = "; ".join(f"{c}: {m}" for c, m in calendar_errors.items()) or None

        # 2. Academic reports: the list page is empty for some sessions, so IDs are kept in a local file.
        ids = json.loads(REPORT_IDS_FILE.read_text()) if REPORT_IDS_FILE.exists() else []
        saved = []
        for rid in ids:
            page.goto(f"{BASE}/en/GradeReport/Reportlnk_Click?GradeReportID={rid}&SID=52&Download=False", timeout=60_000)
            frame = next((f for f in page.frames if "Reports/Grade" in f.url), None)
            if frame is None:
                continue
            resp = ctx.request.get(frame.url)
            body = resp.body()
            if not body.startswith(b"%PDF"):
                continue
            tmp = PDF_DIR / f"_tmp_{rid}.pdf"
            tmp.write_bytes(body)
            from pypdf import PdfReader
            header_text = PdfReader(str(tmp)).pages[0].extract_text() or ""
            final = PDF_DIR / filename_from_header(header_text, str(rid))
            tmp.replace(final)
            saved.append(final.name)
        ctx.close()

    if calendar_error:
        print(f"{stamp} partial: {calendar_error}; {len(saved)} reports -> {PDF_DIR}")
        return EXIT_SERVER_ERROR
    print(f"{stamp} ok: {len(homework)} homework, {len(quizzes)} quizzes, {len(saved)} reports -> {PDF_DIR}")
    return EXIT_OK


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("mode", choices=["login", "sync"])
    args = ap.parse_args()
    return login_mode() if args.mode == "login" else sync_mode()


if __name__ == "__main__":
    sys.exit(main())
