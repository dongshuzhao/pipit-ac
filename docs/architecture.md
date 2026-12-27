# Architecture and repository policy

Use one repository named **pipit-ac** and release the controller and web app together. Two separately installable packages let a headless router omit LuCI. A shared tree lets a change to an RPC field, its client and the test fixtures land in one review.

| Location | Responsibility |
| --- | --- |
| [pipit-ac/src/protocol.hpp](../pipit-ac/src/protocol.hpp) | Validate configuration, merge profiles and encode AP settings |
| [pipit-ac/src/session.hpp](../pipit-ac/src/session.hpp) | DTLS, control fragments, response cache and command queue |
| [pipit-ac/src/events.hpp](../pipit-ac/src/events.hpp) | Decode vendor messages into station observations |
| [pipit-ac/src/controller.hpp](../pipit-ac/src/controller.hpp) | Device state, station ownership, configuration and actions |
| [pipit-ac/src/control.hpp](../pipit-ac/src/control.hpp) | Bounded local requests, replies and watch queues |
| [pipit-ac/src/main.cpp](../pipit-ac/src/main.cpp) | Linux sockets, CLI, JSON configuration and OpenWrt adapters |
| [pipit-ac/files](../pipit-ac/files/) | UCI defaults, procd lifecycle and upgrade preservation |
| [luci-app-pipit](../luci-app-pipit/) | LuCI views, menu registration and access rules |
| [tests](../tests/) | Simulated AP and LuCI fixtures |

## Configuration boundary

See the [OpenWrt integration boundary](openwrt-boundary.md) for stock dependencies, platform responsibilities and remaining integration tests.

UCI is a configuration source. With `--uci`, the Linux entry point reads sections using ubus. With `--config FILE`, it reads a JSON array of equivalent sections directly. Both feed the same validator. The daemon, pipit-ctl and rpcd plugin share one executable on OpenWrt. The CLI and rpcd entry points talk to the daemon through a local Unix socket. Standalone JSON mode needs no running OpenWrt services.

Keep protocol logic independent of LuCI and UCI. A future platform port can replace Linux device binding, the event loop, process execution and service adapters while retaining the message codecs. The current executable targets Linux.

## Station ownership

A join identifies an AP session, radio, slot and client MAC. The controller resolves the actual slot after profile merging. A move replaces the previous binding. A departure for another endpoint cannot retire it. Statistics and IP reports supply observations without independently establishing a binding.

The associations method exposes the controller instance, session, generation, join time and resolved WLAN. Compare the instance before comparing generations. Joins observed before a confirmed configuration, samples, closed sessions and departed clients are excluded. Display history may still show clients during departure grace. The snapshot is not proof of client authorization or a synchronization barrier for DHCP.

The client table holds 4,096 entries. At capacity, new samples cannot allocate a row. A new join may replace the oldest departure first, then the oldest sample without join evidence. If every row has join evidence, the new identity is ignored. Display retention is a maximum. Explicit aliases are stored separately and survive row eviction.

Each poll gives ready IPv4 and IPv6 AP sockets up to four datagrams each before local requests. A malformed datagram does not cancel the other sockets' turns. The listener can accept up to eight connections per turn.

Consecutive status requests ready in the same poll share one immutable serialized reply with independent send offsets and deadlines. The first different operation ends sharing. Later polls always generate a fresh snapshot, even if a slow reader is still draining the previous one. The queue counts shared payloads once. Deadline checks use one timestamp at the start of local service so building a large reply cannot expire another request already ready in that batch.

Local control I/O uses nonblocking reads and writes. Up to eight pending socket requests or replies share the poll loop. Each phase has a five-second deadline. Once queued reply payloads reach 4 MiB, further ordinary requests receive a busy error until space clears. Each reply is capped at 4 MiB, so the last admitted payload can bring queued data close to 8 MiB plus small errors. These limits exclude JSON construction, socket buffers and watch queues. Treat a missing final newline as a failed read. If an action loses its reply, check current state before retrying it.

The daemon groups references to visible stations by AP, encodes one station at a time and queues a complete status line. Local CLI and rpcd helpers validate that line without rebuilding a full station tree. The status read timeout is ten seconds per blocking read. The five-second server request and reply deadlines still apply. Snapshot construction remains synchronous and can delay AP work. See the [bounded measurements](testing.md#metric-rich-status-measurements).

## Association stream

Run `pipit-ctl watch` locally or send one newline-terminated JSON request `{"method":"watch"}` on the protected Unix control socket. This long-lived method is excluded from rpcd. Each complete output line is a JSON object and can contain private MAC addresses, network names and VLAN IDs.

The initial `snapshot` replaces all consumer state. It contains the same associations, controller instance and sequence as the one-shot API. Each subsequent change increments the sequence by one within this instance. Index bindings by client MAC. Use the following rules.

| Type | Consumer action |
| --- | --- |
| join | Install the new association. |
| refresh | Replace the binding at the same endpoint. Verify previous_generation against the current binding. |
| move | Replace the binding atomically. The event includes previous_generation, previous_ap and previous_slot. A different slot can also indicate an SSID change. |
| leave | Remove the matching generation immediately. The reason is departure, expired or invalidated. |
| heartbeat | Check instance and sequence without advancing either. Sent about every 15 seconds. |

The join, refresh and move records include all snapshot binding fields. joined_ms uses the controller's monotonic clock. Delay between observation and delivery varies. The stream cannot authorize a client or delay a DHCP packet. A denial, a sample or a multi-link request does not create an association.

Discard local state on EOF, a broken line, a sequence gap, unexpected generation, instance change or missed heartbeats. Reconnect and start from the new snapshot. There is no replay across connections. Four concurrent subscribers can each buffer up to 2 MiB of serialized output. The controller drops a lagging reader at the limit and keeps serving APs. The CLI times out after 35 seconds without input.

## When to split

Keep the packages together while the API changes rapidly. If a second platform develops an independent release cycle, version the API and add cross-version contract tests before splitting repositories. Additional integrations should consume a documented interface and avoid importing LuCI internals.
