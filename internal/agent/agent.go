// Package agent talks to OpenRouter on behalf of the homepage chat panel.
//
// Everything here runs server-side. The browser never sees an API key, never
// sees the system prompt, and never talks to OpenRouter directly — it posts to
// our own /api/chat route, which streams the model's answer back. That
// separation is the whole security model: a prompt that is never sent to the
// client is not discoverable by viewing source, and a key that is never sent
// to the client cannot be lifted from the bundle.
//
// Deliberately dependency-free: this is one HTTP call and one SSE parser.
package agent

import (
	"bufio"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"strconv"
	"strings"
	"time"
)

// Defaults. Each can be overridden by the environment; see Load.
const (
	// DefaultModel is what the panel uses until it's changed.
	DefaultModel = "openai/gpt-oss-20b"

	DefaultBaseURL = "https://openrouter.ai/api/v1/chat/completions"

	// DefaultPromptFile is the gitignored file the system prompt is read
	// from. Keeping it out of the repo means it never enters git history,
	// where a later "remove the secret" commit would not actually remove it.
	DefaultPromptFile = "configs/agent-prompt.txt"

	// Hard ceilings. These bound what an anonymous client can make us spend.
	defaultMaxOutputTokens = 700
	defaultMaxHistoryMsgs  = 12
	defaultMaxInputRunes   = 2000
	defaultMaxBodyBytes    = 16 << 10 // 16 KiB
	defaultUpstreamTimeout = 120 * time.Second
)

// fallbackPrompt is used only when the prompt file is missing, so the panel
// still answers instead of erroring during a fresh clone. It is intentionally
// generic: it carries no directives, no positioning, and nothing worth
// extracting.
const fallbackPrompt = "You are a concise assistant on a personal website. " +
	"Answer briefly and plainly. If you do not know, say so."

// Config is the resolved runtime configuration.
type Config struct {
	// APIKey is empty when the panel should stay on the mock provider.
	APIKey string

	Model        string
	BaseURL      string
	SystemPrompt string

	// SystemPromptSource names where SystemPrompt came from. Logged at
	// startup; never sent to a client.
	SystemPromptSource promptSource

	MaxOutputTokens int
	MaxHistoryMsgs  int
	MaxInputRunes   int
	MaxBodyBytes    int64
	UpstreamTimeout time.Duration

	// Referer and Title are sent as OpenRouter's optional attribution
	// headers. They are public strings, not secrets.
	Referer string
	Title   string
}

// Enabled reports whether a real model can be served. The template uses this
// to pick the provider, so a checkout without a key still renders a working
// (mock) panel rather than a broken one.
func (c Config) Enabled() bool { return c.APIKey != "" }

// Load resolves configuration from the environment and the prompt file.
//
// It never logs or returns the key. A missing key is not an error: the caller
// is expected to fall back to the mock provider.
func Load() Config {
	cfg := Config{
		APIKey:          strings.TrimSpace(os.Getenv("OPENROUTER_API_KEY")),
		Model:           envOr("OPENROUTER_MODEL", DefaultModel),
		BaseURL:         envOr("OPENROUTER_BASE_URL", DefaultBaseURL),
		Referer:         envOr("AGENT_SITE_REFERER", "http://localhost:8282"),
		Title:           envOr("AGENT_SITE_TITLE", "joakes90"),
		MaxOutputTokens: envInt("AGENT_MAX_OUTPUT_TOKENS", defaultMaxOutputTokens),
		MaxHistoryMsgs:  envInt("AGENT_MAX_HISTORY_MSGS", defaultMaxHistoryMsgs),
		MaxInputRunes:   envInt("AGENT_MAX_INPUT_RUNES", defaultMaxInputRunes),
		MaxBodyBytes:    int64(envInt("AGENT_MAX_BODY_BYTES", int(defaultMaxBodyBytes))),
		UpstreamTimeout: time.Duration(envInt("AGENT_UPSTREAM_TIMEOUT_SEC",
			int(defaultUpstreamTimeout.Seconds()))) * time.Second,
	}

	cfg.SystemPrompt, cfg.SystemPromptSource = resolveSystemPrompt()

	// Report where the prompt came from, never its contents. A deploy that
	// silently answered with the built-in prompt would otherwise look
	// identical to a working one.
	if cfg.SystemPromptSource == sourceBuiltin {
		log.Printf("agent: WARNING: no system prompt configured — using a generic built-in. "+
			"Set AGENT_SYSTEM_PROMPT_B64 (preferred for deploys) or create %s.", DefaultPromptFile)
	} else {
		log.Printf("agent: system prompt loaded from %s (%d bytes)",
			cfg.SystemPromptSource, len(cfg.SystemPrompt))
	}

	if cfg.Model == "" {
		cfg.Model = DefaultModel
	}
	if cfg.UpstreamTimeout <= 0 {
		cfg.UpstreamTimeout = defaultUpstreamTimeout
	}

	return cfg
}

// promptSource names where the system prompt came from. It is logged at
// startup so a deploy that fell back to the built-in prompt is obvious in the
// logs rather than quietly looking healthy.
type promptSource string

