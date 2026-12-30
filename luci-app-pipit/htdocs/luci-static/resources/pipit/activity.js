'use strict';
'require baseclass';
'require rpc';
'require dom';

// One adopted AP, fetched only when requested. UTC keeps adjacent hours
// unambiguous even when the browser changes time zone or observes DST.
const read = rpc.declare({object:'pipit',method:'activity',params:['identity'],reject:true});
const count = 14*24;
const markers = {connected:'✓',interrupted:'!',offline:'×',unknown:'?'};
const text = s=>document.createTextNode(s);
const stamp = at=>new Date(at*1000).toISOString().slice(0,19).replace('T',' ');
function interval(start) {
	const from=stamp(start), to=stamp(start+3600);
	return from.slice(0,16)+' – '+to.slice(from.slice(0,10)===to.slice(0,10) ? 11 : 0,16)+' UTC';
}

function valid(p,identity,instance) {
	const state = s=>typeof s==='string' && Object.prototype.hasOwnProperty.call(markers,s);
	return p?.identity===identity && p.instance===instance && !p.error &&
		Number.isSafeInteger(p.as_of) && p.as_of>=1704067200 && p.as_of<253402214400 &&
		p.start===(Math.floor(p.as_of/3600)-count)*3600 &&
		Array.isArray(p.hours) && p.hours.length===count && p.hours.every(state) &&
		state(p.current) && state(p.now) && p.now!=='interrupted' &&
		(p.current==='unknown' || p.current===p.now || (p.current==='interrupted' && p.now!=='unknown'));
}

function render(p,select) {
	const labels = {connected:_('Connected throughout'),interrupted:_('Interrupted'),
		offline:_('Offline throughout'),unknown:_('Unknown')};
	const partial = {connected:_('Connected so far'),interrupted:labels.interrupted,
		offline:_('Offline so far'),unknown:labels.unknown};
	const now = {connected:_('Connected'),offline:_('Offline'),unknown:labels.unknown};
	const current = p.start+count*3600;
	const choose=(start,state)=>select({instance:p.instance,ap:p.identity,start,state,partial:start===current});
	const legend=Object.keys(markers).map(state=>E('span',{'data-state':state},[
		E('b',{'aria-hidden':'true'},[text(markers[state])]),text(' '+labels[state])
	]));
	const focus = E('p',{class:'pipit-hour-label',role:'status'});
	const days=[], cells=[];
	let day, row, active=count-1;
	function highlight(i) {
		dom.content(focus,text(cells[i].title));
	}
	function move(i) {
		cells[active].tabIndex=-1;
		active=i;
		cells[active].tabIndex=0;
		highlight(active);
	}
	p.hours.forEach((state,i)=>{
		const at=p.start+i*3600, date=stamp(at).slice(0,10), hour=stamp(at).slice(11,13);
		if (day!==date) {
			day=date;
			row=E('div',{class:'pipit-hours',role:'group','aria-label':date+' UTC'});
			// Align the oldest partial day with the other UTC days at
			// all grid widths. Padding has no state or click target.
			for (let j=0; j<Number(hour); j++) row.append(E('span',{'aria-hidden':'true'}));
			days.unshift(E('div',{},[E('strong',{},[text(date)]),row]));
		}
		const label=interval(at)+'  '+labels[state];
		const cell=E('button',{type:'button',class:'btn cbi-button pipit-hour','data-state':state,
			title:label,'aria-label':label,'aria-keyshortcuts':'ArrowLeft ArrowRight ArrowUp ArrowDown Home End',
			click:()=>choose(at,state)},[text(hour),E('b',{'aria-hidden':'true'},[text(markers[state])])]);
		cell.tabIndex=i===active ? 0 : -1;
		cell.addEventListener('focusin',()=>move(i));
		cell.addEventListener('mouseenter',()=>highlight(i));
		cell.addEventListener('mouseleave',()=>highlight(active));
		cell.addEventListener('keydown',ev=>{
			const next={ArrowLeft:i-1,ArrowRight:i+1,ArrowUp:i+24,ArrowDown:i-24,Home:0,End:count-1}[ev.key];
			if (!Number.isInteger(next) || ev.altKey || ev.ctrlKey || ev.metaKey) return;
			ev.preventDefault();
			if (!cells[next]) return;
			move(next);
			cells[next].focus();
		});
		cells.push(cell);
		row.append(cell);
	});
	highlight(active);
	return [
		E('p',{},[text(_('As of %s').replace('%s',stamp(p.as_of)+' UTC')+'  '+now[p.now])]),
		E('button',{type:'button',class:'btn cbi-button pipit-current-hour',click:()=>choose(current,p.current)},[
			text(_('Current hour (partial)')+'  '+interval(current)+'  '+partial[p.current])]),
		E('p',{class:'description'},[text(_('14 days of management sessions. Missing coverage and time before tracking or restart are unknown.'))]),
		E('div',{class:'pipit-activity-key'},legend),
		E('p',{class:'description'},[text(_('Select an hour for AP events. The end time is excluded. Use left and right for hours, up and down for days.'))]),
		focus,E('div',{class:'pipit-days'},days)
	];
}

function create(identity,instance,select) {
	const body=E('div'), notice=E('p',{role:'status'});
	const refresh=E('button',{type:'button',class:'btn cbi-button cbi-button-action',click:load},[text(_('Refresh activity'))]);
	const node=E('div',{class:'pipit-activity'},[refresh,notice,body]);
	let version=0, owner;
	function unavailable() {
		version++;
		owner=null;
		refresh.disabled=false;
		dom.content(body,[]);
		dom.content(notice,text(_('Activity is unavailable. Check the adopted AP, controller clock and read permission, then refresh.')));
	}
	function sync() {
		if (owner && owner!==instance()) unavailable();
	}
	async function load() {
		if (refresh.disabled) return;
		owner=instance();
		if (!owner) return unavailable();
		const request=++version;
		refresh.disabled=true;
		dom.content(body,[]);
		dom.content(notice,text(_('Loading activity…')));
		let page;
		try { page=await read(identity); } catch {}
		if (version!==request || !node.isConnected) return;
		if (owner!==instance() || !valid(page,identity,owner)) return unavailable();
		dom.content(notice,[]);
		dom.content(body,render(page,hour=>{
			if (version===request && node.isConnected && owner===instance()) select(hour);
		}));
		refresh.disabled=false;
	}
	return {node,sync,open(){ if (!version) load(); }};
}

return baseclass.extend({create,stamp,interval});
