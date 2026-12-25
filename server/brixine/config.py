"""Server settings, read once from environment variables (see .env.example)."""
from __future__ import annotations

import os
import shutil
from dataclasses import dataclass, field
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]  # the site folder (index.html lives here)


def _load_dotenv(path: Path) -> None:
    """Tiny .env reader so local runs need no extra package. Real env vars win."""
    if not path.is_file():
        return
    for line in path.read_text(encoding="utf-8").splitlines():
        line = line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, _, value = line.partition("=")
        key, value = key.strip(), value.strip()
        if value[:1] not in ("'", '"') and " #" in value:
            value = value.split(" #", 1)[0].rstrip()
        value = value.strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


def _float(name: str, default: float) -> float:
    try:
        return float(os.environ.get(name, default))
    except ValueError:
        return default


def find_dwg_converter() -> tuple[str | None, str | None]:
    """Return (kind, path) for the first DWG -> DXF converter we can find."""
    oda = os.environ.get("ODA_FILE_CONVERTER") or shutil.which("ODAFileConverter")
    if oda and Path(oda).exists():
        return "oda", oda
    lib = os.environ.get("LIBREDWG_DWG2DXF") or shutil.which("dwg2dxf")
    if lib and Path(lib).exists():
        return "libredwg", lib
    return None, None


# Which env var holds each provider's key.
PROVIDER_KEY_ENV = {"anthropic": "ANTHROPIC_API_KEY", "groq": "GROQ_API_KEY", "openrouter": "OPENROUTER_API_KEY",
                    "xai": "XAI_API_KEY", "openai_compat": "BRIXINE_VISION_API_KEY"}


def _auto_provider(anthropic_key: str) -> str:
    """No BRIXINE_VISION_PROVIDER: use the first provider with a key (free/open hosts first), else offline mock."""
    for name in ("groq", "openrouter", "xai"):
        if os.environ.get(PROVIDER_KEY_ENV[name]):
            return name
    return "anthropic" if anthropic_key else "mock"


@dataclass
class Settings:
    supabase_url: str = ""
    supabase_key: str = ""          # publishable / anon key: the server acts with the USER's token
    plan_bucket: str = "plans"
    store: str = "local"            # "supabase" or "local"
    data_dir: Path = field(default_factory=lambda: ROOT / "server" / ".data")
    provider: str = "mock"          # anthropic | groq | openrouter | xai | ollama | openai_compat | mock
    anthropic_key: str = ""
    vision_key: str = ""            # key for the non-Anthropic provider in use
    vision_base_url: str = ""       # only for openai_compat (or to point a preset elsewhere)
    vision_model: str = ""          # empty = the provider's default
    vision_effort: str = "medium"
    confidence_threshold: float = 0.7
    max_questions: int = 5
    max_file_mb: float = 25
    max_pdf_pages: int = 12
    max_image_pixels: int = 25_000_000
    max_dxf_entities: int = 200_000  # after expanding blocks
    ingest_timeout: float = 60      # s; a decoder running longer is killed
    ingest_memory_mb: int = 768     # address-space limit per decoder process (Linux)
    ingest_concurrency: int = 2     # decoders running at once per server process
    page_long_edge: int = 1568      # px; page images are sent to the model at this size
    # Daily AI plan-read limits (India time). Kept in the database (supabase mode) or server/.data (local).
    server_secret: str = ""         # BRIXINE_SERVER_SECRET: lets the API update the counters; never sent to browsers
    ai_per_user_day: int = 10
    ai_per_ip_day: int = 20
    ai_global_day: int = 40         # Groq free tier: 100 requests a day, and a read can take 2
    turnstile_site_key: str = ""    # public; sent to browsers via /api/health
    turnstile_secret: str = ""      # TURNSTILE_SECRET_KEY; both set = CAPTCHA on for leads and guest sign-in
    contact_email: str = ""         # BRIXINE_CONTACT_EMAIL; shown in some error messages
    leads_per_ip_day: int = 5
    leads_global_day: int = 200
    client_ip_header: str = "CF-Connecting-IP"   # set by Cloudflare in front of Render; X-Forwarded-For is the fallback
    dwg_kind: str | None = None
    dwg_path: str | None = None
    geometry_timeout: float = 120   # s; reader v2 measuring (Render's free tier has 0.1 CPU; ~4 CPU-s per plan)
    geometry_memory_mb: int = 768   # address-space cap for the measuring process (numpy reserves a lot up front)
    reader: str = "v2"              # BRIXINE_READER: v2 = code measures, AI reads text only; v1 = old all-AI reader (rollback)
    # Steps 07-08: AI room images (FLUX 3.1 Image by Black Forest Labs). No key = offline mock images.
    bfl_key: str = ""               # BFL_API_KEY: server only, never sent to browsers
    images_per_user_day: int = 12   # daily image limits (India time), retries included; fail closed
    images_per_ip_day: int = 20
    images_global_day: int = 60
    structure_min: float = 0.65     # structure check: share of wall/floor/ceiling lines that must match
    structure_min_opening: float = 0.5   # ...and of door / window outlines
    mock_image_delay: float = 2.5   # s before a mock image is "ready"
    mock_image_mismatch: str = "never"   # never | first | always (to see the retry and the warning)
    images_demo: bool = False       # BRIXINE_IMAGES_DEMO=1: allow mock images with a real store (else steps 07-08 stay hidden)

    @property
    def max_file_bytes(self) -> int:
        return int(self.max_file_mb * 1024 * 1024)


