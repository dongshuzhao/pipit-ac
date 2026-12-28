# Stock multi-AP roaming

Pipit can observe association changes, roaming triggers and radio neighbor measurements. The offline lab tools can inspect stock controller settings, trigger arithmetic and candidate lists. It cannot yet configure or verify 802.11k, 802.11v or 802.11r on an AP. Keep these claims separate for each AP revision, WLAN, band and client.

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
| AP306I V3 | The inspected Legacy registration list did not establish the XAP roaming path. | Unknown. Synthetic Legacy tests exercise the event parser only. No AP306I emission or absence is established. |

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

## How the stock controller chooses neighbors

The R5010 and R488 builds in the [compatibility matrix](compatibility.md) have separate WTP Event listeners for 88 and 93. Both build 89 for the AP. Their serializers, count limits, AP index and bitmap conventions agree for these three layouts. The selection stages below describe R5010 only.

The standard and 易展 XAP3000GI builds and the standard XAP1807GC-PoE/DC have a dedicated 88 writer outside the named registration table, a registered 93 writer and a matching 89 reader. Static inspection cannot establish that a given AP sends reports with Pipit's configuration.

| Element | Direction and purpose | What Pipit can observe |
| --- | --- | --- |
| 88 | AP → AC, roaming trigger on a radio | Load, noise floor, station rows, local source counts, rows with neighbors, observation count and station RSSI range. Each row may have zero neighbors. [Offline arithmetic](#inspect-a-stock-trigger) is available separately. |
| 89 | AC → AP, calculated candidate list | The [offline result reader](#inspect-a-stock-candidate-list) counts explicit radio selections and distinguishes current and other APs. There is no live sender. |
| 93 | AP → AC, radio resource management (RRM) neighbor measurements | Neighbor type code, rows, rows with samples, total samples and sample RSSI range. These are separate from station triggers. |

### Selection stages

1. **Check the source.** The roaming handler looks up the reporting AP and records load and noise. It checks each station against current association state and skips unknown stations and mismatched targets.
2. **Build per-band lists.** The handler can consult stored station neighbors or resolve reported BSSIDs to AP and radio records. It checks how RCPI is represented. Lookups and rate estimates can fail and exclude an entry. A trigger row count cannot predict the size of the result.
3. **Filter and order.** The selector compares candidate signal with the serving signal. It applies different margins across bands. One network mode adds minimum signal and maximum load checks. The comparator uses estimated rates when both are available, signal when neither is available and a signal difference test for mixed availability. Sorting by raw RSSI alone cannot reproduce this behavior.
4. **Check admission.** For eligible stations the selector considers 5 GHz first, then uses remaining capacity for 2.4 GHz. Each station can have up to six selected radios. Configuration can lower that ceiling. A candidate must also pass the target AP, radio, WLAN and station-capacity checks and the stock admission checks.
5. **Build the result.** The AC skips stations with no selection and omits a result with no stations. The message shares one AP list (the AP union) across station rows. It can include additional neighbors beyond the selected radios. The bitmap alone cannot establish a selection.

The 93 listener follows a separate RRM path. It considers radio and AP eligibility and updates neighbor information for channel and power work. Its presence does not establish that the selector used a measurement for any specific station. No verified transaction ID ties 88, 89 and 93 together. Do not correlate them by arrival time alone.

These steps explain the observed control flow. Exact rate estimation, runtime thresholds, mode mapping, tie breaking, AP execution and client response remain unverified. Pipit's [offline scoring exercise](testing.md#roaming) is independent of this algorithm.

### How wired XAPs prepare element 88

**An RCPI of 0 can reach the writer.** On the successful beacon measurement path the AP listener drops a pair only when both RCPI and RSNI are zero. It can keep `(0,255)`, `(255,0)` and `(255,255)`. It can also generate a new `(0,0)` later. The prepared order can change the method the AC applies to every observation in the station row.

These are static findings for the [three reviewed XAP images](compatibility.md#access-points) as wired APs. They concern a particular report path. A Beacon Measurement Report alone cannot establish a Neighbor Report exchange, BTM, FT or a move.

| AP and build | Driver to station event | Station event to wired writer |
| --- | --- | --- |
| XAP3000GI standard V1 · 20211209 | The radio module checks report framing and token, then copies accepted BSSID, RSNI, RCPI and report channel in encounter order. | The successful event listener appends retained entries. The AC reporting branch builds the row described below. |
| XAP3000GI 易展 V2 · 20230209 | The corresponding parser and batch sender have the same field copies and order as V1. | The listener, row preparation, report handoff and 88 writer agree with V1. This comparison covers Ethernet AP mode only. |
| XAP1807GC-PoE/DC V1 · 20211202 | The built-in driver checks report type and mode. It copies both signal bytes in encounter order. A nonzero channel from a nested reported frame can override the report channel. | The separate implementation has the same pair filter, serving synthesis, replacement comparisons and final ordering. The channel supplied to the builder can affect grouping. |

**Handoff.** The driver sends batches of up to four entries with a continuation flag. The receiving event handler compacts each entry to nine bytes without changing the signal pair. It stops at an entirely zero input record. On the eligible station path the registered callbacks forward the batch and append kept entries in delivery order. The pair filter applies here, before the station list is ready for AC reporting. A final batch alone does not guarantee a trigger. Station state and outstanding channel checks can also gate processing. A different notification consumer and a local steering branch that can convert codes in place do not establish a conversion on this reporting path.

The AC reporting branch marks stations ready for collection, up to five rows per radio buffer. Its shared report write and local notification lead to a read of the same buffer. The sender increments radio and WLAN indices and passes the prepared observations through a queued event to the dedicated 88 writer. That writer emits BSSID, RCPI, RSNI and channel in row order without changing the signal codes. The five-row producer bound is distinct from the [200-row decoder bound](protocol.md#neighbor-telemetry).

#### Preparing one station row

1. **Check the list before packing.** The AP checks for the serving BSSID. Its method check uses the [AC voting rules](#element-88-signal-arithmetic) with two differences. It ignores RCPI 0 during the check alone and consults a cached method on disagreement or no votes. Even an observation later overwritten can influence this check. Existing pairs stay unchanged.
2. **Supply the serving entry if absent.** A first successful station read supplies the separate serving RSSI byte after subtracting 95. The producer can append a serving observation using a **second** successful read and the AP channel. The table below uses that second octet `x`. The two reads need not agree.
3. **Pack by BSSID.** A later duplicate overwrites the earlier slot, even if its channel changes groups. For a new BSSID, count entries on the same side of the channel split (`≤14` or `>14`). Below six, append. Otherwise find the first lowest **unsigned** RCPI in that group, excluding the serving BSSID. Replace it for an incoming serving entry or if the incoming **signed** byte is strictly greater than that minimum. Thus a late 255 can lose here even though a retained 255 sorts first within its group.
4. **Order the row.** Swap the serving entry into position one if present. Sort the remainder, or the whole row when absent, with channels above 14 first, then descending **unsigned** RCPI within each group. The pairwise swaps do not guarantee stable ties. Neither RSNI nor the serving RSSI breaks a tie.

| AP method for a generated serving entry | RCPI, low eight bits | RSNI |
| --- | --- | --- |
| 1 (`halfStep`) | `2 × (x + 110)` | 0 for code 0, otherwise 255 |
| 0 (`signedByte`) | `x − 85` | 0 for code 0, 30 for even codes 128–219, otherwise 255 |
| 2 (fallback state) | `x − 85` | 255 |

**Evidence boundary.** The trace starts with report fields accepted by each driver. It cannot establish the client's original measurement, availability, event loss, interleaving, strategy in force or delivery of a particular shared buffer. A wire row cannot recover the prior list, cached method, second read or whether the first entry was generated. No identity or time link to 89 or 93 follows from this trace.

#### Rehearse a synthetic XAP row

Run the host-only diagnostic with one anonymous list in listener order. Each tuple is `[label, channel, RCPI, RSNI]`. Label 0 means the serving BSSID. Use integers 1–32 for other labels, repeating a label for a duplicate. The other fields are octets. Use only invented data.

```sh
printf '%s\n' '{"observations":[[1,36,0,0],[2,36,255,255],[0,1,0,255]]}' | node tools/lab.js roam-prepare
```

Expect one skipped zero pair and two retained entries. The AP method is `signedByte`. The counterfactual `row.acBeforeOrder` applies the AC check to the packed list before the swaps. It gives `signedByte`. The serving entry moves first, so `row.acWireOrder` gives `halfStep`. Neither value establishes usable signal.

If the serving entry is absent after filtering, supply `"servingRead":[channel,secondOctet]` to model a successful second read. The tool leaves the row unresolved if that read is missing or synthesis requires unknown cached state. A reported serving entry needs no read and can still be ordered with `apMethod: null`.

Input is limited to 2,048 bytes and 32 observations by the lab. If a duplicate changes groups and a later append would require a thirteenth slot, the tool reports unsupported input. Exit 0 returns aggregate counts and methods. Exit 2 indicates missing, unsupported or unresolved input. Incorrect arguments return exit 1. The tool cannot reconstruct an AP session or encode a message. For an existing binary report, use the [trigger reader](#inspect-a-stock-trigger) directly.

### Element 88 signal arithmetic

These findings come from static inspection of R5010 V1 build 250528 and R488 V3 build 240311. They apply to the **reported neighbor list** path. Both readers keep the station's signed serving RSSI separate from each neighbor's unsigned RCPI and RSNI bytes. A station without observations may take a stored-data path. The isolated report cannot reconstruct it.

Use the [prepared wire order](#how-wired-xaps-prepare-element-88) even when a serving observation appears first. Applying the AC check to the driver's list can give a different answer.

Both ACs choose **one method per station row**. Start afresh for each row and inspect neighbors in wire order. The row's band mode and the neighbor's channel do not select the method.

| Unsigned RCPI | Method check |
| --- | --- |
| 0–127 | Stop with `halfStep`. |
| 128–219 | Vote `halfStep` only for an even code with unsigned RSNI above 60. Otherwise vote `signedByte`. Stop with `unknown` on the first disagreement between votes. |
| 220–255 | Stop with `signedByte`. |

A decisive code overrides earlier compatible votes. A conflict ends the scan even if a decisive code follows. If the scan reaches the end, use the agreed vote. An empty list has no method. Apply a resolved method to the whole row, including entries beyond the stopping point.

- `halfStep` gives `floor(RCPI / 2) − 110`. The unsigned shift discards the low bit before subtraction.
- `signedByte` interprets the original octet as a signed byte. For example, 200 becomes −56.
- Both builds pass the converted value to rate estimation and store `max(−95, converted − 10)` as the adjusted signal on the candidate path. At −85 the subtraction gives exactly −95. At −84 it gives −94. Serving RSSI receives neither adjustment.

For example, code 128 with RSNI 60 alone gives −128 and then −95. Changing RSNI to 61 gives −46 and then −56. Putting those two observations in one row leaves both unresolved.

**Availability is unknown.** Neither AC method check screens out 0 or 255. Alone, 0 gives −110 then −95 and 255 gives −1 then −11. After an initial code of 127, the same 255 gives 17 then 7. RSNI 255 also participates numerically. These are arithmetic results, including possible unavailable or exceptional codes. Do not label them measured dBm, infer a usable candidate or substitute element 93 RSSI.

#### Signal comparisons by build

R5010 compares the signed adjusted candidate value `A` with the signed serving RSSI `S` after resolving the AP and radio. Let `D` be the unsigned configured roaming difference, `F` the unsigned extra 5-to-2.4 GHz correction, and `s8` the low byte interpreted as signed. The filter accepts equality in the following comparisons.

| Serving → target | R5010 signal condition |
| --- | --- |
| 2.4 → 5 GHz | `A >= S` |
| Same band | `s8(A − D) >= S` |
| 5 → 2.4 GHz | `s8(A − D − F) >= S` |

Network mode code 2 adds a **strict** lower bound on `A` and an inclusive upper bound on target load. The low bit of the target trigger type selects its signed trigger threshold when set. Otherwise the fallback is −75 for 2.4 GHz or −80 for 5 GHz. The image initializes `F` to 5 and the load limits to 70 and 85 respectively. Runtime values and the mode's UI mapping remain unknown.

A separate comparison between two candidates with only one rate available tests whether the signal difference strictly exceeds `D`. A failed rate estimate can already exclude a reported neighbor before sorting.

R488 builds the same adjusted byte but calls a different selector from the 88 handler. Its main pass orders by estimated rate, then band and adjusted signal. It checks load and an inclusive signal floor (−85 on 2.4 GHz or −87 on 5 GHz with the low trigger bit set, otherwise −75). For current estimate `R` (low 16 bits), the candidate rate must meet both `R + floor(R / 5)` and `R + 20` in the selector's units. A separate fallback checks weak serving signal if the main pass selects nothing.

R488 also contains a band-margin filter similar to R5010's. The traced 88 call path bypasses it. The trigger alone cannot establish the current estimate, fallback state or final list.

### Inspect a stock trigger

Use one private, already isolated **inbound** binary inner TLV. Specify the known destination controller. The shared layout cannot identify it. Run only the applicable command, or use `node tests/lab.js` for synthetic coverage.

```sh
node tools/lab.js roam-trigger r5010 < inner.tlv
node tools/lab.js roam-trigger r488 < inner.tlv
```

The input starts with big-endian subtype 88 and a 16-bit body length. The [record layout](protocol.md#neighbor-telemetry) allows 200 rows with 12 observations each. The tool reads at most 23,612 bytes including one overflow byte. It requires exactly one complete TLV. A missing input or unsupported shape returns exit 2 with `missing` or `unsupported`. Incorrect arguments return exit 1. Exit 0 means the layout was decoded.

- `rowMethods` partitions the station rows. `empty` means zero observations. `unknown` means conflicting votes. `unresolved` counts observations in those conflicting rows. The five RCPI counters in `raw` sum to `observations`, including unresolved rows. `rsni255` counts a separate field.
- `servingRssi` covers all station rows, even empty ones. `arithmetic` gives converted and adjusted ranges only for rows with a method. A range without input is null. With no resolved observations the entire arithmetic block is null.
- R5010 `unpenalizedVsServing` counts adjusted values below, equal to or above their own row's serving value before any band penalty. R488 leaves this null. Neither profile applies AP or client lookups, validates addresses, supplies missing settings or assumes a band from the channel. The summary counts reported observations, including repeats and entries the stock AC might skip.
- `margin`, `selection`, `advertisement`, `action` and `outcome` stay null. Only aggregates leave the tool. Keep raw inputs private. Live telemetry, admission, planning and AP commands are unchanged.

### Inspect AP reports

Open **Access points → Details → Radio observations** on a connected AP. The tab shows the fresh samples available when you open the dialog. Reopen it for a new snapshot. The tables show separate station and RRM ranges. RSSI and noise are signed wire values, including any device-specific sentinel values. The type code has no assigned band or channel meaning in Pipit. A zero count comes from a complete report. A missing table, null range or expired sample cannot establish that there are no neighbors.

The same aggregates appear under `devices[].neighbor_reports` in local status and `devices[].neighborReports` in the sanitized lab snapshot. Each sample has an element number, local radio ID and age in seconds. See the [record layout and retention limits](protocol.md#neighbor-telemetry). The controller does not request reports, identify nearby APs in the summary, feed these values into the planner, change admission or issue steering commands.

### Local source check for element 88

Pipit compares each station row with the [confirmed associations](architecture.md#station-ownership) it had just before processing the complete event. The R5010 handler compares the reporting AP, the radio ID in the trigger header and the WLAN ID in the station row. Pipit uses those IDs directly with its own effective WLAN slots. An SSID, band or neighbor address cannot substitute for a slot.

| Status and snapshot field | Radio observations | What Pipit knew at receipt |
| --- | --- | --- |
| `source_match` | AP and slot match | The station had a confirmed binding to the reporting AP, radio and WLAN slot. |
| `source_elsewhere` | Different AP or slot | The reported slot was active on the reporting AP, but the confirmed binding was on another AP or another active slot, including another radio. |
| `source_unknown` | Unknown | The reported slot could not be mapped or the station lacked a qualifying binding. Examples include Probe, sample-only observations, departures still displayed during the grace period and inactive WLANs. |

These counts sum to `station_rows`. Each row counts once, including repeated rows and rows without neighbors. An empty report gives three zeros. Missing or inconsistent counts, including status from an older build, appear as dashes in LuCI and nulls in a sanitized snapshot.

For example, after a client moves from wired AP A to B, a delayed trigger from A can count the row as elsewhere. A later return to A does not change that sample. A join or departure in the same event takes effect after the comparison, regardless of element order. Cached retries retain the original evidence even when admission rules change. A new report uses the bindings available at its own receipt.

This diagnostic cannot establish what the stock AC would have admitted, whether it selected a neighbor or whether a k/v/r exchange succeeded. It has no effect on ownership, replies, admission or channel planning. Evaluate elements 89 and 93 independently.

### Inspect a stock candidate list

Use one private, already isolated binary inner TLV from a known **outbound** R5010 or R488 context. Specify the source explicitly. The shared layout cannot identify or authenticate the controller. Run only the command for the known source. Without that material use `node tests/lab.js` for a synthetic example. The tool cannot recover a result from an encrypted capture.

```sh
node tools/lab.js roam-result r5010 < inner.tlv
node tools/lab.js roam-result r488 < inner.tlv
```

The input starts with big-endian subtype 89 and a 16-bit body length. The command reads at most 11,407 bytes including one byte for overflow detection. It accepts the reviewed populated layout with the current AP first, unique unicast AP addresses, unicast station addresses and BSSIDs, valid union references and an exact length. Counts outside the supported range, malformed bitmaps, other layouts and trailing data return `unsupported`. Empty input returns `missing`. Both use exit 2. A supported record returns `decoded` and exit 0. An empty or absent record is never interpreted as a decision to stay.

- `unionSize` includes the current AP and can include APs with no selection. `stationRows` counts records in this message, without deduplication across rows or packets.
- `selectedRadios` counts explicit radio entries. `otherApRadios` counts those referencing an AP other than the current one. Two radios can point to the same AP.
- `rowsWithOtherAp` counts rows with any such alternative. `rowsWithMultipleAps` requires more than one distinct AP in the explicit selection. A bitmap bit by itself contributes to neither.
- Only aggregate counts leave the reader. `advertisement`, `action` and `outcome` remain null. Decoding a list cannot prove delivery, AP acceptance, an 802.11k report, BTM, FT, a roam or service continuity.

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
3. **Read-only neighbor telemetry.** The controller summarizes AP measurements. The lab rehearses XAP row preparation on anonymous inputs. The offline readers inspect trigger arithmetic and count stock AC selections independently. Test each direction separately before comparing them with radio evidence.
4. **P9.3, independent validation.** With separate authorization, compare a wired two-AP baseline and one stock setting change at a time. Record revision, band, security mode and client support. Correlate radio exchanges, controller observations and service gaps locally. Repeat for standard and 易展 editions before considering shared behavior.
5. **Later controls.** Require verified capability sources, field semantics, AP acceptance, observable effects and rollback per driver and build. Treat FT provisioning as a separate compatibility question. Leave forced removal, steering and mesh controls off.
