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
			used.set(other.slot, shared ? name(shared) : w.profile);
	}
	let limit = 7, limiting = w.profile;
	let uncertain = !matched.length || ids.some(id => !matched.some(a => a.identity.toLowerCase() === id));
	for (const a of matched) {
		const candidates = (a.capabilities?.radios || []).filter(r => Number(r.band_ghz) === (radio === '1' ? 2.4 : 5));
		const report = candidates.length === 1 ? candidates[0] : null;
		const cap = legacy(a) ? (radio === '1' ? 4 : 0) : 7;
		const max = report?.max_ssids > 0 ? Math.min(cap, report.max_ssids) : cap;
		if (!legacy(a) && !(report?.max_ssids > 0)) uncertain = true;
		if (max < limit) { limit = max; limiting = name(a); }
	}
	const label = bands[Number(radio)-1];
	const fixed = slotBand(w.slot) === radio;
	const choices = Array.from({length:limit}, (_,i) => 'radio'+radio+'_wlan'+(i+1));
	const slot = fixed ? w.slot : choices.find(k => !used.has(k));
	let error;
	if (!limit) error = label + ' · ' + _('Unavailable on') + ' ' + limiting;
	else if (!slot) error = label + ' · ' + _('No common free slot') + ' · ' + limiting + ' (' + limit + '/' + limit + ')';
	else if (!choices.includes(slot)) error = slot + ' · ' + _('Unavailable on') + ' ' + limiting;
	else if (used.has(slot)) error = slot + ' · ' + _('Already assigned') + ' · ' + used.get(slot);
	return {slot, error, uncertain, matched};
}

function planRows(devices) {
	const radios = [], excluded = [];
	for (const a of devices.slice().sort((a,b) => a.identity.localeCompare(b.identity))) {
		let reason;
		if (a.status !== 'adopted') reason = _('Pending');
		else if (!a.connected) reason = _('Offline');
		else if (legacy(a) || a.driver !== 'modern') reason = _('Driver does not apply radio overrides');
		else if (!a.radios?.length) reason = _('No configured radios');
		if (reason) { excluded.push(name(a)+' · '+reason); continue; }
		for (const r of a.radios) {
			if (![1,2].includes(r.radio)) continue;
			const clients = a.stations.filter(s => s.slot?.startsWith('radio'+r.radio+'_')).length;
			radios.push({id:a.identity, name:name(a), index:r.radio-1, clients, channel:r.channel});
		}
	}
	return {radios, excluded};
}

function suggest(radios, pools) {
	const loads = pools.map(pool => new Map(pool.map(n => [n,0])));
	return radios.map(({index,clients}) => {
		const load = loads[index];
		const channel = pools[index].reduce((a,b) => load.get(a) <= load.get(b) ? a : b);
		load.set(channel,load.get(channel)+1+clients);
		return channel;
	});
}

return baseclass.extend({bands, channels, list, legacy, name, targets, slotBand, applies, allocation, planRows, suggest});
