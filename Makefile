build:
	go build -o bin/mailworker ./cmd/mailworker

test:
	go test ./...

run:
	go run ./cmd/mailworker

certs:
	./scripts/gen-cert.sh certs

dev-relay: certs
	go run ./cmd/devrelay
