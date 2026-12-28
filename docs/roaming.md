# Stock multi-AP roaming

Pipit can observe changes of association and inspect a stock controller's roaming settings offline. It cannot yet configure or verify 802.11k, 802.11v or 802.11r on an AP. Keep these claims separate for each AP revision, WLAN, band and client.

## Evidence matrix

This is a summary of static firmware inspection, the stock Smart Roaming page and the [Pipit protocol inventory](elements.csv). The last two columns describe evidence still needed. None of the listed radio exchanges or outcomes has been verified with Pipit.

| Mechanism | Stock evidence | Advertisement or action to look for | What would establish the outcome |
| --- | --- | --- | --- |
| 802.11k Neighbor Report | Separate k switch. XAP neighbor request handling and response routines. Beacon measurement requests also exist. | Check the specific Neighbor Report capability and a matching Neighbor Report request and response. A generic radio measurement capability or beacon report is insufficient. | Match the response to the request and check candidate entries separately. A response with no candidates does not demonstrate useful neighbor selection. A client can stay on the same AP. |
| 802.11v BSS Transition Management (BTM) | Separate v switch. XAP BTM request and response handling. Diagnostics distinguish clients without v from weak-client removal. | Check BSS Transition capability and distinguish query, request and matching response, including rejection. | Record acceptance separately from subsequent association at the proposed target and recovery of client traffic. A forced disconnect or later move alone cannot establish BTM. |
| 802.11r Fast Transition (FT) | Separate r switch. XAP setup routines. The stock UI has a model-exclusion check. | Check Mobility Domain and FT authentication suite advertisements across both APs. Look for FT authentication or over-the-DS FT exchange and the corresponding reassociation. | Verify successful FT reassociation on the target and measure independent service continuity. A shared SSID, short outage or ordinary reassociation is insufficient. |

