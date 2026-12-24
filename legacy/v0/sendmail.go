// Package v0 sent mail through the local sendmail binary.
package v0

import (
	"os/exec"
	"strings"
)

func Send(to, body string) error {
	cmd := exec.Command("sendmail", to)
	cmd.Stdin = strings.NewReader(body)
	return cmd.Run()
}
