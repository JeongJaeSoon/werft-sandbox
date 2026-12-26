package stats

import (
	"sync"
	"testing"
)

func TestCounterConcurrent(t *testing.T) {
	var c Counter
	var wg sync.WaitGroup
	const n, per = 50, 1000
	for i := 0; i < n; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for j := 0; j < per; j++ {
				c.Sent()
				c.Failed()
			}
		}()
	}
	wg.Wait()
	if sent, failed := c.Totals(); sent != n*per || failed != n*per {
		t.Fatalf("got %d %d, want %d", sent, failed, n*per)
	}
}
