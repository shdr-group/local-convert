"""Browser smoke test: drives the real UI in Edge/Chrome (Playwright) and checks outputs.

Usage:
    python tests/smoke.py              # run the conversions
    python tests/smoke.py --shots      # also write screenshots to docs/
Needs: pip install playwright pillow pypdf; a local Edge or Chrome (or `playwright install chromium`).
The site is served under /local-convert/ to mimic GitHub Pages.
"""
import io
import re
import sys
import tempfile
import threading
import zipfile
from pathlib import Path

from PIL import Image
from pypdf import PdfReader
from playwright.sync_api import sync_playwright

sys.path.insert(0, str(Path(__file__).resolve().parent))
from serve import make_server  # noqa: E402
import scan_photo  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
FIX = ROOT / "tests" / "fixtures"
PORT = 8766
BASE = f"http://127.0.0.1:{PORT}/local-convert/"

results = []
sys.stdout.reconfigure(encoding="utf-8", errors="replace")


def check(name, cond, info=""):
    results.append((name, bool(cond), info))
    print(("PASS " if cond else "FAIL ") + name + (f"  ({info})" if info and not cond else ""))


def pages(path):
    try:
        return len(PdfReader(str(path)).pages)
    except Exception:
        return -1


def launch(p):
    for channel in ("msedge", "chrome", None):
        try:
            return p.chromium.launch(channel=channel) if channel else p.chromium.launch()
        except Exception:
            continue
    raise SystemExit("No Chromium-based browser found")


class App:
    def __init__(self, browser, **ctx_opts):
        ctx_opts.setdefault("locale", "en-US")
        ctx_opts.setdefault("reduced_motion", "reduce")
        self.ctx = browser.new_context(accept_downloads=True, **ctx_opts)
        self.page = self.ctx.new_page()
        self.errors = []
        self.requests = []
        self.page.on("pageerror", lambda e: self.errors.append(str(e)))
        self.page.on("console", lambda m: m.type == "error" and self.errors.append(m.text))
        self.page.on("request", lambda r: self.requests.append(r.url))
        self.page.goto(BASE)
        self.page.wait_for_selector("html.ready")

    def reset(self):
        self.page.goto(BASE)
        self.page.wait_for_selector("html.ready")

    def add(self, *names):
        self.page.set_input_files("#picker", [str(FIX / n) for n in names])
        self.page.wait_for_selector(".card")
        self.page.wait_for_function(f"() => document.querySelectorAll('.card').length >= {len(names)}")

    def pick(self, value, name="target"):
        self.page.click(f'.chip input[name="{name}"][value="{value}"] + label')

    def convert(self, expect_results=1, timeout=60000):
        self.page.click("#go")
        self.page.wait_for_function(
            "() => document.querySelectorAll('.card.is-working').length === 0 && !document.querySelector('#go').disabled",
            timeout=timeout,
        )
        links = self.page.query_selector_all(".result-link")
        return links

    def download(self, link):
        with self.page.expect_download() as d:
            link.click()
        dl = d.value
        path = Path(tempfile.mkdtemp()) / dl.suggested_filename
        dl.save_as(path)
        return path


