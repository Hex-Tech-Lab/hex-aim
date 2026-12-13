"""
A4 lesson pages for Islamic Religion, Unit 2 (for the test): zakat conditions and the brotherhood
between the Muhajirun and the Ansar. Same design as the verse and exercise sheets. All text is Arabic.

Drafted from standard textbook content; the ministry book is the reference. Check the wording
against it before printing. The hadith to memorise is NOT written here (wording to come from the book).

Output (rendered afterwards with render_a4_html.py):
  docs/for_sharing/lessons/zakat_conditions_<child>.html
  docs/for_sharing/lessons/brotherhood_<child>.html

Usage
  /usr/bin/python3 scripts/print/lesson_sheet.py --child "Lara Bakri"
"""
from __future__ import annotations

import argparse
import os
from pathlib import Path

OUT_DIR = Path("docs/sources/yr4-islamic-religion/unit-2/lessons")

ARABIC_NAMES = {"Lara Bakri": "لارا بكري", "Maya Bakri": "مايا بكري"}


def display_name(child: str) -> str:
    return ARABIC_NAMES.get(child, child)


STYLE = """
@page { size: A4; margin: 0; }
* { box-sizing: border-box; margin: 0; padding: 0; }
html, body { width: 210mm; height: 297mm; }
body {
  font-family: 'Cairo', sans-serif; color: #2b2118; background: #fffdf7;
  padding: 9mm 11mm; overflow: hidden; display: flex; flex-direction: column; gap: 3.2mm;
  -webkit-print-color-adjust: exact; print-color-adjust: exact;
}
header { border: 0.6mm solid #b8862b; border-radius: 4mm; padding: 3mm 6mm; text-align: center;
  background: linear-gradient(180deg, #fff9ea, #fffdf7); }
header .kicker { font-size: 10pt; color: #6b5a48; font-weight: 600; }
header h1 { font-size: 19pt; font-weight: 900; color: #2f6b4f; margin: 1mm 0; }
.meta { display: flex; justify-content: space-between; font-size: 11pt; font-weight: 700; color: #6b5a48; }
.meta .name { font-size: 14pt; color: #2b2118; }
.card { border: 0.4mm solid #d9c9a8; border-radius: 4mm; padding: 3mm 5mm; background: #fff; }
.card h2 { font-size: 12pt; font-weight: 900; color: #2f6b4f; margin-bottom: 1.5mm; }
.card p { font-size: 12pt; line-height: 1.7; font-weight: 600; }
.def { background: #fff9ea; }
.def b { color: #2f7a55; }
.conds { display: grid; grid-template-columns: 1fr 1fr; gap: 2.6mm; }
.cond { border: 0.4mm solid #d9c9a8; border-radius: 3mm; padding: 2.4mm 3.4mm; background: #fff; }
.cond .num { display: inline-block; width: 7mm; height: 7mm; border-radius: 50%; border: 0.5mm solid #b8862b;
  color: #b8862b; font-weight: 900; text-align: center; line-height: 6mm; font-size: 11pt; margin-inline-end: 2mm; }
.cond h3 { display: inline; font-size: 12pt; font-weight: 900; color: #2f7a55; }
.cond p { font-size: 11.5pt; line-height: 1.6; font-weight: 600; margin-top: 1mm; }
.memo { font-size: 15pt; font-weight: 900; color: #2f7a55; text-align: center; padding: 1mm 0; }
.blank { border: 0.5mm dashed #b8862b; border-radius: 3mm; min-height: 22mm; padding: 2.4mm 3.4mm; background: #fffdf7; }
.blank p { font-size: 11pt; color: #6b5a48; font-weight: 600; }
.footer { font-size: 8.5pt; color: #6b5a48; text-align: center; }
"""

PAGE = """<!doctype html>
<html lang="ar" dir="rtl">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} — {child}</title>
<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link href="https://fonts.googleapis.com/css2?family=Cairo:wght@400;600;700;900&display=swap" rel="stylesheet">
<style>{style}</style>
</head>
<body>
<header>
  <div class="kicker">الدين الإسلامي · الوحدة الثانية · للاختبار</div>
  <h1>{title}</h1>
</header>
<div class="meta">
  <div>الاسم: <span class="name">{child}</span></div>
  <div>التاريخ: ____________</div>
</div>
{body}
<div class="footer">راجعي الدرس مع ولي الأمر قبل الاختبار</div>
</body>
</html>
"""

