# Plan API settings (Render > brixine-api > Environment)

Never commit real values. Secrets go only in Render's dashboard.

| Variable | Default | Suggested start | What it does |
|---|---|---|---|
| `BRIXINE_SERVER_SECRET` | none | 48+ random chars | Lets the API update the daily counters in Supabase. **Required in production**: without it AI reads are paused (fail closed). Store only its SHA-256 in `private.settings` (see below). |
| `BRIXINE_AI_READS_PER_USER_DAY` | 10 | 10 | AI plan reads per guest per day (India time). |
| `BRIXINE_AI_READS_PER_IP_DAY` | 20 | 20 | Per network per day; stops one person making many guests. |
| `BRIXINE_AI_READS_GLOBAL_DAY` | 40 | 40 | Whole app per day. Each read is 1–2 Groq requests; the current Groq free tier for this model allows 100 requests a day and 8,000 tokens a minute (seen in Groq's response headers, 23 Dec 2026). Raise it only with a paid Groq plan. |
| `BRIXINE_CLIENT_IP_HEADER` | `CF-Connecting-IP` | keep | Header holding the visitor's IP; first `X-Forwarded-For` entry is the fallback. |
| `BRIXINE_INGEST_TIMEOUT_S` | 60 | 60 | A file taking longer to prepare is stopped. |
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
