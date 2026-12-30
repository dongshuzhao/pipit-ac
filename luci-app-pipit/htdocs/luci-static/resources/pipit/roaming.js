// SPDX-License-Identifier: GPL-3.0-only
'use strict';
'require baseclass';
'require request';

// Shared by LuCI and the offline lab. The records describe reviewed paths,
// never settings, driver state or permission to send a command.
const features = ['k','v','r'], bits = ['ft18','control25','extra53'];
const paths = {k:['rrm','neighbor_bit'],v:['interface_btm','main_bss'],r:['ft_stub','ft_checked']};
const keys = (o,list)=>o && typeof o==='object' && !Array.isArray(o) &&
	Object.keys(o).length===list.length && list.every(k=>Object.prototype.hasOwnProperty.call(o,k));
const knownBits = o=>bits.every(b=>typeof o?.[b]==='boolean');

// Exact traces shared with the offline BTM rehearsal. A setter, a Join bit
// or a related build cannot tell us what happens after a client declines.
const ac = {path:'ac_first_three',refusal:'pending_can_retry'};
const ac1800 = {...ac,timeoutLookupTraced:true};
const btm = new Map([
	['ap1200gi-v3-20200812',{path:'radio_countdown',refusal:'wnm_default_return'}],
	['xap1800gi-v1-20211202',ac1800],
	['xap1807gc-v1-20211202',ac1800],
	['xap3000gi-v1-20211209',ac],
	['xap3000gi-v2-20230209',ac]
]);
const btmProfile = build=>btm.get(build);

function firmware(value) {
	const m = typeof value==='string' && value.length<64 &&
		/^\d{1,3}\.\d{1,3}\.\d{1,3} Build (20\d\d)(\d\d)(\d\d) Rel\.(\d{1,5})$/.exec(value);
	if (!m || Number(m[4])>65535) return false;
	const date = new Date(Date.UTC(+m[1], +m[2]-1, +m[3]));
	return date.getUTCFullYear()===+m[1] && date.getUTCMonth()+1===+m[2] && date.getUTCDate()===+m[3];
}

