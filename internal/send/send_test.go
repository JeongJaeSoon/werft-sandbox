package send

import (
	"context"
	"net/http"
	"net/http/httptest"
	"testing"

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
