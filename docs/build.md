# Building and testing Pipit

## Native Linux

Use a C++17 toolchain, Make, OpenSSL 3 with DTLS and liblzma development files. nlohmann/json is vendored. Node.js, the OpenSSL command line, xz and `timeout` are test dependencies only.

```sh
make -j1
make -j1 test
```

The test target runs the [in-memory roaming scenario](testing.md#multi-client-wired-roaming), LuCI mock, lab collector tests, OpenWrt service checks and three IPv4 controller simulations plus IPv6 Probe. Run `make -j1 test-roaming` for the three-AP scenario alone. For hardware testing, follow the [testing guide](testing.md). Use an isolated development host with UDP 5246 free on both loopback families. Device binding may require additional privileges. For a longer retry test set PIPIT_TEST_TIMEOUT=1.

The suite also runs `make -j1 test-ports` for the [offline Ethernet preview](testing.md#ethernet-access-vlan-preview) and [change and recovery rehearsal](testing.md#ethernet-change-and-recovery-rehearsal). This target uses a local UCI stand-in and requires no daemon. Run `make -j1 test-port-recovery` for the C++ preflight and synthetic recovery tests alone.

Run `make -j1 test-groups` for the [local AP group](testing.md#local-ap-groups) persistence and queue checks. The full suite also covers UCI and JSON restarts, CLI and rpcd actions, the lab summary and LuCI in three languages.

Run `make -j1 test-batch` for the [batch configuration review](testing.md#batch-configuration-review) and mixed reload results. The full native suite also sends the LuCI projection through the CLI and rpcd helper on loopback.

Run `make -j1 test-activity` for [hourly AP availability](testing.md#ap-activity). A synthetic clock exercises 14 days of history in memory. The full suite adds read-only CLI, rpcd, lab tool and LuCI checks.

To run a standalone discovery listener on loopback, create an empty private directory and supply the JSON configuration directly.

```sh
mkdir -m 700 lab
printf '%s\n' '[{"type":"controller","interface":"lo","discovery_only":1}]' > lab.json
export PIPIT_SOCKET="$PWD/lab/control"
build/pipit-ac --config lab.json --check
build/pipit-ac --config lab.json --state "$PWD/lab"
```

In a second shell in the same directory use `PIPIT_SOCKET="$PWD/lab/control" build/pipit-ac ctl status`. Executing the binary directly starts the server independently of the UCI init flag. Stop it before running tests.

## OpenWrt SDK

Copy the pipit-ac and luci-app-pipit directories into the package directory of an SDK matching the target and release. Install the required feeds including LuCI. Select the desired packages and dependencies, then build one job at a time from the SDK root.

```sh
make -j1 package/pipit-ac/compile V=s
make -j1 package/luci-app-pipit/compile V=s
```

The SDK recipe links system libssl, libcrypto and liblzma. Check that the actual OpenSSL build supports DTLS. Install through the package manager for that target. The service uses procd and ubus. Neither APK variant requires curl or ca-bundle for firmware management.

## Local OpenWrt SDK cache

On an x86-64 Linux host with the CI packages installed, cache the pinned SDKs and rebuild without downloading them again:

```sh
bash tools/cloud-install.sh
PIPIT_TEST_APK_DTLS=1 bash tools/local-openwrt.sh standard qualcommax/ipq60xx
PIPIT_TEST_APK_DTLS=1 bash tools/local-openwrt.sh bundled qualcommax/ipq60xx
PIPIT_TEST_APK_DTLS=1 bash tools/local-openwrt.sh standard ath79/nand
```

`tools/cloud-install.sh` installs the host packages and prepares both SDKs under `/opt/pipit-openwrt` by default. Override the cache with `PIPIT_SDK_CACHE`. `tools/local-openwrt.sh` copies a prepared SDK into a temporary work directory, builds the same four APKs as CI, and runs the APK audit. The first prepare downloads about 243 MiB for qualcommax/ipq60xx and 219 MiB for ath79/nand, then updates feeds. Later builds reuse that cache. `tools/ci-openwrt.sh` still downloads a disposable SDK for CI.

## Direct ARM64 lab build

The helper scripts target musl on aarch64_cortex-a53. They are separate from the SDK recipe. Use a compatible OpenWrt cross-toolchain and set these inputs.

| Variable | Input |
| --- | --- |
| CROSS_COMPILE | Tool prefix, default aarch64-openwrt-linux-musl- |
| TARGET_ROOT | Extracted target libraries including libcrypto.so.3 and liblzma.so.5 |
| SSL_ARCHIVES | Directory with matching position-independent libssl.a and libcrypto.a |
| CPPFLAGS | Include paths for the matching OpenSSL and LZMA headers |
| LZMA_ARCHIVE | Optional full path to liblzma.a for a separate static executable |
| APK, READELF | Paths to apk-tools v3 and the target ELF reader if required |

```sh
tools/build-musl.sh
tools/build-apk.sh
```

The direct build supplies a private libpipit-ssl.so.3 for targets whose system SSL library lacks DTLS. It shares libcrypto with the system. Keep the components ABI-compatible and rebuild when dependencies need updates. APKs are unsigned lab artifacts. Check dependencies, package signatures and free space before installation. Do not force an incompatible feed upgrade.

## Simulation scope

The Probe harness runs `--check-dtls` and verifies recovery after a cipher mismatch and a client rejecting the test certificate. Set `PIPIT_TEST_DTLS_TIMEOUT=1` for an additional two-minute interrupted handshake test.

The native harness uses temporary state and an OpenSSL DTLS 1.0 peer over loopback. The Probe run also checks that `dtls_version` `1.2` still negotiates DTLS 1.2. It exercises discovery, adoption, persistence, probe safeguards, WLAN codecs, queue failure and recovery, station telemetry, replay and fragmentation. To exercise one static ARM64 build with QEMU, run

```sh
PIPIT_TEST_DRIVER=legacy node tests/native.js qemu-aarch64 build/pipit-ac-static
```

The simulation cannot establish physical AP interoperability, WPA3 negotiation or behavior under the target's init system. LuCI tests use a mocked browser and RPC service.

## Static Linux releases

Use a clean checkout on native x86-64 or ARM64. The release build uses Alpine musl, OpenSSL 3 and liblzma. The default native build can still use the host libc. Run these commands inside Alpine 3.23.8.

```sh
apk add --no-cache g++ make pkgconf openssl-dev openssl-libs-static xz-dev xz-static binutils
make -j1 static
tools/package-static.sh
```

The packaging script rejects dynamic dependencies and unreviewed static archives. It records linked archive names and package versions, and bundles notices under licenses/. Test the packaged executable with Node.js, OpenSSL and xz on the host. The optional static output from the direct ARM64 lab helper is for local testing only.

```sh
mkdir -p build/verify
tar -xzf dist/*-musl-static.tar.gz -C build/verify
node tests/view.js
for mode in probe legacy modern; do
  PIPIT_TEST_DRIVER="$mode" node tests/native.js build/verify/pipit-ac-static
done
```

## OpenWrt runtime variants

Run `tools/ci-openwrt.sh standard` or `tools/ci-openwrt.sh bundled` on an SDK build host. The second command selects `PIPIT_BUNDLE_RUNTIME=1` before package discovery. Both variants provide the same controller package and LuCI interface. Install one pair only.

The CI helper downloads the pinned SDK over HTTP/1.1 and verifies the full checksum before extraction. A truncated transfer (curl 18) can resume when the partial file has grown beyond its previous maximum. The helper stops after four other failures, 24 total attempts or a 75-minute transfer budget, whichever comes first. Run `node tests/sdk-download.js` with Bash, curl and sha256sum to test repeated interruption, stalled transfers, range refusal, corrupt content and retry limits on loopback.

- Standard uses the distribution's libstdc++ and liblzma.
- Bundled links the C++ runtime and liblzma into the controller. It still requires compatible system musl, libgcc, libcrypto and the declared OpenWrt services. Rebuild to pick up fixes to the embedded libraries.

For the Netgear WNDR4300 lab, run `tools/ci-openwrt.sh standard ath79/nand` on an SDK build host, or use the **openwrt-ath79-nand** CI artifact. It targets OpenWrt 25.12.7 and `mips_24kc`. The artifact contains the controller, LuCI and both Chinese translation APKs. Check `/etc/openwrt_release` for the target and architecture. Test installation and discovery on an isolated LAN before adopting the AP.

The CI recipes embed DTLS. OpenWrt CI installs qemu-user and sets `PIPIT_TEST_APK_DTLS=1` to run the extracted executable’s `--check-dtls` with the matching SDK libraries. Use the same variable locally to repeat this check. Compare the APK dependency list and simulate installation on the actual router before installing. If a feed provides the same package name it may replace a bundled build with the standard build during upgrades.