ZAKAT_BODY = """
<section class="card def">
  <h2>تعريف الزكاة</h2>
  <p>الزكاة <b>عبادة مالية</b> يؤديها المسلم من ماله، إيمانًا بالله تعالى، وطلبًا لثوابه، ورغبةً في جنته. وهي فريضة عظيمة في الإسلام، مثل الصلاة والصيام.</p>
</section>

<section class="card">
  <h2>شروط وجوب الزكاة (خمسة شروط)</h2>
  <div class="conds">
    <div class="cond"><span class="num">١</span><h3>الإسلام</h3>
      <p>الزكاة فريضة في أموال المسلمين فقط.</p></div>
    <div class="cond"><span class="num">٢</span><h3>الملك التام للمال</h3>
      <p>أن يكون المال مملوكًا له ملكًا تامًّا.</p></div>
    <div class="cond"><span class="num">٣</span><h3>بلوغ النصاب</h3>
      <p>الحد الأدنى: ٨٥ جرامًا من الذهب، أو ٥٩٥ جرامًا من الفضة، أو ما يعادل قيمتهما.</p></div>
    <div class="cond"><span class="num">٤</span><h3>خلوّ المال من الديون</h3>
      <p>أن يكون المال خاليًا من الديون، وفائضًا عن الحاجات الأساسية.</p></div>
    <div class="cond"><span class="num">٥</span><h3>حَوَلان الحول</h3>
      <p>مرور سنة هجرية كاملة على المال. قال ﷺ: «لا زكاة في مال حتى يحول عليه الحول» (رواه ابن ماجه).</p></div>
  </div>
  <p style="margin-top:2mm;font-size:11pt">أما الزروع والثمار فتجب زكاتها يوم الحصاد، دون انتظار مرور الحول، لقوله تعالى: «وَآتُوا حَقَّهُ يَوْمَ حَصَادِهِ» (الأنعام: ١٤١).</p>
</section>

<section class="card">
  <h2>طريقة الحفظ</h2>
  <p class="memo">إسلام · ملك · نصاب · سلامة من الدين · حول</p>
  <p>كل كلمة تذكّرك بشرط من شروط وجوب الزكاة.</p>
</section>
"""

BROTHERHOOD_BODY = """
<section class="card def">
  <h2>الفكرة الأساسية</h2>
  <p>بعد هجرة النبي ﷺ وأصحابه من مكة إلى المدينة، واجه المهاجرون صعوبات كبيرة، لأنهم تركوا ديارهم وممتلكاتهم. فسعى النبي ﷺ إلى التخفيف من مشاعر الغربة، فآخى بين <b>المهاجرين</b> و<b>الأنصار</b>، فكان لكل مهاجر أخ من الأنصار: يتقاسمان الطعام والمال، ويتعاونان في شؤون الحياة.</p>
</section>

<section class="card">
  <h2>من صور المؤاخاة</h2>
  <p>آخى النبي ﷺ بين سعد بن الربيع الأنصاري وعبد الرحمن بن عوف المهاجر. عرض سعد أن يقتسم معه ماله، لكن عبد الرحمن رفض بلطف، وطلب منه أن يرشده إلى السوق ليكسب رزقه بنفسه.</p>
</section>

<section class="card">
  <h2>الحديث المطلوب حفظه</h2>
  <p class="memo">«المسلم أخو المسلم، لا يظلمه ولا يخذله».</p>
  <p style="text-align:center;font-size:10.5pt">(متفق عليه)</p>
</section>

<section class="card">
  <h2>من آيات القرآن الكريم</h2>
  <p>قال تعالى: «إِنَّمَا الْمُؤْمِنُونَ إِخْوَةٌ» (الحجرات: ١٠)، ويمدح الله الأنصار بقوله: «يُحِبُّونَ مَنْ هَاجَرَ إِلَيْهِمْ» (الحشر: ٩).</p>
</section>

<section class="card">
  <h2>معاني المفردات</h2>
  <p style="font-size:11pt"><b>تبوّءوا الدار:</b> سكنوا المدينة (وهم الأنصار)، &nbsp; <b>خصاصة:</b> فقر واحتياج، &nbsp; <b>شُحّ النفس:</b> البخل والحرص.</p>
</section>

<section class="card">
  <h2>ما نتعلمه</h2>
  <div class="conds">
    <div class="cond"><span class="num">١</span><h3>الإيثار</h3><p>أن نقدّم غيرنا على أنفسنا.</p></div>
    <div class="cond"><span class="num">٢</span><h3>الأخوّة في الله</h3><p>أن نحب إخواننا في الإسلام.</p></div>
    <div class="cond"><span class="num">٣</span><h3>التعاون</h3><p>أن نساعد من يحتاج إلى المساعدة.</p></div>
    <div class="cond"><span class="num">٤</span><h3>الكرم</h3><p>أن نبذل من مالنا وجهدنا في الخير.</p></div>
  </div>
</section>
"""

