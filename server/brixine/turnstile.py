"""Cloudflare Turnstile check, done on the server (the browser's token alone proves nothing).

Off when TURNSTILE_SECRET_KEY is not set, so the site works before CAPTCHA is switched on.
Docs: https://developers.cloudflare.com/turnstile/get-started/server-side-validation/
"""
from __future__ import annotations

import logging

import httpx

VERIFY_URL = "https://challenges.cloudflare.com/turnstile/v0/siteverify"


def verify(secret: str, token: str | None, ip: str | None = None, *, transport=None) -> bool:
    if not token or len(token) > 2048:
        return False
    data = {"secret": secret, "response": token}
    if ip and ip != "unknown":
        data["remoteip"] = ip
    try:
        with httpx.Client(timeout=10, transport=transport) as c:
            body = c.post(VERIFY_URL, data=data).json()
    except (httpx.HTTPError, ValueError):
        logging.warning("Turnstile verification unreachable")
        return False
    if not body.get("success"):
        logging.info("Turnstile rejected a token: %s", body.get("error-codes"))
    return bool(body.get("success"))
