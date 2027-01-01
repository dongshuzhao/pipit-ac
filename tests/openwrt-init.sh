#!/bin/sh
# Exercise service reconciliation with stubbed procd and netifd.
set -eu
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
sed "s|/lib/functions/network.sh|$fixture/network.sh|" pipit-ac/files/init > "$fixture/init"
sed 's|/etc/init.d/pipit start|start_service|' pipit-ac/files/iface > "$fixture/iface"
cat > "$fixture/network.sh" <<'NETWORK'
network_is_up() { [ "$1" = lab ] && [ "$up" = 1 ]; }
network_get_device() { device=$net_device; }
network_get_ipaddr() { address=$net_address; [ -n "$address" ]; }
NETWORK

# Exercise the installed backup declarations with a temporary root.
# Redirect only the expected paths. Never chmod or mkdir on the host.
grep -Fxq '/etc/config/pipit' pipit-ac/Makefile
[ "$(cat pipit-ac/files/backup)" = '/etc/pipit/' ]
mkdir -p "$fixture/old/etc/config" "$fixture/old/etc/pipit" "$fixture/root"
cp pipit-ac/files/config "$fixture/old/etc/config/pipit"
printf '%s\n' '{"version":2,"devices":{}}' > "$fixture/old/etc/pipit/native.json"
printf '%s\n' fixture > "$fixture/old/etc/pipit/pipit-ac.key"
chmod 644 "$fixture/old/etc/config/pipit"
chmod 755 "$fixture/old/etc/pipit"
tar -C "$fixture/old" -cf "$fixture/backup.tar" etc/config/pipit etc/pipit
tar -C "$fixture/root" -xpf "$fixture/backup.tar"
chmod() {
	case "$2" in /etc/config/pipit|/etc/pipit) command chmod "$1" "$fixture/root$2" ;; *) return 1 ;; esac
}
mkdir() {
	[ "$2" = /etc/pipit ] && command mkdir "$1" "$fixture/root$2"
}
config_load() { [ "$1" = pipit ]; }
config_get_bool() { if [ "$3" = ipv6 ]; then ipv6=${ipv6_value:-0}; else eval "$1=\$enabled_value"; fi; }
config_get() {
	case "$3" in
		interface) eval "$1=\$literal_device" ;;
		network) eval "$1=\$logical_network" ;;
		dtls_version) eval "$1=\${dtls_version_value:-1.0}" ;;
		*) return 1 ;;
	esac
}
procd_open_instance() { printf 'instance %s\n' "$*"; }
procd_set_param() { [ "$1" != env ] || printf '%s\n' "$*"; }
procd_close_instance() { :; }
ubus() { printf '%s\n' "$registered"; }
jsonfilter() { cat; }

. "$fixture/init"
enabled_value=1 literal_device=eth0 logical_network=lab
up=0 net_device=br-test net_address=
expect() {
	actual=$("$2")
	if [ "$actual" != "$1" ]; then
		printf 'Expected [%s], got [%s]\n' "$1" "$actual" >&2
		exit 1
	fi
}
event() { . "$fixture/iface"; }

enabled_value=0
expect '' start_service
[ "$(stat -c %a "$fixture/root/etc/config/pipit")" = 600 ]
[ "$(stat -c %a "$fixture/root/etc/pipit")" = 700 ]
for f in config/pipit pipit/native.json pipit/pipit-ac.key; do
	cmp "$fixture/old/etc/$f" "$fixture/root/etc/$f"
done
enabled_value=1
expect '' start_service
up=1
expect '' start_service
net_address=198.51.100.10
expect 'instance main
env PIPIT_DEVICE=br-test PIPIT_IPV4=198.51.100.10 PIPIT_IPV6=0 PIPIT_DTLS_VERSION=1.0' start_service

ACTION=ifupdate INTERFACE=lab registered=pipit
net_address=198.51.100.11
expect 'instance main
env PIPIT_DEVICE=br-test PIPIT_IPV4=198.51.100.11 PIPIT_IPV6=0 PIPIT_DTLS_VERSION=1.0' event
net_address=
expect '' event
ACTION=ifup net_address=198.51.100.12 net_device=eth1
expect 'instance main
env PIPIT_DEVICE=eth1 PIPIT_IPV4=198.51.100.12 PIPIT_IPV6=0 PIPIT_DTLS_VERSION=1.0' event
ACTION=ifdown up=0
expect '' event
ACTION=ifup up=1 registered=
expect '' event
registered=pipit INTERFACE=wan
expect '' event
INTERFACE=lab enabled_value=0
expect '' event
expect '' start_service
enabled_value=1 logical_network=
expect 'instance main
env PIPIT_DEVICE=eth0 PIPIT_IPV4= PIPIT_IPV6=0 PIPIT_DTLS_VERSION=1.0' start_service
ipv6_value=1
expect 'instance main
env PIPIT_DEVICE=eth0 PIPIT_IPV4= PIPIT_IPV6=1 PIPIT_DTLS_VERSION=1.0' start_service
dtls_version_value=1.2
expect 'instance main
env PIPIT_DEVICE=eth0 PIPIT_IPV4= PIPIT_IPV6=1 PIPIT_DTLS_VERSION=1.2' start_service
printf 'OpenWrt init and hotplug simulation passed\n'
