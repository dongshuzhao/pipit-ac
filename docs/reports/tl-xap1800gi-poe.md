# TL-XAP1800GI-PoE

The [firmware comparison](../compatibility.md#protocol-findings-by-model) covers an older V1.0 build, 1.0.9 from 20211202. Its static findings and synthetic reports are separate from the observations below.

## V1.0 — firmware 1.0.11 Build 20220704 Rel.57012

### Stock controller observations

**Pipit compatibility remains untested.** These two passive observations are a reference for future [hardware trials](../testing.md#test-loops). The capture dates were unavailable in the original summary.

#### Established session

A passive capture from a TL-XAP1800GI-PoE V1.0 on firmware 1.0.11 Build 20220704 Rel.57012 observed 36 packets of bidirectional CAPWAP-encapsulated DTLS application data with a stock TL-R5010PE-EN controller. The stock controller used UDP 5246. All 36 UDP payloads started with the same four-byte prefix Pipit expects, `01 00 00 00`, and each carried one DTLS application-data record with record-header version `0xfeff`. UDP 5247, discovery and the DTLS handshake were absent from this sample. That sample establishes the framing only.

#### Cold start

A follow-up cold-start capture on the same stock pairing observed plaintext discovery, a DTLS cookie exchange and a new session. The ClientHello carried version `0xfeff` without a visible supported-versions extension. The readable ServerHello selected DTLS 1.0 and cipher suite `0x0035` (`TLS_RSA_WITH_AES_256_CBC_SHA`). Bidirectional application data followed on UDP 5246. The capture contained 123 datagrams with no reported drops or truncation. Three were plaintext discovery. The other 120 used the expected four-byte DTLS prefix and contained 121 records.

Both ClientHello messages offered the same seven cipher suites: `0x0039`, `0x0033`, `0x0035`, `0x002f`, `0x0005`, `0x0004` and `0x000a`. The second ClientHello carried a 16-byte cookie. The discovery request began with the one-byte element 20, followed by WTP Board Data (38), WTP Descriptor (39), radio information and vendor subtypes 0 and 26. Vendor capability subtype 81 was absent from these discovery requests. Join contents were encrypted.

Both discovery requests contained a six-byte board MAC in Board Data subelement 4, a four-byte hardware revision in Descriptor subelement 0, and a 14-byte firmware build in Descriptor subelement 1. Those lengths match the Pipit decoder. The loopback fixture uses this layout with synthetic values.

Pipit was outside both captures. Its automated join harness uses DTLS 1.2. The observed stock handshake establishes a legacy negotiation case for this firmware. Interoperability with Pipit and the retired AP306I handshake remain unverified.
