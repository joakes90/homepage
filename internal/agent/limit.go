package agent

import (
	"net"
	"net/http"
	"strings"
	"sync"
	"time"
)

/*
Per-IP token bucket.

The endpoint spends the site owner's money on an anonymous, unauthenticated
route, so it has to be throttled before it is public. A token bucket is the
right shape here: a burst of a few messages feels instant, while sustained
scraping drains the bucket and starts being rejected.

Stdlib only, no dependencies, and bounded — idle buckets are swept so a
spoofed-source-IP flood cannot grow the map without limit.
*/

const (
	defaultBurst  = 6
	defaultPerMin = 12.0 // tokens per minute, per IP

	sweepInterval = 5 * time.Minute
	idleTTL       = 30 * time.Minute
)

type bucket struct {
	tokens float64
	seen   time.Time
}

// Limiter is safe for concurrent use.
type Limiter struct {
	mu      sync.Mutex
	buckets map[string]*bucket

	ratePerSec float64
	burst      float64
	idleTTL    time.Duration

	// lastSweep gates the periodic cleanup so it runs at most once per
	// sweepInterval without a background goroutine or timer.
	lastSweep time.Time
	now       func() time.Time
}

// NewLimiter returns a limiter allowing burst messages up front and
// perMin messages per minute thereafter. Non-positive values fall back to
// the defaults.
func NewLimiter(burst int, perMin float64) *Limiter {
	if burst <= 0 {
		burst = defaultBurst
	}
	if perMin <= 0 {
		perMin = defaultPerMin
	}
	return &Limiter{
		buckets:    make(map[string]*bucket),
		ratePerSec: perMin / 60.0,
		burst:      float64(burst),
		idleTTL:    idleTTL,
		now:        time.Now,
		lastSweep:  time.Now(),
	}
}

// Allow reports whether key may proceed, consuming one token if it does.
func (l *Limiter) Allow(key string) bool {
	now := l.now()

	l.mu.Lock()
	defer l.mu.Unlock()

	l.sweepLocked(now)

	b, ok := l.buckets[key]
	if !ok {
		// A fresh bucket starts full minus the token just spent, so the
		// first message is always served.
		l.buckets[key] = &bucket{tokens: l.burst - 1, seen: now}
		return true
	}

	elapsed := now.Sub(b.seen).Seconds()
	if elapsed > 0 {
		b.tokens += elapsed * l.ratePerSec
		if b.tokens > l.burst {
			b.tokens = l.burst
		}
	}
	b.seen = now

	if b.tokens < 1 {
		return false
	}
	b.tokens--
	return true
}

// sweepLocked drops buckets that have gone idle. Called under l.mu.
func (l *Limiter) sweepLocked(now time.Time) {
	if now.Sub(l.lastSweep) < sweepInterval {
		return
	}
	l.lastSweep = now
	for k, b := range l.buckets {
		if now.Sub(b.seen) > l.idleTTL {
			delete(l.buckets, k)
		}
	}
}

// ClientIP extracts the bucket key from a request.
//
// This uses RemoteAddr on purpose. X-Forwarded-For is client-controlled and
// trivially spoofed, so trusting it would let anyone rotate headers to reset
// their own limit — defeating the point entirely. If the site is later put
// behind a reverse proxy, every visitor will share the proxy's address and
// the limit should be revisited deliberately rather than by simply
// re-enabling header parsing.
func ClientIP(r *http.Request) string {
	host := r.RemoteAddr
	if h, _, err := net.SplitHostPort(host); err == nil {
		host = h
	}
	// Handle IPv6 literals like "::1" or "[::1]" left without a port.
	host = strings.Trim(host, "[]")
	if host == "" {
		return "unknown"
	}
	return host
}
