# Contributing to Pipit

Keep protocol changes, relevant tests and documentation together. Make runtime changes in C++17 and use the LuCI JavaScript framework for the web app. Headless operation must remain possible. Run `make test` before submitting changes. See the [build guide](docs/build.md).

Branch from `main` and open a pull request back to `main`. See [CI and releases](docs/releases.md) for required checks and versioning.

## LuCI interface

Use native LuCI styles and components whenever possible. Follow the patterns in LuCI’s own views for forms, tabs, tables, row actions, dialogs, polling and Save & Apply. Let the active theme control appearance. Use LuCI’s polling indicator for pause and resume across tabs.

Keep custom markup and CSS scoped to Pipit features that need them, such as the topology map. Check narrow screens, light and dark themes, empty lists and the stopped controller state. Add regression coverage in `tests/view.js` and update both Chinese translation catalogs when changing user-facing text.

## Reporting device behavior

Use the [hardware test stages](docs/compatibility.md#recording-a-hardware-result) to report progress for each model and firmware build.

Follow [Submit a run](docs/testing.md#submit-a-run) to append a sanitized run to the AP model file and link that run from the compatibility matrix. See the [worked example](docs/reports/example.md) for a failed join and blocked stages.

Report the model family, hardware revision, firmware version, driver, failing phase and expected result. Distinguish a synthetic test from an observation on hardware. Prefer a minimal synthetic fixture that reproduces one event.

Use an isolated network and a device you control. Keep captures, firmware, configuration backups, screenshots and personal notes in a restricted directory **outside the checkout**. Do not paste raw browser exports, station lists, logs, API responses, private keys or session tokens into issues.

Replace every identifier consistently. Use names like ExampleLab, locally administered MACs like 02:00:00:00:00:01, documentation addresses like 192.0.2.1 and 2001:db8::1, and times relative to the start of the test. Check filenames, embedded metadata and the full patch as well as visible text. Never submit a real password, even in an example.

## Preparing a public source archive

Review the file list in [tools/source-files](tools/source-files). Add new public source files deliberately. Run `make source` from a clean checkout and inspect the archive contents before distribution. The helper omits build products, refuses symlinks and normalizes archive ownership and times. It cannot detect every personal identifier in an included file. Check staged files and repository history separately before publishing any repository.

Contributions follow [GPL-3.0-only](LICENSE). Retain third-party attribution and document the source and license of newly imported code.

## Pre-push privacy check

Stage only reviewed files. Run `tools/check-source.sh` followed by `tools/audit-source.sh` with Node.js and Gitleaks 8.30.1 on PATH. The second command compares the archive with the index, checks license notices and looks for sensitive files, identifiers and credentials. Review the candidate manually too. CI checks happen after a push. Verify author, committer and annotated tagger identities before publishing.
