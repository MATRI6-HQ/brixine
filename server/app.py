"""Brixine local development server.

    python server/app.py            # serves the site and the API on http://localhost:8080

Python's built-in HTTP server, so it runs anywhere Python runs. Production uses server/wsgi.py (gunicorn).
"""
from __future__ import annotations

import mimetypes
import sys
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

from brixine.config import ROOT, load_settings  # noqa: E402
from brixine.web import Api, Request  # noqa: E402

S = load_settings()
API = Api(S)

# Static files: only the website, never server code, secrets or the database folder.
STATIC_DENY = ("server/", "supabase/", "tests/", ".git", ".env", "node_modules/", "fixtures/mock/")
STATIC_EXT = {".html", ".glb", ".md", ".webmanifest", ".css", ".js", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".woff2", ".mp4", ".ico", ".pdf", ".dxf", ".dwg", ".txt"}


class Handler(BaseHTTPRequestHandler):
    server_version = "Brixine/1.0"

    def log_message(self, fmt, *args):
        if Api.owns(urlparse(self.path or "").path):
            sys.stderr.write(f"[{self.log_date_time_string()}] {self.command} {args[1] if len(args) > 1 else 0}\n")

    def _send(self, status: int, body: bytes, headers):
        self.send_response(status)
        for k, v in headers:
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(body)

    def _route(self):
        url = urlparse(self.path)
        if Api.owns(url.path) or self.command == "OPTIONS":
            try:
                n = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                n = 0
            req = Request(self.command, url.path, url.query, self.headers.get, n, self.rfile.read,
                          remote_addr=self.client_address[0])
            res = API.handle(req)
            try:
                self._send(res.status, res.body, res.headers)
            except (BrokenPipeError, ConnectionResetError):
                pass
            return
        if self.command not in ("GET", "HEAD"):
            return self._send(405, b"Not allowed", [("Content-Type", "text/plain")])
        self._static(url.path)

    do_GET = do_POST = do_OPTIONS = do_HEAD = _route

    def _static(self, path: str):
        rel = unquote(path).lstrip("/") or "index.html"
        if rel.endswith("/"):
            rel += "index.html"
        target = (ROOT / rel).resolve()
        if (ROOT not in target.parents and target != ROOT) or target.relative_to(ROOT).as_posix().lower().startswith(STATIC_DENY) \
                or target.suffix.lower() not in STATIC_EXT or not target.is_file():
            return self._send(404, b"Not found", [("Content-Type", "text/plain")])
        self._send(200, target.read_bytes(), [("Content-Type", mimetypes.guess_type(target.name)[0] or "application/octet-stream"),
                                             ("Cache-Control", "no-cache")])


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    # the 3D step fetches about 15 furniture models at once: the default listen queue of 5 refuses some on Windows
    ThreadingHTTPServer.request_queue_size = 64
    httpd = ThreadingHTTPServer(("127.0.0.1", port), Handler)
    print(f"Brixine running at http://localhost:{port}  (store={S.store}, model={API.provider.name}:{API.provider.model}, "
          f"dwg={S.dwg_kind or 'not available'})", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
