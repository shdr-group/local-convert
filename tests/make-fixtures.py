"""Generates the image test fixtures in tests/fixtures/ (synthetic pictures only).

Usage: python tests/make-fixtures.py   (needs Pillow)
"""
from pathlib import Path
from PIL import Image, ImageDraw

DIR = Path(__file__).resolve().parent / "fixtures"
DIR.mkdir(parents=True, exist_ok=True)


def picture(w=160, h=100, alpha=False):
    img = Image.new("RGBA" if alpha else "RGB", (w, h), (0, 0, 0, 0) if alpha else (240, 238, 230))
    d = ImageDraw.Draw(img)
    d.rectangle([10, 10, w // 2, h - 10], fill=(15, 107, 88, 255))
    d.ellipse([w // 2, 20, w - 10, h - 20], fill=(230, 120, 40, 255))
    return img


picture(alpha=True).save(DIR / "sample.png")
exif = Image.Exif()
exif[0x010F] = "TestCamera"          # Make
exif[0x0110] = "Model 1"             # Model
picture().save(DIR / "sample.jpg", quality=90, exif=exif.tobytes())
picture().save(DIR / "sample.webp", quality=85)
picture().convert("P").save(DIR / "sample.gif")
picture().save(DIR / "sample.bmp")
picture().save(DIR / "sample.tiff", compression="tiff_deflate")
picture(64, 64, alpha=True).save(DIR / "sample.ico", sizes=[(32, 32), (64, 64)])
picture().save(DIR / "sample.avif", quality=60)
(DIR / "sample.svg").write_text(
    '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="80" viewBox="0 0 120 80">'
    '<rect width="120" height="80" fill="#0f6b58"/><circle cx="60" cy="40" r="25" fill="#fff"/>'
    '<script>alert(1)</script></svg>\n',
    encoding="utf-8",
)
# A PNG whose header claims 60000 x 60000 pixels (pixel bomb); data is not valid.
import struct, zlib
ihdr = struct.pack(">IIBBBBB", 60000, 60000, 8, 6, 0, 0, 0)
chunk = lambda t, d: struct.pack(">I", len(d)) + t + d + struct.pack(">I", zlib.crc32(t + d) & 0xFFFFFFFF)
(DIR / "huge.png").write_bytes(b"\x89PNG\r\n\x1a\n" + chunk(b"IHDR", ihdr) + chunk(b"IDAT", zlib.compress(b"\0" * 64)) + chunk(b"IEND", b""))
# One second of a 440 Hz tone (16-bit mono WAV) for the audio test.
import math, wave
with wave.open(str(DIR / "tone.wav"), "wb") as w:
    w.setnchannels(1)
    w.setsampwidth(2)
    w.setframerate(22050)
    w.writeframes(b"".join(struct.pack("<h", int(8000 * math.sin(2 * math.pi * 440 * i / 22050))) for i in range(22050)))
print("images and audio written to", DIR)
