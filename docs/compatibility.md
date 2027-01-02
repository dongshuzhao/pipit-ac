# Compatibility matrix

**Pipit 0.1.0 · Experimental**
Seven AP firmware images and two controller images have been analyzed. Three controller modes have passed simulation. **No physical AP has been verified with Pipit.**

Start with [passive discovery](openwrt.md#start-passively) on an isolated network. Probe participates in the handshake and can affect controller selection. The managed modes below are candidates for testing.

## Access points

Each row records one TP-Link hardware revision and firmware image. Build and release identifiers follow the image labels. The simulation column links to the closest test coverage. No vendor firmware runs inside the simulator.

| Model | Hardware | Analyzed firmware | Simulation coverage | Physical test | Next check |
| --- | --- | --- | --- | --- | --- |
| TL-AP306I-PoE | V3.0 | 1.0.6 Build 20200813 Rel.54798 | [Probe and Legacy](#simulation-results) | Untested | Verify DTLS, then one 2.4 GHz WPA2 WLAN using element 9 |
| TL-AP1200GI-PoE | V3.0 | 1.0.4 Build 20200812 Rel.43255 | Synthetic discovery and preview | Untested | Probe first. Check both radio limits and identify the configuration path before any write |
| TL-XAP1800GI-PoE | V1.0 | 1.0.9 Build 20211202 Rel.58279 | Synthetic discovery and preview | Untested | Probe first. Check join capabilities and configuration support on the actual build |
| TL-XAP3000GI-PoE | V1.0 | 1.0.13 Build 20211209 Rel.59759 | [Modern](#simulation-results) | Untested | Check elements 99 and 118, then verify both bands with clients |
| TL-XAP3000GI-PoE 易展版 | V2.0 | 1.0.3 Build 20230209 Rel.37843 | Synthetic discovery and shared Modern codec | Untested | Verify standalone join and configuration on this edition separately |
| TL-XAP1807GC-PoE/DC | V1.0 | 1.0.7 Build 20211202 Rel.60892 | Synthetic discovery and preview | Untested | Start in Probe and determine which configuration path the AP accepts |
| TL-7AP5100HI-PoE 易展版 | V1.0 | 1.0.17 Build 20250305 Rel.13495 | Synthetic capability report and shared codecs | Untested | Probe first. Verify DTLS and radio reports before testing a single link |

### AP306I discovery hint

One operator-confirmed TL-AP306I-PoE V3.0 running **1.0.9 Build 20200812 Rel.2603** sent repeated discovery requests without a text model or element 81. The WTP Board Data vendor was `0x12345678`. Subelement 0 carried the four-byte network-order WTP model number `0x2a126218`. This is separate from AP database ID 50732547. No other mapping for this number is documented here. It may be shared, and repeated requests from one unit are only one observation.

Pipit requires a single matching board and model field, a single descriptor with the exact hardware and firmware, and the observed vendor subtypes 0 and 26. It leaves `model` empty and adds `discovery_model_hint` for display. LuCI shows the plain model name and matching icon, supports searching for AP306I and identifies the source under **Details → Overview → Model source**. Probe adoption saves that discovery snapshot. A subsequent accepted discovery replaces it. Reported model text takes precedence. Missing or conflicting evidence cannot generate a hint.

The hint blocks Modern like the reported AP306I name. It confers no capability, hardware reference, port count or driver approval. The firmware row above covers a different build. The initial 1.0.9 Probe attempt encountered a DTLS version mismatch and provided no Join or provisioning evidence. Check [client observations](testing.md#single-wlan-client-check) separately from AP discovery and provisioning. The [optional reporting path](protocol.md#legacy-association-reporting) additionally requires an explicit AP selection and current Join evidence. It does not extend to 1.0.6 or to other Legacy builds.

### XAP1800GI discovery hint

For TL-XAP1800GI-PoE V1.0 the display profile requires **1.0.11 Build 20220704 Rel.57012** and board model number `0x01976d4d` under vendor `0x12345678`. It uses the same strict checks for a single board field, descriptor and vendor subtypes as the AP306I profile. Here the numeric value coincides with product ID 26701133. This coincidence does not establish a general mapping between the two fields.

The discovery hint comes from one matched unit. Pipit suppresses it if the current Join report contradicts the product, revision or two-band profile. A Join report can separately supply an [AP-reported product name](protocol.md#ap-product-names). The name and wall icon do not identify an edition, enable a driver, or establish support for the Modern wireless template. The older 1.0.9 build has separate firmware evidence. Check the printed model before adoption.

### Passive transport observations

The [TL-XAP1800GI-PoE V1.0 report](reports/tl-xap1800gi-poe.md#stock-controller-observations) records two captures with a stock controller on **1.0.11 Build 20220704 Rel.57012**. The 1.0.9 image above is older. Neither the handler table nor the roaming path has been verified on 1.0.11. The cold start negotiated DTLS 1.0 on UDP 5246. Those stock observations provide no Pipit stage results.

## AP specifications from firmware

These values come from `/conf/apdb.json` in each [analyzed image](#access-points). The AP306I and AP1200GI store this file in MINIFS and the XAPs and 7AP in SquashFS. Each row describes one radio in the matching hardware revision. A dash means the field was absent or unconfirmed.

| Model and revision | GHz | Max SSIDs | Max stations | TX / RX streams | TX power range (default) | Declared features |
| --- | ---: | ---: | ---: | --- | --- | --- |
| TL-AP306I-PoE V3.0 | 2.4 | 4 | 16 | — | 1–10 (10) | — |
| TL-AP1200GI-PoE V3.0 | 2.4 | 8 | 32 | — | 1–10 (10) | — |
| TL-AP1200GI-PoE V3.0 | 5 | 8 | 50 | — | 1–10 (10) | 802.11ac |
| TL-XAP1800GI-PoE V1.0 | 2.4 | 8 | 128 | — | 3–19 (19) | 802.11ax, WPA3 |
| TL-XAP1800GI-PoE V1.0 | 5 | 8 | 128 | — | 3–18 (18) | 802.11ac/ax, WPA3 |
| TL-XAP3000GI-PoE V1.0 | 2.4 | 7 | 128 | 2 / 2 | 3–22 (22) | 802.11ax, WPA3 |
| TL-XAP3000GI-PoE V1.0 | 5 | 7 | 128 | 2 / 2 | 3–23 (23) | 802.11ac/ax, WPA3, 160 MHz |
| TL-XAP3000GI-PoE 易展版 V2.0 | 2.4 | 7 | 128 | 2 / 2 | 3–22 (22) | 802.11ax, WPA3 |
| TL-XAP3000GI-PoE 易展版 V2.0 | 5 | 7 | 128 | 2 / 2 | 3–23 (23) | 802.11ac/ax, WPA3, 160 MHz |
| TL-XAP1807GC-PoE/DC V1.0 | 2.4 | 8 | 128 | — | 3–24 (24) | 802.11ax, WPA3 |
| TL-XAP1807GC-PoE/DC V1.0 | 5 | 8 | 128 | — | 3–24 (24) | 802.11ac/ax, WPA3 |
| TL-7AP5100HI-PoE 易展版 V1.0 | 2.4 | 7 | 256 | 2 / 2 | 3–24 (24) | 802.11ax/be, WPA3 |
| TL-7AP5100HI-PoE 易展版 V1.0 | 5 | 7 | 256 | 3 / 3 | 5–25 (25) | 802.11ac/ax/be, WPA3, 160 MHz |

**Interpreting the limits**

- The database records `max_ssid` and `max_stations` per radio. Do not add station counts across bands to estimate device capacity. Pipit's per-SSID client limit is a separate setting.
- TX power uses raw `min_tx_power`, `max_tx_power` and `dft_tx_power` values. The AP1200GI also declares a separate `real_*` range of 3–17 (17) at 2.4 GHz and 3–18 (18) at 5 GHz. Units, conversion and regulatory limits remain unverified.
- Both XAP3000 builds set `is_mesh_device` and list the same 5 GHz `mutex_channel` values (36, 40, 44, 48, 52, 56, 60, 64, 149, 153, 157, 161). The channel selection rules still need validation.
- The XAP and 7AP images declare WPA3 on both bands. Pipit has simulated mixed-mode encoding only. SAE authentication with a physical client remains untested.
- The AP1200GI, XAP1800GI and XAP1807GC declare eight SSIDs per radio. [Pipit's Modern driver](specifications.md#wlan-configuration) addresses slots 1–7. Slot 8 remains outside the implemented range.

## Protocol findings by model

All seven AP images register authentication (1/19), association (2/4), departure (3) and security (9). Pipit blocks Modern mode for the AP306I. The AP306I registers an 802.11ac rate element despite listing only a 2.4 GHz radio, illustrating why the table above uses the radio database.

The XAP1800GI and XAP1807GC use a MIPS userspace AP service with a built-in radio driver. Both XAP3000GI builds use ARM and a separate radio module. The Wi-Fi 5 AP1200GI has a flat MIPS image. The following comparison uses the builds above in wired AP mode. A missing registration leaves support unknown.

| AP build | Station IP (77) | Security (99) | Private template envelope (118) | Roaming observations |
| --- | --- | --- | --- | --- |
| XAP1800GI V1 and XAP1807GC V1 | Listed | Listed | Entry absent | [XAP reporting](roaming.md#how-wired-xaps-prepare-element-88). Join flag 18 clear and [direct FT setter](roaming.md#per-bss-setup) has no effect. On the two listed 20211202 builds, [BTM refusal](roaming.md#what-ends-an-ac-request-after-refusal) leaves two retries possible even with weak-client removal off. E42 untested. No inference for XAP1800GI 1.0.11. |
| XAP3000GI V1 and 易展 V2 | Listed | Listed | Listed | Same XAP reporting. Join flag 18 set and [FT setup depends on security](roaming.md#xap3000gi-ft-constraints). Both [domain writers](roaming.md#compare-two-wired-bsses) use the same fixed ID. [Generated RSN lists](roaming.md#rsn-selectors-after-a-wlan-change) follow the same order. The [FT beacon request](roaming.md#which-edits-refresh-the-rsn-element) does not confirm probe template replacement on either listed band. [BTM refusal](roaming.md#what-ends-an-ac-request-after-refusal) leaves the AC timeout pending. Both have [conditional background scans](roaming.md#can-a-serving-radio-hear-a-peer-on-another-channel). A [later attempt](roaming.md#does-a-peer-survive-scan-completion) can flush results before starting. A [radio scan update](roaming.md#scan-cache-after-a-peer-change) can retain an old WLAN name. [Scan replies](roaming.md#how-the-scan-cache-describes-a-peer) use the resolved channel and Country for class, the cached mode for PHY and fixed reachability and security bits. Both [plain scan writers](roaming.md#wide-bandwidth-and-candidate-preference) distinguish VHT160 and HE160 center order and set preference to zero. [Embedded measurements](roaming.md#measurement-requests-inside-a-neighbor-request) can shorten the cached list and add the serving BSS last. E41–E43 untested. Only V2 of this pair lists scan start (155) and silence (157). |
| AP1200GI V3 | Entry absent | Listed | Entry absent | [Different control layout and row preparation](roaming.md#wi-fi-5-ap1200gi). [BTM on both radios](roaming.md#btm-on-ap1200gi-v3) can reach a removal check even after refusal. [Periodic triggers](roaming.md#when-can-ap1200gi-solicit-another-measurement) include signal on both bands and rate on 5 GHz. The [R5010 settings edit](roaming.md#can-r5010-clear-the-trigger-masks) cannot clear running mask bits. The [direct local measurement event](roaming.md#local-measurement-events-in-wired-fit-mode) has no confirmed FIT producer on either band. A [fresh report](roaming.md#fresh-report-handling-on-both-radios) can restart local steering. |

The [wired profile comparison](roaming.md#compare-wired-builds) uses the product IDs and revisions below. The Join and setup observations in this table describe static code paths only. Working k/v/r requires separate [hardware evidence](testing.md#wired-roaming-validation) for each exact combination. [E41–E44](checklist.md#first-stable-release) remain untested on all models.

All five builds in this comparison register 81, 85, 87, 89, 92 and 93 and have a dedicated writer for 88. The AP1200GI and AP306I share a storage format but differ in radio declarations and control handlers. A shared CPU architecture, Wi-Fi generation or model prefix cannot select a Pipit driver.

**Check the Modern preview before provisioning.** Element 99 covers WLAN security. Element 118 carries a separate compressed wireless template. The three builds with no 118 entry get an [advisory in LuCI](openwrt.md#editing-from-luci). This finding proves neither rejection on those builds nor acceptance on the XAP3000GI. Legacy targets a single 2.4 GHz radio and four slots. Start with Probe and keep managed operation unverified.

### Wi-Fi 7 firmware findings

The examined 7AP uses an Airoha EN7563 target, 32-bit ARM, musl and a 5.4.55 kernel. Its OpenWrt 21.02.1-based image contains the CAPWAP WTP in `/bin/dms` and a kernel CAPWAP module. Keep the existing controller transport and Probe path. The presence of a TLS library does not establish a negotiated DTLS version or cipher.

- The registry includes 9, 99 and 118. The 118 handler accepts several mesh control operations including configuration data. Recognition of this envelope does not verify the contents of Pipit’s Modern template.
- The local radio configuration lists eight SSID positions per band. The AP database declares seven. Use seven as the controller ceiling. The 256-station field is per radio. Keep the existing 128 configuration ceiling until write and readback are verified. No 6 GHz radio appears in this image. A 160 MHz feature flag coexists with a shorter list of manually selectable widths.
- The wireless template has independent MLO and link fields. Element 182 handles a one-byte MLO switch and 192 handles a WLAN service extension. Neither is sent. Pipit records device and peer addresses separately in the [request history](protocol.md#multi-link-association-requests). Keep type 138 single-link handling conservative.
- Compare elements 81 and 84 with the physical radio settings in Probe. Verify WLAN IDs and the reporting interval before interpreting per-WLAN measurements as configured networks. Test a disposable untagged WLAN only after reviewing a separate provisioning plan.

## Simulation results

[The test harness](../tests/native.js) sends synthetic discovery data and exchanges real DTLS 1.0 packets over loopback, with a separate DTLS 1.2 selection check. The discovery fixtures use synthetic board identities and firmware descriptors. The peer returns scripted results and does not emulate a radio.

| Mode | Discovery model string | Result | Scope |
| --- | --- | --- | --- |
| Probe | TL-AP306I-PoE | Passed | Passive discovery guard, active handshake, no provisioning queue and blocked device commands |
| Legacy | TL-AP306I-PoE | Passed | Type 9 PSK settings, slot assignment, station events and failure recovery |
| Modern | TL-XAP3000GI-PoE | Passed | Type 99 PSK and mixed-mode encoding, compressed wireless configuration, station events and failure recovery |

Generated discovery reports cover both XAP3000GI editions, XAP1800GI V1, XAP1807GC V1 and AP1200GI V3. They exercise the model ID, revision, both radios, raw power fields and omitted features. AP1200GI's asymmetric limits trigger separate 2.4 GHz WLAN and 5 GHz radio warnings in the fixture. These inputs test Pipit's decoder and preview. They cannot establish when a stock AP sends element 81. Probe and Modern also passed unicast IPv6 loopback with the existing IPv4 advertisement.

The Modern simulation decodes mode, width and relative power from type 118 and exercises recovery after a partially acknowledged update. Both managed modes simulate declining single-link associations. These are protocol checks only.

The managed tests include replayed and fragmented events, two WLANs on the same radio, delayed departures, IPv4/IPv6 reports, element 84 statistics, single-link 138/139 and read-only MLD requests. These results do not establish dual-band operation, SAE negotiation or which association format a particular AP sends. See [protocol notes](protocol.md) and [build and test instructions](build.md).

## Reference controllers

These firmware images informed the protocol implementation. Pipit replaces the controller role. These devices are neither AP test targets nor validated hosts for the Pipit executable.

| Model | Hardware | Analyzed firmware | Evidence used |
| --- | --- | --- | --- |
| TL-R488GPM-AC | V3.0 | 1.0.7 Build 240311 Rel.64690n | Legacy association handling, echoed AP data, 38-byte station statistics, [neighbor report formats](protocol.md#neighbor-telemetry) and [signal checks](roaming.md#signal-comparisons-by-build) |
| TL-R5010PE-EN | V1.0 | 1.0.5 Build 250528 Rel.58934n | Legacy and extended association, WLAN security fields, station ownership checks and [neighbor selection](roaming.md#how-the-stock-controller-chooses-neighbors) |

## AP database evidence

Use the numeric product ID and exact hardware revision to compare records. Keep the AP firmware build and controller build alongside each observation. Names can change when the controller merges records.

| AP firmware profile | Product ID (decimal) | Hardware revision |
| --- | ---: | --- |
| TL-AP306I-PoE | 50732547 | 3.0 |
| TL-AP1200GI-PoE | 1649372156 | 3.0 |
| TL-XAP1800GI-PoE | 26701133 | 1.0 |
| TL-XAP3000GI-PoE | 1943370824 | 1.0 |
| TL-XAP3000GI-PoE 易展版 | 1998006637 | 2.0 |
| TL-XAP1807GC-PoE/DC | 1323088867 | 1.0 |
| TL-7AP5100HI-PoE 易展版 | 505821461 | 1.0 |

These IDs come from the AP images' own `/conf/apdb.json` files. Neither controller catalog membership nor a successful join has been confirmed for these rows.

The [Ethernet inventory](protocol.md#ap-capability-reports) uses external port counts from three AP firmware profiles as hints. For the exact builds in [Access points](#access-points), AP306I V3 declares two and XAP3000GI V1 and 易展 V2 each declare one. Physical jack order, supported modes and current settings are unverified on all three. Other builds have no firmware hint.

All three remain read-only. See the [ordinary port preview limits](protocol.md#ethernet-access-vlan-preview), including AP306I's separate dependency on the AC Join Response. The synthetic examples provide no hardware evidence.

| Source | Evidence and limitations |
| --- | --- |
| AP profile, `/conf/apdb.json` | Declares the model's radio capabilities for the [specific image](#ap-specifications-from-firmware). The R5010's own profile names the router itself. |
| Controller catalog, `/etc/apdb.bin` | Both [reference controllers](#reference-controllers) ship identical 39,832-byte files. The catalog is encrypted. Individual records were not read. |
| Negotiated records, `/etc/nouci_config/dbs/apdb_nego.db` | The controller UI reads JSON from this runtime path as a fallback. Both images link `/etc/nouci_config` to `/tmp/etc/nouci_conf`. No live records were available. |
| Vendor element 81 | All seven APs register an AP database report and both controllers register a corresponding parser. Pipit decodes selected [radio and device attributes](protocol.md#ap-capability-reports). Simulations exercise single- and dual-radio reports, malformed data and fallback to discovery. No hardware reports verified. |

The two controllers' LuCI readers combine the base list and optional multi-AP list. They request negotiated data through `aplist_get` when the controller service is ready, falling back to the database file. They accept a list or an object containing `ap_list`. For a matching product ID, an exact `hwver` match replaces the entire revision record. Other revisions and new IDs are appended. A nickname can override the displayed model name. Vendor and sales-channel filters then affect the visible list.

For future comparisons, keep the base, negotiated and AP-declared values separate. Record disagreements per field, including missing fields after replacement. A catalog entry alone establishes no test result. Use the [physical test stages](#recording-a-hardware-result) to advance compatibility status.

## Host and interface validation

| Component | Evidence | Remaining check |
| --- | --- | --- |
| Bundled APKs for aarch64_cortex-a53 | Extracted controller passed all three modes under QEMU. On a physical ImmortalWrt router, the extracted controller passed `--check` and the two-package offline transaction simulation passed. | Install on an isolated router and verify procd, netifd and service reload |
| Standalone Linux ARM64 executable | Static binary passed simulation and physical-router `--check` | Exercise device binding and recovery on a physical host |
| LuCI and UCI | Mock rendering, action dispatch and simulated ubus configuration reads passed | Validate browser rendering, permissions and persisted edits on a router |

### Physical router dry run

On a ZN-M2 running ImmortalWrt SNAPSHOT `r0-5acc510` (qualcommax/ipq60xx, aarch64_cortex-a53), apk-tools 3.0.5 simulated installation of exactly two packages from commit `050d9d2`. The bundled `pipit-ac` 0.1.0-r8 and `luci-app-pipit` 0.1.0-r7 had all dependencies satisfied. The extracted controller and standalone ARM64 executable each returned exit code 0 from `--check` with a temporary discovery-only configuration. The test date and repeat count were unrecorded. Installation, service lifecycle, LuCI and AP traffic remain untested. Next, repeat the preflight and complete H03–H04 on an isolated router. [Build artifacts](https://github.com/dongshuzhao/pipit-ac/actions/runs/51788266009)

## Recording a hardware result

Follow the [testing guide](testing.md) and use a private copy of the [checklist](checklist.md). Link the matching AP row to the specific run in its model file. Record checks without an AP under [host validation](#host-and-interface-validation).

Track each hardware revision and firmware build separately. Keep previous results when adding a new build. Use **Untested** until a physical unit has been exercised. Then report each stage as **Passed**, **Failed**, **Blocked** or **Untested**. Reserve **Verified** for a row where every baseline stage has passed on the same build.

| Stage | Required observation |
| --- | --- |
| Discovery | The correct AP appears while passive discovery sends no reply |
| Join | Probe reaches the run phase over DTLS without provisioning |
| Provisioning | A test WLAN appears on the requested band and a client connects with the configured security |
| Station tracking | The client maps to the right slot, moves between two SSIDs and leaves cleanly |
| Recovery | After a controller restart the AP rejoins and a fresh client session is reported correctly |

Record the Pipit version or commit, host OS and architecture, driver, test date, per-stage results and a link to a [sanitized report](testing.md#submit-a-run). For a failure, include the last successful stage and observed error. Record additional capabilities such as SAE, roaming and radio overrides individually. A baseline pass covers only the tested configuration.

### Optional controller-management checks

- **WLAN removal recovery.** Provision a disposable secondary SSID and confirm it is visible. Disconnect the AP from the controller, remove the SSID from the desired configuration, then restart Pipit. Reconnect the AP and record the deletion acknowledgement. Check independently that the retired SSID disappears and the retained test WLAN still works.
- **Reported radio state.** Record the radio IDs, state and cause from Probe mode during join. Compare with the AP's local diagnostics when available. Record missing reports separately for each firmware build. Treat a join report as a snapshot, since provisioning can change the radio afterwards.
- **Capability preview.** Compare reported bands and limits with the model's firmware profile. Record absent fields separately from explicitly false flags.
