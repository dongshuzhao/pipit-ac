# Architecture and repository policy

Use one repository named **pipit-ac** and release the controller and web app together. Two separately installable packages let a headless router omit LuCI. A shared tree lets a change to an RPC field, its client and the test fixtures land in one review.

| Location | Responsibility |
| --- | --- |
| [pipit-ac/src/protocol.hpp](../pipit-ac/src/protocol.hpp) | Validate configuration, merge profiles and encode AP settings |
| [pipit-ac/src/session.hpp](../pipit-ac/src/session.hpp) | DTLS, control fragments, response cache and command queue |
| [pipit-ac/src/events.hpp](../pipit-ac/src/events.hpp) | Decode vendor messages into station observations |
| [pipit-ac/src/journal.hpp](../pipit-ac/src/journal.hpp) | Retain typed controller, AP and client events in RAM and render the requested rows |
| [pipit-ac/src/activity.hpp](../pipit-ac/src/activity.hpp) | Summarize management connectivity by UTC hour for each adopted AP |
| [pipit-ac/src/controller.hpp](../pipit-ac/src/controller.hpp) | Device state, station ownership, configuration and actions |
| [pipit-ac/src/batch.hpp](../pipit-ac/src/batch.hpp) | Compare a projected draft with the adopted inventory without constructing AP commands |
| [pipit-ac/src/control.hpp](../pipit-ac/src/control.hpp) | Bounded local requests, replies and watch queues |
| [pipit-ac/src/main.cpp](../pipit-ac/src/main.cpp) | Linux sockets, CLI, JSON configuration and OpenWrt adapters |
| [pipit-ac/files](../pipit-ac/files/) | UCI defaults, procd lifecycle and upgrade preservation |
| [luci-app-pipit](../luci-app-pipit/) | LuCI views, menu registration and access rules |
| [tests](../tests/) | Simulated AP and LuCI fixtures |

## Configuration boundary

See the [OpenWrt integration boundary](openwrt-boundary.md) for stock dependencies, platform responsibilities and remaining integration tests.

UCI is a configuration source. With `--uci`, the Linux entry point reads sections using ubus. With `--config FILE`, it reads a JSON array of equivalent sections directly. Both feed the same validator. The daemon, pipit-ctl and rpcd plugin share one executable on OpenWrt. The CLI and rpcd entry points talk to the daemon through a local Unix socket. Standalone JSON mode needs no running OpenWrt services.

Keep protocol logic independent of LuCI and UCI. A future platform port can replace Linux device binding, the event loop, process execution and service adapters while retaining the message codecs. The current executable targets Linux.

