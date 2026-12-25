"""Persistence behind a tiny interface: insert / update / get / select rows, put / get objects.

SupabaseStore acts with the signed-in user's own access token, so Postgres row level
security decides what they can see (no service key on the server). LocalStore keeps
everything on disk for offline development and tests, and applies the same owner rule.
"""
from __future__ import annotations

import json
import threading
import uuid
from datetime import datetime, timezone
from pathlib import Path
from typing import Protocol
from urllib.parse import quote

import httpx


class StoreError(Exception):
    def __init__(self, message: str, status: int = 500, code: str = "store_error"):
        super().__init__(message)
        self.message, self.status, self.code = message, status, code


def now() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="microseconds")


class Store(Protocol):
    owner: str
    kind: str

    def insert(self, table: str, row: dict) -> dict: ...
    def insert_many(self, table: str, rows: list[dict]) -> list[dict]: ...
    def update(self, table: str, row_id: str, fields: dict) -> dict: ...
    def get(self, table: str, row_id: str) -> dict | None: ...
    def select(self, table: str, order: str | None = None, desc: bool = False, limit: int | None = None, columns: str = "*", **eq) -> list[dict]: ...
    def put_object(self, path: str, data: bytes, content_type: str) -> None: ...
    def get_object(self, path: str) -> bytes: ...
    def object_url(self, path: str) -> str: ...
    def claim(self, secret: str, kind: str, limits: list[dict]) -> str: ...
    def get_draft(self, project_id: str) -> dict | None: ...
    def put_draft(self, project_id: str, fields: dict) -> dict: ...
    def delete_draft(self, project_id: str) -> None: ...
    def save_version(self, secret: str, project_id: str, plan: dict, plan_hash: str, extraction_id: str | None) -> tuple[dict, bool]: ...
    def get_workspace(self, project_id: str) -> dict | None: ...
    def put_workspace(self, project_id: str, data: dict) -> dict: ...
    def object_urls(self, paths: list[str]) -> dict: ...
    def render_create(self, secret: str, row: dict) -> tuple[dict, bool]: ...
    def render_update(self, secret: str, render_id: str, fields: dict) -> dict: ...
    def render_lease(self, secret: str, render_id: str, seconds: int) -> dict | None: ...


# Fields the API may change on a render after it is made (same list as public.brixine_render_update).
RENDER_FIELDS = {"status", "attempts", "job", "cost_usd", "result_path", "overlay_path", "check_result", "mismatch",
                 "error", "error_code", "lease_until"}
MAX_RENDERS_PER_USER = 600    # same default as private.setting_int('max_renders_per_user', 600)


MAX_VERSIONS_PER_USER = 100   # same default as private.setting_int('max_versions_per_user', 100)


def today_india() -> str:
    from datetime import timedelta
    return (datetime.now(timezone.utc) + timedelta(hours=5, minutes=30)).date().isoformat()


