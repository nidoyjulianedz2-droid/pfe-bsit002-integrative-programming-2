#!/bin/sh
# Creates a self-signed certificate for https://localhost development only.
# The private key stays in backend/certs/ which is git-ignored. Browsers will warn: this is expected for dev.
set -eu
cd "$(dirname "$0")/.."
mkdir -p certs
openssl req -x509 -newkey rsa:2048 -nodes -days 30 \
  -keyout certs/dev-key.pem -out certs/dev-cert.pem \
  -subj "/CN=localhost" -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" 2>/dev/null
chmod 600 certs/dev-key.pem
echo "Created certs/dev-cert.pem and certs/dev-key.pem (valid 30 days, localhost only)."
