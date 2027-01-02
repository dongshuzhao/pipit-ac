# Testing Pipit

| What you want to do | Where to start |
| --- | --- |
| Check the tools without hardware | From the root, run `node tests/lab.js` with Node.js 22 or 24. No npm install needed. |
| Simulate the controller | In a full Linux checkout, follow [Build and test](build.md#native-linux) and run `make -j1 test`. |
| Test a spare AP | Review [known devices](compatibility.md#access-points), then start with [wiring](#wiring-and-preparation) and [checklist](checklist.md) cases H01–H04 and D01–D02. |
| Diagnose a failed join | Check the package, then compare the [DTLS diagnostics](#diagnose-a-dtls-join) with the watcher. |
| Analyze a saved capture | Run `node tools/lab.js pcap "$PCAP"` locally. See [capture requirements](#optional-packet-evidence). |
| Share results | Read the [fictional example](reports/example.md) or the [stock AP observations](reports/tl-xap1800gi-poe.md), then [submit a run](#submit-a-run). |

## Native sanitizers

The x86-64 Linux CI job builds separate, dynamically linked test executables with AddressSanitizer, LeakSanitizer and UndefinedBehaviorSanitizer. The packaged binaries keep their usual flags. To reproduce the checks on Linux, follow the [native prerequisites](build.md#native-linux), use GCC with its sanitizer runtimes and keep UDP 5246 free on loopback.

```sh
ASAN_OPTIONS=detect_leaks=1 UBSAN_OPTIONS=halt_on_error=1:print_stacktrace=1 \
  make -j1 BIN=build/sanitized \
  CXXFLAGS='-O0 -g1 -Wall -Wextra -fno-omit-frame-pointer -fsanitize=address,undefined -fno-sanitize-recover=all' \
  test test-recovery test-churn
```

CI also collects reports from child processes so an expected command failure cannot hide a sanitizer finding. Use the ordinary [memory workload](#metric-rich-status-measurements) for memory measurements because instrumentation changes allocation sizes and timing.

## Testing with an AI assistant

Open the repository or extracted lab kit at its root. If your assistant does not load [AGENTS.md](../AGENTS.md) automatically, ask it to read that file first. Choose one prompt. Supply paths and the lab SSH alias in your local environment. Keep credentials out of prompts.

**Offline analysis**

> Read AGENTS.md. Run the collector self-test and summarize the capture at $PCAP locally. Report counts by direction, gaps and what we can conclude. Do not connect to any devices or print raw packets.

**First passive session**

> Read AGENTS.md. The isolated lab router at $LAB already has Pipit installed. Check the read-only prerequisites for H01–H04. If ready, start the five-minute watcher and tell me when to power the spare AP. Evaluate D01–D02 and stop before adoption. Do not change settings.

**Report a run**

> Read AGENTS.md. Use the reviewed observations I supply to draft a new run in the AP model file. Preserve failed attempts and mark gaps. Show me the proposed matrix entry. Do not publish or run more hardware tests.

## Hardware lab

Keep the production controller and all home Ethernet disconnected from the bench. The router owns the entire test LAN, DHCP and Pipit. The computer collects evidence. The first goal is one passive discovery from one spare AP. Only proceed to active tests after reviewing that result.

## Wiring and preparation

```text
Mac or Linux host ───── LAN 1   OpenWrt lab router   WAN empty
                          LAN 2 ───── switch uplink (one cable)
                                      ├─ port 1  PoE → spare AP ))) test phone
                                      └─ port 8  optional mirror → capture NIC
```

- Prepare three Ethernet cables, plus one for optional mirroring. Label both ends. Use a compatible standards-based PoE port within budget. Disable PoE on non-AP ports where supported. Keep AP power off until collection starts.
- Start with a clean spare router. Turn off its radios, unplug WAN and give LAN a unique subnet. Example addresses are 192.0.2.1/24 for the router, .2 for switch management, .10 for the computer and .100–.199 for DHCP. Substitute an unused private subnet throughout. Keep one DHCP server. Check router time, free overlay space and memory. Use a separate switch admin password and save the switch configuration.
- On the switch put management, uplink and AP in the same untagged LAN with matching PVID. Keep isolation, extend, watchdog cycling and mirroring off initially. No second uplink. Verify link and PoE status. A 100 Mb/s link is expected on the AP306I. Check that the spare AP is in managed (FIT) mode. Back up settings and check for a static IP, IPTV settings, old management VLAN or saved AC. Keep a supported recovery method ready. Do not reset automatically.
- On the Mac give USB Ethernet a static address and mask only. Leave router and DNS blank. Keep Wi-Fi for Internet if needed. Disable Internet Sharing, bridging and forwarding. Verify the Ethernet device with `networksetup -listallhardwareports`, then check `route -n get 192.0.2.1` and `route -n get default`. The lab route must use USB Ethernet and the default route must stay off the lab. Check for IPv6 default routes too. Use a separate phone for Wi-Fi tests, with cellular fallback and auto-join to other networks off. A wired Mac reaching LuCI cannot prove wireless connectivity.
- A NAS is optional. For offline analysis mount only the tools and one capture read-only into a Node.js container with networking disabled. For live collection use a dedicated Ethernet interface isolated from the home bridge, a container with SSH and a route only to the lab. Check routing and forwarding on the NAS first. Avoid privileged containers, Docker socket mounts and home network access from the lab. If a dedicated path is unavailable use the Mac.
- Before going offline obtain packages, dependencies, checksums, the matching source revision, Node.js 22 or 24 and OpenSSH on the host. No npm packages or additional router agent are needed. Run `node tests/lab.js` at the repo root. Use a restricted folder outside the checkout and cloud sync. Start a new folder per attempt.

```sh
umask 077
RUN=$(mktemp -d "$HOME/pipit-run.XXXXXXXX")
cp docs/checklist.md "$RUN/checklist.md"
export LAB=192.0.2.1  # Replace with your isolated router address
ssh root@"$LAB" 'cat /etc/openwrt_release; uname -m; df -h /overlay /tmp; free; date -u'
```

Verify the router host key on the isolated link. Configure key login for unattended polling and verify it with `ssh -oBatchMode=yes root@"$LAB" true`. Never share keys or private logs.

## Install and preflight

The WNDR4300 v1 must already run a matching ath79/nand OpenWrt image. For the current [CI build](build.md) check for OpenWrt 25.12.7 and mips_24kc. Check the SDK again if versions change. An old ar71xx install or an ARM package is incompatible. Keep a known-good router backup off-device.

Use the matching controller APK first. LuCI and translations are optional. Verify the artifact source and checksum before using an unsigned local APK. Transfer just the controller to an empty directory under /tmp. Example in the host shell, after setting APK to the local file path

```sh
ssh root@"$LAB" 'mkdir -m 700 /tmp/pipit-install' &&
ssh root@"$LAB" 'cat > /tmp/pipit-install/pipit-ac.apk' < "$APK"
```

On the router, inspect the proposed transaction. Stop on missing dependencies, replacements, removals or low space. Fetch matching dependencies separately on the host if needed. Use the same reviewed local files in both commands. Omit --allow-untrusted for trusted signed packages.

```sh
cd /tmp/pipit-install
apk add --simulate --no-network --allow-untrusted ./pipit-ac.apk
# Only after review
apk add --no-network --allow-untrusted ./pipit-ac.apk
```

Check that no old adoptions or WLANs exist. Confirm the LAN bridge is br-lan and no logical network override is set. Follow the [OpenWrt guide](openwrt.md) for other devices. Keep boot autostart off.

```sh
pipit-ac --check-dtls || exit 1
uci set pipit.main.enabled='1'
uci set pipit.main.discovery_only='1'
uci commit pipit
pipit-ac --uci --check && /etc/init.d/pipit start
pipit-ctl status
```

Inspect locally. Require discovery_only true, an empty device list and zero replies before applying power. Stop on unexpected devices or another controller. If necessary check procd, logread and UDP 5246 locally.

## Collect evidence

Run at the repo root on the host. Start the watcher before powering the AP. Use separate output filenames for later loops.

```sh
ssh root@"$LAB" 'pipit-ctl status' | node tools/lab.js snapshot
node tools/lab.js watch "$LAB" 300 | tee "$RUN/discovery.jsonl"
```

Watch polls only pipit-ctl status over SSH about every five seconds. Duration is 1–3600 seconds. Each changed sample uses elapsed seconds, a controller instance number and per-run AP and client numbers. A restart changes the controller number and resets cumulative discovery counts. A cached AP alone proves nothing. Check the request delta. The final line gives sample and error counts. An unavailable sample can mean SSH, service or JSON failure. Check locally. Brief transitions may be missed. Null means absent or outside the known values. Read the final line even when using tee. A successful collection never grants a hardware pass.

### Optional packet evidence

Use a second adapter for simultaneous wired management and mirroring. If supported, mirror **port 1 only**, ingress and egress to the spare port. Leave the receiving interface unnumbered, outside all bridges, with no DHCP client. Confirm the correct interface before capture. With one NIC keep management connected and skip mirroring, or stream from the router if tcpdump is already installed. Router capture only sees traffic reaching that interface.

```sh
# Choose one. Replace enX with the dedicated mirror interface.
sudo tcpdump -i enX -s 0 -U -c 3000 -w - 'udp and (port 67 or port 68 or port 5246 or port 5247)' > "$RUN/boot.pcap"
ssh -T root@"$LAB" 'tcpdump -i br-lan -s 0 -U -c 3000 -w - "udp and (port 67 or port 68 or port 5246 or port 5247)"' > "$RUN/boot.pcap"
node tools/lab.js pcap "$RUN/boot.pcap" > "$RUN/counts.json"
```

Stop with Ctrl-C after five minutes if the cap was not reached. Check capture drops, file size and any remaining router tcpdump process. Disable mirroring afterwards. The example filter is for untagged traffic. For a later tagged test verify tag visibility and adapt the capture filter. No capture is stored on router flash.

The offline reader accepts Ethernet classic pcap up to 64 MiB. Convert pcapng locally with `editcap -F pcap input.pcapng output.pcap`. It counts IPv4 UDP DHCP directions, discovery, DTLS records and port 5247 datagrams. DHCP counts cannot establish a lease. DTLS record counts cannot establish negotiation or a join. Compare controller status. The reader skips unrelated traffic, counts truncated frames separately and flags malformed, fragmented or ambiguous control traffic as unparsed. Check these counts before interpreting a zero. No packet bodies or identifiers are exported.

## Diagnose a DTLS join

For **AP306I V3** and other adopted APs, check **Waiting for AP discovery** first. In active mode, `awaiting_discovery: true` in the sanitized summary means no session and no fresh discovery hint. A controller restart or expiry of an established session clears the previous address. A ClientHello alone cannot select the AP. Compare discovery request and reply counts under the new instance with the AP's first current DTLS attempt. The counters cover all APs. If the state persists, record J01 or R02 as blocked at discovery, note any sampling gaps and keep the capture private. An older handshake failure may still appear in diagnostics. A brief wait can pass between samples. Older daemons omit this flag and the summary defaults it to false.

**Temporary debugging feature.** The `--check-dtls` command and detailed handshake diagnostics may change or be removed after hardware compatibility testing. Keep production startup and monitoring independent of them.

On the controller run `pipit-ac --check-dtls` before starting the service. This standalone test creates an in-memory identity and performs a DTLS 1.0 handshake with a local client that trusts that temporary certificate. It opens no sockets, changes no configuration and does not inspect saved controller keys. Exit 0 and `state: established` confirm that this executable can complete the test. A nonzero exit means the local check failed. Record the reported category or setup error. Check package and library compatibility before attempting adoption.

In LuCI open **Access points → Details → Diagnostics** for a read-only snapshot or **Manage → Diagnostics** for the same information. Reopen the dialog for a fresh snapshot. For a timeline use the watcher above. Inspect the current attempt separately from the numbered last failure. For example, three attempts, two failures and an established current session indicate recovery. The next step is to confirm CAPWAP phase `run` and Probe result `observing`.

| Observation | Next check |
| --- | --- |
| Discovery replies but no attempt | Check the mirrored AP port for a ClientHello. Verify adoption, source address and UDP 5246 delivery. |
| `no_protocols` or `protocol_version` | Run the local check and compare the AP ClientHello with the controller policy. Keep security settings unchanged. |
| `no_shared_cipher` or `signature` | Record the package, AP firmware and controller identity type. Check vendor firmware support. |
| `certificate` | Record alert direction and code. Check clocks, validity and trust on the rejecting side. A certificate message alone only indicates progress. |
| `cookie`, `replaced` or `transport` | Check repeated discovery, endpoint changes, packet delivery and the return path. |
| `timeout` | Record the last observed message, elapsed milliseconds and timer retransmissions. Check both directions for missing traffic. |
| `peer_alert` or `handshake` | Preserve the alert code if available. The category alone does not identify a root cause. |
| Established transport but no run phase | Investigate CAPWAP join and configuration separately. |

The offline capture reader counts complete plaintext ClientHello, HelloVerifyRequest and ServerHello messages in epoch zero. It reports the last recognized client and server versions, decimal server cipher ID and last plaintext alert per direction. It skips fragmented handshake messages and encrypted bodies. These are observations across the capture, potentially spanning different attempts. A record header version alone cannot establish negotiation. For example, cipher ID 53 corresponds to 0x0035. Compare against live status and record missing evidence explicitly.

## Test loops

Use a fresh private [checklist](checklist.md) for each AP revision, firmware and Pipit commit. Record time relative to each action. Start with five minutes per boot or rejoin and one minute per client action. These are observation windows. Record any extensions. Stop at the first failure, save evidence, change one variable and repeat from the last known good state. Never advance on a blocked prerequisite.

1. **Discovery.** Power one AP. Confirm link, DHCP lease or known static address, correct local identity, new discovery requests and zero replies. An unexpected reply on the wire requires an isolation check. With no requests, check cabling, managed mode, address, VLAN and mirror direction before changing Pipit.
2. **Join.** Follow [Probe adoption](openwrt.md#choose-a-mode) for that identity alone. Watch discovery replies, DTLS and join. Require connected, run and observing with no provisioning. Wait two minutes for stability. If it stalls, record the last phase, alert counts and local error category. Keep transport policy unchanged. Repeat once after a normal AP power cycle if safe.
3. **Provisioning.** For AP306I v3 start with Legacy and one AP-scoped WPA2/AES WLAN on radio1_wlan1, VLAN 0. Use a disposable unique name and key. Review [preview and driver change](openwrt.md#configure-a-lab-wlan) before allowing a write. Check per-slot results and provisioning separately from other commands. Verify band, security, association, lab DHCP address and access to the router from the wireless client. Internet is intentionally absent.
4. **Station tracking.** Add a second disposable WLAN on radio1_wlan2, same untagged LAN. Move A → B → A, then disconnect. Hold each state long enough to observe it. Compare the actual client with mapped join, slot and leave or expiry. A sample alone is insufficient. Per-SSID private addresses can change client numbers. Record this separately and use a dedicated stable-address test client to verify same-identity movement.
5. **Recovery.** Disconnect the phone. Keep watch running across `/etc/init.d/pipit restart`. Require a new instance, automatic rejoin and a fresh mapped phone association with usable connectivity. Next cycle only AP power, then repeat the client check. Run three independent recovery trials and record failures as well as passes. Avoid power changes during updates or writes.

For E11 inspect AP Details for an optional statistics sample. The sanitized observer keeps its age and record counts only. Compare the AP's channel with a client observation. Overview sums radio rates when the radio count matches the expected count, otherwise it sums recent client reports. A measured zero is valid. A missing sample is inconclusive. Check that a sample at least 120 seconds old is omitted on the next poll. Closing and reopening Details refreshes its snapshot.

For E12 use a Wi-Fi 7 AP and a client already authorized for an isolated lab. Leave MLO settings unchanged. In **Access points → Details → Multi-link requests** compare the latest reported links per device with the client locally. The lab observer exports only request and link counts. Keep addresses private. Reopen the dialog after a reporting gap. The entry should disappear after 120 seconds. Probe does not approve the request.

For E13 use a spare dual-band Modern AP after single-band provisioning passes. Select **Both bands** with WPA2-PSK and AES, no VLAN, and target only that AP. Check both slot results in the sanitized snapshot. Use a band-selectable client to verify each association and local traffic independently. Switch to one band and repeat, checking that only the removed band stops advertising the test SSID. Restore the baseline. This case does not test steering or MLO.

After the baseline, test secondary WLAN removal and reapply, controlled reload, LuCI persistence and a 30-minute idle run. Change one thing per trial. Reserve Modern, dual-band and multi-AP cases for compatible spare hardware. Keep optional VLAN 100 routing, same-AP forwarding and SSID-aware DHCP outside baseline results.

For O02, check the [wireless VLAN selector](openwrt.md#editing-from-luci) in a disposable draft. Start at **0 (Untagged)**, select a labelled VLAN if available, then enter an unlisted ID and press Enter. Save and reopen the dialog. Check the ID survives a status poll and remains editable when local network details are unavailable. Verify that 4095 blocks saving and focuses the VLAN field. Return to Untagged or discard the draft with **Reset** before applying the baseline. The mock tests in `node tests/view.js` check numeric persistence on a dual-band WLAN without changing a switch or AP.

For E14 use a wired management path. Begin with a fixed permitted channel and 20 MHz. Record the actual mode and width with an independent receiver. Check the channel comparison only after a fresh AP report. For a 160 MHz trial, verify the join report and all applicable channel restrictions first. Confirm that an AP without reported support cannot receive this configuration. A change in RSSI alone cannot establish output power.

For E15 leave the management device and a control client off the list. Use the actual association MAC of a separate test client. Reconnect it manually after applying the rule. Compare the client result with the session counter and sanitized associations. Check recovery after removing the rule. Skip multi-link operation.

For E16 the Modern simulation rejects type 118 after acknowledging a second-band slot. Use that simulation when physical failure evidence is absent. Avoid inducing a failure on a live AP. A reapply may interrupt service.

For E17 start [the local stream](architecture.md#association-stream) before joining. Keep the stream private. Compare actual AP and band changes with Clients and the one-shot associations output. Check that reapplying a profile revokes the old generation, then reconnect the observer. The sanitized collector reports move counts and slot labels. Compare **Roaming** with the optional `stations[].last_move` in the same snapshot. Its `scope` is `between_aps` or `within_ap` and `age` is in seconds. Only a connected, mapped join with a complete change record qualifies. A missing record leaves the outcome unknown. The collector omits the previous AP identity. It does not record raw stream events.

For E18 use a short, authorized, single-client trial with visibility of both directions of RADIUS authentication and client DHCP on the same capture clock. Keep the original file private. Run `node tools/lab.js pcap FILE` locally. The admission section counts IPv4 UDP 1812 requests, accepts, rejects and challenges. It parses the [RADIUS header](https://www.rfc-editor.org/rfc/rfc2865.html#section-3) and checks [station identifiers](https://www.rfc-editor.org/rfc/rfc3580.html#section-3.21) without exporting their values. Called-Station-Id presence alone does not establish the SSID.

A timing pair needs one request with an Ethernet Calling-Station-Id, one reverse-flow Access-Accept with the same identifier, and a matching DHCP chaddr. The first [DISCOVER or REQUEST](https://www.rfc-editor.org/rfc/rfc2132.html#section-9.6) on ports 68 → 67 with zero ciaddr counts, including a REQUEST without DISCOVER. The entire trial must fit in 30 seconds. Reused IDs, multiple requests for one client, challenge exchanges and duplicate replies can make timing ambiguous. Overflow beyond the 4096-entry tracking limits suppresses comparisons. Nanosecond captures are rounded down to microseconds.

The signed gap in milliseconds is the first DHCP time minus the observed Access-Accept time. Negative means DHCP appeared earlier. beforeRequest is a subset of beforeAccept. Missing packets, independent DHCP renewals and unrelated RADIUS exchanges can invalidate a trial. The tool does not verify RADIUS authenticity or infer AP enforcement. No RADIUS server, admission hook, VLAN assignment or DHCP policy is enabled by this test.

### Single-WLAN client check

Use one isolated, adopted AP with a confirmed untagged test WLAN. Record the source revision, package revisions and which binary is running. For a temporary RAM build, compare its digest with the running executable and retain the installed binary and configuration checksums for rollback. Check the controller instance and AP session throughout each cycle. Stop if either changes, isolation is lost or another device appears.

1. Verify the idle baseline. Connect only the authorized lab client. An unused router radio can act as the client using a temporary, unbridged station interface with no IP configuration. Keep its credentials on the test host. Check the client independently for association, negotiated security, band and exact test SSID.
2. Compare the same client and AP privately in `pipit-ctl status`, `ubus call pipit status`, **Clients → Details** and **Overview**. Allow at least a minute for periodic reports. Pipe status to `node tools/lab.js snapshot` for an anonymous summary. An outer 51 sample can report a radio and a `slot_hint` while `mapped` remains false. Compare the suggested network against the independent client link. With two assigned WLANs the hint must disappear. Check `pipit-ctl associations` separately.
3. Stop only the temporary client, remove its interface and temporary files, then watch for an explicit empty report or expiry. Compare `pipit-ctl events 64` and `ubus call pipit events '{"limit":64}'` using `node tools/lab.js journal`. Compare **Client events** and **Events → Refresh history**. Expect one sample per observation interval. Record `signal_ends` and `signal_expiries` separately from `departures`. A collection gap is inconclusive.
4. Repeat once. After a RAM trial, restore the prior binary and LuCI assets, check their digests, confirm the saved configuration is intact and wait for the AP to rejoin. Restart clears the journal, so collect the results first.

The loopback Legacy regression in `tests/native.js` covers the outer report, duplicates, malformed lists, two assignments and an existing binding. `make -j1 test-churn` covers the single assignment, missing prerequisites, expiry and Probe. `node tests/view.js build/pipit-ac` checks the display and the filtered event shortcut.

### Two-WLAN association check

For S01–S05, keep A and B on two confirmed untagged slots of one authorized AP. Verify each association on the client independently. Follow one client A → B → A. At each stop compare the exact network and radio privately with a single current `pipit-ctl associations` row and a mapped join in status. Hold B beyond the previous display grace interval. Compare the CLI and ubus histories before a restart. A departure followed by a new join is a reconnect. Expect a move only for consecutive active bindings without a gap.

On the [exact AP306I profile](protocol.md#legacy-association-reporting), collect the default control first. Only with explicit permission to make all WLANs on that AP depend on controller replies, repeat with [Legacy reporting](openwrt.md#optional-legacy-association-reports) selected for that AP and a fresh Join. Compare `stationElements` 2 and 3 in `node tools/lab.js snapshot` within the same session. These are incoming association and departure envelopes. Retransmissions and malformed bodies can contribute. Check `node tools/lab.js journal` for accepted joins, moves and departures. No count proves effective settings, a received reply or successful Wi-Fi service.

Hold each link for at least three minutes. On the opted-in panel compare the independent association, the single mapped row and **Clients → Details**. When only the radio keeps reporting, expect `slot_report_age` in the anonymous snapshot to pass 120 seconds while `radio_presence_age` stays fresh. Check generation and slot against `pipit-ctl associations`. A new association report restarts the slot clock. A radio report alone cannot confirm the current WLAN. Use `make -j1 test-churn` for deterministic expiry, retry and late-sample cases.

On final disconnect, time the loss of active ownership separately from removal of the display row. For R01–R03, restart only Pipit, verify fresh discovery and provisioning of both slots, then repeat the B check. Record untested IP reachability separately for an unaddressed station. Restore the original policy, WLANs and binary within the authorized scope. Check A again. If the AP retains reporting, record that fact and leave power control to the operator.

If authorized, compare A alone after removing the option and again after a fresh AP Join without it. Check for an actual type 2 station join in the new session. If one arrives, hold the link for at least three minutes and compare both ages as above. A signal alone must remain an unmapped observation. Check that a second managed or confirmed slot prevents this single-WLAN extension in `make -j1 test-churn`. Continued reports cannot establish the effective switch value or a successful clear.

Run `PIPIT_TEST_DRIVER=legacy node tests/native.js build/pipit-ac` after building. The loopback checks compare the complete response with and without consent, repeat it and vary discovery, Join and policy independently. `make -j1 test` also checks Probe, Modern, the UCI adapter and anonymous summaries.

### LuCI discovery and list checks

Run `node tests/view.js` for the [setup guide](openwrt.md#add-a-wired-ap-in-luci), Pending shortcut, filters, network help and read-only role. The mock exercises the status poll with synthetic APs. It cannot verify theme rendering or physical switch positions.

- **D01–D02 and O01.** On a separately authorized passive baseline, open the guide before discovery. Verify that the slider sits under FIT in the drawing and compare the actual AP’s printed label before power. Check the prompt on Overview and in the open guide as a pending AP appears. The tab, focus, pending edits and zero-reply baseline must hold. Pause polling for 30 seconds. Check that the shortcut disappears until fresh status returns. Check stopped and disabled states separately.
- **O02–O04.** Use a narrow phone and a desktop in light and dark LuCI themes. Check step numbering, switch contrast, label alignment, button wrapping and keyboard focus. Verify that AP names and SSIDs keep their original punctuation in lists and searches. With an existing search, filter or later page, **Review pending APs** should open the first Pending page. Verify list headings stay plain across filters, including Events and Recent events. Check row IDs, page controls and native validation badges. A monitoring account can inspect the list without adoption or settings controls. During Discovery only, even an administrator cannot adopt. After a separately authorized J01, check that the adopted AP leaves Pending.
- **O05.** Check the description beneath **OpenWrt network**, the resolved device and the saved manual fallback. Confirm that a missing interface stays selected. Leave the network unchanged during inspection.

## Stop and report

Disconnect AP power, stop Pipit, restore discovery_only to 1 and enabled to 0, commit pipit and disable any lab boot registration. Restore switch settings. Keep the lab disconnected until old adoptions and test credentials have been reviewed. Stopping or forgetting does not restore AP settings. Restore a private backup through supported procedures before reuse.

Keep raw files private. For a failure, isolate the smallest reproducible case, add a synthetic regression where possible and repeat the same hardware trial after the fix.

## Submit a run

Keep **one file per AP model** in [docs/reports/](reports/). A different router, AP revision, firmware or controller build gets a new entry in that file. For package or router checks without an AP, update [host validation](compatibility.md#host-and-interface-validation) directly.

1. Find the model in the [compatibility matrix](compatibility.md#access-points). Reuse its file or create one using the lowercase model name, such as `tl-ap306i-poe.md`. Use hyphens for separators and retain distinguishing edition names.
2. Group runs under a hardware revision and firmware heading. Append a unique run heading with the UTC date, Pipit commit and attempt number. Keep prior observations. Follow the [worked example](reports/example.md).
3. Record the host model, OS, package versions, driver, topology, client conditions and collection method within the run. Include all [five stages](compatibility.md#recording-a-hardware-result), case IDs, attempts, relative timings, first failure and next experiment. Keep raw evidence outside Git. Label stock observations separately.
4. Link the matching matrix row to the run heading. Only mark Verified when all stages pass on the same AP revision, firmware and Pipit build. For a new file add its path to `tools/source-files` in bytewise sort order. Follow the [privacy checks](../CONTRIBUTING.md#pre-push-privacy-check) and submit related changes together.

## Admission and channel planning

For E19 keep a wired management path. Test with two spare clients and stable addresses. Compare the allowlist indicator, temporary block count and per-session refusal counts in sanitized lab snapshots with actual association outcomes. Verify a duplicate request after a policy change receives the new decision. Check removal, automatic expiry, reload and restart separately. Restore the original configuration. A refusal counter alone cannot prove AP enforcement. Probe and multi-link requests remain outside this test.

For E20 compare the preview with [the assignment rules](openwrt.md). Verify a busy radio is placed before quieter ones. Remove a channel report or let it age to 120 seconds and check that partial measurements no longer affect ties. The preview should leave UCI unchanged. Offline coverage lives in `tests/view.js`.

## Offline AP feature checks

Run these host commands with Node.js 22 or 24. Keep status, device identifiers, reference files, association streams and captures outside the checkout. None of these checks contacts an AP.

### Local AP groups

In **Access points**, check a dual-band AP with and without the group column. Each band should line up with its configured channel and client count and limit, including on a phone. An offline AP shows a dash for its current count. A pending AP has no assigned radio values.

On Overview, check the **AP group** filter below controller status at desktop and phone widths. Selecting a group should narrow the topology, network assignments and AP traffic together. The controller totals and pending AP prompt should stay unchanged. Select an empty group and confirm you can switch back to **All groups**. Removing the last custom group should hide the entire filter row.

For E47, run `make -j1 test-groups` to exercise [AP groups](openwrt.md#ap-groups) with two adopted APs and a pending device. Check the existing busy queue and the idle AP after each edit. Expect no changes to adoption, profiles, radio overrides, sessions or other saved settings. Restart with and without custom groups. A failed save must leave membership and names unchanged on disk and in memory.

Run `make -j1 test` for the loopback, lab and LuCI checks. Verify the same group survives a switch between UCI and standalone configuration. Check a connected client keeps its binding and no additional AP commands arrive. The sanitized `node tools/lab.js snapshot` summary reports `apGroups.unassigned` for adopted APs in Default and `apGroups.custom` as descending group sizes, including empty groups. Missing or inconsistent group evidence yields `null`. No names or group IDs are included.

In LuCI, check **Access points → Manage groups** with an empty inventory. Create the first group, rename it while filtered, move an offline AP back to Default and delete the last group. Check the filter disappears on the next status refresh. Confirm a read-only user can filter but cannot edit. In English and both Chinese translations, check keyboard focus, long labels, narrow screens and light and dark themes. Keep an unrelated controller draft open and confirm it stays unsaved. Group changes require no hardware.

### Batch configuration review

For E48 run `make -j1 test-batch` in a full checkout. Expect `Batch review, shared scope and mixed reload results passed`. The controller has two in-memory managed sessions, an offline AP, a Probe adoption and a pending AP. A shared WLAN moves from untagged to VLAN 101. An individual channel override survives the shared edit. Check the [review](openwrt.md#batch-configuration-review) with an explicit AP and a group, then change membership. Both forms must include all other affected adoptions. Verify a relocated slot, an inactive credential edit and a blocked Ethernet proposal. Review alone must leave the queues, clients and state file unchanged.

The fixture separately reloads the full configuration. The first AP acknowledges a deletion, rejects its replacement and skips the remaining work. The second completes its queue. Confirm that a policy-only reload cannot hide pending results, a fresh sample checks only the changed channel, and rejoining retires the old evidence. An acknowledgement cannot prove forwarding. The memory peer has no UDP descriptor, so only the loopback suite checks successful local transmission.

Run `make -j1 test` for the CLI, rpcd adapter and LuCI. Compare the redacted drafts and verify zero additional packets from review. In LuCI check individual APs, a group, membership changes during review and a blocked AP outside the group. A rejoin, the first adoption or a concurrent edit during staging must stop Apply. Check English and both Chinese translations, narrow screens, long names, light and dark themes and keyboard navigation. Confirm that a monitoring user sees the reload results without access to draft settings. Use `node tools/lab.js snapshot` on private status to obtain anonymous per-AP `reload_work` steps and channel matches. Keep the original review and status private.

The offline case needs no AP. When separately authorized, verify actual wireless service and restoration using the applicable provisioning, radio and recovery cases. Keep real ports read-only and record [E41–E44](checklist.md#first-stable-release) independently.

### Read-only Ethernet inventory

Run `make -j1 test` for synthetic device attribute 4, profile matching, repeated Join, replacement, sanitized snapshots and the LuCI dialog. Run `make -j1 test-churn` for discovery expiry and session replacement. In **Access points → Manage**, check **Ethernet ports** between the wireless assignments and Diagnostics on a managed AP. Only an undisputed current Join count of zero hides it. Check narrow screens and both themes. Missing, malformed, duplicate, inferred, disputed and unsupported counts must be distinguishable. Expect no jack labels or editing controls. Leave the dialog open and pause polling. After 30 seconds the inventory should become unknown without losing any unrelated unsaved edits.

During an authorized E01 run, compare `ethernet_ports` in separate discovery and Probe snapshots with the exact firmware profile and the visible front jacks. Record disagreement, absence and zero separately. Check that a new Join replaces the count and session loss removes it when those events occur. A physical count alone cannot verify protocol indexes or forwarding. Leave jack mapping and VLAN behavior untested.

### Ethernet access VLAN preview

Run `make -j1 test-ports` in the source checkout. The following two inputs exercise the same C++ planner offline, with no daemon or OpenWrt service. The lab tool emits only the intent. The executable supplies a fixed synthetic baseline.

```sh
node tools/lab.js port-example json | build/pipit-ac ctl port_preview example-panel
node tools/lab.js port-example uci  | build/pipit-ac ctl port_preview example-panel
```

Expect identical results with `state` set to `preview`, `synthetic` true and `delivery` set to `none`. The two-jack example follows the four-slot path (67). Jack 1 maps to slot 2 and changes from Default LAN to access VLAN 100. Jack 2 stays on VLAN 20 in slot 1. Slots 3 and 4 are preserved. Only jack 1 appears in `changes`. Pipe `[]` to the same command to see the unchanged original map. Previewing never commits an edit.

For a one-jack example with a verified access role but no verified clear operation, run

```sh
printf '%s\n' '[{"type":"ethernet_port","ap":"example-one","jack":1,"mode":"access","vlan":4094}]' | build/pipit-ac ctl port_preview example-one
printf '%s\n' '[{"type":"ethernet_port","ap":"example-one","jack":1,"mode":"default"}]' | build/pipit-ac ctl port_preview example-one
```

The first returns a subtype 48 comparison. The second returns `blocked` with reason `clear_unverified` and no partial map. The `example-four` fixture also exercises a read-only third jack. Tests reject duplicate or reserved jacks, invalid IDs, missing or stale observations, changed bindings, unverified unused slots and attempts to supply evidence in a draft. The [exact build limits](protocol.md#ethernet-access-vlan-preview) remain independent of the invented examples.

Use `node tests/view.js build/pipit-ac` to exercise the [LuCI workflow](openwrt.md#ethernet-access-vlan-preview) through the compiled RPC adapter. Check both Chinese catalogs, default and access modes, manual IDs without hints, pending edits across tabs and delayed replies. Check the stacked fields on a narrow screen and dropdown visibility in light and dark themes.

In a separately authorized E01 session, compare the model, revision, build, Join count and physical front jacks. Record the missing jack-to-slot mapping, observed roles, current configuration and any ambiguity separately for each build. Expect a read-only inventory on all current APs. No preview can validate an uplink tag, forwarding or isolation.

### Ethernet change and recovery rehearsal

Run E46 in a full source checkout. Only the host test executable accepts these synthetic traces. The installed controller and LuCI remain read-only for real ports.

```sh
make -j1 test-port-recovery
node tools/lab.js port-rehearsal json one     | build/pipit-ac-recovery --rehearse-ports
node tools/lab.js port-rehearsal uci  panel   | build/pipit-ac-recovery --rehearse-ports
node tools/lab.js port-rehearsal json blocked | build/pipit-ac-recovery --rehearse-ports
node tools/lab.js port-rehearsal uci  rejoin  | build/pipit-ac-recovery --rehearse-ports
node tools/lab.js port-rehearsal json conflict | build/pipit-ac-recovery --rehearse-ports
```

Both formats use the E45 planner and give the same results. Each trace allows at most one simulated change and one simulated restore. Check `state`, `phase` and the separate `change` and `restore` results. All examples report `synthetic: true`, `delivery: "none"` and unknown device verification and forwarding.

| Example | Expected result |
| --- | --- |
| `one` | Subtype 48. Jack 1 goes from VLAN 10 to 100 and back. Expect `restored`. |
| `panel` | Subtype 67. Jack 2 goes from VLAN 20 to 100 and back. Jack 1 stays on Default LAN. Slots 3 and 4 remain unused. Expect `restored`. |
| `blocked` | The E45 preview for jack 1 remains valid. Returning to Default LAN would require an unverified clear. Expect `blocked` at `inverse` with `clear_unverified` and both simulations off. |
| `rejoin` | The change reply is lost. A fresh read in session 2 matches the requested map. Only then can the inverse proceed. Another full read in session 2 confirms the original map. |
| `conflict` | The change is acknowledged but the omitted jack also changed. Expect `unresolved` with `map_conflict` and no simulated restore. |

To vary an example, edit only the invented trace (16 KiB maximum). The target selects a fixed example build, jack map and roles. The `draft` carries intent alone. Supply an independent `before` matching the complete example baseline. Each simulated step has a `reply` (`accepted`, `rejected` or `lost`) and a separate `readback`. Each read supplies the target, session, Join count, observation time, decision time and every logical slot in slot order. Integers 1–4094 mean access VLANs. The markers `default` and `unused` have no wire value. VLAN 1 remains distinct from Default LAN.

Times are synthetic seconds within one day. The example starts in session 1 at second 1. Each `observed` must follow the previous decision and be at most 30 seconds old at `now`. An optional `rejoin` time between a simulated operation and its read advances the session and invalidates all older samples. The next observation must follow that time and match the new session. Recheck identity, inventory, mapping, roles and the full inverse at the change decision and again on the fresh requested map before restore.

No reply substitutes for a read. An unchanged draft stops at `no_change`. An original map after the change stops at `original` without a restore. A missing, stale, partial or conflicting result leaves the outcome unresolved. After restore, only a complete match to the original gives `restored`. A complete match to the requested map means `still_changed`. There is no retry.

**Remaining bench evidence.** For each exact model, revision and build under separate authorization, establish physical front-jack order, slot mapping, roles, preservation of unused slots and Default LAN clearing independently. Exclude uplink and management. Keep [AP306I V3's Join Response gate](protocol.md#ethernet-access-vlan-preview) separate from AP Join reports. Require independent full-map reads before and after a change, after restart or rejoin and after rollback, including recovery from a lost or failed reply. Verify bidirectional untagged jack traffic with the correct 802.1Q tag on the uplink, isolation from other VLANs, coexistence with tagged SSIDs, continuous management access and restoration of the original forwarding on every jack. Keep these hardware results separate from E46.

### Discovery and radio profile fixtures

Check [AP names](openwrt.md#ap-names) with `tests/native.js` and `tests/view.js`. Compare the Pending row, search, Details, Overview and headless status after adoption. Check a missing model, a confirmed name, a discovery hint, uppercase suffixes and a saved rename across rediscovery and restart. Clearing a custom name restores the automatic label. The lab snapshot includes only `name_source` (`automatic`, `manual` or `unknown`). Check that the label and its MAC suffix stay private.

For D01, the native loopback test generates textless [AP306I](compatibility.md#ap306i-discovery-hint) and [XAP1800GI](compatibility.md#xap1800gi-discovery-hint) discovery requests. Check Pending, Probe adoption, restart and rediscovery. Only the AP306I profile blocks Modern. On the XAP, compare the exact discovery profile with a matching and a conflicting Join. A mismatch should hide the inferred label and preserve a manual name. Wrong product fields, changed builds, duplicate or malformed evidence and conflicting sources must not create a hint. In LuCI search by the model, compare Details with the printed label, and check that the icon gives no hardware reference. A discovery match cannot establish a successful handshake or Join.

Run `PIPIT_TEST_DRIVER=probe node tests/native.js build/pipit-ac` for [reported product names](protocol.md#ap-product-names) outside the catalog. Check device attribute 1 in reports 81 at both stages, conflicting names, malformed fields and replacement by an unnamed Join. In an authorized D01 and J01–J03 run, compare `display_model` and `model_source` locally before and after Join. A fresh report may replace an inference. Verify the AP label, the preserved alias and that Probe queues nothing. The sanitized `snapshot` and `watch` summaries keep only the source category and problem flags for the model. They must omit product text, aliases and identifiers.

For older controllers without either model field, `node tests/view.js` also checks the [LuCI-only Join hint](openwrt.md#ap-names). Require the precise XAP1800GI build, a current Run session and a vendor-zero version 1 Join report for product 26701133 and revision 1.0. Each of the two bands must declare eight SSIDs and 128 stations. Test both roles, a saved alias, expired or conflicting evidence and a newer controller's explicit unknown. The fallback never adds hardware support or changes the controller response.

Run `make -j1 test` for generated element 81 reports, the controller preview and LuCI checks. The [model comparison](compatibility.md#protocol-findings-by-model) covers two XAP3000GI editions, XAP1800GI V1, XAP1807GC V1 and AP1200GI V3. For AP1200GI expect a client limit warning of 100 against 32 on 2.4 GHz and a radio warning of 128 against 50 on 5 GHz. An absent feature stays unknown. Check that the additional TX scale is separate. The element 118 advisory requires a matching build and disappears on a conflicting AP report or a different revision.

During a separately authorized D01 and J01–J03 trial, compare the reported hardware and firmware with the exact reference entry. Record whether a report first appears during discovery, at join or neither. Check both radios in Details and review Preview without applying it. A handler table alone cannot qualify a managed mode.

### E21 · Mesh inventory

Run `node tools/lab.js snapshot < status.json` on a saved `pipit-ctl status` response. Look at `indicators` for the report source and individual flags. A missing flag is null, separate from false. Only connected, adopted APs with a join report explicitly declaring mesh count toward `meshInventory`. A dual-band device can appear in both band counts. The inventory cannot tell whether two APs are compatible or paired. `roamingElements` records counts of selected incoming vendor envelopes. No observation is represented by null. These counters do not establish command support.

### E22 · Roaming baseline

For a standalone lab kit include the `tools/lab*.js` and `tests/lab*.js` files, the compatibility matrix and both `pipit/roaming.js` and `pipit/roaming-profiles.json` under their original LuCI resource paths.

Run `node tests/lab.js` for the [R5010 read-only decoder](roaming.md#read-only-control-decoder), including signed thresholds, omitted fields, malformed inputs and the distinction between unknown and zero. With an explicit target, verify that the same byte at offset 20 gives a conditional path on the reviewed XAPs and remains unknown on AP1200GI. Check each band independently with either removal switch set, both clear and an unrecognized switch code. The XAP station check describes requirements only. The report stays unknown. Use `node tools/lab.js snapshot < status.json` to compare incoming roaming, neighbor and scan envelope counts within one AP session. An absent count is unknown. Keep this evidence separate from any observed movement.

For the [wired setup fixture](roaming.md#rehearse-a-switch-change), compare XAP1800GI with both XAP3000GI builds. Check that an enabled service can skip FT while k and v still change. Verify disabled services, missing state, failed reads even on disable, mixed SAE and different first and second AKM reads. The synthetic suite checks all 128 bit positions in [Join element 50](roaming.md#join-flags-and-control-delivery). Neither the 11r warning flag nor an apparent setup success is a hardware pass.

For both XAP3000GI builds, [replay a WLAN rebuild](roaming.md#replay-a-wlan-rebuild) and run `node tests/lab.js`. Hold the 87 request on through a security change and reversal. Check the effect of clearing and restoring a name separately from the enable flag. When two groups run, verify authentication precedes the radio FT attempt even if the first write or read fails. A synthetic return to FT-PSK leaves [hardware case E43](#ft-after-a-wlan-rebuild) unverified.

Run the [two-AP rehearsal](roaming.md#two-ap-rehearsal) with both build orders. Confirm that matching IDs still allow disjoint or missing FT suites. An incomplete sample must never borrow a field from another frame. A rebuild, gap or rejoin invalidates earlier samples on the affected side. Verify that only fresh samples restore the comparison, even when the cached FT request stays on.

Run the [RSN list example](roaming.md#compare-generated-and-observed-lists). Inspect each side's beacon and probe response separately. Change V1's first probe selector from type 1 to 2 to resolve the mismatch. V2's supplied response must still have a null comparison. Append `{"event":"rejoin"}` on just V1 and verify both of its samples go stale. The synthetic suite also checks failed reads, later radio writes, duplicate selectors, order changes and unresolved masks.

Run the [change and restore rehearsal](roaming.md#rehearse-exact-change-and-restore) as part of `node tests/lab.js`. Check both directions for one switch at a time and a fresh no-op. The suite varies every body byte at the current, changed, pre-restore and restored checkpoints, including inactive thresholds, strategy and opaque bytes. Verify the first failing step stops the run for stale or duplicate observations, a failed second BSS, incompatible security on restore and an acknowledgement or local model in place of independent readback. Even a complete synthetic round trip leaves apply and rollback unknown.

Run `node tests/lab-restore.js` for the [shared change and restore example](roaming.md#rehearse-a-shared-change-and-restore). Look for three matching final reads, then a block with only AP 2 left to reconcile. The full lab suite also checks a standard and 易展 XAP3000GI pair, a second BSS and an unrelated XAP1800GI. A shared k change can pass the synthetic checks on all three. An r change must stop on the third AP’s no-op setter. Vary one opaque byte at baseline, omit a BSS or change a session. Expect no dependent step after the block. A partial forward result leaves all three targets outstanding. On scope drift, review the entire inventory again. Use invented fixtures only.

In `node tests/lab.js`, compare the same FT disable request on three APs using the standard and 易展 XAP3000GI profiles. It passes with compatible setup inputs throughout. If the last AP's second BSS cannot re-enable FT at `change`, expect no edit and an empty `reconcile` list even with favorable later inputs. If the same restriction first appears at `restore`, expect three outstanding targets. An unchanged request still stops after the fresh baseline check.

Run `node tests/lab-reconcile.js` for [post-failure reconciliation](roaming.md#reconcile-a-stopped-shared-change). Expect the original stop to show `matchedRestore: [1,3]` and `reconcile: [2]`. The first fresh comparison clears all three after AP 2 rejoins. The mixed case leaves 2 and 3 outstanding. The replacement requires scope review. In `node tests/lab.js`, verify fresh reads after a partial forward change, reordered lists, session changes, a reused WLAN slot, full-record differences and a missing BSS. Confirm that an additional AP blocks the group even if every original is restored. No fixture resumes a stopped operation.

For [XAP station lifetime](roaming.md#replay-synthetic-station-updates), run the example and `node tests/lab.js`. Expect two retained RRM checks, one BTM check after refresh and one conditional refresh at age 301. Check that an unknown timeout outcome discards history, a confirmed detach suppresses the check until a bind, and deletion or reuse cannot carry bits to another station. No checkpoint should run a timer. On a separately authorized wired trial, compare independent evidence of the local copy, serving link and maintenance activity across a repeat and departure if available. A report or its absence cannot establish those events.

Run `node tests/view.js` for the [LuCI Roaming page](openwrt.md#roaming). Use the native LuCI theme in light and dark modes on desktop and phone. Check that only one row of page tabs appears. With an administrator account, start with an empty selection and one preview notice. Select each option alone and together. Check that advice follows the selections, groups repeated limits and identifies the affected AP, network and band for security exceptions. With read-only access expect advice without switches. Neither role should see a roaming Save action.

With **Roaming diagnostics** closed, check for plain-language benefits, recent moves and no technical tables. Confirm the move direction, current Wi-Fi name, relative time and **Details**. Repeat a snapshot, return to the first AP and test departure. Expand the diagnostics and compare the two independent 88 and 93 tables. Open an AP observation and test a 120-second-old report. On a busy network use **View all in diagnostics**, search beyond the first ten rows and test paging and movement filters. Closing the disclosure must remove its tables.

Switch tabs, pause LuCI for 30 seconds and resume. Expect live data to disappear. The feature choices survive. A selected pair must clear and stay cleared until chosen again. Check the stopped controller, no connected APs, discovery-only mode and missing reports separately. Verify **Channel planner** still calculates a preview with a manual TX trial.

For E01 and E38, use [the profile tool](roaming.md#compare-wired-builds) and `make -j1 test`. The loopback fixtures compare identical Join replies for valid, missing, duplicate, nested and truncated flag records. Compare `roamingJoin` with the three status bits. Verify an all-clear record survives sanitizing, a later Join can clear the observation and discovery cannot populate it.

On an authorized wired session, check the product, revision and complete firmware version on the AP. Compare the live Join and static record separately. On LuCI, select each feature alone and together, switch tabs and let status refresh. Expand diagnostics. Verify that the WLAN table includes only the selected feature columns, that related builds and conflicts are identified and that pending edits have no effect. Ensure no action RPC, UCI change or extra poll occurs. Verify read-only access has no switches and an offline AP leaves no stale assessment. Check manually that each actual WLAN band and security mode matches the intended assignment. Record discrepancies without changing settings. Keep these checks separate from [E41–E44](#wired-roaming-validation).

For [neighbor telemetry](roaming.md#inspect-ap-reports), run `make -j1 test` for controller, LuCI and lab fixtures. The loopback tests use synthetic events on Probe, Legacy and Modern. Check that complete 88 and 93 reports show separate aggregates, an older retry cannot replace them and 89 remains an envelope count. No extra AP command or association update should appear. Run `make -j1 test-churn` for nested count, truncation, eviction and expiry checks.

For [XAP element 88 preparation](roaming.md#rehearse-a-synthetic-xap-row), run `node tests/lab.js`. Expect a retained serving pair of `(0,255)` to change the example AC method from `signedByte` to `halfStep` after ordering. Check incoming versus generated zero pairs, duplicate labels, full channel groups, unresolved cache or read, and agreement with both trigger readers on mixed rows. Only aggregate synthetic results may leave the tool. On a separately authorized wired trial, compare independently available report order and serving identity with a complete trigger locally. Keep generation and delivery unknown when only the final row is available.

In the [cross-build example](roaming.md#wi-fi-5-ap1200gi), check the late 255, suppression of neighbors for a serving zero and preservation of non-serving zero pairs. A fresh XAP cache requires an explicit synthetic allocation. Check that a unanimous vote cannot replace a cached decisive method, that a conflict stops the check and that separate invocations share no state.

For [offline element 88 arithmetic](roaming.md#inspect-a-stock-trigger), run `node tests/lab.js`. The fixtures cover R5010 and R488, including RCPI 127/128 and 219/220, RSNI 60/61, rounding, the −95 floor, edge codes and conflicting votes. Check that changing addresses, band mode or channel leaves the aggregate unchanged. A complete 200 × 12 report yields 2,400 observations. Truncated, concatenated and oversized inputs must yield no partial counts. If a private trigger from a known wired AP trial is already available, inspect it separately and record the AP and AC builds, method totals and unresolved observations. Do not use a mirrored DTLS capture or station RSSI as its input.

For the [element 88 source check](roaming.md#local-source-check-for-element-88), the loopback case sends a delayed report from A after a confirmed move to B, then retries it after the client returns to A. Expect elsewhere on both receipts and a match on a new report. Check the same-AP wrong slot, relocated WLAN, Probe and missing-client cases. Run `make -j1 test-churn test-recovery` for a 200-row report at the 4,096-client limit, identical slots on two APs, a closed owner, unmapped IDs, a mixed departure and an admission change across midnight. The full-table case checks that a slow watch gets no new events and status carries two matches and 198 unknown rows. The comparison must precede all changes within the event. The three counts must sum to the row total and expire with the original sample.

On an authorized isolated AP, compare **Roaming**, **Details → Radio observations** and the sanitized snapshot in the same session. Reopen the dialog after a refresh. Check the last movement against Clients and the continuous watch when available. Record the AP revision, report kind, row counts and age. Check the difference between missing and empty reports. For a wired AP pair, compare the source counts against independently confirmed associations at receipt when available. Record uncertainty if a watch gap or an intervening move obscures that order. For a known outbound stock result, use the [isolated 89 reader](roaming.md#inspect-a-stock-candidate-list) separately. Keep raw TLVs private. Compare explicit radio selections with the union size. Neither number establishes a radio exchange or move.

Save one continuous local `pipit-ctl watch` session privately, starting with its snapshot. Stop after a complete line. Run `node tools/lab.js moves watch.jsonl` on the saved file (maximum 16 MiB). The tool checks sequence, instance and binding continuity. Discard broken sessions and start from a fresh snapshot. Never join files across reconnects.

* A change of SSID or VLAN counts as a network change and resets the return history.
* Within one SSID and VLAN, a move can change both AP and band. An A to B to A return within 30 seconds of the first crossing counts once, even after a same-AP refresh. A departure clears that history.
* The interval is a diagnostic choice. It measures controller observations. A rapid return can be intentional. Compare with the client and independent connectivity measurements before drawing conclusions about steering or handoff time.

Run `node tests/lab.js` for the [Neighbor Report reply rehearsal](roaming.md#rehearse-a-neighbor-report-reply). Compare a same-unit radio with a peer and move the peer across the five-entry limit. On both XAP3000GI builds [replay a peer history](roaming.md#replay-a-peer-bss-history). Compare a new unbound record with a retained binding after a lookup miss. Change the interface channel within one operating class, then repeat the matching visit. Check aging, confirmed unlink, owner deletion and gaps separately. [Compare the builds](roaming.md#compare-wired-builds) for the difference in `neighborReply.empty`. An unknown inventory, a completed empty selection and an observed token-only reply are three different results.

[Compare request forms offline](roaming.md#compare-request-forms-offline) with identical scan rows. Change only the SSID element form, then vary the radio flags. Check name filtering, missing Country elements, lists above five, the space limit and the separate event branch. Confirm that a rejected named event leaves the scan unused.

[Compare the predicted scan description](roaming.md#compare-a-scan-description-offline) on each XAP3000GI build. Keep the candidate selected while changing the peer's channel inside the same class. Compare Country absence, an unresolved selector and a completed lookup miss. Vary the resolved channel mode separately from the cached PHY mode. Confirm incomplete capability evidence cannot produce a full information match.

Hold the primary fixed while changing only the peer's width and associated class and centers. Check for an internally consistent stale entry, then a successful replacement. Compare the two 160 MHz layouts, a missing center and an invalid 80+80 pair. Verify that every plain entry through position 107 has the same preference and that the next eligible entry hits the space limit.

[Replay channel coverage](roaming.md#replay-channel-coverage) for each XAP3000GI build. Compare home reception, startup reuse and an in-service attempt with clients. Vary the timer bits, CBS channel check, list replacement and final filter. Verify a completed scan with no visit evidence leaves reception unknown. Check a link without a cache sample and an independently retained row after a blocked scan.

[Replay the scan cache](roaming.md#replay-a-scan-cache-history) on each XAP3000GI build. Compare same-name replacement with a visible rename, a hidden update and a failed allocation. Check the last millisecond before expiry, equality, an exempt group, a confirmed removal and a gap. Verify the independent comparisons never choose the reply entries.

[Replay scan completion and return](roaming.md#replay-scan-completion-and-return) with fixed coverage observations. Move a full flush across an insertion, repeat after a failed scan start and compare a later insertion with a gap. Check an earlier aging pass separately from selection for both omitted and empty requests.

Run the [BTM rehearsal](roaming.md#rehearse-a-btm-request) for each reviewed XAP1800GI, XAP1807GC and XAP3000GI build. XAP1800GI 1.0.11 must remain unsupported. Check the three-entry limit, a different receiving AP, disabled v, missing station support and overlapping work. Keep the client associated and both current-band removal switches off for the retry test. With a timeout queued, compare refusal, no delivered status and acceptance. The first two dispatches can retry in all three cases. Only acceptance counts as local success at finish. Check a failed resubmission and a completed reset before dispatch. On the two 1800-series builds, compare a confirmed lookup failure after dispatch with an observation gap. A late status cannot revive idle work.

Run the separate [AP1200GI V3 rehearsal](roaming.md#rehearse-an-ap1200gi-request) on both radios. Compare refusal, acceptance and no response at the same countdown. Check a held visit, three eligible visits with removal disabled, an unknown policy and an observation gap. A management buffer failure still leaves work pending. A failed row handoff can leave an exclusion attempt. Clear one BTM gate and verify that the removal check can occur immediately.

Use the [AP1200GI trigger comparison](roaming.md#compare-ap1200gi-trigger-settings) to follow both masks from a nonzero baseline, an explicit clear, an omitted field and a successful fresh load. Compare the AP1200GI-only `target.requested` subset from the decoder with independent samples. Check an old mask on one radio, one missing sample and a report already in flight with both masks at zero.

[Replay a local measurement event](roaming.md#replay-a-local-measurement-event) on both bands. Check the FIT skips, the 2.4 GHz active transition and missing producer evidence. Compare an unobserved dispatch with a confirmed block. For a synthetic direct dispatch, vary the local state, radio handoff, station lookup and buffer. Confirm that the state write survives handoff failure. The separate periodic result and countdown must stay unchanged until another worker visit.

[Rehearse a measurement check](roaming.md#rehearse-a-measurement-check) on the same AP1200GI build. Compare the last pending BTM visit with a completed countdown. Vary each holdoff, spacing, signal and rate independently on both radios. Distinguish queue admission, blocked dispatch and sender failure. Keep a control with three confirmed later visits and no fresh report. Compare collection that clears the list with a confirmed bypass and an observation gap.

[Replay a fresh report](roaming.md#replay-a-fresh-report-after-refusal) after refusal, first with both effective flags set, then with each clear, both clear and missing evidence. Compare no new report and an already expired countdown. Check that only a confirmed local sender return reloads 3, including buffer failure. Test an empty selection, a changed BTM gate, a skipped upload row, AC receipt without a result and an independently received 89.

`node tests/lab.js` also exercises [radio shortlist matching](roaming.md#reading-the-counters) separately. Expect a new dialog after a matched refusal to count once, no match on a late or mismatched response and no listed move for an unlisted target.

Run `node tools/lab.js roam-air "$PRIVATE_PCAP"` on an existing private raw 802.11 or radiotap classic pcap. See [supported frames and matching limits](roaming.md#passive-management-frame-analyzer). Run `node tests/lab.js` for synthetic positive, negative, privacy and limit checks. Check [capture frequency evidence](roaming.md#capture-frequency-evidence) for contradictions and missing metadata. The [element 52 fixtures](../tests/lab-air.js) feed independently encoded VHT160 and HE160 replies through the reader and check both wired XAP3000GI replay profiles. They cover mixed lists, malformed frames and identity changes. Other fixtures include a cross-channel A→B→A return, repeated dialogs and an incomplete return. Keep this separate from Ethernet `pcap` counts.

For an authorized isolated trial, compare standard and 易展 models in wired AP mode separately. Record channel coverage and known gaps, client compatibility, security mode, band and whether the tested feature was advertised. Compare each action and response with the client log and observe target reassociation independently. Measure traffic interruption separately. Retain missing evidence as unknown and keep raw identifiers and captures private.

### E23 · Local firmware comparison

Use `node tools/lab.js image-check IMAGE REFERENCE.json < status.json`. The private reference is a JSON object with these fields.

| Field | Required value |
| --- | --- |
| model | Exact model string including edition |
| model_id | Positive integer product ID |
| hardware | Exact revision string such as `"2.0"` |
| bytes | Positive integer file size |
| sha256 | 64 hexadecimal digits from an independently trusted source |

The result contains only `sizeMatch`, `digestMatch` and `matchingDevices`. A size mismatch skips hashing. The inventory comparison requires a connected, adopted device, exact model, matching discovery and join revisions and a matching join product ID. Exit 0 means the file matched the supplied reference and exactly one inventory entry matched. Exit 2 indicates a mismatch or ambiguous count. Exit 1 indicates an input or processing error.

This comparison cannot authenticate the reference, inspect an image's internal target or verify vendor signatures, downgrade policy or recovery. Do not derive a trusted reference from the candidate file itself. Use the [manual update procedure](openwrt.md#manual-ap-firmware-updates). The command cannot transfer or install anything.

### E24 · IPTV traffic evidence

Run `node tools/lab.js pcap FILE` on complete Ethernet classic pcap files (up to 64 MiB each) from an isolated receiver and uplink. Include IGMP and multicast UDP. The earlier control-only capture filter omits this traffic. Compare idle, viewing and leave intervals separately.

The `multicast` summary separates untagged frames, one visible tag and stacked tags. It counts IPv4 IGMP queries, reports and leaves using [IGMP message layouts](https://www.rfc-editor.org/rfc/rfc3376.html#section-4) and UDP datagrams to IPv4 multicast destinations. It checks lengths without validating checksums or decoding stream content. VLAN IDs, addresses and packet bodies stay private. Other multicast services also count. Tag stripping, capture placement, IGMP snooping and fragmentation can change the observed counts. These counters cannot prove correct IPTV forwarding or port isolation.

## Wired roaming validation

Start with the [three-AP simulation](#multi-client-wired-roaming) to check the controller's handling of overlapping client decisions and moves. Record physical E41–E44 results separately.

### Check a candidate pair

Run `make -j1 test` for two-AP loopback, LuCI and sanitized snapshot checks. Run `make -j1 test-recovery` for missing slot acknowledgements, schedule boundaries and reconnects. Expect two radios on a single AP to need a peer. Mismatched SSIDs, VLANs or security must stay out of candidate groups. Check that a pending replacement removes a previous match and that only successful completion can restore it.

Run `node tests/view.js` for the selected-pair workflow. The synthetic inventory includes a source with two radios, more than one slot on a peer and two services with identical public labels. Check that the operator can choose a non-example peer only within the confirmed group. Change the order of APs, slots and groups. The same source and peer should remain selected. Change either session, lose confirmation while the tab is hidden or split the group. The choice must clear without substituting an example or returning automatically.

In a desktop and narrow LuCI view, check **Use as source → Compare**, **Change peer** and **All assignments** with both roles. Verify keyboard focus, paging and readable columns. With an administrator account select k, v and r separately. Check that each step and hardware result follows its own feature and an unrelated AP or WLAN cannot add warnings. A monitoring account can inspect all three without changing settings. Check for no AP action, extra status request or UCI change from the review.

On an authorized baseline, compare [Two-AP WLAN check](openwrt.md#two-ap-wlan-check) with the same poll's assignments. Select the source and peer under review. Check both physical APs, their bands and current BSSes privately. Record missing Join evidence, build conflicts, refusal risks and FT limitations separately from the actual client tests. For a shareable summary pipe status directly into `node tools/lab.js snapshot` and inspect `roamingPreflight` for anonymous AP numbers, slots and reasons. A missing or inconsistent comparison yields `null`. Never share raw status. Check that stale data, loss of a session or a closed schedule cannot keep advertising a previous pair. Record any missing observation as unknown.

### Check shared setting scope

Run `node tests/view.js` and `node tests/lab.js`. Use `make -j1 test` to check the same assessment against real controller status from the loopback simulation. Confirm that a WLAN mismatch drops the pair but keeps both assignments in scope. Pending and failed replacements must lose their previous confirmation.

In [Shared setting scope](openwrt.md#shared-setting-scope), choose a pair and review **Outside the pair**. Check another band on the source, a second WLAN on the peer and an unrelated AP without a matching assignment. Compare a known FT no-op with restricted security, a related build, a missing Join and conflicting flags. Change one preview option at a time. Read-only accounts should see all three checks. Filters must leave the pair unchanged. Refresh, disconnect a simulated AP and expire the snapshot. Confirm that old results disappear, searches and paging work on current data and no action, extra poll or settings edit occurs.

For an independently authorized baseline, compare the [offline reader](roaming.md#preview-shared-setting-scope) with the same private sample. Verify the physical APs, bands, active BSSes and effective settings separately if possible. Record missing evidence, including offline targets, as unknown. Never use a scope result to authorize delivery or pass E41–E44.

### Hardware evidence

These are [first stable release requirements](releases.md#first-stable-release). They remain untested until the corresponding Pipit configuration paths exist and an isolated hardware trial is explicitly authorized. Use E22 and M04 as baselines. Keep a wired management and rollback path. Run the candidate controller with two compatible wired APs on the same test WLAN. Test standard and 易展 editions in wired mode and scope the result to the exact pair. Establish a known baseline with the feature disabled, then change one setting at a time. Require independent evidence of the original configuration and effective BSS state on each AP before enabling changes. Check unrelated settings and security as well as the selected switch after change and restore. Treat a missing readback, drift, a rejoin or partial application as unresolved. Stop dependent tests and reconcile each AP under the authorized recovery plan.

[Check a candidate pair](#check-a-candidate-pair) before E41–E43. Confirm two physical APs, the current BSS on each band and a working common network with the intended client. A match covers configured assignments only. Record each AP's exact model, revision, firmware, current Join observations and independent hardware findings separately. Treat same-revision build inferences as unverified.

Use a suitable client and independent over-the-air or endpoint records showing the specific exchange on the relevant channels. Match the AP, client, direction, dialog token where present and trial interval privately. Separate retries and repeated tokens. Preserve failures and gaps. Protected or missing frames without independent endpoint evidence leave a case blocked. The [passive analyzer](roaming.md#passive-management-frame-analyzer) can assist with matching. Its aggregate counts alone cannot certify the target, client decision or service continuity.

1. **E41 · Neighbor Report.** Match the client's request and the serving AP's response by direction, BSSID and dialog token. [Compare request forms](#compare-neighbor-request-forms) where the client allows it. Independently confirm in private that an entry belongs to the **second physical AP**, has the correct current operating class and channel, and serves a compatible WLAN. [Recheck after an authorized peer change](#neighbor-reports-after-a-peer-change). A second radio on the first AP, a beacon measurement, a controller selection or simulation alone cannot pass E41.
2. **E42 · BTM.** Verify effective BSS settings and a capable client. Require an independently observed voluntary serving-AP request, its proposed second AP and a matched response. Record mode, timer, validity and candidate order privately. Compare with [the stock trace](roaming.md#how-a-wired-xap-initiates-btm) without assuming Pipit triggered a frame from its shape. For acceptance, compare the client-named target to the list, then verify successful reassociation on that target and measure traffic separately. Keep acceptance without an observed move distinct. For a separate explicit refusal trial, follow [the refusal checks](#btm-after-refusal).
3. **E43 · FT.** Verify that both APs share a mobility domain and the client negotiated a compatible FT suite. Match a successful FT authentication or over-the-DS exchange to a successful FT reassociation response on the target. Verify the client's target connection and test traffic independently. A quick reconnect, an advertised FT suite, MBO or ordinary reassociation cannot establish FT. Do not collect keys.
4. **E44 · Legacy fallback.** With a client lacking the feature, verify ordinary association and reconnection with the intended security and working traffic. Where a shared WLAN cannot safely serve both, document and verify a separate compatible WLAN or a per-WLAN opt-out. Keep any unsupported combination explicit. Never relax the original WLAN's security to obtain a pass.

Record these [checklist results](checklist.md#first-stable-release) as separate hardware cases in each applicable model report. Link both reports for mixed pairs. Keep raw captures, addresses, network names and client logs private. Restore the authorized baseline after the trial.

### Compare Neighbor Request forms

Use a named request as the control. On the same client and serving BSS, record an explicit zero-length SSID element and an omitted element in separate trials where supported. Verify the actual element form privately. [Compare requests with embedded measurements](#compare-embedded-measurement-requests) in separate trials. Mark forms the client cannot generate untested.

- Use [`neighborReport.byRequest`](roaming.md#reading-the-counters) to separate matched token-only replies, serving-only lists and alternatives for each form. Keep unmatched requests and missing observations distinct. A local event, empty selection or driver submission cannot establish a matched reply.
- For each alternative, [check the peer description](#check-the-peer-description-in-element-52) independently. An empty request can return a BSSID that belongs to another WLAN.
- On the [two reviewed XAP3000GI builds](roaming.md#omitted-and-empty-ssid-elements), compare any independently observed service event, driver callback, scan cache and response in order. Record cache age and Country element availability where known. A list above five, a missing reply or the SSID form alone cannot identify the dispatch path. Leave unseen steps unknown.

### Compare embedded Measurement Requests

E41 remains **untested**. Run [the synthetic comparisons](roaming.md#replay-measurement-requests-offline) first. In a separately authorized wired trial, use only ordinary client requests supported by the devices. Keep all frames, tokens, identifiers and location data private.

1. On the same serving BSS, compare a plain request with the same SSID form carrying Measurement Request elements (38). Keep omitted, zero-length and named controls separate. A standalone Beacon Measurement action is a different trial. Match each response to the original client, BSS and dialog. Mark missing or unsupported trials unknown.
2. For each matched response, check the [retained slots and space calculation](roaming.md#measurement-requests-inside-a-neighbor-request) privately. Compare the number, order and lengths of Measurement Reports (39) after bandwidth and preference in each element 52. `roam-air` counts additional subelements as `extra`. It cannot identify their types or distinguish these trials within one SSID group.
3. With independent evidence of the ordered eligible cache rows, check the last included and first omitted peer. Keep changes in cache membership, order or name filtering separate from a space stop. Without that evidence leave the cause unknown. A shorter list cannot establish peer loss.
4. Check the responder and location flags independently where observable. Compare a possible final serving entry with any cached serving row, another radio on the same unit and the second wired AP. A last or repeated serving BSSID alone cannot prove the append. Verify the second AP's current [peer description](#check-the-peer-description-in-element-52) and usability separately. Report only counts, comparisons and evidence gaps.

### Check the peer description in element 52

E41 remains **untested**. In an authorized wired trial, keep the frames and all identifying comparisons private. Use [matched entry counts](roaming.md#compare-matched-neighbor-report-entries) to flag differences by request form. The aggregate cannot assign fields to a particular peer.

1. For each supported request form, match the reply to the client, serving BSS and token. Identify the second physical AP's BSS independently at that time. Separate a missing observation, a matched reply without that peer and a matched reply listing it.
2. In each listed peer's element 52, compare the exact primary channel, operating class and PHY type against independent evidence of the peer's active channel, width, class convention and mode. Check the channel even when the class agrees. Record zero, stale, incompatible and unresolved fields separately.
3. Compare the BSSID Information bits with the peer's current capabilities where independently observable. On the [reviewed scan paths](roaming.md#how-the-scan-cache-describes-a-peer) the low three bits are fixed. Verify reachability, WLAN and security compatibility separately. A correct description alone cannot establish client usability.
4. Compare `subelements.entries`, `matches`, `allEntriesMatch` and `mixedReplies` within each request form. Inspect every entry privately, including mixed lists. The [reviewed scan writer](roaming.md#wide-bandwidth-and-candidate-preference) predicts length 21, wide bandwidth (6, length 3), then preference (3, length 1) with value zero throughout the list. For plain omitted or empty requests, distinguish a single zero from nonzero, absent, repeated, extra, misordered or wrongly sized fields. An overrun invalidates the frame and leaves the comparison unknown. Keep the named control and additional measurement cases separate.
5. Compare width and both centers against the primary, class and independent current peer evidence. Use `full160` and `paired160` to distinguish the two center layouts. Confirm VHT160, HE160 or 80+80 independently. A consistent layout can still be stale. In an authorized width change, keep the peer primary fixed and repeat the request before, after and following restoration. Record any old width or centers even when the primary still agrees. Leave unsupported trials untested.
6. If cache evidence is available, compare the resolved channel flags and stored centers, Country selector, cached PHY and capability inputs with the matched reply. Keep the prediction, observed response and usability check separate. Repeat [after an authorized peer change](#neighbor-reports-after-a-peer-change). Report only per-field outcomes, gaps and relative timing.

### Neighbor Reports across channels

E41 remains **untested**. In an authorized two-AP wired trial, use ordinary AP behavior and passive observations. Do not force a scan or enable a background mode for this comparison.

1. Record the exact builds, serving radio, home channel and second AP's independently verified radio, channel and WLAN. Compare a same-channel control with a peer on a different channel in the same band where authorized. Keep the serving BSS and client fixed. Distinguish the other physical AP from another radio on either unit.
2. Separate startup selection or reuse from the period with an associated client and continued service. Record relative times for any independently established [scan trigger](roaming.md#can-a-serving-radio-hear-a-peer-on-another-channel), effective list, actual visit and return. Record service gaps. A completion or 155/156 event cannot confirm which frequencies the serving radio visited.
3. Distinguish the peer transmitting from the serving radio receiving its beacon or probe response. A separate monitor seeing that frame, or another radio caching it, cannot confirm receipt on the serving radio. Where observable, establish when the serving radio actually inserted the entry.
4. For [completion and return](roaming.md#does-a-peer-survive-scan-completion), privately match the scan and requester. Record the completion reason, any home-channel event, independent evidence of the serving channel after the scan and continued client service separately. Startup may select a different channel. A local failure callback can occur before a target scan.
5. Compare insertion with the reply walk in database processing order where available. Check for later scans including failed starts, confirmed flush scope and effect, channel or mode changes, resets, intervening aging passes and reinsertion. A flush before a later link differs from one after the link. Mark overlaps, missing samples and order inferred only from independent logs unknown.
6. Repeat the [supported request forms](#compare-neighbor-request-forms) and match each reply independently. A peer still listed from startup cannot demonstrate in-service learning. Use the [peer change comparison](#neighbor-reports-after-a-peer-change) to distinguish an older listing from a new one. Require a current usable alternative on the second AP for E41.

### Neighbor Reports after a peer change

E41 remains **untested**. Use two independently Ethernet-managed APs. On the same serving BSS compare the [named inventory](roaming.md#how-a-peer-bss-reaches-the-selector) with separate omitted and explicit zero-length trials where supported. Record the dispatch path only when independently established.

1. Before a change, identify each BSSID's physical owner privately. Match a fresh reply and record the peer's position, current channel, operating class and WLAN compatibility. Where available, record independent evidence of the serving AP's peer record, interface binding and cached BSS channel separately.
2. Only within the authorized trial, change one peer condition at a time. After a channel change, establish the peer's new channel independently and repeat the request. Compare the exact channel even if the operating class is unchanged. After a WLAN withdrawal or rejoin, independently confirm which BSSes are still offered before checking for old, absent or replacement entries. Repeat after restoration.
3. Record relative times and coverage gaps. Separate a matched reply listing the old peer from a matched reply without it and from no matched reply. In the named inventory, a retained entry can take a slot even with a clear marker. Five earlier entries can hide a peer. Neither an absent entry nor a missing response establishes unbind, deletion or a timeout.
4. For the [XAP3000GI radio scan path](roaming.md#scan-cache-after-a-peer-change), record the serving radio's coverage of the peer's channel and privately compare any available evidence of reception, cache insertion, replacement and removal in order. Check for two names on one BSSID after a rename, or an inherited old name after a hidden update. Compare the resolved channel and Country information separately from the numeric frequency. Confirm the peer's active WLAN independently of both the listing and the reply.
5. Where observable, record the effective age limit, entry and name ages, exemption and any clock changes. Note any intervening cache read or flush. A listing can age or filter rows. Keep a confirmed cache loss separate from name filtering, space limits and missing observations. Never infer a new scan from a request or expiry from elapsed time alone.

### BTM after refusal

E42 remains **untested**. The [reviewed XAPs](roaming.md#what-ends-an-ac-request-after-refusal) can retry after refusal. On [AP1200GI V3](roaming.md#refusal-and-pending-work-on-ap1200gi) a refusal leaves the radio countdown intact. Keep steering disabled until a voluntary policy and safe recovery are established. Never provoke a disconnect.

1. In a separately authorized trial record the exact AP build, controller decision and effective policy on the serving band. Verify all applicable signal and rate removal controls are off independently of the requested settings. On AP1200GI V3 separately verify that serving-radio exclusion is disabled and that no earlier exclusion remains. Match each client response to the source request by endpoints and dialog token. Compare explicit refusal with acceptance and a separately observed reassociation to the listed target. A missing response is unresolved.
2. On the reviewed XAPs, record the order of local submission, queueing, refusal delivery, dispatch, finish and completed reset where observable. The local marker can change again. Include the finish cause and any subsequent steering work. Distinguish a pending entry removed before dispatch from a consumed timeout, a failed lookup or a failed handoff. Only a confirmed removal before dispatch can establish cancellation of that queued attempt. Keep timing gaps explicit.
3. On AP1200GI V3, distinguish delivery to the radio, sender return, WNM dispatch and eligible countdown visits for the same station. Check for a held visit, a missing list or a weak-client check. Do not assume a three-second window or infer cancellation from silence.
4. For [AP1200GI trigger settings](roaming.md#can-r5010-clear-the-trigger-masks), distinguish a fresh load from an edit. Record both prior masks, omission versus explicit clearing, saved membership, running masks, recipient eligibility and the actual 87 separately. Require independent current settings on **each** radio and serving BSS, including k and v and both removal switches. Stop dependent changes on missing readback or a partial apply. A saved form, Join flags and an acknowledgement cannot fill the gaps.
5. On this AP1200GI build check [measurement solicitation](roaming.md#when-can-ap1200gi-solicit-another-measurement) on each band with removal disabled. Record effective trigger settings, independent signal and rate checks, both holdoffs and the spacing, measurement and BTM counts where observable. Compare a retained selection before and after expiry. Distinguish queue eligibility, a submitted request, a matching Beacon Measurement Report and the AP processing it. Look for row collection clearing the list even without a fresh report. Record missing observations as unknown.
6. With independently verified zero masks on both bands, record when each request was admitted relative to the mask change and refusal. Separate periodic dispatch of earlier work from a [new local event](roaming.md#local-measurement-events-in-wired-fit-mode). Require an observed producer, event type, radio, BSS and handler entry for that attribution. Keep identifiers private. Distinguish 2.4 GHz activity returning and collection on either band from a direct request. For the latter, check the local state before dispatch, radio handoff, sender submission and matched air exchange independently. State 4 cannot establish delivery. Leave gaps unresolved and never inject an event.
7. Compare a report already in flight with a confirmed visit without a report. For a [fresh Beacon Measurement Report](roaming.md#can-r5010-keep-a-fresh-report-from-restarting-btm), record the serving radio's effective FIT and AP upload settings independently at the decision. Keep Join capabilities, 38 and 85 delivery, settings cached by the AP and actual radio copies separate. Mark unavailable readback unknown. Check the order of the old countdown visit, fresh report processing, retained selection, local submission or failed sender return and any reload. On the upload branch separate row collection, AC receipt of 88 and AP receipt of another 89. Require independent evidence before attributing a further BTM request to either path.
8. Compare [further requests](roaming.md#reading-the-counters) with link-layer retries and client queries. Never infer a timeout from a frame alone. After refusal, verify continued association and usable traffic on the source throughout the independently established policy window. A clear imminent-disassociation bit or disabled removal alone cannot establish a voluntary stop. Stop on further steering, forced removal, lost service or false success. An unknown window, incomplete coverage or silence leaves the result unverified. Neither the stock timer initializer nor the analyzer’s matching window defines the trial duration.

### FT after a WLAN rebuild

This part of E43 is **untested**. Run it only after independent readback and a safe recovery path exist and the isolated trial is authorized. Keep a second compatible wired AP available. Test each [reviewed XAP3000GI build](roaming.md#cached-ft-across-wlan-changes) separately. A stock R5010 comparison cannot certify Pipit.

1. With a suitable test client, establish the original security and FT baseline on both APs. Observe initial BSS creation and record the order of WLAN setup and any 87 privately. Distinguish an unchanged request, an absent request and a gap in observation.
2. On an unused lab BSS, keep the FT request fixed. Compare an identical refresh, a disable and re-enable, then a supported WPA2-PSK → PSK plus SAE → WPA2-PSK round trip. Change one variable per run. Check whether the local name changed and which setup groups and steering callbacks ran if observable. Never force a client off.
3. Distinguish an in-place reload from a confirmed driver object replacement. In a separate authorized run, check a staggered wired rejoin. After each step verify the active BSS identities privately. For each AP obtain a fresh beacon and a fresh probe response. Check the Mobility Domain and RSN elements together in each frame against independent post-change FT and AKM readback. Compare both ID octets separately from policy. Check the full selector list, including base suites, and the common FT subset. After the final radio group, distinguish a beacon request from a rebuild and a direct response from a retained, incrementally updated or replaced template. Record the band and independently check [generated versus supplied RSN](roaming.md#which-edits-refresh-the-rsn-element) for each frame. A later capture does not date the template. Keep missing paths unknown. Never substitute a [prediction](roaming.md#rsn-selectors-after-a-wlan-change) or a pre-change frame. Check for unintended changes to other BSSes. Stop on partial application or missing confirmation. An unchanged control cannot serve as recovery.
4. Once both APs again have compatible security, repeat the matched FT exchange, target reassociation and traffic check from E43. Verify legacy fallback separately under E44. Restore and independently confirm the authorized baseline on both APs. Keep missing observations unknown.

## P5 offline rehearsals

Run `node tools/lab.js simulate < input.json` on a host with Node.js. Each input describes one isolated trial. Use synthetic labels throughout. The tool consumes JSON only, prints counts and outcomes and has no network or device access. Time starts at zero. Supply nondecreasing integer `at` values in seconds, except for the millisecond bandwidth model. Time advances only when an event arrives. Use a final `tick` to test expiry. See [the executable fixtures](../tests/lab.js) for each input shape.

For example, this transfer should finish in `verified` with two blocks. Change the final version to test a boot into the previous version. Remove the rejoin to see the difference between completed transfer and verified inventory.

```json
{
  "kind": "firmware",
  "device": {"id":"spare","model":"Lab","revision":"1","version":"A"},
  "image": {"model":"Lab","revision":"1","version":"B"},
  "size": 1025,
  "events": [
    {"at":1,"op":"ack","index":0},
    {"at":2,"op":"interrupt"},
    {"at":3,"op":"resume","index":1},
    {"at":4,"op":"ack","index":1},
    {"at":5,"op":"rejoin","id":"spare","model":"Lab","revision":"1","version":"B"}
  ]
}
```

| Kind | Input and expected evidence |
| --- | --- |
| `firmware` | Generate up to 4 MiB of synthetic data in 1024-byte blocks. Exercise duplicate ACKs, gaps, three retries per block, cancellation, corruption, a 30-second progress deadline and a 300-second rejoin deadline. Digest equality checks simulator integrity only. For a real file use the separate image comparison tool. |
| `mesh` | Supply `root`, `child` and `parents` edges with `node` and `parent`. Discover an enrollee, explicitly select it with consent, then accept and observe a link. Events must match the node, parent and one-based attempt. Test loops, rejection, cancellation, a 60-second window, restart, wired fallback and unpair. |
| `roam`, `band`, `disconnect` | One single-link client per trace. Extend the roaming fixture with controller instance, generation, AP session and slot. Require consent and at least 120 seconds since the last action. An ACK alone stays pending. Check a newer mapped join at the selected AP and slot, or a matching departure for disconnect, within 15 seconds. These observations cannot establish causality. |
| `iptv` | Extend the IPTV plan with `order` listing logical ports in mask bit order from bit zero and `previous` listing corresponding VLANs (zero means off). Compare the simulated change and restoration. Supply an explicit mapping even when the printed port numbers appear sequential. |
| `radio` | Compare the desired `enabled` flag with `observed` for one radio index. For disable, require an alternate path and explicit exclusion of management and backhaul. Compare ACK with a fresh report on the correct index. |
| `limits` | Each WLAN slot has independent `up` and `down` limits in decimal kbit/s. Events specify slot, direction as `op`, milliseconds and bytes. Buckets start with one second of credit. Each packet passes in full or drops. Compare directions and slots separately. |

These thresholds, event names and transfer sizes are test assumptions. Do not use them as device defaults. For live observations use E31–E35 in the [checklist](checklist.md).

## Offline policy plans

Run `node tools/lab.js COMMAND < input.json` on the host. Use synthetic fixtures or keep real inputs private. The commands below do not contact any device. Read [tests/lab.js](../tests/lab.js) for complete examples and rejection cases.

### Roaming

`roam-plan` compares observations of one client. The candidate index is one-based. Supply the same security profile identifier for compatible services, never a password.

```json
{
  "dwellSeconds": 90,
  "current": {"ap":"02:00:00:00:00:11","ssid":"Lab","security":"lab-a","vlan":0,"online":true,"mapped":true,"age":2,"rssi":-78,"load":55},
  "candidates": [{"ap":"02:00:00:00:00:22","ssid":"Lab","security":"lab-a","vlan":0,"online":true,"mapped":true,"age":1,"rssi":-62,"load":35,"admitted":true}]
}
```

The simulation requires mapped, online observations younger than 15 seconds, a 60-second dwell and a current signal below −70 dBm. It considers another AP only for an admitted client with matching SSID, security and VLAN, load below 90%, signal at least −67 dBm and improvement at least 8 dB. Score is ten times RSSI minus load percentage. A gain of 50 points is required. These experimental defaults are for comparison only. Pipit does not yet collect synchronized neighbor samples or send steering commands.

### IPTV

`iptv-plan` checks a hypothetical one-based port map. Reserve the management and uplink ports, which can be the same, and optionally protect other ports. Each receiver uses a distinct port with one VLAN from 1 through 4094. Output shows group sizes in first-seen VLAN order and unused capacity. No switch programming or management VLAN changes occur.

```json
{"ports":5,"uplink":1,"management":1,"protectedPorts":[2],"receivers":[{"port":3,"vlan":12},{"port":4,"vlan":12}]}
```

### Configuration recovery

`reconcile-plan` takes arrays named `desired` and `observed` with slot, SSID, VLAN and numeric security code (1 or 4), plus a `managed` array of owned slot names. Use synthetic values or independent observations. Status networks describe the desired configuration and cannot serve as readback. Only set `complete` to true when absent slots are known to be empty. Unowned observed slots are conflicts. Simulate an interruption after `completed` successful commands. This comparison covers only the listed fields and cannot detect changed keys.

```json
{"desired":[{"slot":"radio1_wlan1","ssid":"Lab","vlan":0,"security":1}],"observed":[{"slot":"radio1_wlan1","ssid":"Old","vlan":0,"security":1}],"managed":["radio1_wlan1"],"complete":true,"completed":1}
```

For a second, independent observation after restart, supply `readback` with its own `complete` and `observed` fields. The returned `retry` plan uses this observation even if every simulated command was acknowledged. Incomplete readback leaves missing slots unknown. No operation is sent.

### AP replacement

`replace-plan` expects an object containing `from` and `to` (lowercase AP identities), `config` (standalone section array), `state` (private version 2 native.json) and `status` (private controller snapshot). Use a consistent snapshot with the adopted source offline and a distinct, pending destination of the same model and revision. Existing destination assignments or conflicting product IDs block the plan.

The default is a count-only preview. An explicit `replace-plan NEW_DIR` creates a new private directory containing config.json and native.json. A private `rollback/` subdirectory holds the original state and a discovery-only copy of the original configuration. The output contains secrets. Keep it outside the checkout. Compare both files before use and discard incomplete output after any error. No key files are copied. Controller discovery-only mode is enabled, the new AP starts in Probe, and old managed slots, addresses and live session data are excluded. Never overwrite a live state directory with these rehearsal files.

### Regression and hardware checks

Run `PIPIT_TEST_WINDOW=1 make -j1 test` to include a real UTC minute transition in both managed simulations. Allow up to 66 extra seconds per managed driver. The test does not change the system clock. Use E25–E30 in the [checklist](checklist.md) for physical evidence. Observe client connectivity separately from controller replies and preserve the initial configuration.

## P6 offline checks

Run `make -j1 test` with both loopback families available. The additional Probe pass uses UDP6 between the simulated AP and the controller. To exercise the managed driver over the same path use `PIPIT_TEST_IPV6=1 PIPIT_TEST_DRIVER=modern node tests/native.js build/pipit-ac`. These tests still require a local IPv4 address for the controller advertisement. The client proxy used to drive OpenSSL remains on local IPv4.

The managed fixtures separate WLAN intent, the most recent provisioning attempt and fresh type 84 reports. They check interrupted updates, absent reports, a zero client count, history retention, private file permissions and recovery after malformed storage. The Modern test also restores 1,024 samples across 32 simulated APs and checks rejection of an oversized checkpoint. Modern discovery tests include synthetic XAP1807 V1 and XAP3000GI 易展版 V2 model IDs and capacity fields. A synthetic report cannot establish driver compatibility.

### Persistence and concurrent sessions

Keep fault injection inside the disposable loopback fixture in `tests/native.js`. Run `make -j1 test` on a Linux host with IPv4 and IPv6 loopback. The second AP uses 127.0.0.2. The following errors are expected only at the indicated steps.

- On Linux the fixture uses `/dev/full` for an out-of-space write without filling the disk. Block replacement of the state file during adoption, profile and alias edits, driver changes and forgetting. Compare the inventory, assignment, alias, event stream, binding generations and file contents before and after each failure. The live session must receive no new commands. LuCI should offer a retry without showing the state path.
- Interrupt Legacy before the first assignment acknowledgement. Restart with the extra profile removed. On both managed drivers, simulate a successful removal reply while the slot checkpoint is unwritable. The session must end before the next command. Restart, rejoin and verify that the retained slot is retried and then cleared. This exercises process interruption and filesystem errors. It cannot establish flash durability under power loss.
- Adopt a second identity on the first address and check the original session's echo. Move the second discovery to IPv4 loopback and establish both sessions. For managed peers, move a synthetic station between them, replay a cached join and delay the old departure. Check a single binding after each move. Observe the same transitions under S01–S05 and E17 only when two isolated APs are available.
- Compare `capability_source` and `invalid_capabilities` in the sanitized snapshot. Discovery can supply an advisory preview. An ambiguous join or unknown feature flag cannot justify 160 MHz. Check that a valid replacement report restores eligibility.
- The init test stages a synthetic backup, restores it into a temporary root, and checks content and access modes with service startup disabled. This leaves installation, sysupgrade and actual rpcd permissions for router validation.

### Address rotation and session ownership

Run `make -j1 test-churn` in a disposable Linux environment with IPv4 and IPv6 loopback. The test binds ephemeral AP sockets only on loopback. It feeds synthetic discovery and encrypted datagrams directly to the controller packet handler. OpenSSL drives both ends and the fixture reads controller replies from loopback. This target shares the recovery executable and has its own 120-second execution limit.

- Restore three adopted boards with stale addresses. Reject an unsolicited ClientHello, ambiguous discovery including a pending board and an expired address.
- Rotate three boards over two IPv4 endpoints and one IPv6 endpoint for six rounds. Offer both families to one board, start a cookie challenge on the alternate route, then establish on the other family. Replay first flights on the original port, another port and the alternate route. Inject delayed encrypted data from the previous occupant of a reused endpoint.
- Confirm each WLAN, move one station among the three APs and inject delayed departures, unmapped joins and stale samples. Require one current binding and the expected session. Advance idle ages and require zero bindings after expiry. Check three inventory entries, one client record before the pressure phase, at most 40 recent events in status, at most 1,024 retained events and one session per board. These are structure counts.

The ordinary native tests separately replay a captured synthetic ClientHello against a running daemon and verify that the session and client generation survive. Status summaries expose `address_family` (4, 6 or null), `shared_address` for duplicate displayed IPs and a numeric `session` only while connected. Session numbers are local to one controller instance. A unique displayed address cannot rule out a second discovery hint. No raw addresses are exported by these fields.

### AP activity

Run E49 from a full checkout with `make -j1 test-activity`. Expect `AP activity passed` and the [retained memory cost](architecture.md#ap-activity). The in-memory controller uses synthetic UTC and steady seconds. The first AP reaches Run, stays online through one hour and disconnects and rejoins within the next. The other stays offline. Check timeout, missing ticks, Discovery only, restart, forgetting an AP, expiry of the oldest hour and journal rollover. No host clock changes or physical APs are needed.

`make -j1 test` also checks the socket, CLI, rpcd and lab reader. The LuCI fixture exercises **Access points → Details → Activity** in English and both Chinese translations with both roles. It checks the partial hour, all four labels, date boundaries, keyboard movement, matching either end of an AP move, pagination, returning to the previous filters, eviction and missing or late replies. Ordinary polling should make no activity requests.

Keep raw replies private. For an authorized local observation, pass the exact adopted AP identity in `AP`. Run the following where the CLI and host tools are available, or pipe the controller CLI output privately to a host with the lab kit.

```sh
pipit-ctl activity "$AP" | node tools/lab.js activity
```

The lab reader accepts one reply up to 8 KiB. Expect `completed` totals adding to 336 plus `partial` and `now`. It omits identifiers, timestamps and the series. Unsupported data yields `unsupported` and exit code 2.

For a separately authorized manual check, compare the controller session with [Activity](openwrt.md#ap-activity) across a UTC boundary. Pause browser polling and leave the WLAN idle. Resume and refresh. Compare any naturally observed session transition with the selected hour and its retained events. Check a narrow phone and desktop in light and dark themes, with keyboard focus visible and every state readable without color. Record unknown coverage separately. Do not disrupt the AP to generate an event.

### Shared event journal

`make -j1 test` exercises the [read API](architecture.md#event-journal) through the controller socket, CLI and rpcd helper. The Probe test alternates temporary blocks and removals, reads 16 pages, inserts record 1,025 and checks partial and complete eviction of unread rows. It checks repeated cursors, invalid arguments, a restart, default storage, the 40-entry status view and an unchanged association snapshot. Managed simulations compare decoded events, retries and policy changes with the journal. The ACL fixture checks the read permission separately from actions.

`node tests/view.js` exercises [LuCI Events](openwrt.md#event-history) with synthetic rpcd responses. The only moves and admission decisions sit on the oldest page. Tests check combined filters, both move directions in the AP filter, within-AP changes, localized or misleading titles, role boundaries and confirmation of a full download while filtered. They also cover overlapping rows, missing pages, a growing eviction gap, a restart with a late reply, polling expiry and the recent-only fallback.

To collect a **single page** of aggregate diagnostics on a trusted host, pipe the CLI output into the lab tool. The raw input contains private addresses. Keep it local. A LuCI export uses a different format.

```sh
pipit-ctl events 64 | node tools/lab.js journal
```

The summary includes page counts, selected transitions and gap indicators. It omits identifiers, timestamps, titles, raw codes and cursors. A page with `more` covers only part of the traversal. Do not total repeated pages or sum cumulative eviction counts. The lab tool's sanitized status snapshot includes only capacity, retained and evicted counts under `journal`, or null for unavailable data.

`make -j1 test-churn` alternates a client between two in-memory AP sessions until all retained rows contain both bindings. It prints the record size, ring size, fixed bookkeeping, serialized page length, string capacity and recent array length. It also checks that a stale departure, expiry and the end of display grace do not produce duplicate leaves.

An ARM64 musl build with OpenWrt GCC 14.3 under user-mode emulation measured the following sizes before the [AP activity](#ap-activity) change. Current builds add one 8-byte eviction timestamp per journal and include its value in each page. The record count, row layout and page limit stay the same. Allocator headers, stack space, sockets, the separate CLI or rpcd process and other controller data are excluded.

| Item | Bytes |
| --- | ---: |
| Record | 56 |
| 1,024 records allocated once | 57,344 |
| Ring pointer and sequence | 16 |
| One 64-move page at sequence 1,025, including newline | 20,448 |
| String capacity reserved for that page | 33,280 |
| Additional peak C++ allocation during page construction | 37,067 |

For the peak estimate, an isolated build counted live requested bytes in ordinary C++ allocations above the pre-read baseline while serializing the same row shapes and metadata. This includes the reserved output string. The daemon renders one row at a time, then queues one complete reply per page reader. Eight outstanding full pages can retain about 260 KiB of string capacity together. The wire cap is 33,280 bytes per page. Actual lengths depend on fields and sequence numbers. These are fixture measurements, not router RSS bounds.

On an authorized isolated host, check the following with a read-only LuCI account. Never publish the raw replies or downloads.

- **O04** Compare CLI and rpcd pages with Events. Filter the view, let new events arrive and verify that ordinary polling leaves the page in place. Confirm a private download and compare its count and sequence bounds with the original unfiltered snapshot. Check the new arrivals after refreshing. Across a planned restart, verify that an old cursor and an open confirmation cannot export the new session.
- **E17** Compare the association watch and current bindings with movement history. Check both endpoints and the previous slot after a band change and after a move between wired APs. A delayed departure must leave the new binding intact.
- **E19** Open client events and filter by admission. Compare reasons with the controller reply. Record any observed client authentication and connection outcome independently.

### Client and reader pressure

The final rotation of `make -j1 test-churn` also runs the following bounded workload. Client events enter the production station handler directly. The histories use synthesized radio rates and the local readers use Unix socket pairs with small send buffers. The fixture does not transmit thousands of radio reports.

- Hold one confirmed association. Fill the other 4,095 rows with samples. Check that an extra sample cannot displace anyone. Mark one row departed, run 64 join and departure pairs, then keep a second association. Check the original generation, two bindings, the watch sequence and the event bound.
- Pause a watch, drain part of its queue, verify the remaining bytes and force a disconnect with an oversized synthetic record. Hold an incomplete request and a backpressured status reply. Read associations concurrently, drain and parse the complete status and count all 4,096 rows. The ordinary daemon tests also split one request around two independent readers.
- Call the history recorder 256 times, checking after each update for a premature checkpoint. Advance the checkpoint age, then compare file identities across a duplicate, an unrelated removal and an actual removal. This checks replacement behavior on a local filesystem with hard links. It cannot measure flash wear, CPU headroom, RPC transport limits or how many real stations a router supports.

### Metric-rich status measurements

Run `make -j1 test-metrics` on Linux with procfs. Manual CI runs it alongside the churn and recovery fixtures. Each scale starts a fresh process with a 90-second timeout and 5-second kill grace. Run this on a development host. Parsing the response for verification also consumes memory.

The fixture establishes in-memory DTLS sessions and marks configuration confirmed. Each AP has 64 synthetic joins, aliases, an escaped SSID, type 82 station metrics and type 77 IPv4 and IPv6 observations. It exercises the production report decoder, ownership logic and Unix control handler. It omits AP provisioning, UDP delivery, rpcd and browser rendering. The timer includes request processing through queuing the serialized line. The fixture samples process RSS and high-water marks before draining the reply through a socket with a requested 4 KiB send buffer. It then parses and checks every row. A separate churn check compares the two status representations, excluding changing ages.

One paired run used the same fixture and ARM64 musl toolchain with `-Os` under QEMU, first against de02030 and then with incremental station serialization. Each timing is a single observation. The Linux process counters include emulator overhead. HWM growth means the increase in peak resident KiB during request processing, before reader verification.

| Stations | APs | Reply bytes after | HWM growth before → after (KiB) | Request time before → after (ms) |
| ---: | ---: | ---: | ---: | ---: |
| 128 | 2 | 71,443 | 556 → 172 | 260 → 184 |
| 1,024 | 16 | 542,081 | 4,724 → 1,144 | 1,423 → 1,038 |
| 4,096 | 64 | 2,169,281 | 19,068 → 2,244 | 6,198 → 4,779 |

At the largest scale, process RSS with the fixture loaded was 44,484 KiB before and 44,468 KiB after. The respective high-water marks after building the reply were 63,552 and 46,712 KiB. Timestamps and ages can change encoded lengths slightly. Use repeated native measurements for capacity planning. The 4,096-row table bound does not guarantee successful delivery through the 4 MiB local response cap or downstream RPC limits.

### AP echoes during concurrent polling

Run `make -j1 test-poll` in the same isolated Linux environment as the daemon simulations. The optional target runs a Modern AP against the packaged protocol path with a 160-second timeout and five-second kill grace. Manual CI uses the packaged static executable. Use `make -j1 test-churn` for deterministic checks of shared buffers, independent disconnects, action ordering and freshness across polls.

After the DTLS handshake and provisioning, the fixture keeps one confirmed client and submits 128 additional type 82 samples in eight reports. It runs six rounds without readers, then six with four preconnected Unix status requests per round. Each round sends eight encrypted CAPWAP echoes at a requested spacing of eight milliseconds. The fixture checks response type and sequence, session, binding generation and the metric rows in every status reply. Timing starts at the loopback proxy when it forwards the outbound DTLS datagram and ends when the response arrives at the UDP socket. Status time includes stream delivery to Node.js. The test asserts correctness and completion, with no host-dependent latency threshold.

One paired run under ARM64 QEMU on a single-core host used the same fixture against b2e66b7 and the updated controller. Times below are median / p95 / maximum in milliseconds, with 48 echo samples per condition and 24 status replies per build.

| Measurement | Before | After |
| --- | --- | --- |
| Echo without readers | 0.7 / 24.0 / 83.9 | 0.6 / 1.3 / 3.2 |
| Echo with four readers | 411.3 / 596.9 / 619.2 | 80.0 / 257.2 / 274.8 |
| Four concurrent status readers | 351.2 / 535.6 / 657.3 | 185.6 / 356.7 / 356.8 |

The proxy, scheduler and emulator contribute to these times. Even idle tails varied. Requests arriving in different poll cycles still require separate builds. This exercise cannot predict sustained router throughput, RPC latency or real AP retransmission behavior.

### Midnight admission and profile edits

Run `make -j1 test-recovery` for E19 and E26. Both Legacy and Modern cases inject UTC values into the production controller without changing the machine clock. The fixture leaves the retransmission timer on its normal monotonic clock. It advances UTC directly, without sleeping through a minute.

- Assign a Sunday 22:00–00:01 profile that requests the base WLAN's slot. Confirm relocation to radio 1 slot 2. Admit one of two stations in a single type 2 event, move that station to slot 1 and retry the original event at Monday 00:00. The slot and generation must survive.
- Swap to a profile with the same WLAN and opposite allowlist. Reload the first allowlist. Check each response code in order, a newly allowed client, a late approval after a newer join, and no rekey for policy-only changes.
- Hold a pending LED command across 00:01. Accept an admission edit, reject a conflicting WLAN edit and verify refusal at the exclusive closing time. Acknowledge the LED and assign a profile (Legacy) or reload a replacement SSID (Modern) before the next timer tick. Require one deletion of slot 2, the Modern type 118 update where applicable, no stale replacement and no change to slots 1 or 4.
- Default managed loopback tests also retry an extended type 138 request after moving and toggling a temporary block. Compare the response, generation and slot. Hardware validation still needs independent observations of AP refusal behavior, client reachability and actual SSID availability.

### Simultaneous schedule recovery

Run `make -j1 test-recovery` for the four-peer case. A single controller tick handles two Legacy and two Modern sessions. The fixture advances UTC across a one-minute Monday window, with a separate monotonic input for deferral. It uses in-memory DTLS peers and synthetic ACKs. The clock jump models a boundary, without waiting a minute or changing host time.

| Peer | Opening and closing | Required outcome |
| --- | --- | --- |
| Modern A | Opens both WLANs, confirms the first removal and rejects the second | The saved record and next full apply retain only the outstanding removal |
| Legacy B | LED action occupies the entire window | The missed opening expires and the base client keeps its generation |
| Modern C | Acknowledges one add and rejects the next after closing | Preview and immediate recovery remove both potentially installed slots |
| Legacy D | Receives both adds but loses the second ACK and exhausts retries | The uncertain slot remains eligible for removal on recovery |

Check **Outside schedule**, desired slot presence, prior command results and recovery separately. A confirmed set can coincide with a desired deletion. The fixture compares socket and in-process plans, rejects an early reapply while busy, reloads the saved inventory into a fresh controller and completes the queues out of order. It also checks a second opening and a country edit just before the closing tick. The simulated fourth slot stays unmanaged. Type 118 SSIDs are decoded before comparison with the individual WLAN frames.

For authorized E04 and E26 hardware work, compare per-AP `scheduled_off`, `schedule_deferred`, `reconciliation` and `recovery` in sanitized snapshots with independent scans and client connectivity. Record any sampling gaps. Do not infer RF state from acknowledgements or induce failures on a live network.

### Staggered rejoins

The same `make -j1 test-recovery` run discards the controller without a final save. At Monday 00:01 UTC two APs acknowledge removal of the overnight WLAN. The Modern AP misses the next add and the Legacy AP installs it without replying. Another Modern AP is busy with an LED command and another Legacy AP is offline. Each inventory retains a distinct unmanaged fourth slot.

The temporary WLAN expires at 00:02 UTC during downtime. A new controller reads the saved state and starts four sessions one simulated second apart. The first pair must remove only the uncertain temporary slot. The other pair must remove only the overnight slot. Queues finish in a different order. Each AP must retain its base WLAN and unmanaged slot. A second restart changes the join order and must issue no deletes. Both passes require an empty association snapshot until fresh station evidence arrives.

The fixture enters at the in-memory DTLS session and control handler. It skips address discovery and models successful deletes even for absent slots. A real AP may reject that operation. Type 118 checks the managed service list only. For an authorized isolated restart, record rediscovery, delete results, independent scans of managed and unmanaged services, and the first fresh client binding. Avoid inducing packet loss on hardware.

### Control message type dispatch

The [stock cold-start report](reports/tl-xap1800gi-poe.md) documents plaintext discovery and encrypted join traffic. The following inbound control types describe the repository fixtures and implemented handlers. The capture cannot establish which types occur inside the encrypted records.

| Path | Full control type | Expected effect |
| --- | --- | --- |
| Plaintext discovery | 1 | Learn the AP and reply only when eligible |
| Join, configuration, state change | 3, 5, 11 | Advance the phase and reply |
| Event, echo | 9, 13 | Process the appropriate reports. Only an event starts the run phase |
| Reset response | 18 | Clear pending work and invalidate active bindings |
| Configuration and WLAN responses | 8, `0x0033dd02` | Match a sent command of the correct class and sequence |

Run `make -j1 test-churn` for bounded loopback discovery and DTLS checks with Legacy, Modern and Probe. Before the fix, an unrelated type sharing the final byte could create or overwrite an AP, change onboarding state, process reports or reset a session. Compare each negative case with its valid control. Managed sessions also hold an LED command and a client binding through the unrelated reset. This checks application dispatch. DTLS transport activity is tracked separately.

The default `make -j1 test` includes discovery and managed reset regressions on the daemon. The offline parser already checks complete discovery types 1 and 2. Synthetic captures in both byte orders verify that WLAN types `0x0033dd01` and `0x0033dd02` are excluded from discovery counts. On authorized hardware, observe normal discovery, join and client service only. Keep negative packet tests on loopback.

### Fragmented reports after reconnect

Run `make -j1 test-churn` for Legacy and Modern. Leave the first part of a station report in the old session, expire it and rejoin on the same AP socket. The new report has a different sequence and MAC but reuses the fragment ID. Send its tail twice before its head. Expect silence and no clients until the new head arrives, then one reply and one binding. Repeat the full report with a duplicate head and check for a cached reply without an ownership change.

The fixture advances the assembly deadline without sleeping to check cleanup on arrival and on tick. It also checks conflicting overlap, inconsistent final lengths and clean retransmission after a conflict. Before the fix, pieces with different fourth header bytes produced a reply and contradictory last-fragment markers could survive together. The assembler now ignores only the two fragmentation flags when comparing the four header bytes. A non-final piece must end strictly before the final length. The default `make -j1 test` checks that a mixed-header report gets no reply ahead of a valid retry.

A new session starts with an empty assembly. Within a live session, two reports that reuse an ID before expiry and supply compatible, disjoint pieces can be indistinguishable from one report. Pipit keeps one incomplete report per session. Changing the ID replaces it. On authorized hardware, check that a normal reconnect restores client visibility and service. Keep conflicting fragment tests on loopback.

### Delayed WLAN replies after reconnect

Run `make -j1 test-churn` for four loopback cases. Seed two managed slots and request deletion of the second. For each driver, hold back either success or rejection from the synthetic AP. Expire the session using its idle timestamp, rediscover on the same socket and complete a new DTLS handshake. Require a new session epoch and byte-identical CAPWAP results for the outstanding deletes, including their command numbers.

Deliver separate, unchanged datagrams from the retired peer before and after a retry triggered by aging the send timestamp. Check for a quiet socket, unchanged idle timestamp, queue, retry count and saved slots. Only the current peer's success should release the slot. Complete the remaining commands, report a client on the retained slot and deliver one more retired reply. Check that the client binding and association sequence remain stable.

This covers records produced by the previous DTLS session. The [live-session case](#wlan-acknowledgements-and-sequence-reuse) explains why an AP sending identical result bytes in a current record is different. On authorized hardware, observe ordinary reconnects and confirm provisioning and service with a fresh client. Keep delayed datagrams in simulation.

### WLAN acknowledgements and sequence reuse

Run `make -j1 test-recovery` for the Legacy and Modern live-session cases. Reject a WLAN delete at sequence 255, then restore that slot with a new SSID. The allocator assigns numbers to the entire queue. Legacy starts the next queue at zero. Modern reserves zero for the skipped type 118 update and starts the next queue at one.

Duplicate the rejection and inject a delayed success for the old number before and during replacement, on retransmission and after a fresh client join. Check queue contents, retry progress, saved ownership and the new binding. The retransmission advances the fixture's send timestamp into the past and must preserve the frame. The normal loopback suite also sends a response with the current sequence and a different high byte of the control message type. Before the fix the Legacy simulation falsely confirmed the delete. Both drivers must keep it pending with unchanged storage until the matching reply arrives.

**Actual reuse has a limit.** Advance the allocator with at most 256 acknowledged LED commands on the in-memory session. A later WLAN set at 255 can receive exactly the same CAPWAP result bytes as the original delete at 255, for both success and rejection. These replies carry no slot, SSID or command generation. The fixture compares their bytes and completes the new command normally. It does not replay encrypted DTLS records. If an AP sends an indistinguishable old result again in a fresh record, the controller cannot tell which command it answers. No rejection code is interpreted as proof of absence.

For an authorized isolated test, record the command order, result and actual SSID and client service after reconfiguration. Avoid inducing stale replies or forcing sequence wrap on hardware.

### Rejected deletes for absent WLANs

Run `make -j1 test-recovery` for Legacy and Modern. The fixture confirms a base WLAN and interrupts provisioning before two additional WLANs reach the simulated AP. The controller has already saved both slots. With both WLANs removed from the desired configuration, the first recovery delete fails. Reapply confirms that delete and fails on the second. On restart only the second delete remains. Another rejection stops the queue until reload and a successful reply. The fixture checks the failure step, skipped work, empty active bindings, retained unmanaged service and final saved ownership.

The synthetic responses 3, 4294967294 and 4294967295 test result handling. None is an established missing-WLAN code. The default Modern loopback test also checks that an explicit 4294967294 is reported as a failure. Run `PIPIT_TEST_TIMEOUT=1 make -j1 test` to compare genuine retry exhaustion. If a removal fails during an authorized isolated test, record the sanitized result and independently verify service. Avoid inducing failures or assuming the WLAN is absent.

### Multi-AP reload rollback

Run `make -j1 test-churn` in the isolated loopback environment above. Both APs start with a base WLAN and a different assigned profile. Synthetic station joins establish two live bindings. The candidate configuration removes both profiles, moves A's service from slot two to three and B's from three to two, and enables history persistence. The test swaps Legacy and Modern roles and calls the production reload handler directly.

- Block the temporary state file with a directory. Where available, also direct the temporary write to `/dev/full` to fail at flush without consuming storage. Check unchanged file bytes, profiles, managed slots, effective networks, history mode and client generations. After a timer tick both queues and loopback sockets must remain empty and command sequence numbers must be unchanged.
- Retry with storage restored. Before the first send, check both saved reservations, removed profiles and invalidated bindings. Complete B first and verify A still owns its pending removal. Finish A, compare both inventories including unmanaged fourth slots and repeat the same reload. Expect no new commands.

This checks controller rollback before publication. APs acknowledge commands independently after a successful save. For authorized hardware observations use a normal reload, compare each AP's preview and client connectivity, and verify actual service after both queues finish. Keep all storage fault injection in the disposable test directory.

### Restart before the first send

The same `make -j1 test-churn` fixture starts a separate successful reload with both driver orders. It reads the shared file, checks the removed profiles and all three managed slots per AP, and inspects both queues without ticking either session. Neither command has a send timestamp and both loopback sockets must be quiet. Discard the controller without a shutdown save. The file must remain byte-identical and the AP inventories must still contain the old services.

Reconstruct the controller with the committed configuration and that file. AP A completes fresh discovery, DTLS and provisioning while B is offline. Inspect the shared file again. Only A's retired slot may be released. B must retain its original inventory and all pending slots in memory and on disk. Rejoin B, verify the two full recovery queues and compare the final inventories including the base and unmanaged WLANs. No prior client may reappear. Repeating the committed reload and ticking the controller must leave both queues and sockets quiet.

This models loss of the controller instance after a completed write. It assumes the external configuration survives and does not test filesystem durability during power loss. The fixture checks modeled AP inventories and the managed Modern service list. For an authorized isolated restart, compare per-AP discovery, fresh bindings and independent scans of related and unrelated WLANs. Avoid forcing power loss.

### Configuration changes during downtime

The `make -j1 test-churn` fixture also starts from a copy of the same pre-send state file and untouched AP inventories. Supply a third configuration before reconstructing the controller. A keeps its reserved third slot under a new SSID. B drops the never-sent second slot and retires its original third slot. Repeat with Legacy and Modern in both roles.

1. Check the offline previews and ordered queues against the new targets. Compare individual WLAN SSIDs and independently decode the Modern type 118 service list, including the queued tail skipped on rejection.
2. Rejoin B first. Reject its second-slot delete with synthetic code 3. Both pending removals must remain saved. Allow A to finish while B is failed. No old client binding may return.
3. Supply fresh evidence that a former B client joined A's renamed WLAN. Reapply B and confirm each removal. Check that only the acknowledged slot is released and the new client generation survives. Compare base and unmanaged services in both inventories. Repeat the latest reload and check both sockets and queues for activity.

The rejection is generic. No missing-slot meaning is assumed. Eventual success is a simulated reply. This checks controller command construction and handling, including frames that were queued but never sent. A physical test would still need independent scans of unmanaged services and actual client connectivity. During an authorized isolated rejoin, compare previews with observed WLANs and record any naturally occurring rejection before retrying.

### Cross-AP persistence isolation

Run `make -j1 test-churn` on isolated Linux loopback. The bounded test runs twice with Legacy and Modern swapping roles. It uses the production discovery, adoption and profile assignment paths. The failing delete ACK enters through encrypted packet dispatch. The fixture models the two AP inventories separately and feeds ordinary command results to the controller's control handler.

1. AP A removes slots two and three. Save the first confirmation and block the second state write with a temporary directory. Check that A disconnects, its client disappears and B's client generation stays unchanged.
2. Restore writes and assign B an office WLAN on slot three. Read both records directly from the shared file before acknowledging B's new queue. A must retain only slot three for removal alongside its base slot. B must own slot three as a desired service.
3. Discard the controller without a shutdown save. Rejoin B first and observe a fresh client on slot three. Reject A's pending removal, then accept it on reapply. Verify that only A's slot list changes on disk and B keeps its binding and configuration. Neither AP may target the unmanaged fourth slot.

The inventory check covers individual WLAN commands and the managed list in Modern type 118. It cannot establish firmware behavior for unmanaged services. For authorized hardware observations, compare per-AP previews, sanitized client ownership and independent scans across a restart. Keep the shared state file private and never obstruct live storage.

### Failed deletion checkpoint

Run `make -j1 test` for the Legacy and Modern loopback cases. The simulated AP applies a guest add without returning the ACK. After rejoin it deletes that guest WLAN and acknowledges removal while a temporary directory blocks the controller's state write. The session must close before the next command. Check for unchanged state bytes, no active associations and one unsaved deletion event for the affected slot.

After restarting the daemon and rediscovering the AP, reject the replayed delete and the manual reapply. Both must stop at that slot with no active bindings and no change to the state file. Restart again and accept the removal. Check that the base WLAN is restored and the saved slot list contains only that WLAN. The simulated AP accepts the final redundant delete by design. This does not establish stock firmware behavior or the effect of Modern type 118 on unmanaged services.

For an incident on authorized hardware, record `recent_unsaved_deletes` from a sanitized snapshot **before** restarting. Compare the next preview, response code and independent service observations. Never fill storage or block writes on a live router to reproduce the fault.

### Queue interruption matrix

Run `make -j1 test-recovery` on Linux with the controller build dependencies and `timeout`. The [sanitizer job](#native-sanitizers) runs recovery and churn on each push and pull request. Manual runs also exercise both on the two Linux build architectures without instrumentation. Execution is limited to 120 seconds after compilation. The target creates a disposable state directory. For cross builds use the same compiler, flags and `RUNNER` as the native simulation.

The fixture uses the production controller, configuration merge, DTLS session, provisioning queue, acknowledgement parser, retry logic and state serializer. It inspects outgoing commands before encryption, injects synthetic control replies and discards datagrams without opening a network socket. The controller is reconstructed from its saved file without a shutdown save. The separate native test covers process termination and UDP loopback.

| Driver | Ordered commands | Cases |
| --- | --- | ---: |
| Legacy | Delete for replacement, delete retired slot, set replacement, add new slot, LED | 25 |
| Modern | Two country settings, both deletes, both sets, type 118 wireless settings, LED | 40 |

At each step simulate non-delivery, delivery with a lost reply, a successful acknowledgement, rejection and retry exhaustion. Replay acknowledgements to check that duplicates cannot advance the queue. Verify that the replacement slot remains owned, only an acknowledged terminal delete retires the old slot and the unowned fourth slot receives no command. Check the two rejoins and a same-session reapply against the expected WLAN inventory. Decode the compressed service list separately. A failure identifies the step and fault.

The AP model treats setting an existing slot and deleting an absent slot as idempotent. A real AP may reject either operation. Absence of an explicit command for the fourth slot cannot prove that a device preserves it when applying a full wireless configuration. For E04 and R01–R03, record independent scans, readback and any rejected retries on authorized hardware.

The schedule fixture drives UTC minute values directly. It covers a busy Sunday opening, rollover into Monday, the exclusive 06:00 end, forward and backward jumps, admission on both bands and a deferred opening whose window expires. It leaves the host clock unchanged.

### Multi-client wired roaming

Run `make -j1 test-roaming` from a [full Linux checkout](build.md#native-linux). It also runs in `make -j1 test` and both Linux CI jobs. The fixture uses in-memory sessions, a fresh temporary directory and a 60-second execution limit. It requires no APs, packet captures or live sender.

The fixture first connects each simulated AP to the controller using a normal OpenSSL peer. If the in-memory DTLS handshake fails before station simulation, check the controller build with `build/pipit-ac --check-dtls`. Both the offered and negotiated versions in this self-test should be DTLS 1.0 (`DTLSv1.0` offered, `DTLSv1` negotiated). The default controller mode pins DTLS 1.0. A successful self-test does not establish compatibility with a physical AP.

[The script](../tests/roaming.js) supplies seven clients on three Ethernet FIT APs. A and C use the standard TL-XAP3000GI-PoE V1.0 1.0.13 Build 20211209 Rel.59759 profile. B uses 易展 V2.0 1.0.3 Build 20230209 Rel.37843. The [native fixture](../tests/roaming.hpp) completes the Modern provisioning queues and checks one confirmed WLAN group across three different slots. The profiles supply exact build metadata. AP Join flags, effective radio settings and client capabilities have no physical confirmation.

Times are logical seconds. Serving signals enter through station reports. Neighbor signals, channel hints, load percentages, capacity limits, admission and client responses are invented. The [signal](#roaming) and [balancing](#multi-ap-balancing) rules are local test policy, never observed R5010 defaults.

| Time | Input and expected result | Clients on A / B / C |
| --- | --- | --- |
| 0–122 | Seven joins. High load on C blocks the first proposal. A late sample is too old. Fresh estimates with lower load allow a proposal from A to C. | 3 / 2 / 2 |
| 123–127 | Four overlapping synthetic BTM requests receive separate answers. Three clients accept and one explicitly refuses. A report for an unassigned slot on B cannot displace the current owner. | 3 / 2 / 2 |
| 128 | A separate target report confirms A to C. Peak occupancy falls from 75% to 60%. | 2 / 2 / 3 |
| 129–131 | Another confirms B to A. A different client now qualifies for A to B. A delayed departure and stale signal from the first source leave the proposal and all bindings intact. | 3 / 1 / 3 |
| 132–134 | A legacy client independently joins B from C. The proposal for A to B disappears. Late reports from the old owners change nothing. | 3 / 2 / 2 |

Expect **three confirmed moves**. Two accepting clients join their proposed targets. The refusing client and the remaining accepting client stay on their sources. Only station reports enter the controller. The fixture checks one binding per client, generations, signals, old and new slots, AP counts, watch notifications and journal order after each batch. Each new plan reads the current counts, never projected occupancy.

The [BTM rehearsal](roaming.md#what-ends-an-ac-request-after-refusal) keeps a separate pending callback per client. The scenario stops short of timeout processing. A pending request can still retry on these builds. No air exchange, voluntary stop, continued traffic, FT or client compatibility is established. For M04 and E42 on authorized hardware, compare actual target association and source service independently with the response for each client.

### Multi-AP balancing

Run `node tools/lab.js balance-plan < trial.json`. Use one service and one participating radio per AP. The `radios` array contains AP address, current client count, capacity and load percentage. Each client extends the roaming fixture with a distinct synthetic client address, single-link confirmation and seconds since the last action. Candidate RSSI must come from separate evidence. Both planners skip repeated destination addresses within one observation window. Ties use stable device identifiers internally and results still refer to input positions. For repeated trials track each client's cooldown separately and change occupancy only after a confirmed association change. No real AP is contacted.

```json
{
  "budget": 1,
  "radios": [
    {"ap":"02:00:00:00:00:01","clients":9,"limit":10,"load":82},
    {"ap":"02:00:00:00:00:02","clients":3,"limit":10,"load":25}
  ],
  "clients": [{
    "client":"02:00:00:00:00:03","singleLink":true,"sinceAction":180,"dwellSeconds":90,
    "current":{"ap":"02:00:00:00:00:01","ssid":"Lab","vlan":0,"security":"psk","age":2,"online":true,"mapped":true,"rssi":-60},
    "candidates":[{"ap":"02:00:00:00:00:02","ssid":"Lab","vlan":0,"security":"psk","age":3,"online":true,"mapped":true,"admitted":true,"rssi":-62}]
  }]
}
```

Expect peak slot occupancy to fall from 90% to 80% with client 1 moving to candidate 1. Indices are one-based. Change the candidate VLAN or make the report 15 seconds old and expect no moves. The planner recomputes occupancy after each reservation and caps the batch at `budget` (default 3). It requires at least 75% occupancy at the source, a 20 percentage point gap, destination load below 80%, at most 80% occupancy after the move, a signal of at least −67 dBm and at most 3 dB loss. It also checks service compatibility, dwell and cooldown. These are simulation assumptions. Compare the decisions with E22 and E40 before drawing conclusions about a network.
