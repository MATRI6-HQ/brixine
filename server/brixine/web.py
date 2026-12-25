"""The plan API, independent of any web server.

`Api.handle(Request) -> Response` holds all routing, auth, CORS and error handling. Two thin front ends
use it:

    server/app.py   local development: Python's built-in server, also serves the static site
    server/wsgi.py  production: any WSGI server, e.g. gunicorn on Render
"""
from __future__ import annotations

import hashlib
import hmac
import json
import mimetypes
import re
import threading
import time
import logging
import os
from dataclasses import dataclass, field
from typing import Callable
from urllib.parse import parse_qs, unquote

import httpx

from . import renders, service, turnstile
from .config import Settings
from .extract import ExtractionError, make_provider
from .images.provider import make_image_provider
from .ingest import IngestError
from .plans.versions import SnapshotError
from .questions.apply import AnswerError
from .store import LocalStore, StoreError, SupabaseStore

GUEST_RE = re.compile(r"^[A-Za-z0-9-]{8,64}$")
EMAIL_RE = re.compile(r"^[^@\s]+@[^@\s]+\.[^@\s]{2,}$")
PRIVACY_VERSION = "2026-12-23"   # bump with privacy.html; stored with each consent
UUID_RE = r"[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}"
# Browsers on these origins may call the API. Locked: the live site and local development only.
# Locked: the live site, plus localhost only when not running on Render (local development).
LIVE_ORIGIN_RE = re.compile(r"^https://brixine\.matri6\.com$")
ALLOWED_ORIGIN_RE = re.compile(r"^(https://brixine\.matri6\.com|http://localhost(:\d{1,5})?)$")
CORS_HEADERS = "Authorization, Content-Type, X-File-Name, X-Project-Name, X-Brixine-Guest"


def _no_constant(name: str):
    raise ValueError(f"{name} is not allowed")


def origin_allowed(origin: str | None) -> bool:
    pattern = LIVE_ORIGIN_RE if os.environ.get("RENDER") else ALLOWED_ORIGIN_RE
    return bool(origin) and bool(pattern.match(origin))


class ApiError(Exception):
    def __init__(self, status: int, code: str, message: str, retryable: bool = False, details=None):
        super().__init__(message)
        self.status, self.code, self.message, self.retryable, self.details = status, code, message, retryable, details


@dataclass
class Request:
    method: str
    path: str
    query: str
    headers: Callable[[str], str | None]      # case-insensitive header lookup
    content_length: int
    read: Callable[[int], bytes]              # read n bytes of the body
    store: SupabaseStore | None = None
    remote_addr: str = ""


@dataclass
class Response:
    status: int
    body: bytes = b""
    headers: list[tuple[str, str]] = field(default_factory=list)


