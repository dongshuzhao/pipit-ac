#!/bin/sh
# Direct ARM64 release build. For a full firmware build use pipit-ac/Makefile.
set -eu
: "${TARGET_ROOT:?Directory containing extracted ImmortalWrt runtime APKs}"
: "${SSL_ARCHIVES:?Directory containing ARM64 musl libssl.a and libcrypto.a}"
prefix=${CROSS_COMPILE:-aarch64-openwrt-linux-musl-}
mkdir -p build
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
# Runtime APKs omit section headers. Link against temporary symbol tables.
# These are never installed, executed or added to the runtime search path.
for lib in libcrypto.so.3 liblzma.so.5; do
 "${prefix}readelf" -W -Ds "$TARGET_ROOT/usr/lib/$lib" > "$tmp/symbols"
 awk '$4=="FUNC" && ($5=="GLOBAL" || $5=="WEAK") && $7!="UND" {
   sub(/@.*/,"",$8); print ".global "$8"\n.type "$8", %function\n"$8": ret"
 }' "$tmp/symbols" | sort -u > "$tmp/$lib.s"
 "${prefix}gcc" -nostdlib -shared -Wl,-soname,"$lib" "$tmp/$lib.s" -o "$tmp/$lib"
done
# Resolve public crypto APIs against system libcrypto first. Pull only
# additional internal helpers needed by libssl from the matching archive.
"${prefix}gcc" -shared -Wl,-z,now,-z,relro,-z,defs,-soname,libpipit-ssl.so.3 -s \
 -Wl,--whole-archive "$SSL_ARCHIVES/libssl.a" -Wl,--no-whole-archive \
 -L"$tmp" -l:libcrypto.so.3 -Wl,--exclude-libs,libcrypto.a "$SSL_ARCHIVES/libcrypto.a" \
 -o build/libpipit-ssl.so.3
"${prefix}g++" ${CPPFLAGS:-} -Ipipit-ac/src/vendor -std=c++17 -Os -mcpu=cortex-a53 \
 -fPIE -fstack-protector-strong -D_FORTIFY_SOURCE=2 -ffunction-sections -fdata-sections \
 -Wall -Wextra -c pipit-ac/src/main.cpp -o "$tmp/main.o"
"${prefix}g++" "$tmp/main.o" -o build/pipit-ac-musl -pie -s -Wl,--gc-sections,-z,relro,-z,now \
 -Lbuild -L"$tmp" -l:libpipit-ssl.so.3 -l:libcrypto.so.3 -l:liblzma.so.5
# Optional standalone executable. Reuse the object to keep RAM and CPU low.
if [ -n "${LZMA_ARCHIVE:-}" ]; then
 "${prefix}g++" -dumpmachine | grep -q musl || exit 1
 "${prefix}g++" "$tmp/main.o" -static -s -Wl,--gc-sections \
  "$SSL_ARCHIVES/libssl.a" "$SSL_ARCHIVES/libcrypto.a" "$LZMA_ARCHIVE" -lstdc++ -lgcc_eh \
  -o build/pipit-ac-static
fi
