'use strict';
'require baseclass';

const bands = ['2.4 GHz', '5 GHz'];
const channels = [Array.from({length:13}, (_, i) => i + 1),
	[36,40,44,48,52,56,60,64,149,153,157,161,165]];
const list = value => Array.isArray(value) ? value : value ? [value] : [];
const legacy = a => a.driver === 'legacy' || a.model?.includes('TL-AP306I-PoE');
const name = a => a.name || a.identity;
const targets = w => list(w.aps).map(id => id.toLowerCase());
const slotBand = slot => /^radio([12])_wlan[1-7]$/.exec(slot)?.[1];

// Pipit parses its own WLAN setting as decimal, including existing padded IDs.
function vlanId(value,untagged=false) {
	if (!['string','number'].includes(typeof value) || !/^\d+$/.test(value)) return null;
	const id = Number(value);
	return id>=(untagged?0:1) && id<=4094 ? String(id) : null;
}

// Only explicit local VLAN definitions supply IDs. A dotted interface name
// alone says nothing about the tags carried by a remote AP's uplink.
function vlanHints(config, interfaces=[]) {
	const devices = new Map(), networks = new Map(), tags = new Map();
	const validName = s=>typeof s==='string' && s && !/\s/.test(s);
	function add(map,key,value) {
		if (!map.has(key)) map.set(key,new Set());
		map.get(key).add(value);
	}
	for (const [key,s] of Object.entries(config||{})) {
		if (s?.['.type']==='interface') {
			const net = s['.name'] || key, dev = s.device || s.ifname;
			if (!s['.anonymous'] && validName(net) && validName(dev)) add(networks,net,dev);
			continue;
		}
		const bridge = s?.['.type']==='bridge-vlan';
		if (!bridge && !(s?.['.type']==='device' && s.type==='8021q')) continue;
		// Only suggest canonical decimal IDs. A leading zero in network
		// config can mean octal to netifd, unlike Pipit's own setting.
		const raw = bridge ? s.vlan : s.vid, vid = vlanId(raw);
		if (!vid || vid!==String(raw)) continue;
		if (!validName(bridge ? s.device : s.name)) continue;
		const dev = bridge ? s.device+'.'+vid : s.name;
		add(devices,vid,dev);
		add(tags,dev,vid);
	}
	for (const row of interfaces) {
		if (!validName(row?.interface)) continue;
		const dev = row.device || row.l3_device;
		if (validName(dev)) add(networks,row.interface,dev);
	}
	const labels = new Map();
	for (const [net,links] of networks) {
		const [dev] = links;
		if (links.size===1 && tags.get(dev)?.size===1) add(labels,dev,net);
	}
	const hints = {};
	for (const [vid,links] of devices) {
		hints[vid] = Array.from(links).sort().map(dev=>labels.has(dev)
			? Array.from(labels.get(dev)).sort().join(', ')+' ('+dev+')' : dev).join(' / ');
	}
	return hints;
}

function applies(w, a) {
	return (w.profile === 'default' || a.profiles?.includes(w.profile)) &&
		(!targets(w).length || targets(w).includes(a.identity.toLowerCase()));
}

// Config rejects duplicate profile/slot pairs before filtering by AP. Its
// merge also relocates cross-profile collisions before dropping disabled rows.
// Prevent relocation on known intersections, including offline adopted APs.
function allocation(rows, w, radio, devices) {
	const ids = targets(w);
	const matched = devices.filter(a => a.status === 'adopted' && applies(w,a));
	const peers = rows.filter(other => other !== w && (!w['.name'] || other['.name'] !== w['.name']));
	const used = new Map();
	for (const other of peers) {
		const shared = matched.find(a => applies(other,a));
		if (other.profile === w.profile || shared)
			for (const slot of [other.slot,other.slot_5g])
				if (slot) used.set(slot, shared ? name(shared) : w.profile);
	}
	let limit = 7, limiting = w.profile;
	let uncertain = !matched.length || ids.some(id => !matched.some(a => a.identity.toLowerCase() === id));
	for (const a of matched) {
		const candidates = a.connected && a.capabilities?.source === 'join'
			? (a.capabilities.radios || []).filter(r => r.band_ghz === (radio === '1' ? '2.4' : '5')) : [];
		const report = candidates.length === 1 ? candidates[0] : null;
		const cap = legacy(a) ? (radio === '1' ? 4 : 0) : 7;
		const max = report?.max_ssids > 0 ? Math.min(cap, report.max_ssids) : cap;
		if (!legacy(a) && !(report?.max_ssids > 0)) uncertain = true;
		if (max < limit) { limit = max; limiting = name(a); }
	}
	const label = bands[Number(radio)-1];
	const fixed = [w.slot,w.slot_5g].find(slot=>slotBand(slot)===radio);
	const choices = Array.from({length:limit}, (_,i) => 'radio'+radio+'_wlan'+(i+1));
	const slot = fixed || choices.find(k => !used.has(k));
	let error;
	if (!limit) error = _('Unavailable on') + ' ' + limiting + ' (' + label + ')';
	else if (!slot) error = _('No common free slot') + ' (' + label + ', ' + limiting + ', ' + limit + '/' + limit + ')';
	else if (!choices.includes(slot)) error = _('Unavailable on') + ' ' + limiting + ' (' + slot + ')';
	else if (used.has(slot)) error = _('Already assigned') + ' (' + slot + ', ' + used.get(slot) + ')';
	return {slot, error, uncertain, matched};
}