def run_conversions(app):
    # PNG -> JPEG (and failure isolation: a pixel-bomb PNG fails, the good one converts)
    app.add("huge.png", "sample.png")
    app.pick("jpeg")
    links = app.convert()
    check("PNG->JPEG produces one result", len(links) == 1, f"{len(links)} links")
    if links:
        f = app.download(links[0])
        im = Image.open(f)
        check("PNG->JPEG output is a 160x100 JPEG", im.format == "JPEG" and im.size == (160, 100), f"{im.format} {im.size}")
    err = app.page.text_content(".card.is-failed .note.error") or ""
    check("pixel bomb is refused with a clear message", "too large" in err, err)

    # JPEG (with EXIF) -> PDF, and JPEG -> PNG strips metadata
    app.reset(); app.add("sample.jpg"); app.pick("pdf")
    links = app.convert()
    if links:
        check("JPEG->PDF output is a 1-page PDF", pages(app.download(links[0])) == 1)
    else:
        check("JPEG->PDF output", False, "no link")
    app.reset(); app.add("sample.jpg"); app.pick("png")
    links = app.convert()
    if links:
        im = Image.open(app.download(links[0]))
        check("JPEG->PNG drops EXIF", im.format == "PNG" and not im.info.get("exif") and len(im.getexif()) == 0)

    # PDF -> PNG (one per page, 150 dpi)
    app.reset(); app.add("sample.pdf"); app.pick("png")
    links = app.convert(timeout=90000)
    check("PDF->PNG gives 3 pages", len(links) == 3, f"{len(links)} links")
    if links:
        im = Image.open(app.download(links[0]))
        check("PDF->PNG page is 625x417 PNG", im.format == "PNG" and im.size == (625, 417), f"{im.size}")
        px = im.convert("RGB").getpixel((5, 5))
        check("PDF->PNG has a white background", px == (255, 255, 255), str(px))

    # PDF -> TXT
    app.reset(); app.add("sample.pdf"); app.pick("txt")
    links = app.convert()
    if links:
        txt = app.download(links[0]).read_text("utf-8")
        check("PDF->TXT extracts text", "Page 2 of LocalConvert sample" in txt, txt[:80])

    # XLSX -> CSV (2 sheets)
    app.reset(); app.add("sample.xlsx"); app.pick("csv")
    links = app.convert()
    check("XLSX->CSV gives one file per sheet", len(links) == 2, f"{len(links)}")
    if links:
        raw = app.download(links[0]).read_bytes()
        check("XLSX->CSV is UTF-8 with BOM and Cyrillic", raw.startswith(b"\xef\xbb\xbf") and "Дилноза".encode() in raw)

    # CSV -> XLSX
    app.reset(); app.add("sample.csv"); app.pick("xlsx")
    links = app.convert()
    if links:
        z = zipfile.ZipFile(app.download(links[0]))
        names = z.namelist()
        xml = "".join(z.read(n).decode("utf-8") for n in names if n.endswith(".xml"))
        check("CSV->XLSX is a valid workbook", "xl/workbook.xml" in names and "Дилноза" in xml, str(names))

    # MD -> HTML
    app.reset(); app.add("sample.md"); app.pick("html")
    links = app.convert()
    if links:
        html = app.download(links[0]).read_text("utf-8")
        check("MD->HTML has headings and no script", "<h1>Hello LocalConvert</h1>" in html and "<script>" not in html)

    # DOCX -> TXT
    app.reset(); app.add("sample.docx"); app.pick("txt")
    links = app.convert()
    if links:
        txt = app.download(links[0]).read_text("utf-8")
        check("DOCX->TXT has the text", "Quarterly note" in txt and "Второй абзац" in txt, txt[:60])

    # files -> ZIP (combine mode)
    app.reset(); app.add("sample.png", "sample.csv", "sample.md")
    app.page.click('label[for="mode-combine"]')
    app.pick("zip-pack-multi:zip", name="combine")
    app.page.click("#go")
    app.page.wait_for_selector(".result-card .result-link", timeout=30000)
    z = zipfile.ZipFile(app.download(app.page.query_selector(".result-card .result-link")))
    check("files->ZIP contains all three files", sorted(z.namelist()) == ["sample.csv", "sample.md", "sample.png"], str(z.namelist()))

    # Images -> one PDF with a chained input (WebP -> JPEG -> PDF)
    app.reset(); app.add("sample.png", "sample.webp")
    app.page.click('label[for="mode-combine"]')
    app.pick("images-to-pdf:pdf", name="combine")
    app.page.click("#go")
    app.page.wait_for_selector(".result-card .result-link", timeout=30000)
    check("PNG+WebP -> one PDF with 2 pages", pages(app.download(app.page.query_selector(".result-card .result-link"))) == 2)

    # Merge PDFs
    app.reset(); app.add("sample.pdf", "second.pdf")
    app.page.click('label[for="mode-combine"]')
    app.pick("pdf-merge:pdf", name="combine")
    app.page.click("#go")
    app.page.wait_for_selector(".result-card .result-link", timeout=30000)
    check("merge 2 PDFs -> 4 pages", pages(app.download(app.page.query_selector(".result-card .result-link"))) == 4)

    # Other image readers
    for fixture, target, fmt in [("sample.tiff", "png", "PNG"), ("sample.svg", "png", "PNG"), ("sample.avif", "png", "PNG"),
                                 ("sample.gif", "webp", "WEBP"), ("sample.bmp", "ico", "ICO"), ("sample.ico", "png", "PNG"),
                                 ("sample.webp", "bmp", "BMP")]:
        app.reset(); app.add(fixture); app.pick(target)
        links = app.convert()
        ok = False
        info = "no output"
        if links:
            im = Image.open(app.download(links[0]))
            ok = im.format == fmt
            info = f"{im.format} {im.size}"
        check(f"{fixture} -> {target.upper()}", ok, info)

    # ZIP extract
    app.reset(); app.add("sample.zip"); app.pick("files")
    links = app.convert()
    names = sorted(l.get_attribute("download") for l in links)
    check("ZIP extract with safe names", names == ["docs_readme.txt", "evil_name.txt"], str(names))

    # Zip bomb is refused
    app.reset(); app.add("bomb.zip"); app.pick("files")
    app.convert()
    err = app.page.text_content(".card.is-failed .note.error") or ""
    check("zip bomb refused", "zip bomb" in err, err)

    # HEIC: no real HEIC fixture can be generated offline, but the libheif wasm must load under
    # the CSP and a damaged file must give a clear error.
    app.reset()
    junk = bytes([0, 0, 0, 24]) + b"ftypheic" + bytes(4) + b"mif1heic" + bytes([1, 2, 3])
    app.page.set_input_files("#picker", files=[{"name": "broken.heic", "mimeType": "image/heic", "buffer": junk}])
    app.page.wait_for_selector(".card")
    app.pick("jpeg")
    app.convert()
    err = app.page.text_content(".card.is-failed .note.error") or ""
    check("damaged HEIC gives a clear error (libheif loaded)", "could not be read" in err, err)

    # Stage 2 (beta): audio and video through ffmpeg.wasm
    app.reset(); app.add("tone.wav"); app.pick("mp3")
    links = app.convert(timeout=180000)
    if links:
        data = app.download(links[0]).read_bytes()
        is_mp3 = data[:3] == b"ID3" or (data[0] == 0xFF and (data[1] & 0xE0) == 0xE0)
        check("WAV->MP3 (ffmpeg.wasm) gives an MP3", is_mp3 and len(data) > 4000, f"{len(data)} bytes {data[:4]!r}")
    else:
        check("WAV->MP3 (ffmpeg.wasm)", False, app.page.text_content(".card") or "")
    # A short WebM recorded from a canvas in the browser itself (no binary fixture needed).
    b64 = app.page.evaluate("""async () => {
        const c = document.createElement('canvas'); c.width = 160; c.height = 120;
        const g = c.getContext('2d');
        const rec = new MediaRecorder(c.captureStream(15), { mimeType: 'video/webm' });
        const parts = []; rec.ondataavailable = (e) => parts.push(e.data);
        rec.start(); let f = 0;
        await new Promise((res) => { const iv = setInterval(() => { g.fillStyle = `hsl(${f * 24}, 70%, 50%)`; g.fillRect(0, 0, 160, 120); f++; if (f > 20) { clearInterval(iv); res(); } }, 60); });
        rec.stop(); await new Promise((r) => (rec.onstop = r));
        const buf = new Uint8Array(await new Blob(parts).arrayBuffer());
        let s = ''; for (const b of buf) s += String.fromCharCode(b); return btoa(s);
    }""")
    import base64
    webm = base64.b64decode(b64)
    for target, test in [("mp4", lambda d: d[4:8] == b"ftyp"), ("gif", lambda d: d[:4] == b"GIF8")]:
        app.reset()
        app.page.set_input_files("#picker", files=[{"name": "clip.webm", "mimeType": "video/webm", "buffer": webm}])
        app.page.wait_for_selector(".card")
        app.pick(target)
        links = app.convert(timeout=240000)
        ok = bool(links) and test(app.download(links[0]).read_bytes())
        check(f"WebM->{target.upper()} (ffmpeg.wasm)", ok, app.page.text_content(".card") or "")

    # Language switch
    app.reset()
    app.page.select_option("#lang", "ru")
    check("Russian UI", "устройстве" in (app.page.text_content("h1") or ""))
    app.page.select_option("#lang", "uz")
    check("Uzbek UI", "qurilmangizda" in (app.page.text_content("h1") or ""))
    app.page.select_option("#lang", "en")


