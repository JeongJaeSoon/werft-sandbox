// Package config holds the settings of the worker.
package config

import "os"

type Config struct {
	RelayURL string
	Workers  int
	// RelayCAFile is an optional PEM file with an extra CA (or self-signed
	// certificate) to trust when talking to the relay over https.
	RelayCAFile string
}

// Load reads the settings; RELAY_URL and RELAY_CA_FILE override the defaults.
func Load() Config {
	c := Config{RelayURL: "http://localhost:8025/send", Workers: 4}
	if v := os.Getenv("RELAY_URL"); v != "" {
		c.RelayURL = v
	}
	c.RelayCAFile = os.Getenv("RELAY_CA_FILE")
	return c
}
