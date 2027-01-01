'use strict';
'require baseclass';

// Public fields only. A review never contains a passphrase, its digest or
// client admission lists. A staged private edit must also count after Save.
const fields = {
	controller:'enabled discovery_only network interface ipv6 dtls_version grace retention persist_history monitor warn1 warn2 reboot day reboot_time',
	wlan:'profile aps slot slot_5g ssid enabled hidden vlan auth cipher max_sta rekey isolate schedule',
	radio:'ap radio channel mode width power radio_max_sta airtime radio_isolate ofdma twt vhtmubfer beacon_intv dtim_period rssi_weak_kick rssi_weak_restrict rssi_weak_kick_val rssi_weak_restrict_val'
};
const list = v=>v==null || v==='' ? [] : Array.isArray(v) ? v : [v];
const equal = (a,b)=>JSON.stringify(a)===JSON.stringify(b);

function project(selection, sections, base, pending) {
	const changes = new Map(), existing = new Map(base.map(s=>[s['.name'],s]));
	for (const op of pending) {
		if (!Array.isArray(op) || op.length<2) throw Error();
		const [,id,key] = op;
		if (!changes.has(id)) changes.set(id,new Set());
		changes.get(id).add(key);
	}
	return {selection,rows:sections.map(s=>{
		const type = s['.type'], id = s['.name'], prior = existing.get(id);
		const row = {type};
		for (const key of fields[type].split(' ')) {
			const value = s[key];
			if (value!=null && value!=='' && (!Array.isArray(value) || value.length)) row[key] = value;
		}
		const edited = k=>changes.get(id)?.has(k) || !equal(list(prior?.[k]),list(s[k]));
		if (type==='wlan') row.credential_changed = !prior || edited('key');
		if (type==='controller') row.binding_changed = edited('network') || (!s.network && edited('interface'));
		if (type!=='radio') row.policy_changed = edited('allow_mac') || edited('deny_mac');
		return row;
	})};
}

// Compare the actual staged UCI rows in memory immediately after Save.
// Section IDs can change for new rows. Never retain this private comparison.
function stagedMatches(intended, saved) {
	function canonical(rows) {
		return rows.map(s=>JSON.stringify(Object.keys(s).sort()
			.filter(k=>!k.startsWith('.') && list(s[k]).length)
			.map(k=>[k,list(s[k])]).concat([['.type',s['.type']]]))).sort();
	}
	return equal(canonical(intended),canonical(saved));
}

// Device ordering, clients and counters are irrelevant. Include the entire
// adopted inventory since the selected group cannot narrow the reload.
function context(data) {
	if (data?.error || data?.stale || !data?.instance || !Number.isSafeInteger(data.reload_revision) ||
		!Array.isArray(data.ap_groups) || !Array.isArray(data.devices)) return null;
	const rows = data.devices.filter(a=>a.status==='adopted');
	if (!rows.length || rows.length>512 || rows.some(a=>!a.identity || !Number.isSafeInteger(a.session)) ||
		new Set(rows.map(a=>a.identity)).size!==rows.length) return null;
	const byId = (a,b)=>a[0].localeCompare(b[0]);
	return JSON.stringify([data.instance,data.reload_revision,data.config_reload,data.discovery_only,
		data.ap_groups.map(g=>[g.id,g.name]).sort(byId),rows.map(a=>[
			a.identity,a.name,a.ap_group,a.session,a.connected,a.model,a.hardware,a.firmware,
			a.driver,a.profiles,a.capabilities,a.invalid_capabilities,a.roaming_join,a.country,a.default_led,
			a.networks,a.radios?.map(r=>[r.radio,r.channel,r.limit,r.configured_power]),a.scheduled_off,
			a.schedule_deferred,a.apply_slots,a.provision_status,a.provision_failure,a.configured,
			a.operation,a.remaining,a.phase,a.ethernet_ports,a.port_preview
		]).sort(byId)]);
}

// Check that the controller resolved this selection against this inventory.
// Plans are interned by value so a shared draft scales with APs, not pairs.
function inspect(data, selection, result) {
	const aps = new Map(data.devices.filter(a=>a.status==='adopted').map(a=>[a.identity,a]));
	const selected = new Set(selection.aps || [...aps.keys()].filter(id=>
		selection.all || aps.get(id).ap_group===selection.group));
	if (!selected.size || !result || result.delivery!=='none' || result.instance!==data.instance ||
		result.revision!==data.reload_revision || result.inventory!==aps.size || !Array.isArray(result.plans) ||
		!Array.isArray(result.targets) || !Array.isArray(result.unaffected) ||
		result.targets.length+result.unaffected.length!==aps.size || result.plans.length>result.targets.length ||
		typeof result.blocked!=='boolean') return null;
	const rows = [];
	let blocked = false;
	const states = new Set(['ready','blocked','unchanged','skipped']);
	for (const t of result.targets) {
		const ap = aps.get(t?.identity), p = result.plans[t?.plan];
		if (!ap || !Number.isInteger(t.plan) || ap.session!==t.session || ap.ap_group!==t.group ||
			selected.delete(ap.identity)!==t.selected || !states.has(p?.state) ||
			!Array.isArray(p.items) || p.items.length>24 || !Array.isArray(p.warnings) ||
			p.items.some(row=>!states.has(row?.state) ||
				['blocked','skipped'].includes(row.state) && !row.reason ||
				row.kind==='port' && row.state==='ready')) return null;
		blocked ||= p.state==='blocked' || p.items.some(row=>row.state==='blocked');
		aps.delete(ap.identity);
		rows.push({id:ap.identity,detail:p,selected:t.selected});
	}
	for (const id of result.unaffected) if (!aps.delete(id)) return null;
	if (selected.size || aps.size || result.blocked!==blocked) return null;
	return rows.sort((a,b)=>Number(b.selected)-Number(a.selected));
}

return baseclass.extend({project,stagedMatches,context,inspect});
