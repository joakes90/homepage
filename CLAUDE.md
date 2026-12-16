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

The chat UI in the hero on `/` talks to a real model through this repo's own
server route. It falls back to canned replies when no API key is configured, so
a fresh checkout still renders a working panel.

```
browser  ->  POST /api/chat  ->  internal/handlers/chat.go  ->  internal/agent  ->  OpenRouter
```

The provider seam is deliberate; keep these files from knowing about each other:

- `web/static/js/agent.js` — the only file that knows what "the agent" is. Exposes `Agent.create({provider})` returning `{id, label, send(message, history, opts) -> Promise<{text, meta?}>}`. `opts.onToken` receives streamed chunks; the Promise still resolves once with the full text, so non-streaming providers are unchanged.
- `web/static/js/chat.js` — DOM only. Renders lines, calls `send()`. Never touches provider details.
- `internal/agent/` — OpenRouter client, SSE parser, prompt loader, per-IP rate limiter.
- `internal/handlers/chat.go` — the route: validation, caps, rate limit, SSE out.

`data-provider` on `#agent-terminal` is rendered by `home.go` from
`AgentEnabled()`, not hardcoded — it is `remote` when `OPENROUTER_API_KEY` is
set and `mock` otherwise. Don't hardcode it back.

### Configuration

| Env var | Default | Purpose |
| --- | --- | --- |
| `OPENROUTER_API_KEY` | *(none)* | Required for the remote provider. Absent = mock. |
| `OPENROUTER_MODEL` | `openai/gpt-oss-20b` | Model id. |
| `OPENROUTER_BASE_URL` | OpenRouter chat completions | Point elsewhere to test. |
| `AGENT_SYSTEM_PROMPT_B64` | *(none)* | System prompt, base64. Preferred for deploys. |
| `AGENT_SYSTEM_PROMPT` | *(none)* | System prompt, verbatim. |
| `AGENT_PROMPT_FILE` | `configs/agent-prompt.txt` | System prompt file (gitignored). |
| `AGENT_MAX_OUTPUT_TOKENS` | `700` | Output cap per reply. |
| `AGENT_MAX_HISTORY_MSGS` | `12` | History cap sent upstream. |
| `AGENT_MAX_INPUT_RUNES` | `2000` | Per-message cap. |
| `AGENT_MAX_BODY_BYTES` | `16384` | Request body cap. |
| `AGENT_UPSTREAM_TIMEOUT_SEC` | `120` | Whole-stream deadline. |

### Where the system prompt comes from

Resolved once at startup, in this order — the first usable one wins:

1. `AGENT_SYSTEM_PROMPT_B64` — base64. **Use this on a deploy.**
2. `AGENT_SYSTEM_PROMPT` — verbatim, for platforms that preserve newlines.
3. `AGENT_PROMPT_FILE` — the gitignored file. Convenient locally; `configs/agent-prompt.example.txt` is the committed template to copy.
4. A generic built-in one-liner, with a `WARNING` in the log.

Environment beats the file so a deploy can never be silently overridden by a
stray local file. A source that is *set but unusable* is logged as an `ERROR`
and then falls through — falling back without saying so is the failure mode to
avoid, because the site looks healthy while answering with none of your
instructions. Startup always logs which source won and its byte count, never
the contents.

**Why base64 on a deploy:** App Platform cannot inject files onto disk at all,
and its filesystem is wiped on every redeploy, so the file route is local-only.
Env values there are effectively single-line, which mangles a prompt full of
real newlines. Encode it:

```sh
base64 -i configs/agent-prompt.txt | tr -d '\n' | pbcopy
```

This is encoding for *transport*, not concealment — the bytes are the prompt and
anyone who can read the env var can read it. Mark the variable **Encrypt** so
it stays out of build and runtime logs. The base64 decoder tolerates wrapped
input, so line-wrapped values decode fine.

Note that App Platform's "Encrypt" hides values from logs but is *not* a
boundary against collaborators: DO documents that encrypted values are
decrypted at runtime and visible to anyone who can view the app's console.

### Security rules for this route

These are load-bearing, not incidental — keep them if you refactor:

- **The key, the model name and the system prompt never reach the browser.** The client posts conversation turns and nothing else. Never add a code path that echoes config or upstream error bodies back to the caller; detail goes to the log.
- **Client-supplied roles are restricted to `user`/`assistant`.** A `system` role from the client is a 400, because it would let a visitor rewrite the directives the server prepends.
- **Rate limiting keys on `RemoteAddr`, not `X-Forwarded-For`.** The header is client-controlled, so trusting it lets anyone rotate headers to reset their own limit. If the site goes behind a reverse proxy, revisit this deliberately rather than re-enabling header parsing.
- **Every input dimension is capped** (body bytes, message runes, history length, output tokens) — the route is anonymous and spends money.
- **Model output is written with `textContent` only**, never `innerHTML`.

Note on the system prompt: keeping it server-side is what actually protects it —
there is nothing on the client to inspect. Do not "obscure" it with encoding;
that is reversible and adds nothing. A determined visitor can still often
extract a prompt by asking the model to repeat its instructions, so keep
genuinely sensitive material out of the prompt entirely.

User-typed text is only ever written via `textContent` / `createTextNode` — keep it that way.
