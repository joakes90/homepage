package handlers

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"strings"
	"unicode/utf8"

	"github.com/joakes90/homepage/internal/agent"
)

/*
POST /api/chat — streams the agent's answer back to the panel as SSE.

The browser posts only conversation turns. The system prompt, the model name
and the API key are all resolved server-side, so none of them are ever
reachable from the client.

Threat model for this route, in order of how much they matter:

  1. Cost. It is anonymous and spends money, so it is rate limited per IP and
     every input dimension is capped (body bytes, message runes, history
     length, output tokens).
  2. Prompt substitution. Client-supplied roles are restricted to
     user/assistant; a "system" role from the client is rejected outright,
     because it would let a visitor rewrite the directives we prepend.
  3. Disclosure. The key, the prompt and upstream error bodies stay
     server-side. Clients get a generic failure message; detail goes to the
     log.
*/

// Resolved once at startup. Load() logs what it did (prompt path, size) but
// never the prompt itself or the key.
var (
	agentCfg     = agent.Load()
	agentClient  = agent.NewClient(agentCfg)
	agentLimiter = agent.NewLimiter(0, 0)
)

// AgentEnabled reports whether a real model is configured. home.html uses it
// to choose between the 'remote' and 'mock' providers, so a checkout with no
// key still renders a working panel instead of a broken one.
func AgentEnabled() bool { return agentCfg.Enabled() }

// chatRequest is the browser's payload. Deliberately tiny.
type chatRequest struct {
	Messages []agent.Message `json:"messages"`
}

// sseError is the generic message sent to clients. Upstream detail is logged
// instead of forwarded.
const sseError = "the agent couldn't answer that right now"

// Chat streams a model completion to the caller.
func Chat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		http.Error(w, "method not allowed", http.StatusMethodNotAllowed)
		return
	}

	if !agentCfg.Enabled() {
		// No key configured. Say so plainly rather than proxying a request
		// that is guaranteed to fail upstream.
		http.Error(w, "agent is not configured on this server", http.StatusServiceUnavailable)
		return
	}

	// Bound the body before decoding anything.
	r.Body = http.MaxBytesReader(w, r.Body, agentCfg.MaxBodyBytes)

	var req chatRequest
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil {
		http.Error(w, "invalid request body", http.StatusBadRequest)
		return
	}

	msgs, err := sanitizeMessages(req.Messages)
	if err != nil {
		http.Error(w, err.Error(), http.StatusBadRequest)
		return
	}

	// Rate limit after parsing, so a malformed flood is rejected cheaply and
	// a well-formed one is still counted.
	if !agentLimiter.Allow(agent.ClientIP(r)) {
		w.Header().Set("Retry-After", "60")
		http.Error(w, "too many requests", http.StatusTooManyRequests)
		return
	}

	streamChat(w, r, msgs)
}

// sanitizeMessages validates and bounds the client's conversation.
func sanitizeMessages(in []agent.Message) ([]agent.Message, error) {
	if len(in) == 0 {
		return nil, errors.New("no messages")
	}
	if len(in) > agentCfg.MaxHistoryMsgs+1 {
		return nil, fmt.Errorf("conversation too long (max %d messages)", agentCfg.MaxHistoryMsgs+1)
	}

	out := make([]agent.Message, 0, len(in))
	for _, m := range in {
		// Reject rather than drop: a client sending "system" is either a bug
		// or an attempt to inject directives, and both deserve a loud 400.
		if m.Role != "user" && m.Role != "assistant" {
			return nil, fmt.Errorf("unsupported role %q", m.Role)
		}

		content := strings.TrimSpace(m.Content)
		if content == "" {
			return nil, errors.New("empty message")
		}
		if n := utf8.RuneCountInString(content); n > agentCfg.MaxInputRunes {
			return nil, fmt.Errorf("message too long (max %d characters)", agentCfg.MaxInputRunes)
		}

		out = append(out, agent.Message{Role: m.Role, Content: content})
	}

	// The conversation must end with the caller's turn.
	if out[len(out)-1].Role != "user" {
		return nil, errors.New("last message must be from the user")
	}

	return out, nil
}

// streamChat writes the answer as Server-Sent Events.
//
// Events: "delta" carries a JSON-encoded chunk (so newlines in the model's
// text can't break the framing), then "done", or "error" if something failed.
func streamChat(w http.ResponseWriter, r *http.Request, msgs []agent.Message) {
	flusher, ok := w.(http.Flusher)
	if !ok {
		http.Error(w, "streaming unsupported", http.StatusInternalServerError)
		return
	}

	w.Header().Set("Content-Type", "text/event-stream")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Connection", "keep-alive")
	// Some intermediaries buffer text/event-stream unless told not to.
	w.Header().Set("X-Accel-Buffering", "no")
	w.WriteHeader(http.StatusOK)
	flusher.Flush()

	// r.Context() is cancelled when the browser disconnects, which cancels
	// the upstream request and stops us paying for tokens nobody will read.
	ctx, cancel := context.WithCancel(r.Context())
	defer cancel()

	sent := false

	err := agentClient.Stream(ctx, msgs, func(chunk string) error {
		sent = true
		return writeSSE(w, flusher, "delta", map[string]string{"text": chunk})
	})

	if err != nil {
		if ctx.Err() != nil {
			// Client went away mid-stream. Nothing to report to them.
			log.Printf("agent: stream cancelled by client")
			return
		}
		// Real failure: detail to the log, generic message to the browser.
		log.Printf("agent: stream failed: %v", err)

		// Headers are already sent, so this becomes an in-band error event
		// rather than an HTTP status. `sent` only changes what the panel does
		// with it: mark the partial reply as incomplete rather than replacing
		// it, so a truncated answer is never shown as if it were complete.
		_ = writeSSE(w, flusher, "error", map[string]any{
			"message": sseError,
			"partial": sent,
		})
		return
	}

	_ = writeSSE(w, flusher, "done", map[string]string{})
}

// writeSSE emits one event. The payload is JSON so that newlines, quotes and
// control characters in the model's output cannot terminate the data field.
func writeSSE(w http.ResponseWriter, f http.Flusher, event string, payload any) error {
	body, err := json.Marshal(payload)
	if err != nil {
		return err
	}
	if _, err := fmt.Fprintf(w, "event: %s\ndata: %s\n\n", event, body); err != nil {
		return err
	}
	f.Flush()
	return nil
}
