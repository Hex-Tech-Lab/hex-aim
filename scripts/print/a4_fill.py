"""
Fill an image to a true A4 page at 300 dpi and write a PNG and a PDF.

Modes
  extend (default)  Scale the picture to the full A4 height, then extend the left and right
                    edges with the picture's own edge colour, softened at the seam. Nothing
                    in the picture is cropped.
  crop              Scale to the full A4 width and crop the top and bottom equally. Keeps the
                    picture's proportions but cuts content at the top and bottom.

Output size is exactly 2480 x 3508 px (A4 at 300 dpi). The PDF is written with img2pdf and set to
exactly 210 x 297 mm, so it prints at A4 size. Full bleed means the picture touches every edge of
the sheet; most desktop printers cannot print to the edge, so a few millimetres at each edge
will be trimmed by the printer. Use --margin-mm to scale the picture inside a white border
instead when that matters.

Usage
  python3 a4_fill.py INPUT.png [--mode extend|crop] [--margin-mm 0] [--out-dir DIR]
"""
from __future__ import annotations

import argparse
from pathlib import Path

import img2pdf
import numpy as np
from PIL import Image, ImageFilter

DPI = 300
A4_MM = (210.0, 297.0)
A4_PX = (round(A4_MM[0] / 25.4 * DPI), round(A4_MM[1] / 25.4 * DPI))  # (2480, 3508)
SEAM_PX = 30          # width of the softened band either side of the join
EDGE_SAMPLE_PX = 12   # columns used to sample the edge colour per row


def fit_extend(img: Image.Image, width: int, height: int) -> np.ndarray:
    scale = height / img.height
    new_w = round(img.width * scale)
    pic = np.asarray(img.resize((new_w, height), Image.Resampling.LANCZOS), dtype=np.uint8)
    pad = width - new_w
    if pad < 0:
        raise ValueError("picture is wider than A4 at this height; use --mode crop")
    left, right = pad // 2, pad - pad // 2
    canvas = np.empty((height, width, 3), dtype=np.uint8)
    canvas[:, left:left + new_w] = pic
    # Median of the outermost columns, per row: the edge colour, without picking up single-pixel noise.
    left_edge = np.median(pic[:, :EDGE_SAMPLE_PX], axis=1).astype(np.uint8)
    right_edge = np.median(pic[:, -EDGE_SAMPLE_PX:], axis=1).astype(np.uint8)
    canvas[:, :left] = left_edge[:, None, :]
    canvas[:, left + new_w:] = right_edge[:, None, :]
    # Soften each join so the extension blends into the picture instead of showing a hard line.
    for x0 in (left, left + new_w):
        lo, hi = max(0, x0 - SEAM_PX), min(width, x0 + SEAM_PX)
        band = Image.fromarray(canvas[:, lo:hi]).filter(ImageFilter.GaussianBlur(radius=SEAM_PX / 3))
        canvas[:, lo:hi] = np.asarray(band, dtype=np.uint8)
    return canvas


def fit_crop(img: Image.Image, width: int, height: int) -> np.ndarray:
    scale = width / img.width
    new_h = round(img.height * scale)
    pic = img.resize((width, new_h), Image.Resampling.LANCZOS)
    top = (new_h - height) // 2
    return np.asarray(pic.crop((0, top, width, top + height)), dtype=np.uint8)


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument("input", type=Path)
    ap.add_argument("--mode", choices=["extend", "crop"], default="extend")
    ap.add_argument("--margin-mm", type=float, default=0.0,
                    help="white border in mm on every side (0 = full bleed)")
    ap.add_argument("--out-dir", type=Path, default=None)
    args = ap.parse_args()

    img = Image.open(args.input).convert("RGB")
    out_dir = args.out_dir or args.input.parent
    stem = args.input.stem + "_A4" + ("" if args.margin_mm == 0 else f"_margin{args.margin_mm:g}mm")

    width, height = A4_PX
    if args.margin_mm > 0:
        m = round(args.margin_mm / 25.4 * DPI)
        inner_w, inner_h = width - 2 * m, height - 2 * m
    else:
        m, inner_w, inner_h = 0, width, height

    fit = fit_extend if args.mode == "extend" else fit_crop
    picture = fit(img, inner_w, inner_h)
    canvas = np.full((height, width, 3), 255, dtype=np.uint8)
    canvas[m:m + inner_h, m:m + inner_w] = picture
    result = Image.fromarray(canvas)

    png_path = out_dir / f"{stem}.png"
    pdf_path = out_dir / f"{stem}.pdf"
    result.save(png_path, dpi=(DPI, DPI), optimize=True)

    layout = img2pdf.get_layout_fun((img2pdf.mm_to_pt(A4_MM[0]), img2pdf.mm_to_pt(A4_MM[1])))
    pdf_path.write_bytes(img2pdf.convert(str(png_path), layout_fun=layout))
    print(f"{png_path}  {width}x{height}px")
    print(f"{pdf_path}  A4 {A4_MM[0]:g}x{A4_MM[1]:g} mm")


if __name__ == "__main__":
    main()
