build:
	go build -o bin/mailworker ./cmd/mailworker

test:
	go test ./...

run:
	go run ./cmd/mailworker
