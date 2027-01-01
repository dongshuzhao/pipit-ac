#!/bin/bash
# Download, verify and extract a pinned OpenWrt SDK, then install feeds.
# Safe to rerun: skips work when the ready marker matches the archive digest.
set -euo pipefail
root=$(cd "$(dirname "$0")/.." && pwd)
cache=${PIPIT_SDK_CACHE:-/opt/pipit-openwrt}
target=${1:?target qualcommax/ipq60xx or ath79/nand}
case "$target" in
  qualcommax/ipq60xx)
    release=25.12.2
    digest=9a37b407c4611910b9021c8a07d4e1938f69678681f30ae396fbec6c5ca6f9cd
    ;;
  ath79/nand)
    release=25.12.7
    digest=579f50295c6c1d26f733b767341957c01f2344c6b453e57bb2a36282749e789c
    ;;
  *) echo "Expected qualcommax/ipq60xx or ath79/nand" >&2; exit 2 ;;
esac
target_name=${target//\//-}
archive=openwrt-sdk-$release-${target_name}_gcc-14.3.0_musl.Linux-x86_64.tar.zst
url="https://downloads.openwrt.org/releases/$release/targets/$target/$archive"
mkdir -p "$cache/archives" "$cache/sdk"
archive_path="$cache/archives/$archive"
sdk_dir="$cache/sdk/$target_name"
ready="$cache/sdk/$target_name.ready"
if [[ -f $ready && $(cat "$ready") == "$digest" && -x $sdk_dir/scripts/feeds ]]; then
  echo "SDK cache ready: $sdk_dir"
  exit 0
fi
if [[ ! -f $archive_path ]] || ! echo "$digest  $archive_path" | sha256sum -c - >/dev/null; then
  tmp=$(mktemp -d)
  (
    cd "$tmp"
    bash "$root/tools/sdk-download.sh" "$url" "$digest"
    mv sdk.tar.zst "$archive_path"
  )
  rm -rf "$tmp"
fi
rm -rf "$sdk_dir"
mkdir -p "$sdk_dir"
tar --zstd -xf "$archive_path" -C "$sdk_dir" --strip-components=1
(
  cd "$sdk_dir"
  ./scripts/feeds update base packages luci
  ./scripts/feeds install -a -p base
  ./scripts/feeds install -a -p packages
  ./scripts/feeds install -a -p luci
)
printf '%s\n' "$digest" > "$ready"
echo "SDK cache ready: $sdk_dir"
