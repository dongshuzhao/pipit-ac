#!/bin/bash
# Called only in the disposable SDK directory, before extraction. Large
# downloads have failed mid-stream with curl 92 over HTTP/2. Keep partial
# bytes only between attempts here, and verify the whole archive at the end.
set -euo pipefail
url=$1
digest=$2
[[ ! -e sdk.tar.zst && ! -L sdk.tar.zst && $digest =~ ^[0-9a-f]{64}$ ]]
for attempt in 1 2 3 4; do
  remaining=$((4500 - SECONDS))
  ((remaining > 0)) || exit 28
  if curl -q --http1.1 -fsSL --continue-at - --connect-timeout 30 --max-time "$remaining" \
       --speed-limit 1024 --speed-time 120 -o sdk.tar.zst -- "$url"; then
    break
  else
    code=$?
  fi
  if ((attempt == 4)); then exit "$code"; fi
  # A server may decline a range. Start over instead of appending a full file.
  if ((code == 33 || code == 36)); then : > sdk.tar.zst; fi
  sleep "$attempt"
done
echo "$digest  sdk.tar.zst" | sha256sum -c -
