#!/bin/sh
# Build unsigned APK v3 archives using apk-tools 3 on Linux.
set -eu
umask 022
apk=${APK:-apk}
arch=aarch64_cortex-a53
bin=${1:-build/pipit-ac-musl}
elf=$("${READELF:-readelf}" -W -l -d "$bin")
printf '%s\n' "$elf" | grep -Fq '/lib/ld-musl-aarch64.so.1]' || {
 echo "Expected a dynamically linked ARM64 musl executable" >&2
 exit 1
}
for lib in libpipit-ssl.so.3 libcrypto.so.3 liblzma.so.5 libstdc++.so.6 libgcc_s.so.1 libc.so; do
 printf '%s\n' "$elf" | grep -Fq "[$lib]" || {
  echo "Missing dynamic dependency $lib" >&2
  exit 1
 }
done
out=$PWD/dist
mkdir -p "$out"
tmp=$(mktemp -d)
trap 'rm -rf "$tmp"' EXIT
mkdir -p "$tmp/root/etc"
echo "root:x:$(id -u):$(id -g)::/:/bin/sh" > "$tmp/root/etc/passwd"
echo "root:x:$(id -g):" > "$tmp/root/etc/group"
srv=$tmp/pipit-ac
ui=$tmp/luci-app-pipit
install -Dm755 "$bin" "$srv/usr/sbin/pipit-ac"
install -Dm755 "$(dirname "$bin")/libpipit-ssl.so.3" "$srv/usr/lib/libpipit-ssl.so.3"
mkdir -p "$srv/usr/share/licenses/pipit-ac"
install -m644 pipit-ac/licenses/*.txt "$srv/usr/share/licenses/pipit-ac/"
install -m644 pipit-ac/src/vendor/LICENSE "$srv/usr/share/licenses/pipit-ac/JSON-LICENSE.txt"
mkdir -p "$srv/usr/libexec/rpcd"
ln -s pipit-ac "$srv/usr/sbin/pipit-ctl"
ln -s ../../sbin/pipit-ac "$srv/usr/libexec/rpcd/pipit"
install -Dm600 pipit-ac/files/config "$srv/etc/config/pipit"
install -Dm755 pipit-ac/files/init "$srv/etc/init.d/pipit"
install -Dm644 pipit-ac/files/iface "$srv/etc/hotplug.d/iface/90-pipit"
install -Dm644 pipit-ac/files/backup "$srv/lib/upgrade/keep.d/pipit"
mkdir -p "$ui/www"
cp -R luci-app-pipit/root/* "$ui/"
cp -R luci-app-pipit/htdocs/* "$ui/www/"
chmod -R go-w "$ui"
pack() {
 name=$1
 version=$(sed -n "s/^PKG_VERSION:=//p" "$name/Makefile")-r$(sed -n "s/^PKG_RELEASE:=//p" "$name/Makefile")
 file=$out/$name-$version.apk
 "$apk" --root "$tmp/root" mkpkg -I "name:$name" -I "version:$version" -I "arch:$arch" -I "description:Pipit access controller preview" -I "license:${3:-GPL-3.0-only}" -I "depends:$2" -F "$tmp/$name" -o "$file"
 "$apk" adbdump "$file" > "$tmp/check"
 if grep -E '(user|group): ' "$tmp/check" | grep -v ': root$'; then exit 1; fi
}
pack pipit-ac 'libc libgcc1 libstdcpp6 libopenssl3>=3.5.0 liblzma rpcd ubus jsonfilter' "GPL-3.0-only AND MIT AND Apache-2.0"
pack luci-app-pipit "luci-base pipit-ac>=$version"
