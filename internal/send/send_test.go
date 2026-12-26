package send

import (
	"context"
	"net/http"
	"net/http/httptest"
	"sync/atomic"
	"testing"
	"time"

	"github.com/JeongJaeSoon/mail-worker/internal/queue"
)

func TestSend(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusAccepted)
	}))
	defer server.Close()
	s := &Sender{URL: server.URL, Client: server.Client()}
	if err := s.Send(context.Background(), queue.Message{To: "a@example.test"}); err != nil {
		t.Fatal(err)
	}
}

func newFlaky(t *testing.T, failures int, status int) (*Sender, *int32) {
	t.Helper()
	var calls int32
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		n := int(atomic.AddInt32(&calls, 1))
		if n <= failures {
			if status == 0 { // drop the connection
				conn, _, _ := w.(http.Hijacker).Hijack()
				conn.Close()
				return
			}
			w.WriteHeader(status)
			return
		}
		w.WriteHeader(http.StatusAccepted)
	}))
	t.Cleanup(server.Close)
	return &Sender{URL: server.URL, Client: server.Client(), Backoff: time.Millisecond}, &calls
}

func TestSendRetriesDroppedConnection(t *testing.T) {
	s, calls := newFlaky(t, 3, 0)
	if err := s.Send(context.Background(), queue.Message{To: "a@example.test"}); err != nil {
		t.Fatal(err)
	}
	if *calls != 4 {
		t.Fatalf("calls = %d, want 4", *calls)
	}
}

func TestSendRetriesServerError(t *testing.T) {
	s, calls := newFlaky(t, 2, http.StatusServiceUnavailable)
	if err := s.Send(context.Background(), queue.Message{To: "a@example.test"}); err != nil {
		t.Fatal(err)
	}
	if *calls != 3 {
		t.Fatalf("calls = %d, want 3", *calls)
	}
}

func TestSendGivesUpAfterThreeRetries(t *testing.T) {
	s, calls := newFlaky(t, 100, http.StatusBadGateway)
	if err := s.Send(context.Background(), queue.Message{To: "a@example.test"}); err == nil {
		t.Fatal("want error")
	}
	if *calls != 4 {
		t.Fatalf("calls = %d, want 4 (1 try + 3 retries)", *calls)
	}
}

func TestSendDoesNotRetryClientError(t *testing.T) {
	s, calls := newFlaky(t, 100, http.StatusBadRequest)
	if err := s.Send(context.Background(), queue.Message{To: "a@example.test"}); err == nil {
		t.Fatal("want error")
	}
	if *calls != 1 {
		t.Fatalf("calls = %d, want 1", *calls)
	}
}

func TestSendBackoffGrows(t *testing.T) {
	s, _ := newFlaky(t, 100, http.StatusServiceUnavailable)
	s.Backoff = 20 * time.Millisecond
	start := time.Now()
	_ = s.Send(context.Background(), queue.Message{To: "a@example.test"})
	// waits: 20 + 40 + 80 = 140ms
	if d := time.Since(start); d < 140*time.Millisecond {
		t.Fatalf("elapsed %v, want >= 140ms", d)
	}
}

func TestSendStopsOnContextCancel(t *testing.T) {
	s, calls := newFlaky(t, 100, http.StatusServiceUnavailable)
	s.Backoff = time.Hour
	ctx, cancel := context.WithTimeout(context.Background(), 50*time.Millisecond)
	defer cancel()
	if err := s.Send(ctx, queue.Message{To: "a@example.test"}); err == nil {
		t.Fatal("want error")
	}
	if *calls != 1 {
		t.Fatalf("calls = %d, want 1", *calls)
	}
}
