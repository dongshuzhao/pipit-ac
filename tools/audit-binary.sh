#!/bin/sh
# Inspect printable strings as well as ELF linkage. Never log a matched identifier.
set -eu
export LC_ALL=C
kind=$1
shift
test "$#" -gt 0
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
for bin do
  strings "$bin" > "$tmp/strings"
  # Alpine's precompiled libstdc++ embeds its own package builder's source paths.
  sed '/^[/]home[/]buildozer[/]aports[/]main[/]gcc[/]src[/]/d' "$tmp/strings" > "$tmp/filtered"
  if grep -Eq '[/](home|Users)[/]|private-marker-for-json-test|secret-for-test|BEGIN [A-Z ]*PRIVATE KEY-----' "$tmp/filtered"; then
    echo "Review private strings in the compiled artifact" >&2
    exit 1
  fi
  readelf -l -d "$bin" > "$tmp/elf"
  case "$kind" in
    static)
      if grep -Eq 'INTERP|NEEDED' "$tmp/elf"; then
        echo "Static release contains dynamic dependencies" >&2
        exit 1
      fi ;;
    openwrt|bundled)
      readelf -h "$bin" > "$tmp/header"
      case "${PIPIT_ARCH:-aarch64_cortex-a53}" in
        aarch64_cortex-a53)
          grep -q 'Machine:.*AArch64' "$tmp/header"
          grep -Fq '/lib/ld-musl-aarch64.so.1' "$tmp/elf"
          ;;
        mips_24kc)
          grep -q 'Class:.*ELF32' "$tmp/header"
          grep -q 'Data:.*big endian' "$tmp/header"
          grep -q 'Machine:.*MIPS' "$tmp/header"
          grep -q 'Flags:.*mips32r2' "$tmp/header"
          grep -Fq '/lib/ld-musl-mips-sf.so.1' "$tmp/elf"
          ;;
        *) echo "Unsupported OpenWrt package architecture" >&2; exit 2 ;;
      esac
      grep -Fq '[libcrypto.so.3]' "$tmp/elf"
      if [ "$kind" = bundled ]; then
        if grep -Eq 'NEEDED.*(liblzma|libstdc[+][+]|libpipit-ssl)' "$tmp/elf"; then
          echo "Bundled APK still requires an external runtime" >&2
          exit 1
        fi
      else
        grep -Fq '[liblzma.so.5]' "$tmp/elf"
        grep -Fq '[libstdc++.so.6]' "$tmp/elf"
      fi
      sed -n 's/.*(NEEDED).*\[\([^]]*\)\].*/\1/p' "$tmp/elf" > "$tmp/deps"
      while read -r lib; do
        case "$lib" in
          libc.so|libcrypto.so.3|liblzma.so.5|libstdc++.so.6|libgcc_s.so.1|libpipit-ssl.so.3) echo "$lib" ;;
          *) echo "Unexpected controller dependency" >&2; exit 1 ;;
        esac
      done < "$tmp/deps" ;;
    *) exit 1 ;;
  esac
done
