"""Brixine local/API server.

    python server/app.py            # serves the site and /api on http://localhost:8080

Standard library HTTP server (no web framework), so it runs anywhere Python runs.
"""
from __future__ import annotations

import hashlib
import json
import mimetypes
import re
import sys
import threading
import time
import traceback
from http import HTTPStatus
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, unquote, urlparse

sys.path.insert(0, str(Path(__file__).resolve().parent))

import httpx  # noqa: E402

from brixine import service  # noqa: E402
from brixine.config import ROOT, load_settings  # noqa: E402
from brixine.extract import ExtractionError, make_provider  # noqa: E402
from brixine.ingest import IngestError  # noqa: E402
from brixine.plans.versions import SnapshotError  # noqa: E402
from brixine.questions.apply import AnswerError  # noqa: E402
from brixine.store import LocalStore, StoreError, SupabaseStore  # noqa: E402

S = load_settings()
PROVIDER = make_provider(S)
_TOKENS: dict[str, tuple[str, float]] = {}
_TOKENS_LOCK = threading.Lock()
GUEST_RE = re.compile(r"^[A-Za-z0-9-]{8,64}$")
UUID_RE = r"[0-9a-fA-F-]{36}"

# Static files: only the website, never server code, secrets or the database folder.
STATIC_DENY = ("server/", "supabase/", "tests/", ".git", ".env", "node_modules/", "fixtures/mock/")
STATIC_EXT = {".html", ".css", ".js", ".svg", ".png", ".jpg", ".jpeg", ".webp", ".woff2", ".mp4", ".ico", ".pdf", ".dxf", ".dwg", ".txt"}


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, retryable: bool = False, details=None):
        super().__init__(message)
        self.status, self.code, self.message, self.retryable, self.details = status, code, message, retryable, details


def resolve_user(headers) -> tuple[str, str | None]:
    """Return (owner_id, token). Supabase mode verifies the token with Supabase Auth."""
    auth = headers.get("Authorization", "")
    token = auth[7:].strip() if auth.lower().startswith("bearer ") else None
    if S.store == "supabase":
        if not token:
            raise ApiError(401, "signed_out", "Your session has ended. Reload the Lab to start a new one.")
        key = hashlib.sha256(token.encode()).hexdigest()
        with _TOKENS_LOCK:
            hit = _TOKENS.get(key)
        if hit and hit[1] > time.time():
            return hit[0], token
        try:
            r = httpx.get(f"{S.supabase_url}/auth/v1/user", headers={"apikey": S.supabase_key, "Authorization": f"Bearer {token}"}, timeout=15)
        except httpx.HTTPError as e:
            raise ApiError(502, "auth_unreachable", "Couldn't reach the sign-in service. Try again.", True) from e
        if r.status_code != 200:
            raise ApiError(401, "signed_out", "Your session has expired. Reload the Lab to sign in again.")
        uid = r.json()["id"]
        with _TOKENS_LOCK:
            _TOKENS[key] = (uid, time.time() + 300)
        return uid, token
    guest = headers.get("X-Brixine-Guest", "")
    return (guest if GUEST_RE.match(guest) else "local-guest"), None


def store_for(headers):
    owner, token = resolve_user(headers)
    if S.store == "supabase":
        return SupabaseStore(S.supabase_url, S.supabase_key, token, owner, S.plan_bucket)
    return LocalStore(S.data_dir, owner)


