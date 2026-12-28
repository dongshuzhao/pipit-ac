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

## Roadmap

1. **P9.1, offline control evidence.** Decode the reviewed layout, compare registrations and keep station movement independent. Covered by synthetic tests.
2. **P9.2, passive radio evidence.** Add bounded offline management-frame summaries for k, v and r. Test malformed, protected and incomplete exchanges, retries and missing channels. Report aggregate counts without addresses, mobility domain IDs, SSIDs or key material.
3. **P9.3, independent validation.** With separate authorization, compare a wired two-AP baseline and one stock setting change at a time. Record revision, band, security mode and client support. Correlate radio exchanges, controller observations and service gaps locally. Repeat for standard and 易展 editions before considering shared behavior.
4. **Later controls.** Require verified capability sources, field semantics, AP acceptance, observable effects and rollback per driver and build. Treat FT provisioning as a separate compatibility question. Leave forced removal, steering and mesh controls off.
