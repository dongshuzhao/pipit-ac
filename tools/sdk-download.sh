#!/bin/bash
# Called only in the disposable SDK directory, before extraction. Large
# downloads have failed mid-stream with curl 92 over HTTP/2. Keep partial
# bytes only between attempts here, and verify the whole archive at the end.
set -euo pipefail
url=$1
digest=$2
[[ ! -e sdk.tar.zst && ! -L sdk.tar.zst && $digest =~ ^[0-9a-f]{64}$ ]]
high=0
failures=0
max_attempts=24
for ((attempt=1; attempt<=max_attempts; ++attempt)); do
  remaining=$((4500 - SECONDS))
  ((remaining > 0)) || exit 28
  if curl -q --http1.1 -fsSL --continue-at - --connect-timeout 30 --max-time "$remaining" \
       --speed-limit 1024 --speed-time 120 -o sdk.tar.zst -- "$url"; then
    break
  else
    code=$?
  fi
  if ((attempt == max_attempts)); then exit "$code"; fi
  # A truncated transfer can still advance the archive download.
  # Allow more ranges only while the file grows beyond its previous maximum.
  if ((code == 18)) && [[ -s sdk.tar.zst ]]; then
    size=$(wc -c < sdk.tar.zst)
    if ((size > high)); then
      high=$size
      sleep 1
      continue
    fi
  fi
  if ((++failures == 4)); then exit "$code"; fi
  # A server may decline a range. Start over instead of appending a full file.
  if ((code == 33 || code == 36)); then : > sdk.tar.zst; fi
  sleep "$failures"
done
echo "$digest  sdk.tar.zst" | sha256sum -c -
