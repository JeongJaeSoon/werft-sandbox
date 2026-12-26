package main

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"log"
	"net/http"
	"os"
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
	client := &http.Client{Timeout: 10 * time.Second}
	if cfg.RelayCAFile != "" {
		pem, err := os.ReadFile(cfg.RelayCAFile)
		if err != nil {
			log.Fatalf("RELAY_CA_FILE: %v", err)
		}
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM(pem) {
			log.Fatalf("RELAY_CA_FILE: no certificate found in %s", cfg.RelayCAFile)
		}
		client.Transport = &http.Transport{TLSClientConfig: &tls.Config{RootCAs: pool, MinVersion: tls.VersionTLS12}}
	}
	sender := &send.Sender{URL: cfg.RelayURL, Client: client}
	send.Run(context.Background(), q, sender, &counter, cfg.Workers)
	sent, failed := counter.Totals()
	log.Printf("sent=%d failed=%d", sent, failed)
}
