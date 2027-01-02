# Hardware test checklist

Follow the [lab guide](testing.md) for wiring, commands and rollback. Copy this worksheet outside the checkout. Use one copy per AP model, revision, firmware and Pipit build. Keep a separate record for simulations. For a first AP306I V3 session run **H01–H04 and D01–D02**, review discovery, then attempt **J01–J03**. Leave the remaining rows untouched until ready.

## Run details

| Field | Record before testing |
| --- | --- |
| Run ID, date (UTC), environment | Physical / simulated |
| AP label, hardware revision, installed firmware, operating mode | |
| Pipit commit, controller and LuCI package revisions | |
| Router, OS build, target, architecture, package variant | |
| Switch, PoE mode, negotiated speed, VLAN path | |
| Driver after Probe, band, security, intended slots | |
| Client OS, address behavior across SSIDs, other network paths disabled | |
| Capture point, mirror directions, polling interval, observation windows | |
| Prior AP state, saved adoptions, recovery method | |

Use **U** Untested, **P** Passed, **F** Failed or **B** Blocked. Replace U in each attempted row and add a measurement or trial reference. Mark a missing prerequisite B and name it. Leave inapplicable optional tests U with a reason. Record all attempts, including intermittent failures. Stop a sequence at the first failure, preserve evidence and change one variable per retry.

## Compatibility summary

