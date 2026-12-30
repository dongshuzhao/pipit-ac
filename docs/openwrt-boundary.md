# OpenWrt integration boundary

Pipit owns the protocol spoken to managed APs. OpenWrt owns service supervision, administrator configuration, local permissions and the router data plane. The same controller must run on standalone Linux with a JSON configuration and no OpenWrt services.

## Stock controller evidence

Static inspection covered both [reference controller builds](compatibility.md#reference-controllers). The evidence comes from the ELF interpreter, direct library declarations and imports of `/usr/sbin/uac`, shipped symbol lists, init scripts and Lua callers. No vendor program was run. A linked library establishes a loader dependency. A string identifies a possible integration path. Neither proves a particular service is required for AP join.

| Observation | R488GPM-AC V3 | R5010PE-EN V1 |
| --- | --- | --- |
| Userspace | 32-bit little-endian MIPS, uClibc loader | 32-bit little-endian ARM, GNU libc loader |
| Direct shared libraries | 21 | 22 |
| Boot | BusyBox init, rc.common, S80uac | BusyBox init, rc.common, S62uac |
| Startup configuration | Optional delayed Lua synchronization of default wireless service after launch | Lua database synchronization before launch |
| DTLS evidence | GnuTLS handshake and DTLS cookie functions appear in the executable's symbol list | GnuTLS handshake, record and DTLS cookie functions are dynamic imports |

Both init scripts daemonize via `service_start`, raise the file descriptor limit to 10,000 and restart nginx on reload. Neither uses systemd. Pipit runs in the foreground under procd. A configuration change should not restart the web server. Size resource limits from measurements on the target.

### Direct dependencies

The table groups all direct ELF dependencies by library basename, omitting ABI suffixes. Each image has 19 common libraries. These are inventories of the stock executables, not packages to install on OpenWrt.

| Stock libraries | Evidence and Pipit decision |
| --- | --- |
| libc, libm, libpthread, librt, libdl, libgcc_s | Use the target SDK and its musl toolchain for router packages. Keep Linux socket, signal and process handling in the host layer. |
| libuci, libubox | Both import UCI lookup functions. Neither declares libubus directly. Use the existing OpenWrt configuration adapter. No libubox event loop requirement for the core. |
| libsqlite3, libjson-c, liblua | SQLite queries, JSON processing and Lua calls. Replace the vendor schema and scripting with typed configuration, small state files and the local API. |
| libnettle, libhogweed, libcyassl | Use OpenSSL 3 with DTLS for Pipit sessions. Verify interoperability on hardware. Multiple stock libraries do not imply multiple required TLS implementations. |
| libz | Both import uncompress. Pipit uses liblzma for its supported compressed WLAN payload. Compression is specific to the message format. |
| liblogger, libfirmware | Logger registration and firmware information checks. Use service logs and AP-reported versions. Firmware installation remains unsupported. |
| libnms_event_report_so, libInfo_report | Event notification, reporting and business transport symbols. Keep local events. Omit vendor cloud reporting. |
| R488 only — libcurl, libzip | HTTP and archive libraries. Pipit displays local AP version information only. |
| R5010 only — libgnutls, libgnutls-openssl, libgmp | Additional shared TLS and arithmetic dependencies. No need to reproduce the vendor library set. |

### Dependencies outside the ELF list

- **Persistence.** Both images link `/etc/nouci_config` to a temporary directory. Lua SQLite wrappers access `apmngr.db`, `rdmngr.db` and `wserv.db`. The `cfg_save` callback and `/lib/functions/uac_cfg.sh` coordinate a staged copy. A temporary working database alone does not describe persistence. The negotiated AP database has a separate [JSON reader](compatibility.md#ap-database-evidence).
- **Local control.** The Lua JCS helper sends JSON to separate UI and service Unix sockets for uac and WiFiDog. The binaries reference nginx and portal IPC paths. Pipit exposes one local controller API through CLI and rpcd. No vendor nginx module, Lua runtime or portal daemon is needed for basic management.
- **Service calls.** Both binaries contain ubus commands for `cfg_save`, `cloudclient` and `tddpServer`. The R488 also references `dev_discover` calls. Stock object names are vendor contracts. Pipit does not require them.
- **Optional features.** Portal and RADIUS configuration paths, LLDP, mesh and IPTV status paths give leads for future investigation. They do not establish the wire format, a working adapter or a dependency of basic adoption.

## Ownership in Pipit

| Owner | Current contract |
| --- | --- |
| Controller logic | Validate sections, merge profiles, encode WLANs, handle DTLS sessions and retries, interpret AP reports and track station ownership. Keep UCI keys and ubus calls out of message handlers. |
| Linux host | Bind UDP 5246 on the selected device using IPv4 and optionally IPv6 unicast, run the poll loop, handle signals and expose a restricted Unix socket at `/var/run/pipit/control`. The current implementation still contains Linux-specific code. |
| OpenWrt configuration | LuCI edits `/etc/config/pipit`. The [init script](../pipit-ac/files/init) reads service settings. The daemon's [adapter](../pipit-ac/src/main.cpp) reads sections with `ubus call uci get` on start and reload. Standalone JSON feeds the same validator. |
| OpenWrt supervision | rc.common and procd start the enabled instance, supervise it, collect stdout and stderr and trigger reload on package changes. A validated reload signals the daemon. No systemd unit or second supervisor. |
| Management | LuCI → ubus → rpcd executable → Unix socket → controller. The CLI uses the same socket. Monitoring permits status, associations, events and AP activity. The private batch review requires settings write permission. Device actions and UCI access have separate [ACLs](../luci-app-pipit/root/usr/share/rpcd/acl.d/luci-app-pipit.json). |
| Router | netifd owns addresses, bridges and VLAN devices. The host controls firewall, forwarding, DNS and DHCP. An AP VLAN field does not create a router interface. Local radio management remains with OpenWrt. |

The current package ships the adapter and daemon together. LuCI is optional. Headless OpenWrt mode still uses ubus and rpcd for UCI. The [package recipe](../pipit-ac/Makefile) has no direct dependency on curl or ca-bundle. [Manual AP updates](openwrt.md#manual-ap-firmware-updates) are external. The [bundled variant](build.md#openwrt-runtime-variants) embeds the C++ runtime and liblzma. Its controller ELF still loads libc, libgcc_s and libcrypto. ELF checks do not cover service or package dependencies.

### One writer per kind of data

| Data | Authoritative writer | Lifetime |
| --- | --- | --- |
| Service, WLAN definitions, radio overrides, thresholds, schedule | Administrator through UCI or standalone JSON | Persistent desired configuration |
| Controller identity and keys, adoption, driver choice, extra profile assignments, country, default LED, aliases and last scheduled reboot | Controller under `/etc/pipit` | Persistent local state, included in upgrade backup |
| Sessions, AP activity, capability reports, station observations, command results and recent events | Running controller | Volatile. No per-packet flash writes |
| DHCP leases, routes, bridge state and firewall rules | Host services | Managed independently |

A profile definition and its assignment have different owners. Saving UCI changes does not back up adoptions or keys. Preserve both stores together. Keep reported values separate from desired configuration. An AP acknowledgement alone cannot confirm the running configuration.

## Integration work still needed

1. **Address lifecycle.** The optional logical-network setting resolves the active device and IPv4 address through netifd. Interface hotplug reconciles the procd instance after updates. Test delayed assignment, loss, renumbering and recovery on a router. Standalone Linux and literal device configurations still resolve the address on startup.
2. **Apply and recovery.** Distinguish a committed UCI edit, a successful daemon reload, an acknowledged AP command and verified AP state. Pipit exposes its last reload result through status and LuCI flags failures. Per-AP command results are separate. UCI rollback alone cannot undo a partially applied AP update.
3. **Router validation.** Test both package variants independently, boot disabled, enable, reload, stop, restart, ACL separation and backup restoration. Verify the web server and unrelated network services stay up. Record results in the [host matrix](compatibility.md#host-and-interface-validation).
4. **Optional consumers.** Keep any future DHCP policy outside the packet handlers. Start with the read-only [association snapshot](architecture.md#station-ownership). Measure first-packet timing and define stale-event and failure behavior before introducing a policy hook. No DHCP, RADIUS or VLAN changes are implied by adoption.

Upstream implementation references include [rc.common](https://github.com/openwrt/openwrt/blob/main/package/base-files/files/etc/rc.common), [procd shell helpers](https://github.com/openwrt/openwrt/blob/main/package/system/procd/files/procd.sh) and [rpcd UCI methods](https://github.com/openwrt/rpcd/blob/master/uci.c). Verify behavior against the deployed distribution and revision.