def pdf_images(path):
    """Number of image XObjects per page."""
    r = PdfReader(str(path))
    return [len(p.images) for p in r.pages], [(round(float(p.mediabox.width), 2), round(float(p.mediabox.height), 2)) for p in r.pages]


def handle_pos(page):
    """Corner handle centres as fractions of the photo (from their CSS left/top)."""
    vals = page.eval_on_selector_all(".handle", "els => els.map(e => [parseFloat(e.style.left), parseFloat(e.style.top)])")
    return [[x / 100, y / 100] for x, y in vals]


def scan_photos():
    tmp = Path(tempfile.mkdtemp())
    size = (1600, 1200)
    q1 = scan_photo.project_a4(size, 0.45, 0.12, 0.08)
    q2 = scan_photo.project_a4(size, -0.3, -0.2, -0.12, shift=(10, 0))
    p1, p2 = tmp / "photo-1.jpg", tmp / "photo-2.jpg"
    scan_photo.make_photo(p1, size=size, quad=q1)
    # Stored sideways with EXIF Orientation = 6: must be shown and scanned upright.
    scan_photo.make_photo(p2, size=size, quad=q2, title="Page two", exif_rotate=True)
    return (p1, q1), (p2, q2), size


def scan_wait_editor(page, timeout=30000):
    page.wait_for_selector("#scan-edit:not([hidden]) .handle", timeout=timeout)
    page.wait_for_function("() => !document.querySelector('#scan-apply').disabled", timeout=timeout)


