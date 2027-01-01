'use strict';
'require baseclass';

// One explicit browse of the controller's FIFO. Cursors belong to rpcd.
// A complete snapshot may predate the latest poll or span many seconds.
const capacity = 1024, limit = 64;
const categories = {
	controller:_('Controller'), ap:_('Access points'), wlan:_('Wireless networks'),
	client:_('Clients'), signal:_('Signal'), admission:_('Admission')
};
const severities = {info:_('Information'), warning:_('Warning'), error:_('Error')};
const reasons = {
	temporary_block:_('Temporary block'), controller_list:_('Controller access list'),
	wlan_list:_('Wireless network access list'), schedule:_('Outside the network schedule')
};
const titles = {
	'ap.adopt':_('AP adopted'), 'ap.driver':_('AP driver changed'),
	'ap.rename':_('AP name changed'), 'ap.default_led':_('Default LED setting changed'),
	'ap.forget':_('AP forgotten'), 'ap.assign':_('Profile assignment changed'),
	'ap.reapply':_('Configuration requested again'), 'ap.country':_('Country setting changed'),
	'ap.led':_('LED change requested'), 'ap.reboot':_('Reboot requested'),
	'ap.factory_reset':_('Factory reset requested'), 'ap.joined':_('AP joined the controller'),
	'ap.closed':_('AP session closed'), 'ap.rejected':_('AP rejected a command'),
	'ap.invalid_result':_('Invalid AP response'), 'ap.timeout':_('AP response timed out'),
	'controller.reboot_deferred':_('Scheduled reboot deferred because saving failed'),
	'ap.reboot_skipped':_('Scheduled reboot skipped because the AP was offline or busy'),
	'ap.reboot_requested':_('Scheduled reboot requested'), 'ap.reboot_failed':_('Scheduled reboot failed'),
	'wlan.width_unverified':_('160 MHz needs a matching join report'),
	'wlan.schedule_deferred':_('Wireless schedule deferred'), 'wlan.schedule_changed':_('Wireless schedule changed'),
	'wlan.delete_unsaved':_('The AP confirmed WLAN deletion, but Pipit could not save the change.'),
	'controller.reload':_('Configuration reloaded'), 'controller.reload_failed':_('Configuration reload failed'),
	'client.name':_('Client name changed'), 'client.block':_('Temporary block set'),
	'client.unblock':_('Temporary block removed'), 'client.sample':_('Client observed'),
	'client.signal_end':_('AP reported no clients on this radio'),
	'client.signal_expired':_('Signal observation expired'),
	'client.report':_('Association reported without a confirmed mapping'),
	'client.join':_('Client joined'), 'client.departure':_('Client left'),
	'client.expired':_('Association expired'), 'client.invalidated':_('Association invalidated'),
	'client.unmapped':_('Association no longer mapped'), 'signal.weak':_('Weak signal'),
	'admission.allowed':_('Admission allowed'), 'admission.refused':_('Admission refused')
};
const reboots = new Set(['ap.reboot','ap.reboot_requested','ap.reboot_skipped','ap.reboot_failed','controller.reboot_deferred']);
const owns = (o,k)=>Object.prototype.hasOwnProperty.call(o,k);
const integer = n=>Number.isSafeInteger(n) && n>=0;
const string = s=>typeof s==='string' && s.length<=256;

function validSummary(j) {
	return j?.capacity===capacity && integer(j.newest) && j.retained===Math.min(capacity,j.newest) &&
		j.evicted===j.newest-j.retained && j.oldest===(j.retained ? j.evicted+1 : 0);
}

function supported(status) {
	return string(status?.instance) && status.instance.length>0 && validSummary(status.journal);
}

