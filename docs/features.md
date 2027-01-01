# Feature status

Pipit 0.1.0 is experimental. Discovery, join, WLAN provisioning and client tracking have been exercised with simulated APs. **No physical AP has completed baseline validation.** See the [compatibility matrix](compatibility.md) for results by model, firmware and host.

| Status | Meaning |
| --- | --- |
| Implemented | The software provides the operation. See the last column for evidence or limits. |
| Encoded | Pipit can send the setting or command. Its effect on a physical AP remains unverified. |
| Partial | Only the described subset works. |
| Missing | Pipit has no implementation. |
| Host | A separate service or the operating system handles this responsibility. |

## Controller and AP management

| Function | Status | Evidence and limits |
| --- | --- | --- |
| Passive discovery and AP inventory | Implemented | Listen without replying. Show identity, model, firmware, hardware and source IP when supplied. |
| Adoption, driver selection and forgetting | Implemented | Manual adoption defaults to Probe. Forgetting removes local state without restoring AP settings. |
| Join, configuration handshake and keepalive | Implemented | Probe, Legacy and Modern use DTLS over IPv4 UDP 5246. The default is DTLS 1.0; DTLS 1.2 remains selectable. Probe joins without provisioning. Status and LuCI report the negotiated version and cipher, progress, retransmissions and the last failed handshake. [Diagnostic procedures](testing.md#diagnose-a-dtls-join) include an offline DTLS 1.0 self-test. |
| Session and command handling | Implemented | Idle expiry, bounded fragment reassembly, duplicate event replies, retries and per-slot results. See [failure handling](protocol.md#failure-boundaries). |
| Configuration preview, reload and reapply | Implemented | Preview omits keys. A failed command stops the queue. Details identifies the failed step, result, acknowledged command count and skipped commands. A full retry clears the previous failure record. Reload retries a failed or timed-out apply in full. LuCI separates provisioning status from the last AP action. |
| WLAN removal recovery | Implemented | Remembers slots from provisioning queues across restarts. A full apply retries remembered slots absent from the desired configuration. Modern APs with remembered private configuration receive inherited radio defaults after the last override is removed. Physical AP behavior remains unverified. |
| Radio operational-state readback | Partial | Current DTLS session reports enabled or disabled radio state and cause when supplied. Type 84 supplies measured channels, load and WLAN statistics when available. Status and LuCI compare fresh Modern channel measurements with configuration when the join identifies the radio unambiguously. SSID settings and applied configuration still require independent verification. |
| Configuration reconciliation | Partial | Failed provisioning has a slot recovery preview. [Offline simulation](testing.md#configuration-recovery) compares independent observations and retries after interruption. LuCI separates desired slots, command results and matching type 84 client counts. A second independent offline readback can revise the retry plan. No automatic full readback or rollback. |
| AP search, filters, aliases and profiles | Implemented | Names are local. The default profile always applies. |
| Capability reports | Partial | [Element 81](protocol.md#ap-capability-reports) exposes selected device and radio fields in status and LuCI. Reports are volatile. Status, preview and LuCI warn about SSID and radio limits, unreported bands and unsupported WPA3. Driver choice and limits remain manual. |
| LED state and default | Encoded | Read LED reports, send on/off commands and set a preference for the next join. |
| Reboot and factory reset | Encoded | A sent command does not confirm a restart or reset. Weekly reboot uses UTC and skips busy, offline and Probe APs. |
| Firmware management | Partial | Local version inventory and an [offline image comparison](testing.md#offline-ap-feature-checks). Synthetic transfers cover retries and rejoin. No image upload or installation. [Manual updates](openwrt.md#manual-ap-firmware-updates) use an external tool. |
| AP replacement | Partial | [LuCI draft transfer](openwrt.md#recovery-and-replacement) for explicit assignments and radio overrides. The draft checks for changing sessions and capabilities. Standalone export includes a private rollback copy. |
| AP management addressing and credential changes | Missing | No AP management credential or address writes. |
| IPv6 management transport | Partial | Optional unicast UDP6 on the same device. Controller advertisements still require IPv4. [Setup](openwrt.md#ipv6-unicast). |
| Controller failover | Missing | One active controller. |

## WLANs and radios

| Function | Status | Evidence and limits |
| --- | --- | --- |
| WLAN definitions, profiles and AP binding | Implemented | Shared and AP-specific assignments, per-band slots and collision handling. Verify deletion of stale slots on hardware. |
| Legacy WLAN provisioning | Encoded | Type 9, four 2.4 GHz slots. |
| Modern WLAN provisioning | Encoded | Types 99 and 118, seven slots per band on 2.4 and 5 GHz. Check [model caveats](compatibility.md) before use. |
| SSID, broadcast visibility, client limit, isolation and VLAN | Encoded | VLAN 0 selects untagged traffic. Test client connectivity and isolation separately. |
| Personal security | Encoded | WPA/WPA2 PSK, AES, TKIP, automatic selection and group key interval. Modern adds experimental WPA2/WPA3 mixed mode with AES. |
| Open WLAN, SAE-only, OWE, explicit PMF and per-client PSKs | Missing | A reported WPA3 capability does not establish SAE negotiation. |
| Unified SSID across bands | Encoded | One Modern definition reserves a slot on each band. Simulations cover edits and removal of one band. Band steering and multi-link provisioning remain unsupported. |
| Channel, country and per-radio client limit | Encoded | Modern only. Shared radio settings allow per-AP overrides. Country changes can include template radio parameters. |
| Beacon interval, DTIM, airtime fairness and radio isolation | Encoded | Modern radio overrides. |
| OFDMA, target wake time and MU beamforming | Encoded | Modern radio overrides. Support varies by AP. |
| Wi-Fi 7 and MLO | Partial | Read 802.11be capabilities and warn in Modern preview. Track recent MLD requests and per-link RSSI in AP Details. MLO provisioning and admission remain unverified. |
| TX power, channel width and wireless mode | Encoded | Modern type 118. Relative levels 1–10, automatic or 20/40/80/160 MHz (160 requires a single AP and live capability confirmation) and band-specific modes through AX. Verify RF behavior on hardware. |
| Radio on/off | Missing | Operational state can be reported at join. Disable guards and readback are simulated only. |
| Weekly WLAN schedules | Encoded | One UTC window on selected start days, including overnight periods. Requires a connected controller for changes. |
| Per-WLAN admission | Partial | Optional allow and deny lists follow relocated and dual-band slots. Single-link decisions only. |
| WLAN bandwidth limits | Missing | Separate directional budgets are simulated per slot. No AP rate enforcement. |
| 6 GHz | Missing | No verified radio or slot mapping. |

See [P5 offline rehearsals](testing.md#p5-offline-rehearsals) for tests of features that still lack a live implementation.

See [controller specifications](specifications.md) for driver limits and [firmware specifications](compatibility.md#ap-specifications-from-firmware) for the limits declared by individual APs.

## Clients, roaming and network policy

| Function | Status | Evidence and limits |
| --- | --- | --- |
| Associations, moves and departures | Implemented | Tracks AP, radio, slot, SSID and client MAC. Simulations cover delayed departures and replayed events. |
| Client inventory and signal | Implemented | Aliases, search, filters, IPv4/IPv6 observations, RSSI and first-seen time. VLAN comes from the mapped WLAN. |
| Link and traffic reports | Implemented | Rate, throughput, retry, loss and increments when supplied. LuCI charts up to 30 recent reports per client in the browser. No persistent totals. |
| Association snapshot and local subscription | Implemented | [Ownership rules](architecture.md#station-ownership) exclude departed clients and unconfirmed mappings. The local watch command streams a snapshot followed by numbered changes. Neither guarantees ordering with DHCP. |
| Authentication and association replies | Partial | Optional controller-wide allow and deny lists and temporary blocks apply to new single-link associations by MAC. AP enforcement is unverified. Probe and multi-link requests are excluded. |
| Individual disconnect | Missing | Departure and stale ownership are simulated. Declining an association does not disconnect an existing client. |
| Weak signal monitoring | Implemented | Separate warning thresholds per band and recent events. |
| Weak-client admission and removal thresholds | Encoded | Modern AP settings. No coordinated steering. |
| Movement and band suggestions | Partial | [Roaming](openwrt.md#roaming) filters the latest mapped changes between APs or within one AP. The Clients tab uses the same details dialog. A 5 GHz suggestion uses recent evidence and matching assignments. Offline replay counts AP changes and rapid returns on the same SSID and VLAN. An [offline scorer](testing.md#roaming) considers signal, load and dwell time. Offline trials follow an intent through acknowledgement and movement. No steering command is sent. |
| Neighbor telemetry | Implemented | [Roaming diagnostics](roaming.md#inspect-ap-reports) shows separate 88 triggers and 93 measurements across connected APs. AP Details adds local association counts at receipt. The lab replays [XAP station capability updates](roaming.md#replay-synthetic-station-updates) separately from [XAP signal conversion state](roaming.md#rehearse-a-synthetic-xap-row) and [AP1200GI row preparation](roaming.md#wi-fi-5-ap1200gi). Offline readers inspect [trigger arithmetic](roaming.md#inspect-a-stock-trigger) and separately count selections in an outbound R5010 or R488 result (89). Synthetic coverage only. |
| Roaming compatibility preview | Implemented | Controller status and [LuCI Roaming](openwrt.md#two-ap-wlan-check) identify matching WLANs on distinct APs or explain blockers. Both roles can choose a source and matching peer slot. Diagnostics compare current Join observations, [reviewed firmware](roaming.md#compare-wired-builds) and hardware tests for just those assignments. Related builds provide hints only. [Shared setting scope](openwrt.md#shared-setting-scope) separately covers all adopted APs, including unmatched WLANs and unresolved targets. No live roaming settings are read or written. |
| 802.11k Neighbor Reports, 802.11v BTM and 802.11r FT | Missing | All three are [required for the first stable release](releases.md#first-stable-release). The [offline tools](roaming.md#wired-xap-configuration-path) check R5010 Join flags, per-BSS setup and [synthetic change and restore](roaming.md#rehearse-exact-change-and-restore). No live configuration or hardware passes. |
| Load balancing | Missing | An [offline balancing planner](testing.md#multi-ap-balancing) reserves destination capacity. No live coordination or handoff. |
| Channel planning | Partial | Local suggestions balance client counts and use recent load to resolve ties when all selected channels have reports. LuCI shows recent measured channel and load alongside the plan where the radio mapping is clear. The [power preview](openwrt.md#tx-power-trials) suggests a one-level trial. No spectrum scan, automatic application or schedule. |
| Mesh pairing, backhaul and physical topology | Missing | The lab tool simulates consent and parent changes and counts online joined APs reporting mesh by band. It cannot infer links or pairing. |
| AP Ethernet ports, trunk configuration, PoE and IPTV bridging | Missing | A trunk flag is only a capability. Offline tools round-trip a subtype 80 body against an explicit hypothetical port map and count multicast packets by tag depth. |
| Enterprise WLANs, 802.1X, RADIUS and captive portal | Missing | No authentication server, accounting or portal policy. |
| SSID-aware DHCP | Missing | The offline lab tool compares RADIUS and DHCP timing. Admission synchronization and per-SSID gateway and DNS adapters are absent. |
| DHCP service, routing, switching, firewall and VPN | Host | Configure separately on the host network. Pipit manages the AP control plane. |

## Deployment and operations

| Function | Status | Evidence and limits |
| --- | --- | --- |
| Standalone Linux controller | Implemented | C++17, JSON configuration, validation, local CLI and Unix socket. Static musl builds for x86-64 and ARM64. |
| OpenWrt and ImmortalWrt packages | Implemented | Standard and bundled APK variants. The bundled controller embeds libstdc++ and liblzma. See [build options](build.md#openwrt-runtime-variants). |
| UCI, procd, ubus, rpcd and upgrade backup integration | Implemented | [Router validation](compatibility.md#host-and-interface-validation) remains pending for installation, service lifecycle and permissions. |
| LuCI management and monitoring | Implemented | Mock tests cover rendering and actions. Includes separate monitoring permissions, a logical controller → AP → client map, an AP-by-network assignment matrix and per-AP sums of recent client rates. Coverage counts reports under 120 seconds old. These rates exclude wired traffic and clients without fresh reports. |
| State and history | Partial | Controller identity, adoptions, assignments and aliases persist. Client observations and the shared [1,024-event journal](architecture.md#event-journal) stay in RAM. CLI and rpcd page through the window. [LuCI Events](openwrt.md#event-history) filters the window and offers a private download after a complete read. Status keeps 40 recent entries. [AP rate history](openwrt.md#ap-traffic-history) supports optional hourly persistence. |
| Build and distribution | Implemented | CI builds source, Linux binaries and APKs. [Publishing](releases.md) is a separate tag workflow. |

## Maintaining this matrix

Update the affected row when behavior changes. Link a test or describe the remaining limitation. Record physical results by model and firmware in the [compatibility matrix](compatibility.md#recording-a-hardware-result). Keep future priorities in the [roadmap](../PLAN.md).