def load_settings() -> Settings:
    _load_dotenv(ROOT / ".env")
    s = Settings()
    s.supabase_url = os.environ.get("SUPABASE_URL", "").rstrip("/")
    s.supabase_key = os.environ.get("SUPABASE_ANON_KEY", "") or os.environ.get("SUPABASE_PUBLISHABLE_KEY", "")
    s.plan_bucket = os.environ.get("SUPABASE_PLAN_BUCKET", "plans")
    s.store = os.environ.get("BRIXINE_STORE") or ("supabase" if s.supabase_url and s.supabase_key else "local")
    if os.environ.get("BRIXINE_DATA_DIR"):
        s.data_dir = Path(os.environ["BRIXINE_DATA_DIR"])
    s.anthropic_key = os.environ.get("ANTHROPIC_API_KEY", "")
    s.provider = (os.environ.get("BRIXINE_VISION_PROVIDER") or "").strip().lower() or _auto_provider(s.anthropic_key)
    s.vision_key = os.environ.get(PROVIDER_KEY_ENV.get(s.provider) or "", "") or os.environ.get("BRIXINE_VISION_API_KEY", "")
    s.vision_base_url = os.environ.get("BRIXINE_VISION_BASE_URL", "")
    s.vision_model = os.environ.get("BRIXINE_VISION_MODEL", "")
    s.vision_effort = os.environ.get("BRIXINE_VISION_EFFORT", s.vision_effort)
    s.confidence_threshold = _float("BRIXINE_CONFIDENCE_THRESHOLD", 0.7)
    s.max_questions = int(_float("BRIXINE_MAX_QUESTIONS", 5))
    s.geometry_timeout = _float("BRIXINE_GEOMETRY_TIMEOUT_S", 120)
    s.geometry_memory_mb = int(_float("BRIXINE_GEOMETRY_MEMORY_MB", 768))
    s.reader = "v1" if (os.environ.get("BRIXINE_READER") or "").strip().lower() == "v1" else "v2"
    s.max_file_mb = _float("BRIXINE_MAX_FILE_MB", 25)
    s.max_pdf_pages = int(_float("BRIXINE_MAX_PDF_PAGES", 12))
    s.max_image_pixels = int(_float("BRIXINE_MAX_IMAGE_MEGAPIXELS", 25) * 1_000_000)
    s.max_dxf_entities = int(_float("BRIXINE_MAX_DXF_ENTITIES", 200_000))
    s.ingest_timeout = _float("BRIXINE_INGEST_TIMEOUT_S", 60)
    s.ingest_memory_mb = int(_float("BRIXINE_INGEST_MEMORY_MB", 768))
    s.ingest_concurrency = int(_float("BRIXINE_INGEST_CONCURRENCY", 2))
    s.server_secret = os.environ.get("BRIXINE_SERVER_SECRET", "")
    s.ai_per_user_day = int(_float("BRIXINE_AI_READS_PER_USER_DAY", 10))
    s.ai_per_ip_day = int(_float("BRIXINE_AI_READS_PER_IP_DAY", 20))
    s.ai_global_day = int(_float("BRIXINE_AI_READS_GLOBAL_DAY", 40))
    s.client_ip_header = os.environ.get("BRIXINE_CLIENT_IP_HEADER", s.client_ip_header)
    s.turnstile_site_key = os.environ.get("BRIXINE_TURNSTILE_SITE_KEY", "").strip()
    s.turnstile_secret = os.environ.get("TURNSTILE_SECRET_KEY", "").strip()
    s.contact_email = os.environ.get("BRIXINE_CONTACT_EMAIL", "").strip()
    s.leads_per_ip_day = int(_float("BRIXINE_LEADS_PER_IP_DAY", 5))
    s.leads_global_day = int(_float("BRIXINE_LEADS_GLOBAL_DAY", 200))
    s.bfl_key = os.environ.get("BFL_API_KEY", "").strip()
    s.images_per_user_day = int(_float("BRIXINE_IMAGES_PER_USER_DAY", 12))
    s.images_per_ip_day = int(_float("BRIXINE_IMAGES_PER_IP_DAY", 20))
    s.images_global_day = int(_float("BRIXINE_IMAGES_GLOBAL_DAY", 60))
    s.structure_min = _float("BRIXINE_STRUCTURE_MIN", 0.65)
    s.structure_min_opening = _float("BRIXINE_STRUCTURE_MIN_OPENING", 0.5)
    s.mock_image_delay = _float("BRIXINE_MOCK_IMAGE_DELAY_S", 2.5)
    s.images_demo = os.environ.get("BRIXINE_IMAGES_DEMO", "").strip() == "1"
    m = (os.environ.get("BRIXINE_MOCK_IMAGE_MISMATCH") or "never").strip().lower()
    s.mock_image_mismatch = m if m in ("never", "first", "always") else "never"
    s.dwg_kind, s.dwg_path = find_dwg_converter()
    return s
