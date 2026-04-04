.PHONY: dev build preview clean install deploy

# Local development server
dev:
	npm run dev

# Build static site
build:
	npm run build

# Preview built site locally
preview: build
	npm run preview

# Install dependencies
install:
	npm install

# Clean build artifacts
clean:
	rm -rf dist .astro node_modules

# Build and deploy to GitHub Pages
deploy: build
	git add -A
	git commit -m "Update site" || true
	git push origin main

# Quick commit and push
push:
	git add -A
	git commit -m "Update site" || true
	git push origin main
