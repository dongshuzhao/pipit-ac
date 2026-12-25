# Distribution notices

Pipit is licensed under [GPL-3.0-only](LICENSE). Pipit contributors modified the upstream work on 2026-12-25. The project adapts packet and radio templates from [janlay/tpac](https://github.com/janlay/tpac/tree/bd8bc55070f711c19e475862bbf3e75a522577d4), replaces the runtime with a C++ controller and adds OpenWrt integration.

## Third-party components

- JSON for Modern C++ 3.11.3 retains the MIT notices for the headers and Hedley and the Google Abseil attribution. See [JSON notices](pipit-ac/src/vendor/LICENSE) and the [Apache license](pipit-ac/licenses/Apache-2.0.txt).
- OpenSSL 3 uses the Apache License 2.0. Standalone builds link OpenSSL statically. The CI controller APK embeds DTLS support, the direct APK includes a private SSL library and the regular SDK recipe uses system libraries.
- Bundled controller APKs also embed liblzma and the C++ runtime.
- Static releases include [musl](tools/static-licenses/musl.txt), [liblzma](pipit-ac/runtime-licenses/liblzma-0BSD.txt) and GCC runtime libraries under GPLv3 with the [GCC Runtime Library Exception](pipit-ac/runtime-licenses/GCC-exception-3.1.txt). See BUILD.txt inside each static release for the actual build inventory.

In standalone archives the notices are collected under licenses/. The OpenWrt packages install license files under /usr/share/licenses/. Supply the matching source archive alongside binaries and retain all attribution. Review changes to bundled components before redistribution.

Pipit is independent. Vendor names identify compatibility targets. No affiliation or endorsement is implied. The distribution excludes vendor firmware, original network captures and device backups.