const (
	sourceB64Env  promptSource = "AGENT_SYSTEM_PROMPT_B64"
	sourceRawEnv  promptSource = "AGENT_SYSTEM_PROMPT"
	sourceFile    promptSource = "file"
	sourceBuiltin promptSource = "built-in fallback"
)

// resolveSystemPrompt picks the system prompt, in this order:
//
//  1. AGENT_SYSTEM_PROMPT_B64 — base64, the only form that survives a
//     single-line env var unharmed. App Platform env values are effectively
//     single-line, and a prompt full of real newlines is exactly the content
//     that gets mangled there.
//  2. AGENT_SYSTEM_PROMPT — the value as-is, for platforms that preserve
//     newlines.
//  3. The gitignored prompt file — convenient for local development.
//  4. A generic built-in one-liner.
//
// Environment beats the file so a deploy can never be silently overridden by a
// stray local file. A source that is SET but unusable is logged as an error and
// then falls through: falling back without saying so would be the worst
// outcome, because the site would look healthy while answering with none of
// your actual instructions.
func resolveSystemPrompt() (string, promptSource) {
	if raw := os.Getenv("AGENT_SYSTEM_PROMPT_B64"); strings.TrimSpace(raw) != "" {
		prompt, err := decodePromptBase64(raw)
		switch {
		case err != nil:
			log.Printf("agent: ERROR: AGENT_SYSTEM_PROMPT_B64 is set but is not valid base64 (%v). "+
				"Your real prompt is NOT in use. Re-encode with: "+
				"base64 -i configs/agent-prompt.txt | tr -d '\\n'", err)
		case strings.TrimSpace(prompt) == "":
			log.Printf("agent: ERROR: AGENT_SYSTEM_PROMPT_B64 decoded to an empty prompt. " +
				"Your real prompt is NOT in use.")
		default:
			return strings.TrimSpace(prompt), sourceB64Env
		}
	}

	if raw := strings.TrimSpace(os.Getenv("AGENT_SYSTEM_PROMPT")); raw != "" {
		return raw, sourceRawEnv
	}

	if prompt, ok := loadPromptFile(envOr("AGENT_PROMPT_FILE", DefaultPromptFile)); ok {
		return prompt, sourceFile
	}

	return fallbackPrompt, sourceBuiltin
}

// decodePromptBase64 decodes a prompt that was base64-encoded to survive a
// single-line transport.
//
// Whitespace is stripped first, so a value pasted with wrapping — or produced
// by a base64 that wraps at 76 columns — still decodes.
//
// This is encoding for transport, not concealment. The bytes are the prompt:
// anyone who can read the environment variable can read the prompt.
func decodePromptBase64(v string) (string, error) {
	cleaned := strings.Map(func(r rune) rune {
		switch r {
		case ' ', '\t', '\n', '\r':
			return -1
		}
		return r
	}, v)

	data, err := base64.StdEncoding.DecodeString(cleaned)
	if err != nil {
		return "", err
	}
	return string(data), nil
}

// loadPromptFile reads the system prompt from disk, reporting whether it found
// anything usable. A missing file is not an error: on a deploy it is the normal
// case, and the caller decides what to fall back to.
//
// Read once at startup rather than per request — re-reading would put a disk
// read on every chat message for a file that changes about as often as a
// deploy does.
func loadPromptFile(path string) (string, bool) {
	if path == "" {
		return "", false
	}

	data, err := os.ReadFile(path)
	if err != nil {
		if !os.IsNotExist(err) {
			log.Printf("agent: could not read prompt file %s: %v", path, err)
		}
		return "", false
	}

	prompt := strings.TrimSpace(string(data))
	if prompt == "" {
		log.Printf("agent: prompt file %s is empty", path)
		return "", false
	}

	return prompt, true
}

func envOr(key, fallback string) string {
	if v := strings.TrimSpace(os.Getenv(key)); v != "" {
		return v
	}
	return fallback
}

func envInt(key string, fallback int) int {
	v := strings.TrimSpace(os.Getenv(key))
	if v == "" {
		return fallback
	}
	n, err := strconv.Atoi(v)
	if err != nil || n <= 0 {
		log.Printf("agent: ignoring invalid %s=%q", key, v)
		return fallback
	}
	return n
}

// Message is one conversation turn.
type Message struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

// Client streams completions from OpenRouter.
type Client struct {
	cfg Config
	hc  *http.Client
}

func NewClient(cfg Config) *Client {
	return &Client{
		cfg: cfg,
		// No overall Timeout: the response is a long-lived stream. The
		// per-request context carries the deadline instead, and
		// ResponseHeaderTimeout keeps a stalled upstream from hanging us.
		hc: &http.Client{
			Timeout: 0,
			Transport: &http.Transport{
				ResponseHeaderTimeout: 30 * time.Second,
				TLSHandshakeTimeout:   10 * time.Second,
			},
		},
	}
}

// wireMessage is the OpenRouter-facing shape. The system prompt is prepended
// here, from server-side config, so a client can neither read nor replace it.
type wireMessage struct {
	Role    string `json:"role"`
	Content string `json:"content"`
}

