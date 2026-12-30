# Stock multi-AP roaming

Pipit can observe association changes, roaming triggers and radio neighbor measurements. The offline lab tools can inspect stock settings, [rehearse per-BSS changes](#rehearse-a-switch-change) and [check an exact synthetic restore](#rehearse-exact-change-and-restore). Pipit still needs end-to-end implementation of 802.11k, 802.11v and 802.11r and [independent hardware evidence](testing.md#wired-roaming-validation) for all three. Keep these claims separate for each AP revision, WLAN, band and client.

Run the [multi-client simulation](testing.md#multi-client-wired-roaming) to compare overlapping BTM decisions with the controller's actual association history. A proposal or acceptance alone leaves AP ownership and load counts unchanged.

## Evidence matrix

This is a summary of static firmware inspection, the stock Smart Roaming page and the [Pipit protocol inventory](elements.csv). The last two columns describe evidence still needed. None of the listed radio exchanges or outcomes has been verified with Pipit.

| Mechanism | Stock evidence | Advertisement or action to look for | What would establish the outcome |
| --- | --- | --- | --- |
| 802.11k Neighbor Report | Separate k switch. The [named XAP path](#how-a-wired-xap-answers-a-neighbor-request) can select five entries from an AP-local inventory. [Omitted and empty names](#omitted-and-empty-ssid-elements) can reach a different source. | Check the specific Neighbor Report capability and a matched request and response. A beacon measurement or an AC steering result is insufficient. | Verify a usable entry for the second AP. Another BSSID can belong to the same AP. The client can stay on the first AP. |
| 802.11v BSS Transition Management (BTM) | The [wired XAPs](#how-a-wired-xap-initiates-btm) can [retry after refusal](#what-ends-an-ac-request-after-refusal). On [AP1200GI V3](#btm-on-ap1200gi-v3) the ordinary action handler ignores the response and a separate countdown can reach a removal check. | Check BSS Transition capability and distinguish query, request and matching response, including rejection. | Record acceptance separately from subsequent association at the proposed target and recovery of client traffic. A forced disconnect or later move alone cannot establish BTM. |
| 802.11r Fast Transition (FT) | Separate r switch. The [XAP setup paths](#per-bss-setup) include a no-op and a security-dependent setter. R5010 warns about models missing a Join flag. | [Compare both BSSes](#compare-two-wired-bsses) for a common Mobility Domain ID and FT authentication suite. Look for FT authentication or over-the-DS FT exchange and the corresponding reassociation. | Verify successful FT reassociation on the target and measure independent service continuity. A shared SSID, short outage or ordinary reassociation is insufficient. |

Use the [E22 movement baseline](testing.md#e22--roaming-baseline) for AP and band changes. A mesh link describes backhaul. 易展 pairing and its automatic roaming setting do not establish client k/v/r behavior. A mirrored Ethernet CAPWAP capture can show transport activity but cannot supply over-the-air management frames. Missing, protected, off-channel or truncated evidence leaves the result unknown.

## Firmware comparison

Scope is limited to the [listed firmware revisions](compatibility.md). An exported handler or diagnostic is a clue to a code path. Registration does not establish direction, successful negotiation or a particular action on the radio.

| Build | Evidence | Limit |
| --- | --- | --- |
| R488 and R5010 stock controllers | Both registries include roaming control, trigger and result (87–89), NDP and RRM neighbor data (92–93) and silence parameters (157). R5010 separates neighbor selection from control. | The 36-byte layout below is checked only for R5010. A result or neighbor list does not identify a BTM exchange or k report. |
| R488 compared with R5010 | Station roaming report and trigger control (123–124) and enhanced AP neighbor control and list (135–136) appear in the R488 inventory. | These entries were absent from the examined R5010 table. Do not substitute one generation's registry for another. |
| XAP1800GI V1 standard | Registers 87, 89, 92 and 93. The k/v/r setup callbacks, neighbor request, beacon and BTM paths are present. | Static inspection of 1.0.9. No 155 or 157 entry. No radio or 1.0.11 behavior established. |
| AP1200GI V3 | Registers 87, 89, 92 and 93. Its 89 reader and 93 writer use the same record shapes described in [protocol notes](protocol.md#neighbor-telemetry). | Different control layout, 88 preparation and [BTM handling](#btm-on-ap1200gi-v3). No XAP strategy or physical k/v/r support inferred. |
| XAP3000GI V1 standard and V2 易展版 | Both register 87, 89, 92 and 93. Both have neighbor request/response, beacon request, BTM request/response and 11r setup paths. Both declare mesh. | Only V2 among this pair registers scan start (155) and roaming silence (157). Revision and firmware also differ, so the edition alone cannot explain this. |
| XAP1807GC-PoE/DC V1 standard | Same four common registrations and k/v/r routine families. Diagnostics distinguish each band's trigger and removal fields. | No 155 or 157 in this table. This does not rule out AP-local behavior. |
| 7AP5100HI V1 易展版 | Existing analysis confirms 155 and 157. | Scan and silence support cannot establish k/v/r or multi-link FT. No verified per-feature report here. |
| AP306I V3 | The inspected Legacy registration list did not establish the XAP roaming path. | Unknown. Synthetic Legacy tests exercise the event parser only. No AP306I emission or absence is established. |

[Element 81](protocol.md#ap-capability-reports) reports selected device and radio properties. Pipit has no verified k/v/r support fields in that report. Model icons, mesh flags, WPA3 support and PHY generation are unsuitable substitutes. R5010's [11r warning](#join-flags-and-control-delivery) uses a separate Join flag. It cannot establish working FT.

The stock 智能漫游 page separates three feature switches, per-band RSSI and percentage criteria, removal thresholds, timing and probe reporting. The survey could not confirm active switch states or criterion precedence. The stock explanation conditions forced removal on both a roaming condition and a low signal or rate. Keep this distinct from Pipit's existing WLAN thresholds. RF tuning is separate.

## Read-only control decoder

Use an already isolated **binary inner TLV** from a known R5010 roaming control context. The command reads at most 41 bytes from standard input. It never contacts an AP. Run the synthetic lab suite if no such record is available.

```sh
node tests/lab.js
node tools/lab.js roam-control r5010 < inner.tlv
```

The lab input contract is one big-endian subtype 87 and length 36 followed by exactly 36 body bytes. A length and type match cannot authenticate the source. No outer element 37, capture, encryption layer, headerless body, multiple records or other controller variant is supported. The CLI returns exit 2 with `missing` for empty input or `unsupported` for a shape mismatch. Incorrect arguments return exit 1. Exit 0 means the layout was decoded.

R5010's serializer writes 21 individual bytes then copies a 15-byte block. Its diagnostic formatter confirms field order and signed RSSI loads. Offsets below start at the body. Numeric ranges are display filters from the surveyed UI. Protocol validation and defaults remain separate questions.

| Body offsets | Summary |
| --- | --- |
| 0–2 | R5010 k, v and r requests in order. Off is 0 and on is 1. Other values remain unknown. |
| 3–9 and 10–16 | 2.4 and 5 GHz respectively. Only the AP1200GI target reports the trigger masks at 3 and 10. Each band continues with signed trigger RSSI, removal switch code, signed removal RSSI, trigger rate, removal switch code and removal rate. Keep −95 to −60 dBm, 1–40% trigger and 1–20% removal. |
| 17–19 | Check interval (1–10 seconds), signal difference (5–15 dB), exclusion (0–10 seconds). |
| 20 | Omitted by default. With a [reviewed XAP target](#control-and-report-readiness) retain only strategy codes 1 and 2. |
| 21–35 | Omit the opaque tail. No mapping to the separate probe reporting controls is assumed. |

Out-of-range fields become null. Disabled settings can retain values. `advertisement`, `action` and `outcome` stay null even for a complete control. There is no encoder or live apply path. Keep original inputs private.

### Control and report readiness

Use an optional AP build name to compare the same R5010 control with a **specific reader**. Without a name the original control-only summary stays unchanged. These are also the supported target names for `roam-prepare`.

| Target | Static evidence for the supplied build |
| --- | --- |
| `xap1800gi-v1-20211202` | 1.0.9 only. The 1.0.11 [passive observation](reports/tl-xap1800gi-poe.md) does not expose the control. |
| `xap1807gc-v1-20211202` | The settings callback, station eligibility check and reporting branch agree with the XAP1800GI. |
| `xap3000gi-v1-20211209` | The ARM implementation uses the same strategy field, state checks and branch outcomes. |
| `xap3000gi-v2-20230209` | The 易展 build follows the same path in wired AP mode. Edition alone says nothing about runtime state. |
| `ap1200gi-v3-20200812` | The reader consumes 20 octets and four big-endian words. The apply path uses the first 20 octets. `target.requested` carries the [mask and switch comparison](#compare-ap1200gi-trigger-settings) inputs for both radios. No link from byte 20 to an XAP strategy was found. |

```sh
node tools/lab.js roam-control r5010 xap1800gi-v1-20211202 < inner.tlv
```

**From 87 to the XAP settings store.** All four XAP readers consume 21 octets and a 15-byte tail. The apply handler compares the settings and can write the changed record and notify a subscriber. The settings writer and reader map offset 20 to the same strategy property. The notification callback reads that record into runtime state and sets a local AC flag. Changes at offsets 0, 1 and 2 reach per-BSS k, v and r setup callbacks respectively. The code path does not establish which flags took effect on any radio.

**Station checks.** The wired reporting path also needs a station with a radio and the current roaming settings. On these XAP builds the station check has two gates. Both must pass.

1. Station mask bit 0 and a nonzero k code at offset 0, or a separate probe-upload flag.
2. Station mask bit 1 and a nonzero v code at offset 1, or either removal switch set for the station's band (offsets 5 and 8 for 2.4 GHz, 12 and 15 for 5 GHz).

The [station mask](#xap-station-capability-lifetime) belongs to the AP. The station database can copy it from a local association event. A separate successful station capability query can refresh the low bits from the radio. All four XAP diagnostics label bits 0, 1 and 2 as RRM, BTM and MBO. Bit 2 cannot establish FT. This check does not read the r code at offset 2. Neither the raw station mask nor its freshness is established by 81, 87 or 88.

The lab describes these dependencies in `target.stationCheck` for XAP only. `first` gives `rrm_or_probe_upload` or `probe_upload_required`. For each band, `second24` or `second5` gives `switch_set` when a removal switch alone suffices for this second check, `btm_required` when the station bit is needed or `fails_check` when neither path is available. An unrecognized switch code leaves the affected check null. These results assume the supplied settings were applied. They cannot show whether any station passed either check.

**Independent probe setting.** The statistics control (85) has a separate path from its second switch through a settings notification to the probe-upload flag. The AP can also request probe upload when entering Run. A single 87 cannot establish that flag, notification order, collection of probes or any action on a station.

**From the station to 88.** The local AC flag and a separate station check can select the reporting state. On the successful measurement path in that state, the strategy getter reads the same byte at offset 20. These branches assume that state, successful settings propagation and the required measurement processing.

| `target.strategyCode` | `target.ifEligible` | Observed branch |
| --- | --- | --- |
| 1 | `ac_handoff` | Enter the AC report handoff. |
| 2 | `check_bss_state` | With the remote-device flag clear, enter the handoff directly. With it set, inspect the station's observation list. |
| null | null | Different layout or unclassified code. Leave the branch unresolved. |

For code 2 the AP derives the flag from its runtime count of remote devices. A failed BSSID lookup leads to the AC handoff even after a nonlocal match. An empty list or only local matches also leads there. **Only when every lookup succeeds and at least one BSS is nonlocal** does this check return to AP-local processing. Missing lab evidence about a lookup cannot be treated as a failed lookup. No lookup, backhaul state or active selection is simulated.

The handoff sets a per-station readiness marker. A separate timer callback checks station state, readiness, report phase, radio eligibility and space before collecting a row. Collection clears the marker for that row. A control alone cannot establish completion, delivery or controller selection. The lab leaves `target.report` null.

The [snapshot tool](testing.md#e21--mesh-inventory) also summarizes incoming vendor envelope counts for 87–89, 92–93, 123–124, 135–136 and 155–157 (including scan report 156). These are session observations from events and echoes, not outbound control bodies. Missing or invalid counts are null. A nonzero count cannot establish a decoded payload, feature support or a successful move.

## Wired XAP configuration path

These findings come from the supplied binaries and the stock settings page. They describe a conditional path through R5010 and four specific AP builds. R488 remains a separate compatibility reference. Pipit has no live roaming configuration writer. All [stable-release cases](checklist.md#first-stable-release) remain untested.

### Can a switch change be reversed?

**Only in a synthetic copy of a complete record so far.** The inspected stock path provides several different views of roaming settings. None establishes the previous complete control and the effective state of every affected BSS. Keep live changes blocked.

The sender here is **TL-R5010PE-EN V1.0, 1.0.5 Build 250528 Rel.58934n**. The receiver comparison covers only the four [XAP builds above](#control-and-report-readiness), in Ethernet AP mode. R488 and the different AP1200GI layout supply no missing values. This is static evidence. Join flags and [hardware results](testing.md#wired-roaming-validation) are separate.

| Where the previous state exists | What happens to it |
| --- | --- |
| R5010 settings service | The service reads the old roaming section from UCI and computes the requested changes. Its pre-save callback can also switch off a removal option when the corresponding criterion is inactive, even for an otherwise unrelated edit. It commits the section before the roaming callback overlays the recognized edits on the old values and submits the merged logical settings. The callback does not require confirmation from the APs. |
| R5010 controller memory | Startup reads the saved settings and network mode. The normal setter copies the current 34-byte logical configuration, parses the submitted values, compares and replaces the shared configuration before broadcasting. The old copy lasts through the comparison. A later save or a restart can change this baseline. Probe reporting changes have their own statistics path and are excluded from the second comparison for 87. An identical request can skip the broadcast even after incomplete delivery. |
| R5010 element 87 builder | The sender starts a cleared 36-byte body, rereads the shared configuration and fills offsets 0–19. It reads strategy separately for offset 20. The serializer copies the remaining 15 bytes, which this builder leaves untouched after initialization. There is no previous per-AP tail input here. Neither the meaning of the opaque block nor a general rule for replacing it is established. |
| R5010 delivery | The element creator copies the new body. The sender frees the parsed packet after assembly. The send path can copy the assembled request into a queue with retransmission enabled and release the caller’s buffer. That is a retry of the new request. It supplies no previous configuration or independent confirmation of the result. |
| Wired XAP settings | Each receiver reads the local model and compares all 36 bytes. A failed read exits early. On a difference it calls the writer without checking the result. Even equality leads to notification. The enclosing configuration update loop calls the vendor handler, discards its return and frees the payload. A response code cannot certify this write. |
| XAP subscriber and BSSes | The subscriber reads the model again. A read failure can leave the previous cache in place. On success it can replace the cache **before** the [per-BSS callbacks](#per-bss-setup). One BSS can skip or fail while the cached request already matches. Repeating that request need not retry the setter. |

Three details prevent safe reconstruction from a settings summary.

- **Inactive values.** For both bands the controller retains numeric signal and rate fields even when their criterion is inactive. Offsets 3 and 10 carry membership masks with bit 0 for signal and bit 1 for rate. Both can be present. On the reviewed valid-list update path, R5010 ORs the submitted bits into the copied masks. Removing a criterion leaves its bit set on this path. See the [startup and update comparison](#can-r5010-clear-the-trigger-masks) for the controller behavior. When the effective mode is high performance (code 1), the builder substitutes one common trigger RSSI at offsets 4 and 11. Even identical wire values cannot recover the two underlying thresholds or identify the mode.
- **Strategy.** Offset 20 comes from a separately locked runtime value. The image initializes it to 2 and contains a separate update routine. Its use at runtime remains unverified. Do not use 2 as a fallback. A saved section, a planner strategy or a network mode cannot establish this byte. The two reads during construction also do not establish one atomic snapshot.
- **Local representation.** All four XAP converters store named fields for 0–20, including both bands and strategy. They map switches to on/off and the selectors to lists. The reverse conversion clears a 36-byte destination and fills only 0–20. A noncanonical switch or mask can normalize and an arbitrary tail cannot round-trip. On XAP1800GI the generic configuration store supports cached writes and a commit path. A temporary file path alone cannot establish lifetime across reboot. Neither path provides an independent copy of the incoming control.

**Recovery boundary.** The stock settings read, effective mode query and model warning answer different questions. The inspected paths show no independent return of a complete 87 plus effective per-BSS state to R5010. An AP coming online can receive a newly built request from current settings. This cannot identify the previous record or guarantee recovery after a partial apply. Even restoring all switch bytes cannot reconstruct a previous FT suite mask after a disable. Reconcile the controller's underlying settings, the exact record per target and effective BSS state independently before considering a writer. If any is missing or has drifted, stop. Never replay old settings over an intervening edit.

### Join flags and control delivery

R5010 maps the three settings independently from `off` to 0 and `on` to 1. Its settings update compares the old and new configuration, stores the new values and can send element 87. The builder copies k, v and r into body bytes 0–2 in that order. The inspected path uses one shared settings record across recipients. A switch can therefore reach APs that handle it differently.

The capabilities used here come from **outer Join element 50**. Its body has four big-endian 32-bit words. Count bits from zero at the least significant bit of each decoded word, adding 32 for each preceding word. The AP Join writers initialize these words, populate selected bits and serialize all four. R5010 reads them into the AP record. A Join branch can also intersect flags with an existing record. Keep the received flags distinct from the final database state.

| Flag | Verified R5010 use |
| --- | --- |
| `ft18` | The 11r warning requests online models missing function 18. The database filter checks bit 18 of the first word. The warning allows confirmation. A set bit cannot establish FT on a particular WLAN. |
| `control25` | The individual recipient lookup and the ordinary settings change broadcast require bit 25. They do not require bit 18. Other AP state filters also apply. |
| `extra53` | A second broadcast branch requires both 25 and 53. The ordinary settings change uses the first branch. No k/v/r feature meaning is assigned to 53. |

For a **previously isolated** outer Join TLV in this context, `node tools/lab.js roam-join r5010 < outer.tlv` reads at most 21 bytes. It requires type 50, length 16 and exactly 16 body bytes. Only these three flags are returned. Missing input is distinct from a valid record with all three clear. It does not process a full packet, infer a model or validate a sender. Element 81, station capability masks and mesh indicators are separate.

### Preview shared setting scope

Use [Shared setting scope](openwrt.md#shared-setting-scope) in LuCI or run the same inventory check on a saved Pipit status sample. Keep the input private.

```sh
node tools/lab.js roam-scope r5010 < status.json
```

The reader accepts one sample up to 4 MiB. It reports `inventory_only` evidence using the [ordinary R5010 path](#join-flags-and-control-delivery). It reads no proposed values. It lists adopted APs by zero-based `device` position in that sample, without names, addresses, SSIDs, session IDs or credentials. Never carry those positions across polls. Discovery-only, stale and unavailable snapshots cannot supply a review.

| Observation | Interpretation |
| --- | --- |
| `preflight` | Whether the controller comparison was valid. A missing or inconsistent comparison leaves assignments unresolved. A confirmed slot without a peer still belongs to the shared scope. |
| `session`, `join`, `recipient` | A current session and Join bit 25 set give `possible`. A clear bit gives `bit_clear`. A missing flag record, stale session or offline AP gives `unknown`. Bits 18 and 53 have separate roles. The final controller record and delivery stay unknown. |
| `firmware`, `reviewedSetup`, `disagreements` | Compare the [specific build](#compare-wired-builds) independently of the recipient condition. An exact inventory match can lack setup evidence. A same-revision hint never supplies a setter. Conflicts prevent use of the disputed path. |
| `slots` | Each row identifies a radio and slot where known. Reconciliation and scheduled-off entries remain visible. `no_slot` means a configured band has no listed assignment. A missing slot or radio is null. These are inventory gaps, never evidence that a change is safe. |
| `k`, `v`, `r` | Conditional [per-BSS paths](#per-bss-setup) for a confirmed assignment. For example, `ft_stub` ignores both switch values, while `ft_sae` and `ft_wpa1` flag configured security restrictions. Check actual security independently. `main_bss` requires a separate role check for BTM advertising. |

The check visits at most 512 devices and 14 slots per AP without enumerating AP pairs. It combines confirmed groups and standalone assignments with the rest of the inventory. A selected pair only changes the LuCI labels and filters. The controller record, delivery and effective BSS settings remain null in the tool. A raw Join, a configuration match or a listed path cannot replace a fresh baseline, independent readback or [hardware evidence](testing.md#wired-roaming-validation).

### Compare wired builds

Start with the [two-AP WLAN check](openwrt.md#two-ap-wlan-check) for a common configured service on two managed APs. The controller indexes each eligible assignment once and returns group members in inventory order. AP targeting and slot placement can differ. Capacity, isolation, admission rules and the actual RF and forwarding paths need separate checks. LuCI checks the selected source and peer against each fresh group without generating all possible pairs. It scopes firmware and security guidance to those two slots. The status references are valid only in their own snapshot. A renewed session or lost confirmation requires a new choice. A related build on the same revision supplies an inference only.

[LuCI Roaming](openwrt.md#roaming) and the host tools share a small [profile registry](../luci-app-pipit/htdocs/luci-static/resources/pipit/roaming-profiles.json) and [validator](../luci-app-pipit/htdocs/luci-static/resources/pipit/roaming.js). The controller does not load this registry. The scope is R5010 with Ethernet-connected standard and 易展 APs. R488 observations remain separate.

```sh
node tools/lab.js roam-profiles
node tools/lab.js roam-profiles xap3000gi-v2-20230209
node tools/lab.js roam-profiles xap1800gi-v1-20211202 xap1800gi-v1-20220704
node tools/lab.js roam-profiles xap3000gi-v1-20211209 xap3000gi-v2-20230209
```

With no argument the tool lists all registry records. One ID returns its record. Two IDs return each changed evidence field as a pair ordered left to right. For XAP1800GI the expected writer flag 18 changes from `false` to `null`, and the FT path from `ft_stub` to `null`. This means **less evidence** about the later build.

The two-ID comparison also checks host-only evidence. All four [reviewed XAP builds](#how-a-wired-xap-initiates-btm) agree on `btm.path` (`ac_first_three`) and `btm.refusal` (`pending_can_retry`). [AP1200GI V3 1.0.4](#btm-on-ap1200gi-v3) has `radio_countdown` and `wnm_default_return` respectively. Both fields change to `null` for XAP1800GI 1.0.11. The XAP3000GI pair agrees on Join, setup, the [driver's fixed domain ID](#compare-two-wired-bsses) (`ft.domainWriter` is 65) and the [generated RSN list](#rsn-selectors-after-a-wlan-change) (`ft.rsnWriter` is `xap3000gi_generated`). It differs on [Neighbor Report replies](#how-a-wired-xap-answers-a-neighbor-request) (`neighborReply.empty` is `empty_suppressed` versus `token_only_possible`). Unreviewed paths remain null. LuCI and the BTM rehearsal share the exact-build refusal findings. LuCI shows the risk for each selected endpoint, including when considering the reverse direction. A missing or related build cannot supply a refusal result. Detailed driver simulations remain host-only and cannot count as hardware tests.

| Evidence | How the comparison works |
| --- | --- |
| AP report | Only current outer Join 50 supplies the three received bits. The [sanitized snapshot](testing.md#e22--roaming-baseline) returns `devices[].roamingJoin` or `null`. A clear bit is distinguishable from a missing report. No product, firmware or WLAN identifier is added to the snapshot. |
| Exact inventory match | Require a current Join 81 [product ID and revision](compatibility.md#ap-database-evidence), consistent model and revision labels when present, and an exact version, build date and release. The inventory version can originate in unverified discovery. It selects a static reference only. Confirm the build on the AP. Discovery capabilities cannot replace Join 81. |
| Related build | Within one product and hardware revision, show a hint only when a complete different version has a single reviewed reference. No closest-version selection. Never inherit its expected flags, per-WLAN assessment or test results. |
| Hardware | Record [E41, E42 and E43](checklist.md#first-stable-release) separately per build. All are untested. A future result applies to the documented AP pair, build, WLAN and client. E44 fallback remains a separate requirement. |

The page flags identity conflicts and differences between the current Join bits and the exact build’s writer. It withholds the corresponding WLAN assessment. A reported FT pass alongside a no-op setter requires checking the actual path. No layer grants write permission. The AP306I, AP1200GI and 7AP entries have unresolved setup paths. XAP1800GI 1.0.11 records only the previous transport observation.

### Add a firmware review

1. Add the full image label and the product mapping to the [compatibility matrix](compatibility.md#access-points). Record the sanitized evidence and limits by build here. Keep files, device identities, raw reports, credentials and extracts outside Git.
2. Add a unique stable ID to the registry, for example `xap1800gi-v1-20211202`. Keep the exact product ID, revision, edition and firmware string. Use `firmware` for a reviewed image or `transport_only` for a version with only transport evidence. Never reuse another edition’s callbacks.
3. Leave unknown sections `null`. Populate `join` only from a verified writer. For `setup`, use `rrm` or `neighbor_bit` for k, `interface_btm` or `main_bss` for v and `ft_stub` or `ft_checked` for r only when the corresponding paths below are verified. Each may be `null`. New semantics require new code and fixtures. The setup replay needs all three paths. A new setup record does not enroll a build in station, trigger or reply simulations. Extend [the reply fixture](../tools/lab-reply.js) only after verifying the request, selector and driver paths for that build.
4. Leave each `hardware` result null until an authorized two-AP test. For a completed case record its `test` ID, `result` (`passed` or `failed`) and `report` as a [report filename stem and run anchor](testing.md#submit-a-run) joined by `#`. Keep blocked and incomplete observations in the report.
5. Run `node tests/lab.js` and `node tests/view.js`. Compare the new ID with the previous build and review every difference, including loss of evidence. The host tool accepts the packaged registry only, up to 64 KiB and 128 records. Duplicate IDs or ambiguous mappings invalidate the registry. Review those bounds before a wider survey.

### Per-BSS setup

After a successful settings notification the XAP subscriber compares each of the first three bytes with its previous value. Only a changed byte starts that feature's traversal of the local BSS list. The callbacks skip missing inputs and BSS entries whose local enable marker is clear. In the ordinary WLAN scan a matching service set to `on` sets this marker. Radio availability remains unknown. The callback skips the setter on a disabled BSS even for an off request.

The callbacks pass the interface and switch to separate setters and continue the traversal without establishing driver success. A repeated requested value produces no new attempt **on this change path**, including after a failed security read. A separate BSS initialization path can issue all three settings when the local AC marker is set. On both XAP3000GI builds, the subscriber updates a shared switch on an r change before the per-BSS calls. [Authentication changes](#cached-ft-across-wlan-changes) can consult that switch or request disable. Neither an unchanged byte nor a cached value establishes final state.

| Wired AP build | Static Join writer | k and v changes | r changes |
| --- | --- | --- | --- |
| XAP1800GI V1 1.0.9 | 25 and 53 set, 18 clear | Built-in driver receives separate RRM and BTM settings. | The registered setter returns success immediately for both values. No FT change through this path. |
| XAP1807GC-PoE/DC V1 1.0.7 | 25 and 53 set, 18 clear | Same two settings and driver branches. | Same no-op on enable and disable. |
| XAP3000GI standard V1 1.0.13 | 18, 25 and 53 set | Separate virtual AP flags and beacon update requests. | Reads security, then conditionally requests an FT change. |
| XAP3000GI 易展 V2 1.0.3 | 18, 25 and 53 set | Same reviewed wired branches. | Same read checks and FT suite handling as V1. |

These are static writer paths, with no on-device confirmation. The XAP1800GI 1.0.11 transport observation does not extend the older result. A no-op here cannot rule out unrelated firmware paths. No behavior is assigned to the AP1200GI, AP306I, 7AP or other revisions by analogy.

On the first two builds, 1 sets and 0 clears RRM state and the corresponding capability bit. The BTM setter writes a separate enable value using an interface-derived driver context. Independent per-WLAN BTM storage remains unverified. Both handlers request updates.

On both XAP3000GI builds the setters require a valid virtual AP and steering context. With successful setup, the k flag controls an RRM element builder that includes the Neighbor Report bit. The v flag can contribute the BTM bit in Extended Capabilities only after a separate main-BSS check. This check requires a driver context, the AP operating mode and a local role value of zero. A slot number or an edition name cannot determine it. These paths do not demonstrate that a frame was transmitted or that a client received a usable neighbor list or BTM request.

### XAP3000GI FT constraints

1. **Read the current security state.** The AP checks the authentication and key management (AKM) mask, then the WPA mode. Either failed read stops this setter, even on disable. The WPA read combines two mode flags. Bit 0 corresponds to the WPA element builder and bit 1 to the RSN builder. An SAE bit in the AKM mask (`0x400`, including PSK plus SAE) or WPA mode exactly 1 (WPA1 only) changes an enable request to disable. Mixed WPA1/WPA2 mode 3 passes the WPA comparison. This alone cannot establish a supported mode.
2. **Adjust the FT suites.** For a wired client BSS with a valid FT context the driver reads the AKM mask again. On enable, exactly 1 adds the FT-802.1X bit and exactly 2 adds FT-PSK. Other masks, including masks already containing an FT bit, add nothing through this helper. Disable clears the FT-802.1X, FT-PSK and FT-SAE bits. The helper can succeed without adding a suite. Do not copy the earlier mask into the second read.
3. **Check the advertisement path separately.** The driver can update the BSS FT flag even when no suite was added. The reviewed beacon and probe response builders call the [Mobility Domain element writer](#compare-two-wired-bsses) only with the FT flag set and the open-authentication check clear. That check is independent of the first WPA comparison. No transmitted advertisement, compatible domain across APs, client negotiation or FT reassociation follows from this static path alone.

### Rehearse a switch change

Use `roam-setup r5010` with one of the four explicit [XAP build names](#control-and-report-readiness). It accepts at most 4,096 bytes of synthetic JSON and 1–16 anonymous BSS entries. These are lab limits. Use the same `switchCodes` shape as the control decoder. Supply the **previous locally cached** switch codes separately. Never input network names, credentials, identifiers or captures.

```sh
node tools/lab.js roam-setup r5010 xap3000gi-v1-20211209 <<'JSON'
{
  "previous": {"k":0,"v":0,"r":0},
  "switchCodes": {"k":1,"v":1,"r":1},
  "bsses": [
    {"enabled":true,"akm":2,"wpa":2,"driverAkm":2,"mainBss":true,"openAuth":false},
    {"enabled":true,"akm":1026,"wpa":2},
    {"enabled":true,"akm":2,"wpa":"failed"},
    {"enabled":false},
    {}
  ]
}
JSON
```

Each switch takes 0, 1 or null. Within a BSS entry, `enabled` is the local enable marker, `mainBss` is the result of the driver role check and `openAuth` is the result of the open-authentication check. Each is independently true, false or unknown. The two masks `akm` and `driverAkm` are unsigned integers limited to the low 25 bits in this fixture. `wpa` takes 0–3. These are synthetic read results, independent of Pipit's configuration enums. Use `"failed"` for an explicit failure of either initial read (`akm` or `wpa`). Omitted observations or null mean unknown. Invalid fields, extra fields or excessive input reject the entire fixture.

Expect the five r results in order to be `enable`, `forced_disable`, `wpa_read_failed`, `bss_disabled` and null. The first row gives `add_ft_psk`. Changing only `driverAkm` to 66 gives `no_addition`. The first three rows still request both k and v independently. Repeat with `xap1800gi-v1-20211202` to see `no_op` for r on those rows. Set `previous` equal to `switchCodes` to see `unchanged`.

`ifDriverSucceeds` describes only the XAP3000GI builder contributions above. A false value in `neighborBit`, `btmBit` or `mobilityDomain` means the corresponding builder would skip that contribution. Null means no conclusion. `eligibility`, `applied`, `advertisement`, `action` and `outcome` always stay null. Neither command changes AP state or generates control packets.

### Cached FT across WLAN changes

**A WLAN rebuild can change FT while the element 87 request stays on.** On both reviewed XAP3000GI builds, changing from WPA2-PSK to PSK plus SAE can clear the FT suites. Reverting to WPA2-PSK can add FT-PSK again if the shared switch is still on and the independent security checks pass. An identical 87 alone skips the direct retry.

This is static evidence for **TL-XAP3000GI-PoE V1.0 1.0.13 Build 20211209 Rel.59759** and **TL-XAP3000GI-PoE 易展版 V2.0 1.0.3 Build 20230209 Rel.37843** in wired AP mode. The branches below agree across both images. Other builds remain unresolved for this sequence.

**Controller order.** On the reviewed R5010 run transition, the controller visits the WLAN service callback before the intelligent roaming callback. The former can initialize packet types or queue service work through a send callback. The latter has its own conditions for sending 87. This establishes callback order only. The controller does not wait here for proof that the AP finished rebuilding a BSS. A later WLAN edit need not change the roaming settings. The trace supplies no universal arrival order or guarantee of a fresh 87. R488 supplies no assumptions for this replay.

**Three sources of an FT request.** The AP keeps a local roaming record, a shared switch and a radio profile field. A successful subscriber read copies the record and sets a local AC marker. Only a changed r byte updates the shared switch on this path, before visiting enabled BSSes. A failed read can leave both old values intact. A changed radio setting can independently update the shared switch before writing the radio profile and marking allocated slots for FT setup. An unchanged 87 does not reconcile these sources. Join flags tell us none of their current values.

| AP path | Order and limits |
| --- | --- |
| Initial creation | Allocating a slot does not call FT. The wireless startup path can mark all groups for allocated slots. For each ordinary client BSS the reload loop processes pending groups in order, clearing each before dispatch. Name precedes authentication, then the separate radio FT group and finally the enable group. The final check for starting the interface comes later. |
| Existing WLAN | The wired service handler stages changes. Local add and edit callbacks can reach the same WLAN profile setters. A changed encryption type, authentication mode, algorithm or name can queue authentication again. The enable group alone updates identifiers without a direct FT call. |
| Disable and re-enable | The service-off branch supplies an empty name. Re-enabling can supply the configured name again. When the local name comparison differs, the AP marks **both** name and authentication. Thus an off or on pass can run security setup even with the same security settings. A pure enable flag change is a different case. |
| Authentication group | For the paired modes below the AP requests a base AKM mask, then WPA mode. The base driver setter replaces the mask, so previous FT bits can already be lost if the next write or read fails. A failed write stops this handler's FT attempt. After successful writes, WPA1-only and PSK plus SAE explicitly request off. Other paired modes reuse the **shared switch**. The authentication-only branch writes the authentication selector and can also consult that switch. It supplies no base AKM/WPA pair. |
| Radio FT group | When also pending, this later group calls FT with the **radio profile** value and fresh reads, even after a failed authentication attempt. It can counter the earlier request. It does not require the roaming record or shared switch to agree. |
| Steering service | Start and stop traverse the same BSS callback. Their steering flags differ. With a suitable enabled BSS, valid context and the local AC marker set, both can issue k, v, then r from the **roaming record**. The stop flag does not itself request FT off. The WLAN-ready path has a first-run guard. A separate settings refresh can restart the service. Neither traversal is guaranteed on every WLAN re-enable. |

Every reached FT setter repeats the [security checks](#xap3000gi-ft-constraints), even for off. The driver adjusts the suites before setting its BSS FT flag. A later call can see an already extended mask and add nothing. A failed read gives no flag or suite result for that call. The authentication handler does not propagate the FT setter's failure. No rollback of the earlier mask replacement is evident.

**Readback remains unresolved.** Local AKM and WPA reads describe that instant. The inspected driver diagnostic can print a BSS flag conditionally but returns operation status. No independent post-change comparison of the flag and suites reaching R5010 was identified. Pending groups, coalesced updates, driver resets and actual interface availability on an individual reload remain unobserved. See the [E43 hardware checks](testing.md#ft-after-a-wlan-rebuild).

### Replay a WLAN rebuild

Use the event form of `roam-setup` for one anonymous BSS on either reviewed XAP3000GI build. Supply 1–16 synthetic events in at most 4,096 bytes. This form is separate from the four-build switch comparison. It never sends a command.

```sh
node tools/lab.js roam-setup r5010 xap3000gi-v1-20211209 <<'JSON'
{
  "cachedR":1, "sharedR":1, "acMarker":true,
  "events":[
    {"event":"control","r":1},
    {"event":"reload","security":{"mode":"rsn_psk_sae","akmWrite":true,"wpaWrite":true,
      "akm":1026,"wpa":2}},
    {"event":"toggle","enabled":true,"nameChanged":false},
    {"event":"reload","security":{"mode":"rsn_psk","akmWrite":true,"wpaWrite":true,
      "akm":2,"wpa":2,"driverAkm":2,"openAuth":false}}
  ]
}
JSON
```

Expect `unchanged`, a conditional `clear_ft_bits`, `no_direct_ft` and a conditional `add_ft_psk`. Repeat with `xap3000gi-v2-20230209`. The replay carries only the record's `cachedR`, the shared `sharedR` (each 0 or 1) and the boolean `acMarker` across events. Missing initial values start unknown. It never carries an assumed driver result forward.

| Event | Synthetic inputs |
| --- | --- |
| `control` | Supply the subscriber's `r` (0 or 1) and the local `enabled` marker if known. Use `"r":"failed"` alone for a failed record read. This models the direct comparison only. |
| `allocate`, `steeringStart`, `steeringStop` | Allocation takes no other fields. For the two steering callbacks supply the `steerable` and `enabled` checks. The AC marker records local state only. |
| `radioChange` | Supply `r` at the changed-radio branch that assigns the shared switch. This cannot establish the later profile value. |
| `reload` | Include the groups reached in one pass. `security` runs first if present. `radio` separately takes the profile's `r` and its own read samples. Never infer a pending group from an edit or a previous failure. |
| `toggle` | For an isolated on/off change, supply boolean `enabled` and the observed `nameChanged` comparison. Only a change accepts a `security` group. Never supply the name itself. |

The paired `security.mode` labels are `wpa_psk`, `rsn_psk`, `wpa_rsn_psk`, `rsn_psk_sae`, `wpa_8021x`, `rsn_8021x` and `wpa_rsn_8021x`. Supply `akmWrite` and `wpaWrite` as synthetic success booleans. Use `auth_only` with `authWrite` for the single-write branch. These labels describe local setter inputs and carry no compatibility claim. An empty `security` object leaves the mode unknown. The `akm` step requests a replacement mask (1 for 802.1X, 2 for PSK or 1026 for PSK plus SAE). A false or missing write result ends that group with `ok` false or null respectively. True represents only a successful return.

For each FT call supply independent `akm`, `wpa`, `driverAkm` and `openAuth` samples [as above](#rehearse-a-switch-change). Read `steps` in order. `security_off` is an explicit off request. `forced_disable` means a known enable was suppressed by the later reads. Even an unknown request can be suppressed if both reads establish the guard. `ifDriverSucceeds` describes a conditional contribution only. Effective state, application, advertisement and client outcomes stay null. [Synthetic regressions](../tests/lab-ft.js) include divergent requests, partial writes and failed reads.

### Compare two wired BSSes

**A domain match is a weak prerequisite on these builds.** The inspected driver supplies the same literal ID wherever it calls its Mobility Domain element writer. Even unrelated WLANs can therefore produce an equal ID. Check a specific client BSS on each of two known wired APs. Compare the ID and the advertised FT suites independently.

| TL-XAP3000GI-PoE in wired FIT mode | Static driver evidence | Hardware |
| --- | --- | --- |
| V1.0 1.0.13 Build 20211209 Rel.59759 | All six direct calls pass `0x0041`. Beacon and probe response both gate the write on per-BSS state. | E43 untested |
| 易展版 V2.0 1.0.3 Build 20230209 Rel.37843 | Independently traced the same literal at all six calls and the same two advertisement gates. | E43 untested |

The writer emits element 54 with a three-octet body. The first two octets carry the ID (`41 00` on these little-endian builds). The last octet carries capability and policy separately. The reviewed beacon and probe response branches pass zero there after the open-authentication check. Compare both ID octets even when policy differs. A different observed ID warrants checking the exact image, BSS and actual writer.

| Transition | What survives and what needs checking |
| --- | --- |
| FT or security change | The literal resides in the driver code. A successful setter can adjust suites, set the per-BSS enable flag and request a beacon update, in that order. The [WLAN replay](#replay-a-wlan-rebuild) explains why a cached request cannot establish either advertised field. |
| Driver object replacement | Deletion detaches and frees the FT component. Creation clears the new component's enable flag. An allocated service slot, name change or reload alone cannot establish that the driver replaced the object. A fresh enable and the advertisement checks still matter. |
| Wired reconnect | The same writer would still supply the literal on the same image. No unconditional object recreation, preservation of the old flag or successful replay on every rejoin was established. Recheck the BSS and both advertised fields. |

**Refresh can be skipped.** Both drivers set a separate temporary marker around the beacon update request and clear it on return. The request path checks whether the virtual AP is running and can return early. When the beacon update handler sees the marker it takes a rebuild branch using the same body builder as initial beacon allocation. Whether the callback ran in time and a fresh frame went on air remains unknown.

The trace ends at the local writer. The reviewed R5010 settings, element 87 switch path and Join flags supply no verified way to choose or read back this ID. The opaque settings tail remains unresolved. A controller mapping needs evidence linking a specific field through the AP receiver to an active writer or independent BSS readback. No R488, AC100 or adjacent firmware behavior fills that gap.

#### Two-AP rehearsal

Use synthetic data only. The command selects the first build and `peer` selects the second. Each side accepts the [existing setup events](#replay-a-wlan-rebuild). The whole input is limited to 4,096 bytes with 1–16 events per side.

```sh
node tools/lab.js roam-setup r5010 xap3000gi-v1-20211209 <<'JSON'
{
  "peer":"xap3000gi-v2-20230209",
  "pair":[
    {"sharedR":1,"events":[
      {"event":"reload","security":{"mode":"rsn_psk","akmWrite":true,"wpaWrite":true,
        "akm":2,"wpa":2,"driverAkm":2,"openAuth":false}},
      {"event":"beacon","mdie":[65,0,0],"akms":[[0,15,172,2],[0,15,172,4]]}
    ]},
    {"events":[
      {"event":"probeResponse","mdie":[65,0,0],"akms":[[0,15,172,4]]}
    ]}
  ]
}
JSON
```

Expect `domain: match` and `suite: shared`. Change the last selector type from 4 (FT-PSK) to 3 (FT-802.1X) for `disjoint` or to 2 (ordinary PSK) for `missing`. The domain still matches. Append a `rejoin` event to the second side to make only its sample stale.

- One `beacon` or `probeResponse` represents a single synthetic frame. Supply only the three-byte `mdie` body and the complete list of up to 16 four-byte RSN AKM selectors in `akms`. An empty array declares known absence. Omission or null means unknown. Never supply full packets, network identifiers or RSN payloads.
- Use contemporaneous observations from one uninterrupted configuration on each side. Each setup event invalidates earlier samples on that side, even if a handler skipped a write. Use `vdevCreate` only for known driver object creation. Use `rejoin` or `gap` to discard earlier samples and cached setup knowledge. These are evidence boundaries with no assumed timeout or AP reset.
- The latest frame stands alone. Conflicting IDs or recognized FT suite sets within one window make that side `inconsistent` until a new window. The summary compares each ID to its exact writer independently. Two equal unexpected IDs can both differ from the firmware trace. Supplied IDs stay private.
- `shared` requires a common FT-PSK or FT-802.1X selector. Other recognized FT suites alone remain `unreviewed`. `missing` means a complete list contains no recognized FT selector. A predicted suite addition never supplies an observation. The rehearsal leaves effective state, actual advertisements, negotiation and client outcome unknown. Follow [E43](testing.md#ft-after-a-wlan-rebuild) for independent checks.

### RSN selectors after a WLAN change

**Generated beacons and probe responses read the same per-BSS AKM mask.** This holds when both builders run with the same stable driver configuration and generate RSN element 48 themselves. A supplied element can take precedence. The two frames can also come from different revisions of the BSS configuration.

| Wired FIT TL-XAP3000GI-PoE | Beacon body | Probe response | Hardware |
| --- | --- | --- | --- |
| V1.0 1.0.13 Build 20211209 Rel.59759 | Allocation and the FT rebuild branch reach the same body builder. | Direct send and template initialization use the same RSN helper. Both fall back to the beacon path's generator. | E43 untested |
| 易展版 V2.0 1.0.3 Build 20230209 Rel.37843 | Independently traced the same lookup, generation gates and mask read. | Same two entries, optional input handling and selector order as V1. | E43 untested |

**Which input wins?** Both paths first look for a matching application or optional RSN element before generating one. A successful lookup copies the supplied element. The probe helper also has an early bypass and can accept an extra per-call IE list. Template initialization and all six direct send call sites inspected in each module pass no extra list. This leaves the shared lookup in place. On a miss, generation requires another per-BSS guard to be clear and the RSN authentication bit (`0x40` in the **authentication mode**, separate from AKM) to be set. WPA element 221 and the [Mobility Domain element](#compare-two-wired-bsses) have separate branches.

**Which mask?** The base setter replaces the per-BSS mask. The FT helper reads that same field and can add `0x20` to exactly 1, add `0x40` to exactly 2, or clear `0x860` on disable. The generator reads the field again while building its count and list. A later radio group, a failed write or a skipped refresh can separate the earlier request from an observed list. These are public selector values for a stable final mask.

| Final mask | Generated AKM selectors in order (four octets each) | Interpretation |
| --- | --- | --- |
| `0x01` → `0x21` | `000fac01` → `000fac01 000fac03` | 802.1X, then FT-802.1X added |
| `0x02` → `0x42` | `000fac02` → `000fac02 000fac04` | PSK, then FT-PSK added |
| `0x402` | `000fac02 000fac08` | PSK plus SAE after the base replacement and FT suppression |
| `0x4000` present | `00409600` alone | Priority branch skips the normal list |

The [ordered table](../tools/lab-ft.js) also covers other selector branches, including the FT-SAE bit (`0x800` → `000fac09`). A formatting branch establishes neither a reachable WLAN setting nor support for that suite. The FT helper above does not add FT-SAE. The offline check leaves zero, unreviewed bits and lists exceeding the 16-selector observation limit unresolved.

#### Which edits refresh the RSN element?

The two wired FIT images above agree on the following paths. I checked the UMAC and offload modules separately for each build. A driver entry point does not establish that the stock AP service used it.

| Last operation on the client BSS | Beacon | Probe response |
| --- | --- | --- |
| Security or final radio group reaches the FT update | `ft_imple_update_beacon` brackets a beacon update request with a temporary flag. The running AP and callback checks can still skip work. | No template replacement here. A direct response can build from newer inputs. |
| Unchanged 87, slot allocation, name or enable edit | No guaranteed rebuild. Follow the [groups actually run](#cached-ft-across-wlan-changes) through interface startup. | No replacement established by the edit alone. |
| AP startup reaches the enabled 20 TU template path | Beacon allocation has separate conditions. | A successful `ieee80211_prb_rsp_alloc_init` stored in the target slot establishes a new host template. The initializer can fail. Sending and radio use remain separate. |
| Multi-BSSID profile removal | The stop continuation can request a beacon update. | The inspected replacement branch requires the transmitting BSS, band code 3, the feature flag and an existing template. Do not project it onto either listed radio. |
| Incremental offload update | No independent proof of a beacon rebuild. | `ieee80211_prb_rsp_update` can edit fields such as load and vendor elements (221) in an existing buffer. It does not rebuild element 48. |

**Band limit.** On both builds, after the beacon callback, `wlan_vdev_beacon_update` dispatches the incremental probe callback only for channel flags masked by `0xf0` equal to `0x30`. The band helper maps this to 3. The same test in the 6 GHz RNR path points to 6 GHz. This is an inference about the guard. Both [model profiles](compatibility.md#access-points) list only 2.4 and 5 GHz. Treat this FT path as a beacon request only on those radios. Other template allocation callbacks exist, including a 20 TU iterator. Neither active caching nor a stale transmission was established for either model.

**Supplied RSN.** Both the beacon body and probe helper pass application list **1** and lookup flags **3** for element 48. They try that list before the optional buffer and stop at the first accepted match. A probe-only write to list 2 alone cannot establish an override here. The ordinary lookup checks the RSN candidate before copying it. Keep the probe bypass separate.

- In both modules, cfg80211 security initialization and beacon change reach `wlan_set_beacon_ies`. It can delete prior entries for its contributor before replacement. The beacon tail walker passes element 48 through the host filter to lists 1 and 2. Extra beacon IEs target list 1, extra probe IEs target list 2. The application setter can store the element and request a beacon update for list 1. Parsing the tail for security parameters alone does not confirm storage.
- The application buffer handler can also reach list 1. The optional buffer setter stores a separate input. A failed update leaves the eventual lookup unresolved. No stock wired name, security or FT edit was traced to a confirmed supplied RSN installation. No independent post-group readback to R5010 was found. Join flags and element 87 cannot establish the selected path.

#### Compare generated and observed lists

Extend the [two-AP rehearsal](#two-ap-rehearsal) with synthetic data only. This example compares a conditional setter result on V1 with an independent final mask on V2.

```sh
node tools/lab.js roam-setup r5010 xap3000gi-v1-20211209 <<'JSON'
{
  "peer":"xap3000gi-v2-20230209",
  "pair":[
    {"sharedR":1,"events":[
      {"event":"reload","security":{"mode":"rsn_psk","akmWrite":true,"wpaWrite":true,
        "akm":2,"wpa":2,"driverAkm":2}},
      {"event":"beacon","rsnPath":"generated","mdie":[65,0,0],"akms":[[0,15,172,2],[0,15,172,4]]},
      {"event":"probeResponse","rsnPath":"generated","mdie":[65,0,0],"akms":[[0,15,172,1],[0,15,172,4]]}
    ]},
    {"events":[
      {"event":"rsnInput","finalAkm":66},
      {"event":"beacon","rsnPath":"generated","mdie":[65,0,0],"akms":[[0,15,172,2],[0,15,172,4]]},
      {"event":"probeResponse","rsnPath":"supplied","mdie":[65,0,0],"akms":[[0,15,172,2],[0,15,172,4]]}
    ]}
  ]
}
JSON
```

Read each side's `rsn` independently. Both beacons match. V1's probe response has a different base selector, so its comparison is `mismatch`. V2's supplied probe response has no comparison. The two frames still share FT-PSK. The pair's `suite` check concerns only the observed FT subset.

- `ifGenerated` lists the predicted public selectors. With `basis: if_driver_succeeds` the last setup step must reach the FT setter with a known driver mask and RSN mode. This assumes a successful adjustment and no intervening change. A later radio group needs its own reads. A missing read leaves the prediction unknown.
- Use `rsnInput` with an independent synthetic `finalAkm` at the builder for `basis: final_mask`. This starts a new observation window on just that AP. Missing or null input discards the earlier prediction. Neither basis supplies a frame.
- Set `rsnPath` per frame only when its source is known. Only `generated` permits comparison. Use `supplied` for a copied element, `bypassed` for a skipped generator or omit the field for unknown. A null comparison also covers an unknown mask or incomplete list. The tool never infers the path from matching bytes.
- `match` requires all selectors in order. `order_differs` preserves multiplicity. A missing, extra, duplicate or changed selector gives `mismatch`. Conflicting complete lists for the same frame kind in one window leave that check `inconsistent`. Every setup boundary retires both frame kinds. A fresh beacon leaves an old probe response stale. Input order defines freshness here. A new capture time alone cannot date a cached template.

These checks establish no applied setting, transmission, negotiation or FT success. [E43](testing.md#ft-after-a-wlan-rebuild) still requires independent hardware evidence.

#### Check template age and supplied inputs

For a stricter comparison, add `refresh` to a pair's `rsnInput` **after the final radio group**. Supply only independent synthetic findings for one stable configuration. A new setup event discards them. For example, use these events on one side of the pair above.

```json
[
  {"event":"rsnInput","finalAkm":66,"refresh":{"beacon":"rebuilt","probeTemplate":"retained",
    "application":"miss","optional":"accepted"}},
  {"event":"beacon","rsnPath":"supplied","akms":[[0,15,172,2]]},
  {"event":"probeResponse","delivery":"template","rsnPath":"generated","akms":[[0,15,172,2],[0,15,172,4]]}
]
```

Here the optional input predicts a supplied beacon. The later probe sample is current but its template predates the edit. Neither frame gets a generated-list comparison.

- Use `beacon` values `requested` or `rebuilt`, and `probeTemplate` values `replaced`, `incremental` or `retained` (confirmed pre-edit content). Each also accepts `failed` or `unknown`. Incremental work alone cannot date the RSN. Use `delivery` only on a probe sample in this window, with `template` for the identified buffer or `direct` for a fresh build. Omit unknown delivery.
- For `application` and `optional`, use `accepted` for a confirmed usable input, `miss` for a verified lookup miss, `failed` for an unsuccessful edit or `unknown`. Omitted fields stay unknown. Two misses permit fallback subject to generation guards. A failed write cannot stand in for a miss.
- `refresh.ifLookup` predicts the source if lookup runs. Only a post-edit build permits a selector comparison or a `source.consistent` check against the observed path. A matching list can still conflict with the predicted source. Pair domain and suite continue to describe the samples alone. A rebuild without samples supplies neither.

### Rehearse exact change and restore

Run `node tests/lab.js` for the [synthetic cases](../tests/lab-restore.js). To check a new **synthetic** fixture for one reviewed wired XAP, use the following host command.

```sh
node tools/lab.js roam-restore r5010 xap3000gi-v1-20211209 < synthetic.json
```

The input is a JSON array of up to eight rows and 4,096 bytes. The first row pairs one of `k`, `v` or `r` with the requested code (0 or 1). For example, `["k",1]` requests k on. Supply the following rows in order.

| Row | Required observation |
| --- | --- |
| `baseline` | Prior complete control and independent switch states for all included BSSes |
| `current` | Fresh confirmation of that exact baseline. Stop here if the request is unchanged. |
| `change` | Setup inputs for the forward change |
| `changed` | Independent observation after the change |
| `before_restore` | Fresh confirmation that nothing has changed since the previous observation |
| `restore` | New setup inputs for the reverse change, including any changed security reads |
| `restored` | Independent observation matching the original baseline |

- Observation rows are `[name,scope,sample,record,states]`. Use small integers (0–65535) for a constant scope and consecutive samples. Change the scope on replacement, restart, rejoin, an outside edit or a change of affected BSSes. These are fixture guards. They cannot prove freshness or detect an unreported change.
- `record` is one **invented** complete inner TLV as 40 unsigned decimal octets. A missing observation, `"ack"` or `"model"` cannot substitute for it. Never use real controls, captures or private data. `states` contains 1–8 anonymous `[k,v,r]` rows in fixed order. Each must match the control independently. A missing code, null row, `"failed"` row or partial result stops the rehearsal.
- Setup rows are `[name,bsses]` with the [same anonymous inputs](#rehearse-a-switch-change) in that order. Both directions require the requested setter path for every BSS. For XAP3000GI the lab also requires a confirmed main-BSS check on v enable and an FT suite addition and mobility-domain contribution on r enable. These conservative guards do not describe additional firmware policy.

The baseline must pass the decoder's display filters, have strategy 1 or 2 and use masks 1, 2 or 3. An inactive criterion with removal still enabled blocks the rehearsal because the stock save path can change another field. These are lab limits. For example, a shared high-performance threshold outside the display range stays unresolved.

The tool changes one byte in a private scratch copy. It checks the entire independently supplied result, repeats the check before restore and changes just that byte back on the fresh copy. It compares the reverse candidate and final readback with the original. It emits no record, identifier, digest or tail. `changeBytes` and `restoreBytes` count scratch differences only. Exit 0 with `simulated` means `unchanged` (zero edits) or `complete` (one each way). Exit 2 indicates a blocked step, missing input or unsupported fixture. A block stops subsequent steps and never assumes automatic recovery. `applied`, `rolledBack` and radio outcomes stay null. No independent stock reader for these observations is known. One fixture cannot verify an AC-wide broadcast.

### Rehearse a shared change and restore

Use the host tool to check **one** shared R5010 switch change across an invented inventory. Run the worked example first. It keeps the controls in memory and prints two summaries. The first completes a round trip on three APs. In the second, AP 2 has only an acknowledgement after restore. Expect `matchedRestore: [1,3]` and `reconcile: [2]`.

```sh
node tests/lab-restore.js
```

For a custom case, follow `sharedFixture` in [the tests](../tests/lab-restore.js). Only use invented inputs. Never copy a status sample, a device record or a capture into the fixture.

```sh
node tools/lab.js roam-restore r5010 shared < synthetic.json
```

Use one JSON array of at most 65,536 bytes. Keep the [single-AP request and phase order](#rehearse-exact-change-and-restore). Insert a scope row after the request and group all targets by phase.

| Row | Format |
| --- | --- |
| Request | `[feature,value]` once for the entire run. Use `k`, `v` or `r` and 0 or 1. |
| Scope | `["scope",epoch,"complete",roster]`. Each of 2–8 entries is `[build,session,[ft18,control25,extra53],slots]`. AP numbers start at 1 in roster order. |
| Each phase | `[name,epoch,"complete",batch]`. Include each AP exactly once, in any order. |
| Observation in a batch | `[ap,session,sample,record,states]`. Supply an independent complete invented record and one `[slot,[k,v,r]]` per BSS. |
| Setup in a batch | `[ap,session,inputs]` for `change` and `restore`. Supply one `[slot,setup]` per BSS using the [switch setup fields](#rehearse-a-switch-change). |

**Establish scope first.** Include every possible recipient and all its BSSes, even an unrelated WLAN on the source AP or a third AP outside the chosen pair. Use 1–8 distinct slots per AP (`radio1_wlan1` through `radio2_wlan7` on radios 1 and 2). Do not split or trim a larger inventory. Roster numbers belong only to this fixture. Never carry over device positions from `roam-scope`.

Use the [exact build keys](#compare-wired-builds) `xap3000gi-v1-20211209`, `xap3000gi-v2-20230209`, `xap1800gi-v1-20211202` or `xap1807gc-v1-20211202`. Supply three independent boolean Join flags. Bit 25 is necessary for a possible ordinary recipient. Bit 18 informs the FT warning. Bit 53 concerns a separate path. Missing or conflicting evidence blocks the rehearsal. A related build cannot supply a setter.

`complete` is a synthetic assumption at each checkpoint. Use `null` in its place to model uncertain coverage. Keep the epoch and each AP's session fixed. Change the epoch on membership, assignment, build or Join changes, controller restart or an outside edit. Change the session on rejoin. Use integers 0–65535 for epoch and sample and 1–65535 for session. Advance each AP's sample by one per observation. These guards can only catch reported changes. The [scope preview](#preview-shared-setting-scope) cannot supply this guarantee, the final controller record or independent readbacks.

**Check both directions.** Require complete, identical originals on all APs at `baseline` and again at `current`. Even one different opaque byte prevents a common edit. Each BSS must match all three switches independently. Stop there for an unchanged request. In addition to the single-AP guards, leave weak-client removal off on both bands. This rehearsal limit cannot guarantee voluntary BTM behavior.

At `change`, every affected BSS must support both the requested value and the return to the original value using the **same current setup inputs**. For example, turning FT off can pass even when the current security mode prevents re-enabling it. A single recipient blocks the entire edit if the reverse setter cannot run as requested (`restore_setup_blocked`) or the required builder contribution is missing or unknown (`restore_builder_unconfirmed`). The tool reports that target at `change`, leaves both byte counts null and has nothing to reconcile. Later inputs cannot override this result.

Only after every check passes does the tool edit one shared scratch record. It checks independent `changed` and fresh `before_restore` reads, repeats the reverse checks with **new** `restore` inputs and compares each `restored` read against the entire original. If security changes and blocks restoration, every target remains outstanding. Byte counts refer to the shared record once per direction.

**Read a block.** Exit 2 stops dependent work. Inspect `stage`, `reason` and the first affected `target` if known. Use `null` for an unavailable read. An `"ack"`, identical `"retry"` or setter `"model"` in place of the record earns no credit.

- At `changed` and `restored`, a complete batch still lets the tool check other APs independently. `matchedChange` and `matchedRestore` list APs whose entire record and all BSSes matched at those checkpoints.
- Once the change passes setup, every target stays in `reconcile` until its own final read matches. A partial change therefore leaves even the confirmed changes outstanding.
- If `reviewScope` is true, recheck the whole inventory, including possible new recipients, before relying on any list. No retry or repair runs automatically.

All results are synthetic. Delivery, effective changes, rollback and client behavior remain unknown. No hardware case can pass from this rehearsal.

### Reconcile a stopped shared change

Run the [synthetic examples](../tests/lab-reconcile.js) on the host. The first starts from the [three-AP stop](#rehearse-a-shared-change-and-restore) above. AP 2 rejoins. The fresh inventory and reads arrive in different orders. All three complete reads match the original, including new reads for APs 1 and 3. The second example finds AP 2 still changed and a different opaque byte on AP 3. The third replaces AP 3 with another AP on the same build. Only the first example clears the group.

```sh
node tests/lab-reconcile.js
```

For a custom **invented** run, use the following command. The tool works entirely in memory. It replays the original fixture up to the first failure to recover the baseline and the intended one-switch change. It ignores any subsequent steps in that run. It cannot continue the transaction, send a retry or repair an AP.

```sh
node tools/lab.js roam-restore r5010 reconcile < recovery.json
```

Supply one JSON array `[history,origin,inventory,observations]` up to 65,536 bytes. Keep the original identity bindings with the fixture from the start. Never use real identifiers, controls, status or captures.

| Part | Format |
| --- | --- |
| `history` | The entire original `shared` input array. A summary is insufficient. The forward change must have passed setup and then stopped before all final reads matched. |
| `origin` | `["origin",epoch,bindings]` with the original epoch. Each binding is `[ap,key,session,assignments]` for one original AP number and original session. |
| `inventory` | `["inventory",checkpoint,"complete",members]`. Each member is `[key,build,session,[ft18,control25,extra53],assignments]` using fresh inventory and Join evidence. Use `null` instead of `"complete"` for uncertain coverage. |
| `observations` | `["observed",checkpoint,reads]`. Each read is `[key,session,sample,record,states]` with a separately supplied complete 40-byte synthetic record. Each state is `[slot,tag,[k,v,r]]`. |

- Give each AP a unique synthetic key from `a1` to `a9999`. Retain it across a rejoin and change it on replacement. The original AP number only locates the binding inside `history`. Never match two inventories by row order, session, model or slot alone.
- List all `assignments` as `[slot,tag]` pairs. Give each BSS on the AP a distinct tag (0–65535). Change it when another WLAN takes the same slot. For instance, binding `[2,"a17",13,[["radio2_wlan1",30]]]` keeps its key and assignment after a rejoin. Both the new member and its read must supply the new session.
- Use a checkpoint later than the original epoch and the same checkpoint on the independent reads. Each AP's sample must exceed all its samples through the stop, including a failed read. Continue this synthetic count across a rejoin. The maximum for these two fresh counters is 65536. Do not wrap. The fixture cannot detect falsely relabeled or omitted evidence.
- Keep the original 2–8 AP and 1–8 BSS limits. The new lists accept at most 16 rows each and 14 slots per AP to expose extra and duplicate entries. Never trim an inventory. A missing read, `null`, `"ack"`, `"retry"` or `"model"` cannot confirm a target.

Read `failure` for the previous stop and `assessments` for the new findings by original AP number. A complete record with every BSS in agreement gives `restored` for the original or `still_changed` for the intended change. Other complete records and inconsistent BSS switches give `conflicting`. Missing, stale or ambiguous evidence gives `unknown`. A build change or related-build inference cannot establish continuity.

Exit 0 requires fresh baseline matches on **all** original APs and no scope issues. On exit 2, check both `reconcile` (unresolved originals) and `reviewScope` with `scopeIssues`. Even an empty list of unresolved originals cannot clear an extra recipient, an uncertain inventory or unresolved earlier scope drift. Keep delivery, actual apply, rollback and E41–E44 outcomes unverified.

## XAP station capability lifetime

**There is no proven lifetime in seconds for RRM or BTM.** The [station check](#control-and-report-readiness) reads the station record linked to the serving BSS. A new radio read can disagree with that record. The age used by maintenance measures general station activity.

| Wired AP firmware inspected | Static comparison |
| --- | --- |
| XAP1800GI V1 1.0.9 (20211202) | Traced the local event, station record writes, serving link, maintenance callback and check. The newer 1.0.11 build remains unverified. |
| XAP1807GC-PoE/DC V1 1.0.7 (20211202) | The same association split, flag writes, age comparisons and record cleanup appear in this MIPS build. |
| XAP3000GI V1 1.0.13 (20211209) | The ARM code preserves the same guards, update order and age comparisons. |
| XAP3000GI 易展 V2 1.0.3 (20230209) | The corresponding wired paths agree with V1. This says nothing about wireless backhaul. |

### Which value reaches the check

- **Allocation and reuse.** A successful fresh allocation clears the record before any capability copy. A probe can create a detached record with clear low bits. Zero at initialization says nothing about client support. A later probe on an existing record can add band flags and advance the station timestamp even before the separate upload check. It leaves the three low bits alone.
- **Local association.** The AP reads station details and capabilities into temporary storage. An early read error stops this path before dispatch. The ordinary association handler copies the new capabilities, replacing even previously set low bits. It can preserve higher band flags. Attaching the serving BSS is a separate operation.
- **Repeated association.** An already local station with the same BSSID can take a different notification path. Only the ordinary event reaches the station database handler. The roaming listener receives both and passes on the station and interface without the new mask. This branch alone leaves both the old bits and the old timestamp in place. An observed reassociation frame cannot identify which path ran.
- **In-place refresh.** The query requires a local associated record with a serving BSS and station details. Missing prerequisites skip the read. A successful capability copy replaces bits 0–2, then the station update touches the timestamp without another mask copy. A later channel lookup failure does not undo the copy. Other statistics and link-metric paths can also request refreshes.
- **Failure and departure.** A driver error before the in-place copy does not clear those bits. A negative query result enters a timeout handler that looks up the station again and checks the serving interface. Failure alone cannot establish the result. A completed, matched timeout or departure changes the record to inactive, touches its timestamp and unlinks the serving BSS. The stored mask survives, but the station check needs a serving link. A departure can update the record even when its interface lookup fails. Unlink also checks the saved BSSID and BSS membership. An inactive update alone cannot prove the link was removed.
- **Rebinding and deletion.** A local station-list rebuild can update a record without a mask, try to refresh it **before** attaching the BSS, then attach it. Without a prior serving link the refresh guard fails. A retained record can therefore expose its old bits again. A full deletion cleans up steering state, clears the record and returns it to the pool. Neither a missing report nor elapsed time proves deletion.

**Pool pressure follows a separate path.** When a new inactive record needs storage and the main pool is empty, the allocator can recycle an inactive entry. The traced branch checks a separate history flag and requires an age of at least 10 seconds. A local association sets that flag, which excludes the entry from this particular search while it stays set. Other shortages, including a shortage of station details, have different branches. Ten seconds is neither a scheduled expiry nor a general minimum retention time. The replay requires explicit reuse and does not simulate pool occupancy.

Old values can matter in either direction. For example, a stored RRM bit can outlive a same-BSS read with RRM clear, or a stored zero can hide new support. This affects the first check only when the k code is set and probe upload does not already satisfy it. BTM matters to the second check when the v code is set and neither removal switch for that band suffices. MBO does not establish FT. No branch here establishes a report, movement or an over-the-air k/v/r exchange. The [RCPI method cache](#preparing-one-station-row) belongs to separate steering state.

### What the timer establishes

The maintenance callback compares whole seconds since the last **station update**. For a local associated record, age **greater than 300** triggers a refresh attempt. It does not expire the mask. For an inactive record, age **greater than a configurable limit** selects cleanup. The reviewed images initialize that limit to 30 seconds. Equality triggers neither operation. Probes can postpone a check without updating capabilities.

The timer machinery and a conditional setup path are present. A positive configured period requests a five-second initial delay and repeated checks at that period. Registration of the station handler and initial values alone do not establish that wired startup arms the sweep. Its runtime period, effective inactive limit, intervening events and success of any particular operation remain unknown.

### Replay synthetic station updates

Use one of the four [XAP build names](#control-and-report-readiness) per run. Supply only synthetic events for one AP. The numbers after the times are anonymous tracks local to the run.

```sh
node tools/lab.js roam-station xap1800gi-v1-20211202 <<'JSON'
{"events":[[0,0,"associate",1],[299,0,"repeat",2],[300,0,"check"],
           [301,0,"readFailed"],[301,0,"check"],[302,0,"refresh",2],[302,0,"check"]]}
JSON
```

The first two checks see retained RRM despite the repeat reading BTM. Only the second is due for a refresh **if** maintenance runs. The explicit successful refresh leaves only BTM at the last check. A check has no side effects. Timer activation, eligibility, report delivery and radio outcomes stay unknown.

Each event is `[seconds, track, operation]`. Append a mask (0–7, RRM 1, BTM 2, MBO 4) only for the three read operations in the first row. Use nondecreasing relative whole seconds (0–86,400), tracks 0–7, at most 128 events and 4,096 input bytes. These are lab bounds. Optional `inactiveLimit` supplies an explicit inactive threshold in the same seconds range. Omitting it leaves cleanup timing unknown.

| Operation | Supplied evidence |
| --- | --- |
| `associate`, `repeat`, `refresh` | Completed ordinary copy and bind, successful same-BSS temporary read, or successful in-place refresh, respectively. |
| `readFailed`, `probe` | Early association read failure, or a probe touching an existing record. |
| `refreshFailed`, `refreshDetached` | Early in-place error with unknown outcome, or with confirmed transition and unlink. The former discards history for this track. |
| `depart`, `listBind` | Completed departure, or the specific list update with no prior serving link and successful attachment. |
| `delete`, `allocate` | Confirm deletion, or start a fresh detached probe record, including reuse. Use explicit allocation when reusing a track for another station. |
| `gap`, `check` | Discard this track's history, or count the current inputs. `[seconds,"gap"]` discards all histories. |

Tracks start unknown. Use a gap if an update or unlink may be missing. A list bind after a gap cannot recover missing bits. After confirmed deletion it starts from zero. The output counts every explicit `check`. `absent`, `detached`, `unknown`, `initialized`, `written` and `retained` partition the total.

- `initialized`, `written` and `retained` count bound records with a known mask. These distinguish zero from allocation, an explicit copy and a copied mask retained across another event.
- `retainedRrmSet` and `retainedBtmSet` are subsets of the respective set totals. Retention alone cannot prove staleness.
- `repeats` counts differences between temporary reads and known stored bits. `maintenanceIfRun` describes conditional branches. It never schedules work.

Empty input or a run without checks returns `missing`. Invalid events, contradictory transitions and oversized inputs return `unsupported` without partial totals. Both statuses use exit 2. A valid replay returns `simulated` and exit 0.

## How a wired XAP answers a Neighbor Request

**The client asks the serving AP.** In the common named path, the AP builds the Neighbor Report from BSS records it already holds. A BSS is one wireless service instance identified by its BSSID. The critical unknown for Pipit is how a second wired AP's current BSS becomes available on the first AP, with a valid interface binding. Configuring the same network name on both APs does not establish that.

This is static evidence for the [exact builds](compatibility.md#protocol-findings-by-model) below. It covers standard and 易展 editions operating as Ethernet-connected APs. The last column applies **only to a completed, empty selection from the roaming service**. A driver scan has its own builder.

| AP | Firmware | Common selector | Empty selection at driver |
| --- | --- | --- | --- |
| XAP1800GI-PoE V1 | 1.0.9 · 20211202 | First five eligible BSSes | Stops before management transmission |
| XAP1807GC-PoE/DC V1 | 1.0.7 · 20211202 | Same | Stops before management transmission |
| XAP3000GI-PoE V1 | 1.0.13 · 20211209 | Same | Stops before management transmission |
| XAP3000GI-PoE 易展版 V2 | 1.0.3 · 20230209 | Same | Can pass a token-only response to management transmission |

Do not extrapolate the empty case by edition or to XAP1800GI 1.0.11. AP1200GI, AP306I, 7AP and other builds are outside this trace.

### From request to response

1. **Receive the request.** The driver handles a Radio Measurement action (category 5, action 4). On the normal enabled branch with valid band, peer and BSS context, a successfully parsed nonempty SSID can raise an AP-local station event carrying the interface, client, requested name and dialog token. A [k setting or capability bit](#per-bss-setup) cannot confirm this dispatch.
2. **Check the event.** The local roaming service can ignore the event. The path needs a station record, a local receiving BSS found by interface and the service running. The requested name must be nonempty, have the declared string length and match a name in the local WLAN list. A station lookup alone does not establish a current association.
3. **Select in inventory order.** The AP visits occupied device records and their linked radios and BSSes. A candidate needs a bound interface of a type other than 2. It must have a different BSSID from the receiving BSS and match that BSS's full 65-byte stored SSID field. The requested name gates the event independently. Even if a different locally listed name passes step 2, the comparison here still uses the receiving BSS. A second radio on the same unit can qualify.
4. **Keep the first five.** There is no signal ranking, replacement by a stronger late entry, or independent security, load or enabled-marker check in this selector. Upstream inventory maintenance can still affect membership. The AP copies each selected BSSID and channel, derives operating class and PHY codes and hands the list and dialog token to the driver.
5. **Build the reply.** For each entry the driver builds Neighbor Report element 52 with a 13-byte base containing the BSSID, information bits, operating class, channel and PHY. Optional subelements can follow. The management response uses category 5, action 5 and the original token. The empty case differs by build as shown above. Driver context, peer lookup, buffer allocation, transmission and client reception still need independent checks.

### Omitted and empty SSID elements

**Omission supplies the serving name. An explicit zero-length element survives the second parser as empty.** Which names the scan callback accepts then depends on the radio controls. This trace covers ordinary, well-formed requests on the following wired FIT builds. It is independent of the Join writer and the k switch.

| TL-XAP3000GI-PoE | Common named request | Omitted or zero-length element | E41 |
| --- | --- | --- | --- |
| Standard V1.0 · 1.0.13 Build 20211209 Rel.59759 | Station event, service inventory | Driver callback or per-radio scan cache. A plain empty scan can reach management submission with only the token after the action header. | Untested |
| 易展版 V2.0 · 1.0.3 Build 20230209 Rel.37843 | Same event and inventory | Independently traced the same second parser, callback, scan filter, space check and token-only path. | Untested |

**Dispatch.** In AP mode, category 5 action 4 reaches `ieee80211_rrm_recv_action`. A nonzero per-VAP guard can stop it before `ieee80211_recv_neighbor_req`. In the latter, a zero return from `Steer11kNeighborRequestHandle` ends this path. That includes missing steering context, an unsupported band or a clear per-band enable. `SteerInit` sets the two band enables and `SteerSetEnable` can change them. They are distinct from the per-BSS k setter.

With an enabled band, peer steering context and a valid main BSS, `SteerImple_11kNeighborRequestParse` needs both an SSID element and nonzero length. A named event attempt ends driver processing here. Failure to deliver the event, a stopped service or a rejected name cannot trigger a second attempt in this handler. An omitted or empty name instead reaches a second parser. Missing peer steering context or a failed main-BSS check can send even a named request there, before any service decision.

**Second parser.** It retains the dialog token. An omitted SSID uses the serving BSS's stored bytes and length. A present element up to 32 bytes records presence even at length zero. On the named bypass the supplied name survives. The RRM filter then chooses one of two paths.

- **Filter set.** The driver visits registered miscellaneous event handlers and returns, even if no handler accepts the event. The AP registration table includes `osif_recv_neighreq`, which forwards a local wireless event with the request information. This callback builds no list. No stock wired listener was verified to turn that event into a reply with a peer. It is separate from the named station event.
- **Filter clear.** `ieee80211_send_neighbor_resp` needs a management buffer. Allocation failure stops this builder. On success it writes the action header and original token before deciding whether to walk the scan database. Fresh RRM attachment clears the filter. `ieee80211_set_rrmfilter` can write it later.

Two radio flags in this builder control name replacement and scan dispatch. The reviewed attach and reset paths clear both. Their actual values at request time remain unverified. The mode names below are [fixture inputs](#compare-request-forms-offline).

| First flag | Second flag | Mode | Omitted, ordinary serving name | Explicit empty | Named bypass |
| --- | --- | --- | --- | --- | --- |
| Clear | Either | `direct` | Match serving name | Skip name comparison | Match requested name |
| Set | Clear | `restore` | Match serving name | Refill from serving BSS and match | Match requested name |
| Set | Set | `skip` | No scan walk | No scan walk | No scan walk |

**Scan selection.** The driver calls `ucfg_scan_db_iterate` for the receiving radio. `scm_iterate_scan_db` runs aging and walks the remaining lists. The request path does not start a fresh scan. The separate beacon and probe-response receive callback can queue work for `__scm_handle_bcn_probe`. Its unpack and insertion path can supply a BSSID, name, channel and Country element to the cache. Registration, reception, successful insertion, retention and coverage of a second wired AP are all dependencies.

1. `ieee80211_fill_nrinfo` first accepts stored SSID lengths **1–31 bytes**. Zero and 32 are skipped even without a name comparison. A nonzero first filter byte requires matching length and equal bytes. A zero first byte bypasses only that comparison. An empty request alone cannot establish wildcard behavior.
2. The callback builds [element 52 from the cached row](#how-the-scan-cache-describes-a-peer). It has no separate check for the receiving BSSID, physical owner, security compatibility or live service on the peer.
3. For plain requests without measurement elements the builder starts with 2,472 bytes, requires 24 free bytes for the next eligible entry and writes 23 including the IE header. After 107 such entries the next eligible row stops the walk. This bound follows from the builder alone. Actual cache occupancy remains unknown. [Embedded Measurement Requests](#measurement-requests-inside-a-neighbor-request) change the space calculation and, under additional flags, append the serving BSS itself.
4. The caller continues with the accumulated prefix even when iteration stops. A completed empty walk, a skipped walk and a failure to start the iterator can each leave only the token after the action header on the plain path. None proves an actual transmission, a matched reply or silence.

**Inference for E41.** A scan entry could describe another wired AP without a [peer interface binding](#how-a-peer-bss-reaches-the-selector) in the named inventory. It could also be stale, local or on an incompatible WLAN. Neither this possibility nor an 88/89 steering selection proves usable peer discovery. The 1800-series drivers have a separate internal table path outside this comparison.

### Measurement Requests inside a Neighbor Request

**Each retained request adds a report to every selected row.** This can cut the list short without changing the name filter or cache. A separate check can add the serving BSS last. These findings come from the wired FIT driver paths. Join settings, runtime flags and actual replies need separate evidence.

| TL-XAP3000GI-PoE | Firmware evidence | E41 |
| --- | --- | --- |
| Standard V1.0 · 1.0.13 Build 20211209 Rel.59759 | Traced the second parser, two retained slots, scan room check, report sizes and post-scan serving writer. | Untested |
| 易展版 V2.0 · 1.0.3 Build 20230209 Rel.37843 | Independently traced the same limits, type branches, local flags and write order. | Untested |

**Dispatch and retention.** In category 5 action 4, the [normal named event](#omitted-and-empty-ssid-elements) still goes to the service. Its inventory has a separate five-entry limit. Only the second parser in `ieee80211_recv_neighbor_req` handles these measurements here. This includes omitted and empty SSID elements and the named bypass. With the RRM filter set it forwards the event instead of running this builder. Allocation failure stops the builder.

Among complete Measurement Request elements (38), the parser takes the first **two** with a body of at least four bytes, in order. Shorter elements use no slot. Repeats count. It keeps the token, mode, type and fourth byte of each. The type selects the size branch. The fourth byte and further request content do not filter these scan entries. A **standalone** Radio Measurement Request (category 5 action 0) goes to `ieee80211_recv_radio_measurement_req`. Its Beacon Measurement handler is separate. A retained type 5 inside action 4 takes the generic branch below.

**Room for peers.** After the name check, `ieee80211_fill_nrinfo` tests the remaining scan budget against 24 bytes plus the checks below. Equality passes. It deducts the actual element length including the header, starting at 23 bytes plus the writes below. `ieee80211_add_nr_ie` writes [bandwidth and zero preference](#wide-bandwidth-and-candidate-preference) first, then one Measurement Report (39) per retained slot in order. Each report copies that slot's token, mode and type. All sizes below include the two-byte report header.

| Retained slot | Extra bytes required | Extra bytes written | Maximum cached rows if this is the only slot |
| --- | ---: | ---: | ---: |
| None | 0 | 0 | 107 |
| Type 8, location configuration information (LCI) | 34 | 34 | 43 |
| Type 11, civic location (LCR), data absent | 11 | 11 | 72 |
| Type 11, civic data present | 72 | 12 + `n` | 55 for `n` = 9 |
| Any other type | 5 | 5 | 88 |

Both the cached and serving writers start with an empty co-located list. LCI availability changes content without changing the 34-byte size here. For LCR, `num_ap_lcr` selects the branch. When nonzero the writer copies four bytes plus the stored length byte's value `n`. The counter is in zero-initialized storage. No ordinary stock wired path populating this data was confirmed. Keep its actual state unknown without an independent observation.

Add the costs of both retained slots. For example, type 8 followed by type 11 with confirmed absent civic data requires 69 bytes and uses 68 per row. From 2,472 bytes, 36 eligible rows leave 24. The next eligible row stops the walk. Filtered rows cost nothing. These are builder limits assuming stable inputs, independent of actual cache occupancy.

**Serving BSS last.** `ieee80211_send_neighbor_resp` checks for at least one retained request, **RTT responder enabled** and **either LCI or LCR enabled** on the VAP. The flag need not correspond to the retained type. The RTT and location branches of `ieee80211_ucfg_setparam` and `ieee80211_ucfg_rtt_params` identify the flags. They also feed Extended Capabilities bits 70, 15 and 14 respectively. An advertisement alone cannot establish their values at request time.

The check follows the scan, including a stopped, failed or skipped walk. When it passes, the local writer takes the serving BSS and current interface channel, uses the same report sequence and writes after the accumulated prefix. It neither reserves scan room in advance nor repeats the scan room check or deduplicates a cached serving row. This describes the append attempt only. Final delivery and client use remain unverified.

[Replay the cutoffs](#replay-measurement-requests-offline) and [compare matched trials for E41](testing.md#compare-embedded-measurement-requests). A serving BSSID can occur in the cache, in the final write or in both. Another radio on that same unit still cannot establish a second physical AP.

### How the scan cache describes a peer

**A selected BSSID can have an inaccurate description.** On the plain [omitted or empty scan path](#omitted-and-empty-ssid-elements), `ieee80211_fill_nrinfo` prepares a zeroed record and calls `ieee80211_add_nr_ie`. Element 52 starts with the cached BSSID, four bytes of BSSID Information, then one byte each for operating class, channel and PHY type. The named service uses a [different builder and map](#rehearse-a-neighbor-report-reply).

| Wired FIT TL-XAP3000GI-PoE | Static firmware evidence | E41 under Pipit |
| --- | --- | --- |
| Standard V1.0 · 1.0.13 Build 20211209 Rel.59759 | Traced beacon and probe unpacking, channel resolution, Country dispatch, regulatory lookup, PHY conversion and the information bits. Followed width flags, both center slots and the shared preference through the plain scan writer. | Untested |
| 易展版 V2.0 · 1.0.3 Build 20230209 Rel.37843 | Independently traced the same fields. Table selection, 2.4 and 5 GHz results, PHY and information bits agree with V1. Confirmed the same center handling, subelement order, zero preference and space accounting. | Untested |

**Channel and PHY have different inputs.** `util_scan_unpack_beacon_frame` records the fixed Capability Information and parsed elements. `wlan_scan_cache_update_callback` can replace the initial PHY mode with `wlan_scan_get_intersected_phymode`. That calculation uses the radio's channel context, supported and extended rates, and HT, VHT and HE capabilities and operation elements. `wlan_scan_get_intersected_channel` uses the parsed frequency and mode to resolve a channel, with fallback paths. The callback stores a successful result if the old object is absent or its flags differ. The reply copies the **number from the stored channel object**. Neither the [scalar frequency](#scan-cache-after-a-peer-change) nor an independently observed peer channel supplies that byte.

The **PHY byte** uses the cached driver mode directly. Modes 1, 3, 5 and 6 yield 4. Mode 2 yields 2 and mode 4 yields 1. Modes 7–14 yield 7, 15–21 yield 9 and 22–32 yield **14**. Other 16-bit values yield zero. A missing sample of the mode leaves the prediction unknown.

**Operating class** starts at zero. With no Country element it stays zero. With a parsed element (at least three payload bytes), `regdmn_get_opclass` uses the following inputs.

1. The third Country octet takes precedence. Numeric values 1, 2, 3, 4 and 5 select US, EU, JP, global and CN respectively. Otherwise the first two bytes select US, EU, JP or CN on an exact match, with global as the fallback. An unknown octet is different from a confirmed fallback.
2. The resolved channel supplies the frequency in MHz and the flags for `ieee80211_chan2mode`. `wlan_get_bw_and_behav_limit` converts **that mode** to the width and behavior mask below. These are lookup arguments. In particular 25 does not establish measured bandwidth.
3. `reg_dmn_get_opclass_from_freq_width` returns the first class with equal width, a matching primary frequency (table base plus five times a listed channel number) and a nonzero intersection of behavior masks. A completed miss yields zero. The copied channel byte plays no part in the lookup.

| Resolved channel mode on the reviewed bands | Width | Mask |
| --- | --- | --- |
| 1, 4–7, 15, 22 | 20 | 1 |
| 2, 3, 8, 23 | 25 | 1 |
| 9, 11, 16, 24, 26 | 40 | 2 |
| 10, 12, 17, 25, 27 | 40 | 4 |
| 19, 30 | 80 | 1 |
| 21, 32 | 80 | 8 |
| 20, 31 | 160 | 1 |

At 5180 MHz, mode 15 gives class 1 with CN and 115 with global. Mode 19 gives 128 on both. At 5280 MHz mode 17 gives zero with CN and 120 with global. These are firmware results for synthetic inputs. They establish neither a legal channel plan nor the actual flags, Country or mode of a wired peer.

**BSSID Information** uses little-endian bit numbering from zero. The following applies to the plain scan writer on both builds.

| Output bits | Source |
| --- | --- |
| 0–2 | Always set. Reachability and security indications alone cannot verify either property. |
| 3, 8–10, 16–31 | Always clear. |
| 4, 5, 6, 7 | Cached Capability Information bits 8, 9, 11, 12 respectively. |
| 11, 12 | Presence of cached HT and VHT Capabilities respectively. |
| 13 | Extended Capabilities payload bit 70 (byte 8, mask 64) when the element exists. Leave a short or unobserved input unresolved. |
| 14 | HE Capabilities present. |
| 15 | HE Capabilities and HE Operation both present **and** bit 16 of the HE Operation parameters clear. |

**Inference for E41.** A correct class can survive a change of primary channel. The primary can also stay fixed while width and centers change. Matching [predicted fields](#compare-a-scan-description-offline) cannot verify the independent AP's identity, WLAN, client reception or usability. The actual cache inputs, dispatch, transmission and [peer comparison](testing.md#check-the-peer-description-in-element-52) remain open. Join flags give no field values here.

### Wide bandwidth and candidate preference

On both [reviewed wired builds](#how-the-scan-cache-describes-a-peer), `ieee80211_add_nr_ie` always appends two subelements after the 13-byte base for each selected plain scan entry. A zero class or preference does not suppress them.

| Order | Subelement | Payload bytes | Contents |
| --- | --- | --- | --- |
| 1 | Wide Bandwidth Channel (6) | 3 | Width code, first center channel, second center channel |
| 2 | Candidate Preference (3) | 1 | Zero for every entry |

**Width and centers.** `ieee80211_fill_nrinfo` passes the stored channel flags to `ieee80211_rrm_get_chwidth_for_wbc`. It reads two channel numbers from the same object. The following describes ordinary successful channel-list construction. The writer copies even inconsistent values. It never recalculates centers from the class or PHY byte.

| Channel flags | Width code | Usual stored centers in order | Centers written |
| --- | --- | --- | --- |
| Legacy or 20 MHz | 0 | Primary, 0 | Both as stored |
| 40 MHz | 1 | Primary plus or minus 2 according to secondary direction, 0 | Both as stored |
| 80 MHz | 2 | Center of the primary 80, 0 | Both as stored |
| 5 GHz VHT160 | 3 | Center of the primary 80, full 160 center | **Second stored center, 0** |
| HE160 | 3 | Center of the primary 80, full 160 center | Both as stored |
| 80+80 MHz | 4 | Center of the primary 80, center of the other 80 | Both as stored |

The special copy requires the 5 GHz and VHT160 flags together. For example, at primary 36 the usual stored centers 42 and 50 give **50 and 0** for VHT160 and **42 and 50** for HE160. Both can give class 129. An unmatched flag pattern can yield width byte 255. Its occurrence on a wired peer is unverified. Missing flag evidence leaves width unknown.

**Source of the slots.** `regdmn_update_ic_channels` calls the regulatory channel parameter path (`reg_set_channel_params_for_freq` and its 2.4 GHz helper) and checks the resulting width against the requested width. A successful 5 GHz lookup uses bonded frequency ranges. Contiguous 160 saves the full center in the second slot and looks up the primary 80 for the first. `ieee80211_find_channel` can select a channel-list object during scan resolution. An existing object can also survive a flag match. Check the actual stored slots independently.

For 5 GHz the reviewed groups step by four primary channel numbers across 36–64, 100–144 and 149–177. Complete groups of two, four or eight primaries supply 40, 80 or 160 MHz midpoints respectively. For 80+80 the 5 GHz list builder tries second centers 42, 58, 106, 122, 138 and 155 and requires separation **greater than 80 MHz**. Device flags, channel state and regulatory limits can further restrict availability. A geometric match alone cannot establish that a mode or pair is available.

**Preference and space.** `ieee80211_send_neighbor_resp` sets the shared preference byte to zero before the scan walk. The callback copies it unchanged on each visit. There is no descending sequence like the [BTM request](#how-a-wired-xap-initiates-btm). Keep zero distinct from an absent subelement. The two subelements consume 5 and 3 bytes including their headers. Element 52 therefore declares 21 bytes and advances by 23 with its own header. The 24-byte room check leaves 11 of 2,472 bytes after 107 entries. A further eligible row stops the walk. Requests carrying additional measurements are outside this calculation.

Use [matched entry counts](#compare-matched-neighbor-report-entries) to compare these predictions with an existing private air capture. Keep firmware inspection, AP Join evidence and client observations separate.

### Can a serving radio hear a peer on another channel?

**Both drivers have conditional paths to scan while an AP interface is active.** A station on that radio vetoes some timer branches. Other branches can reach scan submission without that check. We have no evidence of routine off-channel coverage with clients under wired FIT control. A plain Neighbor Request reads existing results on the [scan branch](#omitted-and-empty-ssid-elements). It does not schedule any of the scans below.

| Wired FIT TL-XAP3000GI-PoE | Startup and in-service firmware evidence | Receive and reply evidence | E41 |
| --- | --- | --- | --- |
| Standard V1.0 · 1.0.13 Build 20211209 Rel.59759 | Traced automatic channel selection (ACS), background timer, CBS and Beacon Measurement through scan preparation and submission guards | Traced management delivery, radio lookup, scan insertion and the reply iterator on that radio | Untested |
| 易展版 V2.0 · 1.0.3 Build 20230209 Rel.37843 | Independently confirmed the same triggers, station check, channel lists and filters. This build also lists 155. | Independently matched the receive callback and per-radio cache index to the reply walk | Untested |

**Startup.** In AP mode an automatic channel request in `wlan_set_channel` can enter `wlan_autoselect_find_infra_bss_channel`. A resolved fixed channel takes the direct set path. An already-up interface normally skips this automatic start unless a separate radio flag is set. `wlan_cfg80211_do_acs` can also reach selection through `wlan_cfg80211_start_acs_scan` or report an existing channel. Ordinary ACS can reuse another AP interface's channel on the same radio. Even an observed startup scan says little about what the radio hears after clients associate.

**While serving clients**

| Trigger | Conditions on both builds |
| --- | --- |
| Background ACS timer | `ieee80211_acs_init` starts with the timer disabled and control flags clear. Both stock radio setup scripts read `acs_bkscanen`, `acs_scanintvl` and `acs_ctrlflags` conditionally. Once enabled, timer work can call `osif_acs_bk_scantimer_fn`. It needs an active interface, a clear radio guard and an AP interface. |
| Timer dispatch | Either of the two lowest control bits causes a station walk across interfaces first. Any station hit stops this attempt, even with bit value 4 also set. With no hit the low bits select other paths, including possible interface shutdown or HT40 coexistence work. With **both low bits clear and value 4 set**, the callback can request ordinary ACS without the station walk. Channel reuse and busy checks still apply. |
| Separate ACS report | `wlan_acs_start_scan_report` can bypass ordinary channel reuse and use a supplied list. Invocation on a serving FIT AP is unverified. The station-mode periodic scan timer does not establish an AP timer. |
| CBS background cycle | CBS initializes disabled. When enabled, the setter, AP interface start or channel setup can reach `wlan_bk_scan`. It selects an AP interface. `ieee80211_cbs_event` needs the appropriate cycle state and free ACS context. It can schedule one frequency at a time with later events advancing or retrying. No equivalent station veto was found here. |
| Separate Beacon Measurement request | Category 5 action 0, measurement type 5, can reach `ieee80211_rrm_recv_beacon_req` if the RRM path is available and free. A nonzero previous RRM tick less than 60,000 ms old suppresses a new scan. Otherwise modes 0 and 1 can reach `ieee80211_rrm_scan_start`. Table mode skips it. In AP mode the desired PHY sets band flags. The single-channel setup belongs to another mode. A requested channel alone cannot establish coverage. |

**Which channels can reach the scanner**

1. Ordinary ACS needs a free selection context, viable candidates and a nonempty scan list. The frequencies to visit can differ from the channels eligible for final AP operation. Preparation uses supplied channel restrictions or the radio's current regulatory list, with band, mode and channel lookup checks. For CBS, `ieee80211_acs_api_prepare` prefers a nonempty user list over the radio list. An unresolved or radar-marked channel is skipped in that cycle.
2. ACS, the initial CBS launch and the measurement path can call `ucfg_scan_flush_results` on the radio **before** a start succeeds. Check the effect separately. `wlan_ucfg_scan_start` can stop for missing context, connection or roaming state. `wlan_scan_start` and the queued `scm_scan_start_req` check scan permission.
3. A nonempty radio-specific custom list **replaces** the request list. Without either list the common scanner can derive one from current regulatory channels. Depending on scan type, list and policy, DFS and non-occupancy checks can remove frequencies. An empty final list stops before serialization.
4. The ordinary scan rules registered with `wlan_serialization_request` can still block this list. `mlme_scan_serialization_comp_info_cb` checks the radio's virtual interfaces. `wlan_vdev_mlme_is_scan_allowed` accepts states 0 and 5, or state 3 with substate 19. The last pair also passes `wlan_vdev_is_up`. State 4 with substate 14 passes the up check alone. One disallowed interface can block the radio. A separate rule checks a running AP channel availability check (CAC) on 5 GHz. These findings cover the normal scan type initialized here, outside the special type 4 exception. Acceptance and activation still precede `tgt_scan_start`. A target completion event cannot confirm a visit to any one channel.

**Where an actual result goes.** The management receive path through `ol_ath_mgmt_handler` can dispatch to `tgt_mgmt_txrx_rx_frame_handler`. The registered beacon and probe-response callback queues work separately from scan events. `__scm_handle_bcn_probe` looks up the physical radio from receive metadata. A [successful insertion](#scan-cache-after-a-peer-change) uses the same radio-indexed database that `ieee80211_send_neighbor_resp` walks via `wlan_vap_get_pdev` and `ucfg_scan_db_iterate` **if the receiving radio serves the request**. No transfer from a different radio was established.

**Inference for E41.** A peer on the serving channel could be learned without going off channel. For a different channel, establish an actual visit, delivery of the peer's frame on that radio, insertion and a surviving eligible row separately. Neither a Join flag, registration or telemetry for 155/156, nor an 88/89 steering decision supplies these observations. The effective FIT settings, dwell, service continuity and [matched client reply](testing.md#neighbor-reports-across-channels) remain unknown.

### Does a peer survive scan completion?

**A peer can remain eligible on both builds.** The reviewed completion and home-channel events do not themselves clear the database. A later scan can clear it before that scan even starts. A cache walk during completion can also expire an entry before the [Neighbor Request](#omitted-and-empty-ssid-elements). These are firmware paths. Neither Join nor a completion indication establishes retention under Pipit.

| Wired FIT TL-XAP3000GI-PoE | Completion and return | Invalidation | E41 |
| --- | --- | --- | --- |
| Standard V1.0 · 1.0.13 Build 20211209 Rel.59759 | Traced event selection, target dispatch, ACS, CBS and RRM callbacks and the AP channel setter | Traced pre-start flushes, a pending ACS report, valid-entry traversal and intervening aging | Untested |
| 易展版 V2.0 · 1.0.3 Build 20230209 Rel.37843 | Independently matched those events and callbacks. An extra scan hook follows the pending-report check. Its wired FIT effect is unknown. | Independently confirmed the same flush order, invalidation and read-time checks | Untested |

**What the events establish**

1. The ordinary [AP scan paths](#can-a-serving-radio-hear-a-peer-on-another-channel) inherit separate home-channel and completion notifications from `ucfg_scan_psoc_open` through `wlan_scan_init_default_params`. The target interface requests and decodes them separately. Neither a home indication nor a foreign-channel exit establishes a final return or resumed client service. Startup ACS can select a new operating channel.
2. `tgt_scan_event_handler` queues event work. `scm_scan_event_handler` checks the active scan, scan ID and requester before dispatch. A home event can reach listeners without ending the scan. Completion, dequeue and start failure can remove the serialized command. Removing that command and freeing a queued event or received frame are separate from invalidating a linked entry.
3. Check the completion **reason**. A rejected queued start can generate a local completion with internal failure. A failed target start in `scm_scan_serialize_callback` can generate one with cancellation. Neither requires a successful scan. Beacon and probe-response work is posted separately. Independent observations of reception, return and completion cannot order the actual insertion against a flush or selection.

**What can change the result**

| Point in processing order | Effect on the serving radio |
| --- | --- |
| Before a new start | Ordinary ACS and ACS reports after list preparation, the first CBS launch in a cycle and the RRM measurement scan can call `ucfg_scan_flush_results` with no filter before starting. They proceed without testing its result. A later failure cannot undo a completed flush. Earlier guards can stop the attempt before the flush. The later CBS steps reviewed do not repeat that initial flush on every frequency. |
| During completion | Successful completion can run `scm_11d_decide_country_code` before listener dispatch when host country processing applies. Successful ACS processing, CBS ranking and a pending RRM beacon report can each walk the scan database. Each such walk can run [ordinary aging](#scan-cache-after-a-peer-change). A pass that removed a row still matters if the limit or exemption changes later. |
| At ACS handoff | A failed ACS report request can leave a pending flag. After clearing the busy state, `ieee80211_acs_scan_evhandler` can retry that report. If the new attempt reaches its pre-start flush, it can invalidate the preceding scan's results. A channel change with CBS enabled can also lead to a new cycle. |
| Channel setting or reset | ACS callbacks can use `wlan_set_ieee80211_channel` without an unconditional database flush. Separately, `ieee80211_ucfg_set_freq_internal` has an AP path that flushes after its channel checks and before applying the change. A qualifying PHY-mode change and `ic_reset_params` can also flush. The valid-channel filter can invalidate rows whose stored frequency is missing from its list, but no invocation from ordinary return was verified. |

**When removal counts.** `scm_flush_results` needs valid radio and scan context. A null filter visits all valid entries on that radio. With a filter only matches are invalidated. The walk clears validity under the database lock and drops a reference. A fresh iterator skips invalid entries even if their storage remains referenced. The lock does not cover the entire walk or a reply callback already holding a row. An overlapping insertion or selection requires ordering evidence. A later successful link can repopulate the cache.

**Inference for E41.** With a complete interval from insertion to the iterator, no intervening invalidation and a surviving row, the normal name and space checks can still select the peer. [Replay that order](#replay-scan-completion-and-return) independently of scan progress. Only a [matched reply and a current usable peer](testing.md#neighbor-reports-across-channels) can establish the hardware result.

### Scan cache after a peer change

**A channel change can replace a row. A visible rename can leave two rows for one BSSID.** These are static findings for ordinary infrastructure BSSes on the [driver scan path](#omitted-and-empty-ssid-elements). The [named service inventory](#how-a-peer-bss-reaches-the-selector) has separate records and aging. The Join flags and a successful WLAN edit cannot establish cache freshness.

| Wired FIT TL-XAP3000GI-PoE | Receive and update | Before the reply | E41 |
| --- | --- | --- | --- |
| Standard V1.0 · 1.0.13 Build 20211209 Rel.59759 | Traced beacon and probe delivery, channel resolution, duplicate matching and insertion | Traced the configured age test, exemption, valid list traversal and channel read | Untested |
| 易展版 V2.0 · 1.0.3 Build 20230209 Rel.37843 | Independently found the same receive guards, first match and replacement order | Independently confirmed the same timer source, exemption and selector reads | Untested |

**What changes the cache**

1. `ucfg_scan_psoc_enable` registers `tgt_scan_bcn_probe_rx_callback` for both frame types. The callback can queue work for `__scm_handle_bcn_probe`. Queue, allocation and unpack failures can stop it. `util_scan_unpack_beacon_frame` records the frame's BSSID, name when visible, frequency and local processing time. A flagged channel mismatch or disabled frequency can drop the update before lookup. The two drop controls initialize enabled. Their runtime values and successful reception on the serving radio remain unknown.
2. In that radio's BSSID bucket, `util_is_scan_entry_match` checks the same BSSID and matching visible name bytes for ordinary infrastructure entries. The channel is outside this comparison. A hidden name on either side can match the first such BSSID. A hidden update can inherit the old visible name **and its old name timestamp** while advancing the entry timestamp. A later visible observation can fill a hidden row.
3. A successful match inserts the new node before the old one and invalidates the old node. Iteration skips invalid nodes even if another reference delays freeing them. A different visible name appends to the bucket, even at equal length. There is no newest-only or same-BSSID suppression in `ieee80211_fill_nrinfo`. A request for the former name can still select the older row. A walk without name comparison can include both.
4. A failed node allocation leaves the prior match valid **unless separately removed**. At a count of 1,024 or more the handler can invalidate an oldest entry before allocating. A flush can also remove records. A failed update alone proves neither retention nor loss. A change at the other AP by itself establishes no local update.

**Which channel matters.** The radio attach path registers `wlan_scan_cache_update_callback`. Before duplicate handling it can resolve a channel object using the parsed frequency and PHY. Later, for a matching beacon with neither DS Parameter Set nor HT Operation information, a different frequency and signed RSSI below −80, the handler restores the old numeric frequency. This write leaves the earlier channel object alone. Probe responses skip this correction. The reply reads the channel number from the object and consults the current record's Country element for class. A numeric frequency alone cannot establish the channel returned.

**When aging removes a row.** `scm_iterate_scan_db` calls `scm_age_out_entries` before walking the lists. A Neighbor Request starts no scan here. The first entry with MLME state 2 provides a six-byte group comparison from the Multiple BSSID information. Matching groups skip the age test. The field can be zero when the information is absent, and the comparison has no nonzero guard. Whether such a reference exists in an ordinary wired FIT session is unknown.

For other entries the pass invalidates a row when unsigned 32-bit **now minus entry timestamp is greater than or equal to the active limit**. Both times come from `qdf_mc_timer_get_system_time`, which uses wall-clock milliseconds. Clock changes and wrap can affect the subtraction. The older name timestamp does not enter this test. Both builds initialize `gScanAgingTime` to 30 seconds before configuration. `ucfg_scan_psoc_open` converts it to milliseconds and `wlan_scan_set_aging_time` accepts up to 200,999 ms. The initializer supplies no guaranteed lifetime, periodic purge or observed setting.

**Independent check for E41.** The selector has no second freshness check. `get_scan_result` can report a BSSID, name and channel without either timestamp. A separate TP-Link listing uses `scm_scan_entry_is_outdated` to skip an older row if another row for that BSSID has a greater timestamp. The reply path omits this test. Listing the cache can itself invoke aging. No reviewed listing establishes the exact pre-reply state. [Compare the peer and the matched response independently](testing.md#neighbor-reports-after-a-peer-change). Even a recent row can contain a stale name or describe an incompatible WLAN.

### Which neighbors can be present

Local interface enumeration and an operational-BSS information handler both reach BSS allocation on all four builds. The latter is reached from a device topology response. It looks up or creates the radio and BSS, updates the stored name and can bind an existing wireless interface by address and copy its channel. A new BSS without that binding cannot pass the selector. This establishes a possible source of records. It does **not** establish that a pair of independently Ethernet-managed APs will exchange or maintain these records under R5010 or Pipit.

The refresh marks seen records with the current device generation. Its aging pass can clear the enabled marker of an older record in place. Neither the iterator nor the selector tests that marker. **If the record remains linked and bound**, it can still consume one of five positions. Other cleanup or changes to the binding can prevent this. No stale lifetime or actual stale reply has been established.

**Keep controller selection separate.** R5010 processes station measurements in 88 and constructs a per-station selection in 89. On [all four reviewed XAP receiver paths](#how-a-wired-xap-initiates-btm), 89 feeds a station steering event. The Neighbor Request handler walks the AP's BSS inventory independently. No direct input from 88, 89 or the separate 93 radio measurements was found in this reply builder. Element 87 carries settings. None of these elements proves an over-the-air request, reply or client move. See [stock AC selection](#how-the-stock-controller-chooses-neighbors) for the separate six-radio limit.

### How a peer BSS reaches the selector

**Ordinary wired FIT mode.** The local WLAN scan can supply a second BSSID on the serving AP. The named reply service can use a peer BSS **if the serving AP already has the necessary records**. No path was verified from two independent wired adoptions, a Join flag or an R5010 WLAN assignment to creation and maintenance of that peer inventory. Pipit has no verified way to populate it. The following results are static firmware evidence, independent of the [Join and setup checks](#per-bss-setup).

| TL-XAP3000GI-PoE | Binding and channel | Removal | E41 |
| --- | --- | --- | --- |
| Standard V1.0 · 1.0.13 Build 20211209 Rel.59759 | Same-device wireless lookup, copied BSS channel, live interface type and media | Aging retains the link. Owner deletion removes it from the walk. | Untested |
| 易展版 V2.0 · 1.0.3 Build 20230209 Rel.37843 | Independently traced the same lookup, copy and selector reads | Same aging and owner deletion behavior | Untested |

**Local service.** On both builds `wlan_netif_scan_bss` looks up local wireless interfaces by address and can bind them to local BSS records. During FIT configuration load, `wss_steer_config_load` checks the local list for any BSS marked enabled and reads a separate four-byte band setting. When its first byte is 1 and no local BSS is marked enabled, `wss_steer_start` can stop before setting the running flag checked by the reply handler. Other startup conditions still apply. Neither a k switch change nor a successful local scan confirms that the service is running or a peer was learned.

The peer trace begins **inside the inventory consumer**. It describes conditional updates on the serving AP. It does not establish delivery between wired APs.

1. **Find the owner.** The reviewed handler requires vendor and device information. It looks up an occupied device record by address and exits this path on a miss. It can look up or allocate an interface on that device by address and media class. Wireless class 1 carries the interface type, media and channel. The interface list is separate from the BSS list.
2. **Visit the BSS.** With operational BSS information, `map_handle_operational_bss_info` looks up or allocates the radio, then looks up the BSSID on that radio. A successful new allocation links a zeroed slot with a name and radio but no interface binding. The allocator checks eight slots per radio. A failed allocation supplies no new candidate. A completed visit replaces the stored name, sets the enabled marker and records the generation.
3. **Bind and copy.** `device_lookup_iface_class` searches that owner's interface list for the BSSID as the interface address **and** class 1. A match stores the pointer and copies the interface channel to the BSS. A miss skips both writes. A new record stays unbound. An older record can keep its previous pointer and channel even as its name and marker change. The same-band scan in `map_wlan_radio_scan_bind_ifaces` sets the interface's parent radio only. It cannot bind a BSS to that interface.
4. **Read the right channel.** The selector reads the type and media through the bound interface, but uses the BSS channel for both the channel and operating class. An interface update alone can therefore change the type check or PHY while leaving an old channel in the reply. A later matching visit copies the channel again. Separately, `map_wlan_radio_update_channel` can write a positive channel across a radio's linked BSSes. The reviewed local channel-change path starts from the serving AP's own interface. No equivalent refresh of a peer was established from that local change.
5. **Check withdrawal.** If operational BSS information is absent, this handler skips the visit and its aging pass. After a completed pass, `device_purge_aged_bss` clears the enabled marker on a generation mismatch and advances the stored generation. It leaves the name, binding, channel and link in place. A changed name that fails comparison, type 2, a missing binding or an unlinked record can exclude a candidate. Deletion of an occupied nonlocal owner clears the occupancy check used by the iterator and `device_free_instance` clears the embedded records. No per-BSS unbind, unlink deadline or guaranteed owner deletion after a wired WLAN change or rejoin was established.

**Inference.** A retained record with a still-valid pointer could displace a current peer from the first five. An observed old channel could also reflect an old interface sample. Neither result identifies the cause without intermediate evidence. Check the [actual peer and reply](testing.md#neighbor-reports-after-a-peer-change) independently.

### Rehearse a Neighbor Report reply

Use `node tools/lab.js roam-reply XAP_BUILD` with anonymous synthetic JSON on standard input. Use the [exact build IDs](#compare-wired-builds). The replay starts at the request hook under the normal driver preconditions above. It neither constructs frames nor contacts an AP.

```sh
node tools/lab.js roam-reply xap1800gi-v1-20211202 <<'JSON'
{
  "request":"listed", "ignored":false, "stationFound":true,
  "receivingBssFound":true, "running":true,
  "bsses":[
    {"iface":0, "origin":"receiver"},
    {"iface":1, "origin":"same_ap", "sameSsid":true, "channel":1, "media":3},
    {"iface":0, "origin":"other_ap", "sameSsid":true, "channel":36, "media":5}
  ]
}
JSON
```

- `request` describes the requested name after parsing. Use `listed` or `unlisted` for an ordinary nonempty name with a known local membership result. Use `omitted` or `empty` for the two cases outside the common path. Do not guess the membership result for full-width, embedded-NUL or ambiguous names.
- The four boolean fields describe the event checks above. Supply `bsses` in traversal order. Use `iface` 0 or 1 for the reviewed host and guest types, 2 for the excluded type or `"unbound"` for a confirmed absent binding. `origin` distinguishes the receiver BSSID, another BSSID on the same AP and an entry on a different AP. `sameSsid` is the stored-field comparison against the receiver. Optional `enabled` is the inventory marker, independent of binding.
- Optional `channel` and `media` are byte codes. For the reviewed builder, channels 1–13, 14, 16, 36–48, 52/56/60/64, 100–140 in steps of four and 149–169 yield classes 81, 82, 112, 115, 118, 121 and 125 respectively. Other bytes yield 255 and still take a position. Media codes 0, 1/2, 3/4, 5 and 24 yield PHY 2, 4, 7, 9 and 11 respectively, otherwise 0. These mappings reproduce the selector's byte handling without validating regulatory availability or the client's capabilities.
- A missing or null observation stays unknown. An uncertain eligible position before the limit makes the selection unknown. `entries:null` means no list established. `entries:[]` means a completed empty selection. Here the example yields two possible entries, one per unit. `observedReply` and `usablePeer` always remain null.
- The [synthetic cases](../tests/lab-reply.js) cover 64 inventory rows and 8,192 bytes, both lab bounds. Extra fields, invalid values and excessive input are unsupported. Never supply identifiers, names, raw frames or controller reports.

### Compare request forms offline

On the two [XAP3000GI builds](#omitted-and-empty-ssid-elements), supply `driverPath` for a request with at most one SSID element. Start with the plain case below. To compare additional elements, use [the measurement replay](#replay-measurement-requests-offline). Without it, `empty` and `omitted` still return `outside_common_path`. That result leaves the driver branch unresolved.

```sh
node tools/lab.js roam-reply xap3000gi-v2-20230209 <<'JSON'
{
  "request":"empty",
  "driverPath":{
    "hook":"normal", "rrmFilter":false, "frameAllocated":true,
    "radioMode":"direct", "servingBytes":6,
    "scan":[
      {"nameBytes":6, "sameName":false, "origin":"same_ap", "channel":1, "countryPresent":false},
      {"nameBytes":6, "sameName":true, "origin":"other_ap", "channel":36,
       "countryPresent":true, "classResult":115},
      {"nameBytes":32}
    ]
  }
}
JSON
```

Expect `scan_complete` with two entries and classes 0 and 115. Change only `request` to `omitted` to keep just the second entry. With `empty` and mode `restore` the same name comparison applies. For a named control add this `driverPath` to the [inventory example](#rehearse-a-neighbor-report-reply) on either reviewed XAP3000GI build. The named event uses `bsses` and ignores `scan`. An `unlisted` event stops at the service.

| Input under `driverPath` | Supplied evidence |
| --- | --- |
| `hook` | `normal` means the enabled hook with valid band, peer and main BSS. `action_blocked` and `inactive` stop at the action guard and inactive hook respectively. `no_peer` means missing steering context for the peer. `other_bss` means the main-BSS check failed. These last two use the second parser even for a named request. |
| `rrmFilter`, `eventHandler` | With the filter set, supply true for a registered wireless event callback or false for no listener. A missing observation is unknown. Neither case runs the scan builder. |
| `frameAllocated`, `radioMode` | With the filter clear, supply management buffer allocation success and the observed pair of radio flags as `direct`, `restore` or `skip` per the table above. |
| `servingBytes`, `requestedBytes` | Stored serving name length (0–32), or the requested length (1–32) for a named bypass. Use byte lengths, with ordinary nonzero first bytes for nonempty names. A zero-length filter skips name comparison. |
| `coverage` | Optional [earlier opportunity to hear one peer](#replay-channel-coverage). Independent of the cache walk. |
| `measurements` | Optional [ordered element lengths, types and local flags](#replay-measurement-requests-offline) for the driver builder. The normal named service ignores these. |
| `scan` | Up to 128 synthetic rows in callback order as post-aging snapshots or [cache histories](#replay-a-scan-cache-history). `[]` confirms a completed empty walk. `"unavailable"` confirms the iterator failed before visiting any row. Leave a missing or incomplete sample unknown. |
| Each scan row | `nameBytes` is 0–32. `sameName` compares bytes with the effective filter at equal length. Optional `origin` and `channel` describe the record independently. If `countryPresent` is true, `classResult` can supply a synthetic regulatory result. Omit it when unknown or when using the [field comparison](#compare-a-scan-description-offline). An absent Country element leaves class zero. |

The output `driverPath` separates the original form, parsed name source and scan filter. `scan_limit` retains the prefix. `scan_skipped` and `scan_unavailable` leave `entries` null, even if a token-only submission is possible. `scan_complete` with `entries:[]` records a completed empty selection. No result supplies an observed reply or proves a usable peer.

### Replay measurement requests offline

Use the same `driverPath.scan` for each comparison on `xap3000gi-v1-20211209` and `xap3000gi-v2-20230209`. Omitting `measurements` models a plain request. Supply it only for [Measurement Requests inside a Neighbor Request](#measurement-requests-inside-a-neighbor-request). Use synthetic lengths and flags only.

```sh
node tools/lab.js roam-reply xap3000gi-v1-20211209 <<'JSON'
{
  "request":"omitted",
  "driverPath":{
    "hook":"normal", "rrmFilter":false, "frameAllocated":true,
    "radioMode":"direct", "servingBytes":6,
    "measurements":{
      "elements":[{"type":8,"length":4},{"type":11,"length":6}],
      "rttResponder":true, "lciEnabled":true, "civicPresent":false
    },
    "scan":[
      {"nameBytes":6,"sameName":true,"origin":"receiver","channel":36},
      {"nameBytes":6,"sameName":true,"origin":"same_ap","channel":1},
      {"nameBytes":6,"sameName":true,"origin":"other_ap","channel":36}
    ]
  }
}
JSON
```

Expect three cached `entries` in order. Under `driverPath.measurements`, `types` is `[8,11]`, `requiredBytes` is 69 and `entryBytes` is 68. The scan leaves 2,268 bytes in `remainingBytes`. `appendServing` is true and `servingEntry` represents the separate final write, outside that count and budget. Its channel and class remain unknown. Both cached and appended entries declare length 66 with reports of length 32 and 9 after the two plain subelements.

- `elements` lists up to eight complete element 38 bodies in order. Supply the body `length` and `type` as byte counts and codes. A body shorter than three bytes cannot supply a type. Eight is a fixture bound. The parser keeps only the first two bodies at least four bytes long. Unknown length before the cutoff leaves parsing unresolved. Never supply tokens, names, coordinates or report content.
- Supply `civicPresent` independently of the enable flags. False means confirmed absence. When true, supply `civicLength` for the stored length byte. The fixture covers 0–60 so that four bytes plus this length fit within the reviewed 72-byte check including report overhead. Larger cases are unsupported. A missing size leaves a dependent selection unknown.
- Repeat with `empty`, then change `rttResponder` to false. The cached prefix stays fixed. Only the append disappears. With `rttResponder` true and both `lciEnabled` and `lcrEnabled` unknown, `appendServing` stays null. A completed empty walk can still have an append. A skipped or unavailable walk keeps `entries` null.
- Run `node tests/lab.js` for [the boundary fixtures](../tests/lab-reply.js). With the same 108 eligible rows the example retains 36. Delete `measurements` for 107. With just type 11, `civicPresent` true and `civicLength` 9, row 55 meets the 96-byte check exactly, uses 44 bytes and leaves 52. Row 56 stops the walk. The output never establishes a matched reply or peer usability.

### Compare a scan description offline

Use `description` for one anonymous `other_ap` candidate on either reviewed XAP3000GI build. The second AP's current values are independent comparison inputs. Neither a mismatch nor an unknown field removes the candidate.

```sh
node tools/lab.js roam-reply xap3000gi-v1-20211209 <<'JSON'
{
  "request":"omitted",
  "driverPath":{
    "hook":"normal", "rrmFilter":false, "frameAllocated":true,
    "radioMode":"direct", "servingBytes":6,
    "scan":[{
      "origin":"other_ap", "nameBytes":6, "sameName":true, "channel":36,
      "countryPresent":true,
      "description":{
        "country":"CN", "countryThird":32, "channelMHz":5180, "channelMode":15,
        "center1":36, "center2":0,
        "phyMode":15, "capabilities":6400, "ht":true, "vht":true,
        "extendedBit70":false, "he":false
      },
      "currentChannel":36, "currentClass":1, "currentPhy":9, "currentInfo":6359,
      "currentWidth":20, "currentCenter1":36, "currentCenter2":0
    }]
  }
}
JSON
```

Expect class 1, channel 36, PHY 9 and BSSID Information 6359. Each scan entry reports `length` 21 and two [subelements](#wide-bandwidth-and-candidate-preference) in order. Here the width code is 0, the centers are 36 and 0, and preference is 0. All `matchesCurrent` fields are true. Repeat with `empty`. Try each of these changes separately.

- Change only `currentChannel` to 40 to show a channel mismatch. The entry stays selected.
- Keep primary 36 and change `currentWidth` to 80, `currentCenter1` to 42 and `currentClass` to 128. The old description still passes `channelChecks`. Three `matchesCurrent` fields now disagree. Then simulate a replacement by changing `channelMode` and `phyMode` to 19 and `center1` to 42. The checks agree again.
- Remove `center1` to leave the first center unknown. Set it to 42 on the original 20 MHz record for a definite mismatch. No check repairs a missing or inconsistent value.
- Change `countryThird` to 4 for class 115, or remove it for an unknown class. To model a confirmed absence of Country, set `countryPresent` false and remove both Country inputs. Class becomes zero while both subelements remain.

| Synthetic input | Meaning |
| --- | --- |
| `country`, `countryThird` | With `countryPresent` true, give the two-byte comparison outcome (`CN`, `US`, `EU`, `JP` or `other`) and third octet (0–255). `classTable` reports the [selected lookup](#how-the-scan-cache-describes-a-peer). A known selector 1–5 suffices on its own. Do not mix `description` with `classResult`. |
| `channelMHz`, `channelMode`, `phyMode` | Supply resolved frequency and mode separately from the cached 16-bit mode for PHY. Class lookup covers 2400–2500 and 4900–5900 MHz and the resolved modes above. Other frequencies or unresolved modes leave class unknown. No fallback from `channel` or a history's `frequency`. |
| `center1`, `center2` | Stored channel-object bytes before any VHT160 conversion. Give an explicit zero for a known unused slot. The fixture uses `channelMode` for the ordinary resolved flag combinations above. Omit it for unresolved flags. The fixture accepts no width or preference override. |
| `capabilities`, `ht`, `vht`, `he` | Synthetic 16-bit Capability Information and three booleans for the respective capability elements. |
| `extendedBit70`, `heOperationBit16` | Supply the extended bit as a boolean (false also for confirmed element absence). Give the HE Operation parameter bit as a boolean or `"absent"` when the element is known to be missing. Omit unresolved values. |
| `currentChannel`, `currentClass`, `currentPhy`, `currentInfo` | Independently expected nonzero bytes and unsigned 32-bit information value for the current peer. Leave unavailable comparisons out. For a [cache history](#replay-a-scan-cache-history), put these on the history and `description` on each linked event. A replacement gets its own inputs. |
| `currentWidth`, `currentCenter1`, `currentCenter2` | Current peer width (20, 40, 80, 160 in MHz or `"80+80"`) and expected center bytes in reply order, based on independent peer evidence. Use the peer's verified mode for the 160 MHz layout. Put these on the snapshot or history alongside `currentChannel`. |

`channelChecks` tests the prediction internally. `primaryFrequency` compares the copied primary with `channelMHz`. `centers` checks the emitted pair against the primary, width and direction in the channel-list rules. `operatingClass` checks a nonzero class by repeating the lookup for that primary and reported width, using the first center for 40 MHz direction. Missing inputs leave the affected check null. These results are independent of `matchesCurrent`.

`bssidInfo.known` is the unsigned mask of established bits. `set` contains the asserted subset. A known disagreement gives false even with gaps. Agreement requires all 32 bits, otherwise the comparison stays null. With `description:{}` only the fixed information bits are known and width and centers are unresolved. Use synthetic values only. `observedReply` and `usablePeer` remain null for every prediction.

### Replay channel coverage

On either XAP3000GI build, compare [an earlier scan attempt](#can-a-serving-radio-hear-a-peer-on-another-channel) with an independent cache sample. This synthetic example includes a scan completion but leaves the visit and the cache unknown.

```sh
node tools/lab.js roam-reply xap3000gi-v2-20230209 <<'JSON'
{
  "request":"omitted",
  "driverPath":{
    "hook":"normal", "rrmFilter":false, "frameAllocated":true,
    "radioMode":"direct", "servingBytes":6,
    "coverage":{
      "source":"background_acs", "sameRadio":true, "triggered":true,
      "controlBits":4, "stations":true, "acsBusy":false, "reused":false,
      "prepared":"includes", "custom":"none", "allowed":true,
      "interfaces":[{"state":3,"substate":19}], "apCac":false,
      "submitted":true, "completed":true
    }
  }
}
JSON
```

Expect `driverPath.coverage.eligible:true`, `completed:true`, `stage:"unknown"` and top-level `entries:null`. Add `"visited":true, "frame":"probe", "linked":true` inside `coverage` for a confirmed synthetic link. The selection stays unknown until you supply `driverPath.scan` separately. Try a [cache history](#replay-a-scan-cache-history) and then change only `controlBits` to 5. The station check stops the new attempt. An independently retained row can still qualify.

| Input inside `coverage` | Synthetic evidence |
| --- | --- |
| `source`, `sameRadio` | Choose one source below. Compare the receiving or scanning radio with the radio serving the request. A different radio stops this comparison. |
| `home` | Supply `sameChannel` for ordinary reception on the home channel. Omit all scan controls. |
| `startup_acs`, `background_acs`, `acs_report`, `cbs` | Supply `acsBusy`. The first two also take `reused` for an existing channel used without a scan. For the timer supply the three low `controlBits` (0–7) and `stations` for a station hit where checked. `other_control` leaves eligibility unknown. For one CBS step supply `resolved` and `radar` for the candidate frequency. |
| `beacon_measurement` | Supply `recent` for the RRM tick check and `mode` 0, 1 or 2. This requires a separate measurement event. |
| All scan sources | `triggered` records entry into the relevant path after its initial enable and context checks. Use false for a confirmed non-start such as a disabled timer. `prepared` is `includes` or `excludes` for the peer frequency in the initial list, or `empty` for failed list preparation. `custom` is `none`, `includes` or `excludes`. For a measurement without a custom list supply the radio fallback list comparison in `prepared`. |
| Submission checks | `allowed` means the frequency survives the remaining scan filters. Supply `interfaces` as a complete synthetic set of 1–16 virtual interface states on this radio and `apCac` for the running AP CAC check. Leave missing states unknown. The size bound is for the fixture. |
| Scan progress | `eligible` describes this opportunity only. Supply target submission `submitted`, scan completion `completed` and a confirmed channel visit `visited` independently. A link can precede completion. |
| Completion and return | Optionally record a matched local `callbackReason` of `success`, `cancelled`, `internal_failure` or `timed_out`. A failure callback can precede target submission. `homeEvent` records the driver's home-channel indication and `backOnChannel` an independent observation on the serving channel. These observations and `completed` remain visible even with gaps in the start path. None changes the cache. |
| Any source | `frame` is `beacon`, `probe` or `none` for a confirmed miss. `linked` records insertion success or failure. Leave missing observations out. A stop or unknown prerequisite prevents attributing a link to this opportunity. |

The comparison runs only on the scan branch. It never adds or clears a row, starts a scan or sets `observedReply` or `usablePeer`. Top-level `scan_complete` describes completion of the **cache walk**.

### Replay a scan cache history

A history in `driverPath.scan` represents one peer BSSID on the receiving radio. Supply adjacent records for that BSSID in the [scan order above](#scan-cache-after-a-peer-change). Mix histories with post-aging snapshots only when their relative order is known. Use synthetic observations on either XAP3000GI build.

```sh
node tools/lab.js roam-reply xap3000gi-v1-20211209 <<'JSON'
{
  "request":"omitted",
  "driverPath":{
    "hook":"normal", "rrmFilter":false, "frameAllocated":true,
    "radioMode":"direct", "servingBytes":6,
    "aging":{"nowMs":1999,"limitMs":1000},
    "scan":[{
      "origin":"other_ap", "nameLengths":[6,6], "filterName":0,
      "currentName":1, "currentChannel":40, "ageExempt":false,
      "events":[
        "absent",
        {"event":"beacon_linked","name":0,"atMs":1000,"channel":36,
         "countryPresent":true,"classResult":115},
        {"event":"probe_linked","name":1,"atMs":1800,"channel":40,
         "countryPresent":false}
      ]
    }]
  }
}
JSON
```

Expect two records in `driverPath.histories[0]`. The old name still matches the serving name, so only channel 36 reaches the selector's output. With `request:"empty"` both channels appear. At `nowMs:2000` the old row ages out and the omitted request has an empty selection. Change the probe response's name to 0 to rehearse a channel change alone, and set `currentName` to 0 for the independent comparison.

| Input | Meaning |
| --- | --- |
| `nameLengths` | Up to 16 distinct visible names represented by byte lengths 1–32. Index from zero. Equal lengths at different indices mean different bytes. Use ordinary nonblank names. |
| `filterName`, `currentName`, `currentChannel` | Compare a slot with the effective filter and independently with the peer's current name. Use `"other"` for a known different name. The current channel is also independent. Neither current value changes selection. |
| `events` | Up to 16 events in database processing order through selection. `"absent"` establishes an empty baseline for this BSSID. `"gap"` loses completeness until another confirmed absence or full flush. `{"event":"removed","name":0}` confirms removal of one stored name. |
| `"beacon_linked"`, `"probe_linked"` | A completed cache insertion from that frame, including normal replacement on a match. Supply the name index or `"hidden"`, local entry time `atMs`, resolved `channel` and optional Country and class fields or [description inputs](#compare-a-scan-description-offline). A frame sighting alone is insufficient. |
| `frequency`, `channelInfo`, `rssi` | Optional parsed frequency in MHz, presence of either DS Parameter Set or HT Operation information, and signed receive level. These rehearse the later numeric correction separately from the resolved channel. |
| `"rejected"`, `"allocation_failed"` | A confirmed stop before cache mutation, or a failed node allocation. Record any prior eviction separately. Use a gap for uncertain outcomes. |
| `aging`, `ageExempt` | For the final walk use a common clock sample `nowMs`, an independently supplied `limitMs` (0–200999) and a known exemption result per history. Times are unsigned 32-bit milliseconds. An unknown that affects membership leaves it unresolved. |
| `"flush"`, `"age_pass"` | Optional [intervening operations](#replay-scan-completion-and-return) before the final walk. |

The 128-row lab bound counts at least one row per history and reserves space for every name slot. The byte limit stays at 8,192. The summary distinguishes `absent`, `aged_out`, `present` and `unknown`. Compare `ageMs` with `nameAgeMs` on hidden updates. Records show the last change, aging decision and independent channel and name comparisons. A filtered or expired row need not appear in `entries`. All results are simulated. Actual replies and peer usability remain unknown.

### Replay scan completion and return

Use only synthetic histories with a known processing order. The following example has a confirmed full flush, a later insertion and an intervening cache walk. The earlier walk retains the peer at age 800 ms. At selection the row is still within the supplied limit. Run it on both reviewed XAP3000GI profiles.

```sh
node tools/lab.js roam-reply xap3000gi-v1-20211209 <<'JSON'
{
  "request":"omitted",
  "driverPath":{
    "hook":"normal", "rrmFilter":false, "frameAllocated":true,
    "radioMode":"direct", "servingBytes":6,
    "aging":{"nowMs":1900,"limitMs":1000},
    "scan":[{
      "origin":"other_ap", "nameLengths":[6], "filterName":0, "ageExempt":false,
      "events":[
        "absent",
        {"event":"flush","sameRadio":true,"outcome":"all"},
        {"event":"probe_linked","name":0,"atMs":1000,"channel":40},
        {"event":"age_pass","nowMs":1800,"limitMs":1000,"ageExempt":false}
      ]
    }]
  }
}
JSON
```

Expect channel 40 with either `omitted` or `empty`. Add the [coverage example](#replay-channel-coverage) with `"homeEvent":true` and `"backOnChannel":true`. Keep those observations fixed while varying only the history.

* Move the flush **after** the link to produce an empty walk. A later link can add the peer again. For a new scan with `submitted:false`, compare the same full flush with `outcome:"stopped"` for a confirmed stop before mutation. A failed start alone tells you neither outcome.
* Supply `sameRadio:false` for another radio or `outcome:"no_match"` for a filter known to exclude every name in this history. Both leave its rows alone. For a targeted removal use `removed`. Omit an uncertain flush outcome. Use `all` only for a confirmed complete flush without overlapping writers. Include its effect in each affected history.
* Change only the earlier `age_pass.limitMs` to 800. This removes the peer before the final walk. Supply the clock, limit and exemption for each actual pass independently. Completion alone cannot establish a pass.
* Append `"gap"` for missing coverage through selection or uncertain ordering with the reply iterator. Expect `entries:null`. Do not sort asynchronous observations by log time to create a history.

`driverPath.histories[].passes` gives the zero-based event position, operation, result and removed count where known. A later `present` state can represent reinsertion. A prior loss leaves the row absent even when the final age check alone would have retained it. The [hardware check](testing.md#neighbor-reports-across-channels) still requires independent evidence.

### Replay a peer BSS history

On the two [reviewed XAP3000GI builds](#how-a-peer-bss-reaches-the-selector), a row for `other_ap` can supply up to 16 ordered events instead of a snapshot. Each history covers one anonymous peer BSSID on one owner. Rows remain in final traversal order. They share no identity, so supply an owner deletion on every affected row. Start from unknown state and supply only completed operations or independent observations. An interface sample alone provides no evidence of a BSS or binding.

```sh
node tools/lab.js roam-reply xap3000gi-v1-20211209 <<'JSON'
{
  "request":"listed", "ignored":false, "stationFound":true,
  "receivingBssFound":true, "running":true,
  "bsses":[
    {"origin":"same_ap", "iface":1, "sameSsid":true, "channel":1, "media":3},
    {"origin":"other_ap", "currentChannel":40, "events":[
      {"event":"interface", "iface":0, "channel":36, "media":5},
      "allocated",
      {"event":"refresh", "lookup":"match", "sameSsid":true},
      {"event":"interface", "iface":1, "channel":40, "media":24},
      "aged"
    ]}
  ]
}
JSON
```

Expect two possible entries. In `histories`, zero-based row 1 is still bound with a clear enabled marker. The interface supplies PHY 11. Its channel is now 40, while the BSS still supplies 36. Both map to class 115. Optional `currentChannel` is an independent positive byte for comparison with the cached BSS channel. Here `matchesCurrentChannel` is false. Append another matching refresh to copy 40, or a miss to keep 36. Neither comparison establishes usability or transmission.

| Event | Evidence supplied by the fixture |
| --- | --- |
| `interface` object | Sample of the tracked wireless interface on this owner with the BSSID as its address. Supply its current `iface`, `channel` and `media` as above. Omitted fields become unknown. |
| `"allocated"` | A fresh, linked BSS on an occupied owner and radio. Its binding starts absent, including on reuse. |
| `refresh` object | Completed operational BSS visit with the new `sameSsid` comparison. `lookup` is `match` for a confirmed class and address match or `miss` for a confirmed failed lookup. A missing result leaves the binding unknown. |
| `"aged"` | Confirmed generation mismatch and marker clear. Do not infer this from a missed sample. |
| `"unbound"`, `"unlinked"` | Independently confirmed loss of the pointer or removal from traversal. Neither event is inferred from aging. |
| `"device_deleted"` | Confirmed owner deletion. Discard its interface sample too. After unlink or deletion supply a fresh allocation before further BSS operations. |
| `"gap"` | Discard the history when continuity, pointer validity or the outcome of a partial update is uncertain. |

The same selector handles snapshots and histories. An unknown earlier position can make the list unknown. A confirmed unbound or removed record consumes no position. Even after a lookup miss, use retained fields only while the previous binding and its target are independently known to remain valid. Never infer these events from an AC selection, shared SSID, elapsed time or a missing reply.

## How the stock controller chooses neighbors

The R5010 and R488 builds in the [compatibility matrix](compatibility.md) have separate WTP Event listeners for 88 and 93. Both build 89 for the AP. Their serializers, count limits, AP index and bitmap conventions agree for these three layouts. The selection stages below describe R5010 only.

The four XAP builds and AP1200GI V3 have a dedicated 88 writer outside the named registration table, a registered 93 writer and a matching 89 reader. Static inspection cannot establish that a given AP sends reports with Pipit's configuration.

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

These are static findings for the [four reviewed XAP images](compatibility.md#access-points) as wired APs. They concern a particular report path. A Beacon Measurement Report alone cannot establish a Neighbor Report exchange, BTM, FT or a move.

| AP and build | Driver to station event | Station event to wired writer |
| --- | --- | --- |
| XAP1800GI V1 · 20211202 | The built-in driver checks report type and mode and can use a nested channel. Accepted pairs keep their byte values and order. | The listener, handoff, serving synthesis and packing match XAP1807GC. The report branch feeds the wired writer. |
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

**Station state.** On the four XAPs a new station steering allocation initializes the method byte to 2 (`fallback`). Reusing the existing allocation bypasses initialization. The station deletion path can destroy and free it. An observed reassociation, a changed IP or a gap between reports cannot establish that a new allocation occurred. Other local paths also invoke the method check.

- RCPI 1–127 and 220–255 return and store `halfStep` and `signedByte` respectively. A unanimous middle-range vote returns a method for this invocation without writing it back.
- Zero does not vote. No votes or the first disagreement returns the stored byte. A later decisive code is unreachable after that disagreement. The AC performs an independent check on the final row.

**Evidence boundary.** The trace starts with report fields accepted by each driver. It cannot establish the client's original measurement, availability, event loss, interleaving, strategy in force or delivery of a particular shared buffer. A wire row cannot recover the prior list, cached method, second read or whether the first entry was generated. No identity or time link to 89 or 93 follows from this trace.

#### Rehearse a synthetic XAP row

Run the host-only diagnostic with one anonymous list in listener order. Each tuple is `[label, channel, RCPI, RSNI]`. Label 0 means the serving BSSID. Use integers 1–32 for other labels, repeating a label for a duplicate. The other fields are octets. Use only invented data.

```sh
printf '%s\n' '{"observations":[[1,36,0,0],[2,36,255,255],[0,1,0,255]]}' | node tools/lab.js roam-prepare
```

Expect one skipped zero pair and two retained entries. The AP method is `signedByte`. The counterfactual `row.acBeforeOrder` applies the AC check to the packed list before the swaps. It gives `signedByte`. The serving entry moves first, so `row.acWireOrder` gives `halfStep`. Neither value establishes usable signal.

The default is the shared XAP path. If the serving entry is absent after filtering, supply `"servingRead":[channel,secondOctet]` to model a successful second read. The tool leaves the row unresolved if that read is missing or synthesis requires unknown cached state. A reported serving entry needs no read and can still be ordered with `apMethod: null`.

Input is limited to 2,048 bytes and 32 observations by the lab. If a duplicate changes groups and a later append would require a thirteenth slot, the tool reports unsupported input. Exit 0 returns aggregate counts and methods. Exit 2 indicates missing, unsupported or unresolved input. Incorrect arguments return exit 1. The tool cannot reconstruct an AP session or encode a message. For an existing binary report, use the [trigger reader](#inspect-a-stock-trigger) directly.

To model prior invocations on **one XAP station**, add `priorChecks`. Each check is a list of up to 32 `[RCPI, RSNI]` pairs in check order. Use `"allocate"` only for an explicit new allocation in the synthetic scenario. At most eight steps fit within the same input size limit. The summary adds `cachedMethod` after the current check. The cache starts unknown on every invocation of the tool.

```sh
printf '%s\n' '{"priorChecks":[[[255,0]],[[128,61]]],"observations":[],"servingRead":[1,29]}' | node tools/lab.js roam-prepare xap1800gi-v1-20211202
```

The decisive 255 stores `signedByte`. The subsequent vote for `halfStep` leaves it there. On the empty list the generated pair is (200,30), giving `signedByte` at the AC. Inserting `"allocate"` after the first check resets the cache to `fallback`. The same second read now produces (200,255), giving `halfStep`. With no known prior state the pair stays unresolved.

### Wi-Fi 5 AP1200GI

Both radio implementations in the reviewed V3 build parse accepted Beacon Measurement Reports into a temporary list. They copy the two signal bytes, can use a nested channel, and test the **entire nine-byte observation** for zero. A real nonzero BSSID can therefore accompany (0,0). The per-radio collector copies the station list into rows with RCPI before RSNI. Its internal event reaches the dedicated 88 writer. The collector can clear counts or skip a station before copying. The following comparison assumes an eligible station with the prepared list available.

| Stage | AP1200GI difference from XAP |
| --- | --- |
| Serving | The traced path moves an existing serving BSSID first. No synthetic serving read or AP method cache is used here. |
| Capacity | The two groups admit six entries each. A later duplicate updates its slot. At capacity the incoming RCPI and the weakest non-serving RCPI are **both unsigned**. The serving entry still has priority. |
| Ordering | The remaining entries use the same high-channel-first and descending RCPI order. Without a serving entry, ordering starts at the first observation. |
| Collection | If the first entry matches the serving BSSID and its RCPI is zero, the collector keeps the station row and copies **no neighbors**, regardless of RSNI. A non-serving zero does not cause this. The radio and WLAN indices advance by one before the dedicated 88 writer. |

Compare the same accepted observations using synthetic labels and already resolved channels. All labels represent nonzero BSSIDs. Label 0 is the serving AP. The AP1200GI diagnostic rejects XAP-only inputs and a duplicate label that switches channel groups, since its running group counts are tracked separately.

```sh
row='{"observations":[[0,36,128,61],[1,36,1,61],[2,36,2,61],[3,36,3,61],[4,36,4,61],[5,36,5,61],[6,36,255,255]]}'
printf '%s\n' "$row" | node tools/lab.js roam-prepare xap1800gi-v1-20211202
printf '%s\n' "$row" | node tools/lab.js roam-prepare ap1200gi-v3-20200812
```

The XAP skips the late 255. The AP1200GI replaces 1 with 255, which sorts just after the serving entry. The AC method changes from `halfStep` to `signedByte`. The lab reports `serving: "suppressed"` and an empty final list for a leading serving zero. Neither example establishes measured dBm, the original client frame, receipt by a controller or a roaming outcome.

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

Expand [Roaming → Roaming diagnostics](openwrt.md#roaming) to see observations across connected managed APs. Opening the disclosure uses the existing status snapshot. Search and paging appear above ten rows. At each refresh, LuCI shows the latest trigger (88) per AP and radio and the latest measurement (93) per AP, radio and type code. Reports must be less than 120 seconds old in that snapshot. Rows can refer to the same station. Do not sum them as unique clients or match them to movements, other report types or a stock selection (89) by time.

Select **Details** in either table or open **Access points → Details → Radio observations** on a connected AP. The tab shows the fresh samples available when you open the dialog. Reopen it for a new snapshot. The tables show separate station and RRM ranges. RSSI and noise are signed wire values, including any device-specific sentinel values. The type code has no assigned band or channel meaning in Pipit. A zero count comes from a complete report. A missing table, null range or expired sample cannot establish that there are no neighbors.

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

## How a wired XAP initiates BTM

**A stock AC selection can reach the BTM request builder.** Whether a client receives it, refuses it or moves needs separate evidence. Pipit sends no selection or steering request. The following is a static trace for **TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n** and the four Ethernet-managed AP builds below.

| AP | Firmware | Fresh AC request | Explicit refusal |
| --- | --- | --- | --- |
| TL-XAP1800GI-PoE V1.0 | 1.0.9 Build 20211202 Rel.58279 | First three entries, in order | Marks refusal without finishing. Counts 1 and 2 can retry before checking removal. |
| TL-XAP1807GC-PoE/DC V1.0 | 1.0.7 Build 20211202 Rel.60892 | First three entries, in order | Independently traced the same marker, two retry branches and third-timeout decision. |
| TL-XAP3000GI-PoE V1.0 | 1.0.13 Build 20211209 Rel.59759 | First three entries, in order | Stores refusal and skips finish. The pending timer can retry twice. |
| TL-XAP3000GI-PoE 易展版 V2.0 | 1.0.3 Build 20230209 Rel.37843 | First three entries, in order | Separately traced the same refusal branch, timer dispatch and reset. |

No R488 behavior or same-revision inference fills gaps here. [Join reports and per-BSS setup](#per-bss-setup) cannot tell us whether this path ran. E42 remains [untested](testing.md#btm-after-refusal) on all four. The XAP1800GI 1.0.11 transport observation supplies no BTM evidence.

1. **Enter AC steering.** The AP can take this route from a signal or rate event with a local AC connection flag, an idle station and the [station checks](#control-and-report-readiness). The first gate needs stored RRM plus k enabled, or probe upload. The second can pass through stored BTM plus v enabled or a band-specific weak-client setting. Passing those gates does not ensure BTM. The AP clears its candidate list when entering the AC request step. On the [reporting path](#how-wired-xaps-prepare-element-88), the AP supplies station measurements in 88. R5010 checks current ownership and admission, [selects and orders](#selection-stages) up to six radios per station and builds 89 for populated results. Neither 93 nor a client's 11k Neighbor Request supplies this selection.
2. **Deliver a station row.** Each AP reader compares the current AP's address in the union with its local address. The matching branch checks the radio against the local maximum and publishes a nonempty row's station, radio and up to six ordered BSSID/channel pairs. The event subscriber passes them to the station steering handler. A different AP takes a separate path. Union membership alone never identifies the targets. Event delivery, allocation and a usable local station record are prerequisites.
3. **Build the first request.** The handler appends the pairs to its work list and resets the attempt counter. It checks the station's [stored BTM bit](#xap-station-capability-lifetime) and the current local v setting from 87 again. The BTM step needs the AC steering type, work state and a serving BSS. On a fresh list it uses at most the first three, without a new ranking. It maps each channel to an operating class. The driver can send a WNM BTM Request (category 10, action 7) with a driver-supplied dialog token, mode 3 (preferred list and abridged), no imminent disassociation, disassociation timer zero and validity interval 255. The Neighbor Report entries carry preferences 255, 254 and 253 in order. The driver still needs a usable virtual AP, peer and management buffer. The local command handler can return success without forwarding the send result.
4. **Record a response.** For action 8 the driver checks the peer and band steering context, reads status and delay, and can copy a target when present. The AP service can ignore the event. It resolves the station and local interface and checks association to that same BSS. Processing needs a running service, an enabled post-steering or AP-steering path and active station steering state. In the AC path, status zero records acceptance and nonzero records refusal. A later qualifying event can overwrite this marker. No dialog-token or target match was found at this update. This cannot establish how an earlier layer treats late or mismatched replies.

This describes one fresh AC selection. The handler appends entries and the reviewed guard checks steering type. No transaction match to a specific prior 88 was established. Overlapping selections, re-entry, a partially populated list and the separate path after a missing AC result can change which candidates or preferences reach the driver. Do not apply the first-three prediction there. A voluntary frame alone cannot establish a voluntary end-to-end policy.

**1800-series firmware evidence.** Independent static traces of the wired FIT path on XAP1800GI 1.0.9 and XAP1807GC 1.0.7 connect each MIPS service to its built-in radio driver.

- In each 89 reader, `cwvendor_roam_result_setData` publishes the local row. `mapdCapwapMsgCallBk` passes it to `wss_candidate_list_notify`. The resulting event reaches `steer_on_aps_ac_cand_list`. A failed station lookup or candidate allocation exits before the BTM handoff. An incomplete list leaves later work unresolved.
- `steer_send_btm_request` limits fresh AC work to three candidates. The interface adapter behind `wlan_ioctl_btm_request` recomputes the operating class from the channel and repacks the class, preference and PHY fields. `SteerSend11vBtmRequest` also caps the count at three. A nonempty list sets the first mode bit and a first preference above 128 sets the second. The imminent-disassociation bit is clear. `SteerImple_IoctlSetHandle` discards the lower send result on this branch.
- For a BTM Response, `SteerImplement11kvExtWnmAction` looks up the peer and compares the frame BSSID with its local BSS. With the band enabled, the driver can pass status through `SteerStaBtmResponseEventSend`. The service path through `wss_event_btmrsp` can drop the notification before the association and active-work checks. The marker below is local to station work.

### What ends an AC request after refusal?

**None of the four reviewed builds guarantees a voluntary stop.** On each wired FIT image the AC refusal branch bypasses the direct finish call. Consider a client that refuses and stays associated. With the original timer still queued and no independent finish, the first timeout can trigger another request even when both weak-client removal switches are off. Keep live steering disabled.

All four AP services use local steering type 8 for AC work and stage 3 for BTM. Keep these values and the response marker separate from WNM action numbers and air status codes. The following branches assume one active station and fresh AC work.

1. **Status delivery.** The driver’s `Steer11vBtmResponseHandle` can raise a service event. In the service, `steer_on_btm_resp` records 1 for acceptance. On refusal the type 8 branch jumps directly to the store of 2, skipping `steer_finish`. Neither branch removes the station timer. Even a late qualifying status can replace the byte while work remains active. The separate `steer_on_aps_abort` finish branch admits types 7 and 9. It skips type 8. The inspected good-signal and good-rate finish branches also select other types.
2. **Pending timeout.** `steer_aps_ac_stage_btmreq` removes the old station timer before attempting a submission. On local success it sets stage 3, increments the counter and requests a one-shot timer. A failed handoff returns without arming a new timer here. The configuration loader initializes the BTM interval to 1. The builder multiplies the loaded value by 1,000 for the millisecond API. This timer is separate from the check interval in 87. The nominal one second assumes an unchanged value. Actual timing is unknown.
3. **Dispatch first.** `mapd_timer_inner` unlinks the entry and decrements a due one-shot before calling the handler. `steer_timeout` looks up current station state. For type 8 and stage 3, counts 1 and 2 return to the BTM builder without consulting the marker or removal switches. A client that accepts and stays associated can also reach these branches. Another successful submission requests another timeout. A reset after dispatch cannot retract work already attempted.
4. **Third timeout.** For fresh AC work the callback now checks weak-client policy. On the two 1800-series builds it uses the [runtime settings from 87](#control-and-report-readiness) at offsets 5 and 8 for 2.4 GHz or 12 and 15 for 5 GHz. With both removal switches off for the current band, the check returns zero and the callback reaches finish. A failed station signal or rate lookup can also return zero, so reaching finish cannot confirm the settings. An enabled switch can lead to a separate removal path with additional guards. No refusal veto was found here. Leave that outcome and the missing-selection fallback unresolved.
5. **Independent finish.** The registered `steer_on_assoc` and `steer_on_disassoc` callbacks can call `steer_finish`. In the AC BTM stage only marker 1 counts as local success, without a target comparison. Refusal and an unset marker take the failure branch. Both success and failure can reach the common reset. A station cleanup can also reset work through `wss_steer_abort` and state destruction without this comparison. Teardown cannot demonstrate continued service.
6. **Completed reset.** The reset invokes `mapd_timer_remove` on the same station timer, clears the candidate list, stage, attempt count and marker, and returns the steering type to idle. Removal unlinks a still-queued entry and zeroes its remaining count. This ends the old pending work. After a negative finish comparison, enabled post-association steering and eligible local band conditions can lead straight from reset into another steering check. The next check can itself stop early. A cleared timer alone cannot rule out new work.

**Controller limit.** On the reviewed R5010, 87 carries settings and 89 supplies selected candidates. The XAP subscriber handles a changed v switch separately from a changed check interval, which can trigger a service restart. No per-dialog cancellation or independent confirmation of the AP’s pending work was established on either path. An AP acknowledgement cannot certify a voluntary stop. A matched refusal, further requests, a source departure and continued working traffic need [independent evidence](testing.md#wired-roaming-validation).

**1800-series timeout prerequisites.** In both builds `steer_timeout` returns before the stage check if it fails to find the station’s current steering state or if type 8 has no work record. The one-shot has already been consumed. Neither exit accounts for the refusal or proves cancellation. For a client staying associated, an independent completed reset before dispatch could end this pending attempt. No such reset is guaranteed by the refusal. A lookup failure, a failed submission or a gap in the evidence cannot establish a voluntary policy.

### Rehearse a BTM request

Run this synthetic example separately for `xap1800gi-v1-20211202`, `xap1807gc-v1-20211202`, `xap3000gi-v1-20211209` and `xap3000gi-v2-20230209`.

```sh
node tools/lab.js roam-btm r5010 xap1800gi-v1-20211202 <<'EOF'
{
  "localAp": true, "radio": 1, "maxRadios": 2, "channels": [36, 1, 149, 52],
  "stationFound": true, "context": "fresh_ac", "stationMask": 3,
  "vEnabled": true, "servingBss": true,
  "events": ["submitted", "queued", {"source":"current","handlerReady":true,"status":1},
             {"event":"timeout","signalRemoval":false,"rateRemoval":false}]
}
EOF
```

Expect operating classes 115, 81 and 125. Omit the last event to see `waiting` with a queued timer and a `refused` marker. Including the timeout gives `retry_branch` with one submission and a consumed timer. Status 0 gives `accepted` and the same retry decision. Append `failed` to stop at the second handoff. No timer runs in the tool. In every case the actual request, matched response, reassociation and service continuity remain unknown.

- Supply **one anonymous row**. `localAp` is the result of comparing the current AP to the receiver. Supply positive byte values for the radio ID and local maximum. `channels` contains the selected radio channel bytes in order, zero to six entries. An empty list means no selection. The mapper reports the builder's codes, without regulatory or reachability checks.
- `fresh_ac` assumes successful local event delivery, a fresh AC work record, an empty list before this row and no fallback. `other` is outside this path. Use `overlap` for a reused or uncertain list. The stored three-bit station mask and v flag describe the AP **at the callback**. Bit 1 is BTM. The rehearsal starts after the earlier reporting checks. It never infers them from the row.
- `submitted` and `failed` supply the local wrapper result. A successful submission enters `waiting` with `timer` set to `requested`. Supply `queued` only for independent evidence of the pending entry. A failed handoff stops this rehearsal.
- A response object describes an AP-local event. Use `current`, `other_station`, `other_bss` or `unassociated` for the source. `handlerReady` summarizes the driver and service gates. The fixture accepts status 0–8. Missing evidence can leave the marker unknown. A qualifying current-source event can overwrite it. The separate `aps_abort` event leaves this AC path waiting.
- `timeout` means the same stage's callback actually ran. It consumes the timer. Supply the next wrapper result separately. For independent current-band readback, the object form `{"event":"timeout","signalRemoval":false,"rateRemoval":false}` still takes both retry branches. On the third dispatch it reaches the finish comparison. Without both switches confirmed off, that dispatch stops at `later_policy`. The tool never rehearses a removal.
- Only on the two 1800-series builds, replace the timeout with `timeout_no_state` for a confirmed dispatch with no steering state or `timeout_no_work` for missing type 8 work. The one-shot is consumed and the current marker becomes unknown. Neither exit establishes a reset or a voluntary stop. Use `gap` for missing evidence.
- `association` and `disassociation` mean the respective same-station callback reached finish in this stage. Use `finish` if the cause is unknown. `finish_check` preserves the marker and records `finishWouldMarkSuccess`. It leaves the last timer evidence unchanged.
- Supply `{"event":"reset"}` only for confirmed completion of the common reset after the comparison. A queued timer becomes `removed`. A requested timer with no queue evidence becomes `cleared`. An already dispatched timer stays `consumed`. The live marker returns to `unset`. Keep `markerAtFinish` and the historical submission count. A separate `cleanup` while waiting represents confirmed station teardown and skips the comparison.

For a second run replace the example's events with this sequence.

```json
["submitted", "queued", {"source":"current","handlerReady":true,"status":1},
 "association", {"event":"reset","post":"disabled"}]
```

Expect `finished`, `timer` set to `removed`, `markerAtFinish` set to `refused` and a negative comparison. The association event supplies no target or traffic evidence. For `post`, use `disabled` or `ineligible` for a confirmed closed follow-up branch, or `eligible` when the separate post-steering checks pass. The latter yields `post_check` after a negative comparison. Missing evidence leaves that choice unknown. `none` excludes only a restart from this finish. Late status cannot revive idle work. Use `gap` on lost context or possible reuse.

The tool reads up to 4,096 JSON bytes plus an overflow check, with at most 16 events. Unknown fields, malformed data and invalid transitions return `unsupported`. Empty input returns `missing`. Both use exit 2. A bounded rehearsal returns `simulated` and exit 0. Keep identifiers and captures out of this input.

## BTM on AP1200GI V3

**A quiet outcome is possible, but the refusal does not cause it.** This static trace covers wired FIT **TL-AP1200GI-PoE V3.0 1.0.4 Build 20200812 Rel.43255** with a fresh selection from **TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n**. Both radio implementations have a countdown that can reach a weak-client removal check without resending BTM. With the relevant removal switches off that check cannot remove the client. Neither a refusal-driven stop nor protection from separate steering work is established. Keep live steering disabled. Join, switch readback and [E42 on hardware](testing.md#btm-after-refusal) remain unverified.

### From selection to the radio

1. **Receive 89.** With nonempty station and AP tables, `cwvendor_roam_result_parse` and `cwvendor_roam_result_setData` resolve the current AP index and compare its address with the local AP. The local branch needs a radio in range and a nonempty selection for this station. It passes the station and ordered BSSID/channel pairs to the radio, converting the one-based index to zero-based. Radio 1 selects 2.4 GHz and 2 selects 5 GHz. Keep other APs and other-radio list work separate.
2. **Find the station.** After allocation and delivery, both radio handlers require a matching station record of type 1. They copy up to six pairs before checking for the per-radio configuration. Missing configuration can therefore leave a stored list. No request follows from that copy alone.
3. **Choose the branch.** Both test the stored station BTM capability, effective v setting (87 offset 1) and radio BTM enable bit. Each radio configuration handler derives that bit from the v setting. Check actual state at selection independently of any requested change. With a nonempty list, a failed capability or enable check leads directly to the weak-client check. The 5 GHz sender also needs a serving interface index below 16. The 2.4 GHz branch has no corresponding index test. The AP reads 87 as 20 individual octets and four words. The XAP strategy interpretation cannot be applied here.
4. **Build the request.** Each sender takes the first three pairs at most, in order. WNM action 7 uses a driver dialog token, zero disassociation timer and validity interval 255. Mode is `2 | (count & 1)` after the cap. With two entries the preferred-list bit is clear even though the sender writes both entries. One or three give mode 3. Each element 52 has preference 128. For channels below 15 the class is 81, for 36–48 it is 115 and for 149–165 it is 125. PHY is 7 below 15 and 9 for 36–165. Other values in each mapping stay zero. These comparisons provide no regulatory or target validation.
5. **Leave work pending.** Both callers write 3 to the station countdown when the sender returns, even after a management buffer allocation failure. A failure delivering the row to the radio occurs earlier. Submission cannot establish transmission.

**Separate exclusion.** After the local row handoff, even if it fails, a nonzero effective `blacklist_time` (87 offset 19) requests a serving-radio list addition. Zero skips it. This operation is independent of the weak-client switches. Installation, duration, subsequent admission and continued service require separate evidence.

### Refusal and pending work on AP1200GI

**The ordinary response path ends at dispatch.** In each radio, the AP management classifier routes action frames by category with the high bit masked. The action table starts with a default return. Registration replaces entries including radio measurement (5) but leaves WNM (10) at that return. A BTM Response (action 8) reaching this dispatcher gets no token, status or target check. Acceptance and refusal both leave the countdown unchanged. No handler connecting this response to a finish, reset or cancellation of the 89 work was found. The service's separate post-association BTM timer has no established connection to this selection.

**Count only eligible visits.** A separately enabled periodic worker must run through its timer, queue and FIT dispatch. Follow the same type 1 station with a nonzero association ID, valid configuration, usable signal sample and, on 5 GHz, a serving interface. The countdown test also needs a retained candidate list, an idle report countdown and no removal holdoff. Earlier work can defer the test or clear the list without clearing the pending byte. Neither a timer setting nor elapsed time proves a visit.

| Evidence in order | Effect on this work |
| --- | --- |
| First and second eligible visits | Decrement 3 to 2 and 2 to 1. No resubmission. |
| Third eligible visit | Enter the weak-client check at 1 and decrement on return. No comparison with a BTM status. |
| 2.4 GHz weak-client check | The effective signal removal switch (87 offset 5) gates removal at or below the adjusted signal threshold. This helper does not consult a rate removal switch. |
| 5 GHz weak-client check | Signal removal (offset 12) and rate removal (offset 15) are independent. Either the signal test or a nonzero measured rate below its threshold can qualify with the corresponding switch enabled. |

### When can AP1200GI solicit another measurement?

**A fresh local BTM is possible with removal disabled.** On the wired **TL-AP1200GI-PoE V3.0 1.0.4 Build 20200812 Rel.43255** both FIT workers test measurement triggers before testing pending BTM. Neither test reads refusal status. The 89 receiver sets the ordered list and the BTM sender can start its three-count wait. Neither resets the measurement spacing or weak-sample counters. The list can still be present at zero. This is static firmware evidence from each radio implementation. The [R5010 sender layout](#read-only-control-decoder), Join flags and acknowledgements do not establish which settings or counters were effective.

**Before the trigger.** Use the [same station prerequisites](#refusal-and-pending-work-on-ap1200gi) on each visit. These counters measure visits. No wall-clock interval was verified.

1. A nonzero removal holdoff decrements and ends the visit. Association processing can load 7200 on a match to a prior removal entry. The serving-radio exclusion attempt uses a different entry type. A separate roaming holdoff can load 1800 on a second copied row within the firmware's counting window. It decrements and blocks the visit **only at zero BTM count**. A nonzero BTM count bypasses it without consuming it, even after the list clears.
2. With usable signal, the spacing counter advances up to 20. The interval byte increments and wraps. Only when that byte reaches the configured interval (87 offset 17) does it reset and check the enabled triggers. Checks can accumulate low samples before the spacing counter reaches 20. The pending BTM test can still run between checks.
3. Use the trigger mask for the current radio (87 offset 3 on 2.4 GHz or 10 on 5 GHz). The low two bits select signal and rate respectively. The AP initializes both masks to zero. A zero mask skips these triggers but does not discard a report already marked fresh. Meeting the full signal condition including spacing skips the rate branch. These checks use separate controls from weak-client removal.

| Trigger | 2.4 GHz | 5 GHz |
| --- | --- | --- |
| Signal | Compare the first signed sample with the threshold from offset 4. | Same comparison using offset 11. |
| Rate | The enabled rate branch clears both low-rate counts. No solicitation from rate here. | Compute `floor(reference rate × percentage / 100)` using offset 14. Compare the converted transmit and receive samples separately. Each nonzero sample at or below this limit advances its own count up to three. Otherwise that count resets. Either count reaching three suffices if the adjusted signal is below 30. |

For signal, add 95 to the sample and floor at zero. Add 95 to the threshold and narrow to a signed byte. Only a **strictly lower** adjusted sample increments the low-signal count up to its configured requirement. Otherwise the count resets. The radio configuration takes this requirement from a separate local setting initialized to three. It is outside the first 20 octets applied from 87. Both triggers need spacing at 20. The 5 GHz rate path also requires a signal below −65 after undoing the adjustment. Neither requires an idle BTM countdown.

**Request gates.** On either band the selected trigger needs a serving index below 16. The worker checks the radio k switch (87 offset 0), the serving BSS measurement bit and either the station measurement bit or an attempt byte below two. Both radio configuration handlers set or clear bit 12 of the BSS capability word from k for each BSS they visit. Separate per-BSS writes exist. Station bit 12 comes from association processing. The association path also resets spacing and the attempt byte. Check the effective values independently. If the capability or k gate closes, the [RSSI upload switch](#can-r5010-keep-a-fresh-report-from-restarting-btm) can schedule collection at one without a request. A full request list of 100 skips admission without that fallback.

**Order within one visit**

| Checkpoint | Consequence for the retained 89 |
| --- | --- |
| Admission to the request list | Set the measurement counter to 4. The nonzero counter blocks the pending BTM check. Neither admission nor BTM expiry clears the list. |
| Pending BTM, then a fresh marker if present | At zero measurement count a retained list and nonzero BTM count permit a countdown visit. An independently processed [fresh report](#fresh-report-handling-on-both-radios) can use the list even with measurement work outstanding. A local sender return reloads BTM to 3. The upload branch instead sets the measurement counter to 1. |
| Measurement countdown | At 1 try to queue the station for collection. Decrement any nonzero count, including on the admission visit (4 to 3). Collection later in this visit can clear a list already used by a local sender. |
| Request dispatch after the station loop | After a shared allocation and a second check of the measurement gates, the worker clears the observation counts, increments the attempt byte and calls the Beacon Measurement Request helper. On return the spacing counter resets even after a failed station lookup or management buffer allocation. The retained 89 list is separate. |
| Collection after dispatch | The collection list holds 100, but only its first five positions reach row processing, including filtered rows. If either measurement bit is clear, the collector resets spacing and discards the observations. Both a completed copy and the empty-row filter clear the stored selection count. Neither clears BTM. A confirmed missed position leaves the count alone. Missing evidence about collection leaves retention unresolved. |

**Request to report.** Both senders look up the station and need a management buffer. They build a Radio Measurement Request (category 5, action 0, element 38, measurement type 5) and attempt to record the dialog token before handing off the frame. The handoff does not check that token storage succeeded. A nonzero returning token still needs a lookup. Check request delivery, client response and the [fresh marker](#fresh-report-handling-on-both-radios) independently. This exchange is separate from the original BTM dialog and from CAPWAP private 38.

**Inference for E42.** With enough prior spacing, a request can be queued before the three BTM visits finish. A recent request starting from zero spacing cannot reach 20 in three ordinary visits. With removal off, a later qualifying check can still solicit a report after expiry if holdoffs permit. A received report needs separate processing before it can reuse the list. Without one, three more unblocked visits after admission can reach collection and clear the list anyway. A pending BTM count can then remain unchanged. The actual spacing at 89 delivery, request submission, client response, effective routing flags and any new AC choice need separate evidence. Silence cannot establish cancellation.

### Can R5010 clear the trigger masks?

**R5010 cannot reliably disable these triggers on both bands.** The ordinary settings edit cannot clear an existing bit in the running controller. A fresh controller can build a zero-mask request. Even then, R5010 has no verified independent readback of the two radio copies. Keep live steering disabled.

This is static firmware evidence for **TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n** and wired FIT **TL-AP1200GI-PoE V3.0 1.0.4 Build 20200812 Rel.43255** only. On both bands signal contributes 1 and rate contributes 2. Separately verify that k and v stay enabled and both weak-client removal switches stay off.

| Checkpoint | Effect of clearing both criteria on one band |
| --- | --- |
| Stock settings form | The two enabled checkboxes can both be unchecked. The form collects an empty list and the membership validator accepts it. An omitted field supplies no edit. |
| Saved section | The pre-save hook drops edits with unchanged membership. For a changed list the settings service deletes the old option and writes back only a nonempty value. An explicit empty list can therefore remove a previously populated option. Omission preserves the old membership. The hook can also turn off a previously enabled removal switch for a now inactive criterion. The saved-settings reader fills an absent list with an empty table. |
| Callback | With no edits left the callback returns early. Otherwise it overlays recognized edits on the old section, including the unchanged band's list. Missing lists become empty tables. The bundled JSON encoder emits an empty object for such a table. Commit precedes submission to the controller. |
| Running update | The `ac_roam` setter copies the current 34-byte record. It ORs up to two members per list into the existing mask (record offsets 14 and 21). An empty object, an empty array or no field at the setter adds nothing. A saved change from both criteria to signal alone can therefore leave 3 in memory. The two network mode updates preserve the masks. |
| Fresh process | The shared record starts zeroed. The initializer reads optional lists into two zeroed slots per band and ORs the mapped members into that record after successful parsing of both settings sections. Confirmed absence gives zero on this path. A missing observation, failed load or an in-process reread cannot establish a fresh zero baseline. Factory settings and safe recovery remain unverified. |
| Request | If the record compares equal, or only the separate probe fields differ, this setter skips the 87 broadcast. Another qualifying change can send the old mask again. The builder reads current memory for 87 offsets 3 and 10. High performance substitutes a signal threshold without clearing either mask. The separate mode query returns only the mode. A diagnostic formatter reads the controller record, with no verified path back from the radios. |

**Delivery and readback.** The AP's Join Request writer sets [bit 25](#join-flags-and-control-delivery) of outer 50. Verify the controller's actual recipient state, delivery and ordering separately. The AP startup routine initializes its local record with zero masks, k and v enabled and both removal switches off. This does not establish the current radio state.

The AP reader parses 20 octets and four words. The handler copies fields 0–19 into its local record, then prepares two 18-byte radio configurations. Both take k and v from 87 offsets 0 and 1. The 2.4 GHz copy takes the trigger mask and signal and rate removal switches from 3, 5 and 8. The 5 GHz copy takes them from 10, 12 and 15. Both put them at radio offsets 3, 5 and 8. Each successful radio handler **replaces** the mask, including zero, and updates k and v for the BSSes it visits. Check the effective BSS gates separately.

The first unconfirmed step after an observed AP apply is **installation on each radio**. Each needs its own allocated configuration. The caller ignores both results and the 87 registration has no return builder or serializer. A local settings display, a repeated request and a configuration acknowledgement cannot establish either effective copy. A later statistics update can also resend the cached settings through the same writer.

**Limit of suppression.** Effective zero skips both periodic trigger branches. The later dispatch of an already admitted request rechecks measurement eligibility without rereading the mask. A [separate local request](#local-measurement-events-in-wired-fit-mode) has no confirmed source in ordinary wired FIT operation. Copying the mask leaves the BTM countdown and fresh report marker intact. A report in flight can still reach the [fresh report decision](#fresh-report-handling-on-both-radios).

### Local measurement events in wired FIT mode

**A new local solicitation after refusal remains unverified on both bands.** This static trace covers only **TL-AP1200GI-PoE V3.0 1.0.4 Build 20200812 Rel.43255**. Assume the same associated station, a retained 89 selection, independently confirmed zero trigger masks, k and v enabled and removal off. None of these establishes a local event. The radio workers check the AP's system mode. The mode initializer and change handler identify zero as FIT. This test is separate from the [report routing flag](#can-r5010-keep-a-fresh-report-from-restarting-btm), Join capabilities and element 87.

The local dispatcher checks the message framing and selects a handler by event type. The numbers below are internal dispatch values only. The two radio writers pass through the event type and identify the radio and BSS. The scan of 13 direct calls to each writer found these distinctions.

| Event | 2.4 GHz producer | 5 GHz producer | Dispatch and request decision |
| --- | --- | --- | --- |
| Signal change (170) | FIT skips both signal history notification sites in the station worker. | The FIT branch also jumps past both sites. | Requires an enabled BSS slot, active steering service and valid station and interface state. The service records direction and tests local steering eligibility and targets. Neither FIT worker reaches this producer. |
| Activity (171) | The inactivity timer exits in FIT. A receive path clears the inactive flag. A transition with activity reporting enabled can announce **active**. | The timer exits in FIT. No corresponding receive call was found. | An enabled slot, active service and local record allow the activity update. Active returns before the request decision. Inactive needs a stored direction. With unchanged station flags its eligibility check rejects the pair of flags required for the measurement branch. |
| Direct request (173) | No producer identified. | No producer identified. | The handler can call the request helper for the supplied radio and BSS. **The first missing link is an ordinary FIT producer of this event.** |
| FIT collection (174) | Separate collection path. | Separate collection path. | Dispatches to collection. It cannot stand in for the direct event. |

**If the direct event independently reaches the handler**, the service looks up or creates a local station record. Failure or a nonzero steering state stops here. State zero admits the helper call. A stored radio list and the BTM countdown do not give this state. On return the caller writes local state 4 and attempts to register a timer even if the handoff failed. A separate diagnostic caller also provides no evidence of ordinary event production.

Both radio dispatchers need delivery to the appropriate interface and radio context. Each passes the measurement request to the same sender as [periodic dispatch](#when-can-ap1200gi-solicit-another-measurement) without testing the periodic mask or BTM countdown here. Each sender needs its own station lookup and management buffer. It attempts dialog token storage before management submission. The state write proves neither submission nor delivery.

**E42 inference.** Even with a verified zero mask, a later request could be periodic work admitted earlier. A report already in flight can reach the [fresh report decision](#fresh-report-handling-on-both-radios) without a new solicitation. Neither observation establishes a new local producer. A callable handler cannot establish a retry after refusal or guarantee a voluntary stop. [Compare the paths offline](#replay-a-local-measurement-event) and leave live steering disabled.

### Can R5010 keep a fresh report from restarting BTM?

**No reliable stop is established.** On the same wired **TL-AP1200GI-PoE V3.0 1.0.4 Build 20200812 Rel.43255**, two effective settings together divert this report from the local BTM sender. **TL-R5010PE-EN V1.0 1.0.5 Build 250528 Rel.58934n** has a path to request both. It has no verified independent readback of either radio's pair, and the AC can make another selection. Refusal does not control these decisions. This is static firmware evidence. Leave live steering disabled.

**FIT flag.** Outer element 50 carries different capabilities in each direction. Bit numbers start at zero.

1. Successful R5010 `wsta_roam_init` sets controller capability bit 25. The Join Response builder copies four capability words. The AP parses those words and `CWSaveJoinResponseMessage` saves the controller capabilities. This supplies an input to a later write.
2. In the configuration status exchange R5010 supplies private 38, a mask and value. Its mask selects bits 0–3, 5 and 6. The AP merges the selected bits into its saved settings. Neither this mask nor the AP's initial base bits 30 and 31 select bit 28. The normal AP writer **adds bit 28** to the outgoing word if saved controller capability 25 is set. It dispatches to each radio, even when the saved settings compare equal. Both radio handlers replace the whole word.
3. That addition is absent from the saved settings. The AP's conditional offline-management reset can write the base bits alone. Its link-state handler for private 64 values 3 and 4 writes the saved switch word with the base bits, skipping the capability addition. These are possible overwrites. Their occurrence while the client stays associated in an ordinary R5010 session remains unknown.

**Report upload.** This AP's Join Request writer sets AP capability bit 24. R5010 can use that bit to include a connected AP in its statistics update after entering Run. AP lookup, active link, eligibility, a nonempty recipient list and successful delivery still matter.

1. `_stats_ctl_packet_create` takes a controller snapshot for private 85 in a Configuration Update. It serializes three switches (station, RSSI, AP) followed by their intervals. The third switch starts enabled in this build. The roaming statistics change recomputes the **second** switch and interval and can send 85 again. No ordinary caller of the separate third-switch setter or per-client override was established.
2. The AP initializes all three cached switches to zero and sends the initial combined configuration to both radios. The update handler checks that each switch is 0 or 1 and needs a successful allocation. It compares the three switches and on change saves them **before** sending an 18-byte configuration to each radio. The third switch becomes radio byte 15. The second becomes byte 17. Both offsets start at zero. The [XAP probe-upload interpretation](#control-and-report-readiness) does not supply either effective value here.
3. Each radio needs its own allocated configuration. The two copies can succeed independently. Repeating identical switch values skips the update through 85, even after a missed copy. Applying 87 can send the combined configuration again using the cached switches. Its AP1200GI layout supplies no replacement upload setting.

**Readback limit.** The AP registrations for 38 and 85 have no return-data builder or serializer for these fields. The FIT wrapper discards the radio result and the combined configuration writer does not verify either copy. The configuration update loop frees handled entries without using the apply result as readback. A controller snapshot, Join capabilities, acknowledgement, observed 88 or absence of another request cannot establish the pair at the decision.

### Fresh report handling on both radios

Both radios handle a Beacon Measurement Report separately from the BTM Response. A nonzero measurement dialog token needs a successful local token lookup. A zero token skips that lookup. This does not match a report to a BTM dialog. The receivers can mark fresh work after preparing a nonempty observation list for the station. The 2.4 and 5 GHz workers each check existing pending work **before** testing the fresh marker. An eligible visit can decrement the old counter or reach removal policy in the same visit. A received frame alone cannot establish either checkpoint.

| Effective FIT bit 28 | Effective AP upload | Decision at the fresh marker |
| --- | --- | --- |
| Set | Enabled | Take the upload branch. No local BTM submission or countdown reload from this branch. |
| Clear | Any or unknown | Take the local branch. |
| Set or unknown | Disabled | Take the local branch. |
| Unknown | Enabled or unknown | Unresolved. |
| Set | Unknown | Unresolved. |

**Local.** Both builders read the retained selection from 89, separately from the fresh observations. With no stored candidates this branch makes no request. With candidates it repeats the station capability, v and radio enable checks and the 5 GHz interface guard [described above](#from-selection-to-the-radio). A closed BTM gate can lead straight to the weak-client check. Returning from the local sender reloads 3 even after buffer failure. This can happen after the old count reached zero.

**Upload.** Each worker sets the report counter to 1, adds the station if the current collection has fewer than 100 entries and decrements that counter even if full. Space, allocation and row preparation can still prevent a report. The collector checks the station and serving BSS measurement bits and can discard observations. With none left and the second statistics switch clear it skips the row. Both skipping there and copying a row clear the stored selection count without clearing the BTM countdown. A later visit can therefore find no list. That does not establish cancellation.

The collected rows can reach the dedicated 88 writer. Keep the separate [93 measurement path](#how-the-stock-controller-chooses-neighbors) distinct. R5010 still has to receive 88, check association, [select and admit candidates](#selection-stages) and deliver a populated 89. No refusal-specific block was established along this path. A later 89 needs its own evidence and fresh receiver checks. Timing alone cannot link it to this report.

### Rehearse an AP1200GI request

```sh
node tools/lab.js roam-btm r5010 ap1200gi-v3-20200812 <<'EOF'
{
  "localAp": true, "radio": 2, "maxRadios": 2, "channels": [36, 149, 52, 100],
  "context": "fresh_ac", "rowDelivered": true, "stationReady": true, "configReady": true,
  "stationBtm": true, "vEnabled": true, "radioBtm": true, "bssInRange": true,
  "exclusionEnabled": false,
  "events": ["submitted", {"event":"action8","status":1}, "pass", "pass", "pass",
             {"event":"policy","signalRemoval":false,"rateRemoval":false}]
}
EOF
```

Expect four stored pairs, three projected candidates with classes 115, 125 and 0, `action8` set to `default_return` and `removal_disabled` with countdown 0. Replace status 1 with 0 or omit the action entirely. All three reach the same policy decision. Stop just after the response to see 3 pending. Use radio 1 without `bssInRange` for 2.4 GHz.

Supply one fresh local row and independent observations in order. `rowDelivered` includes allocation and delivery to the radio handler. Use false only for a failure before handler entry. `stationReady` includes the type check. `exclusionEnabled` supplies the separate list condition. `exclusionOnReturn` predicts only the attempt. The [input size and event bounds](#rehearse-a-btm-request) also apply here. For additional work after a response, [replay a fresh report](#replay-a-fresh-report-after-refusal).

| Event | Evidence supplied by the fixture |
| --- | --- |
| `submitted` or `buffer_failed` | Sender reached management submission or returned after allocation failed. Both start the countdown. |
| `action8` with optional status 0–8 | The response reaches ordinary WNM dispatch. Status 0 represents acceptance, 1–8 refusal and omission an unknown value. No match or stored marker is assumed. |
| `pass` or `held` | The same station reached the pending test or independently stayed behind a holdoff without new work. |
| `policy` | Effective switches at the initial selection, countdown or fresh report check. If a relevant switch is enabled or unknown, `later_policy` leaves the outcome unresolved. |
| `gap` | Lost ordering, possible replacement work or lost station context. The remaining count is unknown. |

Omit unknown inputs. Do not supply captures or identifiers. The observed request, matched response, target reassociation and service continuity stay unknown even when the local count reaches zero.

### Replay a fresh report after refusal

Use the [AP1200GI example](#rehearse-an-ap1200gi-request) with this replacement `events` array. A `report` event means the worker reached the fresh marker for the same associated station. Its `fit` and `apUpload` fields describe effective radio state at that point. Supply any earlier countdown visits and policy checks in order. Use `gap` for uncertain ordering. The tool accepts at most one such report per history.

```json
["submitted", {"event":"action8","status":1}, "pass",
 {"event":"report","fit":true,"apUpload":false,"retained":true,
  "stationBtm":true,"vEnabled":true,"radioBtm":true,"bssInRange":true},
 "submitted"]
```

The control ending at `pass` leaves 2 pending. The full example takes `local` and records `report.countdownBefore` of 2, `report.localSender` of `submitted` and a new count of 3. Stop at `local_builder` to withhold sender return. Use `buffer_failed` instead of the last event to see the same reload without submission. Supply current gate values and `retained` independently. Set `retained` to false for a confirmed empty selection list. Unknown settings stay unresolved unless one effective flag already forces the local branch.

For upload, replace the last two events with `{"event":"report","fit":true,"apUpload":true}`. Expect `upload_path` and no new sender. Use `row_copied` for a completed copy or `row_skipped` for the confirmed empty-row filter described above. Both predict `selectionCountAfterCollection` of 0 with the old countdown intact. A full collection, allocation failure or missing sample leaves that count unknown. Omit both events in those cases.

`received88` records independent AC receipt for this report. `received89` records a separately observed new selection reaching this AP and ends the history with an unknown remaining count. Neither receipt implies the other. Even an observed 88 leaves missing settings and unobserved local collection unresolved. Start another rehearsal for a new selection. The original request, stored count, sender and exclusion fields always describe the initial 89.

### Rehearse a measurement check

Replace the `events` array in the [AP1200GI example](#rehearse-an-ap1200gi-request) with this synthetic history. It supplies one `measure` visit after refusal with no fresh marker at that visit. Keep the station associated and use the current serving radio throughout. Retain `bssInRange` in `measure` on **both** bands.

```json
["submitted", {"event":"action8","status":1}, "pass",
 {"event":"measure","ready":true,"kickHold":0,"roamHold":0,"retained":true,"remaining":0,
  "age":19,"phase":1,"interval":2,"triggers":1,"rssi":-76,"threshold":-75,
  "lowSignal":2,"required":3,"bssInRange":true,"kEnabled":true,"bssRrm":true,
  "stationRrm":true,"room":true},
 "measure_submitted",
 {"event":"report","fit":true,"apUpload":false,"retained":true,
  "stationBtm":true,"vEnabled":true,"radioBtm":true,"bssInRange":true},
 "submitted"]
```

Read `measurement` separately from `report`. Stopping at `measure` predicts `queued` with BTM at 2, measurement at 3 and no sender evidence. The full history supplies a local measurement submission, a later independently processed report and a local BTM submission. Expect BTM at 3 with measurement still at 2. Neither submission proves an air exchange. No report is inferred from eligibility.

| Inputs before the [worker visit](#when-can-ap1200gi-solicit-another-measurement) | Meaning |
| --- | --- |
| `ready`, `kickHold`, `roamHold` | Confirm the worker and station prerequisites including a usable sample. Use false for a confirmed early exit. Supply remaining holdoffs in counts. |
| `retained`, `remaining` | Independent presence of prior candidates and the measurement counter before the visit. The top-level `countdown` tracks BTM. |
| `age`, `phase`, `interval` | Spacing count, interval count before increment and current check interval. Use `age` 18 to defer. |
| `triggers`, `rssi`, `threshold`, `lowSignal`, `required` | Use 1 for signal, 2 for rate, 3 for both or 0 for neither. Supply signed signal fields before adjustment, prior low count and effective count requirement. |
| `reference`, `percent`, `tx`, `rx`, `lowTx`, `lowRx` | For a rate-only control use 100, 20, 20, 0, 2, 0 respectively and the example signal. Use converted rates in the same units, bounded to 0–65535 in this fixture. Only 5 GHz queues this request. |
| `bssInRange`, `kEnabled`, `bssRrm`, `stationRrm`, `attempts`, `room` | Supply the interface check, effective measurement gates, prior attempt byte if needed and space in the request list. `rssiUpload` controls the closed-gate fallback. A known closed gate with missing fallback evidence rules out solicitation but leaves the countdown unresolved. |

Append `measure_submitted`, `measure_buffer_failed` or `dispatch_blocked` immediately after admission only with evidence of that outcome. The last case covers a blocked dispatch before the helper call. All three leave the scheduled measurement countdown in place. Omit unavailable values. Use `gap` on lost ordering. A `pass` requires an eligible BTM test. Include it explicitly before a later `report` when measurement has expired and a retained list and BTM count remain.

For the no-new-report control, replace the last two events with three `no_report` events. Each represents one confirmed later countdown visit without a new trigger or fresh marker. Expect `collection` of `due`, BTM still at 2 and retention unknown. Supply `row_copied` or `row_skipped` for confirmed clearing, or `row_missed` only for a confirmed bypass of row processing. A cleared list cannot be reused in this history. To check the same collection after a local restart, append two `no_report` events to the full example. BTM stays at 3 while the measurement count reaches 0.

`received88` and `received89` still require independent observations. A new 89 ends the history. To check after expiry, insert two more `pass` events and the disabled `policy` from the original example before `measure`. Compare `roamHold` of 0 and 1.

### Compare AP1200GI trigger settings

For this exact build, `roam-control r5010 ap1200gi-v3-20200812` returns `target.requested` for one isolated 87. Only masks 0–3 and switch codes 0–1 are classified. Use the shape below for synthetic `roam-btm` inputs. Never use the requested fields as radio observations.

```sh
node tools/lab.js roam-btm r5010 ap1200gi-v3-20200812 <<'EOF'
{
  "control": {
    "path":"update",
    "saved":{"band24":3,"band5":2},
    "edit":{"band24":0,"band5":0},
    "running":{"band24":3,"band5":2},
    "requested":{"kEnabled":true,"vEnabled":true,
      "band24":{"triggers":3,"signalRemoval":false,"rateRemoval":false},
      "band5":{"triggers":2,"signalRemoval":false,"rateRemoval":false}},
    "effective":{
      "band24":{"triggers":3,"kEnabled":true,"vEnabled":true,"signalRemoval":false,"rateRemoval":false}
    }
  }
}
EOF
```

Read `control` independently of the BTM stage. Both `savedAfter` values are 0. The predicted `runningAfter` values stay 3 and 2. The separately supplied request agrees on both masks. No transmission is predicted. The 2.4 GHz sample confirms a mismatch with the goal. The 5 GHz radio remains unknown.

- Use `update` for a successful save with the merged section reaching the setter. `saved` and `running` are independent prior masks. Use 0 for confirmed empty membership, 1 for signal, 2 for rate and 3 for both. In `edit`, 0 explicitly clears the saved list and `"omit"` preserves it. A missing or null entry means unknown. Use `save_only` when the setter was confirmed skipped.
- For a successful fresh load use `startup` with only `saved` as the controller input. Set both saved masks to 0 for confirmed absence. Compare a separate zero request with one verified radio, then both. With no controller history supply just `requested` or `effective`, or both.
- `maskMatchesPrediction` compares the request mask with the controller prediction. `radioMatchesRequest` compares the five fields per radio. `radioMatchesGoal` checks a zero mask, k and v enabled and both removal switches off. A known conflict makes `bothRadiosMatchGoal` false. True requires every field on both bands. Otherwise it stays null. These checks cannot establish BSS capability or service.

**Report in flight.** Add the following synthetic fields inside the top-level object of the [AP1200GI request example](#rehearse-an-ap1200gi-request), replacing its `events`. For this visit `control.effective` supplies only the selected radio's `triggers` and `kEnabled`. Omit those inputs from `measure`. Keep the initial BTM gates and the later report and policy observations independent.

```json
{
  "control":{"effective":{
    "band24":{"triggers":0,"kEnabled":true,"vEnabled":true,"signalRemoval":false,"rateRemoval":false},
    "band5":{"triggers":0,"kEnabled":true,"vEnabled":true,"signalRemoval":false,"rateRemoval":false}
  }},
  "events":["submitted",{"event":"action8","status":1},"pass",
    {"event":"measure","ready":true,"kickHold":0,"retained":true,"remaining":3,"phase":1,"interval":2},
    {"event":"report","fit":true,"apUpload":false,"retained":true,
     "stationBtm":true,"vEnabled":true,"radioBtm":true,"bssInRange":true},
    "submitted"]
}
```

Try radio 1 and 2. At `measure` expect `no_trigger`, no new measurement sender and both counters at 2. The independently supplied report and local submission reload BTM to 3. Replace the final two events with `"no_report"` to keep BTM at 2. Stop at `measure` and remove the selected radio sample to check an unknown decision. No observation of a client response, new AC selection, movement or continued service follows from these predictions.

### Replay a local measurement event

Use the [report in flight fixture](#compare-ap1200gi-trigger-settings) with both effective masks zero. Keep the events through `measure`. Replace the final `report` and `"submitted"` with **one** of these synthetic `local_measure` objects. Try both radio 1 and radio 2.

| Object | Expected `localMeasurement` |
| --- | --- |
| `{"event":"local_measure","source":"signal"}` or use `"inactivity"` | `producer: "fit_skipped"`, ineligible. |
| `{"event":"local_measure","source":"receive","wasInactive":true,"activityEnabled":true}` | Radio 1 gives `active_only`, ineligible. Clear the old inactive bit for `unchanged` or disable activity reporting for `disabled`. Radio 2 leaves the producer and eligibility unknown. |
| `{"event":"local_measure","source":"direct"}` | Unknown producer, dispatch, eligibility and sender. Add `"dispatched":false` only for a confirmed block before handler entry. |
| `{"event":"local_measure","source":"direct","dispatched":true,"record":"zero","delivered":true,"radioStation":true,"buffer":true}` | Conditional on independently supplied dispatch and successful gates, expect `eligible: true`, `stateWritten: 4` and `sender: "submitted"`. The producer remains unknown. |

For the direct case `record` describes the service lookup or creation. Use `failed` or `nonzero` to stop before the helper. With `zero`, set `delivered`, `radioStation` or `buffer` false in turn for `handoff_failed`, `no_station` or `buffer_failed`. Each still predicts the state write on return. Omit any of these gates for an unresolved sender. Never supply an identifier.

This check can run while BTM is pending or after the disabled removal check, before a fresh report. It consumes no worker visit. In the example the periodic result stays `no_trigger`, both counts stay at 2 and the list stays available. Restore the final two events **after** the local check to rehearse an independently processed report and BTM reload. Neither `observedRequest` nor `matchedReport` in `localMeasurement` is inferred. Verify actual frames, attribution, subsequent steering and service separately.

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
| `neighborReport` | Specific Neighbor Report bit in the RRM Enabled Capabilities element | Separate requests and responses. Only matched replies contribute to `empty` (token only) or `withCandidates` (at least one structurally valid entry). |
| `btm` | BSS Transition bit in Extended Capabilities | Queries, requests and response statuses are counted independently. `accepted` and `rejected` require matching requests. `targetReassociations` additionally requires the client to name the old AP in a reassociation request to the accepted target and a successful response from that target. This does not establish causation or traffic recovery. |
| `ft` | Mobility Domain and an FT AKM in the same frame. Separate counts show either alone. | FT authentication and over-the-DS actions are separate. An accepted exchange needs matching single FT AKM, mobility domain and structurally present FT elements. `successful` requires these again in a matched target reassociation and success response. Over-the-DS also checks the original AP. Explicit failure statuses are counted separately at exchange and reassociation stages. |

`neighborReport.byRequest` splits requests by SSID element form (`named`, `emptySsid`, `omitted`). It counts each matched reply in the original request's group. `withOtherBssid` is the subset of `withCandidates` listing at least one BSSID different from the responder. Repeated entries count once per reply here. `aboveFive` counts matched replies with more than five entries, including duplicates. These exceed the [service selector](#from-request-to-response) limit. The [driver scan](#omitted-and-empty-ssid-elements) has a separate space limit. Neither the count nor request form alone identifies a branch. Use [the subelement counts](#compare-matched-neighbor-report-entries) for a per-entry comparison. Verify the second AP independently in [E41](testing.md#compare-neighbor-request-forms).

`btm.shortList` is a subset of the existing BTM dialogs with the [reviewed request shape](#how-a-wired-xap-initiates-btm). It requires mode 3, timer zero, validity 255 and one to three Neighbor Report entries with one preference each, starting at 255 and descending by one. The shape cannot identify firmware, the controller, or which policy ran.

- `requests` counts that form. `refused`, `acceptedListed` and `acceptedUnlisted` require a matched response. For acceptance, the client names a target inside or outside the request list. Subtract these three counts from requests to find unresolved dialogs. Silence, a missed reply and an unmatched reply can all leave a request unresolved.
- `reassociatedListed` requires a subsequent successful reassociation to that same listed target. Subtract it from `acceptedListed` to count listed acceptances without an observed target move. The broader `btm.targetReassociations` also covers client-named targets absent from the request. A later move following a refusal cannot count toward either. Matching uses the existing bounded ledger and retains at most three extra BSSIDs per pending dialog internally. No identifiers are exported.

`btm.requestsAfterRefusal` counts a new request for the same client from the same BSSID within three seconds of a matched refusal. It covers all BTM request shapes. The next request must have a previously unseen dialog token for that pair. Conflicting known frequencies, an intervening BTM query or response for that client, an association attempt, a disconnect or a [correlation gap](#correlation-limits) can break the chain. Retry-marked frames are ignored. The analyzer uses its existing three-second matching window. A positive count cannot identify the AP timer or controller intent. Zero cannot establish cancellation or continued service.

The top-level `reassociations` counts successful matched reassociations including ordinary ones. A client moving between two BSSIDs does not demonstrate FT. Outstanding requests and accepted exchanges without a subsequent observed outcome stay unresolved. An unsupported layout or missing evidence can prevent a match even when a real handoff succeeded.

### Compare matched Neighbor Report entries

Read `neighborReport.byRequest` under `named`, `emptySsid` or `omitted`. Each group's `subelements` counts come only from complete responses that pass the [dialog checks](#correlation-limits) for that **original request**. Token-only replies contribute no entries. Orphans, mismatches, retries and BTM lists contribute nothing to these counts.

The reference is the [plain scan layout](#wide-bandwidth-and-candidate-preference) traced separately on wired FIT TL-XAP3000GI-PoE standard V1 1.0.13 Build 20211209 and 易展 V2 1.0.3 Build 20230209. The reader compares **each element 52** with that layout. A named reply, a reply with additional measurements or another writer can legitimately differ. Treat the comparison as descriptive even for omitted and empty SSID requests.

| Counters in `subelements` | What counts once per entry |
| --- | --- |
| `entries` | Every element 52, including repeated and serving BSSIDs. |
| `ordered` | A 21-byte body with just Wide Bandwidth Channel (6, length 3) then Candidate Preference (3, length 1). Values are checked separately. |
| `reversed`, `extra` | A single correctly sized pair in reverse order, or any other nested subelement ID, respectively. Both can apply. |
| `missingBandwidth`, `duplicateBandwidth`, `wrongBandwidthLength` | No field 6, more than one, or any payload length other than 3. A duplicate can also have a wrong length. |
| `missingPreference`, `duplicatePreference`, `wrongPreferenceLength` | The same checks for field 3 with required length 1. |
| `zeroPreference`, `nonzeroPreference` | Exactly one field 3 of length 1, classified by value. Two zeros count only as a duplicate. No BTM ranking applies. |
| `unexpectedWidth`, `unknownPrimary` | For a single correctly sized field 6, the width falls outside codes 0–4, or the width is recognized but the reported primary is outside the reviewed channel groups. Neither gives a center comparison. |
| `consistentCenters`, `differentCenters` | The two centers agree or disagree with the width and **reported primary** using the replay's channel geometry. Capture frequency, operating class and PHY do not supply the peer's mode. |
| `full160`, `paired160` | Subsets of `consistentCenters` for width 3. At primary 36, 50 and 0 fit the VHT160 layout, while 42 and 50 fit HE160. Neither identifies the actual channel flags. |
| `matches` | `ordered`, `zeroPreference` and `consistentCenters` all apply to this same entry. |

Two counters count **replies**. `allEntriesMatch` requires a nonempty list with every entry matching. `mixedReplies` requires both a matching and a nonmatching entry. For example, two ordered entries with consistent centers but preferences zero and nonzero give one `matches` and one `mixedReplies`. Subtract both reply counters from `withCandidates` to count lists without a match.

A wrong payload length contained within an entry leaves the dialog readable. A truncated header, overrun or short base makes the entire frame malformed and breaks pending correlations. No partial result survives from that frame. The reader keeps fixed-size totals and applies its [frame limits](#correlation-limits) independently of the 107-entry plain writer bound. It exports no per-entry values or identifiers.

The counts exclude other top-level elements from the comparison. For [requests with measurements](testing.md#compare-embedded-measurement-requests), even a correctly formed Measurement Report (39) counts as `extra` here. Even full agreement cannot identify firmware, the dispatch path, a second physical AP or a usable peer. [Verify the peer privately for E41](testing.md#check-the-peer-description-in-element-52).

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
3. **Read-only neighbor telemetry.** The controller summarizes AP measurements. The lab replays XAP station updates and compares XAP and AP1200GI row preparation on anonymous inputs. The offline readers inspect trigger arithmetic and count stock AC selections independently. Test each direction separately before comparing them with radio evidence.
4. **Configuration and client behavior.** The [profile comparison](#compare-wired-builds) and [setup fixture](#rehearse-a-switch-change) describe the direct switch path. LuCI compares a [selected pair](openwrt.md#two-ap-wlan-check) locally. The scope of any future change must account for other APs and BSSes that share a setting. Reserve network mode status and control exclusively for Channel planner, even after its future rename. The [restore rehearsal](#rehearse-exact-change-and-restore) checks byte preservation and the [FT replay](#replay-a-wlan-rebuild) traces local setup attempts. The [Neighbor Report replay](#rehearse-a-neighbor-report-reply) starts from a supplied inventory. The BTM rehearsals follow an AC selection through the [XAP response and timeout checks](#rehearse-a-btm-request) or the [AP1200GI radio countdown](#rehearse-an-ap1200gi-request). Prioritize wired peer inventory and freshness, independent readback, recovery after WLAN changes, safe cancellation on refusal and compatible FT operation across two APs. Leave unsupported controls off. Defer additional trigger telemetry and mesh work.
5. **P9.3, independent validation.** With separate authorization, compare a wired two-AP baseline and one stock setting change at a time. Use that evidence to guide opt-in implementation. Test the resulting Pipit build independently against [E41–E44](testing.md#wired-roaming-validation) for the first stable release. Record standard and 易展 results separately.
