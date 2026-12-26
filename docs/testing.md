# Testing Pipit

| What you want to do | Where to start |
| --- | --- |
| Check the tools without hardware | From the root, run `node tests/lab.js` with Node.js 22 or 24. No npm install needed. |
| Simulate the controller | In a full Linux checkout, follow [Build and test](build.md#native-linux) and run `make -j1 test`. |
| Test a spare AP | Review [known devices](compatibility.md#access-points), then start with [wiring](#wiring-and-preparation) and [checklist](checklist.md) cases H01–H04 and D01–D02. |
| Diagnose a failed join | Check the package, then compare the [DTLS diagnostics](#diagnose-a-dtls-join) with the watcher. |
| Analyze a saved capture | Run `node tools/lab.js pcap "$PCAP"` locally. See [capture requirements](#optional-packet-evidence). |
| Share results | Read the [fictional example](reports/example.md) or the [stock AP observations](reports/tl-xap1800gi-poe.md), then [submit a run](#submit-a-run). |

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

**Temporary debugging feature.** The `--check-dtls` command and detailed handshake diagnostics may change or be removed after hardware compatibility testing. Keep production startup and monitoring independent of them.

On the controller run `pipit-ac --check-dtls` before starting the service. This standalone test creates an in-memory identity and performs a DTLS 1.2 handshake with a local client that trusts that temporary certificate. It opens no sockets, changes no configuration and does not inspect saved controller keys. Exit 0 and `state: established` confirm that this executable can complete the test. A nonzero exit means the local check failed. Record the reported category or setup error. Check package and library compatibility before attempting adoption.

In LuCI open **Access points → Details** for a read-only snapshot or **Manage → Diagnostics** for the same information. Reopen the dialog for a fresh snapshot. For a timeline use the watcher above. Inspect the current attempt separately from the numbered last failure. For example, three attempts, two failures and an established current session indicate recovery. The next step is to confirm CAPWAP phase `run` and Probe result `observing`.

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

For E14 use a wired management path. Begin with a fixed permitted channel and 20 MHz. Record the actual mode and width with an independent receiver. Check the channel comparison only after a fresh AP report. For a 160 MHz trial, verify the join report and all applicable channel restrictions first. Confirm that an AP without reported support cannot receive this configuration. A change in RSSI alone cannot establish output power.

For E15 leave the management device and a control client off the list. Use the actual association MAC of a separate test client. Reconnect it manually after applying the rule. Compare the client result with the session counter and sanitized associations. Check recovery after removing the rule. Skip multi-link operation.

For E16 the Modern simulation rejects type 118 after acknowledging a second-band slot. Use that simulation when physical failure evidence is absent. Avoid inducing a failure on a live AP. A reapply may interrupt service.

For E17 start [the local stream](architecture.md#association-stream) before joining. Keep the stream private. Compare actual AP and band changes with Clients and the one-shot associations output. Check that reapplying a profile revokes the old generation, then reconnect the observer. The sanitized collector reports move counts and slot labels. It does not record raw stream events.

For E18 use a short, authorized, single-client trial with visibility of both directions of RADIUS authentication and client DHCP on the same capture clock. Keep the original file private. Run `node tools/lab.js pcap FILE` locally. The admission section counts IPv4 UDP 1812 requests, accepts, rejects and challenges. It parses the [RADIUS header](https://www.rfc-editor.org/rfc/rfc2865.html#section-3) and checks [station identifiers](https://www.rfc-editor.org/rfc/rfc3580.html#section-3.21) without exporting their values. Called-Station-Id presence alone does not establish the SSID.

A timing pair needs one request with an Ethernet Calling-Station-Id, one reverse-flow Access-Accept with the same identifier, and a matching DHCP chaddr. The first [DISCOVER or REQUEST](https://www.rfc-editor.org/rfc/rfc2132.html#section-9.6) on ports 68 → 67 with zero ciaddr counts, including a REQUEST without DISCOVER. The entire trial must fit in 30 seconds. Reused IDs, multiple requests for one client, challenge exchanges and duplicate replies can make timing ambiguous. Overflow beyond the 4096-entry tracking limits suppresses comparisons. Nanosecond captures are rounded down to microseconds.

The signed gap in milliseconds is the first DHCP time minus the observed Access-Accept time. Negative means DHCP appeared earlier. beforeRequest is a subset of beforeAccept. Missing packets, independent DHCP renewals and unrelated RADIUS exchanges can invalidate a trial. The tool does not verify RADIUS authenticity or infer AP enforcement. No RADIUS server, admission hook, VLAN assignment or DHCP policy is enabled by this test.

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