PAGES = {
    "zakat_conditions": ("شروط الزكاة", ZAKAT_BODY),
    "brotherhood": ("المؤاخاة بين المهاجرين والأنصار", BROTHERHOOD_BODY),
}


def build(key: str, child: str) -> str:
    title, body = PAGES[key]
    return PAGE.format(title=title, child=display_name(child), style=STYLE, body=body)



LETTERS = ["أ", "ب", "ج", "د", "هـ"]

# One exercise per section. fills: (stem, answer, options). matches: (term, meaning).
# order: index into matches for the shuffled meaning bank (letters on the page).
EXERCISES = {
    "zakat_exercise": {
        "title": "تمرين: شروط الزكاة",
        "fills": [
            ("الزكاة عبادة", "مالية", ["مالية", "بدنية", "قولية"]),
            ("الشرط الأول لوجوب الزكاة:", "الإسلام", ["الإسلام", "النصاب", "الحول"]),
            ("حَوَلان الحول: مرور سنة", "هجرية", ["هجرية", "ميلادية", "شمسية"]),
            ("النصاب من الذهب:", "٨٥", ["٨٥", "٥٩٥", "٢٥٠"]),
            ("الزروع والثمار تُخرَج زكاتها يوم", "الحصاد", ["الحصاد", "العيد", "الجمعة"]),
        ],
        "matches": [
            ("الإسلام", "الزكاة فريضة في أموال المسلمين فقط"),
            ("الملك التام", "أن يكون المال ملكًا تامًّا له"),
            ("بلوغ النصاب", "أن يبلغ المال الحد الأدنى الذي تجب فيه الزكاة"),
            ("خلوّ المال من الديون", "أن يكون المال خاليًا من الديون وفائضًا عن الحاجات"),
            ("حَوَلان الحول", "مرور سنة هجرية كاملة على المال"),
        ],
        "order": [2, 4, 0, 3, 1],
        "match_heading": "صِلي الشرط بوصفه",
        "match_how": "اكتبي حرف الوصف الصحيح في المربع أمام كل شرط.",
        "match_col": "الشرط",
    },
    "brotherhood_exercise": {
        "title": "تمرين: المؤاخاة بين المهاجرين والأنصار",
        "fills": [
            ("آخى النبي ﷺ بين المهاجرين و", "الأنصار", ["الأنصار", "الأعراب", "الجيران"]),
            ("المسلم أخو المسلم، لا", "يظلمه", ["يظلمه", "يزوره", "يعرفه"]),
            ("قال تعالى: إنما المؤمنون", "إخوة", ["إخوة", "أعداء", "شركاء"]),
            ("طلب عبد الرحمن بن عوف من أخيه سعد أن يدله على", "السوق", ["السوق", "المسجد", "البيت"]),
        ],
        "matches": [
            ("تبوّءوا الدار", "سكنوا المدينة"),
            ("خصاصة", "فقر واحتياج"),
            ("شُحّ النفس", "البخل والحرص"),
            ("الإيثار", "تقديم غيرنا على أنفسنا"),
        ],
        "order": [2, 0, 3, 1],
        "match_heading": "صِلي الكلمة بمعناها",
        "match_how": "اكتبي حرف المعنى الصحيح في المربع أمام كل كلمة.",
        "match_col": "الكلمة",
    },
}

