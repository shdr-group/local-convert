"""Serves the repository under a sub-path, like GitHub Pages does for project sites.

Usage: python tests/serve.py [port] [prefix]
Default: http://127.0.0.1:8765/local-convert/
"""
import functools
import http.server
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
PREFIX = "/local-convert"


class Handler(http.server.SimpleHTTPRequestHandler):
    extensions_map = {
        **http.server.SimpleHTTPRequestHandler.extensions_map,
        ".js": "text/javascript",
        ".mjs": "text/javascript",
        ".wasm": "application/wasm",
        ".webmanifest": "application/manifest+json",
        ".svg": "image/svg+xml",
    }

    def translate_path(self, path):
        if path == PREFIX:
            path = PREFIX + "/"
        if not path.startswith(PREFIX + "/"):
            return str(ROOT / "__not_found__")
        return super().translate_path(path[len(PREFIX):])

    def do_GET(self):
        if self.path == PREFIX:
            self.send_response(301)
            self.send_header("Location", PREFIX + "/")
            self.end_headers()
            return
        super().do_GET()

    def end_headers(self):
        self.send_header("Cache-Control", "no-cache")
        super().end_headers()

    def log_message(self, *args):
        pass


def make_server(port=8765, prefix="/local-convert"):
    global PREFIX
    PREFIX = prefix.rstrip("/")
    handler = functools.partial(Handler, directory=str(ROOT))
    return http.server.ThreadingHTTPServer(("127.0.0.1", port), handler)


if __name__ == "__main__":
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8765
    prefix = sys.argv[2] if len(sys.argv) > 2 else "/local-convert"
    srv = make_server(port, prefix)
    print(f"Serving {ROOT} at http://127.0.0.1:{port}{PREFIX}/")
    srv.serve_forever()