# ----------------------------------------------------------------------------- local
class LocalStore:
    kind = "local"
    _lock = threading.RLock()

    def __init__(self, root: Path, owner: str):
        self.root, self.owner = Path(root), owner
        self.root.mkdir(parents=True, exist_ok=True)
        self.db_path = self.root / "db.json"

    def _load(self) -> dict:
        if self.db_path.exists():
            return json.loads(self.db_path.read_text(encoding="utf-8"))
        return {}

    def _save(self, db: dict) -> None:
        tmp = self.db_path.with_suffix(".tmp")
        tmp.write_text(json.dumps(db, ensure_ascii=False), encoding="utf-8")
        tmp.replace(self.db_path)

    def insert(self, table: str, row: dict) -> dict:
        return self.insert_many(table, [row])[0]

    def insert_many(self, table: str, rows: list[dict]) -> list[dict]:
        if table == "renders":   # like Postgres: only through render_create (server secret)
            raise StoreError("You don't have access to this project.", 403, "forbidden")
        with self._lock:
            db = self._load()
            t = db.setdefault(table, {})
            out = []
            for r in rows:
                r = {"id": str(uuid.uuid4()), "created_at": now(), **r, "owner": self.owner}
                if r["id"] in t:   # never overwrite a row; another owner's row looks like it doesn't exist
                    if t[r["id"]]["owner"] != self.owner:
                        raise StoreError("Not found.", 404, "not_found")
                    raise StoreError("That record already exists.", 409, "conflict")
                if table == "plan_versions" and any(v["project_id"] == r["project_id"] and v["version"] == r["version"] for v in t.values()):
                    raise StoreError("That plan version already exists.", 409, "conflict")
                t[r["id"]] = r
                out.append(r)
            self._save(db)
            return out

    def update(self, table: str, row_id: str, fields: dict) -> dict:
        if table == "plan_versions":
            raise StoreError("Confirmed plan versions can't be changed.", 403, "immutable")
        if table == "renders":
            raise StoreError("You don't have access to this project.", 403, "forbidden")
        with self._lock:
            db = self._load()
            row = db.get(table, {}).get(row_id)
            if not row or row["owner"] != self.owner:
                raise StoreError("Not found.", 404, "not_found")
            row.update(fields)
            self._save(db)
            return row

    def get(self, table: str, row_id: str) -> dict | None:
        row = self._load().get(table, {}).get(row_id)
        return row if row and row["owner"] == self.owner else None

    def select(self, table: str, order: str | None = None, desc: bool = False, limit: int | None = None, columns: str = "*", **eq) -> list[dict]:
        rows = [r for r in self._load().get(table, {}).values()
                if r["owner"] == self.owner and all(r.get(k) == v for k, v in eq.items())]
        if order:
            rows.sort(key=lambda r: (r.get(order) is None, r.get(order)), reverse=desc)
        return rows[:limit]

    def _obj(self, path: str) -> Path:
        if not path.startswith(self.owner + "/") or ".." in path:
            raise StoreError("Not allowed.", 403, "forbidden")
        root = (self.root / "objects").resolve()
        target = (root / path).resolve()
        if root not in target.parents or "\\" in path or ":" in path:
            raise StoreError("Not allowed.", 403, "forbidden")
        return target

    def put_object(self, path: str, data: bytes, content_type: str) -> None:
        p = self._obj(path)
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_bytes(data)

    def get_object(self, path: str) -> bytes:
        p = self._obj(path)
        if not p.exists():
            raise StoreError("File not found.", 404, "not_found")
        return p.read_bytes()

    def object_url(self, path: str) -> str:
        return "/api/objects/" + quote(path)

    def object_urls(self, paths: list[str]) -> dict:
        return {p: self.object_url(p) for p in paths}

    # renders (steps 07-08): same rules as the brixine_render_* functions in Postgres
    def render_create(self, secret: str, row: dict) -> tuple[dict, bool]:
        with self._lock:
            db = self._load()
            p = db.get("projects", {}).get(row["project_id"])
            v = db.get("plan_versions", {}).get(row["plan_version_id"])
            if not p or p["owner"] != self.owner or not v or v["project_id"] != row["project_id"]:
                raise StoreError("You don't have access to this project.", 403, "forbidden")
            t = db.setdefault("renders", {})
            same = next((r for r in t.values() if r["project_id"] == row["project_id"] and r["request_key"] == row["request_key"]), None)
            if same:
                return same, False
            if sum(1 for r in t.values() if r["owner"] == self.owner) >= MAX_RENDERS_PER_USER:
                raise StoreError(f"This account has reached {MAX_RENDERS_PER_USER} AI images. Delete an old project to make more.", 429, "limit")
            r = {**row, "owner": self.owner, "created_at": now(), "updated_at": now(), "lease_until": None}
            t[r["id"]] = r
            self._save(db)
            return r, True

    def render_update(self, secret: str, render_id: str, fields: dict) -> dict:
        bad = set(fields) - RENDER_FIELDS
        if bad:
            raise StoreError("Not allowed.", 403, "forbidden")
        with self._lock:
            db = self._load()
            r = db.get("renders", {}).get(render_id)
            if not r or r["owner"] != self.owner:
                raise StoreError("Not found.", 404, "not_found")
            r.update(fields)
            r["updated_at"] = now()
            self._save(db)
            return r

    def render_lease(self, secret: str, render_id: str, seconds: int) -> dict | None:
        with self._lock:
            db = self._load()
            r = db.get("renders", {}).get(render_id)
            if not r or r["owner"] != self.owner:
                return None
            t = datetime.now(timezone.utc)
            until = r.get("lease_until")
            if until and datetime.fromisoformat(until) > t:
                return None
            from datetime import timedelta
            r["lease_until"] = (t + timedelta(seconds=seconds)).isoformat()
            self._save(db)
            return dict(r)

    def submit_lead(self, secret: str, lead: dict) -> None:
        self.insert("leads", {"id": str(uuid.uuid4()), **lead})

    # drafts: one per project, keyed by project id
    def get_draft(self, project_id: str) -> dict | None:
        row = self._load().get("plan_drafts", {}).get(project_id)
        return row if row and row["owner"] == self.owner else None

    def put_draft(self, project_id: str, fields: dict) -> dict:
        with self._lock:
            db = self._load()
            p = db.get("projects", {}).get(project_id)
            if not p or p["owner"] != self.owner:
                raise StoreError("You don't have access to this project.", 403, "forbidden")
            t = db.setdefault("plan_drafts", {})
            row = {**fields, "project_id": project_id, "owner": self.owner, "updated_at": now()}
            t[project_id] = row
            self._save(db)
            return row

    def delete_draft(self, project_id: str) -> None:
        with self._lock:
            db = self._load()
            t = db.get("plan_drafts", {})
            if project_id in t and t[project_id]["owner"] == self.owner:
                del t[project_id]
                self._save(db)

    # steps 04-08 working state: one row per project (public.project_workspace)
    def get_workspace(self, project_id: str) -> dict | None:
        row = self._load().get("project_workspace", {}).get(project_id)
        return row if row and row["owner"] == self.owner else None

    def put_workspace(self, project_id: str, data: dict) -> dict:
        with self._lock:
            db = self._load()
            p = db.get("projects", {}).get(project_id)
            if not p or p["owner"] != self.owner:
                raise StoreError("You don't have access to this project.", 403, "forbidden")
            row = {"project_id": project_id, "owner": self.owner, "data": data, "updated_at": now()}
            db.setdefault("project_workspace", {})[project_id] = row
            self._save(db)
            return row

    def save_version(self, secret: str, project_id: str, plan: dict, plan_hash: str, extraction_id: str | None) -> tuple[dict, bool]:
        """Same rules as public.brixine_save_version in Postgres."""
        with self._lock:
            db = self._load()
            p = db.get("projects", {}).get(project_id)
            if not p or p["owner"] != self.owner:
                raise StoreError("You don't have access to this project.", 403, "forbidden")
            t = db.setdefault("plan_versions", {})
            mine = [v for v in t.values() if v["project_id"] == project_id]
            latest = max(mine, key=lambda v: v["version"], default=None)
            if latest and latest["plan_hash"] == plan_hash:
                return latest, False
            if sum(1 for v in t.values() if v["owner"] == self.owner) >= MAX_VERSIONS_PER_USER:
                raise StoreError(f"This account has reached {MAX_VERSIONS_PER_USER} saved plan versions. "
                                 "Delete an old project to save more.", 429, "limit")
            row = {"id": str(uuid.uuid4()), "created_at": now(), "project_id": project_id, "owner": self.owner,
                   "version": (latest["version"] + 1) if latest else 1, "plan": plan, "plan_hash": plan_hash,
                   "source_extraction_id": extraction_id}
            t[row["id"]] = row
            self._save(db)
            return row, True

    def claim(self, secret: str, kind: str, limits: list[dict]) -> str:
        """Same rules as public.brixine_claim in Postgres, for local runs and tests."""
        with self._lock:
            db = self._load()
            usage = db.setdefault("_usage", {})
            day = today_india()
            keys = [f"{day}|{kind}:{x['scope']}|{x['key']}" for x in limits]
            for k, x in zip(keys, limits):
                if usage.get(k, 0) >= x["limit"]:
                    return x["scope"]
            for k in keys:
                usage[k] = usage.get(k, 0) + 1
            self._save(db)
            return "ok"