class Handler(BaseHTTPRequestHandler):
    server_version = "Brixine/1.0"

    # ------------------------------------------------------------------ plumbing
    def log_message(self, fmt, *args):
        if "/api/" in (self.path or ""):
            sys.stderr.write(f"[{self.log_date_time_string()}] {fmt % args}\n")

    def _cors(self):
        origin = self.headers.get("Origin")
        if origin and origin in S.allowed_origins:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
            self.send_header("Access-Control-Allow-Headers", "Authorization, Content-Type, X-File-Name, X-Project-Name, X-Brixine-Guest")
            self.send_header("Access-Control-Allow-Methods", "GET, POST, OPTIONS")

    def _json(self, status: int, obj) -> None:
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.send_header("Cache-Control", "no-store")
        self._cors()
        self.end_headers()
        self.wfile.write(body)

    def _body(self, limit: int) -> bytes:
        n = int(self.headers.get("Content-Length") or 0)
        if n > limit:
            raise ApiError(413, "too_large", f"That file is {n / 1048576:.1f} MB. The limit is {S.max_file_mb:g} MB; "
                           "try a PDF export or a smaller image.")
        return self.rfile.read(n) if n else b""

    def _json_body(self) -> dict:
        raw = self._body(8 * 1024 * 1024)
        try:
            return json.loads(raw or b"{}")
        except json.JSONDecodeError as e:
            raise ApiError(400, "bad_json", "The request wasn't valid JSON.") from e

    def do_OPTIONS(self):
        self.send_response(204)
        self._cors()
        self.end_headers()

    def do_GET(self):
        self._route("GET")

    def do_POST(self):
        self._route("POST")

    # ------------------------------------------------------------------ routing
    def _route(self, method: str):
        url = urlparse(self.path)
        path = url.path
        try:
            if not path.startswith("/api/"):
                if method != "GET":
                    raise ApiError(405, "method", "Not allowed.")
                return self._static(path)
            for m, pattern, fn in ROUTES:
                match = re.fullmatch(pattern, path)
                if m == method and match:
                    return fn(self, *match.groups(), query=parse_qs(url.query))
            raise ApiError(404, "not_found", "Unknown API route.")
        except ApiError as e:
            self._json(e.status, {"error": {"code": e.code, "message": e.message, "retryable": e.retryable, "details": e.details}})
        except IngestError as e:
            self._json(422, {"error": {"code": e.code, "message": e.message, "retryable": e.retryable}})
        except ExtractionError as e:
            self._json(502 if e.code == "model_failed" else 422,
                       {"error": {"code": e.code, "message": e.message, "retryable": e.retryable, "details": e.details}})
        except SnapshotError as e:
            self._json(422, {"error": {"code": "invalid_plan", "message": str(e), "details": e.errors}})
        except AnswerError as e:
            self._json(400, {"error": {"code": "bad_answer", "message": str(e)}})
        except StoreError as e:
            self._json(e.status, {"error": {"code": e.code, "message": e.message, "retryable": e.status >= 500}})
        except (BrokenPipeError, ConnectionResetError):
            pass
        except Exception:  # last resort: log it, tell the user something useful
            traceback.print_exc()
            self._json(500, {"error": {"code": "server_error", "message": "Something went wrong on our side. Please try again.",
                                       "retryable": True}})

    def _static(self, path: str):
        rel = unquote(path).lstrip("/") or "index.html"
        if rel.endswith("/"):
            rel += "index.html"
        target = (ROOT / rel).resolve()
        if (ROOT not in target.parents and target != ROOT) or any(rel.startswith(d) for d in STATIC_DENY) \
                or target.suffix.lower() not in STATIC_EXT or not target.is_file():
            body = b"Not found"
            self.send_response(404)
            self.send_header("Content-Type", "text/plain")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        data = target.read_bytes()
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(target.name)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "no-cache")
        self.end_headers()
        self.wfile.write(data)

    # ------------------------------------------------------------------ API
    def health(self, query):
        self._json(200, {"ok": True, "store": S.store, "provider": PROVIDER.name, "model": PROVIDER.model,
                         "dwg": S.dwg_kind, "threshold": S.confidence_threshold, "max_questions": S.max_questions,
                         "max_file_mb": S.max_file_mb})

    def get_project(self, pid, query):
        name = (query.get("name") or [None])[0]
        self._json(200, service.project_state(store_for(self.headers), pid, name))

    def upload(self, pid, query):
        st = store_for(self.headers)
        name = unquote(self.headers.get("X-File-Name") or "")
        if not name:
            raise ApiError(400, "no_name", "The upload had no file name.")
        service.check_upload(name, int(self.headers.get("Content-Length") or 0), S.max_file_bytes)
        data = self._body(S.max_file_bytes)
        f = service.upload_file(st, S, pid, name, data, unquote(self.headers.get("X-Project-Name") or "") or None)
        self._json(201, {"file": f})

    def reingest(self, fid, query):
        self._json(200, {"file": service.ingest_file(store_for(self.headers), S, fid)})

    def page(self, fid, query):
        body = self._json_body()
        self._json(200, {"file": service.select_page(store_for(self.headers), fid, int(body.get("page", 0)))})

    def extract(self, fid, query):
        body = self._json_body()
        page = body.get("page")
        self._json(200, service.extract(store_for(self.headers), S, PROVIDER, fid, int(page) if page is not None else None))

    def answer(self, qid, query):
        self._json(200, service.answer(store_for(self.headers), S, qid, self._json_body()))

    def confirm(self, pid, query):
        body = self._json_body()
        if not isinstance(body.get("plan"), dict):
            raise ApiError(400, "no_plan", "No plan was sent.")
        self._json(200, service.confirm(store_for(self.headers), pid, body["plan"], body.get("extraction_id")))

    def local_object(self, path, query):
        if S.store != "local":
            raise ApiError(404, "not_found", "Not found.")
        # <img> tags can't send headers, so local objects are readable by path (guest ids are unguessable).
        st = LocalStore(S.data_dir, unquote(path).split("/", 1)[0])
        data = st.get_object(unquote(path))
        self.send_response(200)
        self.send_header("Content-Type", mimetypes.guess_type(path)[0] or "application/octet-stream")
        self.send_header("Content-Length", str(len(data)))
        self.send_header("Cache-Control", "private, max-age=3600")
        self.end_headers()
        self.wfile.write(data)


ROUTES = [
    ("GET", r"/api/health", Handler.health),
    ("GET", rf"/api/projects/({UUID_RE})", Handler.get_project),
    ("POST", rf"/api/projects/({UUID_RE})/files", Handler.upload),
    ("POST", rf"/api/projects/({UUID_RE})/confirm", Handler.confirm),
    ("POST", rf"/api/files/({UUID_RE})/ingest", Handler.reingest),
    ("POST", rf"/api/files/({UUID_RE})/page", Handler.page),
    ("POST", rf"/api/files/({UUID_RE})/extract", Handler.extract),
    ("POST", rf"/api/questions/({UUID_RE})/answer", Handler.answer),
    ("GET", r"/api/objects/(.+)", Handler.local_object),
]


def main():
    port = int(sys.argv[1]) if len(sys.argv) > 1 else 8080
    httpd = ThreadingHTTPServer(("0.0.0.0", port), Handler)
    print(f"Brixine running at http://localhost:{port}  (store={S.store}, model={PROVIDER.name}:{PROVIDER.model}, "
          f"dwg={S.dwg_kind or 'not available'})", flush=True)
    try:
        httpd.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
