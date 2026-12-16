# Brixine website

Plain HTML/CSS/JS pages (no build step) plus a small Python server for the plan pipeline:

- `index.html`: home page. 3D build hero, scroll story, early-access form.
- `lab.html`: the Lab. Create projects and upload floor plans (DWG, DXF, PDF, JPG, PNG).
- `plan.html`: the plan workspace (MVP phases 1-3): upload → AI reads the plan and asks only what it
  can't work out → you check and edit the 2D plan → **Confirm** locks a versioned snapshot.

## Run it locally

```
pip install -r server/requirements.txt
python server/app.py            # or double-click start-site.bat
```

Then open http://localhost:8080/lab.html. The server serves the site and the `/api` the workspace needs.

With no keys at all it runs fully offline: data goes to `server/.data/`, and an offline stand-in model
reads the six sample plans in `fixtures/` (buttons on the upload screen). To read your own plans, set one
model key. Copy `.env.example` to `.env` for the full list.

| AI model | How | Cost |
|---|---|---|
| Groq, `qwen/qwen3.8-27b` (open weights) | `GROQ_API_KEY` | free tier, rate limited |
| OpenRouter, Meta Llama 3.2 11B Vision | `OPENROUTER_API_KEY` | free tier, ~50 requests/day; prompts may be logged |
| Llama 3.2 Vision on your own machine | install Ollama, `ollama pull llama3.2-vision`, `BRIXINE_VISION_PROVIDER=ollama` | free, nothing leaves the computer |
| xAI Grok, `grok-4.5` | `XAI_API_KEY` | paid |
| Anthropic Claude, `claude-opus-5-5` | `ANTHROPIC_API_KEY` | paid, most accurate |

Smaller open models read plans less precisely. That shows up as more questions in step 2 and more
fixing in step 3, not as wrong data: anything the model is unsure of is asked about or flagged.

| Env var | What it does | Default |
|---|---|---|
| `GROQ_API_KEY`, `OPENROUTER_API_KEY`, `XAI_API_KEY`, `ANTHROPIC_API_KEY` | the vision model that reads plans (first one set wins) | unset = offline samples only |
| `BRIXINE_VISION_PROVIDER` | force one: `groq`, `openrouter`, `xai`, `ollama`, `openai_compat`, `anthropic`, `mock` | picked from the keys |
| `BRIXINE_VISION_MODEL` / `BRIXINE_VISION_EFFORT` | model id / effort (effort: Anthropic only) | the provider's default / `medium` |
| `BRIXINE_VISION_BASE_URL`, `BRIXINE_VISION_API_KEY` | any other OpenAI-style host (`openai_compat`) | |
| `BRIXINE_CONFIDENCE_THRESHOLD` | below this confidence the AI asks you | `0.7` |
| `BRIXINE_MAX_QUESTIONS` | most questions asked per plan | `5` |
| `SUPABASE_URL`, `SUPABASE_ANON_KEY` | store projects in Supabase (publishable key; each request uses the visitor's own sign-in, so row level security applies) | unset = local disk |
| `SUPABASE_PLAN_BUCKET` | private storage bucket | `plans` |
| `BRIXINE_MAX_FILE_MB` | upload limit | `25` |
| `LIBREDWG_DWG2DXF` or `ODA_FILE_CONVERTER` | path to a DWG converter (also found on PATH) | unset = DWG asks for a DXF/PDF export |

**DWG support** needs a converter. Either install [LibreDWG](https://www.gnu.org/software/libredwg/)
(`dwg2dxf`; Windows builds on its GitHub releases page) or the free ODA File Converter, and put it on
PATH or point the env var at it. Without one, DWG uploads show a clear "export as DXF or PDF" message.

**Tests:** `pip install -r server/requirements-dev.txt`, then `python -m pytest server/tests` and `node --test tests/js`.

**Production:** the website is on Netlify; the API runs on Render from `server/Dockerfile` (see `render.yaml`)
with `gunicorn` serving `server/wsgi.py`. CORS is fixed to https://brixine.matri6.com and http://localhost.

## Connect Supabase (one time, about 5 minutes)

1. **Run the SQL.** Supabase → SQL Editor → New query → paste `supabase/schema.sql` → Run.
   This creates the `leads`, `projects` and `plan_files` tables, the private `plans` storage bucket, and the security rules.
2. **Turn on anonymous sign-ins.** Supabase → Authentication → Sign In / Providers → "Allow anonymous sign-ins" → on.
   The Lab gives every visitor a private guest session, so they can create projects without making an account.
   Optional but recommended: Authentication → Attack Protection → turn on CAPTCHA once you go public.
3. **Check `js/config.js`.** It already has your project URL and publishable key.
   Set `apiBase` if `server/app.py` runs on another domain (e.g. `https://api.example.com`).
4. **Plan pipeline tables.** Also run `supabase/migrations/20261216000001_plan_pipeline.sql`
   (adds `plan_extractions`, `plan_questions`, `plan_versions` with row level security, and sets the bucket limit to 25 MB).

The Lab shows a green **Connected** badge when everything works. If something is missing, it shows **Demo mode** with the reason and keeps data in that browser only.

## Where the data goes

| What | Where to see it |
|---|---|
| Home page early-access form | Table Editor → `leads` (source = `home`) |
| Every Lab user's contact | Table Editor → `leads` (source = `lab`) |
| Lab projects | Table Editor → `projects`, or the `lab_overview` view |
| Uploaded plans | Storage → `plans` → `<user id>/<project id>/` |

Visitors can add leads but can never read them. Each Lab visitor can only see, download and delete their own projects and files.

## Security

- Only the **publishable** key (`sb_publishable_...`) belongs in the website.
- The **secret** key (`sb_secret_...`) must never go in any file the browser loads. Keep it for server code only.
- Guest sessions are stored in the visitor's browser. If they clear it, they lose access to their projects (you still have them in Supabase).

## Files

```
index.html, lab.html
css/base.css      shared theme: colours, fonts, buttons, fields, crosshair
css/exhibit.css   3D hero stage
css/home.css      home page sections
css/lab.css       Lab
js/config.js      Supabase URL + publishable key
js/supa.js        Supabase client and lead saving
js/model.js       the 3D house (three.js)
js/hero.js        hero animation, camera, scroll chapters
js/planscan.js    floor plan that rises into a 3D model (edit its measurements at the top)
js/home.js        smooth scroll, scroll scenes, early-access form
js/lab.js         projects, wizard, uploads
plan.html, css/plan.css, js/plan.js   plan workspace (upload -> questions -> confirm)
js/api.js         client for the plan API
js/ingest/        upload drop zone and page preview
js/questions/     question card + highlighted region
js/plan-editor/   SVG 2D editor, geometry, undo/redo
server/           Python plan API: brixine/{ingest,extract,questions,plans,store}
fixtures/         sample plans (PDF, multi-page PDF, JPG scan, blurry JPG, DXF, DWG, bad DWG)
vendor/           three.js r160, GSAP + ScrollTrigger, Lenis, supabase-js
supabase/schema.sql
```

## Next build steps

- Step 4 (3D): build from the latest row in `plan_versions` (`projects.current_plan_version`).
  `projects.status` already reserves the later stages.
- Replace guest sessions with email sign-in (Supabase magic link) when you want people to reach their projects from any device.