Fill this in last. Apply the [five stage definitions](compatibility.md#recording-a-hardware-result) on the same hardware and build. Only mark a stage Passed when its required observations are present. Report host, network and optional results separately. A failed DHCP check, for example, needs its own diagnosis even if Wi-Fi authentication passed. A previous failure followed by a pass needs both attempts in the log.

| Stage | Cases | Result | Passed / attempted | Time to success or first failing case |
| --- | --- | --- | --- | --- |
| Discovery | D01–D02 | U | — | |
| Join | J01–J03 | U | — | |
| Provisioning | P01–P03 | U | — | |
| Station tracking | S01–S05 | U | — | |
| Recovery | R01–R03 | U | — | |

## Reading the evidence

- Start a fresh watch before each loop. Keep one watcher across a controller restart. Times are relative to the action. Allow five minutes per boot or rejoin and one minute per client action initially. Record extensions. Five-second polling can miss brief phases, retries or departures.
- Compare discovery counter deltas within one controller instance. Use local `pipit-ctl status` for cipher, capability fields, slot results and counters omitted by the watcher. Use `pipit-ctl associations` for active ownership. Never publish these raw outputs.
- Use A and B for disposable WLANs and C1 for a test client. Verify the same client address privately across A and B. If it changes, record separate connections and repeat the movement test with a stable-address lab client. Watcher identifiers only persist within one invocation.
- Keep the phone on Wi-Fi with cellular fallback off. Validate link security and reachability from the phone. The management computer has a separate wired route.

## Host preflight

| ID | Action | Expected observation and measurement | Result / evidence |
| --- | --- | --- | --- |
| H01 | Leave AP power off. Check cables, routes, DHCP and management access. | WAN unplugged, no home bridge, one lab DHCP server, wired SSH and switch UI reachable. | U |
| H02 | Compare router target and APK architecture. Simulate the offline transaction. | Matching packages, no unresolved dependencies, removals or unintended upgrades. Record available overlay and RAM. | U |
| H03 | Install reviewed packages. Run `pipit-ac --check-dtls` and the UCI check before starting. | Local DTLS 1.0 handshake established, UCI check succeeds, service initially disabled, no saved adoptions or unintended WLANs. Record storage delta. | U |
| H04 | Start on the isolated bridge in discovery-only mode. Compare CLI, ubus and LuCI. | Same passive state, no devices, zero replies. No restart loop. Start watcher and optional capture. | U |

## Baseline cases

### Discovery and Probe

For D01–D02, [check the setup guide and Pending prompt](testing.md#luci-discovery-and-list-checks). Compare the [automatic name](openwrt.md#ap-names) privately against the model and MAC suffix. Keep adoption separate until J01. During J01–J03 compare the [model source](protocol.md#ap-product-names) again after Join. Check the printed label, conflicts or missing product text and preservation of any saved alias. Record a LuCI-only Join inference separately from an AP-reported name.

| ID | Action | Expected observation and measurement | Result / evidence |
| --- | --- | --- | --- |
| D01 | Power one AP. Check link, address acquisition and new requests. | Correct pending AP appears. Check [model source](openwrt.md#ap-names) and compare the reported or inferred model with the label. Compare identity locally against the label. Record first request time, request delta and any absent model, hardware or firmware fields. | U |
| D02 | Remain passive through the observation window. | Reply delta zero, no session or provisioning. If mirrored, compare both directions. Investigate any unexpected responder before adoption. | U |
| J01 | Check saved adoptions again. Follow the guide to disable passive mode and adopt only the observed AP in Probe. | Active discovery reply and session for that AP. Record time to first reply and any repeated discovery. | U |
| J02 | Inspect negotiated transport and join progress. | Connected, phase run over DTLS. Record [DTLS diagnostics](testing.md#diagnose-a-dtls-join), negotiated version and cipher, attempt number, last message, elapsed time and retransmissions. For failures include reason, alert direction and code when available. Packet record versions alone are insufficient. | U |
| J03 | Leave Probe running for two minutes. | Stable session, apply observing, no provisioning queue or slot writes, no active association exported for this AP. Record any reconnects. After a retry check that the last failure remains separate from current success. | U |

### Provision one WLAN

For AP306I V3 use Legacy, radio 1, slot 1, 2.4 GHz, WPA2-PSK/AES and VLAN 0. Modern is blocked on this model. For other devices check the [model notes](compatibility.md) before choosing a driver.

| ID | Action | Expected observation and measurement | Result / evidence |
| --- | --- | --- | --- |
| P01 | Configure A for this AP in Probe. Validate and preview the intended managed driver before switching. | Correct scope, slot, band and security. No key displayed. Resolve unexpected profiles, deletions or warnings before applying. | U |
| P02 | Switch driver. Allow rediscovery. Check queue completion and scan independently. | Record provisioning outcome, slot operation, result code and retries. A appears on the intended band. Acknowledgement alone cannot establish visibility. | U |
| P03 | Join A from C1 with fresh credentials. Inspect client link details. | Actual connection to the test AP using the requested security and band. Record time and negotiated mode. | U |
| N01 | Check lease and reach the lab router from C1 over Wi-Fi. | Expected untagged subnet and DHCP server, router reachable. Record lease time and local reachability separately. Internet access is unnecessary. | U |

### Station tracking

Before S01, run the [single-WLAN client check](testing.md#single-wlan-client-check) twice. Record link, AP observation, WLAN inference, confirmed binding and disappearance separately. A signal-only row or its removal cannot pass S01–S05. Follow the [two-WLAN check](testing.md#two-wlan-association-check). Record the default and any separately authorized AP306I reporting trial independently, including whether reporting continues after rollback.

| ID | Action | Expected observation and measurement | Result / evidence |
| --- | --- | --- | --- |
| S01 | Add B on radio 1 slot 2, keeping A. Reconnect C1 to A after provisioning. | Both WLANs available. Exactly one active C1 binding to A, mapped join on slot 1. An IP or statistics sample alone is insufficient. | U |
| S02 | Move C1 to B and wait for a stable association. | One active binding to slot 2. Record time to update and whether generation changed within the same instance. | U |
| S03 | Check again after the previous connection has cleared. Hold the link for at least three minutes. | B still active with one binding. Compare slot and radio report ages separately on an opted-in panel. If authorized, repeat with A alone after a fresh Join without the option and check for a real station join before crediting continuity. Record any observed late departure for A. Leave delayed-event coverage untested if none occurred. | U |
| S04 | Move C1 back to A. Compare CLI, LuCI Clients, Roaming and Overview. | Active binding returns to slot 1. Check both assignments in **Recent moves → Details** if both bindings were observed continuously. With a departure, check the new join in **Client events** instead. Record timing and stale counts after refresh. | U |
| S05 | Disconnect C1 with AP still running. Check active bindings and display separately. | Active binding disappears on departure. Display history may remain for the configured grace interval. Record both times and whether a leave was observed. | U |

### Recovery

Repeat the controller restart loop three times when practical. Use separate trial rows. Keep AP power steady during each restart.

| ID | Action | Expected observation and measurement | Result / evidence |
| --- | --- | --- | --- |
| R01 | Disconnect C1. Record the instance and driver. Restart only Pipit while watching. | New controller instance. Adoption, assigned profiles and driver retained. No stale active C1 binding. | U |
| R02 | Wait without manual adoption or reapply. | Record `awaiting_discovery`, a fresh discovery reply and the first new DTLS attempt if observed. Check automatic AP rejoin, run and completed provisioning. Record downtime and any intervention. | U |
| R03 | Reconnect C1 to B. Check ownership and local connectivity. | Fresh join and correct slot under the new instance. Record association and reachability separately. Do not compare generation numbers across instances. | U |

### Companion simulations

Keep these results separate from hardware case outcomes. See [persistence and concurrent sessions](testing.md#persistence-and-concurrent-sessions). Never fill router storage or disrupt a production AP for these tests.

| Related cases | Offline evidence to retain |
| --- | --- |
| R01–R03, E04 | Failed edits preserve the saved state and live bindings. Run the [queue matrix](testing.md#queue-interruption-matrix) separately. Record failed step and fault, retained removals, second restart and any unowned target. |
| S01–S05, E17 | Two peers, one owner after each move, old departures ignored and first session still responsive. |
| D01, J01–J03 | [Radio profile fixtures](testing.md#discovery-and-radio-profile-fixtures) check both bands, missing features, independent power scales, preview limits and build-specific template cautions. Keep the AP version and report source with each result. |
| J01–J03, R01–R03 | Run the [address rotation fixture](testing.md#address-rotation-and-session-ownership). With authorized isolated hardware, record whether the AP rediscovers after controller restart and after an address change. Compare fresh controller instance, address family, live session, downtime and client ownership. Record missing discovery or a required manual intervention. |
| E04, E26 | [Simultaneous schedule recovery](testing.md#simultaneous-schedule-recovery) checks independent queues, missed windows, rejected changes and lost ACKs. Compare per-AP recovery slots and client ownership. |
| R01–R03, E04, E26 | [Staggered rejoins](testing.md#staggered-rejoins) check four independent inventories across two restarts. Compare exact delete targets, final services and fresh client ownership. |
| R01–R03, E04, E27 | [Absent WLANs](testing.md#rejected-deletes-for-absent-wlans) check rejected deletions on both drivers. Record the exact reply code, completed and skipped steps, remaining targets and service after retry. |
| R01–R03, E04, E27 | [Failed deletion checkpoint](testing.md#failed-deletion-checkpoint) covers the unsaved ACK event, repeated rejection after restart, retained ownership and final confirmation. |
| R01–R03, E04, E27 | [Shared state](testing.md#cross-ap-persistence-isolation) checks B's profile commit between A's failed save and restart. Compare the pending removal, B's saved record and client ownership before and after A's retry. |
| R01–R03, E04, E27 | [Multi-AP reload](testing.md#multi-ap-reload-rollback) checks rollback on failed shared saves, quiet sockets, retained client bindings, both slot reservations on retry and independent completion. |
| R01–R03, E04, E27 | [Restart before send](testing.md#restart-before-the-first-send) checks queued edits with quiet sockets, retained offline slots, fresh sessions without stale bindings, independent inventories and a quiet repeat reload. |
| R01–R03, E04, E27 | [Downtime edits](testing.md#configuration-changes-during-downtime) check the latest per-AP preview, WLAN frames and Modern service list, retained ownership after rejection, a fresh client binding and a quiet identical reload. |
| D01–D02, J01–J03, E27 | [Control message types](testing.md#control-message-type-dispatch) check inventory, replies, onboarding and reset in all modes. Compare queue and client ownership on managed sessions. |
| J01–J03, E04, E27 | [Fragmented reports](testing.md#fragmented-reports-after-reconnect) check silent partial reports across reconnect, out-of-order completion, duplicate handling, expiry, conflict rejection and a fresh client binding. |
| J01–J03, R01–R03, E04, E27 | [Retired WLAN replies](testing.md#delayed-wlan-replies-after-reconnect) check overlapping command numbers on a new session, unchanged idle time and saved slots, a normal retry, current acknowledgements and a fresh binding. |
| E04, E27 | [Live slot reuse](testing.md#wlan-acknowledgements-and-sequence-reuse) checks the full control message type, late and duplicate responses, normal retries and fresh bindings. Distinguish rollover from actual number reuse. |
| E19, E26 | [Midnight edits](testing.md#midnight-admission-and-profile-edits) cover relocated slots and mixed decisions. On authorized hardware record client movement, allowlist changes, deferred closure, actual SSID visibility and service after the command completes. |
| E14, E26 | Source and rejection counts for malformed reports, ambiguous band advice and decisions around a scheduled boundary. Include simulated overnight rollover and backward jumps. |
| J01–J03, S01–S05 | [Concurrent polling](testing.md#ap-echoes-during-concurrent-polling) checks encrypted echoes with four local readers. On authorized hardware compare quiet and normal monitoring periods, recording retransmissions, status errors, session and generation changes. |
| S01–S05, E37 | [Metric-rich status](testing.md#metric-rich-status-measurements) checks station fields and complete delivery. On authorized hardware compare one local status read with LuCI, record latency, memory and any RPC errors, and keep raw output private. |
| S05, E17, E37 | [Pressure fixture](testing.md#client-and-reader-pressure) checks capacity, stalled readers and history replacements. With authorized hardware record watch gaps, RPC errors, peak memory and checkpoint cadence separately. |
| E37 | Out-of-order and repeated minute samples, expiry, forgotten identities and the shared history bound. |

## Extended checks

Select cases by hardware and failure symptoms. Restore the baseline between experiments. These rows do not grant or remove a baseline pass.

### Controller and WLAN behavior

| ID | Action | Evidence to record | Result / evidence |
| --- | --- | --- | --- |
| E01 | Inspect discovery and Probe reports for vendor element 81, outer Join element 50 and radio state. | Compare radio IDs, bands, limits, operational state and cause with the firmware profile. Record invalid report counts. Compare [front port counts](testing.md#read-only-ethernet-inventory) from Join, discovery, firmware and visual inspection. Record conflicts and rejoin changes without assigning jack numbers. Compare Join flags with the same session’s sanitized snapshot. Distinguish absent from false and verify flags disappear on session loss. | U |
| E02 | Preview overlapping profile slots and an AP-specific assignment. | Record resolved slots, default profile retention and capability warnings. Verify unexpected settings were never applied. | U |
| E03 | Change only B’s disposable passphrase. Forget the saved client network and reconnect. | Old key fails on a fresh join, new key works, A remains usable. Never record either key. | U |
| E04 | Remove B with AP online. | Delete acknowledgement, B absent on a fresh scan, A usable. Reapply and check for duplicates or reappearance. | U |
| E05 | Restore B and verify it. Take AP offline, remove B, restart Pipit and reconnect AP. | Remembered slot deletion retried, B gone and A usable after rejoin. Record each slot outcome. | U |
| E06 | If an apply fails or times out, inspect state before retrying. Correct the cause and reload. | Record first failing slot, code, remaining queue, actual partial state and full retry result. Check each WLAN independently. No automatic rollback assumed. | U |
| E07 | If duplicates, delayed events or retries occur, compare counters and bindings. | No duplicate client or loss of a newer binding. Log observed counts only. Use simulation for deterministic replay and timeout coverage. | U |
| E08 | On an idle managed AP toggle LED, observe physically, then restore it. | Record physical effect and last command result separately from unchanged provisioning outcome. | U |
| E09 | After writes finish, cycle only AP power. Repeat separately with a data-only interruption if possible. | Record whether PoE stayed up, session expiry, rejoin, retained WLANs and fresh client mapping. | U |
| E10 | Observe 30 minutes idle, then reconnect C1. | Record reconnect count, memory change, errors and client usability. Extend overnight separately. | U |
| E11 | With an authorized client, compare **AP Details → Traffic**, Overview and local radio observations during traffic and idle time. | Record type 84 presence, age, radio and WLAN counts, measured channel agreement and rate source. Check expiry after a reporting gap and absence after disconnect. Mark missing samples unobserved. | |
| E12 | In an isolated, already configured multi-link lab, observe a request in Probe. Compare **AP Details → Multi-link requests** with the test client. | Record device and link counts, repeated request replacement and 120-second expiry. Verify the request alone creates no association or WLAN write. Mark unavailable if no report arrives. | |
| E13 | Apply a shared untagged SSID to one isolated Modern dual-band AP. Test each band separately, then retain one band. | Check both slot results, client association and traffic on each band, then verify removal and continued service on the retained band. | |
| E14 | On a spare Modern AP, vary mode, width and power separately. | Compare preview, controller status and independent client observations. Restore each setting. | |
| E15 | On an isolated managed AP, add a spare client to the deny list and test a new association, then remove the entry. | Record refusal count, actual join outcome, unaffected control client and recovery. | |
| E16 | Inspect a naturally failed provisioning attempt or simulate a rejection after a successful slot operation. | Verify failed step, code, completed and skipped counts. Confirm a full retry clears the record. | |
| E17 | Observe a test client on both bands and switch between APs. | Compare stream generations, **Roaming → Recent moves**, client details and the reconnect snapshot. Check **Movement history** for previous and current slots and filter by each AP. Distinguish within-AP changes. Repeated polls must not add moves. A delayed departure from the old slot must leave the new binding intact. | |
| E18 | On an isolated untagged lab network, compare RADIUS and first DHCP timing with one test client. | Record aggregate counts, visibility gaps and signed timing ranges. Leave unobserved if either exchange is missing. | |
| E19 | On isolated managed APs, compare new single-link requests from a listed and an unlisted client. Temporarily block the listed client. | Filter **Client events** by admission. Compare decisions and reasons with replies, actual reconnects, expiry and removal. Record authentication outcomes separately. Check existing connections and restore empty lists. | |
| E20 | Preview staggered channels on multiple Modern APs. | Compare tie breaking with complete and partial recent load samples. Check that no setting changes. | |
| E21 | Compare two isolated APs before and after join. | Record discovery and join mesh flags separately and compare band counts. Record actual parent links independently. | |
| E22 | Run the [neighbor telemetry checks](testing.md#e22--roaming-baseline) and [radio fixtures](roaming.md#passive-management-frame-analyzer) separately. Record conflicting and unknown frequency pairs separately from independent coverage and gaps for each wired AP trial. On authorized hardware, walk between two managed APs on the same test WLAN while recording one watch stream. | Keep [Join flags and setup](roaming.md#wired-xap-configuration-path), the [synthetic restore rehearsal](roaming.md#rehearse-exact-change-and-restore) and E41–E44 evidence separate. Compare **Roaming → Roaming diagnostics** with AP Details and check 88 source totals against pre-event bindings. Verify that stale reports disappear and k/v/r remain unverified. Keep [station mask retention](roaming.md#replay-synthetic-station-updates) separate from timer execution and report delivery. Compare [XAP cache state](roaming.md#rehearse-a-synthetic-xap-row) with the [AP1200GI fixture](roaming.md#wi-fi-5-ap1200gi). Distinguish unknown state, omitted observations and an empty station row. For [offline trigger arithmetic](roaming.md#inspect-a-stock-trigger), check row and observation totals separately and preserve unknowns. Separate triggers, 93 measurements, offline 89 selections, advertisements, k/v/r actions, association changes and service recovery. Compare AP and band transitions, rapid returns and independent client interruption times. Flag stream gaps. | |
| E23 | Compare a local image, an independent reference and private status. Try a wrong revision. | Record only size and digest outcomes and match count. Confirm mismatch on the wrong revision. No upload. | |
| E24 | Observe a receiver joining and leaving on an isolated existing IPTV path. | Compare IGMP and multicast UDP counts at both ends. Check for stripped tags, background traffic and unexpected forwarding. No switch changes. | |
| E25 | Schedule a spare WLAN across a UTC boundary and test a paired WLAN on Modern. | Compare actual beacon changes, slot stability, busy queue behavior and the next join. Restore continuous availability. | |
| E26 | Test new single-link associations with conflicting controller and WLAN rules. | Check both slots and a second WLAN, refusal counters, reconnects and actual client access. | |
| E27 | Review a failure preview and replay simulated incomplete and complete observations. | Compare desired, acknowledged and independently observed slots. Avoid inducing physical failures. | |
| E28 | Stage assignments to a matching spare AP, then reset the draft. | Check the source and target identities, selected scopes and absence of writes. | |
| E29 | Inspect client rates during traffic, idle and a polling gap. | Check timestamps, shared scale, stale data handling and clearing after reload. | |
| E30 | Compare roaming and IPTV simulations with E22 and E24. | Record candidate evidence, management port conflicts and discrepancies without issuing AP commands. | |
| E31 | Compare the planner with two online Modern APs sharing a measured channel. | Record relative power, client signal age and load. Verify stale reports suppress advice and the preview makes no writes. | |
| E32 | Compare natural moves and departures with single-client simulations. | Record session changes, generation, slot and elapsed time. Keep ACK and observed move or departure separate. | |
| E33 | Compare mesh and transfer rehearsals with E21 and E23 inventory. | Separate consent, acceptance and observed parent. Record model, revision and version independently. No pairing or flashing. | |
| E34 | Compare an independently documented port map with the offline mask rehearsal. | Check protected ports, changed count and simulated restoration. Preserve E24 as the physical forwarding test. | |
| E35 | Compare existing radio state reports and measured traffic with radio and limits rehearsals. | Record band, direction, time window and units. A model cannot verify AP rate enforcement or a radio change. | |
| E36 | Compare WLAN status with an independently verified SSID and client count after a change and reconnect. | Record intent, acknowledgement, raw IDs, unknowns and actual client access separately. | |
| E37 | Check AP traffic history across a gap, restart and clock correction. | Compare last samples with type 84 sums. Check RAM defaults, optional file size, permissions and storage warnings. | |
| E38 | Compare Join and discovery reports with the model label and full firmware version. | Check revisions, missing bands, per-radio limits, mixed-mode warnings and conflicts. Exercise the [local roaming preview](testing.md#e22--roaming-baseline). Check simple guidance first, then open diagnostics and compare exact and related builds separately. Expect no changes to UCI or the AP. | |
| E39 | On an isolated dual-stack device compare IPv4-only and IPv6-enabled operation. | Verify listeners, firewall scope, chosen source address and join. Record unsupported discovery paths explicitly. | |
| E40 | Rehearse a replacement draft and compare a separate balancing trial with observed moves. | Check changed session rejection and rollback file isolation. Verify candidate measurements and capacity before any manual action. | |
| E45 | Run the [offline Ethernet preview](testing.md#ethernet-access-vlan-preview) with JSON and UCI. Compare the same example in LuCI. | Record the complete logical map and changed jacks only. Verify omitted and unused slots survive, a blocked clear yields no partial result and delivery stays off. Check expiry, replacement and the AP306I response flag separately. Keep physical inventory under E01. | |
| E46 | Run the [offline Ethernet change and recovery rehearsal](testing.md#ethernet-change-and-recovery-rehearsal) for 48 and 67 with both draft formats. | Block an unverified inverse before any simulated change. Separate replies from full reads. Check lost replies, a new session, a changed omitted jack and full restoration. Stop on ambiguity. Expect zero delivery. Record physical mapping, forwarding and recovery separately when authorized. | |
| E47 | Test [local AP groups](testing.md#local-ap-groups) with both roles, first and last groups, membership changes, restart and failed saves. | Confirm implicit Default, stable IDs on rename and atomic return to Default on deletion. Check group filters, private summaries, unchanged assignments, overrides, bindings and sessions, and zero AP commands. | |
| E48 | Run [batch configuration review](testing.md#batch-configuration-review) for selected APs and a group. Change membership or sessions before confirming. | Check the full shared scope, protected values, read-only gates, zero delivery from review and stale review rejection. Record each sent, acknowledged, failed or skipped step and any independent channel check separately. | |
| E49 | Check [hourly AP activity](testing.md#ap-activity) with the synthetic clock and both LuCI roles. Open an hour in Events. | Check 336 completed UTC hours and the partial hour, stable connections and outages, a same-hour rejoin, unknown gaps, restart and expiry. Verify exact AP and time filters, expired versus empty history, keyboard use, narrow layouts, no persistence and zero AP commands. | |

### First stable release

Before E41–E43, [check the pair](testing.md#check-a-candidate-pair). Select the intended source and peer slots in LuCI or resolve both from one confirmed status group. Record two distinct AP aliases, their bands and slots, any blocker and the evidence still missing for each selected feature. Review [shared setting scope](openwrt.md#shared-setting-scope) separately. Account for other slots, other APs and missing observations before considering any change. Independently confirm the physical pair and effective service on each AP. A configured match alone earns no hardware result.

For offline preparation, run the [shared change and restore example](roaming.md#rehearse-a-shared-change-and-restore). In the lab suite, verify a third recipient unable to restore its original value blocks the entire edit. Recheck eligibility at restore with fresh inputs. [Reconcile a stopped run](roaming.md#reconcile-a-stopped-shared-change) after an incomplete restore using fresh synthetic observations for every original AP and BSS. Verify a rejoin invalidates prior reads and a replacement still needs scope review. Keep these synthetic results separate from device evidence. Any future authorized change needs independent complete baselines and fresh verification on every affected AP and BSS.

[E41–E44](testing.md#wired-roaming-validation) are required for [stable release sign-off](releases.md#first-stable-release). Keep the five baseline stages and E22/M04 results separate. Use two compatible Ethernet-connected APs managed by the same Pipit build. Record both AP revisions and firmware builds, band, security mode, client capabilities, coverage gaps and independent radio or endpoint evidence. Keep identifying details private.

| ID | Action | Evidence to record | Result / evidence |
| --- | --- | --- | --- |
| E41 | Request an 802.11k Neighbor Report. [Compare named, zero-length and omitted SSID elements](testing.md#compare-neighbor-request-forms) where supported. Compare [same-channel and off-channel peers](testing.md#neighbor-reports-across-channels) and repeat [after an authorized peer change](testing.md#neighbor-reports-after-a-peer-change). | Match client, serving BSSID and dialog token. Verify the second physical AP's current BSSID and compatible WLAN independently. [Check element 52](testing.md#check-the-peer-description-in-element-52) for exact channel, operating class, PHY and BSSID Information. For [embedded measurements](testing.md#compare-embedded-measurement-requests), compare the eligible prefix and distinguish a final serving append from cached rows. Review [matched subelements by request form](roaming.md#compare-matched-neighbor-report-entries), including mixed lists. Verify width, centers and preference per entry and after an authorized width change on the same primary. Separate missing replies from matched token-only, same-unit-only or stale replies by form. Separate startup and in-service reception from named inventory. Check [completion and return](roaming.md#does-a-peer-survive-scan-completion), ordered insertion, flushes and aging. Completion cannot establish retention. A missing entry cannot confirm removal. | U |
| E42 | Observe a [voluntary 802.11v BTM request](testing.md#wired-roaming-validation) proposing the second wired AP. Test acceptance and explicit refusal separately. | Match each response to its request. Distinguish no matched response, refusal, acceptance, listed target reassociation and service recovery. For [refusal](testing.md#btm-after-refusal), confirm all applicable removal controls are off on the serving band. Distinguish [XAP timeout and reset](roaming.md#what-ends-an-ac-request-after-refusal) from [AP1200GI countdown and fresh work](roaming.md#refusal-and-pending-work-on-ap1200gi). On AP1200GI compare [saved, running, requested and effective trigger masks](roaming.md#can-r5010-clear-the-trigger-masks) on both bands. Distinguish a periodic trigger, a [local event with a verified producer](roaming.md#local-measurement-events-in-wired-fit-mode), queued work and a report already in flight. Require separate evidence of dispatch, submission and the air exchange. Verify exclusion, [measurement triggers and list retention](roaming.md#when-can-ap1200gi-solicit-another-measurement) and [effective report settings](roaming.md#can-r5010-keep-a-fresh-report-from-restarting-btm) separately. Distinguish a local reload, 88 receipt and a new 89. Require continued source service without further steering, forced removal or false success. | U |
| E43 | Test 802.11r with an FT-capable client. On XAP3000GI recheck both wired BSSes [after a rebuild or rejoin](testing.md#ft-after-a-wlan-rebuild). Compare fresh beacon and probe response [RSN lists](roaming.md#rsn-selectors-after-a-wlan-change) separately. Record [template age and RSN source](roaming.md#which-edits-refresh-the-rsn-element) after the last radio group where observable. | Verify fresh matching domain IDs and a shared FT suite, client negotiation, successful FT exchange and successful FT reassociation on the target. Record service interruption separately. A matching firmware constant alone is insufficient. | U |
| E44 | Repeat with a client lacking the relevant capabilities using the documented fallback. | Confirm ordinary association and reconnection on the permitted WLAN, expected security and working traffic. Record limited or unsupported combinations. No false k/v/r success. | U |

### OpenWrt and LuCI

Include the [LuCI discovery and list checks](testing.md#luci-discovery-and-list-checks) in O01–O05. Record the theme, screen size and role, and mark skipped checks.

| ID | Action | Evidence to record | Result / evidence |
| --- | --- | --- | --- |
| O01 | Stop the service and visit each tab. Restart and resume polling. | Clear stopped state, no repeated errors or stale live counts, data returns without resetting configuration. | U |
| O02 | Save a local AP alias and edit a disposable WLAN. Check suggested and manual VLAN IDs in a draft. Restore Untagged before applying the baseline. Test cancel, Save and Save & Apply individually. | Check that the editor retains the numeric ID without labels. Compare pending edits, UCI, reload result, actual provisioning and persistence after restart. | U |
| O03 | Use a dedicated monitoring account without wildcard privileges. Compare with administrator access. | Monitoring can inspect status. UCI keys and write actions unavailable. Check backend permissions as well as visible controls. | U |
| O04 | Compare topology, matrix, events and client rates with fresh status. Compare read-only LuCI, CLI and rpcd [journal pages](testing.md#shared-event-journal) during arrivals and across a planned restart. | Correct AP, band, configured channel, slot and client totals. Missing or stale traffic samples distinguished from zero. Verify newest-first browsing, stable filters, private full-window download and invalidation after restart. | U |
| O05 | If using a logical network, interrupt and restore only the test interface with separate management available. | Daemon waits for IPv4 and rebinds on return. Record restart, AP rejoin and management continuity. Skip on the sole management path. | U |

### Additional hardware

| ID | Action | Evidence to record | Result / evidence |
| --- | --- | --- | --- |
| M01 | On a compatible Modern AP provision distinct names on each band, then a shared name. | Independently verify both bands, security and resolved radio slots. Record per-band client results and merged LuCI display. | U |
| M02 | On supported hardware test mixed mode with WPA2 and SAE clients separately. | Record actual negotiated security per client. A capability flag or successful connection alone cannot prove SAE. | U |
| M03 | Apply a permitted channel override on one test radio. Remove the last override and rejoin. | Measure actual channel independently before, during and after. Compare inherited defaults and other radio behavior. | U |
| M04 | Rehearse [overlapping client moves](testing.md#multi-client-wired-roaming) offline. On two isolated APs move C1 between them on one WLAN. | One current owner per client, correct AP and slot. Check counts and any late source reports against the new binding. Measure interruption independently. Simulation alone leaves M04 untested. | U |

## Trial log and failure handoff

For a public summary, follow the [report submission guide](testing.md#submit-a-run) and [worked example](reports/example.md).

Duplicate a row per attempt. Keep earlier failures when retesting a fix. Use a new worksheet for a changed build.

| Attempt / case | Single change | Last good case | Expected | Observed / elapsed | Result | Recovery or next experiment |
| --- | --- | --- | --- | --- | --- | --- |
| 1 / D01 | AP cold boot | H04 | New request | | U | |

- First failing case, last phase, numeric result, affected slot and repeat rate
- Independent observation from client or AP and any disagreement with controller state
- Evidence gaps including missing watcher samples, capture drops, truncation, unparsed frames and elapsed observation window
- Prior working build, smallest reproduction, synthetic regression case and retest reference
- Cleanup completed per [lab guide](testing.md#stop-and-report), test AP disconnected and bench left isolated

Share only reviewed observations and relative times. Remove actual network names, addresses, aliases, serials, credentials, paths, raw logs, packet captures and screenshots.
