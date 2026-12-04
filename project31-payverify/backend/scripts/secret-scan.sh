#!/bin/sh
# Lightweight pre-submission secret scan over files tracked by git (plus evidence/ and the Flutter build if present).
# Lines marked 'scan:allow' (deliberately wrong test values) are skipped.
# It is a safety net, not a guarantee: also review screenshots manually.
set -u
cd "$(git rev-parse --show-toplevel)"
FILES=$(git ls-files; [ -d frontend/build/web ] && find frontend/build/web -type f)
FAIL=0
check() {
  label="$1"; pattern="$2"
  hits=$(echo "$FILES" | xargs grep -nIE "$pattern" 2>/dev/null | grep -v 'scripts/secret-scan.sh' | grep -v 'scan:allow' || true)
  if [ -n "$hits" ]; then echo "[FAIL] $label"; echo "$hits" | sed 's/^/    /' | cut -c1-160; FAIL=1; else echo "[ OK ] $label"; fi
}
check "Private key blocks"                  'BEGIN (RSA |EC |OPENSSH )?PRIVATE KEY'
check "Assigned secrets that are not placeholders" '(SIGNING_KEY|FINGERPRINT_KEY|ENCRYPTION_KEYS|DEMO_PASSWORD)=[^C$ ][A-Za-z0-9+/:=]{12,}'
check "Bearer tokens / JWT-looking strings" 'eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.'
check "Hard-coded password literals"        "password[\"']?\s*:\s*[\"'][^\"'\$]{6,}[\"']"
for f in backend/.env.local backend/certs/dev-key.pem; do
  if git ls-files --error-unmatch "$f" >/dev/null 2>&1; then echo "[FAIL] $f is tracked by git"; FAIL=1; else echo "[ OK ] $f not tracked"; fi
done
[ $FAIL -eq 0 ] && echo "Secret scan passed." || echo "Secret scan found problems."
exit $FAIL
