.PHONY: install prepare-assets build iwer-build test lint fmt typecheck checkall checkall-ci gate-pinned pre-commit dev dev-start dev-stop dev-restart preview xr-emu xr-p1 xr-p2 pw-browsers quest-perf model-check

install:
	bun install --frozen-lockfile

prepare-assets:
	bun run prepare-assets

build:
	bun run build

iwer-build:
	bun run iwer-build

test:
	bun run test

lint:
	bun run lint

fmt:
	bun run fmt

typecheck:
	bun run typecheck

checkall: lint typecheck test build

checkall-ci: checkall
	gitleaks dir . --redact --no-banner

gate-pinned:
	bash scripts/gate-pinned.sh

pre-commit:
	pre-commit run --all-files

dev:
	bun run dev

dev-start: dev

dev-stop:
	bun run dev-stop

dev-restart:
	bun run dev-restart

preview:
	bun run preview

# The walks' Chromium lives in a cache keyed by the installed Playwright version, where another
# repo's install cannot remove it. `pw-browsers` fills it; the walk targets call it first.
PLAYWRIGHT_VERSION := $(shell bun -e "process.stdout.write(require('./node_modules/playwright/package.json').version)" 2>/dev/null || echo unknown)
export PLAYWRIGHT_BROWSERS_PATH ?= $(HOME)/.cache/playwright-$(PLAYWRIGHT_VERSION)

pw-browsers:
	PLAYWRIGHT_SKIP_BROWSER_GC=1 bunx playwright install chromium

xr-emu xr-p1 xr-p2: iwer-build pw-browsers

xr-emu:
	bun scripts/xr-emu/walk.mjs

xr-p1:
	bun scripts/xr-emu/walk-p1.mjs

xr-p2:
	bun scripts/xr-emu/walk-p2.mjs

quest-perf:
	bun scripts/perf-quest.ts

model-check:
	PYTHONDONTWRITEBYTECODE=1 python3 -m unittest discover -s tests -p test_model_check.py
	PYTHONDONTWRITEBYTECODE=1 python3 scripts/validate_glbs.py $(MODEL_CHECK_ARGS)
