"""
A4 memorisation sheet for Quran verses, one HTML file per child.

Verse text is the Quran.com glyph set (QCF4 Hafs, KFGQPC V4 page font), so the verses match the mushaf exactly.
Glyph codes come from docs/for_sharing/quran/data/takweer_81_1-6_qcf4_rows.json (page 586, from the npm package
quran-qcf4). The font is docs/for_sharing/quran/fonts/QCF4_Hafs_46_W.woff2.
Output: docs/for_sharing/quran/<surah>_<verses>_<child>.html, rendered afterwards with render_a4_html.py.

Usage
  /usr/bin/python3 scripts/print/memorise_sheet.py --child Lara
  /usr/bin/python3 scripts/print/memorise_sheet.py --child Maya
"""
from __future__ import annotations

import argparse
import json
from pathlib import Path

# Names are printed in Arabic on every page (religion and Arabic-language material).
ARABIC_NAMES = {"Lara Bakri": "لارا بكري", "Maya Bakri": "مايا بكري"}


def display_name(child: str) -> str:
    return ARABIC_NAMES.get(child, child)


OUT_DIR = Path("docs/sources/yr4-islamic-religion/unit-2/quran")
ROWS_FILE = OUT_DIR / "data" / "takweer_81_1-6_qcf4_rows.json"

# Surah At-Takwir (81), verses 1-6. Arabic text as in the Uthmani script (diacritics included).
# Meanings are written in plain Arabic for the children; they are not a translation.
SURAH = {
    "title": "سورة التكوير",
    "verses_label": "الآيات ١ – ٦",
    "verses": [
        {"n": "١", "text": "إِذَا ٱلشَّمْسُ كُوِّرَتْ", "gist": "تُلَفّ وتُطفأ"},
        {"n": "٢", "text": "وَإِذَا ٱلنُّجُومُ ٱنكَدَرَتْ", "gist": "تتساقط وتنطفئ"},
        {"n": "٣", "text": "وَإِذَا ٱلْجِبَالُ سُيِّرَتْ", "gist": "تُزال من أماكنها وتتحرك"},
        {"n": "٤", "text": "وَإِذَا ٱلْعِشَارُ عُطِّلَتْ", "gist": "تُترك بلا راعٍ"},
        {"n": "٥", "text": "وَإِذَا ٱلْوُحُوشُ حُشِرَتْ", "gist": "تُجمع معًا"},
        {"n": "٦", "text": "وَإِذَا ٱلْبِحَارُ سُجِّرَتْ", "gist": "تُوقَد وتشتعل"},
    ],
}

