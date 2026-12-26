// Package send delivers one message to the mail relay.
package send

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"time"

	"github.com/JeongJaeSoon/mail-worker/internal/queue"
)

const (
	// DefaultRetries is how many times a failed send is retried (after the first try).
	DefaultRetries = 3
	// DefaultBackoff is the wait before the first retry; it doubles each time.
	DefaultBackoff = 500 * time.Millisecond
)

type Sender struct {
	URL    string
	Client *http.Client
	// Retries is the number of retries after the first attempt.
	// Zero means DefaultRetries; a negative value disables retrying.
	Retries int
	// Backoff is the wait before the first retry, doubled each retry.
	// Zero means DefaultBackoff.
	Backoff time.Duration
}

// retryable marks failures worth another attempt (network errors, 5xx, 429).
type retryable struct{ err error }

func (r retryable) Error() string { return r.err.Error() }
func (r retryable) Unwrap() error { return r.err }

// Send delivers m, retrying with exponentially growing waits when the
// connection drops or the relay answers 5xx/429.
func (s *Sender) Send(ctx context.Context, m queue.Message) error {
	payload, err := json.Marshal(m)
	if err != nil {
		return err
	}
	retries, backoff := s.Retries, s.Backoff
	if retries == 0 {
		retries = DefaultRetries
	} else if retries < 0 {
		retries = 0
	}
	if backoff <= 0 {
		backoff = DefaultBackoff
	}
	for attempt := 0; ; attempt++ {
		err = s.once(ctx, payload)
		if err == nil {
			return nil
		}
		if _, ok := err.(retryable); !ok || attempt >= retries {
			return err
		}
		timer := time.NewTimer(backoff << attempt)
		select {
		case <-ctx.Done():
			timer.Stop()
			return fmt.Errorf("%w (giving up: %v)", err, ctx.Err())
		case <-timer.C:
		}
	}
}

func (s *Sender) once(ctx context.Context, payload []byte) error {
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, s.URL, bytes.NewReader(payload))
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/json")
	res, err := s.Client.Do(req)
	if err != nil {
		if ctx.Err() != nil {
			return fmt.Errorf("send: %w", err)
		}
		return retryable{fmt.Errorf("send: %w", err)}
	}
	defer res.Body.Close()
	if res.StatusCode >= 300 {
		e := fmt.Errorf("relay answered %d", res.StatusCode)
		if res.StatusCode >= 500 || res.StatusCode == http.StatusTooManyRequests {
			return retryable{e}
		}
		return e
	}
	return nil
}
