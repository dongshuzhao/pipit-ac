# Roadmap

See [feature status](docs/features.md) for current behavior and gaps. Track hardware results in the [compatibility matrix](docs/compatibility.md).

## Priority: wired AC–AP management and roaming

Prioritize Ethernet-connected stock Chinese TP-Link APs, both standard and 易展 models operating in wired AP mode. Establish AC management and client roaming on wired uplinks first. Defer mesh pairing, mesh topology, parent selection and wireless backhaul. Existing inventory views and simulations do not establish mesh or roaming support.

Use TL-R5010PE-EN (R5010) as the primary stock controller reference for roaming policy, simulations and implementation defaults. Keep R488 findings separate for compatibility. Where R5010 behavior is unknown, leave it unresolved. Preserve evidence specific to each AP and build.

## First stable release

**Blocked pending implementation and hardware validation.** The [first stable release](docs/releases.md#first-stable-release) requires all three features working end to end under Pipit on supported wired APs. Keep the 0.x series as prereleases. Prioritize the verified configuration and client paths over additional counters.

- **802.11k Neighbor Reports** need a matched reply with a usable neighbor on the second AP.
- **802.11v BSS Transition Management** needs a matched request and response, client acceptance and a separate refusal trial. Record movement to the proposed target independently.
- **802.11r Fast Transition** needs successful FT reassociation to the other AP using an FT authentication suite.

Require [E41–E44](docs/checklist.md#first-stable-release) on two compatible Ethernet-connected APs with a suitable client, independent evidence for each feature, and a legacy fallback check. Limit claims to verified model, revision, firmware and WLAN combinations. E22 movement, switch values, advertisements and simulations alone cannot pass this milestone.

## Wired AP and client history

The controller keeps one RAM-only [event journal](docs/architecture.md#event-journal) for all managed APs and clients. [LuCI Events](docs/openwrt.md#event-history) reads up to 1,024 records on demand. AP, client and movement links filter the same window. Ordinary status still carries 40 recent entries. Synthetic checks cover concurrent arrivals, overwritten rows, restarts and private downloads. Verify the installed read-only workflow in [O04, E17 and E19](docs/testing.md#shared-event-journal). Keep current bindings and roaming evidence separate from history.

For future AP grouping, keep an implicit default group for unassigned APs and make group management discoverable. Show group context and filters in Overview and information tables only while non-default groups exist. Preserve wireless profiles and their assignments.

## Validate the controller

1. Verify discovery, DTLS negotiation and session recovery on a spare AP. Record model family, firmware revision, protocol phase and result using synthetic identifiers.
2. Check one legacy WLAN, then two slots on the same radio. Test retransmissions, moves, delayed departures, changed credentials and restart recovery.
3. Verify the modern wireless configuration on dual-band hardware. Measure mixed-mode behavior separately with SAE and WPA2 clients.
4. Check the SDK package, service reload, storage use, rpcd permissions and LuCI actions on a real OpenWrt installation.

## Extend the driver

Check element 81 reports against AP hardware, configuration readback and recovery after a partially applied update. Prioritize verified k/v/r configuration and client behavior over further roaming telemetry. Investigate radio tuning and wired port features independently. Require hardware evidence before enabling settings that affect management connectivity.

## P4 implementation and validation

- [WLAN availability and admission](docs/openwrt.md#wlan-schedules-and-admission) use the existing managed drivers. Check wall-clock behavior, per-slot decisions and client connectivity on hardware.
- [Recovery and replacement](docs/openwrt.md#recovery-and-replacement) expose recovery steps and draft assignment transfers. Rehearse with isolated hardware before any real migration.
- [Client history](docs/openwrt.md#client-traffic-history) stays in browser memory. Compare sample cadence and units with AP diagnostics.
- [Offline plans](docs/testing.md#offline-policy-plans) cover roaming scores, IPTV port assignments, reconciliation and standalone migration. Collect specific device evidence before extending the wire protocol.

## P5 offline coverage

[Rehearsals](docs/testing.md#p5-offline-rehearsals) exercise pairing, firmware transfer, client actions, port masks, radio transitions and bandwidth budgets. The [channel planner](docs/openwrt.md#tx-power-trials) now also previews a relative power change. The daemon reports configured levels and signal sample ages. All device writes for these new scenarios remain deferred.

Next, compare event sequences with independent observations in E31–E35. Resolve physical port numbering, steering field meanings and rate units by model. Establish management path protection and recovery before considering live changes.

## P6 offline and host work

- Reconciliation displays slot intent, action outcomes and matching statistics. Use independent observations for [retry planning](docs/testing.md#configuration-recovery). Full device readback and automatic recovery remain open.
- [AP traffic history](docs/openwrt.md#ap-traffic-history) runs in memory by default with optional checkpoints. Measure flash writes and memory pressure on the router.
- Generated reports for four XAPs and AP1200GI V3 cover per-band capacity, raw power ranges and omitted flags. [LuCI cautions](docs/openwrt.md#editing-from-luci) cover three exact builds without an element 118 entry. Verify actual join reports and template compatibility separately.
- [IPv6 unicast](docs/openwrt.md#ipv6-unicast) works on loopback alongside IPv4. Test actual discovery and session selection before considering IPv6-only operation.
- Replacement drafts recheck target state and offline exports include a rollback copy. Rehearse on a spare pair.
- [Multi-AP balancing](docs/testing.md#multi-ap-balancing) runs offline with supplied neighbor evidence. It does not move clients. Confirm the candidate data source before implementing live coordination.

## Planned AP features

The [offline lab tools](docs/testing.md#offline-ap-feature-checks) collect evidence without changing an AP. None of these commands pairs a device, steers a client, installs an image or changes a port. Track device results separately under [E21–E24](docs/checklist.md).

| Priority | Feature | Work possible without hardware | Evidence needed before enabling writes |
| --- | --- | --- | --- |
| 1 | Wired roaming | Verify configuration, rollback and client exchanges for k, v and r by build. Use the [setup fixture](docs/roaming.md#rehearse-a-switch-change) to test incompatible and unknown conditions. | Establish stock behavior on two compatible wired APs before enabling writes. Verify Pipit separately with [E41–E44](docs/checklist.md#first-stable-release). |
| 2 | IPTV switching | Compare the dry-run port checker against port inventories per hardware revision. Replay multicast captures on each side. | Start with an isolated AP306I. Identify physical port numbering, preserve the management link and verify joining, leaving, forwarding isolation, reboot persistence and recovery. |
| 3 | Manual firmware installation | Check a local reference and AP inventory. Compare the synthetic transfer model with independently documented block and offset rules. Reject model and revision conflicts. | A spare AP with a documented recovery method. Verify vendor image checks, the transfer state machine, storage limits, rejoin and actual post-update version. Do not assume rollback support. |

Start with reversible diagnostics. Keep active commands opt-in per verified driver and revision. Require an explicit target and a recovery procedure for disruptive operations. Keep local image checks on the host and avoid storing images on router flash. Automatic online image lookup remains out of scope.

### Other remaining work

| Area | Offline next step | Hardware boundary |
| --- | --- | --- |
| Configuration reconciliation | Exercise partial failures, restart and retry with simulated readback. Distinguish desired, acknowledged and observed values. | Establish which values each device can report and whether restoring them works. |
| AP lifecycle and transport | Test concurrent inventory changes, address changes and controller failover on virtual networks. | Validate address changes, credential changes, replacement and failover with actual APs. |
| WLAN and radio controls | Extend schedule and admission tests to capacity and security profile changes. Extend codecs only with known formats. | Verify radio on/off, rates, open WLANs, SAE-only, OWE, PMF, individual keys, 6 GHz and multi-link provisioning with matching clients. |
| Client and network policy | Test balancing across repeated observation windows and conflicting neighbor evidence. | Verify disconnects, bandwidth limits, enterprise access, portal and accounting independently. |
| Wired management | Build inventories and previews for port roles, trunks and PoE. | Confirm port and power behavior per model. |
| Operations | Test optional history storage, retention and traffic aggregation under router memory limits. | Check writes, upgrades, recovery and LuCI permissions on target systems. |

## P7 offline coverage

See the [test procedure](docs/testing.md#persistence-and-concurrent-sessions). Each row describes simulation coverage. Hardware status remains in the compatibility matrix.

| Area | Covered locally | Remaining work |
| --- | --- | --- |
| P7.1 Recovery | [Every step of two representative queues](docs/testing.md#queue-interruption-matrix), failed removal checkpoint and repeated restart | Verify actual deletion of absent slots, replacement behavior and type 118 effects with independent AP readback |
| P7.2 Storage | Failed state edits, bounded history, duplicate minutes and stale checkpoints | Measure sustained write volume and memory under concurrent traffic and actual filesystem exhaustion |
| P7.3 Sessions | Duplicate address, address change, concurrent loopback peers and delayed departures | Larger fleets and longer rejoin traces |
| P7.4 Reports | Missing, repeated and invalid flags, ambiguous bands and slot guidance | Compare independent AP and client observations per firmware |
| P7.5 Scheduling | Relocated guest policy, UTC boundaries, busy opening, Sunday rollover and backward clock jumps | Verify midnight edits on a stock AP |
| P7.6 Planning | Stable ties, repeated reports and simulated cooldown windows | Longer traces with changing capacity and independently sampled signal |
| P7.7 LuCI and OpenWrt | Mock actions, translated write errors and synthetic backup restore | Browser layouts in three languages, package upgrades and on-router restore |

## P8.1 Address changes and reconnects

[Session routing](docs/protocol.md#session-routing-and-address-changes) uses transient discovery evidence and the live endpoint. The [rotation fixture](docs/testing.md#address-rotation-and-session-ownership) exercises three identities, IPv4 and IPv6, endpoint reuse, conflicting claims, crossed handshakes and client movement. The next hardware question is whether each stock AP rediscovers automatically after a controller restart or idle expiry. An AP that sends only a ClientHello after reboot needs further investigation before enabling any fallback.

## P8.2 Client and reader pressure

The [bounded workload](docs/testing.md#client-and-reader-pressure) exercises retained rows, live association ownership, stalled readers and history file replacements. Measure real flash activity separately.

## P8.3 Metric-rich status

[Status measurements](docs/testing.md#metric-rich-status-measurements) cover 128 to 4,096 mapped clients, bounded socket reads and snapshot memory. Local status now encodes rows individually.
## P8.4 Concurrent polling

[Loopback echo measurements](docs/testing.md#ap-echoes-during-concurrent-polling) cover bursts of simultaneous readers and AP replies. The controller shares one snapshot within a poll and bounds UDP work per family. Next measure staggered readers that miss batching and compare direct socket delivery with rpcd and LuCI on constrained hosts.

## P8.5 Midnight admission and profile edits

[Legacy and Modern regressions](docs/testing.md#midnight-admission-and-profile-edits) cover mixed cached decisions, a newer client move, profile swaps, allowlist reloads and deferred closure of a relocated slot.

## P8.6 Simultaneous schedule recovery

[Four-peer recovery](docs/testing.md#simultaneous-schedule-recovery) covers missed windows, partial application, rejected removals, retry exhaustion and independent saved ownership. Recovery uses the current UTC window.

## P8.7 Staggered rejoins

[Two controller restarts](docs/testing.md#staggered-rejoins) cover independent AP inventories, partial queues, a schedule change during downtime and fresh client ownership.

## P8.8 Rejected recovery deletes

[Absent-slot simulation](docs/testing.md#rejected-deletes-for-absent-wlans) covers both drivers, repeated rejection, partial confirmation, restart and reload. The controller keeps rejected removals pending and preserves the full AP result code. The stock response to deleting a missing WLAN remains unknown.

## P8.9 Failed deletion checkpoint

[Loopback persistence failure](docs/testing.md#failed-deletion-checkpoint) combines a successful AP delete, an unwritable checkpoint, two rejections and an eventual confirmation after restart on both drivers. The Events tab identifies the affected slot until the event expires or the daemon exits.

## P8.10 Shared controller state

[Cross-AP isolation](docs/testing.md#cross-ap-persistence-isolation) exercises both driver pairings. A successful profile write on B preserves A's unresolved removal through restart. A's retry leaves B's settings and fresh client binding intact.

## P8.11 Shared reload rollback

[Multi-AP reload](docs/testing.md#multi-ap-reload-rollback) covers open and flush failures before publication, unchanged client bindings, successful retry and independent queue completion in both driver orders.

## P8.12 Restart before the first send

[Staggered recovery after a shared save](docs/testing.md#restart-before-the-first-send) covers both driver orders, unchanged AP inventories at interruption, retained offline reservations and a quiet identical reload.

## P8.13 Configuration changes during downtime

[Downtime edits](docs/testing.md#configuration-changes-during-downtime) cover a renamed reservation, an abandoned reservation, independent progress after a rejected removal and convergence after confirmation in both driver orders.

## P8.14 WLAN acknowledgement matching

[Live slot reuse](docs/testing.md#wlan-acknowledgements-and-sequence-reuse) covers distinct stale sequences, rollover, retries and full message type matching. Result-only replies can be identical once the same number is allocated again.

## P8.15 Control message dispatch

[Control type checks](docs/testing.md#control-message-type-dispatch) cover discovery, onboarding, events, echo and reset in Legacy, Modern and Probe. The controller matches the complete type before selecting a handler.

## P8.16 Delayed WLAN replies after reconnect

[Replacement sessions](docs/testing.md#delayed-wlan-replies-after-reconnect) exercise overlapping command numbers on the same AP socket in Legacy and Modern. Compare queue progress, idle time, saved slots and fresh client ownership.

## P8.17 Fragmented station reports

[Fragment checks](docs/testing.md#fragmented-reports-after-reconnect) cover reconnects on the same AP socket, out-of-order delivery, duplicates, expiry and conflicts. Reassembly now compares all four normalized header bytes and rejects contradictory end markers.

## P9.1 Stock multi-AP roaming

The [roaming evidence matrix and roadmap](docs/roaming.md) separate Neighbor Report, BSS Transition Management and Fast Transition. The first stage provides a read-only R5010 control decoder and expanded incoming envelope counts. Keep steering, forced removal and FT configuration disabled. Interleaved fragment tests remain deferred.

## P9.2 Passive management-frame evidence

The [offline analyzer](docs/roaming.md#passive-management-frame-analyzer) separates k/v/r advertisements, actions, matched exchanges and observed reassociation outcomes. Synthetic tests cover raw 802.11 and radiotap captures. The [frequency checks](docs/roaming.md#capture-frequency-evidence) reject contradictory pairs within a BSSID while preserving cross-channel A→B→A trials. Raw or missing channel metadata leaves frequency coverage unknown. Reused dialogs can undercount repeated moves. Independent coverage and service measurements remain necessary. Do not infer service continuity or enable steering from these counts.

## Wired roaming configuration

The [R5010 configuration trace](docs/roaming.md#wired-xap-configuration-path) distinguishes the flag used to select recipients from the 11r model warning. XAP1800GI V1 1.0.9 and XAP1807GC V1 1.0.7 have direct RRM and BTM setters but their FT setters return without changing state. Both reviewed XAP3000GI builds have security-dependent FT setup. The [offline checks](docs/roaming.md#rehearse-a-switch-change) cover these paths. No build has passed the hardware cases.

**Element 87 recovery remains blocked.** [R5010 rebuilds the control](docs/roaming.md#can-a-switch-change-be-reversed) from shared settings and separate strategy state. A settings save can change an inactive removal flag, effective mode can hide per-band inputs and the settings stores on all four wired XAP builds retain only the named fields. The [offline rehearsal](docs/roaming.md#rehearse-exact-change-and-restore) preserves all unrelated bytes on supplied synthetic records. It stops on stale or ambiguous baselines, incomplete BSS setup, drift or missing independent readback. Neither a reply nor an identical retry verifies per-BSS recovery. No independent prior complete record, effective-state readback or verified rollback has been found.

**Cached FT across WLAN changes.** The [two XAP3000GI traces](docs/roaming.md#cached-ft-across-wlan-changes) distinguish the local 87 record, the shared FT switch and the radio profile. A security or name change can replace the base suites and retry FT without another 87. A later radio group can request a different value. The [offline replay](docs/roaming.md#replay-a-wlan-rebuild) checks transition, reversal and partial failure. The [E43 rebuild checks](docs/testing.md#ft-after-a-wlan-rebuild) still need independent per-BSS readback and physical verification.

**Wired FT domain check.** On XAP3000GI V1 1.0.13 and 易展 V2 1.0.3 the [reviewed driver writers](docs/roaming.md#compare-two-wired-bsses) supply the same fixed ID. The [two-AP rehearsal](docs/roaming.md#two-ap-rehearsal) checks fresh IDs and a shared FT suite independently across configuration, driver object creation and wired rejoin. R5010 selection or readback of the ID is unverified. Equal IDs can span unrelated WLANs. Require independent [E43 evidence](docs/testing.md#ft-after-a-wlan-rebuild) under Pipit.

**FT advertisement after edits.** The same two wired builds [generate RSN selectors](docs/roaming.md#rsn-selectors-after-a-wlan-change) from the final per-BSS mask for beacons and probe responses. A supplied element or an existing template can follow a different path. The [pair rehearsal](docs/roaming.md#compare-generated-and-observed-lists) compares each fresh synthetic list separately, including changes to the base suite with FT still present. Keep the setter prediction, final input and observed frames separate. No independent R5010 readback or hardware success is established.

**802.11k Neighbor Report replies.** The [four wired XAP traces](docs/roaming.md#how-a-wired-xap-answers-a-neighbor-request) cover the named service's first five eligible entries and build-specific empty replies. On XAP3000GI V1 and 易展 V2 the [peer inventory](docs/roaming.md#how-a-peer-bss-reaches-the-selector) can retain a stale binding and channel. Omitted and zero-length SSID elements can reach a separate [radio scan cache](docs/roaming.md#scan-cache-after-a-peer-change). A visible rename can leave both names, and a hidden update can refresh a row carrying the old name. [Replay replacement, loss and pre-reply aging](docs/roaming.md#replay-a-scan-cache-history) with independent peer comparisons. Both drivers have [conditional in-service scans](docs/roaming.md#can-a-serving-radio-hear-a-peer-on-another-channel). [Completion and return](docs/roaming.md#does-a-peer-survive-scan-completion) cannot establish retention. A pending ACS report can start another flush even if the next scan fails. [Replay the order](docs/roaming.md#replay-scan-completion-and-return) independently of channel coverage. In [element 52](docs/roaming.md#how-the-scan-cache-describes-a-peer), the resolved channel and Country determine class. A separate mode supplies PHY. Reachability and security bits are fixed. Both [plain scan writers](docs/roaming.md#wide-bandwidth-and-candidate-preference) distinguish VHT160 and HE160 center layouts and set preference to zero throughout the list. [Embedded measurements](docs/roaming.md#measurement-requests-inside-a-neighbor-request) can shorten the cached prefix on both builds. [Replay the cutoff](docs/roaming.md#replay-measurement-requests-offline) independently of the conditional serving BSS append. [Matched air counts](docs/roaming.md#compare-matched-neighbor-report-entries) separate single zero preferences, both center layouts and mixed lists by request form. [Compare the description](docs/roaming.md#compare-a-scan-description-offline) with independent peer values even if the primary stays fixed. Off-channel learning with clients and wired peer withdrawal remain unverified. R5010's 88/89 steering path is separate. [E41](docs/testing.md#neighbor-reports-after-a-peer-change) requires a matched reply under Pipit with a usable, current entry for the second physical AP.

**802.11v BSS Transition Management.** The [R5010 selection trace](docs/roaming.md#how-a-wired-xap-initiates-btm) and [offline rehearsal](docs/roaming.md#rehearse-a-btm-request) cover XAP1800GI V1 1.0.9, XAP1807GC V1 1.0.7 and XAP3000GI standard V1 1.0.13 and 易展 V2 1.0.3. Each can use the first three candidates from a fresh 89. [Explicit refusal](docs/roaming.md#what-ends-an-ac-request-after-refusal) leaves two retries possible while the client stays associated, even with both removal switches off. A reset can clear pending work. A dispatched timeout can also find no work on the 1800-series builds. Neither establishes a refusal policy. A negative finish may start a separate steering check. Acceptance can count locally without a move. Keep live steering off pending a voluntary path and independent [E42](docs/testing.md#btm-after-refusal) evidence under Pipit, including continued source service after refusal.

**AP1200GI V3 1.0.4.** The [separate wired 89 path](docs/roaming.md#btm-on-ap1200gi-v3) can submit a request on either radio. Its ordinary WNM dispatcher ignores both acceptance and refusal. The [radio countdown](docs/roaming.md#rehearse-an-ap1200gi-request) reaches a weak-client removal check after three eligible visits without retrying. Refusal does not cancel the countdown. Check removal controls and serving-radio exclusion independently. [Measurement checks](docs/roaming.md#when-can-ap1200gi-solicit-another-measurement) can queue new work during or after BTM. Signal can trigger on both bands and rate only on 5 GHz. [R5010 settings edits](docs/roaming.md#can-r5010-clear-the-trigger-masks) can remove saved criteria while leaving running trigger bits set. A fresh load can start at zero. [Compare both radio copies](docs/roaming.md#compare-ap1200gi-trigger-settings) independently. Zero masks suppress the reviewed periodic checks and leave pending work intact. FIT skips the signal and inactivity event producers. The 2.4 GHz receive branch reports activity returning. The [direct local request](docs/roaming.md#local-measurement-events-in-wired-fit-mode) has no verified FIT producer on either band. [Rehearse dispatch](docs/roaming.md#replay-a-local-measurement-event) separately from submission. [Rehearse](docs/roaming.md#rehearse-a-measurement-check) a held countdown and collection clearing the retained list. [Fresh report handling](docs/roaming.md#can-r5010-keep-a-fresh-report-from-restarting-btm) depends on two effective radio settings. R5010 can request the upload path but cannot independently confirm either setting through the reviewed exchange. [Replay](docs/roaming.md#replay-a-fresh-report-after-refusal) a local restart using a retained list separately from collection, AC receipt of 88 and a new 89. Keep steering disabled.

**FT refresh evidence.** On both reviewed wired XAP3000GI builds the [FT beacon request](docs/roaming.md#which-edits-refresh-the-rsn-element) does not replace a probe template. The incremental callback has a separate band guard. Both builders check the same application list before optional input. The [offline pair](docs/roaming.md#check-template-age-and-supplied-inputs) separates these inputs and template age after the final radio group. Stock edit reachability, actual transmission and independent readback remain open.

**Wired priority.** The [selected-pair review](docs/openwrt.md#two-ap-wlan-check) identifies missing evidence for E41–E43. The [shared setting preview](docs/openwrt.md#shared-setting-scope) checks all adopted APs separately. A chosen pair cannot restrict a controller-wide setting. The [shared rehearsal](docs/roaming.md#rehearse-a-shared-change-and-restore) checks one common synthetic record across all declared recipients. It stops on scope drift and tracks each AP until its complete original and all BSSes match. The [post-failure check](docs/roaming.md#reconcile-a-stopped-shared-change) replays a stopped fixture and compares independent reads after a rejoin or inventory change. It distinguishes restored, still changed, conflicting and unknown targets without retrying. The [three-AP simulation](docs/testing.md#multi-client-wired-roaming) follows seven clients through overlapping BTM decisions and independent station reports. It checks that only confirmed moves change ownership and the counts used for the next balancing proposal. Keep the pre-change restore check on the backlog. Before admitting a shared synthetic change, verify that every affected BSS could restore its original switch value. Check both directions against current security and BSS prerequisites and retain the fresh checks immediately before restore. Defer AP1200GI V3 pending measurement tokens, late reports, BTM refusal branches and similar firmware and capture edge cases to separately authorized physical validation. Keep the direct event unresolved without a verified FIT producer. Live roaming changes and steering stay blocked. Require a fresh baseline per target, verified voluntary behavior and reconciliation on partial failure before any live transaction.

For E41, defer the comparison of retained Measurement Request slots with Measurement Reports in matched synthetic Neighbor Report captures. Check report order and serving BSSID position without retaining identifiers or inferring a serving append from position alone. Prioritize [E41 peer accuracy](docs/testing.md#check-the-peer-description-in-element-52) and [channel coverage](docs/testing.md#neighbor-reports-across-channels) over further telemetry.

## LuCI roaming and radio planning

**Roaming** follows **Wireless networks** in LuCI. Start with three independent native options. Explain the benefit beside each name. **802.11k** helps devices find nearby access points. **802.11v** lets an AP suggest a switch that the client can refuse. **802.11r** can shorten handoff for compatible devices. A change of AP alone proves none of these features.

**Available now.** Show one [local preview](docs/openwrt.md#roaming) notice. Selecting an option checks the connected APs and their confirmed WLAN assignments. Both roles can inspect the [shared scope](docs/roaming.md#preview-shared-setting-scope) by band and slot, including unrelated WLANs, offline APs and incomplete assignments. Keep raw Join flags, firmware limits and unknown effective settings separate. The controller groups matching configurations on distinct APs in status. Show an example peer by AP, band and slot or explain the blocker. Group shared guidance and name affected networks when security matters. Show recent client moves separately. Keep [technical evidence](docs/roaming.md#compare-wired-builds), build comparisons, hardware results and the two kinds of AP reports behind diagnostics. Keep search and pagination for busy networks. Keep feature choices across polls and tabs until reload. An empty feature selection skips the checks. Both roles can choose a source and any matching slot on another AP. Read-only users see all three checks without feature switches. Revalidate the pair on every snapshot, even on a hidden tab. Preserve it through reordering and clear it on lost confirmation, changed assignments, session changes or expiry. No UCI drafts or apply actions in preview.

**TODO for live settings.** Use the R5010 wired interface as the design reference. The survey establishes input ranges only. Defaults and AP limits remain unknown. Keep R488 compatibility evidence separate. Only expose settings with verified semantics and recovery.

| Group | Intended controls | Still to verify |
| --- | --- | --- |
| Basic | Independent 802.11k, v and r requests. Show the affected APs, bands and WLANs before applying. | Confirm the current state, target scope, security requirements, AP and client dependencies for each feature. |
| 2.4 GHz and 5 GHz | Allow signal strength (−95 to −60 dBm) and rate (1–40%) criteria per band. Preserve inactive values. | The mask can contain both. Verify precedence, rate reference, effective mode overrides and how to clear a criterion safely. Keep the separate forced removal settings out of scope. |
| Advanced | Check interval (1–10 s), signal difference (5–15 dB), temporary access exclusion (0–10 s), probe reporting switch and its interval (10–60 s). | Verify units and effects, especially exclusion, reporting scope and interval encoding. Never infer probe reporting from a trigger or AP measurement. |

1. **Validate before saving.** Check ranges, combinations and exact AP and WLAN eligibility against fresh data in LuCI and the controller. Explain unsupported targets, security conflicts and unknown state individually. Block ambiguous or unsafe changes. Related firmware is a hint only.
2. **Separate requested and applied.** Once verified, use native Save to stage requested policy and Save & Apply to initiate delivery. Distinguish pending, applied, unsupported, failed and unknown for each target. Require verified readback for applied. An acknowledgement alone cannot show client behavior.
3. **Recover safely.** Verify the full reversible settings transaction, preserving unrelated fields. Keep the previous confirmed settings per target. Exercise partial failure, rollback, lost replies, restart and rejoin. Reconcile before retrying and show unresolved targets explicitly. Require [E41–E44](docs/checklist.md#first-stable-release) before claiming working roaming.

Keep the `plan` tab ID and **Channel planner** label for channel previews and [manual TX trials](docs/openwrt.md#tx-power-trials). Rename it to **Radio optimization** (射频调优 / 射頻調校) when automatic power management is implemented. Update the label, translations, documentation and tests together.

**Channel planner is the only home for network mode**, including both reported status and any future control. Keep it there through the rename. Omit it from Roaming and Controller. Pipit has no verified source or reversible writer for network mode. Never infer it from a local planner strategy.

## Stock neighbor selection and read-only telemetry

The [R5010 decision path](docs/roaming.md#how-the-stock-controller-chooses-neighbors) separates station triggers (88), candidate lists (89) and RRM measurements (93). Bounded AP summaries, the [local source check for 88](docs/roaming.md#local-source-check-for-element-88) and offline result inspection are simulation tested. The check separates matching, elsewhere and unknown rows before event processing. It cannot establish stock admission or k/v/r outcomes.

The [offline 88 reader](docs/roaming.md#inspect-a-stock-trigger) reproduces R5010 and R488 row method selection, signed conversion and candidate adjustment on synthetic reports. The [downstream signal checks](docs/roaming.md#signal-comparisons-by-build) differ. An isolated trigger leaves band penalties, candidate eligibility and outcomes unknown.

The [wired XAP preparation trace](docs/roaming.md#how-wired-xaps-prepare-element-88) covers XAP1800GI V1 (1.0.9), XAP1807GC V1 and XAP3000GI standard V1 and 易展 V2. Control 87 byte 20 reaches the [conditional reporting branch](docs/roaming.md#control-and-report-readiness). The AP also checks station eligibility and readiness. The lab covers per-station method retention and explicit reallocation. The [AP1200GI comparison](docs/roaming.md#wi-fi-5-ap1200gi) covers its different control layout, unsigned replacement and empty neighbor list on a serving zero. Keep newer builds and runtime behavior unverified.

The [XAP station lifetime trace](docs/roaming.md#xap-station-capability-lifetime) and synthetic replay cover local copies, same-BSS repeats, failed refreshes, detachment and reuse on those four builds. A probe can postpone maintenance without updating RRM or BTM. The conditional sweep does not establish a mask lifetime or a default wired schedule. Keep station flags separate from the RCPI method cache and probe upload.

Deferred work includes XAP report retries after collection and the AP1200GI's independent conditions for clearing observations and including a station with no neighbors. Keep a missing report distinct from an empty row. Require direct evidence before attributing either to a switch or linking it to an AC decision.

On authorized hardware, check which reports appear without stock controller configuration on wired standard and 易展 APs. Verify radio and WLAN IDs against independent association evidence. Keep 88, 89 and 93 separate unless a verified link is available. Compare independently observed AP behavior with the selected radios and client outcomes. Keep active roaming and forced removal disabled.

## Keep integrations separate

Preserve the association snapshot as a read-only interface. A future DHCP integration should measure when a client can send its first packet and how the provider handles delayed events. Any admission hook needs its own timing and failure tests. No DHCP adapter is part of this release.
