#!/bin/sh
# Creates a self-signed certificate for local https (localhost, 127.0.0.1, ::1).
# Output: certs/localhost.crt and certs/localhost.key (git-ignored).
set -eu
dir="${1:-certs}"
mkdir -p "$dir"
openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 \
  -keyout "$dir/localhost.key" -out "$dir/localhost.crt" \
  -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1,IP:::1" 2>/dev/null
chmod 600 "$dir/localhost.key"
echo "created $dir/localhost.crt and $dir/localhost.key"
