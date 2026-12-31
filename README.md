<h1>
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="design/pipit/pipit-wordmark-white.svg">
    <img src="design/pipit/pipit-wordmark.svg" alt="Pipit" width="228" height="84">
  </picture>
</h1>

Pipit is a small, self-hosted Wi-Fi access point controller for Linux and OpenWrt. Run it on a router or a separate Linux host. Manage a set of APs from the command line, or install the optional LuCI app.

**Status — experimental, simulation tested.** The first driver targets selected TP-Link managed APs. No physical device has completed the [test matrix](docs/compatibility.md). Start on an isolated network and keep a working controller available for rollback.

## What it does

- Discover APs, inspect reported firmware and preview per-device configuration.
- Organize adopted APs in [local groups](docs/openwrt.md#ap-groups) and filter inventory and client views without changing Wi-Fi settings.
- [Review shared changes](docs/openwrt.md#batch-configuration-review) for a group or individual APs, see other affected APs and check partial reload results.
- Check [14 days of hourly AP connectivity](docs/openwrt.md#ap-activity) and open the retained events for a particular AP and hour.
- Assign reusable WLAN profiles by AP and band. Configure SSIDs, client limits, VLAN IDs and PSK settings. Modern mode also encodes experimental WPA2/WPA3 mixed mode.
- Inspect station associations, signal, link rates, traffic reports and IPv4/IPv6 addresses.
- Use [Roaming](docs/openwrt.md#roaming) to check 802.11k/v/r compatibility locally and see recent client moves. Expand diagnostics for per-network limits and radio reports.
- Schedule WLAN availability in UTC and configure optional single-link client admission rules.
- Track command acknowledgements, timeouts and per-slot failures. Review recovery previews and recent client traffic in LuCI.

Pipit leaves DHCP, routing and firewall policy to the host. The [first stable release](docs/releases.md#first-stable-release) requires working 802.11k Neighbor Reports, 802.11v BSS Transition Management and 802.11r Fast Transition on supported wired APs. All three still need implementation and hardware verification. The [roadmap](PLAN.md#planned-ap-features) also covers manual firmware installation and IPTV switching. Mesh work is deferred. The [lab tools](docs/testing.md#offline-ap-feature-checks) can already inspect reports, replay client movement, compare local images and summarize multicast captures.

## LuCI screenshots

Explore all nine tabs with three simulated APs and eight clients across two floors. In **Access points → Details → Activity**, select an hour to see the events retained for that AP.

[![Overview of AP groups, network assignments, per-band client counts and traffic](screenshots/overview.png)](screenshots/overview.png)

| Access points | Wireless networks |
| --- | --- |
| [![AP inventory with group filters and review controls](screenshots/access-points.png)](screenshots/access-points.png) | [![Network profiles, bands, security and assignments](screenshots/wireless-networks.png)](screenshots/wireless-networks.png) |

| Task | Screenshots |
| --- | --- |
| Set up APs | [Add new AP](screenshots/add-ap.png), [Manage groups](screenshots/manage-groups.png), [AP management](screenshots/ap-management.png), [Ethernet ports](screenshots/ethernet-ports.png) |
| Check connectivity | [Clients](screenshots/clients.png), [AP traffic](screenshots/ap-details.png), [14-day activity](screenshots/ap-activity.png), [Events](screenshots/events.png) |
| Plan changes | [Roaming preview](screenshots/roaming.png), [Channel planner](screenshots/channel-planner.png), [Batch configuration review](screenshots/batch-review.png) |
| Review settings | [Wireless editor](screenshots/edit-wireless.png), [Radio overrides](screenshots/radio-overrides.png), [Radio editor](screenshots/radio-override.png), [Controller](screenshots/controller.png) |

## Start with a simulation

On Linux, install a C++17 compiler, Make, OpenSSL 3 with DTLS, liblzma development headers, Node.js, the OpenSSL CLI and xz. The test runner needs access to IPv4 and IPv6 loopback on UDP port 5246.

```sh
make -j1
make test
```

The suite creates temporary state and uses a simulated AP on loopback. No hardware is required. For an isolated hardware test, follow the [testing guide](docs/testing.md). The packaged service starts disabled and defaults to passive discovery when enabled.

## Packages

| Component | Role |
| --- | --- |
| [pipit-ac](pipit-ac/) | Controller, CLI and OpenWrt service integration. Also builds as a standalone Linux executable. |
| [luci-app-pipit](luci-app-pipit/) | Optional web interface under Network → AP Controller. |

## Documentation

- [Feature status and limitations](docs/features.md)
- [Compatibility matrix and test progress](docs/compatibility.md)
- [Testing, AI prompts and device reports](docs/testing.md)
- [AP specifications from firmware](docs/compatibility.md#ap-specifications-from-firmware)
- [Controller specifications](docs/specifications.md)
- [Build and test](docs/build.md)
- [CI, branches and releases](docs/releases.md)
- [OpenWrt setup, configuration and CLI](docs/openwrt.md)
- [Architecture and repository layout](docs/architecture.md)
- [Stock controller dependencies and OpenWrt boundary](docs/openwrt-boundary.md)
- [Protocol notes and compatibility](docs/protocol.md)
- [Official logo and SVG variants](design/pipit/README.md)
- [Roadmap](PLAN.md) and [contributing safely](CONTRIBUTING.md)

## License and credits

Pipit uses [GPL-3.0-only](LICENSE). The controller builds on the protocol research and templates in [janlay/tpac](https://github.com/janlay/tpac/tree/bd8bc55070f711c19e475862bbf3e75a522577d4). See [third-party notices](NOTICE.md) for provenance and bundled components.

Pipit is an independent project. Vendor and model names identify compatibility targets. No vendor affiliation or endorsement is implied.
