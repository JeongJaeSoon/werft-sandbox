package main

import (
	"context"
	"log"
	"net/http"
	"time"

	"github.com/JeongJaeSoon/mail-worker/internal/config"
	"github.com/JeongJaeSoon/mail-worker/internal/queue"
	"github.com/JeongJaeSoon/mail-worker/internal/send"
	"github.com/JeongJaeSoon/mail-worker/internal/stats"
)

func main() {
	cfg := config.Load()
	q := queue.New(100)
	q.Push(queue.Message{To: "ops@example.test", Subject: "worker started"})
	q.Close()

	var counter stats.Counter
	sender := &send.Sender{URL: cfg.RelayURL, Client: &http.Client{Timeout: 10 * time.Second}}
	send.Run(context.Background(), q, sender, &counter, cfg.Workers)
	sent, failed := counter.Totals()
	log.Printf("sent=%d failed=%d", sent, failed)
}
