# AGENTS.md

Guidance for AI agents (and humans) editing this repo.

## What this is

Personal portfolio + blog. Astro v5 + Tailwind, static output (`output: 'static'`),
deployed to GitHub Pages. Content is data-driven (JSON in `src/data/`) plus native
blog posts (Markdown in `src/content/blog/`).

## Conventions

- Do NOT `git push` unless explicitly asked.
- Preview locally with `npm run dev` (http://localhost:4321). Build with `npm run build`.
- Keep the existing look: use the theme color tokens (`text`, `text-secondary`, `accent`,
  `card-bg`, `border`, `badge-bg`, `badge-text`, `bg`, `bg-secondary`) so light/dark both work.

## Add a blog post (native, hosted here)

Create `src/content/blog/<slug>.md`. Frontmatter schema (see `src/content.config.ts`):

```yaml
---
title: "Post title"
description: "One-line summary"      # optional
pubDate: 2026-08-30                  # YYYY-MM-DD
tags: ["tag1", "tag2"]
series: "Series Name"               # optional, groups a hub + spokes
seriesOrder: 1                      # optional
draft: false                       # true hides it from lists/routes
---
```

It automatically appears at `/blog/<slug>`, in the `/blog` list ("Posts on this site"),
and on the homepage `#blog` section (top 6, merged with external links by date).
Code fences get Shiki highlighting; tables/blockquotes/lists are styled via `.prose-post`
in `src/pages/blog/[...slug].astro`.

For a hub-and-spoke series: give all posts the same `series`, and link between them with
relative links like `[cert mode](/blog/oci-signing-cert-mode)`.

### Translations (English default + Korean)

English is the default; a post may have a Korean version.

- English post: `<slug>.md` with `lang: en` and `translationKey: <shared-key>`. URL is the
  English id: `/blog/<english-id>`.
- Korean post: `<slug>.ko.md` with `lang: ko` and the **same** `translationKey`. URL is the
  English id + `/ko`: `/blog/<english-id>/ko`. (translationKey pairs the two; it does NOT
  change the URL.)
- Lists (`/blog`, homepage) show English only. The post page shows a **한국어 / English toggle**
  in the header when a translation exists.
- **Language badges are structural - they must appear the same in BOTH places:** each native
  post shows an **`EN`** badge, plus a **`KO`** badge when a Korean version exists, on the
  `/blog` list (`src/pages/blog.astro`) AND the homepage blog section (`src/sections/Blog.astro`).
  If you change badge logic in one, change the other so they stay consistent. External links
  (blogs.json) get no language badge.
- Pairing is by `translationKey` (not filename), so keep it identical across the two files.
- Only translate posts you actually have a translation for - a lone English post just shows no toggle.

## Add a talk

Talks are static JSON, NOT auto-synced from Sessionize (the profile is linked, not scraped).
Edit `src/data/talks.json`:

```json
{
  "title": "Talk title",
  "event": "Conference name",
  "date": "Mar 2026",
  "sortDate": "2026-03",
  "location": "City, Country",
  "coSpeaker": "Name",
  "time": "12:20-12:50 PM",
  "link": "https://...",
  "resources": [
    { "label": "Slides", "url": "/talks/<slug>/slides.pdf" },
    { "label": "Video",  "url": "https://youtu.be/..." },
    { "label": "Demo",   "url": "https://github.com/..." }
  ]
}
```

- `time`, `coSpeaker`, and `resources` are optional. Upcoming cards show title + event + `date · time`.
- **Resources** render as small **icons next to the talk title** (component
  `src/components/ResourceIcons.astro`); a talk with no resources shows no icons. The icon is
  picked from the label (slides / video / demo / blog / generic link). A `url` ending in a file
  extension (`.pdf`/`.pptx`/...) becomes a **download** (put the file in `public/talks/<slug>/`,
  see `public/talks/README.md`); an `http(s)` url is an external link (new tab); an internal
  path (e.g. `/blog/...`) is a same-tab link. Do not commit large media (video/demo) - link them.
- The **title itself links** to `link` when present; with no `link` it renders as plain text.
- **Upcoming vs past is derived from the date, not a manual flag.** A talk whose `sortDate`
  is >= the current month shows under "Upcoming"; older ones show under past. So nothing
  goes stale as dates pass - do not add a `type` field.
- Homepage shows the 6 most recent past talks (+ an Upcoming block when any exist); `/talks`
  shows all. Sorted by `sortDate` (YYYY-MM).
- Do not hardcode time-sensitive talk wording elsewhere (e.g. an "Upcoming: ..." bullet in
  `experience.json`) - it will go stale. Let the date-driven Talks section handle it.

To add a talk from a URL or description, an AI can fill this schema; review and commit.

## Add external writing (Medium, Red Hat Developer, etc.)

Edit `src/data/blogs.json`:

```json
{
  "title": "Article title",
  "date": "Jul 2024",
  "sortDate": "2024-07",
  "url": "https://...",
  "platform": "Red Hat Developer",
  "tags": ["KServe", "Auth"]
}
```

External links open in a new tab; native posts open in the same tab.

## File map

- `src/data/{site,projects,talks,skills,experience,blogs}.json` - data
- `src/content/blog/*.md` - native blog posts (+ `src/content.config.ts` schema)
- `src/pages/*.astro` - routes (`index`, `blog`, `blog/[...slug]`, `talks`, `404`)
- `src/sections/*.astro` - homepage sections (Hero, About, Projects, Talks, Blog, ...)
- `src/components/*.astro` - Header, Footer, cards, ThemeToggle
- `src/layouts/Layout.astro` - base HTML/head/theme init
