#!/bin/bash
# Run on a clean x86_64 Linux build host.
set -euo pipefail
cd "$(dirname "$0")/.."
root=$PWD
variant=${1:-standard}
case "$variant" in
  standard) suffix= ;;
  bundled) suffix=-bundled ;;
  *) echo "Expected standard or bundled" >&2; exit 2 ;;
esac
sdk=$(mktemp -d)
trap 'rm -rf "$sdk"' EXIT
release=25.12.2
target=qualcommax/ipq60xx
archive=openwrt-sdk-$release-qualcommax-ipq60xx_gcc-14.3.0_musl.Linux-x86_64.tar.zst
digest=9a37b407c4611910b9021c8a07d4e1938f69678681f30ae396fbec6c5ca6f9cd
cd "$sdk"
curl --retry 3 -fsSL "https://downloads.openwrt.org/releases/$release/targets/$target/$archive" -o sdk.tar.zst
echo "$digest  sdk.tar.zst" | sha256sum -c -
tar --zstd -xf sdk.tar.zst --strip-components=1
./scripts/feeds update base packages luci
./scripts/feeds install -a -p base
./scripts/feeds install -a -p packages
./scripts/feeds install -a -p luci
cp -R "$root/pipit-ac" "$root/luci-app-pipit" package/
# Select the runtime in the disposable SDK before scanning package metadata.
if [[ $variant == bundled ]]; then
  sed -i "s/^PIPIT_BUNDLE_RUNTIME?=0/PIPIT_BUNDLE_RUNTIME?=1/" package/pipit-ac/Makefile
fi
packages=(pipit-ac luci-app-pipit luci-i18n-pipit-zh-cn luci-i18n-pipit-zh-tw)
# The SDK exposes these language switches as booleans. LuCI uses them to
# select the hidden translation packages at the app's build level.
cat > .config <<'CONFIG'
# CONFIG_ALL is not set
# CONFIG_ALL_KMODS is not set
# CONFIG_ALL_NONSHARED is not set
# CONFIG_SIGNED_PACKAGES is not set
CONFIG_PACKAGE_pipit-ac=m
CONFIG_PACKAGE_luci-app-pipit=m
CONFIG_LUCI_LANG_zh_Hans=y
CONFIG_LUCI_LANG_zh_Hant=y
CONFIG_OPENSSL_WITH_DTLS=y
CONFIG_PACKAGE_libopenssl=m
CONFIG_PACKAGE_liblzma=m
CONFIG
make defconfig
for package in "${packages[@]}"; do
  grep -Eq "^CONFIG_PACKAGE_${package}=(m|y)$" .config || {
    echo "SDK did not select $package" >&2
    exit 1
  }
done
grep -qx 'CONFIG_OPENSSL_WITH_DTLS=y' .config
for package in pipit-ac luci-app-pipit; do
  make -j2 "package/$package/compile" PIPIT_BUNDLE_DTLS=1 V=s
done
archives=()
mkdir -p "$root/dist"
for package in "${packages[@]}"; do
  mapfile -t files < <(find bin/packages -name "$package-*.apk" -type f)
  if (( ${#files[@]} != 1 )); then
    printf 'Expected exactly one APK for %s, found %d\n' "$package" "${#files[@]}" >&2
    exit 1
  fi
  archives+=("${files[0]}")
  cp "${files[0]}" "$root/dist/openwrt-$release-qualcommax-ipq60xx$suffix-${files[0]##*/}"
done
PIPIT_VARIANT=$variant APK=$sdk/staging_dir/host/bin/apk "$root/tools/audit-apks.sh" "${archives[@]}"
