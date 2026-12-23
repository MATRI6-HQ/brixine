"""WSGI entry point for production (Render):

    gunicorn -c server/gunicorn.conf.py --chdir server wsgi:application

Serves only the API (/health and /api/*). The website itself stays on Netlify.
"""
from __future__ import annotations

import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from brixine.config import load_settings  # noqa: E402
from brixine.web import Api, Request  # noqa: E402

SETTINGS = load_settings()
# Render's disk is wiped on every deploy: refuse to start there without Supabase rather than lose plans.
if os.environ.get("RENDER") and (SETTINGS.store != "supabase" or not SETTINGS.supabase_url or not SETTINGS.supabase_key):
    raise RuntimeError("Set SUPABASE_URL and SUPABASE_ANON_KEY in the Render dashboard (Environment).")
API = Api(SETTINGS)
REASONS = {200: "OK", 201: "Created", 204: "No Content", 400: "Bad Request", 401: "Unauthorized", 403: "Forbidden",
           404: "Not Found", 405: "Method Not Allowed", 409: "Conflict", 413: "Payload Too Large",
           422: "Unprocessable Entity", 429: "Too Many Requests", 500: "Internal Server Error", 502: "Bad Gateway", 503: "Service Unavailable"}


def _headers(environ):
    def get(name: str):
        key = name.upper().replace("-", "_")
        if key in ("CONTENT_TYPE", "CONTENT_LENGTH"):
            return environ.get(key)
        return environ.get("HTTP_" + key)
    return get


def application(environ, start_response):
    path = environ.get("PATH_INFO") or "/"
    method = environ.get("REQUEST_METHOD", "GET")
    if not Api.owns(path):
        res_status, body, headers = 404, b'{"error":{"code":"not_found","message":"Not found."}}', [("Content-Type", "application/json")]
    else:
        try:
            n = int(environ.get("CONTENT_LENGTH") or 0)
        except ValueError:
            n = 0
        stream = environ["wsgi.input"]
        req = Request(method, path, environ.get("QUERY_STRING", ""), _headers(environ), n, stream.read,
                      remote_addr=environ.get("REMOTE_ADDR", ""))
        res = API.handle(req)
        res_status, body, headers = res.status, res.body, res.headers
    headers = headers + [("Content-Length", str(len(body))), ("X-Content-Type-Options", "nosniff")]
    start_response(f"{res_status} {REASONS.get(res_status, 'Status')}", headers)
    return [body]
