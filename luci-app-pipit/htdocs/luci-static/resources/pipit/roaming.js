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
function compare(index,ap) {
	if (!connected(ap)) return {flags:null,kind:'offline'};
	const flags = knownBits(ap.roaming_join) ? ap.roaming_join : null;
	const caps = ap.capabilities;
	if (!index) return {flags,kind:'unavailable'};
	if (caps?.source!=='join' || !Number.isInteger(caps.model_id) || caps.model_id<1 || caps.model_id>0xffffffff ||
		typeof caps.hardware!=='string' || !/^\d{1,3}\.\d{1,3}$/.test(caps.hardware)) return {flags,kind:'missing'};
	if (ap.hardware && ap.hardware!==caps.hardware) return {flags,kind:'conflict'};
	const group = index.products.get(caps.model_id+'/'+caps.hardware);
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
	return {flags,kind:'exact',profile,differences,reviewFT};
}

// Only use the controller's confirmed effective layout. No UCI, catalog
// defaults, discovery profiles, scheduled-out slots or partial provisioning.
function networks(ap) {
	if (!connected(ap) || !['modern','legacy'].includes(ap.driver) || ap.configured!==true ||
		ap.provision_status!=='confirmed' || ap.schedule_deferred || !Array.isArray(ap.networks) ||
		ap.networks.length>14 || (ap.scheduled_off!=null && !Array.isArray(ap.scheduled_off)) ||
		(ap.reconciliation!=null && !Array.isArray(ap.reconciliation))) return [];
	const seen = new Set();
	for (const w of ap.networks) {
		if (typeof w?.slot!=='string' || !/^radio[12]_wlan[1-7]$/.test(w.slot) || seen.has(w.slot) ||
			typeof w.ssid!=='string' || !w.ssid || w.ssid.length>32) return [];
		seen.add(w.slot);
	}
	return ap.networks.filter(w=>!ap.scheduled_off?.includes(w.slot) &&
		!ap.reconciliation?.some(row=>row?.slot===w.slot && row.desired===false));
}

function security(w) {
	if (w.security===4 && (w.auth===3 || w.auth==null)) return 'sae-mixed';
	if (w.security!==1) return null;
	return w.auth===1?'wpa':w.auth===2?'wpa2':w.auth===3?'auto':null;
}

const api = {createIndex,compare,networks,security};
if (typeof baseclass==='undefined') {
	module.exports = api;
} else {
	let pending;
	return baseclass.extend({...api,load() {
		if (!pending)
			pending = request.get(L.resource('pipit/roaming-profiles.json'),{timeout:5000})
				.then(r=>r.ok ? createIndex(r.json()) : null).catch(()=>null);
		return pending;
	}});
}
