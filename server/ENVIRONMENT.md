# Plan API settings (Render > brixine-api > Environment)

Never commit real values. Secrets go only in Render's dashboard.

| Variable | Default | Suggested start | What it does |
|---|---|---|---|
| `BRIXINE_SERVER_SECRET` | none | 48+ random chars | Lets the API update the daily counters in Supabase. **Required in production**: without it AI reads are paused (fail closed). Store only its SHA-256 in `private.settings` (see below). |
| `BRIXINE_AI_READS_PER_USER_DAY` | 10 | 10 | AI plan reads per guest per day (India time). |
| `BRIXINE_AI_READS_PER_IP_DAY` | 20 | 20 | Per network per day; stops one person making many guests. |
| `BRIXINE_AI_READS_GLOBAL_DAY` | 40 | 40 | Whole app per day. Each read is 1–2 Groq requests; the current Groq free tier for this model allows 100 requests a day and 8,000 tokens a minute (seen in Groq's response headers, 23 Dec 2026). Raise it only with a paid Groq plan. |
| `BFL_API_KEY` | none | from bfl.ai | Black Forest Labs key for the AI room images (steps 07-08, FLUX 3.1 Image, 1K quality, about $0.03 an image). Server only, never sent to browsers. Without it the Lab makes offline stand-in images (labelled "Demo mode"). |
| `BRIXINE_IMAGES_PER_USER_DAY` | 12 | 12 | AI images per guest per day, retries included (India time). If the limits can't be checked, no image is made. |
| `BRIXINE_IMAGES_PER_IP_DAY` | 20 | 20 | AI images per network per day. |
| `BRIXINE_IMAGES_GLOBAL_DAY` | 60 | 60 | AI images per day, whole site (about $1.80 a day at most). |
| `BRIXINE_STRUCTURE_MIN` | 0.65 | 0.65 | Structure check: share of the wall, floor and ceiling lines of the 3D view an AI image must keep. Below it: one retry, then a "may not match the plan" warning. |
| `BRIXINE_STRUCTURE_MIN_OPENING` | 0.5 | 0.5 | The same for door and window outlines. |
| `BRIXINE_IMAGES_DEMO` | off | off | `1` lets the offline stand-in make images with Supabase. Off: with no real image service, steps 07-08 are hidden on the site and image requests are refused. |
| `BRIXINE_MOCK_IMAGE_MISMATCH` | never | never | Offline only: `first` or `always` makes the stand-in images miss the plan, to see the retry and the warning. |
| `BRIXINE_TURNSTILE_SITE_KEY` | none | from Cloudflare | Public site key. CAPTCHA is on only when this **and** `TURNSTILE_SECRET_KEY` are set. |
| `TURNSTILE_SECRET_KEY` | none | from Cloudflare | Secret key, used by the API to check tokens on the early-access form. The same secret goes into Supabase (Auth > Bot and Abuse Protection) for guest sign-in. |
| `BRIXINE_LEADS_PER_IP_DAY` | 5 | 5 | Early-access messages per network per day. |
| `BRIXINE_LEADS_GLOBAL_DAY` | 200 | 200 | Early-access messages per day, whole site. |
| `BRIXINE_CONTACT_EMAIL` | none | [DWEEP TO CONFIRM] | Shown in some error messages when set. |
| `BRIXINE_CLIENT_IP_HEADER` | `CF-Connecting-IP` | keep | Header holding the visitor's IP; first `X-Forwarded-For` entry is the fallback. |
| `BRIXINE_INGEST_TIMEOUT_S` | 60 | 60 | A file taking longer to prepare is stopped. |
| `BRIXINE_READER` | v2 | v2 | Plan reader. `v2`: our code measures walls, rooms, doors and windows; the AI only reads the printed text (images and scans only). `v1`: the old reader, where the AI drew the whole plan. Set `v1` to roll back without a deploy. |
| `BRIXINE_GEOMETRY_TIMEOUT_S` | 120 | 120 | Reader v2 measuring is stopped after this long. About 4 CPU-seconds per plan on a laptop; Render's free tier has 0.1 CPU. |
| `BRIXINE_GEOMETRY_MEMORY_MB` | 768 | 768 | Memory cap for the measuring process (Linux). |
| `BRIXINE_INGEST_MEMORY_MB` | 768 | 384 on the 512 MB free plan | Memory limit per file-preparing process. |
| `BRIXINE_INGEST_CONCURRENCY` | 2 | 1 on the free plan | Files prepared at once. |
| `BRIXINE_MAX_DXF_ENTITIES` | 200000 | 200000 | Lines/shapes after expanding blocks. |
| `BRIXINE_MAX_IMAGE_MEGAPIXELS` | 25 | 25 | |
| `BRIXINE_MAX_PDF_PAGES` | 12 | 12 | |

## Storing the secret's hash in Supabase

1. Make a secret locally: `python -c "import secrets; print(secrets.token_urlsafe(48))"`
2. Its hash: `python -c "import hashlib,sys; print(hashlib.sha256(sys.argv[1].encode()).hexdigest())" "<secret>"`
3. Supabase > SQL Editor:
   `insert into private.settings (key, value) values ('server_secret_sha256', '<hash>') on conflict (key) do update set value = excluded.value;`
4. Put the secret itself in Render as `BRIXINE_SERVER_SECRET`.

## Per-guest caps (database)

Set in `private.settings` (defaults in brackets): `max_projects_per_user` (20), `max_files_per_project` (10),
`max_files_per_user` (40), `max_upload_mb_per_user` (300), `max_versions_per_user` (100),
`max_renders_per_user` (600), `max_objects_per_user` (1500 storage files per guest folder, in the
"Plans: upload own" policy; it was a fixed 400 before 20261225000001). Enforced by triggers and policies,
not by the browser.
