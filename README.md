# Brixine website

Two pages, plain HTML/CSS/JS (no build step):

- `index.html`: home page. 3D build hero, scroll story, early-access form.
- `lab.html`: the Lab. Create projects and upload floor plans (DWG, DXF, PDF, JPG, PNG).

## Run it locally

Any static server works. From this folder:

```
python -m http.server 8080
```

Then open http://localhost:8080. (Opening the file directly with double-click won't work, because browsers block some features on `file://`.)

## Connect Supabase (one time, about 5 minutes)

1. **Run the SQL.** Supabase → SQL Editor → New query → paste `supabase/schema.sql` → Run.
   This creates the `leads`, `projects` and `plan_files` tables, the private `plans` storage bucket, and the security rules.
2. **Turn on anonymous sign-ins.** Supabase → Authentication → Sign In / Providers → "Allow anonymous sign-ins" → on.
   The Lab gives every visitor a private guest session, so they can create projects without making an account.
   Optional but recommended: Authentication → Attack Protection → turn on CAPTCHA once you go public.
3. **Check `js/config.js`.** It already has your project URL and publishable key.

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
vendor/           three.js r160, GSAP + ScrollTrigger, Lenis, supabase-js
supabase/schema.sql
```

## Next build steps

- Step 2 (AI reads the plan): a server function triggered by new rows in `plan_files`.
  Convert DWG → DXF, read layers with `ezdxf`, and write the result back to the project.
- Replace guest sessions with email sign-in (Supabase magic link) when you want people to reach their projects from any device.
