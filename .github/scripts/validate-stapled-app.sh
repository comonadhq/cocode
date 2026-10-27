#!/bin/bash
# stapler validate re-fetches the ticket from CloudKit. A dropped connection is Error 68, not a bad staple.
set -euo pipefail
app="${1:?app path required}"
attempt=1
delay="${STAPLER_VALIDATE_RETRY_DELAY:-15}"
until log="$(xcrun stapler validate "$app" 2>&1)"; do
  printf '%s\n' "$log"
  if [[ "$attempt" -ge 3 ]] || ! grep -Eq 'network connection was lost|NSURLErrorDomain|Error 68|CloudKit' <<<"$log"; then
    echo "::error::stapler validate failed." >&2
    exit 1
  fi
  echo "stapler validate lost the Apple ticket lookup; retrying (attempt $((attempt + 1)) of 3)." >&2
  attempt=$((attempt + 1))
  sleep "$delay"
done
printf '%s\n' "$log"