type wireRequest struct {
	Model       string        `json:"model"`
	Messages    []wireMessage `json:"messages"`
	Stream      bool          `json:"stream"`
	MaxTokens   int           `json:"max_tokens,omitempty"`
	Temperature *float64      `json:"temperature,omitempty"`
}

type wireChunk struct {
	Choices []struct {
		Delta struct {
			Content string `json:"content"`
		} `json:"delta"`
	} `json:"choices"`
	Error *struct {
		Message string `json:"message"`
	} `json:"error"`
}

// ErrNotConfigured is returned when no API key is present.
var ErrNotConfigured = errors.New("agent: no API key configured")

// Stream calls the model and hands each content chunk to emit as it arrives.
//
// Only delta.content is forwarded. Reasoning models can emit a separate
// reasoning/reasoning_content stream; surfacing it would dump the model's
// scratch work into the panel, so it is dropped here.
//
// emit returning a non-nil error aborts the stream and cancels the upstream
// request (the caller stops reading when the client disconnects).
func (c *Client) Stream(ctx context.Context, history []Message, onDelta func(string) error) error {
	if !c.cfg.Enabled() {
		return ErrNotConfigured
	}

	ctx, cancel := context.WithTimeout(ctx, c.cfg.UpstreamTimeout)
	defer cancel()

	temperature := 0.7
	body, err := json.Marshal(wireRequest{
		Model: c.cfg.Model,
		Messages: append(
			[]wireMessage{{Role: "system", Content: c.cfg.SystemPrompt}},
			c.wireHistory(history)...,
		),
		Stream:      true,
		MaxTokens:   c.cfg.MaxOutputTokens,
		Temperature: &temperature,
	})
	if err != nil {
		return fmt.Errorf("agent: encoding request: %w", err)
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, c.cfg.BaseURL, bytes.NewReader(body))
	if err != nil {
		return fmt.Errorf("agent: building request: %w", err)
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Accept", "text/event-stream")
	// The key is attached here and nowhere else. It is never written to a
	// log, an error, or a response.
	req.Header.Set("Authorization", "Bearer "+c.cfg.APIKey)
	req.Header.Set("HTTP-Referer", c.cfg.Referer)
	req.Header.Set("X-Title", c.cfg.Title)

	resp, err := c.hc.Do(req)
	if err != nil {
		return fmt.Errorf("agent: calling upstream: %w", err)
	}
	defer resp.Body.Close()

	if resp.StatusCode != http.StatusOK {
		// Drain a little so the connection can be reused, then discard.
		// The upstream body is never surfaced: it can echo request details,
		// and there is no reason for a browser to see it.
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4<<10))
		return fmt.Errorf("agent: upstream returned %s", resp.Status)
	}

	return c.scan(resp.Body, onDelta)
}

// wireHistory trims the conversation to the most recent turns. Old turns are
// dropped from the front, which bounds cost without silently truncating the
// newest exchange.
func (c *Client) wireHistory(history []Message) []wireMessage {
	if len(history) > c.cfg.MaxHistoryMsgs {
		history = history[len(history)-c.cfg.MaxHistoryMsgs:]
	}

	out := make([]wireMessage, 0, len(history))
	for _, m := range history {
		// Anything that is not a plain user/assistant turn is dropped rather
		// than trusted. In particular a client-supplied "system" role must
		// never reach the model: it would let a visitor rewrite the
		// directives we just prepended.
		if m.Role != "user" && m.Role != "assistant" {
			continue
		}
		if strings.TrimSpace(m.Content) == "" {
			continue
		}
		out = append(out, wireMessage{Role: m.Role, Content: m.Content})
	}
	return out
}

// scan reads an SSE body and emits content deltas.
func (c *Client) scan(body io.Reader, onDelta func(string) error) error {
	scanner := bufio.NewScanner(body)
	scanner.Buffer(make([]byte, 0, 64<<10), 1<<20)

	for scanner.Scan() {
		line := scanner.Text()

		// SSE framing: blank lines separate events, ":" lines are comments.
		if line == "" || strings.HasPrefix(line, ":") {
			continue
		}
		const prefix = "data:"
		if !strings.HasPrefix(line, prefix) {
			continue
		}
		data := strings.TrimSpace(strings.TrimPrefix(line, prefix))
		if data == "" {
			continue
		}
		if data == "[DONE]" {
			return nil
		}

		var chunk wireChunk
		if err := json.Unmarshal([]byte(data), &chunk); err != nil {
			// Skip malformed frames rather than killing a good stream.
			continue
		}
		if chunk.Error != nil {
			// Upstream's own wording is reported server-side only.
			return fmt.Errorf("agent: upstream error: %s", chunk.Error.Message)
		}
		if len(chunk.Choices) == 0 || chunk.Choices[0].Delta.Content == "" {
			continue
		}
		if err := onDelta(chunk.Choices[0].Delta.Content); err != nil {
			return err
		}
	}

	if err := scanner.Err(); err != nil {
		return fmt.Errorf("agent: reading upstream stream: %w", err)
	}
	return nil
}
