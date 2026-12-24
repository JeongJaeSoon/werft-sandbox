// Package send delivers one message to the mail relay.
package send

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"

	"github.com/JeongJaeSoon/mail-worker/internal/queue"
)

type Sender struct {
	URL    string
	Client *http.Client
}

func (s *Sender) Send(ctx context.Context, m queue.Message) error {
	payload, err := json.Marshal(m)
	if err != nil {
		return err
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.URL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := s.Client.Do(req)
	if err != nil {
		return fmt.Errorf("send: %w", err)
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		return fmt.Errorf("relay answered %d", res.StatusCode)
	}
	return nil
}