def scan_wait_pages(page, n, timeout=60000):
    page.wait_for_selector("#scan-pages:not([hidden])", timeout=timeout)
    page.wait_for_function(f"() => document.querySelectorAll('.thumb-btn img').length === {n} && !document.querySelector('#scan-save').disabled", timeout=timeout)


def scan_save(app, timeout=90000):
    app.page.click("#scan-save")
    app.page.wait_for_selector("#scan-result .result-link", timeout=timeout)
    return app.download(app.page.query_selector("#scan-result .result-link"))


def corner_error(found, truth, size):
    W, H = size
    return max(abs(f[0] - t[0] / W) + abs(f[1] - t[1] / H) for f, t in zip(found, truth))


def scan_checks(browser):
    (p1, q1), (p2, q2), size = scan_photos()
    app = App(browser)
    page = app.page
    page.on("dialog", lambda d: d.accept())
    page.goto(BASE + "#scan")
    page.wait_for_selector("html.ready")
    check("Scan mode opens from the #scan link", page.is_visible("#scan-drop") and not page.is_visible("#drop"))
    check("camera input asks for the back camera", page.get_attribute("#scan-camera", "capture") == "environment" and page.get_attribute("#scan-camera", "accept") == "image/*")
    check("gallery input takes several photos", page.get_attribute("#scan-gallery", "multiple") is not None)

    # One page: accept the detected corners, export a PDF.
    page.set_input_files("#scan-gallery", [str(p1)])
    scan_wait_editor(page)
    note = page.text_content("#scan-edit-note") or ""
    check("page edges are detected on a synthetic photo", "found" in note and "No page" not in note, note)
    err = corner_error(handle_pos(page), q1, size)
    check("detected corners are within 2% of the true page corners", err < 0.02, f"{err:.4f}")
    page.click("#scan-apply")
    scan_wait_pages(page, 1)
    check("Enhanced is the default filter", page.is_checked("#scan-filter-enhanced"))
    f = scan_save(app)
    check("scan file name is scan-YYYY-MM-DD.pdf", re.fullmatch(r"scan-\d{4}-\d{2}-\d{2}\.pdf", f.name) is not None, f.name)
    imgs, sizes = pdf_images(f)
    check("1-page scan -> PDF with 1 A4 page and an image", imgs == [1] and sizes == [(595.28, 841.89)], f"{imgs} {sizes}")
    if imgs:
        img = PdfReader(str(f)).pages[0].images[0].image.convert("L")
        w, h = img.size
        check("scanned page has the true A4 proportions", abs(w / h - 210 / 297) < 0.03, f"{w}x{h}")
        corner = img.crop((w // 20, h // 40, w // 5, h // 20))  # paper margin, top-left
        paper = sum(corner.getdata()) / (corner.size[0] * corner.size[1])
        check("Enhanced makes the paper white", paper > 235, f"{paper:.0f}")
    # Render the scanned PDF's first page with the app's own PDF -> PNG converter (pdf.js).
    page.click('.modes a[data-view="convert"]')
    page.wait_for_selector("#drop", state="visible")
    app.page.set_input_files("#picker", [str(f)])
    app.page.wait_for_selector(".card")
    app.pick("png")
    links = app.convert(timeout=60000)
    if links:
        rendered = Image.open(app.download(links[0])).convert("RGB")
        w, h = rendered.size
        g = rendered.convert("L")
        top = g.crop((w // 20, h // 60, w - w // 20, h // 25))
        check("rendered scan page: top margin is white paper", sum(top.getdata()) / (top.size[0] * top.size[1]) > 235)
        if "--shots" in sys.argv:
            rendered.save(ROOT / "docs" / "scan-sample-page.png")
    else:
        check("rendered scan page", False, "PDF -> PNG gave no output")
    app.page.click("#clear")
    page.click('.modes a[data-view="scan"]')
    page.wait_for_selector("#scan-pages", state="visible")

    # Two pages (second one stored sideways with EXIF orientation), corner drag with the mouse.
    page.click("#scan-reset")
    page.wait_for_selector("#scan-drop:not([hidden])")
    page.set_input_files("#scan-gallery", [str(p1), str(p2)])
    scan_wait_editor(page)
    check("several photos are queued (Photo 1 of 2)", "1" in (page.text_content("#scan-edit-count") or "") and "2" in (page.text_content("#scan-edit-count") or ""))
    page.click("#scan-apply")
    page.wait_for_function("() => (document.querySelector('#scan-edit-count').textContent || '').startsWith('Photo 2')", timeout=30000)
    scan_wait_editor(page)
    err = corner_error(handle_pos(page), q2, size)
    check("EXIF-rotated photo is upright and its corners detected", err < 0.02, f"{err:.4f}")
    before = handle_pos(page)
    page.eval_on_selector(".crop-stage", "el => el.scrollIntoView({block: 'center'})")
    box = page.query_selector('.handle[data-corner="0"]').bounding_box()
    img_box = page.query_selector(".crop-img").bounding_box()
    cx, cy = box["x"] + box["width"] / 2, box["y"] + box["height"] / 2
    page.mouse.move(cx, cy)
    page.mouse.down()
    page.mouse.move(cx + 30, cy + 20, steps=6)
    loupe = page.is_visible(".loupe")
    page.mouse.up()
    after = handle_pos(page)
    moved = (after[0][0] - before[0][0]) * img_box["width"], (after[0][1] - before[0][1]) * img_box["height"]
    check("corner handle drags with the mouse", abs(moved[0] - 30) < 3 and abs(moved[1] - 20) < 3, str(moved))
    check("magnifier shows while dragging", loupe)
    page.mouse.move(cx + 30, cy + 20)
    page.mouse.down()
    page.mouse.move(cx, cy, steps=6)
    page.mouse.up()
    page.focus('.handle[data-corner="1"]')
    x0 = handle_pos(page)[1][0]
    page.keyboard.press("ArrowRight")
    check("corner handle moves with the arrow keys", handle_pos(page)[1][0] > x0)
    page.keyboard.press("ArrowLeft")
    sizes_ok = page.eval_on_selector_all(".handle", "els => els.every(e => e.getBoundingClientRect().width >= 44 && e.getBoundingClientRect().height >= 44)")
    check("corner handles are at least 44 px tap targets", sizes_ok)
    page.click("#scan-apply")
    scan_wait_pages(page, 2)
    page.click('label[for="scan-filter-bw"]')
    page.wait_for_function("() => document.querySelector('#page-busy').hidden", timeout=30000)
    f = scan_save(app)
    imgs, sizes = pdf_images(f)
    check("2-page scan -> 2-page PDF with exactly one image per page (nothing added)", imgs == [1, 1], f"{imgs}")
    check("2-page scan PDF pages are A4 portrait", sizes == [(595.28, 841.89)] * 2, str(sizes))
    raw = f.read_bytes()
    check("scan PDF carries no camera data", b"SyntheticPhone" not in raw and b"Exif" not in raw)

    # Separate JPEG images in a ZIP, without EXIF.
    page.select_option("#scan-opt-format", "jpeg")
    f = scan_save(app)
    z = zipfile.ZipFile(f)
    names = sorted(z.namelist())
    check("2 pages as JPEG images -> one ZIP with 2 files", f.name.endswith(".zip") and len(names) == 2 and all(n.endswith(".jpg") for n in names), str(names))
    if names:
        im = Image.open(io.BytesIO(z.read(names[0])))
        check("exported JPEG has no EXIF", im.format == "JPEG" and len(im.getexif()) == 0)
    page.select_option("#scan-opt-format", "pdf")

    # Reorder, rotate, delete.
    page.click('.thumb-btn >> nth=1')
    page.click('[data-tool="earlier"]')
    check("pages can be reordered", page.get_attribute(".thumb-btn >> nth=0", "aria-current") == "true")
    page.click('[data-tool="rotr"]')
    page.wait_for_function("() => document.querySelector('#page-busy').hidden", timeout=30000)
    page.click('[data-tool="delete"]')
    check("a page can be deleted", page.text_content("#scan-count") == "1")

    # Languages.
    page.select_option("#lang", "uz")
    check("Uzbek scan labels", (page.text_content("#nav-scan") or "").strip() == "Skaner" and "Sahifalar" in (page.text_content("#scan-pages-title") or ""))
    page.select_option("#lang", "ru")
    check("Russian scan labels", (page.text_content("#nav-scan") or "").strip() == "Сканер" and "Страницы" in (page.text_content("#scan-pages-title") or ""))
    page.select_option("#lang", "en")
    check("footer links to shdr.uz with the SHDR mark", page.get_attribute(".made-by a", "href") == "https://shdr.uz" and page.is_visible(".made-by img"))
    page.click('.modes a[data-view="convert"]')
    page.wait_for_selector("#scan-view", state="hidden", timeout=5000)
    check("switching back to Convert mode", page.is_visible("#drop") and not page.is_visible("#scan-view"))

    foreign = [u for u in app.requests if not u.startswith(BASE) and not u.startswith("blob:") and not u.startswith("data:")]
    check("scanner: no requests outside the site", not foreign, str(foreign[:5]))
    check("scanner: no console errors or CSP violations", not app.errors, " | ".join(app.errors[:5]))
    app.ctx.close()
    return p1


def offline_check(browser):
    app = App(browser)
    app.page.evaluate("navigator.serviceWorker.ready.then(() => true)")
    app.page.reload()
    app.page.wait_for_function("() => navigator.serviceWorker.controller !== null", timeout=15000)
    # Use a library once so it is cached, then go offline.
    app.add("sample.csv"); app.pick("xlsx"); app.convert()
    app.ctx.set_offline(True)
    app.page.reload()
    app.page.wait_for_selector("html.ready", timeout=15000)
    app.add("sample.csv"); app.pick("xlsx")
    links = app.convert()
    check("works offline after first use (CSV->XLSX)", len(links) == 1)
    # The scanner offline too (pdf-lib is cached once the first PDF has been made).
    (p1, _), _, _ = scan_photos()
    app.ctx.set_offline(False)
    app.page.goto(BASE + "#scan")
    app.page.wait_for_selector("html.ready")
    app.page.set_input_files("#scan-gallery", [str(p1)])
    scan_wait_editor(app.page)
    app.page.click("#scan-apply")
    scan_wait_pages(app.page, 1)
    scan_save(app)
    app.ctx.set_offline(True)
    app.page.reload()
    app.page.wait_for_selector("html.ready", timeout=15000)
    app.page.set_input_files("#scan-gallery", [str(p1)])
    scan_wait_editor(app.page)
    app.page.click("#scan-apply")
    scan_wait_pages(app.page, 1)
    f = scan_save(app)
    check("scanner works offline (photo -> PDF)", pdf_images(f)[0] == [1])
    app.ctx.set_offline(False)
    app.ctx.close()


def screenshots(browser):
    docs = ROOT / "docs"
    docs.mkdir(exist_ok=True)
    for width, height, tag in [(390, 844, "mobile"), (1280, 860, "desktop")]:
        for scheme in ("light", "dark"):
            app = App(browser, viewport={"width": width, "height": height}, color_scheme=scheme, device_scale_factor=1)
            app.page.screenshot(path=str(docs / f"start-{tag}-{scheme}.png"))
            app.add("sample.jpg", "sample.png", "sample.webp")
            app.pick("pdf")
            app.page.evaluate("() => document.querySelector('#work').scrollIntoView({block: 'start'})")
            app.page.screenshot(path=str(docs / f"ready-{tag}-{scheme}.png"))
            app.convert()
            app.page.evaluate("() => document.querySelector('#work').scrollIntoView({block: 'start'})")
            app.page.screenshot(path=str(docs / f"done-{tag}-{scheme}.png"))
            app.ctx.close()
    print("screenshots written to", docs)


def scan_screenshots(browser):
    docs = ROOT / "docs"
    (p1, _), (p2, _), _ = scan_photos()
    for scheme in ("light", "dark"):
        app = App(browser, viewport={"width": 390, "height": 844}, color_scheme=scheme, device_scale_factor=1)
        page = app.page
        page.goto(BASE + "#scan")
        page.wait_for_selector("html.ready")
        page.screenshot(path=str(docs / f"scan-start-{scheme}.png"))
        page.set_input_files("#scan-gallery", [str(p1), str(p2)])
        scan_wait_editor(page)
        page.eval_on_selector("#scan-edit", "el => el.scrollIntoView({block: 'start'})")
        page.screenshot(path=str(docs / f"scan-corners-{scheme}.png"))
        page.click("#scan-apply")
        page.wait_for_function("() => (document.querySelector('#scan-edit-count').textContent || '').startsWith('Photo 2')", timeout=30000)
        scan_wait_editor(page)
        page.click("#scan-apply")
        scan_wait_pages(page, 2)
        page.eval_on_selector("#scan-pages", "el => el.scrollIntoView({block: 'start'})")
        page.screenshot(path=str(docs / f"scan-pages-{scheme}.png"))
        page.eval_on_selector("#scan-export", "el => el.scrollIntoView({block: 'center'})")
        page.screenshot(path=str(docs / f"scan-export-{scheme}.png"))
        app.ctx.close()
    print("scan screenshots written to", docs)


def main():
    srv = make_server(PORT, "/local-convert")
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    try:
        with sync_playwright() as p:
            browser = launch(p)
            app = App(browser)
            run_conversions(app)
            foreign = [u for u in app.requests if not u.startswith(BASE) and not u.startswith("blob:") and not u.startswith("data:")]
            check("no requests outside the site", not foreign, str(foreign[:5]))
            check("no console errors or CSP violations", not app.errors, " | ".join(app.errors[:5]))
            app.ctx.close()
            scan_checks(browser)
            offline_check(browser)
            if "--shots" in sys.argv:
                screenshots(browser)
                scan_screenshots(browser)
            browser.close()
    finally:
        srv.shutdown()
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
