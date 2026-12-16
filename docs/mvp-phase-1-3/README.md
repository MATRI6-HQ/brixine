# MVP phases 1-3: walkthrough screenshots

Captured from the running app (`python server/app.py`, offline sample model, local store) by a scripted
browser walkthrough (Microsoft Edge, 1440×900 unless noted). Each step was driven through the real UI.

| # | Stage |
|---|---|
| 00 | Lab, the entry point |
| 01-02 | Upload: empty, then a PDF ingested with a preview |
| 03 | Clean PDF: nothing to ask, so straight to review |
| 04 | Confirm the plan: original next to Brixine's vector plan, areas, scale |
| 05-06 | Confirmed v1; a rename makes v2 |
| 07-10 | Scan with no scale: 4 questions, each region highlighted |
| 11-12 | Editor after answers; edits (drag, add door, rename, select a wall) |
| 13 | Scan confirmed |
| 14-15 | 3-page PDF: page 3 auto-picked; reading page 1 asks "is this a floor plan?" |
| 16 | DXF: scale read from the CAD file, no questions |
| 17 | DWG on a server with no converter: clear "export DXF/PDF" message |
| 17b-17c | DWG with LibreDWG configured: converted, read, confirmed |
| 18-19 | Blurry photo: warnings, capped at 5 questions |
| 20-22 | Errors: bad DWG, file over 25 MB, own plan with no AI key |
| 23-24 | Tablet (1024×1366): question, editor with pane toggle |
| 25 | Dark theme editor |
