# Roadmap

See [feature status](docs/features.md) for current behavior and gaps. Track hardware results in the [compatibility matrix](docs/compatibility.md).

## Validate the controller

1. Verify discovery, DTLS negotiation and session recovery on a spare AP. Record model family, firmware revision, protocol phase and result using synthetic identifiers.
2. Check one legacy WLAN, then two slots on the same radio. Test retransmissions, moves, delayed departures, changed credentials and restart recovery.
3. Verify the modern wireless configuration on dual-band hardware. Measure mixed-mode behavior separately with SAE and WPA2 clients.
4. Check the SDK package, service reload, storage use, rpcd permissions and LuCI actions on a real OpenWrt installation.

## Extend the driver

Prioritize checking element 81 reports against AP hardware, configuration readback and recovery after a partially applied update. Investigate roaming telemetry, radio tuning and wired port features independently. Require hardware evidence before enabling settings that affect management connectivity.

## Keep integrations separate

Preserve the association snapshot as a read-only interface. A future DHCP integration should measure when a client can send its first packet and how the provider handles delayed events. Any admission hook needs its own timing and failure tests. No DHCP adapter is part of this release.
