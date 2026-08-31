# Talk assets

Downloadable talk materials (slides, etc.) live here, one folder per talk slug:

    public/talks/<talk-slug>/slides.pdf

Reference them from `src/data/talks.json` via a resource whose `url` points at the
public path (a file extension like `.pdf`/`.pptx` makes the chip a download):

    "resources": [
      { "label": "Slides", "url": "/talks/reduce-vllm-cold-starts/slides.pdf" },
      { "label": "Video",  "url": "https://youtu.be/..." },
      { "label": "Demo",   "url": "https://github.com/..." }
    ]

Videos and demos are external links (YouTube, repos) - do not commit large media here.
