#!/usr/bin/env bash
# Sends the example event from the task to a running service and reads the payment back.
#   ./scripts/smoke.sh http://localhost:8080
set -euo pipefail
URL="${1:?Usage: smoke.sh <service url>}"
BODY='{"id":"evt_0001","type":"payment.created","created_at":"2026-12-22T10:15:30.000Z","data":{"payment_id":"pay_1042","amount":15075,"currency":"SAR"}}'
SIGNATURE=0142d8b8810ca47918050fe4f98fcac7c5bf19ba7722431408350aa0f80f19c2

expect() { # expected status, curl arguments
  local want="$1" got; shift
  got="$(curl -s -o /dev/null -w '%{http_code}' "$@")"
  [ "$got" = "$want" ] || { echo "FAILED: wanted $want, got $got: ${*: -1}"; exit 1; }
}
expect 200 --data-binary "$BODY" -H "X-Signature: $SIGNATURE" "$URL/webhooks/payments"
expect 401 --data-binary "$BODY" -H "X-Signature: wrong" "$URL/webhooks/payments"
expect 404 "$URL/payments/pay_never_seen"
curl -sf "$URL/payments/pay_1042"; echo
echo "Smoke test passed"
