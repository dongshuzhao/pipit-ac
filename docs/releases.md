# CI, branches and releases

## Branches

Use GitHub Flow with one long-lived branch, `main`. Create short-lived branches such as `feat/radio-profiles`, `fix/rejoin` or `docs/ap-matrix`. Open a pull request against `main`, review the changes, squash merge after all checks pass and delete the topic branch. Fixes follow the same path. Maintain a release branch only if an older series needs ongoing backports.

After publication, configure GitHub rulesets to require pull requests and the source, sanitizer, Linux and OpenWrt jobs on `main`. Restrict creation of `v*` tags to maintainers and prevent tag updates and deletion. These settings live on GitHub and require repository administration.

## Automated builds

The [workflow](../.github/workflows/ci.yml) builds and tests pull requests targeting `main` without uploading artifacts. On pushes to `main` and manual runs, each successful build job uploads its artifacts for **14 days**. These runs never create releases.

To download the controller and LuCI APKs, open **Actions → Build and release**, select the run and choose **openwrt-qualcommax-ipq60xx** under **Artifacts**. Choose **openwrt-qualcommax-ipq60xx-bundled** instead on targets missing libstdcpp6 or liblzma. See [runtime variants](build.md#openwrt-runtime-variants). Choose **openwrt-ath79-nand** for the Netgear WNDR4300 lab. Each OpenWrt artifact contains four APKs, including both Chinese translations. The two Linux archives and the source archive are available separately. Anyone with repository read access can download the artifacts while signed in.

A version tag push uploads artifacts and publishes a release only when the tag matches the package version and the repository variable `PIPIT_RELEASES_ENABLED` is set to `true`. Only the final publication job has write access.

| Job | Checks and artifacts |
| --- | --- |
| Source | Require matching controller and LuCI versions. Compare the index and normalized source archive, check notices and private paths, and scan with Gitleaks. |
| Sanitizers (x86-64) | Run the [native sanitizer tests](testing.md#native-sanitizers) alongside the package builds. This job gates publication and uploads no artifacts. |
| Linux | Build stripped musl static executables on native x86-64 and ARM64 runners. Run the [in-memory roaming scenario](testing.md#multi-client-wired-roaming), LuCI mock and Probe, Legacy and Modern simulations on each. |
| OpenWrt | Build with checksum-pinned SDKs for [ARM64 qualcommax/ipq60xx](https://downloads.openwrt.org/releases/25.12.2/targets/qualcommax/ipq60xx/) and [MIPS ath79/nand](https://downloads.openwrt.org/releases/25.12.7/targets/ath79/nand/). Check package architecture, ELF linkage and the compiled LuCI catalogs. |
| Release | Collect the source archive, two Linux archives and three sets of four APKs. Generate SHA256SUMS and GitHub release notes. |

The OpenWrt artifacts target `qualcommax/ipq60xx` and `ath79/nand`. For these builds the SDK compiles OpenSSL with DTLS and links libssl into the controller, retaining dynamic system libcrypto and liblzma. Regular SDK builds keep system libssl by default. Rebuild bundled code when OpenSSL receives fixes. The CI packages have no trusted feed signature. Check target ABI and package dependencies before installing on any router, especially ImmortalWrt snapshots. See the [build guide](build.md) for other targets and [compatibility matrix](compatibility.md) for hardware validation.

## First stable release

**The first stable release (1.0.0) is blocked until all three roaming mechanisms work under Pipit.** Keep the 0.x prerelease scheme below. This is a hardware sign-off in addition to CI. Before proposing a stable release, link sanitized [E41–E44 results](checklist.md#first-stable-release) from the [compatibility matrix](compatibility.md). Require two compatible wired APs managed by the candidate build, a suitable client, and independent radio or endpoint evidence for each feature.

| Required feature | Hardware evidence |
| --- | --- |
| 802.11k Neighbor Report | A matched request and response containing a usable entry for the other AP. An empty reply leaves the requirement unmet. |
| 802.11v BSS Transition Management | An AP request and matching client acceptance, plus a separate matched refusal that Pipit respects. Record whether the client actually moved to the proposed target independently of the response. |
| 802.11r Fast Transition | Successful FT authentication or FT over the distribution system followed by successful FT reassociation at the target on the same mobility domain. |

Verify a documented fallback for legacy clients without weakening the configured security. Identify each supported model, hardware revision, firmware, band, WLAN security mode and client limitation. A limited AP may retain ordinary WLAN support. It cannot stand in for a pair that demonstrates all three mechanisms. Do not extend a pass to another edition or firmware without evidence.

Configuration switches, successful callbacks, advertisements, ordinary roaming, simulations and stock-controller trials alone cannot pass this review. Missing independent evidence leaves the requirement open. A green workflow does not grant release approval.

## Versioning and publication

The first planned public release is `v0.1.0`. The controller and LuCI ship together as `vMAJOR.MINOR.PATCH`. During 0.x, use a minor bump for features or breaking changes and a patch bump for fixes. GitHub marks every 0.x release as a prerelease. Starting at 1.0.0 follow semantic versioning for the public configuration and control interfaces. Package revisions (`PKG_RELEASE`) track packaging changes within a version. Reset them to 1 on a new upstream version.

1. Prepare a release pull request. Update `PKG_VERSION` in both package Makefiles, review changes to defaults, dependencies and migration steps, and refresh the versioned documentation.
2. After merging, verify the green commit on `main` and inspect the locally built packages. Review all tracked files and history for sensitive material. The manifest checks paths only. GitHub also distributes the tagged tree directly.
3. Confirm a public commit identity and GitHub noreply address, audit the staged source and inspect a private test build. Enable the release variable in repository settings only after reviewing the candidate. From that clean commit, run the following commands **only when ready to publish**.

```sh
version=$(tools/check-source.sh) &&
git tag -a "v$version" -m "Pipit $version" &&
git push origin "refs/tags/v$version"
```

With the opt-in enabled, a matching tag push rebuilds everything and publishes automatically after all jobs pass. A mismatched or malformed version fails validation. Use `sha256sum -c SHA256SUMS` in a directory containing the downloaded assets. For a transient failure rerun failed jobs. If a code change is needed, release a new version and preserve the old tag.
