# Example AP

**Fictional example.** All equipment, builds, dates and observations below are invented. Exclude this file from physical results and compatibility decisions.

## V1 — firmware 1.2.3 build 42

### 2026-01-15 — Pipit abcdef0 — run 01

#### Environment

| Field | Example value |
| --- | --- |
| Run | 2026-01-15 UTC, 01, isolated bench |
| AP | Example AP V1, firmware 1.2.3 build 42, managed mode |
| Controller | Pipit commit abcdef0, controller 0.1.0-r1, LuCI omitted |
| Host | Example Router, OpenWrt lab build 7, mips_24kc |
| Topology | One AP on a managed PoE switch, one untagged LAN, WAN unplugged |
| Test scope | Passive discovery then Probe. No WLAN changes or wireless clients |
| Evidence | Five-second status polling, local CLI and bidirectional AP port mirror |

#### Stage results

| Stage | Result | Passed / attempted | Evidence |
| --- | --- | --- | --- |
| Discovery | Passed | 1 / 1 | D01–D02, one pending AP, three new requests and zero replies |
| Join | Failed | 0 / 2 | J01 passed. J02 stalled in DTLS twice. J03 blocked |
| Provisioning | Blocked | 0 / 0 | No stable Probe session |
| Station tracking | Blocked | 0 / 0 | No test WLAN |
| Recovery | Blocked | 0 / 0 | No managed session to recover |

#### Reproduction and observations

Times start at each action. The test windows follow the [lab guide](../testing.md#test-loops). Case IDs refer to the [worksheet](../checklist.md).

| Attempt / case | Action | Observation | Result |
| --- | --- | --- | --- |
| 1 / H01–H04 | Start with AP power off and a clean controller | One DHCP server, package checks successful, no saved devices, passive mode confirmed | Passed |
| 1 / D01–D02 | Power on the AP and observe for 300 s | First request at 25 s. Identity checked locally. No replies on the mirror | Passed |
| 1 / J01 | Enable active discovery and adopt only this AP in Probe | First discovery reply at 5 s | Passed |
| 1 / J02 | Observe for 300 s after adoption | DTLS phase at 10 s. No run phase or negotiated version observed. One alert record from controller | Failed |
| 2 / J01–J02 | Cold boot only the AP with Probe adoption retained | Discovery reply at 30 s. Same stall by 300 s. One further alert from controller | Failed |

#### Developer handoff

The last working step was an active discovery reply. Both attempts stopped before a confirmed join. The alert count alone cannot establish the cause. No provisioning result code was available. The watcher reported no collection errors. The capture had no reported drops or truncation. Brief phase changes may have escaped polling.

Next, repeat J02 with the same AP firmware and compare against the previous controller build. Record the local handshake error category and append the follow-up run under this firmware heading. The AP was powered off and the controller returned to passive, disabled settings.