The [Ethernet preview](openwrt.md#headless-preview-inputs) is isolated from service configuration and provisioning. A dedicated `port_preview` method accepts a target and a bounded intent document. The CLI can also read a local file or the optional UCI draft package. Both formats share the same C++ validator and logical planner. Example bindings exist only in the requesting process. Real targets require independent session evidence held by the controller. There is no command serializer, saved port state or queue entry for either path.

## Local AP groups

The [AP group directory](../pipit-ac/src/ap-groups.hpp) belongs to the controller. Both configuration sources use the same private version 2 state file. Older files without group metadata start with an empty directory. The optional `ap_groups` record holds the last allocated number and up to 64 ID-to-name entries. Only adopted APs with a custom membership store an `ap_group` ID. An unassigned AP resolves to `default`. Deleting the last group keeps the allocation counter so an old ID cannot address a new group.

Each [group action](openwrt.md#ap-groups) stages a copy of the directory and memberships, then uses the existing atomic state replacement. A failed save restores the previous in-memory copy. Moving an AP to its current group requires no write. Forgetting an AP removes its membership with the adoption. Group actions leave wireless profiles, assignment lists, per-AP overrides, command queues and station ownership alone. Status includes the custom directory once and a group ID per device. Group labels stay out of station events and the journal.

## Batch review and reload evidence

The [LuCI projection](../luci-app-pipit/htdocs/luci-static/resources/pipit/batch.js) allowlists public settings and sends change markers for private fields. Both input forms use the controller's configuration parser, slot relocation, schedule windows, radio inheritance and reload target resolution. Only the ordinary reload creates queues. The review uses the full adopted inventory, shares identical comparisons and rejects incomplete or oversized requests. Limits are 14 KiB of input, 128 sections, 512 APs and 384 KiB of distinct comparison data. Each request ends with its response. There are no stored review handles or sessions to recover.

LuCI keeps one active review, renders eight APs per page and checks the full inventory independently of pagination. Polling invalidates the review when relevant state changes. Confirmation repeats the comparison before staging, checks the actual staged sections privately and repeats the comparison before handing off to LuCI. A successful reload advances the controller's local revision, including for private-only changes. There is no transaction spanning LuCI, procd and an AP.

The last accepted reload retains one ordered result per adopted AP, with step kinds, slots and outcomes instead of frames. A session updates only its own queue through a weak reference. An overlapping policy-only reload labels earlier pending work. A new provisioning queue or session retires the reference. The channel check reuses a fresh post-provision report matched to one Join band and radio. No report can turn a whole command into verified service.

## Station ownership

A radio signal list can create a display row with `evidence: "sample"`, `element: 51`, a `reported_radio` and no slot, SSID, VLAN or generation. When the AP has a single confirmed, managed WLAN on the reported radio, status can include `slot_hint`. Resolve that hint against the same AP and snapshot only. Failed reloads, stale sessions, deferred changes and ambiguous assignments suppress it. The hint never enters the binding or admission paths.

A join identifies an AP session, radio, slot and client MAC. The controller resolves the actual slot after profile merging. A move replaces the previous binding. A departure for another endpoint cannot retire it. Statistics and IP reports supply observations without independently establishing a binding.

On the [exact Legacy panel profile](protocol.md#legacy-association-reporting), a valid outer 51 report can keep an existing type 2 binding alive. The station join must follow this session’s Configuration Status Response and still belong to the same client, AP and radio with a confirmed slot. If Pipit did not request association reporting, the managed and confirmed slot sets must each contain just that slot. Removing an active request from the controller configuration retires that session’s eligibility until a fresh AP Join.

The 120-second inactivity timer runs from the latest qualifying observation. A signal cannot revive an expired or departed client, change the slot, advance the generation or emit a watch refresh. Identical cached retries do not renew the timer.

Status and association snapshots keep `age` for the slot report. The optional `radio_presence_age` gives the separate age of a supporting radio observation in seconds. A missed departure or slot change on the same radio can leave the last WLAN stale. Verify the client link independently.

The associations method exposes the controller instance, session, generation, join time and resolved WLAN. Compare the instance before comparing generations. Joins observed before a confirmed configuration, samples, closed sessions and departed clients are excluded. Display history may still show clients during departure grace. The snapshot is not proof of client authorization or a synchronization barrier for DHCP.

The client table holds 4,096 entries. At capacity, new samples cannot allocate a row. A new join may replace the oldest departure first, then the oldest sample without join evidence. If every row has join evidence, the new identity is ignored. Display retention is a maximum. Explicit aliases are stored separately and survive row eviction.

Each poll gives ready IPv4 and IPv6 AP sockets up to four datagrams each before local requests. A malformed datagram does not cancel the other sockets' turns. The listener can accept up to eight connections per turn.

Consecutive status requests ready in the same poll share one immutable serialized reply with independent send offsets and deadlines. The first different operation ends sharing. Later polls always generate a fresh snapshot, even if a slow reader is still draining the previous one. The queue counts shared payloads once. Deadline checks use one timestamp at the start of local service so building a large reply cannot expire another request already ready in that batch.

Local control I/O uses nonblocking reads and writes. Up to eight pending socket requests or replies share the poll loop. Each phase has a five-second deadline. Once queued reply payloads reach 4 MiB, further ordinary requests receive a busy error until space clears. Each reply is capped at 4 MiB, so the last admitted payload can bring queued data close to 8 MiB plus small errors. These limits exclude JSON construction, socket buffers and watch queues. Treat a missing final newline as a failed read. If an action loses its reply, check current state before retrying it.

The daemon groups references to visible stations by AP, encodes one station at a time and queues a complete status line. Local CLI and rpcd helpers validate that line without rebuilding a full station tree. The status read timeout is ten seconds per blocking read. The five-second server request and reply deadlines still apply. Snapshot construction remains synchronous and can delay AP work. See the [bounded measurements](testing.md#metric-rich-status-measurements).

## Event journal

One FIFO ring covers the controller and all APs, WLANs and clients. Record 1,025 overwrites record 1. Restart clears the journal and changes `instance`. The daemon allocates the 1,024 records once and stores compact addresses, slots, codes, numbers and timestamps. It renders titles and JSON on demand. The journal has no storage or logging sink. The traffic history checkpoint option applies only to AP rates.

Status includes `journal` with the current `capacity`, `retained`, `oldest`, `newest` and lifetime `evicted` count. Both sequence bounds are zero when empty. The compatible `events` array contains at most 40 entries in **oldest first** order with `time` (Unix seconds), `identity`, `title` and, for an unsaved WLAN deletion, `slot`.

### Reading a window

Use `pipit-ctl events [LIMIT [CURSOR]]`, the [OpenWrt read method](openwrt.md#operations) or a local socket request such as `{"method":"events","limit":16}`. The limit is an integer from 1 to 64, default 64. Omit the cursor or pass an empty string to begin. Each reply contains the current bounds and counts above at the top level, plus the following fields.

| Field | Reader behavior |
| --- | --- |
| `instance`, `snapshot` | Keep both for the whole read. The first page fixes the newest sequence to include. New arrivals stay out until a new traversal. |
| `events` | Read **newest first**. Deduplicate retries by instance and journal `sequence`. Use sequence for ordering even when several rows have the same time or the clock changes. |
| `next` | Pass this opaque string back as `cursor` for the next page. Stop when empty. Readers hold their own cursors. The server keeps no per-reader snapshot. |
| `gap`, `lost` | Older records in this snapshot have been overwritten. Mark the read incomplete. The count covers the missing tail of the requested range. Do not add it across pages. Surviving rows are still returned. |
| `evicted_through` | Maximum Unix second among overwritten records, initially zero. Use the first page for the snapshot cutoff. It covers the whole journal, so it cannot identify which AP lost events. |
| `stale` | A cursor belongs to another controller instance. There are no rows or continuation. Discard the partial result and start again. Malformed parameters return an error. |

Paged rows add a stable `code`, `category`, `severity` and journal `sequence` to the recent fields. Use structured fields for filtering. Where available they include `ap`, `client`, `slot`, `previous_ap`, `previous_slot`, `reason`, `driver`, `operation`, `result_code` or `rssi`. Identifiers are private. Names, SSIDs, raw packets, error strings and credentials are excluded.

- `controller`, `ap` and `wlan` cover reloads, operator actions, session and provisioning outcomes, schedules and `wlan.delete_unsaved`. A queued action does not establish device success.
- `client.sample` records an initial observation. `client.report` lacks a confirmed mapping. `client.join` and `client.move` require a mapped association. A move can be a slot change on the same AP. It proves no 802.11k/v/r outcome. A refresh of the same binding adds no move.
- `client.signal_end` closes a signal-only row after an explicit zero count from that AP and radio. `client.signal_expired` closes it after 120 seconds without a fresh observation. Both leave confirmed bindings alone. Neither records a departure.
- `client.departure`, `client.expired`, `client.invalidated` and `client.unmapped` distinguish a reported leave from three local reasons for ending a binding. Display grace adds no second departure. `signal.weak` records entry into a warning condition.
- `admission.allowed` and `admission.refused` describe controller decisions for decoded single-link requests on managed drivers. A refusal can reflect a temporary block, controller list, WLAN list or schedule. An approval does not prove connection, and a refusal does not establish an authentication failure. A cached retry adds a decision only if it changes. Aggregate statistics create no individual records.

[LuCI Events](openwrt.md#event-history) follows one cursor chain on demand. It checks sequence continuity, ignores identical overlaps and rejects conflicting duplicates. Ordinary event links share this snapshot. Selecting an hour in Activity starts a fresh traversal. A complete download includes `complete: true`, `instance`, `snapshot` and the newest-first `events` array. A gap leaves the validated prefix visible with downloading disabled. A restart invalidates any pending read or confirmation. The browser keeps no additional history across page loads.

The [association stream](#association-stream) has its own sequence and eligibility rules. Reading history never advances that sequence. Use the stream and current snapshot for ownership, since the journal can omit refreshes, expire or wrap.

## AP activity

Read one adopted AP through `pipit-ctl activity AP`, [rpcd](openwrt.md#ap-activity) or the local socket with `{"method":"activity","identity":"AP"}`. Use the exact identity from status. The response identifies `instance` and `identity` and supplies Unix seconds `start` and `as_of`. The 336 `hours` are oldest first. Entry `i` covers `[start + 3600*i, start + 3600*(i+1))`. The next hour is partial. `current` summarizes its observed prefix and `now` reports the instantaneous state. An initial partial hour can therefore be unknown while the AP is connected. Reads project a pending boundary on a copy. They never advance tracking or cause AP traffic.

The one-second controller tick samples each adopted AP. Session transitions also update the summary, including a close and a new Run between ticks. A current session that has reached Run counts as `connected`, including Probe. No such session counts as `offline` while tracking is active. Both states in one covered hour give `interrupted`. The existing 120-second session freshness limit applies. This measures controller state. A physical link failure may precede detection.

`unknown` takes precedence after a missing steady tick, a clock discontinuity or Discovery only. Wall and steady times have one-second resolution. A backwards step resets the window. A clock before 2024 is unavailable. Tracking can resume at the next fully observed UTC boundary. A restart loses all history and forgetting an AP discards its window. No journal rows, traffic samples or browser requests are needed to retain an idle hour.

The fixed ring uses two bits per completed hour (84 bytes). With two clock readings, current and last states and alignment, the native ARM64 fixture measures 104 bytes per AP, at most 53,248 bytes (52 KiB) across 512 AP entries including pending entries. The journal adds one shared 8-byte eviction cutoff. Together the activity summaries, 57,344 bytes of journal rows and 24 bytes of journal bookkeeping use 110,616 bytes at this limit. These figures exclude allocator overhead and temporary response buffers. Neither the routine status reply nor any state file carries the series. Enabling rate history persistence has no effect on it.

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
