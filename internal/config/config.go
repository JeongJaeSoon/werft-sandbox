// Package config holds the settings of the worker.
package config

type Config struct {
	RelayURL string
	Workers  int
}

func Load() Config {
	return Config{RelayURL: "http://localhost:8025/send", Workers: 4}
}
