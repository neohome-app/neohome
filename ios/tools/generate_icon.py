#!/usr/bin/env python3
"""Icône de l'app iPhone (1024 × 1024, opaque, sans coins arrondis : iOS les ajoute).

Reprend le dessin de web/public/favicon.svg : la maison claire et la flamme braise
sur fond basalte. Usage : python3 ios/tools/generate_icon.py
(Pillow nécessaire : pip install pillow)
"""
from pathlib import Path

from PIL import Image, ImageDraw

SIZE = 1024
SS = 4  # suréchantillonnage pour des bords lisses
BG = (0x1B, 0x24, 0x30)
HOUSE = (0xF3, 0xF5, 0xF8)
EMBER = (0xFF, 0x6B, 0x2C)

# Le favicon est dessiné sur 64 unités ; on agrandit un peu le motif (l'icône iOS est pleine page).
SCALE = SIZE * SS / 64 * 1.05
OFFSET = (SIZE * SS - 64 * SCALE) / 2
# Le motif occupe y = 15…53 : on le recentre verticalement.
SHIFT_Y = -2


def pt(x: float, y: float) -> tuple[float, float]:
    return (OFFSET + x * SCALE, OFFSET + (y + SHIFT_Y) * SCALE)


def segment(a, b, steps):
    return [(a[0] + (b[0] - a[0]) * i / steps, a[1] + (b[1] - a[1]) * i / steps) for i in range(steps + 1)]


def arc(cx, cy, r, start_deg, end_deg, steps=40):
    import math

    return [(cx + r * math.cos(math.radians(start_deg + (end_deg - start_deg) * i / steps)), cy + r * math.sin(math.radians(start_deg + (end_deg - start_deg) * i / steps))) for i in range(steps + 1)]


def cubic(p0, p1, p2, p3, steps=40):
    out = []
    for i in range(steps + 1):
        t = i / steps
        a = (1 - t) ** 3
        b = 3 * (1 - t) ** 2 * t
        c = 3 * (1 - t) * t ** 2
        d = t ** 3
        out.append((a * p0[0] + b * p1[0] + c * p2[0] + d * p3[0], a * p0[1] + b * p1[1] + c * p2[1] + d * p3[1]))
    return out


def main() -> None:
    img = Image.new("RGB", (SIZE * SS, SIZE * SS), BG)
    draw = ImageDraw.Draw(img)

    # Maison : M14 33 32 17l18 16v15a3 3 0 0 1-3 3H17a3 3 0 0 1-3-3Z (trait de 4)
    # Tracé au « pinceau rond » : des disques serrés le long du chemin (jointures arrondies comme le SVG).
    path = []
    path += segment((14, 33), (32, 17), 400)
    path += segment((32, 17), (50, 33), 400)
    path += segment((50, 33), (50, 48), 300)
    path += arc(47, 48, 3, 0, 90)
    path += segment((47, 51), (17, 51), 600)
    path += arc(17, 48, 3, 90, 180)
    path += segment((14, 48), (14, 33), 300)
    r = 2 * SCALE
    for x, y in (pt(px, py) for px, py in path):
        draw.ellipse((x - r, y - r, x + r, y + r), fill=HOUSE)

    # Flamme : M32 47c-4 0-6.5-2.7-6.5-6 0-4.6 6.5-9.5 6.5-9.5s6.5 4.9 6.5 9.5c0 3.3-2.5 6-6.5 6Z
    flame = []
    flame += cubic((32, 47), (28, 47), (25.5, 44.3), (25.5, 41))
    flame += cubic((25.5, 41), (25.5, 36.4), (32, 31.5), (32, 31.5))
    flame += cubic((32, 31.5), (32, 31.5), (38.5, 36.4), (38.5, 41))
    flame += cubic((38.5, 41), (38.5, 44.3), (36, 47), (32, 47))
    draw.polygon([pt(x, y) for x, y in flame], fill=EMBER)

    out = Path(__file__).resolve().parent.parent / "NeoHome" / "Assets.xcassets" / "AppIcon.appiconset" / "AppIcon.png"
    img.resize((SIZE, SIZE), Image.LANCZOS).save(out, "PNG")
    print(f"Icône écrite : {out}")


if __name__ == "__main__":
    main()