// Only retain fields from the read contract, even if a newer rpcd helper
// adds metadata. Never pass the original RPC response to the downloader.
function record(e) {
	if (!integer(e?.sequence) || !e.sequence || !integer(e.time) || !string(e.identity) || !string(e.title) ||
	    !string(e.category) || !owns(categories,e.category) || !string(e.severity) || !owns(severities,e.severity) ||
	    !string(e.code) || !e.code.startsWith(e.category+'.')) return null;
	const row = {sequence:e.sequence,time:e.time,identity:e.identity,title:e.title,
		code:e.code,category:e.category,severity:e.severity};
	for (const key of ['ap','client','slot','previous_ap','previous_slot','reason','driver','operation','result_code','rssi']) {
		if (!owns(e,key)) continue;
		if (!(key==='result_code' || key==='rssi' ? Number.isSafeInteger(e[key]) : string(e[key]))) return null;
		row[key]=e[key];
	}
	if (row.code==='client.move' && (!row.client || !row.ap || !row.previous_ap || !row.slot ||
	    !row.previous_slot || (row.ap===row.previous_ap && row.slot===row.previous_slot))) return null;
	if (row.code==='wlan.delete_unsaved' && !row.slot) return null;
	return row;
}

async function read(fetch, instance, newest, current) {
	const incomplete = {error:'incomplete'};
	const events = [], seen = new Set();
	let cursor = '', snapshot, expected, evictedThrough;
	// Normally 16 pages at most. Allow two additional overlapping replies,
	// but never follow an endless chain of cursors or retry automatically.
	for (let i=0; i<capacity/limit+2; i++) {
		let p;
		try { p = await fetch(limit,cursor); }
		catch { return i ? incomplete : {error:'unavailable'}; }
		if (!current()) return null;
		if (!p || p.error || (!p.instance && !p.events)) return i ? incomplete : {error:'unavailable'};
		if (p.stale || (p.instance && p.instance!==instance)) return {error:'restart'};
		if (p.instance!==instance || p.stale!==false || !validSummary(p) || p.newest<newest ||
		    !integer(p.snapshot) || !Array.isArray(p.events) || p.events.length>limit ||
		    !string(p.next) || !integer(p.lost) || p.lost>capacity || p.gap!==(p.lost>0)) return incomplete;
		if (i===0) {
			if (p.snapshot!==p.newest) return incomplete;
			snapshot=p.snapshot;
			expected=p.retained;
			// The first page pins this snapshot. Older controllers do not
			// report a cutoff. In that case an eviction has unknown scope.
			evictedThrough=!p.evicted ? 0 : integer(p.evicted_through) && p.evicted_through>0 ?
				p.evicted_through : null;
		}
		if (p.snapshot!==snapshot) return incomplete;
		// A busy controller can overwrite the oldest unread rows on every
		// request. Keep the verified prefix browsable. lost already covers
		// the whole missing tail, so never add it across pages.
		const overwritten=Math.max(0,p.oldest-(snapshot-expected+1));
		if (p.lost!==Math.min(expected-events.length,overwritten)) return incomplete;
		newest=p.newest;
		for (const raw of p.events) {
			const row=record(raw);
			if (!row || row.sequence<p.oldest || row.sequence>snapshot) return incomplete;
			const index=snapshot-row.sequence;
			if (index<events.length) {
				// The instance is fixed above. Only an identical sequence
				// and record can overlap a page we have already accepted.
				if (JSON.stringify(events[index])!==JSON.stringify(row)) return incomplete;
			} else if (index===events.length && index<expected) events.push(row);
			else return incomplete;
		}
		const remaining=expected-events.length-p.lost;
		if (!p.next) return remaining===0 ? {instance,snapshot,newest,events,lost:p.lost,evictedThrough} : incomplete;
		if (!p.events.length || remaining<=0 || seen.has(p.next)) return incomplete;
		seen.add(p.next);
		cursor=p.next;
	}
	return incomplete;
}

function matches(row, filter) {
	if (filter==='between' || filter==='within')
		return row.code==='client.move' && (row.previous_ap===row.ap)===(filter==='within');
	if (filter==='reboots') return reboots.has(row.code);
	return !filter || row.category===filter || row.code===filter;
}

function title(row) {
	if (row.code==='client.move')
		return row.previous_ap===row.ap ? _('Changed slots on one AP') : _('Moved between APs');
	return titles[row.code] || row.title;
}

return baseclass.extend({supported,read,categories,severities,matches,title,
	reason:row=>row.code==='admission.refused' && owns(reasons,row.reason) ? reasons[row.reason] : ''
});
