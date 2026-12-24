package stats

import "testing"

func TestTotals(t *testing.T) {
	var c Counter
	c.Sent()
	c.Failed()
	if sent, failed := c.Totals(); sent != 1 || failed != 1 {
		t.Fatalf("got %d %d", sent, failed)
	}
}
