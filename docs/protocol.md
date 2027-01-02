# Protocol notes

Pipit implements a subset of a vendor-specific CAPWAP control protocol. It listens on UDP 5246, identifies discovery packets by the board MAC and uses OpenSSL for DTLS sessions. The default session protocol is DTLS 1.0. Configure `dtls_version` as `1.2` to pin DTLS 1.2 instead. Pipit advertises a compatibility identity inherited from the upstream project. There is no general claim of interoperability with arbitrary CAPWAP equipment.

The [element index](elements.csv) consolidates observed registration names by namespace and ID. A vertical bar separates aliases. Outer element 37 carries vendor data. The same number in a different namespace can mean something else. A name in the index establishes neither a working implementation nor hardware support.

See the [compatibility matrix](compatibility.md) for analyzed firmware and test results, and [controller specifications](specifications.md) for driver limits. Driver selection is manual. The status API exposes the negotiated DTLS version and cipher in `devices[].transport` for current sessions. This reports the OpenSSL handshake outcome. Passive captures of stock equipment are recorded separately in the compatibility matrix.

The AP database parsers in both controller builds contain field checks for per-radio SSID and station limits, power, streams, WPA3, 802.11ac/ax, 160 MHz and 80+80 MHz. The R5010 build also contains checks for 802.11be and 240 MHz. These checks describe the parser's vocabulary. Actual reports, field encodings and the timing of database updates still need validation.

## Session routing and address changes

Discovery identifies an AP by one nonzero unicast board MAC. Conflicting board MACs invalidate the entire report. The controller keeps one address per family per AP in memory for up to 120 seconds. IPv6 scope is significant. A new ClientHello requires exactly one claimant for the host address, and that AP must be adopted. Other pending discoveries can make an address ambiguous. A discovery port need not match the subsequent DTLS port.

A pending challenge can yield to a different freshly discovered endpoint while waiting for a cookie reply. Once the handshake progresses, the address and UDP port stay pinned. Established sessions ignore epoch-zero flights, including replayed ClientHellos. DTLS processes protected records for the matching endpoint. A second discovery cannot redirect a live peer. Each AP has at most one session across both families.

Idle expiry runs before scheduled commands and retransmissions. On established session closure Pipit drops address hints and live bindings. After restart, saved adoptions remain and any old `source_ip` is ignored. Expect fresh discovery before rejoin. A delayed discovery may require another attempt after the previous session times out. A different observing or unconfigured AP cannot displace a valid mapped client with an unmapped join.

These checks reduce misrouting on trusted management networks. They do not authenticate the claimed board identity. A controller cannot infer the physical device solely from a reused IP.

## DTLS diagnostics

The self-test and detailed handshake fields are temporary debugging aids. They may change or be removed in a future release.

For each adopted AP, `devices[].dtls` appears after the first recognized ClientHello starts a session. The controller keeps the following in memory until the AP is forgotten or the daemon restarts.

| Field | Meaning |
| --- | --- |
| `attempts`, `failures`, `timeouts` | Session attempts, failed handshakes and the timeout subset. An endpoint replacing a pending cookie challenge counts as a failure. Administrative session resets are excluded from failures. |
| `current` | Pending or established handshake while the session exists. Completion freezes elapsed time. |
| `last_failure` | Most recent unsuccessful attempt with its number and reason. Remains available after a successful retry. |
| `stage` | Most recent tracked handshake milestone. It describes progress, independently of the failure category. |
| `client_version` | Recognized DTLS ClientHello version field when observed. Check the separate transport fields for the negotiated result. |
| `elapsed_ms`, `retransmits` | Monotonic duration and OpenSSL timer retransmission events for that attempt. These are independent of command retries. |
| `alert_from`, `alert` | AP or controller and numeric alert description when observed during the handshake. |