class Api:
    def __init__(self, settings: Settings, provider=None, image_provider=None):
        self.s = settings
        self.provider = provider or make_provider(settings)
        self.images = image_provider or make_image_provider(settings)
        self._tokens: dict[str, tuple[str, float]] = {}
        self._lock = threading.Lock()
        self._reads = {}
        self._writes = {}
        self.routes = [
            ("GET", r"/health", Api.health),
            ("GET", r"/api/health", Api.health),
            ("GET", rf"/api/projects/({UUID_RE})", Api.get_project),
            ("POST", r"/api/leads", Api.lead),
            ("POST", rf"/api/projects/({UUID_RE})/files", Api.upload),
            ("POST", rf"/api/projects/({UUID_RE})/confirm", Api.confirm),
            ("POST", rf"/api/projects/({UUID_RE})/draft", Api.draft),
            ("POST", rf"/api/projects/({UUID_RE})/draft/discard", Api.discard_draft),
            ("POST", rf"/api/projects/({UUID_RE})/workspace", Api.workspace),
            ("POST", rf"/api/projects/({UUID_RE})/renders", Api.render_submit),
            ("GET", rf"/api/renders/({UUID_RE})", Api.render_status),
            ("POST", rf"/api/files/({UUID_RE})/ingest", Api.reingest),
            ("POST", rf"/api/files/({UUID_RE})/page", Api.page),
            ("POST", rf"/api/files/({UUID_RE})/extract", Api.extract),
            ("POST", rf"/api/questions/({UUID_RE})/answer", Api.answer),
            ("GET", r"/api/objects/(.+)", Api.local_object),
        ]

    @staticmethod
    def owns(path: str) -> bool:
        return path == "/health" or path.startswith("/api/")

    # ------------------------------------------------------------------ entry point
    def handle(self, req: Request) -> Response:
        origin = req.headers("Origin")
        cors = []
        if origin_allowed(origin):
            cors = [("Access-Control-Allow-Origin", origin), ("Vary", "Origin"),
                    ("Access-Control-Allow-Headers", CORS_HEADERS), ("Access-Control-Allow-Methods", "GET, POST, OPTIONS"),
                    ("Access-Control-Max-Age", "600")]
        if req.method == "OPTIONS":
            return Response(204 if cors else 403, b"", cors)
        if req.method == "POST" and origin and not cors:
            return self._err(403, "bad_origin", "Please open the Lab to continue.")
        try:
            if req.content_length < 0:
                raise ApiError(400, "bad_length", "Invalid request length.")
            for m, pattern, fn in self.routes:
                match = re.fullmatch(pattern, req.path)
                if m == req.method and match:
                    res = fn(self, req, *match.groups())
                    break
            else:
                raise ApiError(404, "not_found", "Unknown API route.")
        except ApiError as e:
            res = self._err(e.status, e.code, e.message, e.retryable, e.details)
        except IngestError as e:
            res = self._err(getattr(e, "status", 422), e.code, e.message, e.retryable)
        except ExtractionError as e:
            res = self._err(502 if e.code == "model_failed" else 422, e.code, e.message, e.retryable, e.details)
        except SnapshotError as e:
            res = self._err(422, "invalid_plan", str(e), False, e.errors)
        except AnswerError as e:
            res = self._err(400, "bad_answer", str(e))
        except StoreError as e:
            res = self._err(e.status, e.code, e.message, e.status >= 500)
        except httpx.HTTPError:
            res = self._err(502, "storage_unreachable", "Could not reach project storage. Please retry.", True)
        except Exception as e:
            logging.error("Plan request failed (%s)", type(e).__name__)
            res = self._err(500, "server_error", "Something went wrong on our side. Please try again.", True)
        finally:
            if req.store:
                req.store.http.close()
        res.headers.extend(cors)
        return res

    # ------------------------------------------------------------------ helpers
    @staticmethod
    def json(status: int, obj) -> Response:
        body = json.dumps(obj, ensure_ascii=False, default=str).encode("utf-8")
        return Response(status, body, [("Content-Type", "application/json; charset=utf-8"), ("Cache-Control", "no-store")])

    def _err(self, status, code, message, retryable=False, details=None) -> Response:
        return self.json(status, {"error": {"code": code, "message": message, "retryable": retryable, "details": details}})

    def _body(self, req: Request, limit: int) -> bytes:
        n = req.content_length
        if n > limit:
            raise ApiError(413, "too_large", f"That file is {n / 1048576:.1f} MB. The limit is {self.s.max_file_mb:g} MB; "
                           "try a PDF export or a smaller image.")
        return req.read(n) if n else b""

    def _json_body(self, req: Request) -> dict:
        raw = self._body(req, 8 * 1024 * 1024)
        try:
            data = json.loads(raw or b"{}", parse_constant=_no_constant)   # no NaN / Infinity
        except (ValueError, RecursionError) as e:
            raise ApiError(400, "bad_json", "The request wasn't valid JSON.") from e
        if not isinstance(data, dict):
            raise ApiError(400, "bad_json", "The request wasn't a JSON object.")
        return data

    def resolve_user(self, req: Request) -> tuple[str, str | None]:
        """Return (owner_id, token). Supabase mode verifies the token with Supabase Auth."""
        auth = req.headers("Authorization") or ""
        token = auth[7:].strip() if auth.lower().startswith("bearer ") else None
        if self.s.store == "supabase":
            if not token:
                raise ApiError(401, "signed_out", "Your session has ended. Reload the Lab to start a new one.")
            key = hashlib.sha256(token.encode()).hexdigest()
            with self._lock:
                hit = self._tokens.get(key)
            if hit and hit[1] > time.time():
                return hit[0], token
            try:
                r = httpx.get(f"{self.s.supabase_url}/auth/v1/user",
                              headers={"apikey": self.s.supabase_key, "Authorization": f"Bearer {token}"}, timeout=15)
            except httpx.HTTPError as e:
                raise ApiError(502, "auth_unreachable", "Couldn't reach the sign-in service. Try again.", True) from e
            if r.status_code != 200:
                raise ApiError(401, "signed_out", "Your session has expired. Reload the Lab to sign in again.")
            uid = r.json()["id"]
            with self._lock:
                if len(self._tokens) > 5000:
                    self._tokens.clear()
                self._tokens[key] = (uid, time.time() + 60)   # a signed-out token stops working within a minute
            return uid, token
        guest = req.headers("X-Brixine-Guest") or ""
        return (guest if GUEST_RE.match(guest) else "local-guest"), None

    def store_for(self, req: Request):
        owner, token = self.resolve_user(req)
        if self.s.store == "supabase":
            req.store = SupabaseStore(self.s.supabase_url, self.s.supabase_key, token, owner, self.s.plan_bucket)
            return req.store
        return LocalStore(self.s.data_dir, owner)

    # ------------------------------------------------------------------ routes
    def health(self, req: Request) -> Response:
        captcha = self.s.turnstile_site_key if (self.s.turnstile_site_key and self.s.turnstile_secret) else None
        # Public: only what the pages need (no converter name, thresholds or internals).
        return self.json(200, {"ok": True, "store": self.s.store, "provider": self.provider.name, "model": self.provider.model,
                               "dwg": bool(self.s.dwg_kind), "max_file_mb": self.s.max_file_mb,
                               "turnstile_site_key": captcha,
                               "images": {"enabled": self.images_on, "provider": self.images.name, "model": self.images.model,
                                          "per_user_day": self.s.images_per_user_day, "privacy_version": renders.RENDER_PRIVACY_VERSION}})

    # ------------------------------------------------------------------ early-access form
    LEAD_FIELDS = {"name": 120, "email": 200, "phone": 40, "role": 80, "company": 160, "city": 120, "message": 2000,
                   "page": 120, "referrer": 300}

    def lead(self, req: Request) -> Response:
        d = self._json_body(req)
        if d.get("website"):                      # honeypot: pretend it worked
            return self.json(200, {"ok": True})
        row = {k: (str(d[k]).strip()[:n] or None) if d.get(k) is not None else None for k, n in self.LEAD_FIELDS.items()}
        row["email"] = (row["email"] or "").lower() or None
        if not row["name"] or not row["email"] or not EMAIL_RE.match(row["email"]):
            raise ApiError(400, "bad_lead", "Please add your name and a valid email.")
        if d.get("consent") is not True:
            raise ApiError(400, "no_consent", "Please tick the box to agree to the privacy notice.")
        row.update(wants_demo=bool(d.get("wants_demo")), source="lab" if d.get("source") == "lab" else "home",
                   privacy_version=PRIVACY_VERSION)
        if self.s.turnstile_secret and not turnstile.verify(self.s.turnstile_secret, d.get("captcha_token"), self.client_ip(req)):
            raise ApiError(400, "captcha", "Please complete the quick check (the box above the button) and try again.", True)
        if self.s.store == "supabase":
            if len(self.s.server_secret) < 32:
                raise ApiError(503, "leads_unavailable", "The contact form is unavailable right now. Please try again later.", True)
            store = req.store = SupabaseStore(self.s.supabase_url, self.s.supabase_key, None, "public", self.s.plan_bucket)
        else:
            store = LocalStore(self.s.data_dir, "_leads")
        hit = store.claim(self.s.server_secret, "lead", [
            {"scope": "ip", "key": self.ip_key(req), "limit": self.s.leads_per_ip_day},
            {"scope": "global", "key": "all", "limit": self.s.leads_global_day}])
        if hit != "ok":
            raise ApiError(429, "lead_limit", "We've received several messages from your network today. "
                           "Please try again tomorrow" + (f" or email {self.s.contact_email}" if self.s.contact_email else "") + ".")
        store.submit_lead(self.s.server_secret, row)
        return self.json(201, {"ok": True})

    def get_project(self, req: Request, pid: str) -> Response:
        params = parse_qs(req.query)
        name = params.get("name", [None])[0]
        file_id = params.get("file", [None])[0]
        return self.json(200, service.project_state(self.store_for(req), pid, name, file_id))

    def upload(self, req: Request, pid: str) -> Response:
        st = self.store_for(req)
        name = unquote(req.headers("X-File-Name") or "")
        if not name:
            raise ApiError(400, "no_name", "The upload had no file name.")
        service.check_upload(name, req.content_length, self.s.max_file_bytes)
        data = self._body(req, self.s.max_file_bytes)
        f = service.upload_file(st, self.s, pid, name, data, unquote(req.headers("X-Project-Name") or "") or None)
        return self.json(201, {"file": f})

    def reingest(self, req: Request, fid: str) -> Response:
        return self.json(200, {"file": service.ingest_file(self.store_for(req), self.s, fid)})

    @staticmethod
    def page_number(value):
        if type(value) is not int or value < 0:
            raise ApiError(400, "bad_page", "Please choose a valid page.")
        return value

    def page(self, req: Request, fid: str) -> Response:
        body = self._json_body(req)
        return self.json(200, {"file": service.select_page(self.store_for(req), fid, self.page_number(body.get("page", 0)))})

    def extract(self, req: Request, fid: str) -> Response:
        body = self._json_body(req)
        page = body.get("page")
        if page is not None:
            page = self.page_number(page)
        store = self.store_for(req)
        if store.kind == "supabase":
            # Bound repeated model calls from one guest on this worker.
            now = time.monotonic()
            with self._lock:
                if len(self._reads) >= 1024:
                    self._reads = {k: v for k, v in self._reads.items() if v[-1] > now - 60}
                recent = [t for t in self._reads.get(store.owner, []) if t > now - 60]
                if len(recent) >= 6:
                    raise ApiError(429, "rate_limit", "Please wait a minute before reading another plan.", True)
                self._reads[store.owner] = recent + [now]
        return self.json(200, service.extract(store, self.s, self.provider, fid, page, claim=lambda: self.claim_ai(req, store)))

    # ------------------------------------------------------------------ daily limits
    AI_LIMIT_MESSAGES = {
        "user": "You've used today's {n} AI plan reads. Your plan is saved here: come back tomorrow to read it.",
        "ip": "Today's AI plan-read limit for your network has been reached. Your plan is saved: please try again tomorrow.",
        "global": "Brixine has reached today's limit for AI plan reading. Your plan is saved: please try again tomorrow.",
    }

    def client_ip(self, req: Request) -> str:
        ip = (req.headers(self.s.client_ip_header) or "").strip()
        if not ip:
            ip = (req.headers("X-Forwarded-For") or "").split(",")[0].strip()
        return (ip or req.remote_addr or "unknown")[:64]

    def ip_key(self, req: Request) -> str:
        """IP addresses are stored only as a keyed hash."""
        return hmac.new((self.s.server_secret or "local").encode(), self.client_ip(req).encode(), hashlib.sha256).hexdigest()[:32]

    def claim_ai(self, req: Request, store) -> None:
        if store.kind == "supabase" and len(self.s.server_secret) < 32:
            logging.error("BRIXINE_SERVER_SECRET is missing or too short: AI reads are paused (fail closed).")
            raise ApiError(503, "ai_paused", "AI plan reading is paused for maintenance. Your plan is saved: please try again later.")
        limits = [{"scope": "user", "key": store.owner, "limit": self.s.ai_per_user_day},
                  {"scope": "ip", "key": self.ip_key(req), "limit": self.s.ai_per_ip_day},
                  {"scope": "global", "key": "all", "limit": self.s.ai_global_day}]
        try:
            hit = store.claim(self.s.server_secret, "ai_read", limits)
        except StoreError as e:
            logging.error("Daily AI limits unavailable (%s): AI reads are paused (fail closed).", e.code)
            raise ApiError(503, "ai_paused", "AI plan reading is paused for maintenance. Your plan is saved: please try again later.")
        if hit != "ok":
            raise ApiError(429, "ai_limit", self.AI_LIMIT_MESSAGES.get(hit, self.AI_LIMIT_MESSAGES["global"]).format(n=self.s.ai_per_user_day))

    IMAGE_LIMIT_MESSAGES = {
        "user": "You've made today's {n} AI images (retries count too). Your 3D views are saved: come back tomorrow.",
        "ip": "Today's AI image limit for your network has been reached. Your 3D views are saved: please try again tomorrow.",
        "global": "Brixine has reached today's limit for AI images. Your 3D views are saved: please try again tomorrow.",
    }

    def claim_image(self, req: Request, store) -> None:
        """One unit of the daily image allowance, retries included. Can't check = don't generate."""
        paused = StoreError("AI images are paused for maintenance. Your 3D views are saved: please try again later.", 503, "images_paused")
        if store.kind == "supabase" and len(self.s.server_secret) < 32:
            logging.error("BRIXINE_SERVER_SECRET is missing or too short: AI images are paused (fail closed).")
            raise paused
        limits = [{"scope": "user", "key": store.owner, "limit": self.s.images_per_user_day},
                  {"scope": "ip", "key": self.ip_key(req), "limit": self.s.images_per_ip_day},
                  {"scope": "global", "key": "all", "limit": self.s.images_global_day}]
        try:
            hit = store.claim(self.s.server_secret, "image", limits)
        except StoreError as e:
            logging.error("Daily image limits unavailable (%s): AI images are paused (fail closed).", e.code)
            raise paused from None
        if hit != "ok":
            raise StoreError(self.IMAGE_LIMIT_MESSAGES.get(hit, self.IMAGE_LIMIT_MESSAGES["global"]).format(n=self.s.images_per_user_day), 429, "image_limit")

    @property
    def images_on(self) -> bool:
        """Steps 07-08 are offered only with a real image service. The offline stand-in is for local
        development (local store) or an explicit demo (BRIXINE_IMAGES_DEMO=1), never the live site."""
        return self.images.name != "mock" or self.s.store == "local" or self.s.images_demo

    def render_submit(self, req: Request, pid: str) -> Response:
        if not self.images_on:
            raise ApiError(503, "images_off", "AI room images are coming soon.")
        body = self._json_body(req)
        store = self.store_for(req)
        self._throttle(store, "render", 12)
        out, created = service.submit_render(store, self.s, self.images, pid, body, claim=lambda: self.claim_image(req, store))
        return self.json(201 if created else 200, {"render": out, "created": created})

    def render_status(self, req: Request, rid: str) -> Response:
        store = self.store_for(req)
        self._throttle(store, "render_status", 90)
        return self.json(200, {"render": renders.advance(store, self.s, self.images, rid, claim=lambda: self.claim_image(req, store))})

    def answer(self, req: Request, qid: str) -> Response:
        return self.json(200, service.answer(self.store_for(req), self.s, qid, self._json_body(req)))

    def confirm(self, req: Request, pid: str) -> Response:
        body = self._json_body(req)
        if not isinstance(body.get("plan"), dict):
            raise ApiError(400, "no_plan", "No plan was sent.")
        if body.get("extraction_id") is not None and not re.fullmatch(UUID_RE, str(body["extraction_id"])):
            raise ApiError(400, "bad_extraction", "Invalid plan source.")
        store = self.store_for(req)
        self._throttle(store, "confirm", 20)
        return self.json(200, service.confirm(store, pid, body["plan"], body.get("extraction_id"), self.s.server_secret))

    def _throttle(self, store, what: str, per_minute: int) -> None:
        """Per-guest cap on how often a write can be repeated (autosave, confirm), on this worker."""
        now = time.monotonic()
        key = f"{what}:{store.owner}"
        with self._lock:
            if len(self._writes) >= 2048:
                self._writes = {k: v for k, v in self._writes.items() if v and v[-1] > now - 60}
            recent = [t for t in self._writes.get(key, []) if t > now - 60]
            if len(recent) >= per_minute:
                raise ApiError(429, "rate_limit", "Saving too often. Please wait a few seconds.", True)
            self._writes[key] = recent + [now]

    def draft(self, req: Request, pid: str) -> Response:
        body = self._json_body(req)
        if not isinstance(body.get("plan"), dict):
            raise ApiError(400, "no_plan", "No plan was sent.")
        ex = body.get("extraction_id")
        if ex is not None and not re.fullmatch(UUID_RE, str(ex)):
            raise ApiError(400, "bad_extraction", "Invalid plan source.")
        store = self.store_for(req)
        self._throttle(store, "draft", 40)
        return self.json(200, service.save_draft(store, pid, body["plan"], ex, body.get("base_version")))

    def discard_draft(self, req: Request, pid: str) -> Response:
        return self.json(200, service.discard_draft(self.store_for(req), pid))

    def workspace(self, req: Request, pid: str) -> Response:
        body = self._json_body(req)
        store = self.store_for(req)
        self._throttle(store, "workspace", 60)
        return self.json(200, service.save_workspace(store, pid, body.get("patch")))

    def local_object(self, req: Request, path: str) -> Response:
        if self.s.store != "local":
            raise ApiError(404, "not_found", "Not found.")
        # <img> tags can't send headers, so local objects are readable by path (guest ids are unguessable).
        p = unquote(path)
        owner = p.split("/", 1)[0]
        if not GUEST_RE.fullmatch(owner) or not (
                re.fullmatch(r"[a-zA-Z0-9-]+/[a-fA-F0-9-]{36}/[a-fA-F0-9-]{36}/page-[0-9]+\.png", p)
                or re.fullmatch(r"[a-zA-Z0-9-]+/[a-fA-F0-9-]{36}/renders/[a-fA-F0-9-]{36}/(view\.jpg|mask\.png|source\.jpg|result-[12]\.jpg|check-[12]\.png)", p)):
            raise ApiError(404, "not_found", "Not found.")
        data = LocalStore(self.s.data_dir, owner).get_object(p)
        return Response(200, data, [("Content-Type", mimetypes.guess_type(p)[0] or "application/octet-stream"),
                                    ("Cache-Control", "private, max-age=3600")])
