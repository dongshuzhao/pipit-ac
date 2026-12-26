# Compatibility matrix

**Pipit 0.1.0 · Experimental**
Four AP firmware images and two controller images have been analyzed. Three controller modes have passed simulation. **No physical AP has been verified with Pipit.**

Start with [passive discovery](openwrt.md#start-passively) on an isolated network. Probe participates in the handshake and can affect controller selection. The managed modes below are candidates for testing.

## Access points

Each row records one TP-Link hardware revision and firmware image. Build and release identifiers follow the image labels. The simulation column links to the closest test coverage. No vendor firmware runs inside the simulator.

| Model | Hardware | Analyzed firmware | Simulation coverage | Physical test | Next check |
| --- | --- | --- | --- | --- | --- |
| TL-AP306I-PoE | V3.0 | 1.0.6 Build 20200813 Rel.54798 | [Probe and Legacy](#simulation-results) | Untested | Verify DTLS, then one 2.4 GHz WPA2 WLAN using element 9 |
| TL-XAP3000GI-PoE | V1.0 | 1.0.13 Build 20211209 Rel.59759 | [Modern](#simulation-results) | Untested | Check elements 99 and 118, then verify both bands with clients |
| TL-XAP3000GI-PoE 易展版 | V2.0 | 1.0.3 Build 20230209 Rel.37843 | Shared Modern codec only | Untested | Verify standalone join and configuration on this edition separately |
| TL-XAP1807GC-PoE/DC | V1.0 | 1.0.7 Build 20211202 Rel.60892 | No model fixture | Untested | Start in Probe and determine which configuration path the AP accepts |

### Passive transport observations

A passive capture from a TL-XAP1800GI-PoE V1.0 on firmware 1.0.11 Build 20220704 Rel.57012 observed 36 packets of bidirectional CAPWAP-encapsulated DTLS application data with a stock TL-R5010PE-EN controller. The stock controller used UDP 5246. All 36 UDP payloads started with the same four-byte prefix Pipit expects, `01 00 00 00`, and each carried one DTLS application-data record with record-header version `0xfeff`. UDP 5247, discovery and the DTLS handshake were absent from this sample. That sample establishes the framing only.

A follow-up cold-start capture on the same stock pairing observed plaintext discovery, a DTLS cookie exchange and a new session. The ClientHello carried version `0xfeff` without a visible supported-versions extension. The readable ServerHello selected DTLS 1.0 and cipher suite `0x0035` (`TLS_RSA_WITH_AES_256_CBC_SHA`). Bidirectional application data followed on UDP 5246. The capture contained 123 datagrams with no reported drops or truncation. Three were plaintext discovery. The other 120 used the expected four-byte DTLS prefix and contained 121 records.

Both ClientHello messages offered the same seven cipher suites: `0x0039`, `0x0033`, `0x0035`, `0x002f`, `0x0005`, `0x0004` and `0x000a`. The second ClientHello carried a 16-byte cookie. The discovery request began with the one-byte element 20, followed by WTP Board Data (38), WTP Descriptor (39), radio information and vendor subtypes 0 and 26. Vendor capability subtype 81 was absent from these discovery requests. Join contents were encrypted.

Both discovery requests contained a six-byte board MAC in Board Data subelement 4, a four-byte hardware revision in Descriptor subelement 0, and a 14-byte firmware build in Descriptor subelement 1. Those lengths match the Pipit decoder. The loopback fixture uses this layout with synthetic values.

Pipit was outside both captures. Its automated join harness uses DTLS 1.2. The observed stock handshake establishes a legacy negotiation case for this firmware. Interoperability with Pipit and the retired AP306I handshake remain unverified.

## AP specifications from firmware

These values come from `/conf/apdb.json` in each [analyzed image](#access-points). The AP306I stores this file in MINIFS and the XAPs in SquashFS. Each row describes one radio in the matching hardware revision. A dash means the field was absent or unconfirmed.

| Model and revision | GHz | Max SSIDs | Max stations | TX / RX streams | TX power range (default) | Declared features |
| --- | ---: | ---: | ---: | --- | --- | --- |
| TL-AP306I-PoE V3.0 | 2.4 | 4 | 16 | — | 1–10 (10) | — |
| TL-XAP3000GI-PoE V1.0 | 2.4 | 7 | 128 | 2 / 2 | 3–22 (22) | 802.11ax, WPA3 |
| TL-XAP3000GI-PoE V1.0 | 5 | 7 | 128 | 2 / 2 | 3–23 (23) | 802.11ac/ax, WPA3, 160 MHz |
| TL-XAP3000GI-PoE 易展版 V2.0 | 2.4 | 7 | 128 | 2 / 2 | 3–22 (22) | 802.11ax, WPA3 |
| TL-XAP3000GI-PoE 易展版 V2.0 | 5 | 7 | 128 | 2 / 2 | 3–23 (23) | 802.11ac/ax, WPA3, 160 MHz |
| TL-XAP1807GC-PoE/DC V1.0 | 2.4 | 8 | 128 | — | 3–24 (24) | 802.11ax, WPA3 |
| TL-XAP1807GC-PoE/DC V1.0 | 5 | 8 | 128 | — | 3–24 (24) | 802.11ac/ax, WPA3 |

**Interpreting the limits**

- The database records `max_ssid` and `max_stations` per radio. Do not add station counts across bands to estimate device capacity. Pipit's per-SSID client limit is a separate setting.
- TX power uses raw `min_tx_power`, `max_tx_power` and `dft_tx_power` values. Units and regulatory limits remain unverified.
- Both XAP3000 builds set `is_mesh_device` and list the same 5 GHz `mutex_channel` values (36, 40, 44, 48, 52, 56, 60, 64, 149, 153, 157, 161). The channel selection rules still need validation.
- All three XAP images declare WPA3 on both bands. Pipit has simulated mixed-mode encoding only. SAE authentication with a physical client remains untested.
- The XAP1807 declares eight SSIDs per radio. [Pipit's Modern driver](specifications.md#wlan-configuration) addresses slots 1–7. Slot 8 remains outside the implemented range.

## Protocol findings by model

All four images register authentication (1/19), association (2/4), departure (3) and security (9). Pipit blocks Modern mode for the AP306I. The AP306I registers an 802.11ac rate element despite listing only a 2.4 GHz radio, illustrating why the table above uses the radio database.

All three XAP images also register station IP reporting (77) and roaming messages (87/89). Only the XAP3000 易展版 V2.0 image registers scan start (155) and roaming silence (157) among the four builds. Registration alone does not establish that these commands work with Pipit.

The three XAP images register security element 99. Both XAP3000 images also register private configuration element 118. That registration was absent from the examined XAP1807 table. Since the Modern driver can send 118, support for 99 alone is insufficient to recommend provisioning the XAP1807. A missing table entry does not prove an AP will reject a message.

## Simulation results

[The test harness](../tests/native.js) sends synthetic discovery data and exchanges real DTLS 1.2 packets over loopback. Discovery supplies a model string without a hardware or firmware revision. The peer returns scripted results and does not emulate a radio.

| Mode | Discovery model string | Result | Scope |
| --- | --- | --- | --- |
| Probe | TL-AP306I-PoE | Passed | Passive discovery guard, active handshake, no provisioning queue and blocked device commands |
| Legacy | TL-AP306I-PoE | Passed | Type 9 PSK settings, slot assignment, station events and failure recovery |
| Modern | TL-XAP3000GI-PoE | Passed | Type 99 PSK and mixed-mode encoding, compressed wireless configuration, station events and failure recovery |

The managed tests include replayed and fragmented events, two WLANs on the same radio, delayed departures, IPv4/IPv6 reports and single-link 138/139. These results do not establish dual-band operation, SAE negotiation or which association format a particular AP sends. See [protocol notes](protocol.md) and [build and test instructions](build.md).

## Reference controllers

These firmware images informed the protocol implementation. Pipit replaces the controller role. These devices are neither AP test targets nor validated hosts for the Pipit executable.

| Model | Hardware | Analyzed firmware | Evidence used |
| --- | --- | --- | --- |
| TL-R488GPM-AC | V3.0 | 1.0.7 Build 240311 Rel.64690n | Legacy association handling, echoed AP data and 38-byte station statistics |
| TL-R5010PE-EN | V1.0 | 1.0.5 Build 250528 Rel.58934n | Legacy and extended association, WLAN security fields and station ownership checks |

## AP database evidence

Use the numeric product ID and exact hardware revision to compare records. Keep the AP firmware build and controller build alongside each observation. Names can change when the controller merges records.

| AP firmware profile | Product ID (decimal) | Hardware revision |
| --- | ---: | --- |
| TL-AP306I-PoE | 50732547 | 3.0 |
| TL-XAP3000GI-PoE | 1943370824 | 1.0 |
| TL-XAP3000GI-PoE 易展版 | 1998006637 | 2.0 |
| TL-XAP1807GC-PoE/DC | 1323088867 | 1.0 |

These IDs come from the AP images' own `/conf/apdb.json` files. Neither controller catalog membership nor a successful join has been confirmed for these rows.

| Source | Evidence and limitations |
| --- | --- |
| AP profile, `/conf/apdb.json` | Declares the model's radio capabilities for the [specific image](#ap-specifications-from-firmware). The R5010's own profile names the router itself. |
| Controller catalog, `/etc/apdb.bin` | Both [reference controllers](#reference-controllers) ship identical 39,832-byte files. The catalog is encrypted. Individual records were not read. |
| Negotiated records, `/etc/nouci_config/dbs/apdb_nego.db` | The controller UI reads JSON from this runtime path as a fallback. Both images link `/etc/nouci_config` to `/tmp/etc/nouci_conf`. No live records were available. |
| Vendor element 81 | All four APs register an AP database report and both controllers register a corresponding parser. Pipit decodes selected [radio and device attributes](protocol.md#ap-capability-reports). Simulations exercise single- and dual-radio reports, malformed data and fallback to discovery. No hardware reports verified. |

The two controllers' LuCI readers combine the base list and optional multi-AP list. They request negotiated data through `aplist_get` when the controller service is ready, falling back to the database file. They accept a list or an object containing `ap_list`. For a matching product ID, an exact `hwver` match replaces the entire revision record. Other revisions and new IDs are appended. A nickname can override the displayed model name. Vendor and sales-channel filters then affect the visible list.

For future comparisons, keep the base, negotiated and AP-declared values separate. Record disagreements per field, including missing fields after replacement. A catalog entry alone establishes no test result. Use the [physical test stages](#recording-a-hardware-result) to advance compatibility status.

## Host and interface validation

| Component | Evidence | Remaining check |
| --- | --- | --- |
| Bundled APKs for aarch64_cortex-a53 | Extracted controller passed all three modes under QEMU. On a physical ImmortalWrt router, the extracted controller passed `--check` and the two-package offline transaction simulation passed. | Install on an isolated router and verify procd, netifd and service reload |
| Standalone Linux ARM64 executable | Static binary passed simulation and physical-router `--check` | Exercise device binding and recovery on a physical host |
| LuCI and UCI | Mock rendering, action dispatch and simulated ubus configuration reads passed | Validate browser rendering, permissions and persisted edits on a router |

### Physical router dry run

Build `050d9d2` passed on a ZN-M2 running ImmortalWrt SNAPSHOT `r0-5acc510`, target `qualcommax/ipq60xx`, with apk-tools 3.0.5. The offline solver proposed exactly two installs, `pipit-ac` 0.1.0-r8 and `luci-app-pipit` 0.1.0-r7. All dependencies were satisfied on that snapshot. Both executables returned exit code 0 from `--check` with a temporary discovery-only configuration. The transaction remained a simulation. Package installation, LuCI browser behavior and AP traffic remain untested on this router. [Build artifacts](https://github.com/dongshuzhao/pipit-ac/actions/runs/51788266009)

## Recording a hardware result

Track each hardware revision and firmware build separately. Keep previous results when adding a new build. Use **Untested** until a physical unit has been exercised. Then report each stage as **Passed**, **Failed**, **Blocked** or **Untested**. Reserve **Verified** for a row where every baseline stage has passed on the same build.

| Stage | Required observation |
| --- | --- |
| Discovery | The correct AP appears while passive discovery sends no reply |
| Join | Probe reaches the run phase over DTLS without provisioning |
| Provisioning | A test WLAN appears on the requested band and a client connects with the configured security |
| Station tracking | The client maps to the right slot, moves between two SSIDs and leaves cleanly |
| Recovery | After a controller restart the AP rejoins and a fresh client session is reported correctly |

Record the Pipit version or commit, host OS and architecture, driver, test date, per-stage results and a link to a [sanitized report](../CONTRIBUTING.md). For a failure, include the last successful stage and observed error. Record additional capabilities such as SAE, roaming and radio overrides individually. A baseline pass covers only the tested configuration.

### Optional controller-management checks

- **WLAN removal recovery.** Provision a disposable secondary SSID and confirm it is visible. Disconnect the AP from the controller, remove the SSID from the desired configuration, then restart Pipit. Reconnect the AP and record the deletion acknowledgement. Check independently that the retired SSID disappears and the retained test WLAN still works.
- **Reported radio state.** Record the radio IDs, state and cause from Probe mode during join. Compare with the AP's local diagnostics when available. Record missing reports separately for each firmware build. Treat a join report as a snapshot, since provisioning can change the radio afterwards.
- **Capability preview.** Compare reported bands and limits with the model's firmware profile. Record absent fields separately from explicitly false flags.
