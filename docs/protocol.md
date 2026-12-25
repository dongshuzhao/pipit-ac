# Protocol notes

Pipit implements a subset of a vendor-specific CAPWAP control protocol. It listens on UDP 5246, identifies discovery packets by the board MAC and uses OpenSSL for DTLS sessions. It advertises a compatibility identity inherited from the upstream project. There is no general claim of interoperability with arbitrary CAPWAP equipment.

The [element index](elements.csv) consolidates observed registration names by namespace and ID. A vertical bar separates aliases. Outer element 37 carries vendor data. The same number in a different namespace can mean something else. A name in the index establishes neither a working implementation nor hardware support.

See the [compatibility matrix](compatibility.md) for analyzed firmware and test results, and [controller specifications](specifications.md) for driver limits. Driver selection is manual.

The AP database parsers in both controller builds contain field checks for per-radio SSID and station limits, power, streams, WPA3, 802.11ac/ax, 160 MHz and 80+80 MHz. The R5010 build also contains checks for 802.11be and 240 MHz. These checks describe the parser's vocabulary. Actual reports, field encodings and the timing of database updates still need validation.

## Wire behavior

| Vendor elements | Meaning | Handling |
| --- | --- | --- |
| 1 → 19 | Station authentication management exchange | Return the supplied opaque data. Does not establish a station binding. |
| 2 → 4 | Association or reassociation | Decode identity and optional measurement. Preserve AP data byte for byte. |
| 3 | Departure | Match AP, radio, slot and client before marking a departure. |
| 9, 99 | WLAN security | Encode PSK settings and client limit. Mixed mode requires type 99 and AES. |
| 31 | Station list | Add observations without replacing a newer join on another endpoint. |
| 56, 57 | LED report and command | Distinguish observed state from a requested default. |
| 77 | Address list | Decode all IPv4 and IPv6 records after validating the full list. |
| 81 | AP database report | Registered in all six images. [Capability evidence](compatibility.md#ap-database-evidence) only. No Pipit decoder yet. |
| 82 | Station statistics | Decode RSSI, negotiated rate, retry, loss, throughput and traffic deltas. |
| 118 | Private configuration | Send a compressed wireless section for modern profiles. |
| 138 → 139 | Extended association | Single-link requests only. Reject unhandled multi-link data. |

Legacy type 2 starts with radio and slot bytes followed by a six-byte MAC. The optional signed 32-bit measurement precedes a 32-bit length and opaque data. The decoder requires exactly one length layout to match. Preserving the returned bytes matters because AP firmware can use the first halfword as the management subtype.

Type 138 has a 17-byte prefix containing the same identity, a measurement, a reassociation flag and a nested data length. Request subelement 0 maps to result subelement 1. Malformed requests receive no station success element. The generic event acknowledgement can still be sent. Managed mode returns success for understood station requests. This is not a full authorization policy.

Type 82 uses a four-byte count followed by 38-byte records. The final two counters are reported increments. Pipit does not accumulate totals or infer reporting frequency.

## Failure boundaries

One incomplete control message per AP can be reassembled out of order, up to 16 KiB for five seconds. An eight-entry reply cache handles exact event retransmissions for ten seconds. A delayed visit to the same slot can remain ambiguous.

Provisioning checks the response kind, sequence and result. Missing or negative results stop the queue. Four retries at four-second intervals precede timeout. Reboot and reset are recorded as sent. Actual restart needs independent confirmation.

The reduced startup sequence omits unrelated portal, IPTV, remote-management and credential writes. A country override still uses template radio parameters. Verify regulatory settings, device acceptance, client connectivity and security negotiation in a lab. Driver analysis suggests some AP paths can defer a join for a controller response. No guarantee is made about when an AP begins forwarding traffic.
