"""Browser smoke test: drives the real UI in Edge/Chrome (Playwright) and checks outputs.

Usage:
    python tests/smoke.py              # run the conversions
    python tests/smoke.py --shots      # also write screenshots to docs/
Needs: pip install playwright pillow pypdf; a local Edge or Chrome (or `playwright install chromium`).
The site is served under /local-convert/ to mimic GitHub Pages.
"""
import io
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
            offline_check(browser)
            if "--shots" in sys.argv:
                screenshots(browser)
            browser.close()
    finally:
        srv.shutdown()
    failed = [r for r in results if not r[1]]
    print(f"\n{len(results) - len(failed)} passed, {len(failed)} failed")
    sys.exit(1 if failed else 0)


if __name__ == "__main__":
    main()
