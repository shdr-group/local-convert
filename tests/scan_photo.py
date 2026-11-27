"""Synthetic "phone photos" of a document for the scanner smoke test (Pillow only).

A white A4 page with a title and dark text lines, warped by a perspective onto a
darker textured table, with a soft shadow gradient across the page and sensor
noise. Returns the true page corners so the test can check detection.
"""
from PIL import Image, ImageChops, ImageDraw, ImageFilter, ImageFont


def _solve(a, b):
    """Gaussian elimination for the 8x8 perspective system."""
    n = len(b)
    m = [row[:] + [b[i]] for i, row in enumerate(a)]
    for c in range(n):
        piv = max(range(c, n), key=lambda r: abs(m[r][c]))
        m[c], m[piv] = m[piv], m[c]
        for r in range(n):
            if r != c:
                f = m[r][c] / m[c][c]
                for k in range(c, n + 1):
                    m[r][k] -= f * m[c][k]
    return [m[i][n] / m[i][i] for i in range(n)]


def _perspective_coeffs(dst, src):
    """Coefficients for Image.transform(PERSPECTIVE): maps output points `dst` to input points `src`."""
    a, b = [], []
    for (x, y), (u, v) in zip(dst, src):
        a.append([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.append(u)
        a.append([0, 0, 0, x, y, 1, -v * x, -v * y]); b.append(v)
    return _solve(a, b)


def project_a4(size, rx, ry, rz, dist=560, shift=(0, 0), focal=1.1):
    """Corners of an A4 sheet seen by a pinhole camera (tilts in radians), TL, TR, BR, BL."""
    import math
    W, H = size
    f = focal * W
    out = []
    for x, y in ((0, 0), (210, 0), (210, 297), (0, 297)):
        p = [x - 105 + shift[0], y - 148.5 + shift[1], 0.0]
        for a, i, j in ((rx, 1, 2), (ry, 0, 2), (rz, 0, 1)):
            c, s = math.cos(a), math.sin(a)
            p[i], p[j] = c * p[i] - s * p[j], s * p[i] + c * p[j]
        out.append((W / 2 + f * p[0] / (p[2] + dist), H / 2 + f * p[1] / (p[2] + dist)))
    return tuple(out)


def page_image(w=840, h=1188, title="Invoice 2026-11"):
    page = Image.new("RGB", (w, h), (246, 244, 238))
    d = ImageDraw.Draw(page)
    try:
        big = ImageFont.load_default(size=54)
        small = ImageFont.load_default(size=26)
    except TypeError:  # very old Pillow
        big = small = ImageFont.load_default()
    d.text((80, 80), title, fill=(25, 25, 30), font=big)
    d.text((80, 160), "LocalConvert scanner test page", fill=(40, 40, 48), font=small)
    y = 240
    i = 0
    while y < h - 140:
        width = w - 160 if i % 5 else (w - 160) // 2
        d.rectangle([80, y, 80 + width, y + 12], fill=(30, 30, 36))
        y += 38
        i += 1
    d.rectangle([w - 260, h - 120, w - 80, h - 80], outline=(180, 30, 30), width=4)
    return page


def make_photo(path, size=(1600, 1200), quad=((430, 150), (1150, 210), (1210, 1080), (380, 1030)), title="Invoice 2026-11",
               seed=1, exif_rotate=False):
    """Writes a JPEG "photo" and returns the page corners in displayed (upright) pixel coordinates."""
    W, H = size
    # Table: brown with a blurred noise texture.
    tex = Image.effect_noise((W // 8, H // 8), 60).resize((W, H), Image.BILINEAR).filter(ImageFilter.GaussianBlur(3))
    table = Image.merge("RGB", [tex.point(lambda v, k=k: int(40 + k + v * 0.35)) for k in (38, 22, 8)])
    page = page_image(title=title)
    pw, ph = page.size
    coeffs = _perspective_coeffs(list(quad), [(0, 0), (pw, 0), (pw, ph), (0, ph)])
    warped = page.transform((W, H), Image.PERSPECTIVE, coeffs, Image.BICUBIC)
    mask = Image.new("L", (pw, ph), 255).transform((W, H), Image.PERSPECTIVE, coeffs, Image.BICUBIC)
    photo = table.copy()
    photo.paste(warped, (0, 0), mask)
    # Shadow: darker towards the bottom-right, like a hand or phone over the page.
    gy = Image.linear_gradient("L").resize((W, H))
    gx = Image.linear_gradient("L").transpose(Image.TRANSPOSE).resize((W, H))
    grad = ImageChops.add(gx, gy, scale=2.0)
    shade = grad.point(lambda v: int(255 - v * 0.42))
    photo = ImageChops.multiply(photo, Image.merge("RGB", [shade, shade, shade]))
    noise = Image.effect_noise((W, H), 10)
    photo = ImageChops.add(photo, Image.merge("RGB", [noise] * 3), scale=1.0, offset=-128)
    exif = Image.Exif()
    exif[0x010F] = "SyntheticPhone"  # Make
    if exif_rotate:
        # Stored sideways with Orientation = 6 (rotate 90 CW to display): a viewer must turn it back upright.
        exif[0x0112] = 6
        photo = photo.transpose(Image.ROTATE_90)
    photo.save(path, quality=90, exif=exif.tobytes())
    return [list(p) for p in quad], (W, H)
