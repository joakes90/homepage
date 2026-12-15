# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## Project state

Go personal homepage/website (module `github.com/joakes90/homepage`). A static-ish site with no build step, no tests, and no CI. `cmd/server/main.go` is the sole entry point; page logic lives in `internal/handlers/` and markup in `web/templates/`.

## Commands

- Run the server: `go run ./cmd/server` (listens on `:8282`, or `$PORT` if set)
- Build: `go build ./...`
- Format: `gofmt -l .` / `gofmt -w .`
- Vet: `go vet ./...`
- Test: `go test ./...` (no tests exist yet)

Go toolchain in use: go1.26.4.

## Architecture

- `cmd/server/main.go` registers one route per page and mounts `web/static/` under `/static/`. Handlers are `template.Must(template.ParseFiles(...))` at package scope, executed against `nil`.
- Frontend is frameworkless: hand-written CSS with custom properties, and vanilla ES5-style JS loaded with `defer`. Follow that — no bundler, no npm.
- Reference static assets in templates as `{{asset "css/style.css"}}`, never a literal `/static/...` path. `web.ParseTemplates` registers the helper, which appends `?v=<mtime>` so an edit can never be masked by a cached stylesheet — that exact staleness once rendered the hero chat panel completely unstyled. The stat runs per render on purpose; caching the version would reintroduce the bug.
- `web/static/js/crt.js` is a WebGL phosphor overlay; `data-theme` on `<html>` (green/amber) is the theming hook, driven by CSS variables.

Note: handlers parse their templates at package init, so a running `go run` serves stale HTML until restarted.

## Hero agent chat panel

The chat UI in the hero on `/` is **interactive but unwired** — it answers from canned data on purpose.

The provider seam is deliberate; keep these two files from knowing about each other:

- `web/static/js/agent.js` — the only file that knows what "the agent" is. Exposes `Agent.create({provider})` returning `{id, label, send(message, history) -> Promise<{text, meta?}>}`. `provider: 'remote'` is a stub that throws on purpose.
- `web/static/js/chat.js` — DOM only. Renders lines, calls `send()`. Never touches provider details.

To wire a real model (OpenRouter / Anthropic): add a server route that holds the API key and proxies upstream, implement `createRemoteAgent()`, then flip `data-provider="mock"` to `"remote"` on `#agent-terminal` in `web/templates/home.html`. Never put an API key in the browser bundle.

User-typed text is only ever written via `textContent` / `createTextNode` — keep it that way.
