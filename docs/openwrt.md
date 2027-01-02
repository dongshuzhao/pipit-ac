# OpenWrt and ImmortalWrt

Use a spare AP, an isolated interface with an IPv4 address and a separate management path. Back up AP settings first. Discovery identifies devices by reported MAC and IP. The controller does not independently verify AP ownership. Keep the control network trusted.

## Start passively

Build and install [the packages](build.md) for your target. The controller runs without LuCI. The optional app appears under **Network → AP Controller**. If rpcd was already running when you installed the package, restart it to load the plugin.

Run `pipit-ac --check-dtls` to exercise the installed binary offline. See the [DTLS guide](testing.md#diagnose-a-dtls-join) if the self-test or an AP handshake fails. Both read-only Details and Manage → Diagnostics show the latest handshake information. The default session protocol is [DTLS 1.0](#dtls-version).

The package ships with the service disabled and discovery_only enabled. For an isolated lab bridge named br-lab, the corresponding UCI section in `/etc/config/pipit` is

```uci
config controller 'main'
    option enabled '1'
    option interface 'br-lab'
    option discovery_only '1'
    option dtls_version '1.0'
    option grace '15'
    option retention '7'
```

Replace br-lab with an existing Linux device. Pipit does not create interfaces. Use wired access to validate and start the service.

```sh
pipit-ac --uci --check
/etc/init.d/pipit start
pipit-ctl status
```

Use `/etc/init.d/pipit enable` separately if the service should start at boot. The UCI flag and boot registration are independent. A pending device gets no discovery reply. In discovery-only mode even previously adopted APs receive no response.

## Follow an OpenWrt network

In **Controller → OpenWrt network**, select the logical interface for the wired APs from **Network → Interfaces**, for example `lan`. Pipit follows its device and IPv4 address. **Use direct device** lets you enter a Linux device such as `br-lan` manually. An unavailable network stays selected until you change it.

Set `option network 'lab'` to use the logical network named lab in OpenWrt. This takes precedence over `option interface`. Start the service through its init script so it can wait for the network to obtain IPv4. A change to the active device or IPv4 address restarts Pipit, which interrupts the controller session. When the network loses IPv4, the daemon stops and resumes when it can bind again.

Configurations that select a Linux device directly still need a restart after an address change. The logical-network lifecycle has been simulated and awaits router validation.

## Add a wired AP in LuCI

Open **Overview → Add new AP** for a short wiring guide. It works before the first AP appears. If the AP has a FAT/FIT switch, follow the printed label and set it to **FIT** (managed mode) before connecting power, including PoE. Connect the Ethernet uplink to a LAN port on the router or a switch port on the controller network. Check the link and use compatible PoE or the AP’s supported supply.

When discovery finds an AP, **Review pending APs** on Overview or in the guide opens **Access points** on the first page of **Pending** and clears the old search. Compare the AP with its label. A read-only user can inspect **Details** and ask an administrator to adopt it. If the controller is stopped or in **Discovery only**, an administrator can open **Controller** to review settings. The guide never enables the controller, changes modes or adopts a device.

For an authorized active join, use **Manage → Adopt AP**. The default **Probe** starts a join without provisioning. Check the [mode and its effects](#choose-a-mode) before proceeding.

## Choose a mode

| Mode | Behavior |
| --- | --- |
| Probe | Participates in discovery, DTLS, join and event acknowledgements. Suppresses provisioning, station approval and AP commands. |
| Legacy | Sends type 9 settings for radio 1, slots 1–4. Maximum 16 clients per SSID. |
| Modern | Sends type 99 and a compressed wireless section. Up to seven slots per band. |

Probe is active and may affect controller selection. Disable discovery_only only after checking the segment and saved adoptions. Commit settings and reload. New adoptions default to Probe. Changing mode ends the current session and may require rediscovery.

```sh
uci set pipit.main.discovery_only='0'
uci commit pipit
/etc/init.d/pipit reload
pipit-ctl adopt 02:00:00:00:00:01 probe
pipit-ctl status
```

Example identifiers here are synthetic. Use your AP identity. Check the session phase, received element IDs and log messages before proceeding.

## Configure a lab WLAN

Add a section for each band to the same UCI file. Supply a unique test passphrase privately and keep file permissions at 0600. Never reuse the example value.

```uci
config wlan
    option profile 'default'
    option slot 'radio1_wlan1'
    option ssid 'ExampleLab'
    option key 'REPLACE-BEFORE-USE'
    option auth 'wpa2'
    option cipher 'aes'
    option vlan '0'
    option max_sta '12'
    list aps '02:00:00:00:00:01'
```

A profile applies to assigned APs. An empty AP list permits every assigned AP. The default profile is always included. A collision moves the additional entry to a free slot on the same band. Disabled entries reserve slots. Use radio1 for 2.4 GHz and radio2 for 5 GHz. Enabled SSIDs accept 1–32 bytes and passphrases 8–63 bytes. VLAN 0 selects untagged traffic. A nonzero VLAN requires separate network setup. A zero max_sta selects a driver default of 16 or 100.

Modern mode supports optional radio sections. Omit them during initial testing. A radio section with an AP MAC overrides a shared section for the same band. Radio defaults can differ from existing AP settings. Legacy skips radio overrides and country commands.

```uci
config radio
    option radio '1'
    option ap '02:00:00:00:00:01'
    option radio_max_sta '16'
    option dtim_period '2'
```

After editing, run `pipit-ac --uci --check` and `/etc/init.d/pipit reload`. Reload may immediately change managed APs. Restart after a management address change. Use Preview in LuCI or run

```sh
pipit-ctl preview 02:00:00:00:00:01 legacy
```

If Pipit cannot save an adoption, assignment, driver change, name, default LED, country or removal, check storage space and permissions before retrying. These edits are saved before any related AP command is queued. A failed checkpoint after an AP acknowledges a WLAN deletion ends that session. Review the retained removal in Preview before reconnecting. A second deletion may be necessary because the controller cannot verify the AP's current state independently.

LuCI uses the driver's slot limits and a unique band from a connected AP's join report. Discovery-only limits and ambiguous bands leave the assignment uncertain.

Preview displays the full join plan without keys. To apply legacy settings to the isolated AP, run `pipit-ctl driver 02:00:00:00:00:01 legacy`. Verify the result for each slot and test the actual SSID with a client. Keep a rollback path. The status API reports the outcome of the most recent daemon reload as `config_reload`. **Apply** in the AP list tracks provisioning. **Manage** shows the latest AP command result and the negotiated DTLS details for the current session. LuCI flags failures and the system log provides details. A failed preflight check is reported by the init command before it signals the daemon. A successful reload or AP acknowledgement alone cannot establish that a WLAN took effect.

## Operations

- `pipit-ctl status` and `ubus call pipit status` include APs, sessions, stations, counters, the latest 40 events and a journal summary.
- `pipit-ctl activity AP` and `ubus call pipit activity '{"identity":"AP"}'` read one [adopted AP’s hourly connectivity](#ap-activity). Replace `AP` with its exact identity from status.
- `pipit-ctl events` and `ubus call pipit events '{"limit":64}'` read the newest page of the shared [event journal](architecture.md#event-journal). To continue, pass the returned `next` as `pipit-ctl events 64 "$cursor"` or the rpcd `cursor` field. The same read permission as status suffices. Stop on an empty `next`. Check `gap` and `stale` before treating a read as complete. Only 1,024 events fit, and a restart empties the journal.
- `pipit-ctl watch` subscribes to [association changes](architecture.md#association-stream) locally. Keep its output private.
- `pipit-ctl associations` returns [mapped joins](architecture.md). Status and downloaded events contain device identifiers.
- `pipit-ctl ACTION IDENTITY [VALUE]` supports preview, adopt, driver, assign, reapply, rename, client_name, led, default_led and country. Assignment takes comma-separated additional profiles.
- Forget, reboot and factory_reset require the AP identity again as the value. Reset may erase settings. Forgetting an AP cannot restore the previous configuration. Scheduled reboots use UTC and skip busy, offline and probe devices.
- On failure inspect the error and slot results before reapplying. Reapply sends the desired settings again and retries removal of WLAN slots remembered from older configurations. Review the preview before managing an AP whose slots were changed outside Pipit. Reapply cannot restore the previous running configuration. Older APs may fail to negotiate DTLS with the host's OpenSSL policy.

## AP names

An unnamed AP appears in Pending, Overview and `pipit-ctl status` with its model, a hyphen and the last four MAC digits in uppercase, for example `TL-AP306I-PoE-00FE`. If the model is unknown or too long for the 50-character name limit, Pipit uses `AP-00FE`. The full MAC remains available to distinguish identical names.

**Details → Overview → Model source** explains the label. An AP that sends only a number during discovery may report its product name when it joins. Pipit reads [the AP's own database report](protocol.md#ap-product-names) without requiring a catalog entry. An exact discovery match for the [AP306I](compatibility.md#ap306i-discovery-hint) or [XAP1800GI](compatibility.md#xap1800gi-discovery-hint) can supply a fallback. If reports disagree, check the printed label before selecting a driver. A displayed name or an icon establishes no hardware capability.

Set **Access points → Manage → Local name** and choose **Rename** to save a custom name on the controller. Clear it to restore automatic naming. Automatic names follow the current display model and require no AP command or saved alias. Status marks them with `name_automatic`. Avoid sharing generated names in reports because they contain part of the MAC address.

When an older controller omits the model source, LuCI can show **Inferred from current Join profile** for the [XAP1800GI V1 on 1.0.11](compatibility.md#xap1800gi-discovery-hint). This only affects the displayed model, icon and automatic name. The controller's status can still show a generic name. LuCI drops this hint when a new status no longer matches, and respects an explicit unknown or conflict from newer controllers.

## AP groups

Open **Access points → Manage groups** as an administrator, even before adopting the first AP. Enter a name and choose **Create group**. Select an adopted AP, choose a destination and press **Move AP**. This also works for offline APs, Probe and saved adoptions in Discovery only. Pending APs appear in **Default** until adoption. The manager counts adopted APs. Select **Rename** to keep the same members or **Delete group** to return every member to **Default**. Choosing **Default** as the destination moves one AP back.

Group edits save immediately on the controller. They do not require **Save & Apply**, change wireless profiles or send AP commands. A custom group can share a name with a wireless profile. Group names can contain up to 50 characters. Choose distinct names, avoiding blank names, the reserved Default label and duplicates that differ only in ASCII case. A controller can have up to 64 custom groups.

With at least one custom group, both roles can filter Overview, Access points, Clients, recent moves, Roaming diagnostics and Events. Each list keeps its own filter. Overview filters the map, assignments and traffic together. Controller health and pending-AP notices stay global. Recent moves use the current AP. Events use current membership at either end of a move. A group filter changes only the rows on screen. It leaves the event export, matching peers and shared roaming scope intact. Removing the last custom group hides the group columns and filters.

### Headless group management

Use `pipit-ctl` or `pipit-ac ctl` on the controller host. The example below assumes creation returned `g1`. Use the actual ID in `group` from the response or in `status.ap_groups`. The device field `ap_group` holds the ID or `default`.

```sh
pipit-ctl group_create 'First floor'
pipit-ctl group_move "$AP" g1
pipit-ctl group_rename g1 'Main floor'
pipit-ctl group_move "$AP" default
pipit-ctl group_delete g1 'Main floor'
```

Set `AP` to the adopted identity from your private status. Deletion requires the current name as confirmation. The OpenWrt `pipit.action` method uses the same action names with `identity` and `value`. For creation use an empty identity and the name as the value. For the other actions use the two command arguments in order. Success returns `ok`, the group ID and `delivery` set to `none`. Monitoring permission allows viewing and filtering only. Keep group names and membership private.

## Batch configuration review

1. Edit **Wireless networks**, **Radio overrides** or **Controller**. Save the row dialogs to update the shared draft. Immediate actions such as changing an AP's profile assignment remain separate.
2. As an administrator, choose **Access points → Review changes**. Pick all adopted APs, individual APs or a group. Choose **Compare changes**. This reads the draft and controller state without saving or sending AP commands.
3. Expand the APs under review. Check **Also affected** for changes beyond the selection, including inherited settings, removed profiles, schedules and recovery after an earlier failure. The current column shows running configuration. Actual AP settings can differ. A private edit is flagged without displaying its value.
4. Resolve blocked items before proceeding. **Ready** means eligible under the controller checks. **Unchanged** compares values, even when a full reload may repeat a step. **Skipped** explains why an item has no immediate delivery. An offline AP may receive the settings on a subsequent join. A port count provides no jack map or VLAN evidence. Ethernet edits remain preview only.

**Save & Apply is global.** It includes pending changes elsewhere in LuCI, including changes outside Pipit. The selection only organizes the comparison. Check the global changes indicator. The Pipit footer opens this review when APs are adopted. **Save** alone still stages the whole draft. If the inventory, session, capabilities, running configuration or draft changes, review again. If the second check stops after staging, inspect the pending changes before deciding whether to keep them. LuCI cannot lock other writers or prevent changes made through other tools.

After applying, open **Access points → Last reload results**. Both roles can inspect the most recent accepted reload in RAM. It may have come from another administrator. A rejected reload leaves earlier results visible. Check each step, especially removal followed by replacement. Sent means local transmission. Acknowledged means a matching positive reply. A failure can leave earlier changes active and later steps skipped. A fresh AP report may independently confirm a changed channel only. WLAN traffic, other radio fields and client service remain unverified. A controller restart clears this evidence.

### Headless batch review

On the controller host, `pipit-ctl batch_review < review.json` (or `pipit-ac ctl batch_review`) compares a complete projected draft with the running controller. The dedicated rpcd method `pipit.batch_review` takes that JSON as its `value` string and requires settings write permission. Only the review uses this format. Never install it as controller configuration.

```json
{
  "selection": {"all": true},
  "rows": [
    {"type": "controller", "interface": "lo"},
    {"type": "wlan", "profile": "default", "slot": "radio1_wlan1",
     "ssid": "ExampleLab", "vlan": 100, "credential_changed": false},
    {"type": "radio", "radio": 1, "channel": 6}
  ]
}
```

Use this fictional example only in a loopback fixture. Omitted sections in a complete draft can imply removal. Replace `selection` with `{"group":"default"}`, a custom group ID in the same field, or `{"aps":[...]}` with adopted identities from private status. UCI-shaped input uses a `values` object instead of `rows`, with section IDs as keys and `.type` on each section. Include every WLAN, even disabled ones. Omit keys and admission lists. Set `credential_changed` on each WLAN and use `policy_changed` for a changed admission list or `binding_changed` for a changed controller binding. These are change markers, never proof of valid credentials. LuCI supplies them from the local draft and pending UCI edits.

Each entry in `targets` indexes a comparison in `plans` using its zero-based `plan` value. Unselected adopted APs without changes are listed in `unaffected`. Review all targets and check `blocked`. The result is private and has no apply token. Run [E48](testing.md#batch-configuration-review) for a self-contained demonstration.

## AP activity

Open **Access points → Details → Activity** on an adopted AP. Monitoring users and administrators can read the same history. Use **Refresh activity** to update the snapshot. The controller tracks management sessions even when LuCI is closed. The first line shows the observation time and current connection state. The current hour is still partial and appears separately.

Each cell shows the starting hour in UTC and a symbol. The 14-day window contains 336 completed hours and can begin or end partway through a calendar day. Focus or point to a cell for the exact interval. The start is included and the end is excluded.

| Symbol | Meaning |
| --- | --- |
| ✓ | Connected throughout. A fresh management session had reached Run, including in Probe. |
| ! | Interrupted. The controller observed both connected and offline states. |
| × | Offline throughout. No active management session reached Run during this covered hour. |
| ? | Unknown. Part or all of the hour lacks coverage, including time before adoption, a restart, a clock gap or Discovery only. |

Tab to the grid. Left and Right move one hour, Up and Down move a day, and Home and End select the oldest and newest completed hours. Enter or Space opens **Events** for that AP and hour. A quiet WLAN has no bearing on these states. The view cannot establish physical link uptime, forwarding or client service.

An hour opens a fresh journal snapshot filtered by the exact AP, including both ends of moves. Times in this view use UTC. If events may have expired or coverage is unknown, review any retained rows and the warning. A covered hour with no matching events has its own message. **Return to event list** restores your usual filters and page within the new snapshot. Full downloads are available only from the ordinary list. [Hourly summaries](architecture.md#ap-activity) can outlast the shared journal. Both are lost on controller restart.

## Event history

Open **Events** to read up to 1,024 records from the [RAM journal](architecture.md#event-journal), newest first across all categories. The read-only monitoring role can use this page. Each request reads at most 64 records. A normal status poll only checks for changes using the existing status response. Choose **Refresh history** to bring in newer events. Until then, pages and filters stay on the same snapshot.

- Search across the entire snapshot or combine category, severity, AP and client filters. Names come from the status available when the snapshot loads. Use a MAC address for a precise match or for a device no longer listed. An AP filter includes moves from that AP as well as moves to it.
- Open **AP events** from AP Details or **Client events** from **Clients → Details**. **Roaming → Movement history** shows retained moves, including earlier changes and disconnected clients. Select **Between APs** or **Within one AP**. **Recent moves** still shows the latest change for each current binding. Neither view establishes which roaming protocol a client used.
- **Details** shows the recorded endpoints, slots and available decision information. A sample alone cannot confirm a join. Admission is a controller decision. Check authentication and connection results separately.

**Download events** asks for confirmation and saves every record in the loaded snapshot, including filtered-out rows. Later arrivals are excluded. Keep the JSON file private. It contains device addresses and timestamps. LuCI keeps the window in page memory and never saves history to the router.

If older events are overwritten during loading, LuCI shows the verified rows and the missing count. An incomplete read blocks the full download. Refresh to try again. Restarting the controller clears the journal. If polling pauses long enough for status to expire, resume it and refresh history.

With an older controller that lacks the journal summary, only the latest 40 status events are available. A separately confirmed recent-only download carries `complete: false`. If the controller advertises a journal but rpcd cannot read it, check the installed packages and the monitoring permission. The recent view remains available without a download.

## Moving from the earlier preview

Pipit uses a new service, configuration namespace and state directory. Stop and disable any earlier controller before starting Pipit. Do not run two controllers on the same interface. Preserve older configuration and state privately for rollback. Recreate settings under `/etc/config/pipit`, review profiles and adopt in Probe. No automatic credential, key or adoption migration occurs. Back up `/etc/pipit` and the UCI file together.

## Privacy and permissions

The read-only `port_preview` method is reserved for administrators alongside **Manage**. It grants no UCI permissions. LuCI sends pending choices directly to the comparison and never loads the optional CLI draft package.

For monitoring, grant only read access to the rpcd group `luci-app-pipit`. It includes station addresses, SSIDs, aliases, AP activity, events and wireless traffic reports. It grants no UCI access. Administrators need read and write access to both `luci-app-pipit` and `pipit-settings`. Even read access to `pipit-settings` exposes wireless keys. Check other grants including wildcard and generic UCI access before delegating monitoring.

The packaged service restricts the configuration file to mode 0600 and its state directory to 0700. System upgrade backups can contain Wi-Fi keys, the controller private key, AP identities and client aliases. Store backups encrypted with restricted access. Keep diagnostic databases, status snapshots and event exports out of public reports.

## Manual AP firmware updates

In LuCI, open **Access points → Manage** or run `pipit-ctl status` to see the model, hardware revision and firmware version last reported by the AP. Missing fields mean the AP did not supply them. Pipit makes no online firmware requests.

Use the manufacturer's supported update procedure for that exact AP model, hardware revision and operating mode. Verify the device label before selecting an image. Pipit cannot upload or install it. OpenWrt sysupgrade updates the router itself and must never receive an AP image. After the AP returns, check a fresh discovery report and confirm client connectivity.

## Editing from LuCI

LuCI loads a local display catalog once on demand for the Overview topology, Access points tab and AP selectors. The read-only **Details** button shows reported capabilities and hardware reference data. **Manage** is reserved for administrators.

**Manage → Ethernet ports** compares the current Join count with discovery and exact firmware hints. An undisputed current Join count of zero hides this tab. If the reports disagree, check the model, hardware revision and firmware before relying on the count. The [read-only inventory](testing.md#read-only-ethernet-inventory) refreshes with status polling. It cannot identify individual jacks, establish supported modes or show a configured VLAN.

Model and listing comparisons ignore case and normalize whitespace, PoEDC spelling and trailing hardware versions such as V2.0. They require the entire name. For icons alone, LuCI also tries the model without the TL prefix or power suffix, then a family sharing the series, last model digit and chassis letters. A family needs at least two distinct models with unanimous icons. Conflicts and unknown families use the generic icon. These fallbacks never provide specifications.

LuCI displays XAP1807GC-PoEDC as XAP1807GC-PoE/DC, following both published listings. The AP table and selector accept both spellings for search. The controller keeps the reported model string for device operations. This display rule does not change firmware filenames or other models.

**Firmware advisory.** For the [three reviewed builds without a template entry](compatibility.md#protocol-findings-by-model), **Details** and the Modern confirmation recommend Probe. **Preview** also warns if the planned commands include element 118. This check requires the full model, hardware revision and firmware string. A conflicting capability report suppresses the match. It works without the optional icon data and never selects or blocks a driver. An absent warning leaves support unknown.

**Power reports.** Details shows the per-radio range and default where available. Some reports include an additional range. Both scales are raw and stay separate from the relative level in Radio overrides.

The catalog is the Pipit AP handoff v1 snapshot of TP-Link China listings. AP details put reported model, hardware revision, firmware and capabilities first, with published hardware specifications shown separately. A model shared by several editions shows common values unless the AP identifies its edition. Catalog PHY rates are published radio speeds. The Clients tab shows reported link speeds. Pipit uses neither catalog edition labels nor reference specifications to provision an AP or set client limits. The controller also runs without the catalog.

The topology map shows controller relationships. Each AP card shows the session endpoint or, without a session, the most recent IPv4 or IPv6 discovery address for up to 120 seconds. **Last IP** marks an offline observation. After restart, wait for fresh discovery. A live peer retains its endpoint until disconnect or idle expiry. See [session routing](protocol.md#session-routing-and-address-changes). Expand an AP to see its networks and clients. Each SSID heading lists its bands once. Each client appears on one line with its latest reported signal when available. Open **Clients** to check a client’s individual band. Physical switches, mesh parents and uplink paths are unknown.

**Wireless traffic by AP** uses the last radio report when the number of distinct radio IDs matches the current join report or, in its absence, the configured radio count. Otherwise it sums recent client reports and shows how many connected clients contributed. These sources are never added together. Both expire after two minutes. A dash indicates missing data.

When available, **Access points → Details → Traffic → AP statistics** shows a snapshot of the measured channels, load, rates, WLAN client counts and interval counters. Reopen Details for a new snapshot. The IDs come directly from the AP. Compare them with the physical AP before assuming they match the configured slots. **Manage → Preview** shows the merged radio settings for a planned type 118 command, including inherited defaults. A Wi-Fi 7 warning means that MLO is outside this template.

**Multi-link requests** appears in Details when the AP reports a Wi-Fi 7 multi-link association attempt. Rows sharing the same device address belong to one request. These rows expire after two minutes and never add clients to Overview or create an association for DHCP.

The matrix uses one row per adopted AP. Matching SSIDs share one heading with separate band columns. CH shows the configured channel on Modern APs, which may differ from the live operating channel. Legacy and Probe omit this value. Columns distinguish enabled assignments by effective slot, SSID, VLAN and security code. A network moved to another slot by profile merging can appear in two columns. Counts use connected client reports for each slot. Green highlights any positive count. The client limit applies to the whole radio and may span multiple SSIDs. A dash means unassigned. An offline AP retains its assignments without a live count. Assignments describe controller intent and do not confirm what an AP broadcasts.

LuCI opens Overview on the first visit and remembers the active tab on reload. List headings stay fixed when you search or filter. **Results** beside the controls shows matches and the total when they differ. In Controller, [choosing a network](#follow-an-openwrt-network) shows its resolved device in a disabled field. **Use direct device** restores the manual setting.

LuCI’s **Refreshing / Paused** indicator controls automatic updates across all AP Controller tabs. Pipit requests live data every 10 seconds. Pausing and resuming updates preserves unsaved edits. After 30 seconds without fresh data, LuCI hides the pending AP shortcut, clears live roaming data and expires the channel preview.

In **Details → Overview**, AP-reported capabilities appear above the hardware catalog reference. The Features table compares support by band. A dash means the AP omitted a value. A feature is hidden if no radio reported it. Diagnostics, Traffic and Multi-link requests appear only when the AP has corresponding data.

In the wireless editor, **General settings** covers the SSID, bands, profile and AP selection. **Security** groups authentication, passphrase, cipher and group key interval. **Advanced settings** contains VLAN, client limit, visibility and isolation. **Availability and admission** controls schedules and client access. In the radio editor, **Weak signal controls** pairs each setting with its threshold. Switching tabs preserves edits. Validation selects the tab containing an invalid field and focuses that field.

Under **Advanced settings → VLAN**, new networks start at **0 (Untagged)**. Pick a local VLAN or type an ID from 1 to 4094 in the list and press **Enter**. You can always enter an external switch's ID or return to Untagged. A saved ID stays selected even if it is missing from the list. Both bands share the same ID.

LuCI groups readable OpenWrt bridge VLANs and 802.1Q devices by ID. For example, `100 guest (br-lan.100) / br-lab.100` shows two devices with VLAN 100. Network names appear only for unambiguous device matches. Suggestions skip zero-padded configuration IDs to avoid ambiguity. Pipit treats manual input as decimal and saves only the number. Suggestions are optional and use existing permissions. Verify the AP uplink and switch separately before applying a tag.

Search fields suggest existing values as you type. You can type a partial IP or MAC address to filter results. In the wireless and radio editors, choose an AP from the list or enter its MAC address and press Enter, even before adoption. An exact displayed IP address can select an adopted AP only if no other displayed AP, including a pending one, reports the same address. Check the MAC before saving. Assignments store the MAC and do not follow IP address changes. Replacement requires a compatible adopted AP. Direct binding suggests device names from OpenWrt and accepts a custom device name.

Wireless networks, Radio overrides and Controller share a draft. **Save** in the wireless, radio or assignment dialog updates this draft. **Dismiss** discards that dialog’s edits. The page footer’s **Save** stages all three panels in UCI. **Reset** discards unsaved edits in all three panels. **Save & Apply** also applies unrelated changes already pending in LuCI. Review the global changes indicator first. AP management actions such as assigning profiles remain immediate. In the Manage dialog, select **Assigned wireless networks** to review SSIDs and apply profiles. **Diagnostics** contains hardware and firmware versions, session counters and radio reports. Select **Maintenance** for configuration and power actions. Reboot, factory reset and forget require the displayed AP identity.

- Choose **Both bands** on a compatible Modern AP to share one SSID, security policy, VLAN and target list across 2.4 and 5 GHz. Switching to one band removes the other assignment on apply. **Add on other band** creates an independent record. Existing records stay separate even if the SSIDs match. Leaving the passphrase blank during an edit preserves the existing key.
- For a shared network, set `option slot 'radio1_wlan1'` and `option slot_5g 'radio2_wlan3'` in the same WLAN section. The slot numbers can differ. Upgrade the controller and LuCI together before using this option. Exclude Legacy APs from the assignment.
- A profile reserves its slots before AP filtering, including disabled entries. Across profiles the controller can move collisions during merging. LuCI checks known overlapping targets to avoid that relocation. Unknown devices and future profile changes can introduce conflicts. Resolve flagged assignments before saving. A fresh UCI comparison detects intervening edits but cannot lock other writers.
- Radio overrides inherit individual fields from the shared rule and then the controller template. Explicit Off overrides On. Only Modern sends these settings. The planner uses online Modern APs, configured channels and reported client counts. The planner assigns the busiest radios first, adding one unit per radio plus one per client. When weights tie and every selected channel has a fresh load sample, it prefers the lower peak reported load. Otherwise it breaks ties by configured channel, then pool order. Measurements require a matching join report and a radio sample less than 120 seconds old. It performs no RF scan or regulatory check and writes no settings.
- English is the source language. LuCI selects the installed translation for its current language. The SDK builds Simplified Chinese (`luci-i18n-pipit-zh-cn`) and Traditional Chinese (`luci-i18n-pipit-zh-tw`) separately.

## Ethernet access VLAN preview

Under **Access points → Manage → Ethernet ports**, the AP inventory stays read-only on every currently reviewed build. A count cannot establish physical jack order, current VLANs or support for changing them. With an undisputed positive Join count, expand **Try an offline example** to use two fictional jacks. The example always uses the same independent sample, regardless of the selected AP.

Choose **Access VLAN** and select a local suggestion or enter 1–4094 and press Enter. Suggestions come from the same optional network information as the wireless editor. Only the number enters the draft. The uplink and switch path must carry that VLAN independently. **Default LAN** has no VLAN ID. It is distinct from access VLAN 1. Returning a bound jack to Default LAN requires verified clearing support.

Review the pending changes and choose **Preview changes** to compare the complete current and proposed maps. Reverting a row removes its edit. Switching tabs keeps the draft. A changed session or inventory, expired status or closing the dialog discards it. These controls have no Apply action and never stage UCI changes.

### Headless preview inputs

`pipit-ctl port_preview TARGET` reads a dedicated draft on stdin. In a source checkout use `build/pipit-ac ctl port_preview TARGET`. With `--config FILE`, read the draft directly from a file. For example, the complete standalone draft for one edit is

```json
[{"type":"ethernet_port","ap":"example-panel","jack":1,"mode":"access","vlan":100}]
```

For an existing isolated UCI draft, `pipit-ctl port_preview example-panel --uci` reads the optional `pipit_preview` package through `uci.get`. The equivalent section is

```uci
config ethernet_port 'first'
        option ap 'example-panel'
        option jack '1'
        option mode 'access'
        option vlan '100'
```

The package is separate from the daemon's `pipit` configuration. Pipit never creates or writes it. For [offline testing](testing.md#ethernet-access-vlan-preview), pipe the exported UCI `values` object from the lab example into the CLI. No OpenWrt service is needed for either stdin format.

Supply up to four unique front jacks on a single target in at most 8 KiB. Omit unchanged jacks. For `default`, omit `vlan`. An empty array requests the original map. The three reserved `example-*` names select fixed synthetic fixtures and bypass the daemon. A managed AP identity uses only the controller's current local evidence. Inspect `state` and `reason` for a blocked preview. A successful comparison returns `ports`, `changes` and `preserved_slots`. Neither path sends a device command.

## Roaming

Open **Network → AP Controller → Roaming**. Select any combination to check the connected access points and their confirmed Wi-Fi networks. Use [View shared scope](#shared-setting-scope) to include other managed assignments and offline APs.

| Option | What a compatible device can do |
| --- | --- |
| **802.11k** | Find nearby access points using a neighbor list. |
| **802.11v** | Receive a suggestion to switch. The device can decline. |
| **802.11r** | Switch faster when the device and both access points support fast handoff with the chosen security mode. |

This is a local preview. Pipit cannot read or change live roaming settings. An unchecked option skips its check. Feature choices survive polls and tab changes until reload and never enter Save & Apply. Read-only users see advice for all three features without switches. See the [plan for live settings](../PLAN.md#luci-roaming-and-radio-planning).

**Reading the advice.** Check the names beside each option. An exception can apply to one network and band, such as a guest network using mixed WPA2/WPA3. Keep your network secure. A missing warning cannot establish compatibility. If an AP reports conflicting information or only a related software version has been reviewed, check the exact version on the AP. A second wired AP on the same network is needed to test handoff.

**Recent moves** shows the latest confirmed change for each connected client, newest first. The name below the client is its current Wi-Fi network. The previous network name is unknown. A change may be between bands or networks on one AP. Open **Details** for the previous and current assignments, move count and age in seconds. A move alone cannot confirm fast roaming. Counts can differ from the [offline same-network analysis](testing.md#e22--roaming-baseline).

**Roaming diagnostics** expands on demand. Large groups link here using **View all in diagnostics**. Lists with more than ten entries include search and paging. For a long movement list use **Between APs** or **Within one AP** to filter the changes.

- **AP compatibility** separates Join flags, [firmware comparisons](roaming.md#compare-wired-builds) and hardware tests. A related build is a hint only.
- **[Two-AP WLAN check](#two-ap-wlan-check)** shows an example peer or a blocker. Choose two assignments for a side-by-side review.
- **WLAN compatibility** shows the selected checks for confirmed assignments. Probe, pending changes, failed provisioning and deferred schedules cannot supply a confirmed layout. Each band and slot remains separate even for identical network names. The AP’s actual primary network, active security and client support remain unknown.
- The [AP report tables](roaming.md#inspect-ap-reports) separate station triggers (88) from radio neighbor measurements (93). Select **Details** on a report to inspect the AP snapshot. A dash indicates missing data. An empty report can contain measured zeros.

**Channel planner** is the sole location reserved for network mode status and control. Both await verification. The local strategy only affects the planner preview. The name will change to **Radio optimization** when automatic power management is implemented. The current TX trial is manual.

### Two-AP WLAN check

The controller compares managed assignments after profile targeting, slot allocation and scheduling. Unsaved edits have no effect. An example peer is only one of the possible matches.

1. Select the features to check. Read-only accounts already see all three. Open **Roaming diagnostics → Two-AP WLAN check**. Larger lists support search, paging and the **Matching configuration** and **Needs attention** filters.
2. Choose **Use as source** on the intended AP, band and slot. Under **Matching peers**, choose **Compare** beside a slot on another AP. The list includes all eligible slots in that confirmed group. Two bands on the same AP cannot form a pair.
3. Read **Selected pair** from source to peer. The advice beside the feature switches now covers only these two assignments. Compare Join reports, the exact firmware or a labelled inference, and any build tests separately. Check the listed gaps for [E41–E43](testing.md#check-a-candidate-pair). The review sends no AP traffic and saves nothing.
4. Use **Change peer** to keep the source or **All assignments** to choose a new source and restore the full diagnostics. Closing the disclosure preserves a current selection.

Each poll resolves the AP identities and slots again, including on other tabs. Reordering is harmless. A new controller instance or AP session, changed public assignment, lost confirmation, split group, status error or 30-second expiry clears the choice. Review the new list yourself. Pipit never substitutes the example peer. Without current session details an example may still be visible while selection is unavailable.

For a headless check, read `roaming_preflight` in `pipit-ctl status`. Each array in `groups` represents one shared configuration. Choose two members with different `device` values. Look up the zero-based positions in **the same response's** `devices` array and find each `slot` in that AP's `networks`. For example, `[{"device":0,"slot":"radio1_wlan1"},{"device":2,"slot":"radio2_wlan3"}]` links the first AP's 2.4 GHz slot 1 to the third AP's 5 GHz slot 3. Positions can change on the next poll. A client's `alternative_slot` stays on its current AP.

| `state` | What to check |
| --- | --- |
| `candidate` | At least one group spans two connected, adopted APs with confirmed provisioning. Other slots can still have issues. |
| `need_peer` | Fewer than two APs have eligible assignments. Check connectivity, adoption, driver, schedules and profile selection. |
| `no_match` | At least two APs have confirmed assignments but none match across APs. Compare the settings on both ends. |
| `unknown` | No pair is established and some evidence is incomplete. Check AP status and refresh after provisioning or reconciliation. |

`issues` gives a reason per device or slot. `ssid`, `vlan` and `security` identify where comparison stopped against other confirmed APs. Security includes authentication, cipher and passphrase equality. The check returns no credentials or fingerprints. `no_peer` means there is no other eligible AP. Probe, inactive or scheduled-off networks, a failed configuration reload, an unconfirmed slot, pending or failed provisioning, a stale session or a deferred schedule can prevent comparison. Disconnected APs drop out. Missing preflight data leaves the comparison unknown.

Verify the actual radio state, coverage, client admission, VLAN forwarding and security separately. Compare the exact build, Join flags and hardware evidence on **both** APs. A candidate cannot establish support, activate settings or pass [E41–E44](testing.md#wired-roaming-validation).

### Shared setting scope

Choose **View shared scope** below the feature choices. A selected pair limits the comparison to two slots. An ordinary R5010 settings change uses one shared record across recipients. Other networks on those APs and APs with unrelated WLANs can also be affected.

1. In **Managed APs and WLANs**, choose **Outside the pair** to see everything beyond the two slots. Use **Other slots on these APs** and **Other APs** to review each group separately. The scope list also works without a pair. Search by AP or SSID, filter by band and page through longer lists.
2. Check **Ordinary delivery**. **Possible recipient** means that the current Join reported bit 25. Other controller checks can still exclude that AP. A clear or missing bit cannot establish that every BSS is unaffected. Review [how R5010 uses each flag](roaming.md#join-flags-and-control-delivery).
3. Check **Known limitations** and **Missing or conflicting evidence** for the selected features. For example, a guest network on the source AP may use mixed WPA2/WPA3. On the reviewed XAP3000GI builds, active SAE forces FT off. A different AP may have a direct FT setter that ignores changes. Neither limitation prevents the shared record from reaching the AP.
4. Recheck offline APs, schedules and unconfirmed slots when current evidence is available. A band without a listed WLAN still needs review. The controller inventory cannot establish which BSSes are enabled or whether the settings took effect.

The list uses the same status refresh as the pair review. A new snapshot replaces earlier evidence. Paused or unavailable status clears the results. Feature choices only select checks. Both roles can open the list without saving settings or contacting an AP. For offline review, use the [sanitized scope reader](roaming.md#preview-shared-setting-scope).

## Client movement

**Signal only** means the AP reported a client on a radio without identifying its WLAN. **Inferred WLAN** shows the single confirmed assignment when it matches that radio. The hint is for display only. It cannot verify a join, VLAN, move or permission to use the network. Overview distinguishes inferred counts from confirmed assignments. Open **Clients → Details → Client events** to check observations. This shortcut reloads an older history when status has reported new events. Normal polling keeps the open history pinned.

Under **Clients**, the AP name and SSID open the corresponding filtered lists when available. The first column shows the MAC address with an optional name below. A saved Pipit name takes priority. Otherwise LuCI looks up the MAC in OpenWrt host hints when permitted. A missing hint leaves the MAC alone. **Details → Rename** edits the saved name only. Clear it to use the hostname again.

The **IP** column shows IPv4 and falls back to IPv6 when IPv4 is unavailable. Both addresses remain searchable and appear separately in **Details**. Secondary lines show the AP group, tagged VLAN, movement hint and link speed when available. Upload (↑) appears above download (↓) in Kbps. Choose **Details** for first-seen time, evidence, retry and loss rates, and the previous AP, band, slot and age of the most recent mapped endpoint change. The count covers consecutive known bindings. A departure, session loss or reconfiguration breaks continuity. A move can reflect an SSID change. The reports cannot establish that a fast roaming protocol was used.

The four bars beside RSSI use the same display scale in Overview, Clients, Events, Roaming and AP details. In **Recent moves → Details**, the latest signal can be newer than the move. Readings from −127 to −76 show one bar, −75 to −66 two, −65 to −56 three and −55 to −1 four. Ranges show both endpoints. Missing or out-of-range values have no icon. The bars describe the reported sample, independent of warning thresholds and steering policy.

**5 GHz candidate** is advisory. A mapped 2.4 GHz client on a configured Modern AP must have used 5 GHz within the last 30 minutes of continuous observation. Its signal must have been at least −65 dBm in the last two minutes. The controller checks for a matching 5 GHz network definition on that AP and excludes deny-listed clients. This cannot predict 5 GHz coverage or verify spare capacity. No AP command or rejection follows from this suggestion.

## Modern radio overrides

In **Radio overrides**, choose the target and band. The preview uses the merged settings. A shared rule and a device override can each be valid on their own but conflict after merging. LuCI checks all drafts before saving and the controller checks the final configuration before reloading.

For example, the following UCI section selects a relative power level and a 20 MHz channel width on the 2.4 GHz radio of a single test AP.

```uci
config radio
    option ap '02:00:00:00:00:01'
    option radio '1'
    option mode 'bgn'
    option width '20'
    option power '6'
```

Omit an option to inherit it. The power level ranges from 1 to 10 and has no fixed dBm conversion. The [mode table](protocol.md#modern-radio-fields) lists the accepted names. Width accepts auto, 20, 40, 80 or 160. A, B, G and BG require fixed 20 MHz. Widths above 20 exclude channel 165. Only 5 GHz AC or AX mixed modes accept 80 or 160 MHz. Verify AP support and local radio rules separately.

Use 160 MHz only on an individual AP on channels 36–64. LuCI checks the live join report before offering this choice. The controller checks it again before applying. If the AP lacks a unique 5 GHz report confirming support after a restart, provisioning stops before sending settings. Select a narrower width and reload.

In **Access points → Details → Diagnostics**, channel comparison requires a fresh report, a configured Modern AP and an unambiguous join mapping. A difference is advisory. Missing evidence leaves the comparison absent. **Details → WLAN status** compares desired presence, the latest provisioning step for each slot and any matching radio and WLAN IDs in fresh statistics. Zero clients is a measurement. A dash indicates no evidence. Observed numeric IDs never grant ownership. They cannot verify the SSID, VLAN or security settings.

If the AP confirms a deletion but Pipit cannot save it, **Events** identifies the slot. Capture a sanitized snapshot before restarting. The lab field `recent_unsaved_deletes` lists occurrences in the last 40 controller events and clears on restart. An entry can remain after recovery. Check storage, permissions and Preview before retrying.

A rejected WLAN deletion stops the queue. Pipit retains the slot for recovery even if the earlier add may never have reached the AP. A repeated rejection can block later commands. Review the slot and verify AP state before retrying. A nonzero AP result alone cannot establish that the slot is absent. Pipit reports the unsigned 32-bit result as received. Local codes `-1` and `-2` indicate a missing or malformed result and retry exhaustion, respectively.

After a provisioning failure, inspect the failed step, completed commands and skipped commands. Preview the intended settings in **Manage** before choosing **Reapply configuration**. This retries the full desired configuration and can interrupt service. It cannot restore an earlier configuration automatically.

## Optional Legacy association reports

**Lab use only.** On the wired TL-AP306I-PoE V3.0 with **1.0.9 Build 20200812 Rel.2603**, a radio signal report alone cannot tell Pipit which of two WLANs a client joined. The optional R5010 reporting setting requests association and departure events for the AP. **New connections on every WLAN can depend on timely controller replies.** Review the admission rules first and arrange local access to the AP for recovery. Leave this off on production networks.

The controller list `legacy_report_aps` is empty by default. For an authorized trial add one `list legacy_report_aps '02:00:00:00:00:01'` entry under `config controller 'main'` using the test AP's own identity. Standalone JSON accepts `"legacy_report_aps": ["02:00:00:00:00:01"]` in the controller section. These examples use an invented AP address. The list accepts up to 256 distinct unicast addresses.

Loading the list sends no immediate command. Pipit checks it on the next Join under Legacy, together with the [exact live profile](protocol.md#legacy-association-reporting). Probe and Modern never request it. Removing the entry and reloading prevents further requests. The AP may retain the setting in RAM even after a controller rollback. Follow the [two-WLAN check](testing.md#two-wlan-association-check) and arrange a manual power cycle with the operator if recovery requires it.

On this panel, **Clients → Details** shows the age of a radio report separately when it keeps a confirmed client visible. The WLAN comes from the last association. After a fresh Join without the option, Pipit can still use incoming signals to keep an independently reported association visible on a single confirmed managed WLAN. This sends no reporting request. A radio report cannot identify a change between WLANs on the same band. Check the client itself if the network is in doubt.

## Experimental client admission

In **Controller → Client admission**, add a client MAC to decline new single-link associations on managed APs. The controller section accepts repeated UCI entries such as `list deny_mac '02:00:00:00:00:ab'`. Standalone JSON accepts a `deny_mac` array. Use at most 256 unique unicast addresses. Remove an entry and apply to stop declining requests. No AP reprovisioning is required for this change.

This rule only operates when the AP asks Pipit for an association decision. It excludes Probe mode, multi-link requests and AP-local decisions. Existing clients stay connected. **Details** counts refusal responses during the current session. Verify enforcement with a separate client before relying on the result. A client using a different MAC will have a different identity.

The controller and wireless network admission lists suggest addresses from Pipit’s **Clients** tab, including retained records. Names and IP addresses help identify devices. Only the MAC address is saved. Use the address the device uses on the target SSID, since private addresses can differ between networks. Choose a client or enter a custom MAC address and press Enter. With no client reports, use the manual input and **+**. Reopen the wireless editor or reload the controller page for fresh suggestions.

**Allow only these clients** uses repeated UCI `list allow_mac` entries or a standalone JSON array. An absent or empty list leaves admission open to unlisted clients. **Adding the first address excludes every other address** from new managed single-link associations. Add all intended clients before applying. Each list accepts up to 256 unique unicast addresses. An explicit decline or temporary block always wins, even for a listed address.

In **Clients → Details**, choose **Block temporarily** for 5 minutes, 1 hour or 24 hours. The temporary block table remains available after a client leaves. Removing a block does not change the configured lists. The CLI accepts `pipit-ctl block_client MAC SECONDS` with 1–86400 seconds, or 0 to remove. Repeating the command replaces the timer. Up to 256 active timers survive a configuration reload and expire using the monotonic clock. Restarting Pipit clears them. Read `allowlist_active` and `temporary_blocks` in status to check the running policy. Keep status private as it includes MAC addresses.

## WLAN schedules and admission

In **Wireless networks → Edit → Availability and admission**, enable the weekly schedule and choose start days and UTC times. Times do not follow local daylight saving changes. The enabled flag still takes precedence. Both halves of a dual-band WLAN share the same rule. In a UCI WLAN section, the following example opens from 18:00 until 02:00 the next morning, Monday through Friday nights.

```uci
option schedule '12345@18:00-02:00'
list allow_mac '02:00:00:00:00:11'
list deny_mac '02:00:00:00:00:22'
```

Standalone JSON uses the same schedule string and arrays for the MAC lists. Monday is 1 and Sunday is 7. Use each start day at most once. Opening time is inclusive, closing time exclusive. Equal times are invalid. Omit the schedule for continuous service. Until the controller clock reaches 2024, scheduled networks stay closed.

The controller reserves slots even during closed hours. It sends the existing WLAN add or removal commands when the window changes. A busy AP waits for its queue to clear. Offline APs use the current window at the next join. An idle assignment or reload uses the current UTC window even before the next schedule tick. While a command is pending, a policy-only edit can take effect against the queued layout. A conflicting configuration change needs a retry once the AP is idle. **Recovery preview**, **Outside schedule** and **Desired** use the current UTC window. **Last action** can still show a successful add after closing. Reapply checks the window again when requested. While a transition is deferred, station reports still refer to the queued layout. The AP may continue broadcasting while disconnected or after a rejected command. Check **Access points → Details** for deferred changes and failures. Schedule changes can interrupt service and invalidate client mappings on the affected AP.

A single-link association must pass the controller rules, temporary blocks and the rules of its effective WLAN slot. A nonempty allowlist restricts new clients to listed addresses. Any deny entry wins. Each list accepts up to 256 unique unicast addresses. A policy-only edit does not rekey the WLAN or force a disconnect. The limits of [experimental admission](#experimental-client-admission) apply here too.

## Recovery and replacement

After a provisioning failure, **Details → Diagnostics → Recovery preview** shows desired WLAN slots and remembered slots that a full reapply would remove. Check the full command preview before reapplying. The controller has no complete AP readback or automatic rollback.

To move explicit UCI assignments, open **Access points → Manage → Move assignments** on an offline adopted source. The destination must already be adopted, have a matching model, hardware revision and profile order, use Probe or the same driver, and have no explicit WLAN targets or radio overrides. Conflicting reported product IDs are excluded. A 160 MHz override still needs live support. Check the destination label independently.

The preview lists affected SSIDs, slot numbers and overrides. A changed session, incompatible report, busy destination or failed provisioning blocks the transfer. Review both Wireless networks and Radio overrides before saving. The draft moves only explicit WLAN targets and per-AP radio rules. Shared assignments, aliases, profiles, driver, country and adoption stay unchanged. Reset discards the unsaved draft. The source remains adopted until separately forgotten. Use [the offline replacement tool](testing.md#offline-policy-plans) for a standalone JSON rehearsal.

## Status on small routers

For large installations, avoid overlapping status polls. A [synthetic workload](testing.md#metric-rich-status-measurements) with 1,024 metric-rich stations produced about 530 KiB per response. Aliases, movement history and AP reports change this size. A successful local status request can still exceed downstream RPC or browser limits. Compare one local read with LuCI if the page times out. Keep raw status private. For a byte count, use `pipit-ctl status | wc -c` and check for controller errors on stderr. A zero count after a failed read tells you nothing about client presence.

## Client traffic history

Open **Clients → Details**. When samples are available, **Traffic history** shows recent reports with timestamps and AP identities. Upload and download bars share a scale. The browser keeps at most 30 observations per client for up to 256 clients. Polling gaps do not represent zero traffic. Refreshing the page, a controller instance change or loss of status clears the history. No traffic history is written to router flash.

## TX power trials

The planner flags radios at or above 75% of the configured client limit. Occupancy measures client count separately from channel utilization. It does not trigger steering.

In **Channel planner**, calculate a preview and check **TX level trial**. An arrow such as `8 → 7` shows the configured relative level and a proposed test level. The planner never applies it. Check coverage at the edge of the service area before keeping any manual change.

The preview considers Modern APs whose measured, configured and proposed channels all agree. At least two distinct APs must share the channel. It suggests at most one reduction per band and channel, favoring the eligible AP with fewer clients. That AP must have at least 70% reported load and a configured level above 1. Every active station must be mapped. The radio needs at least one joined client and all its clients need signal samples at least −55 dBm and under 30 seconds old at collection. The existing join and measurement checks still apply.

Status exposes the relative level in `radios[].configured_power` and the signal sample age in seconds in `stations[].signal_age`. A missing sample yields null. Uplink RSSI cannot establish downlink coverage, and the configured level does not measure radiated power. A dash means the planner has no trial to suggest.

## DTLS version

The controller defaults to DTLS 1.0 so older TP-Link APs that never receive a firmware update can join. Set `option dtls_version '1.2'` in the controller section, `"dtls_version":"1.2"` in standalone JSON, or **DTLS version** in LuCI when every adopted AP supports DTLS 1.2. Accepted values are `1.0` and `1.2`. Each mode pins that protocol version.

OpenSSL 3 disables DTLS 1.0 at the default security level. Pipit lowers the DTLS 1.0 context to security level 0 and offers `DEFAULT@SECLEVEL=0`, which includes the RSA AES-SHA suites observed from stock APs such as `AES256-SHA`. DTLS 1.0 also disables Encrypt-then-MAC so delayed records from a previous session are discarded instead of closing the association. DTLS 1.2 keeps the library security defaults. Changing the version requires restarting the daemon. OpenWrt tracks it in the procd instance environment. Confirm that the target OpenSSL build still includes DTLS 1.0; some distributions compile it out.

## IPv6 unicast

Set `option ipv6 '1'` in the controller section or enable **Listen on IPv6** to accept unicast UDP 5246 on the same Linux device. The IPv4 listener stays active. No firewall rule is added. Limit access to an isolated management network. Discovery and join payloads still advertise an IPv4 controller address. IPv6-only operation, multicast discovery and AP address selection have no hardware verification.

Changing this option requires restarting the daemon. OpenWrt tracks it in the procd instance environment to trigger that restart. Standalone users can set `"ipv6":1` in the controller object and restart. If the requested IPv6 listener cannot be created, startup fails. Restore the default value 0 on hosts without IPv6 support.

## AP traffic history

Open **Access points → Details → Traffic → AP traffic history**. Each row sums the rates of the radios included in one type 84 report. Missing radios can make a sum incomplete. The latest report per AP per UTC minute is retained for one hour, with a shared limit of 1,024 entries. The view uses browser-local timestamps. A missing minute is unknown. The controller never integrates these samples into traffic totals.

By default samples stay in RAM. **Save AP traffic history** (`option persist_history '1'`, or `"persist_history":1` in standalone JSON) enables a separate `native.json.history` file in the state directory. It contains AP addresses, timestamps and rates. Protect this file and any system backups containing it. Dirty samples are checkpointed hourly, on graceful shutdown and when forgetting an AP with stored samples. Abrupt power loss can discard unsaved samples. A read or write error appears in Overview and does not prevent controller startup. Disabling persistence by live reload removes the checkpoint. When disabling while stopped, remove an old checkpoint separately if required. Client-level history remains browser-local.