An established session also exposes `transport.version`, `transport.cipher` and decimal `transport.cipher_id`. The lab collector exports the numeric ID and known protocol labels, omitting arbitrary text. The [diagnostic guide](testing.md#diagnose-a-dtls-join) explains the reason codes. The controller reports only bounded metadata. It does not export handshake bodies, certificate contents or raw OpenSSL errors. Later session closure or provisioning failure cannot retroactively fail a completed handshake.

## AP capability reports

The 7AP serializer also identifies device attribute 16 as large firmware upgrade support, radio flag 21 as 802.11be and 22 as 240 MHz. Exposing these flags does not enable firmware transfer or a new operating mode. The experimental decoder follows the XAP3000GI V2 serializer and R5010 discovery and join parsers. It accepts versions 0 and 1. The first four bytes carry version, vendor and hardware major/minor. The model ID starts at offset 4 in network byte order. Byte 15 counts attributes starting at offset 16. Each attribute has a one-byte type and one-byte value length. Type 7 contains a band code, an attribute count and two more header bytes before the nested attributes.

**External Ethernet ports.** The R5010 parser and the AP306I V3 and both XAP3000GI serializers identify optional device attribute 4 (`ext_wire_phy`) as one unsigned byte. Nested radio attribute 4 is a power limit. A repeated device count or wrong value length invalidates the port observation independently of radio limits. A rejected enclosing element 81 invalidates both.

Status exposes `devices[].ethernet_ports`. Each of `join`, `discovery` and `firmware` holds a count (including zero) or null for no evidence. Join and discovery can also report `"invalid"` for malformed data or `"duplicate"` for a repeated count or report. The first numeric value in that order supplies `count` and `source`. Only a current Join is direct AP evidence. Other sources set `inferred`. Disagreement sets `conflict` even when the preferred count is zero. Any count above four sets `unsupported`. Jack mapping, supported modes, observed mode and VLAN remain null.

Each Join replaces the previous observation. Only a current session on an adopted AP can supply it. Session loss or a change of model, revision or build retires the old observation. Discovery follows the latest 120-second address hint. The [firmware hint](compatibility.md#ap-database-evidence) requires fresh discovery or a current Join and an exact model, revision and build. Conflicting product IDs or hardware revisions in applicable reports or a conflict with that profile set `profile_conflict` and suppress the firmware hint. Pipit never saves port observations or uses them for commands.

Each radio needs four 16-bit limits (SSID count, station count, maximum and minimum TX power). Power fields are raw. The AP1200GI writer includes support for two-byte attributes 3/4/5 (maximum, minimum and default) and 11/12/13 (additional maximum, minimum and default). Pipit preserves the two scales independently. Optional flags can be absent, false or true. Unknown attributes are skipped by length. A bad length, unsupported band, duplicate decoded field, missing limit or more than eight radios discards the report. The device's `invalid_capabilities` counter helps diagnose rejected data.

Read `devices[].capabilities` in status or expand **Reported capabilities** in the LuCI AP list. A current DTLS join report takes precedence over unverified discovery data. Reports stay in memory. Preview can flag conflicts with a single reported radio per band. Warnings never select drivers, change configuration or authorize higher limits. A missing report says nothing about support. Compare each report with the applicable firmware revision during isolated testing.

The latest complete Join Request (control type 3) replaces the session’s optional `devices[].roaming_join` observation. Exactly one outer element 50, length 16, with a well-formed outer TLV list supplies `ft18`, `control25` and `extra53` as booleans. Missing, duplicated or malformed input removes this observation. A clear bit remains `false`. Discovery, nested vendor TLVs and other control messages cannot supply these bits. No flag is persisted. Element 81 decoding remains independent. See [R5010 flag semantics](roaming.md#join-flags-and-control-delivery).

For compatibility previews, `devices[].networks[]` also includes the configured numeric `auth` alongside `security`. For PSK (1), auth 1 selects WPA, 2 selects WPA2 and 3 selects automatic mode. Mixed PSK/SAE (4) uses auth 3. These are configuration codes, separate from an AP driver’s WPA mode and AKM mask. No key is included.

### AP product names

[WTP Board Data](https://www.rfc-editor.org/rfc/rfc5415.html#section-4.6.40) carries a model number. On the reviewed textless discovery profiles this is a four-byte value. It cannot generally be converted to a catalog name. A separate optional field in vendor report 81 can supply actual product text.

On the two [XAP3000GI firmware builds](compatibility.md#access-points), the AP database reader consumes `ap_name`. When present, the writer emits device attribute 1 with a one-byte length and the string bytes. On TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n the Discovery and Join handlers read that attribute into the same field as the database product name, bounded at 64 bytes. Radio attribute 1 is a slot limit. Pipit accepts a single bounded TP-Link AP model label in a valid vendor-zero report, including the supported UTF-8 edition suffixes. It ignores other strings, nested names, arbitrary binary data and hardware identifiers. An invalid or duplicate name alone leaves valid radio limits usable.

In status, `model` retains the original discovery text. `display_model` and `model_source` describe the operator-facing label. Existing discovery text (`reported`) takes precedence. When absent, a current Join name (`join_apdb`) or fresh discovery report (`discovery_apdb`) can supply it. A matching discovery profile (`inferred_discovery`) is a fallback. An unresolved conflict gives `conflict` and no new label. Missing evidence gives `unknown`. Check `model_conflict` and `invalid_model_name` for disagreements and rejected names. A new Join replaces the preceding report, including an omission. These report names are volatile and never select a driver, change the saved local name or qualify the AP for configuration.

### Ethernet access VLAN preview

The ordinary TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n selection uses subtype 48 for one front jack (one 32-bit value) and subtype 67 for two to four (four 16-bit slots). These are record shapes. A count alone cannot identify the jack order or authorize a write. The [planner](../pipit-ac/src/ethernet.hpp) compares logical values only. It has no wire encoder or sender.

| Exact FIT image | R5010 path to check | Current limit |
| --- | --- | --- |
| TL-XAP3000GI-PoE V1.0 1.0.13 Build 20211209 Rel.59759 | 48 | One declared port. Jack mapping, roles and readback unverified. |
| TL-XAP3000GI-PoE 易展版 V2.0 1.0.3 Build 20230209 Rel.37843 | 48 | Same declared count. Requires independent evidence for this build. |
| TL-AP306I-PoE V3.0 1.0.6 Build 20200813 Rel.54798 | 67 | Two declared ports. The normal switch path can skip programming when the AC advertises IPTV. Mapping, unused slots, clearing and readback also remain unverified. |

On AP306I the planner checks bit 23 of the first word of outer element 50 in Pipit's generated **Join Response**. The current Legacy response sets it. A missing or ambiguous value also blocks review. Toggling a bit in the AP's **Join Request** cannot change this decision. The test leaves the response template unchanged. No related build inherits a layout.

Each draft targets one AP. A current adopted session, consistent direct Join count, exact profile, independently verified mapping and complete observations are required together. The baseline belongs to the same controller instance, AP, session and build. A new Join or descriptor change retires it. Pipit limits its age to 30 seconds of monotonic time as a local preview policy. Each mapped slot must have a known mode and, for an access binding, a valid VLAN ID. Every other slot needs explicit evidence that it can be preserved. No slot is filled by guessing a value. Default LAN requires independent clearing support when removing an access binding. There is no verified physical baseline source yet.

## Wire behavior

| Vendor elements | Meaning | Handling |
| --- | --- | --- |
| 1 → 19 | Station authentication management exchange | Return the supplied opaque data. Does not establish a station binding. |
| 2 → 4 | Association or reassociation | Decode identity and optional measurement. Preserve AP data byte for byte. |
| 3 | Departure | Match AP, radio, slot and client before marking a departure. |
| 9, 99 | WLAN security | Encode PSK settings and client limit. Mixed mode requires type 99 and AES. |
| 31 | Station list | Add observations without replacing a newer join on another endpoint. |
| 38 | Stock message switches | [Opt-in AP306I reporting](#legacy-association-reporting) in the Configuration Status Response. Separate static evidence on AP1200GI V3 shows it can [add a FIT bit](roaming.md#can-r5010-keep-a-fresh-report-from-restarting-btm) from saved AC capabilities. |
| 56, 57 | LED report and command | Distinguish observed state from a requested default. |
| 77 | Address list | Decode all IPv4 and IPv6 records after validating the full list. |
| 81 | AP database report | Registered in all seven AP and both AC images. Decode [reported capabilities](compatibility.md#ap-database-evidence) during discovery and join. Synthetic tests only. |
| 82 | Station statistics | Decode RSSI, negotiated rate, retry, loss, throughput and traffic deltas. |
| 84 | AP statistics | Read interval counters and per-radio and per-WLAN measurements from events and echoes. |
| 85 | Stock statistics control | The [AP1200GI report path](roaming.md#fresh-report-handling-on-both-radios) checks the third switch. No independent confirmation of radio state. |
| 87 | Stock roaming settings | [R5010 offline decoder and per-BSS simulation](roaming.md#wired-xap-configuration-path). R5010 [updates trigger masks](roaming.md#can-r5010-clear-the-trigger-masks) by OR. AP1200GI V3 copies offsets 3 and 10 separately to its radios without returning effective values. [Preservation and readback limits](roaming.md#can-a-switch-change-be-reversed) block live configuration. |
| 88 | Station roaming trigger | Summarize AP event rows and neighbor counts without associating clients. |
| 89 | AC candidate selection | [Offline inspection](roaming.md#inspect-a-stock-candidate-list) and synthetic wired BTM rehearsals for [XAP](roaming.md#rehearse-a-btm-request) and [AP1200GI V3](roaming.md#rehearse-an-ap1200gi-request). No encoder or result reply. |
| 93 | RRM neighbor measurements | Summarize AP event rows and RSSI samples separately. |
| 118 | Private configuration | Send a compressed wireless section for modern profiles. |
| 138 → 139 | Extended association | Reply to single-link requests. Observe multi-link requests separately. |

Legacy type 2 starts with radio and slot bytes followed by a six-byte MAC. The optional signed 32-bit measurement precedes a 32-bit length and opaque data. The decoder requires exactly one length layout to match. Preserving the returned bytes matters because AP firmware can use the first halfword as the management subtype.

Type 138 has a 17-byte prefix containing the same identity, a measurement, a reassociation flag and a nested data length. Request subelement 0 maps to result subelement 1. Malformed requests receive no station success element. The generic event acknowledgement can still be sent. Managed mode returns success for understood single-link station requests. This is not a full authorization policy.

### Legacy association reporting

On TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n, the Configuration Status Response (6) can include private message switches. The envelope is outer 37 with six zero prefix bytes, then private 38 containing two network-order 32-bit words, mask `0x6f` and value `0x2e`. This is separate from outer 38 (WTP Board Data) in discovery. The Join Response is unchanged.

On the related TL-AP306I-PoE V3.0 **1.0.6 Build 20200813 Rel.54798** the handler merges the selected bits. The value selects association, reassociation, disassociation and deauthentication reports and can make association depend on a controller decision. Applying that driver interpretation to **1.0.9 Build 20200812 Rel.2603** is an inference. No independent effective flag readback or clear operation is available.

Pipit requires an [explicit per-AP selection](openwrt.md#optional-legacy-association-reports), adopted Legacy operation, a fresh [matching discovery](compatibility.md#ap306i-discovery-hint) from the session host and a current Join with a single valid private 81. The latter must report version 1, vendor 0, product `0x2a126218`, hardware 3.0 and one 2.4 GHz radio. Saved display labels never qualify. A replacement Join, conflicting discovery or removal from the list invalidates the previous decision. Repeating a Configuration Status Request under the same selection returns the same switches. Only a matching accepted station event can create a binding.

### Single-link admission

The R5010 controller's station check returns a nonzero result on refusal. Both the regular and extended handlers put that result at offset 8 after the radio, slot and station address. Pipit uses the observed failure value 37 for a denied client, preserves the extended reassociation byte and sends an empty data field. No successful association is recorded for a refusal. An earlier binding stays until a real departure, movement or expiry. The AP's response to a refusal is unverified.

This applies to vendor 2 → 4 and single-link 138 → 139 only. Type 1 authentication and multi-link observations are unchanged. Policy changes and scheduled minute changes mark cached single-link decisions for rechecking. On an exact retry the controller recomputes the response in wire order. A refusal adds to the session counter on the original decision or on a transition from approval to refusal. An unchanged retransmission does not add another refusal.

For each cached request Pipit remembers which single-link approvals have already been processed. Rechecking does not replay those joins, departures or measurements. A previously refused element can contribute one newly permitted join if the client has no newer active generation. The original ten-second monotonic expiry still applies. After eviction, expiry or session replacement the controller cannot identify an old request by this cache. The generic Delete Station descriptor alone does not establish how a managed AP would process a forced disconnect.

### Modern radio fields

The XAP3000GI V1 wireless editor and type 118 template agree on the AP document representation. The stock controller's radio database uses different numbers. Pipit accepts named configuration values and serializes decimal strings in each radio entry.

| Field | 2.4 GHz | 5 GHz |
| --- | --- | --- |
| mode | b=0, g=1, bg=2, n=3, bgn=4, bgnax=9 | a=5, n=6, an=7, anac=8, anacax=10 |
| bandwidth | auto=0, 20=1, 40=2 | auto=0, 20=1, 40=2, 80=3, 160=5 |
| power | 1–10 | 1–10 |

Power is a relative level. Element 81 power ranges are separate read-only values. The template retains its original defaults when an override is absent. These mappings are experimental across hardware revisions.

### Multi-link association requests

In the 7AP5100HI V1 writer, local event 2 maps to vendor element 138. Nested type 1 carries a six-byte multi-link device (MLD) address, one byte of link count and 12 bytes per link. Each link contains the radio ID, WLAN ID, six-byte peer address and signed big-endian 32-bit RSSI. Keep the station address from the outer request separate from the MLD and peer addresses. Raw IDs do not establish band or SSID membership.

The R5010 controller builds a zero-length type 2 result inside 139 for a type 1 request. The AP checks for that specific result before forwarding acceptance locally. Pipit sends only the generic event acknowledgement for these requests. It never substitutes a single-link success. Provisioning and authorization need separate verification.

Pipit accepts one complete type 1 record with 1–8 links, distinct radio IDs and distinct unicast peer addresses. Unknown or combined subelements are rejected. A new request replaces the previous snapshot for that MLD on the same AP. Status exposes at most 64 devices per session for 120 seconds under `devices[].multi_link_requests`. A fresh join or provisioning cycle clears the window. A departure does not erase the request history. This history cannot confirm a connection or change DHCP ownership.

The one-byte global MLO switch (182) and per-service extension (192) have different scopes. The R5010 service path emits 192 with an eight-byte extension containing an option with ID 3. The global switch alone cannot describe the WLAN pair. Pipit sends neither setting.

### Radio and station statistics

**Outer element 51.** The TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n station RSSI parser reads a radio byte, a big-endian 32-bit count and seven bytes per station (six address bytes and signed RSSI). Its event handler updates RSSI. This format contains no WLAN ID. Keep it separate from vendor subtype 51 and the station information list in outer 52.

Pipit accepts this observation in a type 9 event after managed provisioning. It requires exact lengths, radio IDs 1–31, distinct radios, at most 1,000 distinct unicast stations across the event and RSSI from −127 to −1 dBm. An ambiguous or malformed list discards the event's entire set of radio lists. The generic event reply is unchanged. A missing row in a nonempty list cannot establish departure. An explicit empty list removes only signal observations on that AP and radio. See [station ownership](architecture.md#station-ownership).

On that R5010 build the update path looks up an existing station, accepts −95 through −1 dBm and updates its signal and activity timestamp. Pipit uses that range for continuity only on the [exact Legacy panel profile](#legacy-association-reporting). An AP can still send a type 2 association after a fresh Join without a reporting request. In that case only a [single confirmed managed WLAN](architecture.md#station-ownership) qualifies. Pipit keeps its own 120-second inactivity limit. The controller firmware evidence supplies neither a reporting interval nor proof that a particular AP delivered a report.

Type 84 uses a packed 42-byte header, followed by 32 bytes per radio and 28 per WLAN. This layout was cross-checked against the 7AP writer and R5010 controller reader. At offsets 0, 1 and 2 are the radio, WLAN and CPU counts. Multi-byte fields are big-endian. Association success, failure, authentication failure and DHCP failure increments start at offsets 14, 18, 22 and 30.

Both records start with radio ID followed by channel or WLAN ID. Byte 9 of a radio is load. Bytes 8–9 of a WLAN are client count. Retry and loss percentages occupy bytes 10–11 and upstream and downstream rates in Kbps start at 12 and 16. Ignore the WLAN BSSID. Reject incorrect lengths, duplicate record IDs and counts over 8 radios, 64 WLANs or 8 CPUs. Out-of-range percentages are unknown. Keep only the last accepted full sample in the session and omit it from status after 120 seconds. AP history retains separate rate sums. The reconciliation table compares numeric IDs with configured slots for inspection only. A missing report never proves removal. Measurements never establish ownership, configuration success or a slot mapping.

Type 82 uses a four-byte count followed by 38-byte records. The final two counters are reported increments. Pipit does not accumulate totals or infer reporting frequency.

### Neighbor telemetry

The [stock decision path](roaming.md#how-the-stock-controller-chooses-neighbors) distinguishes two incoming reports and an outbound candidate list. Multi-byte integers are big-endian. Each live report must be the complete inner TLV in outer element 37 of a WTP Event Request (full type 9), with vendor value `0x12345678` and zero reserved word. Echoes, other reserved values and incoming 89 contribute only to envelope inventory when well framed.

| Element | Body header | Repeated records |
| --- | --- | --- |
| 88 | Radio byte, load percentage, signed noise floor, 32-bit station count up to 200 | Each station has six address bytes, WLAN ID, signed RSSI, band mode and one-byte count up to 12. Each nine-byte observation has six BSSID bytes followed by unsigned RCPI, RSNI and channel bytes. The [offline row method](roaming.md#element-88-signal-arithmetic) uses [AP-prepared order](roaming.md#how-wired-xaps-prepare-element-88) and keeps neighbor arithmetic separate from station RSSI. |
| 93 | Radio byte up to 31, neighbor type byte, 16-bit neighbor count up to 32 | Each neighbor has six address bytes, an operation byte and a one-byte sample count. Each sample has two uninterpreted bytes and signed RSSI. |
| 89, offline only | Current AP index, radio ID, 32-bit station count and 32-bit AP union count, each 1–128 in the supported layout | Six bytes per AP precede the station records. Each station has six address bytes, a 16-byte AP membership bitmap and one byte counting 1–6 radio entries. Each entry has a zero-based AP index, radio ID, WLAN ID, six BSSID bytes and channel. Bitmap bits are least significant first within each byte. The current AP and all selected APs must be present. |

A decoder checks every nested length and the final offset before replacing a sample. A rejected body increments the session rejection count. Other valid elements in the event remain independent. The generic event reply is unchanged. Limits on the underlying CAPWAP message and fragment assembly still apply.

For 88, the header radio (byte 0) and the station WLAN (byte 6 within that row) use the same IDs as the single-link association request. Resolve the pair directly against enabled slots after AP targeting, profile relocation and scheduling. Never apply the zero-based type 118 index or infer a band from the row. A zero, out-of-range or inactive slot and a zero or group station address are unknown.

The [source counts](roaming.md#local-source-check-for-element-88) use the pre-event client map. A lookup requires the same live, configured, non-Probe owner, active service and confirmed client as `associations()`. Only slot names for referenced APs are cached during parsing. The sample stores two counts and derives the unknown count from the total. No client list is copied and no station or neighbor addresses enter the summary. The existing exact-request retry cache covers up to eight requests for ten seconds. Beyond that cache an identical event can be a new observation.

Status retains the latest 88 per radio and the latest 93 per radio and neighbor type, at most eight keys for each element per session. A ninth distinct key evicts the oldest of that element. Only online samples aged 0–119 seconds appear. A fresh join or provisioning cycle clears the summaries. Reports during pending provisioning and cached retries do not refresh them. They have no persistent history, station ownership or command effects. The RSSI range is null when there are no stations (88) or no samples (93). Load above 100 is null.

## Radio operational state

The XAP3000GI V2 firmware assembles outer element 32 in its Change State Event Request. Pipit decodes the three bytes described in [RFC 5415 section 4.6.34](https://www.rfc-editor.org/rfc/rfc5415.html#section-4.6.34) for radio ID, state and cause. Status exposes the most recent report on the current DTLS session as `observed_radios`. Duplicate radio IDs or invalid lengths discard the report while the handshake continues. This observation may predate provisioning. It says nothing about the current channel, security or enabled WLANs.

## Failure boundaries

One incomplete control message per AP can be reassembled out of order, up to 16 KiB for five seconds. An eight-entry reply cache handles exact event retransmissions for ten seconds. A delayed visit to the same slot can remain ambiguous.

Provisioning checks the response kind, sequence and a single well-formed result field. Missing or negative results stop the queue. Four retries at four-second intervals precede timeout. Pipit records the WLAN slots in a provisioning queue before sending it. A later apply deletes remembered slots missing from the desired configuration. An acknowledged deletion removes its slot from the record unless the same queue replaces that slot. Older state files start with an empty record. The record can include writes that never reached the AP. A failed deletion remains eligible for retry and stops the queue. For Modern APs, the controller also remembers whether it has queued the compressed wireless section. It can then send the inherited radio defaults after the last override disappears, including after a restart. Old state files default to false for this flag. Reboot and reset are recorded as sent. Actual restart needs independent confirmation.

A reload validates the new configuration and builds the affected AP queues before changing live settings. It saves profile and managed-configuration changes together before exposing the new settings or sending queued commands. Reload acceptance means the controller loaded the desired configuration. Per-AP `provision_status` records the last WLAN and radio apply result for that session, separately from `apply_status`, which reports the last operation of any kind. Reload retries a failed or timed-out provisioning queue using a full apply. AP acknowledgements still require independent verification on hardware.

The reduced startup sequence omits unrelated portal, IPTV, remote-management and credential writes. A country override still uses template radio parameters. Verify regulatory settings, device acceptance, client connectivity and security negotiation in a lab. Driver analysis suggests some AP paths can defer a join for a controller response. No guarantee is made about when an AP begins forwarding traffic.

## Evidence for planned AP controls

The following observations come from static inspection of the [listed builds](compatibility.md). They guide simulation design. No new AP command is enabled by the lab tools.

* **Mesh.** The R5010 controller maintains a pairing discovery list, timeout handling and explicit pairing actions. XAP handlers distinguish registrar and enrollee outcomes. Model the pairing attempt separately from AP adoption and the later observed backhaul link. A mesh flag or accepted configuration envelope cannot establish either outcome.
* **Roaming.** R5010 separates neighbor selection from control messages. The XAP1807 diagnostics distinguish check intervals, roaming differences and temporary exclusion time. Field units, defaults and client response remain unverified. A normal association change provides a baseline independent of a steering command.
* **Firmware.** R5010 has separate image transfer and completion handling. AP306I and XAP diagnostics compare cumulative file position and image length. Simulate transfer progress, validation and subsequent boot as separate states. A completed transfer alone cannot establish the running version.
* **IPTV.** The AP306I image contains a dedicated IPTV parser. Both XAP3000 builds refer to setting masks, VLAN counts and port assignments. R5010 has distinct template and AP update paths. Treat wired port numbering and multicast forwarding as model-specific. A WLAN VLAN assignment or trunk capability cannot substitute for an IPTV port map.

### P5 message evidence

Static inspection of the R5010 controller links a Configuration Update Request to vendor subtype 80. Its IPTV serializer writes two big-endian 32-bit masks (set and value), a big-endian 16-bit count and that many big-endian 16-bit VLAN entries. The update path obtains the external wired port count from model data and indexes entries by bit position. It populates a VID when both corresponding bits are set. The [lab codec](../tools/lab-sim.js) handles the body only and accepts up to 32 explicitly mapped positions. It tests a canonical zero-filled representation. This does not establish the numbering, clear behavior or multi-VLAN support of a particular AP.

The [roaming evidence matrix](roaming.md) covers the read-only lab decoder and model limits. The R5010 roaming control builder selects subtype 87. Its serializer emits 21 individual octets and a 15-byte tail. The [reviewed XAP readers](roaming.md#control-and-report-readiness) share that split. The AP1200GI reads 20 octets and four words of the same total length. The separate Delete Station serializer writes an ID, a length and address bytes. Neither observation identifies a supported per-client steering or forced disconnect transaction for the managed APs. The Image Data serializer writes a type byte and a byte range. Offset negotiation, model checks and completion still need device evidence.

The Modern template includes radio enable and WLAN bandwidth control fields. XAP diagnostics refer to separate uplink and downlink limits and a limit mode. The lab uses an independent traffic model. Rate units, aggregation scope and safe radio transition ordering remain unverified.