HTML = """<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} — {child}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Amiri+Quran&family=Cairo:wght@400;600;700;900&display=swap" rel="stylesheet">
<style>
@font-face {{ font-family: 'QCF'; src: url('fonts/QCF4_Hafs_46_W.woff2') format('woff2'); }}
@font-face {{ font-family: 'Uthmanic'; src: url('fonts/KFGQPC-Uthmanic-Script-HAFS.otf') format('opentype'); }}
@page {{ size: A4; margin: 0; }}
:root {{
  --paper: #fffdf7;
  --ink: #2b2118;
  --muted: #6b5a48;
  --gold: #b8862b;
  --green: #2f6b4f;
  --line: #d9c9a8;
}}
@media (prefers-color-scheme: dark) {{
  :root:not([data-theme="light"]) {{ --paper: #fffdf7; --ink: #2b2118; }}
}}
:root[data-theme="dark"] {{ --paper: #fffdf7; --ink: #2b2118; }}
* {{ box-sizing: border-box; margin: 0; padding: 0; }}
html, body {{ width: 210mm; height: 297mm; }}
body {{
  font-family: 'Cairo', sans-serif;
  color: var(--ink);
  background: var(--paper);
  padding: 9mm 11mm;
  overflow: hidden;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
  display: flex; flex-direction: column; gap: 3.2mm;
}}
header {{
  border: 0.6mm solid var(--gold);
  border-radius: 4mm;
  padding: 4mm 6mm;
  text-align: center;
  background: linear-gradient(180deg, #fff9ea, #fffdf7);
}}
header .kicker {{ font-size: 10pt; color: var(--muted); font-weight: 600; }}
header h1 {{ font-size: 24pt; font-weight: 900; color: var(--green); margin: 1mm 0; }}
header .verses {{ font-size: 13pt; font-weight: 700; color: var(--gold); }}
.meta {{
  display: flex; justify-content: space-between; align-items: center;
  font-size: 11pt; font-weight: 700; color: var(--muted);
}}
.meta .name {{ font-size: 15pt; color: var(--ink); }}
.verses-box {{
  border: 0.4mm solid var(--line);
  border-radius: 4mm;
  padding: 3mm 5mm;
  background: #fff;
}}
.verse {{
  display: grid;
  grid-template-columns: 22mm 1fr 52mm;
  align-items: center;
  gap: 3mm;
  padding: 2.2mm 0;
  border-bottom: 0.25mm dashed var(--line);
}}
.verse:last-child {{ border-bottom: 0; }}
.num {{
  width: 12mm; height: 12mm; border-radius: 50%;
  border: 0.6mm solid var(--gold);
  display: grid; place-items: center;
  font-size: 13pt; font-weight: 900; color: var(--gold);
  font-family: 'Cairo', sans-serif;
}}
.text {{
  font-family: 'QCF', serif;
  font-size: {verse_size}; line-height: 1.7;
  text-align: right;
  color: var(--ink);
}}
.gist {{
  font-family: '{gist_font}', sans-serif;
  font-size: {gist_size}; color: var(--muted); font-weight: 600;
  text-align: right; line-height: 1.4;
}}
.gist b {{ display: block; color: var(--green); font-size: 9pt; }}
.tips {{
  display: grid; grid-template-columns: 1fr 1fr; gap: 4mm;
}}
.card {{
  border: 0.4mm solid var(--line);
  border-radius: 4mm;
  padding: 3mm 4mm;
  background: #fff;
}}
.card h2 {{ font-size: 11pt; font-weight: 900; color: var(--green); margin-bottom: 1.5mm; }}
.card p, .card li {{ font-size: 9.5pt; line-height: 1.6; font-weight: 600; }}
.card ul {{ padding-inline-start: 4mm; }}
.pattern {{
  font-family: 'Uthmanic', 'Amiri Quran', serif; font-size: 16pt; color: var(--gold); text-align: center; margin: 1mm 0;
}}
table {{ width: 100%; border-collapse: collapse; font-size: 9pt; }}
th, td {{ border: 0.25mm solid var(--line); padding: 1.6mm 1mm; text-align: center; font-weight: 700; }}
th {{ background: #f7efdc; color: var(--green); }}
td.box {{ width: 6mm; height: 6mm; }}
.footer {{ margin-top: auto; font-size: 8.5pt; color: var(--muted); text-align: center; }}
</style>
</head>
<body>

<header>
  <div class="kicker">الدين الإسلامي · الوحدة الثانية · حفظ للاختبار</div>
  <h1>{title}</h1>
  <div class="verses">{verses_label}</div>
</header>

<div class="meta">
  <div>الاسم: <span class="name">{child}</span></div>
  <div>التاريخ: ____________</div>
</div>

<section class="verses-box" aria-label="الآيات">
{verse_rows}
</section>

<section class="tips">
  <div class="card">
    <h2>طريقة الحفظ</h2>
    <p class="pattern">وَإِذَا · وَإِذَا · وَإِذَا</p>
    <ul>
      <li>كل آية تبدأ بكلمة «إذا»، فاحفظ الترتيب: الشمس، النجوم، الجبال، العشار، الوحوش، البحار.</li>
      <li>اقرأ الآية بصوت عالٍ ٥ مرات، ثم أغمض عينيك وأعدها.</li>
      <li>اربط كل آية بصورة: شمس تُطفأ، جبال تتحرك، بحار تشتعل.</li>
    </ul>
  </div>
  <div class="card">
    <h2>خطة الليلة</h2>
    <table>
      <tr><th>الجلسة</th><th>الوقت</th><th>تمت</th></tr>
      <tr><th>١ — الآيات ١–٣</th><td></td><td class="box"></td></tr>
      <tr><th>٢ — الآيات ٤–٦</th><td></td><td class="box"></td></tr>
      <tr><th>٣ — التسميع كاملًا</th><td></td><td class="box"></td></tr>
    </table>
  </div>
</section>

<div class="footer">ضع علامة ✓ بعد كل جلسة حفظ · ردّد الآيات مع ولي الأمر قبل الاختبار</div>

</body>
</html>
"""

ROW = """  <div class="verse">
    <div class="num">{n}</div>
    <div class="text">{glyphs}</div>
    <div class="gist"><b>معنى الآية</b>{gist}</div>
  </div>"""


def verse_glyphs() -> dict[str, str]:
    """Glyph string per verse number (e.g. '1'), in reading order, end marker included."""
    data = json.loads(ROWS_FILE.read_text(encoding="utf-8"))
    out: dict[str, list[str]] = {}
    for line in data:
        for w in line["words"]:
            n = w["key"].split(":")[1]
            out.setdefault(n, []).append(chr(w["code"]))
    # Private-use glyphs are laid out left to right, so reverse each verse to read right to left
    # (first word on the right, end marker on the left, as in the mushaf).
    return {n: " ".join(reversed(chars)) for n, chars in out.items()}