Use the [E22 movement baseline](testing.md#e22--roaming-baseline) for AP and band changes. A mesh link describes backhaul. 易展 pairing and its automatic roaming setting do not establish client k/v/r behavior. A mirrored Ethernet CAPWAP capture can show transport activity but cannot supply over-the-air management frames. Missing, protected, off-channel or truncated evidence leaves the result unknown.

## Firmware comparison

Scope is limited to the [listed firmware revisions](compatibility.md). An exported handler or diagnostic is a clue to a code path. Registration does not establish direction, successful negotiation or a particular action on the radio.

| Build | Evidence | Limit |
| --- | --- | --- |
| R488 and R5010 stock controllers | Both registries include roaming control, trigger and result (87–89), NDP and RRM neighbor data (92–93) and silence parameters (157). R5010 separates neighbor selection from control. | The 36-byte layout below is checked only for R5010. A result or neighbor list does not identify a BTM exchange or k report. |
| R488 compared with R5010 | Station roaming report and trigger control (123–124) and enhanced AP neighbor control and list (135–136) appear in the R488 inventory. | These entries were absent from the examined R5010 table. Do not substitute one generation's registry for another. |
| XAP3000GI V1 standard and V2 易展版 | Both register 87, 89, 92 and 93. Both have neighbor request/response, beacon request, BTM request/response and 11r setup paths. Both declare mesh. | Only V2 among this pair registers scan start (155) and roaming silence (157). Revision and firmware also differ, so the edition alone cannot explain this. |
| XAP1807GC-PoE/DC V1 standard | Same four common registrations and k/v/r routine families. Diagnostics distinguish each band's trigger and removal fields. | No 155 or 157 in this table. This does not rule out AP-local behavior. |
| 7AP5100HI V1 易展版 | Existing analysis confirms 155 and 157. | Scan and silence support cannot establish k/v/r or multi-link FT. No verified per-feature report here. |
| AP306I V3 | The inspected Legacy registration list did not establish the XAP roaming path. | Unknown. Do not apply the XAP decoder or assume a negative capability. |

[Element 81](protocol.md#ap-capability-reports) reports selected device and radio properties. Pipit has no verified k/v/r support fields in that report. Model icons, mesh flags, WPA3 support and PHY generation are unsuitable substitutes. A stock check for models excluded from 11r does not provide Pipit with a positive support list.

The stock 智能漫游 page separates three feature switches, per-band RSSI and percentage criteria, removal thresholds, timing and probe reporting. The survey could not confirm active switch states or criterion precedence. The stock explanation conditions forced removal on both a roaming condition and a low signal or rate. Keep this distinct from Pipit's existing WLAN thresholds. RF tuning is separate.

## Read-only control decoder

Use an already isolated **binary inner TLV** from a known R5010 roaming control context. The command reads at most 41 bytes from standard input. It never contacts an AP. Run the synthetic lab suite if no such record is available.

```sh
node tests/lab.js
node tools/lab.js roam-control r5010 < inner.tlv
```

The lab input contract is one big-endian subtype 87 and length 36 followed by exactly 36 body bytes. A length and type match cannot authenticate the source. No outer element 37, capture, encryption layer, headerless body, multiple records or other controller variant is supported. The CLI returns exit 2 with `missing` for empty input or `unsupported` for a shape mismatch. Incorrect arguments return exit 1. Exit 0 means the layout was decoded.

R5010's serializer writes 21 individual bytes then copies a 15-byte block. Its diagnostic formatter confirms field order and signed RSSI loads. Offsets below start at the body. Numeric ranges are display filters from the surveyed UI, not protocol validation rules or recommended defaults.

| Body offsets | Summary |
| --- | --- |
| 0–2 | k, v and r switch codes. Only 0 and 1 are retained. Polarity is unverified. |
| 3–9 and 10–16 | 2.4 and 5 GHz respectively. Omit trigger type, then read signed trigger RSSI, removal switch code, signed removal RSSI, trigger rate, removal switch code and removal rate. Keep −95 to −60 dBm, 1–40% trigger and 1–20% removal. |
| 17–19 | Check interval (1–10 seconds), signal difference (5–15 dB), exclusion (0–10 seconds). |
| 20–35 | Omit strategy and the opaque tail. No mapping to the separate probe reporting controls is assumed. |

Out-of-range fields become null. Disabled settings can retain values. `advertisement`, `action` and `outcome` stay null even for a complete control. There is no encoder or live apply path. Keep original inputs private.

The [snapshot tool](testing.md#e21--mesh-inventory) also summarizes incoming vendor envelope counts for 87–89, 92–93, 123–124, 135–136 and 155–157 (including scan report 156). These are session observations from events and echoes, not outbound control bodies. Missing or invalid counts are null. A nonzero count cannot establish a decoded payload, feature support or a successful move.

## Passive management-frame analyzer

Use a private, already collected management-frame capture from an isolated wired AP trial. The tool cannot identify an installation, vendor, model, SSID, wired uplink or capture channel coverage. Scope the input locally to the intended APs and client before interpreting aggregate counts. Standard and 易展 APs are both in scope when connected by Ethernet. Mesh operation remains deferred.

```sh
node tools/lab.js roam-air "$PRIVATE_PCAP"
```

The separate `pcap` command still expects Ethernet. Neither Ethernet CAPWAP nor its DTLS records substitute for radio frames. The reader accepts classic pcap 2.4, either byte order and microsecond or nanosecond timestamps. Use link type 105 (raw 802.11 without FCS) or 127 (radiotap v0). Radiotap support covers one presence word through VHT except bit 18. Frames marked bad are skipped. A declared FCS requires Node's CRC32 function and a valid checksum. Extended radiotap formats are unsupported. Unreadable files, invalid containers, pcapng, unsupported link types and file or record limit violations return exit 2 with a generic status. No frame data or file names are printed.

### Reading the counters

All values are observations in one input, never unique AP or client counts. Zero means no qualifying observation. Missing, protected or off-channel traffic can hide an entire exchange. Service continuity always remains null. The analyzer does not authenticate messages, extract keys, transmit traffic or infer a controller command from a management frame.

| Group | Advertisements in beacons or probe responses | Actions and supported outcomes |
| --- | --- | --- |
| `neighborReport` | Specific Neighbor Report bit in the RRM Enabled Capabilities element | Separate requests and responses. Only matched responses contribute to `empty` or `withCandidates`. Candidate presence says nothing about a client move. |
| `btm` | BSS Transition bit in Extended Capabilities | Queries, requests and response statuses are counted independently. `accepted` and `rejected` require matching requests. `targetReassociations` additionally requires the client to name the old AP in a reassociation request to the accepted target and a successful response from that target. This does not establish causation or traffic recovery. |
| `ft` | Mobility Domain and an FT AKM in the same frame. Separate counts show either alone. | FT authentication and over-the-DS actions are separate. An accepted exchange needs matching single FT AKM, mobility domain and structurally present FT elements. `successful` requires these again in a matched target reassociation and success response. Over-the-DS also checks the original AP. Explicit failure statuses are counted separately at exchange and reassociation stages. |

The top-level `reassociations` counts successful matched reassociations including ordinary ones. A client moving between two BSSIDs does not demonstrate FT. Outstanding requests and accepted exchanges without a subsequent observed outcome stay unresolved. An unsupported layout or missing evidence can prevent a match even when a real handoff succeeded.

### Capture frequency evidence

`channelEvidence` summarizes radiotap Channel metadata. It exports no frequencies, addresses or per-device histories. `withFrequency` and `withoutFrequency` count frames passed to the 802.11 parser, including unrelated traffic. The pair counters apply only after a request and response pass the identity and timing checks, before any further FT validation.

| Counter | Meaning |
| --- | --- |
| `consistentPairs` | Both halves of the same BSSID dialog have equal nonzero capture frequencies. |
| `unknownPairs` | At least one frequency is absent or zero. This includes raw 802.11. Other matching rules still apply. |
| `conflictingPairs` | Two known capture frequencies disagree. The analyzer consumes the pending request, increments `ambiguous` and leaves the outcome unresolved. |

An observed response can still contribute to frame counts such as `observedRejects` without establishing a matched rejection. The check applies separately to Neighbor Report, BTM, FT authentication, FT over the DS and reassociation. For example, the source AP can carry BTM and FT over the DS on one channel before the target AP answers a reassociation on another. The return move can use FT authentication on the original AP. Replaying these same identities in one capture cannot establish another round trip.

A disagreement alone cannot explain a channel change or an error in capture metadata. Equal frequencies cannot establish continuous monitoring. `continuousVisibility` remains null, even if every pair agrees. Record coverage and missing intervals independently.

### Correlation limits

- Match by direction, client, BSSID, action family and dialog token where present. FT over the DS also checks the embedded station and target. Use at most three seconds per request/response or FT follow-up and five seconds from BTM acceptance to the target request. These are conservative lab choices.
- Ignore retry-marked frames. Keep one pending request per client and exchange family. Retire the matching identity for the capture after first use, including orphan responses. Repeated tokens for the same pair or repeated tokenless exchanges for the same pair and path can therefore undercount. Use short independent trials. Ambiguous reuse cannot prove a second outcome.
- A time reversal, truncation, malformed frame, protected management frame or unsupported frame layout breaks pending correlations across the capture. Other traffic may also interrupt a chain. No cross-file matching. Inspect the quality counters before comparing results. The reader cannot detect all losses or channel gaps.
- Limit input to 16 MiB, 100,000 records and 8,192 bytes per analyzed 802.11 frame. At most 4,096 tracking entries hold transient matching information. If `trackingLimited` becomes true, all further matching stops. Frame counts continue. Keep raw input private and share only the aggregate JSON.

## Roadmap

1. **P9.1, offline control evidence.** Decode the reviewed layout, compare registrations and keep station movement independent. Covered by synthetic tests.
2. **P9.2, passive radio evidence.** The host reader and synthetic fixtures cover the three mechanisms. Channel coverage and client traffic still require independent evidence.
3. **P9.3, independent validation.** With separate authorization, compare a wired two-AP baseline and one stock setting change at a time. Record revision, band, security mode and client support. Correlate radio exchanges, controller observations and service gaps locally. Repeat for standard and 易展 editions before considering shared behavior.
4. **Later controls.** Require verified capability sources, field semantics, AP acceptance, observable effects and rollback per driver and build. Treat FT provisioning as a separate compatibility question. Leave forced removal, steering and mesh controls off.