// A hardware finding must identify the corresponding real two-AP test.
// Keep the report reference even for a failed case. No defaults.
function tested(value,key) {
	return value===null || (keys(value,['result','report','test']) &&
		['passed','failed'].includes(value.result) && value.test===({k:'E41',v:'E42',r:'E43'})[key] &&
		typeof value.report==='string' && /^[a-z0-9-]{1,64}#[a-z0-9-]{1,80}$/.test(value.report));
}

function createIndex(data) {
	if (!keys(data,['schema','controller','profiles']) || data.schema!==1 || data.controller!=='r5010' ||
		!Array.isArray(data.profiles) || !data.profiles.length || data.profiles.length>128) return null;
	const byId = new Map(), products = new Map(), labels = new Map();
	for (const p of data.profiles) {
		if (!keys(p,['id','model','product','revision','firmware','source','join','setup','hardware']) ||
			typeof p.id!=='string' || !/^[a-z0-9-]{1,64}$/.test(p.id) || byId.has(p.id) ||
			typeof p.model!=='string' || !/^TL-[A-Z0-9-]{2,32}-PoE(?:\/DC)?(?: 易展版)?$/.test(p.model) ||
			!Number.isInteger(p.product) || p.product<1 || p.product>0xffffffff ||
			typeof p.revision!=='string' || !/^\d{1,3}\.\d{1,3}$/.test(p.revision) || !firmware(p.firmware) ||
			!['firmware','transport_only'].includes(p.source) ||
			(p.source==='transport_only' && (p.join!==null || p.setup!==null || features.some(k=>p.hardware?.[k]!=null))) ||
			(p.join!==null && (!keys(p.join,bits) || !knownBits(p.join))) ||
			(p.setup!==null && (!keys(p.setup,features) ||
				!features.every(k=>p.setup[k]===null || paths[k].includes(p.setup[k])))) ||
			!keys(p.hardware,features) || !features.every(k=>tested(p.hardware[k],k))) return null;
		const key = p.product+'/'+p.revision, label = p.model+'/'+p.revision;
		const group = products.get(key) || [];
		if ((labels.has(label) && labels.get(label)!==key) ||
			group.some(other=>other.firmware===p.firmware || other.model!==p.model)) return null;
		labels.set(label,key);
		byId.set(p.id,p);
		group.push(p);
		products.set(key,group);
	}
	return {byId,products};
}

// The numeric product and revision must come from a current Join (81).
// Inventory may qualify a static comparison, never supply a missing Join.
// An absent edition suffix is harmless only with the matching product ID.
function consistent(ap,p) {
	if (!ap.model) return true;
	if (typeof ap.model!=='string' || ap.model.length>80) return false;
	let label = ap.model.trim().toUpperCase().replace(/^TL-/,'').replace(/\s+/g,' ');
	const revision = label.match(/ V(\d+(?:\.\d+)?)$/);
	if (revision) {
		if ((revision[1].includes('.') ? revision[1] : revision[1]+'.0')!==p.revision) return false;
		label = label.slice(0,-revision[0].length);
	}
	label = label.replace(/^XAP1807GC-POEDC$/, 'XAP1807GC-POE/DC').replace(/ *(易展版)$/,' $1');
	const expected = p.model.slice(3).toUpperCase();
	return label===expected || label===expected.replace(/ 易展版$/,'');
}

const connected = ap=>ap.status==='adopted' && ap.connected===true;
function joinProduct(ap) {
	const caps = ap.capabilities;
	return connected(ap) && caps?.source==='join' && Number.isInteger(caps.model_id) &&
		caps.model_id>0 && caps.model_id<=0xffffffff && typeof caps.hardware==='string' &&
		/^\d{1,3}\.\d{1,3}$/.test(caps.hardware) ? {product:caps.model_id,revision:caps.hardware} : null;
}
function compare(index,ap) {
	if (!connected(ap)) return {flags:null,kind:'offline'};
	const flags = knownBits(ap.roaming_join) ? ap.roaming_join : null;
	if (!index) return {flags,kind:'unavailable'};
	const join = joinProduct(ap);
	if (!join) return {flags,kind:'missing'};
	if (ap.hardware && ap.hardware!==join.revision) return {flags,kind:'conflict'};
	const group = index.products.get(join.product+'/'+join.revision);
	if (!group) return {flags,kind:'unknown'};
	if (!consistent(ap,group[0])) return {flags,kind:'conflict'};
	if (!firmware(ap.firmware)) return {flags,kind:'incomplete'};
	const profile = group.find(p=>p.firmware===ap.firmware);
	// Only one unambiguous reviewed reference can serve as a hint. Never
	// choose the closest version or inherit a setter or test result.
	const related = group.filter(p=>p.setup && features.some(k=>p.setup[k]) && p!==profile);
	if (!profile || (profile.source==='transport_only' && !profile.setup))
		return {flags,kind:related.length===1?'related':'unknown',hint:related.length===1?related[0]:null};
	const differences = flags && profile.join ? bits.filter(b=>flags[b]!==profile.join[b]) : [];
	// A hardware pass can involve a different FT path. Keep the observation
	// separate and prompt for review before applying this static comparison.
	const reviewFT = profile.setup?.r==='ft_stub' && profile.hardware.r?.result==='passed';
	return {flags,kind:'exact',profile,differences,reviewFT,refusal:btmProfile(profile.id)?.refusal ?? null};
}

// Only use the controller's confirmed effective layout. No UCI, catalog
// defaults, discovery profiles, scheduled-out slots or partial provisioning.
function networks(ap) {
	if (!connected(ap) || !['modern','legacy'].includes(ap.driver) || ap.configured!==true ||
		ap.provision_status!=='confirmed' || ap.provision_failure || ap.schedule_deferred || !Array.isArray(ap.networks) ||
		ap.networks.length>14 || [ap.scheduled_off,ap.reconciliation].some(list=>
			list!=null && (!Array.isArray(list) || list.length>14))) return [];
	const seen = new Set();
	for (const w of ap.networks) {
		if (typeof w?.slot!=='string' || !/^radio[12]_wlan[1-7]$/.test(w.slot) || seen.has(w.slot) ||
			typeof w.ssid!=='string' || !w.ssid || w.ssid.length>32) return [];
		seen.add(w.slot);
	}
	return ap.networks.filter(w=>{
		const step = ap.apply_slots?.[w.slot];
		return !ap.scheduled_off?.includes(w.slot) &&
			(step===undefined || (step?.op==='set' && step.state==='confirmed' && step.ssid===w.ssid &&
				(step.code==null || step.code===0))) &&
			!ap.reconciliation?.some(row=>row?.slot===w.slot && (row.desired!==true ||
				row.action==='delete' || (row.result!=null && row.result!=='confirmed')));
	});
}

function security(w) {
	if (w.security===4 && (w.auth===3 || w.auth==null)) return 'sae-mixed';
	if (w.security!==1) return null;
	return w.auth===1?'wpa':w.auth===2?'wpa2':w.auth===3?'auto':null;
}

// References are positions in this one controller snapshot. Validate their
// public fields, never reconstruct private service equality from a name.
function preflight(data) {
	const p = data?.roaming_preflight, devices = data?.devices;
	if (data?.discovery_only!==false || data.error || data.stale || !Array.isArray(devices) ||
		devices.length>512 || !keys(p,['state','groups','issues']) ||
		!['candidate','need_peer','no_match','unknown'].includes(p.state) ||
		!Array.isArray(p.groups) || !Array.isArray(p.issues) ||
		(p.state==='candidate')!==!!p.groups.length) return null;
	let left = devices.length*14 - p.issues.length;
	if (left<2*p.groups.length) return null;
	const owners = new Set(), indexes = new Map(), eligible = new Set();
	const ages = new Map();
	if (data.sessions!=null) {
		if (!Array.isArray(data.sessions) || data.sessions.length>devices.length) return null;
		for (const s of data.sessions) {
			if (!s || ages.has(s.identity)) return null;
			ages.set(s.identity,s.idle_seconds);
		}
	}
	for (const [i,ap] of devices.entries()) {
		if (!ap || !connected(ap)) continue;
		if (typeof ap.identity!=='string' || !ap.identity || owners.has(ap.identity)) return null;
		owners.add(ap.identity);
		indexes.set(i,{ap,nets:new Map(networks(ap).map(w=>[w.slot,w])),seen:new Set()});
	}
	const claim = ({device,slot,reason})=>{
		const index = indexes.get(device);
		if (!index || index.blocked || typeof slot!=='string' || !/^radio[12]_wlan[1-7]$/.test(slot) ||
			index.seen.has(slot)) return false;
		index.seen.add(slot);
		const {ap,nets} = index;
		if (reason==='unconfirmed') return true;
		if (reason==='scheduled_off') return Array.isArray(ap.scheduled_off) && ap.scheduled_off.includes(slot);
		const w = nets.get(slot), age = ages.get(ap.identity);
		if (!w || data.config_reload?.result==='failed' || !security(w) || !Number.isInteger(w.auth) ||
			!Number.isInteger(w.vlan) || w.vlan<0 || w.vlan>4094 ||
			(data.sessions!=null && (!Number.isInteger(age) || age<0 || age>120)) ||
			(ap.reconciliation && !ap.reconciliation.some(r=>r?.slot===slot && r.desired===true))) return false;
		eligible.add(device);
		return w;
	};
	let incomplete = false;
	for (const row of p.issues) {
		const index = indexes.get(row?.device);
		if (!index) return null;
		if (keys(row,['device','reason'])) {
			if (!['probe','no_wlans','pending','failed','stale','deferred','reload_failed','unconfirmed'].includes(row.reason) ||
				index.blocked || index.seen.size) return null;
			index.blocked = true;
			if (row.reason!=='probe' && row.reason!=='no_wlans') incomplete = true;
		} else if (!keys(row,['device','slot','reason']) || !claim(row) ||
			!['scheduled_off','unconfirmed','no_peer','ssid','vlan','security'].includes(row.reason)) return null;
		else if (row.reason==='unconfirmed') incomplete = true;
	}
	for (const group of p.groups) {
		if (!Array.isArray(group) || group.length<2 || group.length>left) return null;
		left -= group.length;
		let first, other = false;
		for (const row of group) {
			const w = keys(row,['device','slot']) && claim(row);
			if (!w) return null;
			if (first && ['ssid','vlan','security','auth'].some(k=>w[k]!==first[k])) return null;
			if (row.device!==group[0].device) other = true;
			first = w;
		}
		if (!other) return null;
	}
	for (const {blocked,seen,nets} of indexes.values())
		if (!blocked && (!seen.size || [...nets.keys()].some(slot=>!seen.has(slot)))) return null;
	const state = p.groups.length ? 'candidate' : incomplete ? 'unknown' : eligible.size>1 ? 'no_match' : 'need_peer';
	return p.state===state ? p : null;
}

const api = {createIndex,compare,joinProduct,networks,security,preflight};
if (typeof baseclass==='undefined') {
	module.exports = {...api,btmProfile};
} else {
	let pending;
	return baseclass.extend({...api,load() {
		if (!pending)
			pending = request.get(L.resource('pipit/roaming-profiles.json'),{timeout:5000})
				.then(r=>r.ok ? createIndex(r.json()) : null).catch(()=>null);
		return pending;
	}});
}
