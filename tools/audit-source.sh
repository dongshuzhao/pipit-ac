#!/bin/bash
# Run after check-source.sh. Only inspect the exact files intended for publication.
set -euo pipefail
cd "$(dirname "$0")/.."
version=$(sed -n 's/^PKG_VERSION:=//p' pipit-ac/Makefile)
audit=$(mktemp -d)
trap 'rm -rf "$audit"' EXIT
mkdir "$audit/index" "$audit/archive"
git checkout-index --all --prefix="$audit/index/"
tar -xzf "dist/pipit-ac-$version-source.tar.gz" --strip-components=1 -C "$audit/archive"
diff -qr "$audit/index" "$audit/archive"
cd "$audit/archive"
if grep -Ei '(^|/)(apdb[^/]*|controls.json|report.md|native.json|native.json.history|pipit-(recent-)?events[^/]*\.json|\.env.*|private|backups|captures|diagnostics)(/|$)|\.(bin|db|sqlite|dump|pcapng?|pcap|pem|key|crt|p12|pfx|har|log|bak|apk|gz|zip)$' tools/source-files; then
  echo 'Private or generated path in public source' >&2
  exit 1
fi
# Do not print matched data to CI logs.
node <<'JS_PRIVACY'
const fs = require('node:fs');
for (const path of fs.readFileSync('tools/source-files', 'utf8').trim().split('\n')) {
  const text = fs.readFileSync(path, 'utf8').replace(/02:00:00:00:00:[a-f0-9]{2}/gi, '');
  if (/\/(home|Users)\/[^/\s]+\/|\b[0-9a-f]{2}([:-][0-9a-f]{2}){5}\b|\b192\.168\.\d+\.\d+\b/i.test(text)) {
    console.error('Review personal identifiers in', path);
    process.exitCode = 1;
  }
}
JS_PRIVACY
cmp LICENSE pipit-ac/licenses/GPL-3.0.txt
cmp LICENSE luci-app-pipit/root/usr/share/licenses/luci-app-pipit/GPL-3.0.txt
grep -q '2013-2023 Niels Lohmann' pipit-ac/src/vendor/LICENSE
grep -q 'permission notice' pipit-ac/src/vendor/LICENSE
grep -q 'Apache License' pipit-ac/licenses/Apache-2.0.txt
grep -q 'modified the upstream work on' pipit-ac/licenses/NOTICE.txt
test -s tools/static-licenses/musl.txt
for name in GCC-exception-3.1 liblzma-0BSD; do
  test -s "pipit-ac/runtime-licenses/$name.txt"
done
gitleaks dir . --no-banner --redact=100 --no-color
