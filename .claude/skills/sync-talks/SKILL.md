---
name: sync-talks
description: Pull talks from the Sessionize public profile and update src/data/talks.json for review. Use when the user wants to refresh their talks/speaking list from Sessionize. Reads the rendered profile with WebFetch (no Sessionize API key needed) and merges into the curated JSON without dropping manual edits.
---

# sync-talks

Refresh `src/data/talks.json` from the public Sessionize profile. This uses the agent's
web fetch to read the rendered page, so it adapts if Sessionize changes its markup - there
is no brittle scraper to maintain, and no Sessionize API endpoint needs to be enabled.

Profile URL: `https://sessionize.com/jooho/`

## Steps

1. **Fetch** the profile with WebFetch. Ask it to extract every talk/session it can see, with
   as many of these fields as the page exposes: title, event/conference, date, location,
   co-speaker, and any link.

2. **Read** the current `src/data/talks.json` (the curated list; this is the source of truth
   for what actually ships).

3. **Merge, do not overwrite**:
   - Match existing entries by `link` first, then by a normalized `title`.
   - For a match: KEEP the existing entry. Only fill fields that are currently missing.
     Never drop manually curated fields (`coSpeaker`, `location`, `link`, `resources`, corrected `event`).
   - For a new talk: propose a new entry using the schema below. Do NOT add a `type` field -
     the site derives upcoming vs past from `sortDate` vs the current month automatically.
   - Do not delete entries that are in `talks.json` but not on the profile (they may be
     intentionally curated). Instead, list them so the user can decide.

4. **Schema** (keep field names exact - enforced by the site, `sortDate` is `YYYY-MM`):
   ```json
   {
     "title": "...",
     "event": "...",
     "date": "Mar 2026",
     "sortDate": "2026-03",
     "location": "City, Country",
     "coSpeaker": "Name",
     "time": "12:20-12:50 PM",
     "link": "https://...",
     "resources": [{ "label": "Slides", "url": "/talks/<slug>/slides.pdf" }]
   }
   ```
   (`time`, `coSpeaker`, `resources` are optional. Resources render as small icons next to
   the talk title; file-extension urls download from `public/talks/<slug>/`, http urls open
   externally. An undelivered/upcoming talk with no materials should have no `resources` (no
   icons). Don't invent resource links - only add ones the user provides.)

5. **Flag gaps**: the public profile often lists session abstracts (catalog) rather than
   delivered talks, so `event`/`date`/`location` may be missing. List every proposed entry
   that is missing those and ask the user to fill them before writing - do not invent them.

6. **Write** the merged `src/data/talks.json` only after the user confirms, then show a short
   summary (added / updated / needs-info). Preview with `npm run dev` (Talks section + `/talks`).

## Rules

- Do NOT `git push` or commit unless explicitly asked.
- Never fabricate event names, dates, or locations - leave a clear `TODO` and ask instead.
- Preserve the user's curation: existing entries win on conflict; nothing is deleted silently.
- Keep JSON ASCII and valid; sorting on the site is by `sortDate` (newest first).

See `AGENTS.md` for the talks schema and the rest of the site's content conventions.