# ----------------------------------------------------------------------------- supabase
class SupabaseStore:
    kind = "supabase"

    def __init__(self, url: str, key: str, token: str, owner: str, bucket: str = "plans"):
        self.url, self.bucket, self.owner = url, bucket, owner
        headers = {"apikey": key}
        if token:   # without a user token the request runs as the public (anon) role
            headers["Authorization"] = f"Bearer {token}"
        self.http = httpx.Client(timeout=60, headers=headers)

    def _check(self, r: httpx.Response) -> httpx.Response:
        if r.status_code < 300:
            return r
        try:
            body = r.json()
        except ValueError:
            body = None
        body = body if isinstance(body, dict) else {}
        msg = str(body.get("message") or body.get("error") or r.text)
        code = str(body.get("code", ""))
        if code in ("PGRST205", "42P01") or "does not exist" in msg:
            raise StoreError("The database is missing the plan tables. Run the migration in supabase/migrations.", 500, "schema_missing")
        if code == "P0001":   # a limit enforced by the database (e.g. projects or files per guest)
            raise StoreError(msg[:300], 429, "limit")
        if r.status_code in (401, 403) or code == "42501":
            raise StoreError("You don't have access to this project.", 403, "forbidden")
        if r.status_code == 409 or code == "23505":
            raise StoreError("That item already exists.", 409, "conflict")
        raise StoreError("The database could not complete this request. Please retry.", 502, "store_error")

    def insert(self, table: str, row: dict) -> dict:
        return self.insert_many(table, [row])[0]

    def insert_many(self, table: str, rows: list[dict]) -> list[dict]:
        if not rows:
            return []
        rows = [{**r, "owner": self.owner} for r in rows]
        r = self._check(self.http.post(f"{self.url}/rest/v1/{table}", json=rows, headers={"Prefer": "return=representation"}))
        return r.json()

    def update(self, table: str, row_id: str, fields: dict) -> dict:
        r = self._check(self.http.patch(f"{self.url}/rest/v1/{table}", params={"id": f"eq.{row_id}"}, json=fields,
                                        headers={"Prefer": "return=representation"}))
        data = r.json()
        if not data:
            raise StoreError("Not found.", 404, "not_found")
        return data[0]

    def get(self, table: str, row_id: str) -> dict | None:
        rows = self.select(table, id=row_id)
        return rows[0] if rows else None

    def select(self, table: str, order: str | None = None, desc: bool = False, limit: int | None = None, columns: str = "*", **eq) -> list[dict]:
        params = {"select": columns, **{k: f"eq.{v}" for k, v in eq.items()}}
        if limit is not None:
            params["limit"] = str(limit)
        if order:
            params["order"] = f"{order}.{'desc' if desc else 'asc'}"
        return self._check(self.http.get(f"{self.url}/rest/v1/{table}", params=params)).json()

    def _opath(self, path: str) -> str:
        if not path.startswith(self.owner + "/") or any(p in ("", ".", "..") or "\\" in p for p in path.split("/")):
            raise StoreError("Not allowed.", 403, "forbidden")
        return "/".join(quote(p) for p in path.split("/"))

    def put_object(self, path: str, data: bytes, content_type: str) -> None:
        self._check(self.http.post(f"{self.url}/storage/v1/object/{self.bucket}/{self._opath(path)}", content=data,
                                   headers={"Content-Type": content_type, "x-upsert": "true"}))

    def get_object(self, path: str) -> bytes:
        return self._check(self.http.get(f"{self.url}/storage/v1/object/authenticated/{self.bucket}/{self._opath(path)}")).content

    def submit_lead(self, secret: str, lead: dict) -> None:
        r = self.http.post(f"{self.url}/rest/v1/rpc/brixine_submit_lead", json={"p_secret": secret, "p_lead": lead})
        if r.status_code >= 300:
            if r.status_code == 400 or "23514" in r.text:
                raise StoreError("One of the fields is too long or not in the right format.", 400, "bad_lead")
            raise StoreError("The contact form is unavailable right now. Please try again later.", 503, "leads_unavailable")

    def claim(self, secret: str, kind: str, limits: list[dict]) -> str:
        r = self.http.post(f"{self.url}/rest/v1/rpc/brixine_claim", json={"p_secret": secret, "p_kind": kind, "p_limits": limits})
        if r.status_code == 200:
            return r.json()
        # Function missing (migration not run) or secret rejected: callers fail closed.
        raise StoreError("Daily limits are not set up on the server.", 503, "limits_unavailable")

    def get_draft(self, project_id: str) -> dict | None:
        try:
            rows = self.select("plan_drafts", project_id=project_id)
        except StoreError as e:
            if e.code == "schema_missing":      # migration 20261224000001 not run yet: no drafts
                return None
            raise
        return rows[0] if rows else None

    def put_draft(self, project_id: str, fields: dict) -> dict:
        r = self._check(self.http.post(f"{self.url}/rest/v1/plan_drafts", params={"on_conflict": "project_id"},
                                       json={**fields, "project_id": project_id, "owner": self.owner},
                                       headers={"Prefer": "resolution=merge-duplicates,return=representation"}))
        return r.json()[0]

    def delete_draft(self, project_id: str) -> None:
        r = self.http.delete(f"{self.url}/rest/v1/plan_drafts", params={"project_id": f"eq.{project_id}"})
        if r.status_code >= 300 and r.status_code != 404:
            try:
                self._check(r)
            except StoreError as e:
                if e.code != "schema_missing":
                    raise

    def save_version(self, secret: str, project_id: str, plan: dict, plan_hash: str, extraction_id: str | None) -> tuple[dict, bool]:
        r = self.http.post(f"{self.url}/rest/v1/rpc/brixine_save_version",
                           json={"p_secret": secret, "p_project": project_id, "p_plan": plan, "p_hash": plan_hash,
                                 "p_extraction": extraction_id})
        if r.status_code == 404 and "PGRST202" in r.text:
            raise StoreError("Version saving function missing.", 503, "rpc_missing")
        row = self._check(r).json()
        created = bool(row.pop("created", False))
        return row, created

    def get_workspace(self, project_id: str) -> dict | None:
        try:
            rows = self.select("project_workspace", project_id=project_id)
        except StoreError as e:
            if e.code == "schema_missing":      # steps 04-08 migration not run yet: start empty
                return None
            raise
        return rows[0] if rows else None

    def put_workspace(self, project_id: str, data: dict) -> dict:
        r = self._check(self.http.post(f"{self.url}/rest/v1/project_workspace", params={"on_conflict": "project_id"},
                                       json={"project_id": project_id, "owner": self.owner, "data": data},
                                       headers={"Prefer": "resolution=merge-duplicates,return=representation"}))
        return r.json()[0]

    def object_urls(self, paths: list[str]) -> dict:
        """Signed links for many files in one request."""
        paths = list(dict.fromkeys(paths))
        if not paths:
            return {}
        for p in paths:
            self._opath(p)
        r = self._check(self.http.post(f"{self.url}/storage/v1/object/sign/{self.bucket}", json={"expiresIn": 3600, "paths": paths}))
        out = {}
        for item in r.json():
            signed = item.get("signedURL") or item.get("signedUrl")
            if signed and not item.get("error"):
                out[item.get("path")] = f"{self.url}/storage/v1{signed}" if signed.startswith("/") else signed
        return out

    def _rpc(self, name: str, args: dict):
        r = self.http.post(f"{self.url}/rest/v1/rpc/{name}", json=args)
        if r.status_code == 404 and "PGRST202" in r.text:
            raise StoreError("AI images are not set up on the server yet.", 503, "rpc_missing")
        return self._check(r).json()

    def render_create(self, secret: str, row: dict) -> tuple[dict, bool]:
        out = self._rpc("brixine_render_create", {"p_secret": secret, "p_project": row["project_id"], "p_row": row})
        created = bool(out.pop("created", False))
        return out, created

    def render_update(self, secret: str, render_id: str, fields: dict) -> dict:
        if set(fields) - RENDER_FIELDS:
            raise StoreError("Not allowed.", 403, "forbidden")
        out = self._rpc("brixine_render_update", {"p_secret": secret, "p_id": render_id, "p_fields": fields, "p_expect": None})
        if not out:
            raise StoreError("Not found.", 404, "not_found")
        return out

    def render_lease(self, secret: str, render_id: str, seconds: int) -> dict | None:
        return self._rpc("brixine_render_lease", {"p_secret": secret, "p_id": render_id, "p_seconds": seconds}) or None

    def object_url(self, path: str) -> str:
        r = self._check(self.http.post(f"{self.url}/storage/v1/object/sign/{self.bucket}/{self._opath(path)}", json={"expiresIn": 3600}))
        signed = r.json().get("signedURL") or r.json().get("signedUrl")
        return f"{self.url}/storage/v1{signed}" if signed.startswith("/") else signed
