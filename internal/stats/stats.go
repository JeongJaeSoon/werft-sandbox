// Package stats counts what the workers did.
package stats

type Counter struct {
	sent   int
	failed int
}

func (c *Counter) Sent()   { c.sent++ }
func (c *Counter) Failed() { c.failed++ }

func (c *Counter) Totals() (sent, failed int) {
	return c.sent, c.failed
}