// Keep one editable definition. Resolve both slots against the same snapshot.
function networkSlots(rows, w, radio, devices) {
	if (radio !== 'both')
		return {...allocation(rows,w,radio,devices),slot_5g:''};
	const low = allocation(rows,w,'1',devices), high = allocation(rows,w,'2',devices);
	return {...low, slot_5g:high.slot, error:low.error || high.error,
		uncertain:low.uncertain || high.uncertain};
}

// Use a measured channel only when the join, band and raw ID agree.
// Never infer a band from an ambiguous or incomplete radio report.
function observation(ap, radio) {
	const sample = ap.statistics, caps = ap.capabilities;
	if (!ap.connected || !ap.configured || caps?.source!=='join' ||
	    !Number.isFinite(sample?.age) || sample.age<0 || sample.age>=120) return null;
	const band = radio===1 ? '2.4' : '5';
	if (caps.radios.filter(r=>r.band_ghz===band).length!==1) return null;
	const matching = sample.radios.filter(r=>channels[radio-1].includes(r.channel));
	return matching.length===1 && matching[0].radio===radio ? matching[0] : null;
}

// Capability advice is based on a unique join band. Discovery-only
// claims must not silently change a draft or hide a valid assignment.
function serviceWarnings(ap, w, band) {
	if (!ap.connected || ap.capabilities?.source!=='join') return [];
	const reports = (ap.capabilities.radios || []).filter(r=>r.band_ghz===(band==='1'?'2.4':'5'));
	if (reports.length!==1) return [_('Check the reported band assignment.')];
	const r = reports[0], warnings = [];
	if (w.auth==='sae-mixed' && r.wpa3===false) warnings.push(_('The radio reports no WPA3 support'));
	if ((Number(w.max_sta)||(legacy(ap)?16:100))>r.max_stations)
		warnings.push(_('Client limit exceeds the reported radio limit'));
	return warnings;
}

function planRows(devices) {
	const radios = [], excluded = [];
	for (const a of devices.slice().sort((a,b) => a.identity.localeCompare(b.identity))) {
		let reason;
		if (a.status !== 'adopted') reason = _('Pending');
		else if (!a.connected) reason = _('Offline');
		else if (legacy(a) || a.driver !== 'modern') reason = _('Driver does not apply radio overrides');
		else if (!a.radios?.length) reason = _('No configured radios');
		if (reason) { excluded.push(name(a)+' ('+reason+')'); continue; }
		for (const r of a.radios) {
			if (![1,2].includes(r.radio)) continue;
			const active = a.stations.filter(s => s.evidence !== 'left');
			const stations = active.filter(s => s.slot?.startsWith('radio'+r.radio+'_'));
			const clients = stations.length;
			// RSSI is uplink evidence only. Withhold advice on incomplete mappings.
			const strong = clients > 0 && active.every(s=>s.mapped===true && /^radio[12]_wlan[1-7]$/.test(s.slot)) &&
				stations.every(s=>s.evidence==='join' && Number.isFinite(s.signal_age) &&
					s.signal_age>=0 && s.signal_age<30 && Number.isFinite(s.rssi) && s.rssi>=-55 && s.rssi<0);
			const observed = observation(a,r.radio);
			radios.push({id:a.identity, name:name(a), index:r.radio-1, clients, limit:Number(r.limit)||null, channel:r.channel, strong, power:Number(r.configured_power)||null,
				measured:observed?.channel ?? null, load:observed?.load_pct ?? null});
		}
	}
	return {radios, excluded};
}

// Try one level less on just one AP per busy shared channel. Reassess
// after measuring coverage. Never combine this with a proposed retune.
function powerPlan(radios, choices) {
	const shared = new Map(), result = radios.map(()=>null);
	radios.forEach((r,i)=>{
		if (r.measured!==choices[i] || r.measured!==Number(r.channel)) return;
		const key = r.index+'/'+r.measured;
		if (!shared.has(key)) shared.set(key,[]);
		shared.get(key).push(i);
	});
	for (const group of shared.values()) {
		if (new Set(group.map(i=>radios[i].id)).size<2) continue;
		const eligible = group.filter(i=>{
			const r = radios[i];
			return r.strong && Number.isInteger(r.power) && r.power>1 && r.power<=10 &&
				Number.isFinite(r.load) && r.load>=70 && r.load<=100;
		});
		eligible.sort((a,b)=>radios[a].clients-radios[b].clients);
		if (eligible.length) result[eligible[0]]=radios[eligible[0]].power-1;
	}
	return result;
}

function suggest(radios, pools) {
	const loads = pools.map(pool => new Map(pool.map(n => [n,0])));
	// Place busy radios first. Compare only fresh measurements and only
	// when every candidate has a sample. Unknown utilization isn't zero.
	const observed = pools.map(()=>new Map());
	for (const {index,measured,load} of radios) {
		if (loads[index].has(measured) && Number.isFinite(load) && load>=0 && load<=100)
			observed[index].set(measured,Math.max(observed[index].get(measured)??0,load));
	}
	const result = [];
	const order = radios.map((r,i)=>i).sort((a,b)=>radios[b].clients-radios[a].clients);
	for (const i of order) {
		const {index,clients,channel} = radios[i];
		const weights = loads[index], samples = observed[index];
		const complete = samples.size===weights.size;
		const choice = pools[index].reduce((a,b)=>{
			const delta = weights.get(a)-weights.get(b) ||
				(complete && samples.get(a)-samples.get(b));
			if (delta) return delta<0 ? a : b;
			return Number(channel)===b ? b : a;
		});
		weights.set(choice,weights.get(choice)+1+clients);
		result[i] = choice;
	}
	return result;
}

return baseclass.extend({bands, channels, list, legacy, name, targets, slotBand, vlanId, vlanHints, applies, allocation, networkSlots, serviceWarnings, planRows, powerPlan, suggest});
