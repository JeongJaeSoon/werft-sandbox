package send

import (
	"context"
	"log"
	"sync"

	"github.com/JeongJaeSoon/mail-worker/internal/queue"
	"github.com/JeongJaeSoon/mail-worker/internal/stats"
)

// Run sends everything in the queue with the given number of workers.
func Run(ctx context.Context, q *queue.Queue, s *Sender, c *stats.Counter, workers int) {
	var wg sync.WaitGroup
	for range workers {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for m := range q.Items() {
				if err := s.Send(ctx, m); err != nil {
					log.Print(err)
					c.Failed()
					continue
				}
				c.Sent()
			}
		}()
	}
	wg.Wait()
}