DEFAULT_GIST_FONT = "Cairo"
DEFAULT_GIST_SIZE = "11pt"   # was 9.5pt; +1.5pt for readability
DEFAULT_VERSE_SIZE = "26pt"  # was 30pt; about 13% smaller


def build(child: str, gist_font: str = DEFAULT_GIST_FONT, gist_size: str = DEFAULT_GIST_SIZE,
          verse_size: str = DEFAULT_VERSE_SIZE) -> str:
    child = display_name(child)
    glyphs = verse_glyphs()
    rows = "\n".join(ROW.format(n=v["n"], gist=v["gist"], glyphs=glyphs[str(i + 1)])
                     for i, v in enumerate(SURAH["verses"]))
    return HTML.format(
        gist_font=gist_font,
        gist_size=gist_size,
        verse_size=verse_size,
        title=SURAH["title"],
        verses_label=SURAH["verses_label"],
        child=child,
        verse_rows=rows,
    )


SAMPLE_FONTS = [
    ("A", "Sakkal Majalla", "Sakkal Majalla"),
    ("B", "Cairo (current)", "Cairo"),
    ("C", "Noto Sans Arabic (clear sans)", "Noto Sans Arabic"),
]
SAMPLE_HTML = """<!doctype html>
<html lang="ar" dir="rtl">
<head><meta charset="utf-8"><title>عينات الخط — {child}</title>
<style>
@page {{ size: A4; margin: 0; }}
* {{ box-sizing: border-box; margin: 0; padding: 0; }}
html, body {{ width: 210mm; height: 297mm; }}
body {{ background: #fffdf7; color: #2b2118; padding: 14mm 16mm; overflow: hidden; }}
h1 {{ font-family: 'Cairo', sans-serif; font-size: 18pt; color: #2f6b4f; text-align: center; margin-bottom: 4mm; }}
.intro {{ font-family: 'Cairo', sans-serif; font-size: 11pt; text-align: center; color: #6b5a48; margin-bottom: 8mm; }}
.block {{ border: 0.4mm solid #d9c9a8; border-radius: 4mm; padding: 5mm; margin-bottom: 6mm; background: #fff; }}
.label {{ font-family: 'Cairo', sans-serif; font-size: 11pt; font-weight: 900; color: #b8862b; margin-bottom: 3mm; }}
.meaning {{ font-size: {gist_size}; line-height: 1.5; text-align: right; }}
.meaning b {{ display: block; font-family: 'Cairo', sans-serif; font-size: 9pt; color: #2f6b4f; margin-bottom: 1mm; }}
.sample {{ margin-top: 2mm; }}
</style></head>
<body>
<h1>{title}</h1>
<div class="intro">الاسم: {child} · عينات الخط لسطر المعنى · اختر A أو B أو C</div>
{blocks}
</body></html>
"""
SAMPLE_BLOCK = """<section class="block">
  <div class="label">{letter} — {label}</div>
  <div class="meaning" style="font-family:'{family}', sans-serif">
    <b>معنى الآية</b>{line1}
  </div>
  <div class="meaning sample" style="font-family:'{family}', sans-serif">{line2}</div>
</section>"""


def build_samples(child: str, gist_size: str = DEFAULT_GIST_SIZE) -> str:
    child = display_name(child)
    """Three font options for the meaning line, same sentence set in each (verses 1-2 meanings)."""
    meanings = [v["gist"] for v in SURAH["verses"][:2]]
    blocks = "\n".join(
        SAMPLE_BLOCK.format(letter=letter, label=label, family=family,
                            line1=meanings[0], line2=meanings[1])
        for letter, label, family in SAMPLE_FONTS
    )
    return SAMPLE_HTML.format(child=child, title=SURAH["title"], blocks=blocks, gist_size=gist_size)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--child", required=True, help="name printed on the sheet, e.g. Lara or Maya")
    ap.add_argument("--samples", action="store_true", help="write the three meaning-font samples instead of the sheet")
    args = ap.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    stem = args.child.lower().replace(' ', '_')
    if args.samples:
        out = OUT_DIR / f"takweer_1-6_{stem}_font_samples.html"
        out.write_text(build_samples(args.child), encoding="utf-8")
    else:
        out = OUT_DIR / f"takweer_1-6_{stem}.html"
        out.write_text(build(args.child), encoding="utf-8")
    print(out)


if __name__ == "__main__":
    main()
