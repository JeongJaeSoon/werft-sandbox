// Package stats counts what the workers did.
package stats

import "sync"

// Counter is safe for concurrent use.
type Counter struct {
	mu     sync.Mutex
	sent   int
	failed int
}

func (c *Counter) Sent() {
	c.mu.Lock()
	c.sent++
	c.mu.Unlock()
}

func (c *Counter) Failed() {
	c.mu.Lock()
	c.failed++
	c.mu.Unlock()
}

func (c *Counter) Totals() (sent, failed int) {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.sent, c.failed
}