EX_CSS = """
.fill { list-style: none; }
.fill li { font-size: 11pt; font-weight: 700; margin-bottom: 0.8mm; }
.fill .fill-blank { display: inline-block; min-width: 30mm; border-bottom: 0.4mm solid #2b2118; margin: 0 2mm; text-align: center; }
.fill .opts { font-size: 10pt; font-weight: 600; color: #6b5a48; }
table { width: 100%; border-collapse: collapse; }
td { border-bottom: 0.25mm dashed #d9c9a8; padding: 0.6mm 1mm; vertical-align: middle; font-size: 10.5pt; }
td.n { width: 8mm; font-weight: 900; color: #b8862b; }
td.box { width: 13mm; }
td.box .cell { display: inline-block; width: 9mm; height: 7mm; border: 0.5mm solid #2b2118; border-radius: 1.2mm; text-align: center; line-height: 7mm; vertical-align: middle; }
.ans { display: none; font-weight: 900; }
.key .ans { display: inline; color: #2f7a55; font-size: 13pt; }
.key .fill-blank { border-bottom-color: #2f7a55; }
.key td.box .cell { border-color: #2f7a55; background: #eef7f1; }
.bank-note { font-size: 10pt; font-weight: 600; color: #6b5a48; margin-bottom: 1mm; }
body { gap: 2mm; padding: 6mm 10mm; }
.card { padding: 2mm 4mm; }
.card h2 { margin-bottom: 0.8mm; font-size: 11pt; }
"""


def build_exercise(name: str, child: str, key: bool = False) -> str:
    ex = EXERCISES[name]
    child = display_name(child)
    fill_rows = "\n".join(
        f'<li>{stem} <span class="fill-blank"><span class="ans">{ans}</span></span> '
        f'<span class="opts">({" · ".join(opts)})</span></li>'
        for stem, ans, opts in ex["fills"]
    )
    order = ex["order"]
    rows = "\n".join(
        f'<tr><td class="n">{i + 1}</td><td class="w" style="font-size:11.5pt;font-weight:700">{term}</td>'
        f'<td class="box"><span class="cell"><span class="ans">{LETTERS[order.index(i)]}</span></span></td></tr>'
        for i, (term, _m) in enumerate(ex["matches"])
    )
    bank = "\n".join(
        f'<tr><td class="n">{LETTERS[j]}</td><td class="m" style="font-size:11pt">{ex["matches"][idx][1]}</td></tr>'
        for j, idx in enumerate(order)
    )
    body = f"""
<section class="card">
  <h2>التمرين الأول: أكملي الفراغ</h2>
  <p class="bank-note">اختاري الكلمة المناسبة من بين الكلمات الثلاث واكتبيها في الفراغ.</p>
  <ol class="fill">
{fill_rows}
  </ol>
</section>
<section class="card">
  <h2>التمرين الثاني: {ex["match_heading"]}</h2>
  <p class="bank-note">{ex["match_how"]}</p>
  <table>
{rows}
  </table>
  <table style="margin-top:2mm">
{bank}
  </table>
</section>
"""
    html = PAGE.format(title=ex["title"], child=child, style=STYLE + EX_CSS, body=body)
    if key:
        html = html.replace("<body>", '<body class="key">', 1)
    return html


def write(path: Path, text: str) -> None:
    tmp = path.with_suffix(".html.tmp")
    tmp.write_text(text, encoding="utf-8")
    os.replace(tmp, path)


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--child", required=True)
    ap.add_argument("--out-dir", type=Path, default=OUT_DIR, help="where to write the HTML (keep child files out of the public repo)")
    args = ap.parse_args()
    out_dir = args.out_dir
    out_dir.mkdir(parents=True, exist_ok=True)
    stem = args.child.lower().replace(" ", "_")
    for key in PAGES:
        out = out_dir / f"{key}_{stem}.html"
        write(out, build(key, args.child))
        print(out)
    for name in EXERCISES:
        out = out_dir / f"{name}_{stem}.html"
        key_out = out_dir / f"{name}_{stem}_KEY.html"
        write(out, build_exercise(name, args.child, key=False))
        write(key_out, build_exercise(name, args.child, key=True))
        print(out)
        print(key_out)


if __name__ == "__main__":
    main()
