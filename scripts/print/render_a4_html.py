"""Render an A4 HTML page to PDF and PNG preview with headless Chromium (Playwright).

Usage: python3 render_a4_html.py PAGE.html [--out-dir DIR]
Fails if the content spills onto a second page, so the PDF is always one A4 page.
"""
import argparse
import glob
from pathlib import Path

from playwright.sync_api import sync_playwright
from pypdf import PdfReader


def chromium_path() -> str:
    hits = sorted(glob.glob(str(Path.home() / ".cache/ms-playwright/chromium-*/chrome-linux64/chrome")))
    if not hits:
        raise SystemExit("No Playwright Chromium found; run `playwright install chromium`.")
    return hits[-1]


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("page", type=Path)
    ap.add_argument("--out-dir", type=Path, default=None)
    args = ap.parse_args()
    out_dir = args.out_dir or args.page.parent
    stem = args.page.stem
    pdf_path, png_path = out_dir / f"{stem}.pdf", out_dir / f"{stem}_preview.png"

    with sync_playwright() as p:
        browser = p.chromium.launch(executable_path=chromium_path())
        page = browser.new_page(viewport={"width": 794, "height": 1123}, device_scale_factor=2)
        page.goto(args.page.resolve().as_uri(), wait_until="networkidle", timeout=90_000)
        page.evaluate("document.fonts.ready")
        overflow = page.evaluate("document.body.scrollHeight - document.body.clientHeight")
        page.pdf(path=str(pdf_path), format="A4", print_background=True,
                 margin={"top": "0", "right": "0", "bottom": "0", "left": "0"},
                 prefer_css_page_size=True)
        page.emulate_media(media="print")
        page.screenshot(path=str(png_path), full_page=False)
        browser.close()

    pages = len(PdfReader(str(pdf_path)).pages)
    box = PdfReader(str(pdf_path)).pages[0].mediabox
    mm = (round(float(box.width) / 72 * 25.4, 1), round(float(box.height) / 72 * 25.4, 1))
    print(f"pdf pages={pages} size_mm={mm} content_overflow_px={overflow}")
    if pages != 1:
        raise SystemExit("content does not fit one A4 page: reduce text or spacing")
    print(pdf_path)
    print(png_path)


if __name__ == "__main__":
    main()
