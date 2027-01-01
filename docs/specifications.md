# Controller specifications

These values describe Pipit 0.1.0. Software limits bound the controller's data structures and configuration. They are not measured capacity, hardware guarantees or recommended deployment sizes. See [AP specifications from firmware](compatibility.md#ap-specifications-from-firmware) for per-radio limits and the [compatibility matrix](compatibility.md) for test evidence by model and build.

## Runtime and management

| Area | Specification |
| --- | --- |
| Runtime | Linux, C++17, OpenSSL 3 with DTLS, liblzma and bundled nlohmann/json |
| Control transport | Vendor-specific CAPWAP on UDP 5246 on one Linux device. IPv4 required, optional IPv6 unicast. DTLS 1.0 by default, DTLS 1.2 selectable |
| Configuration sources | Standalone JSON sections or OpenWrt UCI via ubus |
| Local management | pipit-ctl and Unix socket at `/var/run/pipit/control` by default |
| OpenWrt integration | pipit-ac package, procd service and ubus object named pipit, optional luci-app-pipit |
| Persistent state | Default directory `/etc/pipit` for controller identity, keys, adoptions, assignments and aliases |
| Data plane | AP management only. The host supplies DHCP, routing, firewall policy and any VLAN configuration |

The packaged service defaults to disabled with passive discovery selected. In standalone JSON mode, set `discovery_only` explicitly to 1 for passive operation. Device identification uses reported MAC and IP information. Use a trusted management segment.

## WLAN configuration

| Parameter | Legacy | Modern |
| --- | --- | --- |
| Radio and slot range | Radio 1, slots 1–4 | Radios 1 and 2, slots 1–7 per radio |
| Intended bands | 2.4 GHz | 2.4 GHz and 5 GHz |
| Provisioning | Type 9 | Type 99 and type 118 wireless settings |
| Personal security | WPA/WPA2 PSK options | PSK options plus experimental WPA2-PSK/WPA3-SAE mixed mode with AES |
| WLAN schedule | One UTC time range per WLAN, selected weekdays | Same window across paired slots |
| Per-SSID client limit | 1–16, default 16 | 1–128, default 100 |
| Radio overrides and country commands | Omitted | Experimental |
| Wireless modes | Inherited | 2.4 GHz b, g, bg, n, bgn, bgnax and 5 GHz a, n, an, anac, anacax |
| Relative TX power | Inherited | 1–10 |
| Channel width | Inherited | Auto, 20, 40, 80 or capability-checked 160 MHz |
| Single-link association refusals | Controller-wide and per-WLAN lists plus global temporary blocks | Same limit of 256 unicast addresses per list or timer set |

Both drivers accept SSIDs of 1–32 bytes and enabled network passphrases of 8–63 bytes. VLAN 0 means untagged. Tagged IDs range from 1 to 4094. A client limit of 0 selects the driver default. Per-SSID values do not increase the AP's aggregate capacity. Probe sends no WLAN provisioning commands.

A Modern WLAN can pair a 2.4 GHz `slot` with an optional `slot_5g`. The controller expands the definition before merging profiles. Each band uses one slot and receives its own provisioning result. A failure on one band can leave the other active.

## State and timing limits

| Resource | Limit or default |
| --- | --- |
| AP discovery table | New identities stop at 512 entries, including pending and adopted APs |
| Pending AP expiry | After 300 seconds without discovery |
| AP session idle expiry | After 120 seconds |
| Address hints | One IPv4 and one scoped IPv6 address per AP, valid for 120 seconds in memory. One DTLS session per identity. |
| Station table | 4,096 entries including retained departures |
| Station inactivity | 120 seconds before marking a departure |
| Departure display grace | 15 seconds by default, configurable from 0 to 600 seconds |
| In-memory station retention | 7 days by default, configurable from 1 to 365 days |
| [Event journal](architecture.md#event-journal) | 1,024 events in RAM per controller, 40 in status, up to 64 per read |
| AP rate samples | Last sample per AP per UTC minute for one hour, 1,024 entries shared. Optional disk checkpoint. |
| Inbound fragment reassembly | One incomplete message per session, up to 16 KiB for five seconds |
| Duplicate event cache | Eight responses per session for up to ten seconds |
| Command retransmission | Four retries at four-second intervals after the initial send |

Station observations and event history are volatile. The association snapshot excludes departed clients immediately, even during display grace. See [station ownership](architecture.md#station-ownership) for the mapping rules.

## Scope

Pipit does not implement mesh pairing, multi-link association, Enterprise authentication, automatic channel optimization or AP firmware installation. Mixed-mode encoding needs client-side verification. Use the [OpenWrt guide](openwrt.md) for configuration and the [protocol reference](protocol.md) for message formats and failure handling.
