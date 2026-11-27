"""Generates the PNG app icons (same drawing as icons/icon.svg). Needs Pillow.

Usage: python tools/make-icons.py
"""
from pathlib import Path
from PIL import Image, ImageDraw

ROOT = Path(__file__).resolve().parent.parent / "icons"
ACCENT = (15, 107, 88, 255)


def draw(size, maskable=False):
    s = 4  # supersample for smooth edges
    big = size * s
    img = Image.new("RGBA", (big, big), (0, 0, 0, 0))
    d = ImageDraw.Draw(img)
    if maskable:
        d.rectangle([0, 0, big, big], fill=ACCENT)
        scale = big / 64 * 0.72
        off = (big - 64 * scale) / 2
    else:
        d.rounded_rectangle([0, 0, big - 1, big - 1], radius=int(big * 15 / 64), fill=ACCENT)
        scale = big / 64
        off = 0
    w = max(1, int(5 * scale))

    def p(x, y):
        return (off + x * scale, off + y * scale)

    for line in ([(16, 24), (46, 24)], [(38, 16), (46, 24), (38, 32)], [(48, 40), (18, 40)], [(26, 32), (18, 40), (26, 48)]):
        pts = [p(*pt) for pt in line]
        d.line(pts, fill="white", width=w, joint="curve")
        for pt in (pts[0], pts[-1]):
            r = w / 2
            d.ellipse([pt[0] - r, pt[1] - r, pt[0] + r, pt[1] + r], fill="white")
    return img.resize((size, size), Image.LANCZOS)


if __name__ == "__main__":
    draw(192).save(ROOT / "icon-192.png", optimize=True)
    draw(512).save(ROOT / "icon-512.png", optimize=True)
    draw(512, maskable=True).save(ROOT / "icon-maskable-512.png", optimize=True)
    draw(180, maskable=True).convert("RGB").save(ROOT / "apple-touch-icon.png", optimize=True)
    print("icons written to", ROOT)
