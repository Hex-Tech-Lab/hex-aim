"""
A4 exercise page for Surah At-Takwir (81), verses 1-6, one HTML per child, plus an answer key.

Three exercise types, all from the verse vocabulary:
  1. Fill in the blank: choose the right word from three options for each sentence.
  2. Match and mix: write the letter of the word that fits each meaning sentence.
  3. Word meaning: write the letter of the meaning that fits each word.

Output (rendered afterwards with render_a4_html.py):
  docs/for_sharing/quran/exercises_takweer_1-6_<child>.html         (student page)
  docs/for_sharing/quran/exercises_takweer_1-6_<child>_KEY.html     (answer key, same page with answers)

Usage
  /usr/bin/python3 scripts/print/exercise_sheet.py --child "Lara Bakri"
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path

# Names are printed in Arabic on every page (religion and Arabic-language material).
ARABIC_NAMES = {"Lara Bakri": "لارا بكري", "Maya Bakri": "مايا بكري"}


def display_name(child: str) -> str:
    return ARABIC_NAMES.get(child, child)


OUT_DIR = Path("docs/sources/yr4-islamic-religion/unit-2/quran")
LETTERS = ["أ", "ب", "ج", "د", "هـ", "و"]

# 1. Fill in the blank: sentence stem, then the word that fits (first item of options is the answer).
FILL = [
    ("إِذَا ٱلشَّمْسُ", "كُوِّرَتْ", ["كُوِّرَتْ", "حُشِرَتْ", "سُجِّرَتْ"]),
    ("وَإِذَا ٱلنُّجُومُ", "انكَدَرَتْ", ["عُطِّلَتْ", "انكَدَرَتْ", "سُيِّرَتْ"]),
    ("وَإِذَا ٱلْجِبَالُ", "سُيِّرَتْ", ["حُشِرَتْ", "سُجِّرَتْ", "سُيِّرَتْ"]),
    ("وَإِذَا ٱلْعِشَارُ", "عُطِّلَتْ", ["انكَدَرَتْ", "عُطِّلَتْ", "كُوِّرَتْ"]),
    ("وَإِذَا ٱلْبِحَارُ", "سُجِّرَتْ", ["سُجِّرَتْ", "سُيِّرَتْ", "حُشِرَتْ"]),
]

# 2. Match and mix: meaning sentence and the word it describes (in verse order).
MATCH = [
    ("تُلَفّ وتُطفأ", "كُوِّرَتْ"),
    ("تتساقط وتنطفئ", "انكَدَرَتْ"),
    ("تُزال من أماكنها وتتحرك", "سُيِّرَتْ"),
    ("تُترك بلا راعٍ", "عُطِّلَتْ"),
    ("تُجمع معًا", "حُشِرَتْ"),
    ("تُوقَد وتشتعل", "سُجِّرَتْ"),
]

# 3. Word meaning: word and its meaning (in verse order).
MEANING = [
    ("الْعِشَارُ", "النوق الحوامل التي قَرُب ولادتها"),
    ("الْوُحُوشُ", "الحيوانات البرية المتوحشة"),
    ("الْبِحَارُ", "المياه الواسعة المالحة"),
    ("النُّجُومُ", "الأجرام المضيئة في السماء"),
    ("الْجِبَالُ", "المرتفعات الصخرية الكبيرة"),
    ("الشَّمْسُ", "النجم الذي يضيء النهار"),
]

# Shuffled order for the right-hand column (index into the list), so the answer is not in order.
MATCH_WORD_ORDER = [3, 0, 5, 1, 4, 2]       # word bank for exercise 2
MEANING_ORDER = [4, 1, 5, 0, 3, 2]          # meaning bank for exercise 3

STYLE = """
@page { size: A4; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 210mm; height: 297mm; }
body {
  font-family: 'Cairo', sans-serif; color: #2b2118; background: #fffdf7;
  padding: 7mm 10mm; overflow: hidden; display: flex; flex-direction: column; gap: 2.4mm;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
header { border: 0.6mm solid #b8862b; border-radius: 4mm; padding: 2mm 6mm; text-align: center;
  background: linear-gradient(180deg, #fff9ea, #fffdf7); }
header .kicker { font-size: 10pt; color: #6b5a48; font-weight: 600; }
header h1 { font-size: 17pt; font-weight: 900; color: #2f6b4f; margin: 0.5mm 0; }
.meta { display: flex; justify-content: space-between; font-size: 11pt; font-weight: 700; color: #6b5a48; }
.meta .name { font-size: 14pt; color: #2b2118; }
.ex { border: 0.4mm solid #d9c9a8; border-radius: 4mm; padding: 2.4mm 4.5mm; background: #fff; }
.ex h2 { font-size: 11pt; font-weight: 900; color: #2f6b4f; margin-bottom: 0.6mm; }
.ex .how { font-size: 9pt; font-weight: 600; color: #6b5a48; margin-bottom: 1mm; }
.fill { list-style: none; }
.fill li { font-size: 12.5pt; font-weight: 700; margin-bottom: 1.2mm; }
.fill .blank { display: inline-block; min-width: 36mm; border-bottom: 0.4mm solid #2b2118; margin: 0 2mm; text-align: center; }
.fill .opts { font-size: 10pt; font-weight: 600; color: #6b5a48; }
.two { display: grid; grid-template-columns: 1fr 1fr; gap: 4mm; }
.cols { display: grid; grid-template-columns: 1fr 1fr; gap: 3mm; }
table { width: 100%; border-collapse: collapse; }
td { border-bottom: 0.25mm dashed #d9c9a8; padding: 0.6mm 1mm; vertical-align: middle; font-size: 10pt; }
td.n { width: 8mm; font-weight: 900; color: #b8862b; }
td.box { width: 12mm; }
td.box .cell { display: inline-block; width: 10mm; height: 8mm; border: 0.5mm solid #2b2118; border-radius: 1.2mm; text-align: center; line-height: 8mm; vertical-align: middle; }
td.w { font-size: 13pt; font-weight: 700; }
td.m { font-size: 11pt; font-weight: 600; }
.bank td.w { font-size: 12pt; }
.footer { font-size: 8pt; color: #6b5a48; text-align: center; }
.ans { display: none; font-weight: 900; }
.key .ans { display: inline; color: #2f7a55; font-size: 13pt; }
.key .blank { border-bottom-color: #2f7a55; }
.key td.box .cell { border-color: #2f7a55; background: #eef7f1; }
"""

PAGE = """<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>تمارين سورة التكوير — {child}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;900&display=swap" rel="stylesheet">
<style>{style}</style>
</head>
<body class="{body_class}">
<header>
  <div class="kicker">الدين الإسلامي · الوحدة الثانية · تمارين على سورة التكوير ١–٦</div>
  <h1>سورة التكوير ١–٦</h1>
</header>
<div class="meta">
  <div>الاسم: <span class="name">{child}</span></div>
  <div>التاريخ: ____________</div>
</div>

<section class="ex">
  <h2>التمرين الأول: أكملي الفراغ</h2>
  <div class="how">اختاري الكلمة المناسبة من بين الكلمات الثلاث واكتبيها في الفراغ.</div>
  <ol class="fill">
{fill_rows}
  </ol>
</section>

<div class="two" style="margin-top:0">
  <section class="ex">
    <h2>التمرين الثاني: اختاري الكلمة المناسبة للجملة</h2>
    <div class="how">اكتبي حرف الكلمة الصحيحة في المربع أمام كل جملة.</div>
    <table>
{match_rows}
    </table>
    <table class="bank" style="margin-top:1.2mm">
{match_bank}
    </table>
  </section>
  <section class="ex">
    <h2>التمرين الثالث: معاني الكلمات</h2>
    <div class="how">اكتبي حرف المعنى الصحيح في المربع أمام كل كلمة.</div>
    <table>
{meaning_rows}
    </table>
    <table class="bank" style="margin-top:1.2mm">
{meaning_bank}
    </table>
  </section>
</div>

<div class="footer">راجعي الإجابات مع ولي الأمر · بعد الانتهاء تحققي من حفظ الآيات ١–٦</div>
</body>
</html>
"""


def build(child: str, key: bool = False) -> str:
    child = display_name(child)
    fill_rows = "\n".join(
        f'    <li>{stem} <span class="blank"><span class="ans">{ans}</span></span> '
        f'<span class="opts">({" · ".join(opts)})</span></li>'
        for stem, ans, opts in FILL
    )

    # Exercise 2: sentences in order; the word bank is shuffled and lettered.
    match_rows = "\n".join(
        f'      <tr><td class="n">{i + 1}</td><td class="m">{sentence}</td>'
        f'<td class="box"><span class="cell"><span class="ans">{LETTERS[MATCH_WORD_ORDER.index(i)]}</span></span></td></tr>'
        for i, (sentence, _word) in enumerate(MATCH)
    )
    match_bank = "\n".join(
        f'      <tr><td class="n">{LETTERS[j]}</td><td class="w">{MATCH[idx][1]}</td></tr>'
        for j, idx in enumerate(MATCH_WORD_ORDER)
    )

    # Exercise 3: words in order; the meaning bank is shuffled and lettered.
    meaning_rows = "\n".join(
        f'      <tr><td class="n">{i + 1}</td><td class="w">{word}</td>'
        f'<td class="box"><span class="cell"><span class="ans">{LETTERS[MEANING_ORDER.index(i)]}</span></span></td></tr>'
        for i, (word, _meaning) in enumerate(MEANING)
    )
    # The meaning bank is the lettered list under the words, so it is shown here as a second table.
    meaning_bank = "\n".join(
        f'      <tr><td class="n">{LETTERS[j]}</td><td class="m">{MEANING[idx][1]}</td></tr>'
        for j, idx in enumerate(MEANING_ORDER)
    )

    return PAGE.format(
        child=child,
        style=STYLE,
        body_class="key" if key else "",
        fill_rows=fill_rows,
        match_rows=match_rows,
        match_bank=match_bank,
        meaning_rows=meaning_rows,
        meaning_bank=meaning_bank,
    )


def write(path: Path, text: str) -> None:
    tmp = path.with_suffix(".html.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--child", default="Lara Bakri")
    args = ap.parse_args()
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    stem = args.child.lower().replace(" ", "_")
    student = OUT_DIR / f"exercises_takweer_1-6_{stem}.html"
    key = OUT_DIR / f"exercises_takweer_1-6_{stem}_KEY.html"
    write(student, build(args.child, key=False))
    write(key, build(args.child, key=True))
    print(student)
    print(key)


if __name__ == "__main__":
    main()
