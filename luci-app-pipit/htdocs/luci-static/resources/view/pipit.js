'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require poll';
'require dom';

const statusCall = rpc.declare({ object: 'pipit', method: 'status', reject: true });
const systemInfo = rpc.declare({object:'system',method:'info',reject:true});
const deviceInfo = rpc.declare({object:'network.device',method:'status',reject:true});
function overview() {
	const stats=E('div'), links=E('div'), tree=E('div');
	let previous={}, stamp=0, zoom=100;
	function scale(delta) {
		zoom=Math.max(75,Math.min(175,zoom+delta));
		tree.style.fontSize=zoom+'%';
	}
	const node=E('div',{class:'cbi-section'},[
		E('h3',{},[_('Router resources')]),stats,
		E('h3',{},[_('Interface traffic')]),links,
		E('h3',{},[_('Wireless associations')]),
		E('p',{},[_('Logical grouping by AP and radio. Physical uplinks and mesh parents are unknown.')]),
		button(_('Zoom in'),()=>scale(25)),button(_('Zoom out'),()=>scale(-25)),tree
	]);
	async function update(data) {
		const [sys,devices]=await Promise.all([systemInfo().catch(()=>({})),deviceInfo().catch(()=>({}))]);
		const mb=n=>Number.isFinite(n) ? (n/1048576).toFixed(1)+' MiB' : null;
		const mem=sys.memory;
		dom.content(stats,sys.uptime==null?text(_('Unavailable')):table(
			[_('System time'),_('Uptime'),_('Load average'),_('Available memory')],
			[[sys.localtime?new Date(sys.localtime*1000).toISOString().slice(0,19).replace('T',' '):null,
			Math.floor(sys.uptime/86400)+'d '+Math.floor(sys.uptime/3600%24)+'h '+Math.floor(sys.uptime/60%60)+'m',
			sys.load?.map(n=>(n/65536).toFixed(2)).join(' / '),
			mem?mb(mem.available??mem.free)+' / '+mb(mem.total):null]], _('Router resources')));
		const now=Date.now(), delta=(now-stamp)/1000;
		const rows=Object.entries(devices).filter(([name,d])=>name!=='lo'&&d?.statistics).map(([name,d])=>{
			const totals=d.statistics, last=previous[name]?.statistics;
			const rate=k=>last&&delta>0&&totals[k]>=last[k]?((totals[k]-last[k])/delta/1024).toFixed(1):null;
			return [name,d.up? _('Up'):_('Down'),rate('rx_bytes'),rate('tx_bytes'),mb(totals.rx_bytes),mb(totals.tx_bytes)];
		});
		stamp=now; previous=devices;
		dom.content(links,rows.length?table([_('Device'),_('State'),'RX KiB/s','TX KiB/s',_('RX total'),_('TX total')],rows,_('Interface traffic')):text(_('Unavailable')));
		const adopted = data.devices.filter(a=>a.status==='adopted');
		dom.content(tree,data.error || !adopted.length ? E('p', {class:'pipit-empty'}, [text(data.error ?
			_('Status unavailable') : _('No adopted access points'))]) : E('ul',{},adopted.map(a=>{
			const children=(a.networks||[]).map(n=>E('li',{},[text(band(n.slot)+' · '+n.ssid),
				E('ul',{},a.stations.filter(s=>s.slot===n.slot).map(s=>E('li',{},[text(s.name||s.mac)])))]));
			return E('li',{},[E('strong',{},[text([a.name||a.identity, a.source_ip].filter(Boolean).join(" · "))]),text(' · '+state(a)),E('ul',{},children)]);
		})));
	}
	return {node,update};
}
// Router telemetry uses stock read-only ubus methods.
const actionCall = rpc.declare({
	object: 'pipit', method: 'action', params: ['action', 'identity', 'value'], reject: true
});
const text = v => document.createTextNode(String(v ?? '–'));
const button = (label, click, style = '') =>
	E('button', { type: 'button', class: 'btn ' + style, click }, [text(label)]);

function table(headers, rows, label) {
	return E('div', {class:'pipit-scroll', tabindex:'0', role:'region',
		'aria-label':label || _('Details')}, [
		E('table', {class:'pipit-table'}, [
			E('thead', {}, [E('tr', {}, headers.map(h => E('th', {
				scope:'col', 'aria-label':h ? null : _('Actions')
			}, [text(h)])))]),
			E('tbody', {}, rows.map(row => E('tr', {}, row.map(v =>
				E('td', {}, [v instanceof Node ? v : text(v)])))))
		])
	]);
}

function dashboardTabs(specs, onChange) {
	const navigation = E('div', {class:'pipit-tabs', role:'tablist', 'aria-label':_('Pipit sections')});
	const panels = specs.map(([key, , node]) => E('div', {
		'data-pipit-panel':key, id:'pipit-panel-' + key, role:'tabpanel',
		'aria-labelledby':'pipit-tab-' + key, tabindex:'0'
	}, [node]));
	const tabs = specs.map(([key,title], index) => E('button', {
		type:'button', class:'btn', role:'tab', id:'pipit-tab-' + key,
		'aria-controls':'pipit-panel-' + key,
		click:() => activate(index),
		keydown:ev => {
			let next;
			switch(ev.key) {
			case 'ArrowRight': next = (index + 1) % tabs.length; break;
			case 'ArrowLeft': next = (index + tabs.length - 1) % tabs.length; break;
			case 'Home': next = 0; break;
			case 'End': next = tabs.length - 1; break;
			default: return;
			}
			ev.preventDefault();
			activate(next);
			tabs[next].focus();
		}
	}, [text(title)]));
	function activate(index) {
		tabs.forEach((tab, i) => {
			tab.setAttribute('aria-selected', String(i === index));
			tab.tabIndex = i === index ? 0 : -1;
			panels[i].hidden = i !== index;
		});
		onChange(specs[index][0]);
	}
	navigation.append(...tabs);
	activate(0);
	return E('div', {}, [navigation, ...panels]);
}


function previewWarning(w) {
	const source = w.source === 'join' ? _('DTLS join') : _('Unverified discovery');
	const context = [source, w.band_ghz + ' GHz', w.slot].filter(Boolean).join(' · ');
	const label = {
		ssid_limit: _('SSID count exceeds the reported limit'),
		station_limit: _('Client limit exceeds the reported radio limit'),
		wpa3_unavailable: _('The radio reports no WPA3 support')
	}[w.code];
	return E('li', {}, [text([context, label, w.reported == null ? null :
		w.requested + ' / ' + w.reported].filter(Boolean).join(' · '))]);
}

function manage(ap, data, refresh) {
	const pending = ap.status === 'pending';
	const id = ap.identity;
	const details = E('div', {}, [
		E('p', {}, [text([id, ap.source_ip].filter(Boolean).join(' · '))]),
		table([_('Model'), _('Hardware revision'), _('Reported firmware')],
			[[ap.model || '—', ap.hardware || '—', ap.firmware || '—']]),
		E('p', {class:'description'}, [text(_('For manual updates, confirm the hardware revision on the device and use its supported update tool. Pipit does not download or install firmware.'))])
	]);
	async function send(action, value = '') {
		try {
			const result = await actionCall(action, id, value);
			if (result.error) throw Error(result.error);
			ui.hideModal();
			ui.addNotification(null, E('p', {}, [text(_('Request accepted'))]), 'info');
			await refresh();
		} catch (e) {
			ui.addNotification(null, E('p', {}, [text(e.message)]));
		}
	}
	const modes = [['probe', _('Probe · no provisioning')], ['legacy', _('Legacy · 2.4 GHz, 4 slots')]];
	if (!(ap.model || '').includes('TL-AP306I-PoE'))
		modes.push(['modern', _('Modern · dual band')]);
	const driver = select(modes, ap.driver || 'probe');
	async function changeDriver() {
		const selected = driver.value || 'probe';
		if ((!pending || selected !== 'probe') &&
			!confirm(_('Changing mode closes the session. Managed modes may replace AP settings at the next join. Continue?')))
			return;
		await send(pending ? 'adopt' : 'driver', selected);
	}
	if (data.discovery_only) {
		details.append(E('p', {}, [_('Discovery only. The controller does not reply to access points.')]));
	} else {
		details.append(E('h4', {}, [_('Controller mode')]), driver,
			button(_('Preview'), async () => {
				try {
					const result = await actionCall('preview', id, driver.value || 'probe');
					if (result.error) throw Error(result.error);
					ui.showModal(_('Commands at next join'), [
						...(result.warnings?.length ? [E('ul', {class:'alert-message warning'},
							result.warnings.map(previewWarning))] : []),
						result.commands.length ? table([_('Command'), _('Slot'), 'SSID', _('Element'), _('Value')],
							result.commands.map(c => [c.command,c.slot,c.ssid,c.element,c.value || c.country])) :
							E('p', {}, [_('No provisioning commands.')]),
						button(_('Back'), () => manage(ap, data, refresh))]);
				} catch (e) { ui.addNotification(null, E('p', {}, [text(e.message)])); }
			}),
			button(pending ? _('Adopt AP') : _('Change mode'), changeDriver, 'cbi-button-positive'),
			E('p', {}, [_('Probe participates in the join handshake. For passive listening use Discovery only in Settings.')]));
	}
	if (!pending) {
		details.append(table([_('Session'), _('Last operation'), _('Result'), _('Queued'), _('Retries'), _('Duplicates'), _('Rejected elements')],
			[[ap.phase, ap.operation, (ap.apply_status || '–') + (ap.result_code ? ' (' + ap.result_code + ')' : ''),
				ap.remaining, ap.retries, ap.duplicates, ap.rejected]]));
	}
	if (ap.observed_radios?.length) {
		const causes = [_('Normal'), _('Radio failure'), _('Software failure'), _('Administrative setting')];
		details.append(E('h4', {}, [_('AP-reported radio state at join')]),
			table([_('Radio ID'), _('State'), _('Cause')], ap.observed_radios.map(r => [
				r.radio, r.state === 1 ? _('Enabled') : r.state === 2 ? _('Disabled') : r.state,
				causes[r.cause] ?? r.cause
			])));
	}
	if (ap.vendor_elements)
		details.append(E('p', {}, [text(_('Received vendor elements (ID × count)') + ' · ' +
			Object.entries(ap.vendor_elements).map(([k,v])=>k + ' × ' + v).join(', '))]));
	if (!pending && !data.discovery_only && ap.driver !== 'probe') {
		const alias = E('input', { type: 'text', maxlength: 50, value: ap.name || '', placeholder: _('Local name') });
		const led = select([['', _('Keep device setting')], ['on', _('On')], ['off', _('Off')]], ap.default_led);
		details.append(E('h4', {}, [text(ap.model || id)]), alias,
			button(_('Rename'), () => send('rename', alias.value.trim())),
			E('h4', {}, [_('LED at next join')]), led,
			button(_('Save default'), () => send('default_led', led.value)),
			E('p', {}, [text(_('Current LED') + ' · ' + (ap.led || _('Unknown')))]),
			E('h4', {}, [_('Assigned wireless networks')]),
			table([_('Band'), 'SSID', 'VLAN', _('Isolation requested')], (ap.networks || []).map(n =>
				[band(n.slot), n.ssid, n.vlan, n.isolate === '1' ? _('Yes') : _('No')])));
		const options = data.profiles.filter(n => n !== 'default').map(n =>
			E('input', { type: 'checkbox', value: n, checked: ap.profiles.includes(n) ? 'checked' : null }));
		details.append(E('h4', {}, [_('Additional profiles')]),
			E('p', {}, [_('The default profile always applies. Changes affect this AP immediately.')]));
		options.forEach(input => details.append(E('label', {}, [input, text(' ' + input.value + ' ')])));
		details.append(button(_('Apply profiles'), () => send('assign',
			options.filter(i => i.checked).map(i => i.value).join(','))));
		const country = E('select', {}, data.countries.map(c =>
			E('option', { value: c, selected: ap.country === c ? 'selected' : null }, [text(c)])));
		details.append(E('h4', {}, [_('AP controls')]),
			button(_('Reapply configuration'), () => {
				if (confirm(_('Reapply all assigned networks? Wireless clients may disconnect.'))) send('reapply');
			}));
		if (ap.driver !== 'legacy') details.append(country,
			button(_('Set country'), () => {
				if (confirm(_('Confirm the country matches the installation location. The AP may reconnect.')))
					send('country', country.value);
			}));
		details.append(
			button(_('LED on'), () => send('led', 'on')), button(_('LED off'), () => send('led', 'off')));
		details.append(E('h4', {}, [_('Network results')]), table([_('Slot'), 'SSID', _('Operation'), _('Result')],
			Object.entries(ap.apply_slots).map(([slot, r]) => [slot, r.ssid, r.op, r.message || r.state])));
		for (const [action, title] of [['reboot', _('Reboot')], ['factory_reset', _('Factory reset')]])
			details.append(button(title, () => {
				if (prompt(title + ' — ' + _('Type the AP identity to confirm') + ' ' + id) === id)
					send(action, id);
			}, 'cbi-button-negative'));
	}
	if (!pending)
		details.append(button(_('Forget'), () => {
			if (prompt(_('Type the AP identity to forget it') + ' ' + id) === id) send('forget', id);
		}, 'cbi-button-negative'));
	details.append(E('div', { class: 'right' }, [button(_('Close'), () => ui.hideModal())]));
	ui.showModal(_('Access point'), [details]);
}

function select(choices, value) {
	return E('select', { class: 'cbi-input-select' }, choices.map(([v, label]) =>
		E('option', { value: v, selected: v === value ? 'selected' : null }, [text(label)])));
}

function band(slot) {
	return /^radio1_/.test(slot) ? '2.4 GHz' : /^radio2_/.test(slot) ? '5 GHz' : '–';
}

function state(ap) {
	return ap.status === 'pending' ? _('Pending') : ap.connected ? _('Online') : _('Offline');
}

function stationName(s, refresh) {
	return button(_('Rename'), async () => {
		const name = prompt(_('Local name (up to 50 characters)'), s.name || '');
		if (name === null) return;
		try {
			const result = await actionCall('client_name', s.mac, name.trim());
			if (result.error) throw Error(result.error);
			await refresh();
		} catch (e) { ui.addNotification(null, E('p', {}, [text(e.message)])); }
	});
}

// Keep controls mounted during polling so text selection and filter state survive.
function listing(title, headers, filters, placeholder, empty, rows, extra) {
	const search = E('input', {type:'search', placeholder, value:'',
		'aria-label':_('Search') + ' · ' + title});
	const filter = select([['', _('All')], ...filters], '');
	filter.setAttribute('aria-label', _('Filter') + ' · ' + title);
	const count = E('h3', {}, [text(title)]);
	const body = E('div', {}, [text(_('Loading…'))]);
	const pager = E('div', {class:'pipit-toolbar'});
	const tools = E('div', {class:'pipit-toolbar'}, [search, filter, ...(extra ? [extra] : [])]);
	let page = 0, data;
	function draw() {
		if (!data) return;
		if (data.error) {
			dom.content(count, text(title));
			dom.content(body, E('p', {class:'pipit-empty'}, [text(_('Status unavailable'))]));
			dom.content(pager, []);
			tools.hidden = true;
			return;
		}
		tools.hidden = false;
		const needle = search.value.trim().toLowerCase();
		const all = rows(data);
		const items = all.filter(r => (!filter.value || r.tags.includes(filter.value)) &&
			r.search.join(' ').toLowerCase().includes(needle));
		const pages = Math.max(1, Math.ceil(items.length / 10));
		page = Math.min(page, pages - 1);
		dom.content(count, text(title + ' · ' + items.length));
		dom.content(body, items.length ? table(['#', ...headers], items.slice(page * 10, page * 10 + 10)
			.map((r,i) => [page * 10 + i + 1, ...r.cells]), title)
			: E('p', {class:'pipit-empty'}, [text(all.length ? _('No matching entries') : empty)]));
		dom.content(pager, pages === 1 ? [] : [
			button(_('Previous'), () => { page = Math.max(0, page - 1); draw(); }),
			text(' ' + (page + 1) + ' / ' + pages + ' '),
			button(_('Next'), () => { page++; draw(); })]);
	}
	search.oninput = filter.onchange = () => { page = 0; draw(); };
	return {node:E('div', {class:'cbi-section'}, [count, tools, body, pager]),
		update(snapshot) { data = snapshot; draw(); }};
}


function exportEvents(events) {
	const blob = new Blob([JSON.stringify(events,null,2)], {type:"application/json"});
	const url = URL.createObjectURL(blob);
	E("a",{href:url,download:"pipit-events.json"}).click();
	setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function reportedModel(ap) {
	const c = ap.capabilities;
	if (!c?.radios?.length) return ap.model;
	const flags = (obj, names) => Object.entries(names)
		.filter(([k]) => typeof obj[k] === 'boolean')
		.map(([k,label]) => label + ' ' + (obj[k] ? _('Yes') : _('No'))).join(' · ') || '—';
	const rows = c.radios.map(r => [
		r.band_ghz + ' GHz', r.max_ssids, r.max_stations,
		r.min_tx_power + '–' + r.max_tx_power,
		(r.tx_streams ?? '—') + ' / ' + (r.rx_streams ?? '—'),
		flags(r,{ac:'11ac',ax:'11ax',be:'11be',wpa3:'WPA3',mhz160:'160 MHz',mhz80p80:'80+80 MHz',mhz240:'240 MHz'})
	]);
	return E('div', {}, [text(ap.model), E('details', {}, [
		E('summary', {}, [text(_('Reported capabilities'))]),
		E('div', {}, [text([c.source === 'join' ? _('DTLS join') : _('Unverified discovery'),
			_('Model ID') + ' ' + c.model_id, _('Hardware') + ' ' + c.hardware].join(' · '))]),
		E('div', {}, [text(flags(c,{mesh:_('Mesh'),trunk:_('Trunk'),cloud_upgrade:_('Cloud upgrade')}))]),
		table([_('Band'), _('Max SSIDs'), _('Max clients'), _('TX range'), _('TX / RX streams'), _('Features')], rows)
	])]);
}

function monitoring(refresh, admin) {
	const aps = listing(_('Access points'), [_('Name / MAC'), _('Model'), 'IPv4', _('State'),
		_('Band · configured channel · clients / limit'), _('Profiles'), _('Apply'), ''],
		[['online', _('Online')], ['offline', _('Offline')], ['pending', _('Pending')]],
		_('Name, MAC, IP or model'), _('No access points discovered yet'), data => data.devices.map(a => {
			const radios = (a.radios || []).map(r => {
				const count = a.stations.filter(s => s.slot?.startsWith('radio' + r.radio + '_')).length;
				return E('div', {}, [text((r.radio === 1 ? '2.4' : '5') + ' GHz · ' + r.channel + ' · ' + count + ' / ' + r.limit)]);
			});
			return {tags:[a.status === 'pending' ? 'pending' : a.connected ? 'online' : 'offline'],
				search:[a.name,a.identity,a.model,a.source_ip], cells:[
				E('div', {}, [text(a.name || a.identity), ...(a.name ? [E('br'), text(a.identity)] : [])]),
				reportedModel(a), a.source_ip, state(a), a.status === 'pending' ? null : E('div', {}, radios),
				a.profiles.join(', '), [a.driver,a.apply_status].filter(Boolean).join(' · '), admin ? button(_('Manage'), () => manage(a, data, refresh)) : null]};
		}));
	const clients = listing(_('Clients'), [_('Name'), 'MAC', 'IP', _('Access point'), _('Band'), 'SSID',
		'VLAN', _('Evidence'), 'RSSI', _('Link (Mbps)'), _('Up / down (Kbps)'), _('Retry / loss (%)'), _('First seen on AP'), ''], [['weak', _('Weak signal')], ['2.4 GHz','2.4 GHz'],['5 GHz','5 GHz']],
		_('Name, MAC, AP or SSID'), _('No clients reported yet'), data => data.devices.flatMap(a => a.stations.map(s => ({
			tags:[band(s.slot), s.weak ? 'weak' : ''], search:[s.name,s.ip,s.mac,s.ssid,a.identity,a.name],
			cells:[s.name,s.mac,[s.ip,s.ipv6].filter(Boolean).join(' · '),a.name || a.identity,band(s.slot),s.ssid,s.vlan,
				[s.evidence,s.element,s.age == null ? '' : s.age + 's'].filter(Boolean).join(' · '),
				s.rssi == null ? null : s.rssi + ' dBm' + (s.weak ? ' · ' + _('Weak') : ''),
				s.metrics?.rate_mbps, s.metrics ? s.metrics.up_kbps + ' / ' + s.metrics.down_kbps : null,
				s.metrics ? s.metrics.retry_pct + ' / ' + s.metrics.loss_pct : null,
				s.since ? new Date(1000*s.since).toLocaleString() : null, admin ? stationName(s,refresh) : null]
		}))));
	let events = [];
	const download = button(_('Download events'), () => {
		if (events.length && confirm(_('Events include device identifiers. Keep this file private. Download?')))
			exportEvents(events);
	});
	const log = listing(_('Recent events'), [_('Time'), _('Device'), _('Event')],
		[['roam',_('Roaming')],['weak',_('Weak signal')],['reboot',_('Reboots')]], _('Event or device'), _('No events recorded yet'),
		data => data.events.slice().reverse().map(e => ({
			search:[e.identity,e.title], tags:['roam','weak','reboot'].filter(t => e.title.toLowerCase().includes(t)),
			cells:[new Date(e.time*1000).toLocaleString(), e.identity,e.title]
		})), download);
	return {aps, clients, log:{node:log.node, update(data) {
		events = data.events;
		download.disabled = !events.length;
		log.update(data);
	}}};
}

// A deterministic, local planning aid. No AP requests are issued by this view.
function planner() {
	const mode = select([['capacity',_('Stagger channels')],['performance',_('Shared channel')]], 'capacity');
	const inputs = ['1,6,11','36,44,149,157'].map(value => E('input', {type:'text', value}));
	const result = E('div');
	let snapshot;
	const calculate = button(_('Calculate preview'),preview,'cbi-button-action');
	const availability = E('p', {class:'pipit-empty', role:'status'});
	mode.setAttribute('aria-label', _('Channel strategy'));
	function preview() {
		if (calculate.disabled) return;
		try {
			const pools = inputs.map((el,i) => {
				const allowed = i ? [36,40,44,48,52,56,60,64,149,153,157,161,165] : Array.from({length:13},(_,n)=>n+1);
				const list = [...new Set(el.value.split(',').map(c=>Number(c.trim())))];
				if (list.some(c=>!allowed.includes(c))) throw Error(_('Check the channel list for each band.'));
				return list;
			});
			const loads = pools.map(p=>new Map(p.map(c=>[c,0])));
			const rows = snapshot.devices.filter(a=>a.status==='adopted').flatMap(a=>(a.radios || []).map(r=>{
				const i = r.radio-1, users = a.stations.filter(s=>s.slot?.startsWith('radio'+r.radio+'_')).length;
				const c = mode.value==='performance' ? pools[i][0] :
					pools[i].reduce((x,y)=>loads[i].get(x)<=loads[i].get(y)?x:y);
				loads[i].set(c,loads[i].get(c)+1+users);
				return [a.name || a.identity, i?'5 GHz':'2.4 GHz',users,r.channel,c];
			}));
			dom.content(result,table([_('Access point'),_('Band'),_('Clients'),_('Configured'),_('Suggested')],rows,_('Suggested channels')));
		} catch (e) {dom.content(result,text(e.message));}
	}
	return {update(data) {
		snapshot = data;
		calculate.disabled = !!data.error || !data.devices.some(a =>
			a.status === 'adopted' && a.radios?.length);
		if (calculate.disabled) dom.content(result, []);
		dom.content(availability, calculate.disabled ? text(data.error ?
			_('Controller status is unavailable.') : _('Adopt an AP with configured radios to calculate a preview.')) : []);
		availability.hidden = !calculate.disabled;
	}, node:E('div',{class:'cbi-section'},[
		E('h3',{},[_('Channel planner')]),
		E('p',{},[_('Preview channel reuse based on reported client counts. Verify local channel rules before editing Radios.')]),
		E('div', {class:'pipit-toolbar'}, [
			E('label', {}, [text(_('Strategy')), mode]),
			...inputs.map((input,i)=>E('label',{},[text(i ? _('5 GHz channels') : _('2.4 GHz channels')),input])),
			calculate
		]), availability, result])};
}

return view.extend({
	addFooter() {
		// Use LuCI's own transaction handlers and Apply dropdown.
		if (this.settingsActions)
			this.settingsActions.appendChild(this.super('addFooter'));
		return document.createDocumentFragment();
	},

	async render() {
		const notice = E('strong', {role:'status'}, [text(_('Loading controller status…'))]);
		const details = E('div');
		let automatic = true, activeTab = 'aps', current, pending;
		let lastError, lastReloadFailed;
		const admin = L.hasViewPermission() === true;
		const summary = E('div', {class:'cbi-section pipit-summary'}, [
			E('div', {}, [notice, details]),
			E('div', {class:'pipit-toolbar'}, [
				button(_('Refresh'), refresh),
				E('label', {}, [E('input', {type:'checkbox', checked:'checked',
					change:ev => { automatic = ev.target.checked; }}), text(' ' + _('Auto refresh'))])
			])
		]);
		const entries = monitoring(refresh, admin);
		const plan = planner(), health = overview();
		async function fetchStatus() {
			let payload;
			try {
				payload = await statusCall();
			} catch (e) {
				payload = {error:e.message || _('Status request failed')};
			}
			const error = payload?.error || (!Array.isArray(payload?.devices) ||
				!Array.isArray(payload?.events) ? _('Unexpected status response') : null);
			const data = error ? {error, devices:[], events:[]} : payload;
			const stopped = ['No such file or directory', 'Connection refused'].includes(error);
			const online = data.devices.filter(a=>a.connected).length;
			const clients = data.devices.reduce((n,a)=>n+a.stations.length,0);
			const status = error ? (stopped ? _('Pipit controller is not responding') : _('Pipit status unavailable')) :
				[data.discovery_only ? _('Discovery only') : _('Controller running'),
					online + ' ' + _('APs online'), clients + ' ' + _('clients'),
					(data.counters?.discovery_requests || 0) + ' ' + _('discovery requests')].join(' · ');
			if (notice.textContent !== status) dom.content(notice, text(status));
			const reloadFailed = data.config_reload?.result === 'failed';
			if (error !== lastError || reloadFailed !== lastReloadFailed) {
				dom.content(details, error ? E('details', {}, [
					E('summary', {}, [text(_('Technical details'))]), E('p', {}, [text(error)])
				]) : reloadFailed ? E('p', {class:'alert-message warning', role:'status'}, [
					text(_('Pipit could not finish reloading settings. Check the system log before retrying.'))
				]) : []);
				lastError = error;
				lastReloadFailed = reloadFailed;
			}
			current = data;
			for (const item of Object.values(entries)) item.update(data);
			plan.update(data);
			if (activeTab === 'overview') await health.update(data);
			return data;
		}
		function refresh() {
			if (!pending) pending = fetchStatus().finally(() => { pending = null; });
			return pending;
		}
		const initial = await refresh();
		function settings() {
			const m = new form.Map('pipit', _('Configuration'));
			m.tabbed = true;
			let serviceTab;
			let s = m.section(form.GridSection,'wlan',_('Wireless networks'),
				_('One entry per band and slot. Each profile applies to its assigned APs. Use the same SSID on both bands for a dual-band service.'));
			s.anonymous = s.addremove = true;
			function field(type,key,title,choices,def,datatype) {
				const o = serviceTab ? s.taboption(serviceTab,type,key,title) : s.option(type,key,title);
				if (choices) for (const v of choices) Array.isArray(v)?o.value(...v):o.value(v);
				if (def!=null) {o.default=def;o.rmempty=false;}
				if (datatype) o.datatype=datatype;
				return o;
			}
			function emptyGrid(section, addLabel, emptyText) {
				section.addbtntitle = addLabel;
				section.nodescriptions = true;
				const headers = section.renderHeaderRows;
				section.renderHeaderRows = function(...args) {
					return this.cfgsections().length ? headers.apply(this, args) : document.createDocumentFragment();
				};
				section.renderSectionPlaceholder = () => E('div', {class:'pipit-empty'}, [text(emptyText)]);
			}
			emptyGrid(s, _('Add wireless network'), _('No wireless networks configured yet.'));
			function targets(o) {
				for (const ap of initial.devices.filter(a=>a.status==='adopted'))
					o.value(ap.identity, ap.identity);
				return o;
			}
			field(form.Flag,'enabled',_('Enabled'),null,'1');
			field(form.Value,'profile',_('Profile'),null,'default','uciname');
			const slots=[];
			for (let r=1;r<=2;r++) for(let i=1;i<=7;i++)
				slots.push(['radio'+r+'_wlan'+i,(r===1?'2.4':'5')+' GHz · '+i]);
			field(form.ListValue,'slot',_('Band and slot'),slots,slots[0][0]);
			field(form.Value,'ssid','SSID',null,'','maxlength(32)').validate=(_,v)=>
				v && new TextEncoder().encode(v).length<=32 || _('SSID must contain 1–32 bytes.');
			const bind = targets(field(form.DynamicList,'aps',_('Limit to APs'),null,null,'macaddr'));
			bind.description=_('Leave empty for all APs assigned this profile. The selected band applies to each listed MAC.');
			bind.modalonly=true;
			const key=field(form.Value,'key',_('Passphrase'),null,'','rangelength(8,63)');
			key.password=key.modalonly=true;
			key.validate=(_,v)=>{const n=new TextEncoder().encode(v).length;return n>=8&&n<=63||_('Use 8–63 bytes.');};
			const vlan = field(form.Value,'vlan','VLAN',null,'0','range(0,4094)');
			vlan.modalonly = true;
			vlan.description = _('0 is untagged.');
			const max_sta = field(form.Value,'max_sta',_('SSID client limit'),null,'0','range(0,128)');
			max_sta.modalonly = true;
			max_sta.description = _('0 uses the driver default. Legacy supports up to 16 clients.');
			field(form.Flag,'hidden',_('Hidden'),null,'0').modalonly=true;
			const isolate = field(form.Flag,'isolate',_('Client isolation'),null,'0');
			isolate.modalonly = true;
			isolate.description = _('Experimental AP setting. Verify isolation before relying on it.');
			field(form.ListValue,'auth',_('Authentication'),[['wpa2','WPA2-PSK'],['sae-mixed',_('WPA2-PSK / WPA3-SAE (experimental, modern APs only)')],['auto','WPA/WPA2-PSK'],['wpa','WPA-PSK']],'wpa2').modalonly=true;
			field(form.ListValue,'cipher',_('Cipher'),['aes','auto','tkip'],'aes').modalonly=true;
			const rekey=field(form.Value,'rekey',_('Group key interval (seconds)'),null,'86400','or(0,range(30,2147483647))');
			rekey.modalonly=true;rekey.description=_('0 disables rotation. Otherwise use at least 30 seconds.');
			s=m.section(form.GridSection,'radio',_('Radios'),
				_('Blank AP applies to all devices. AP-specific values override shared values. Empty fields inherit the template. Channel and radio options are experimental.'));
			s.anonymous=s.addremove=true;
			emptyGrid(s, _('Add radio override'), _('No radio overrides configured yet.'));
			targets(field(form.Value,'ap',_('AP MAC'),null,null,'macaddr')).placeholder=_('All APs');
			field(form.ListValue,'radio',_('Band'),[['1','2.4 GHz'],['2','5 GHz']],'1');
			const channel=field(form.Value,'channel',_('Channel'),null,null,'uinteger');
			channel.placeholder=_('Inherit');
			channel.validate=(sid,v)=>{
				if (!v) return true;
				const radio=m.lookupOption('radio',sid)[0].formvalue(sid);
				return (radio==='1'?Number(v)>=1&&Number(v)<=13:[36,40,44,48,52,56,60,64,149,153,157,161,165].includes(Number(v))) ||
					_('Check the selected band and channel.');
			};
			field(form.Value,'radio_max_sta',_('Client limit'),null,null,'range(1,128)').description=_('Use the model limit. Some single-band devices support only 16.');
			for(const [k,title] of Object.entries({airtime:_('Airtime fairness'),radio_isolate:_('Radio isolation'),
				ofdma:'OFDMA',twt:_('Target wake time'),vhtmubfer:_('MU beamforming'),
				rssi_weak_kick:_('Remove weak clients'),rssi_weak_restrict:_('Restrict weak clients')}))
				field(form.ListValue,k,title,[['',_('Inherit')],['1',_('On')],['0',_('Off')]]).modalonly=true;
			for(const [k,title,range] of [['beacon_intv',_('Beacon interval'),'50,1000'],['dtim_period',_('DTIM period'),'1,255'],
				['rssi_weak_kick_val',_('Removal threshold'),'-95,0'],['rssi_weak_restrict_val',_('Admission threshold'),'-95,0']])
				field(form.Value,k,title,null,null,'range('+range+')').modalonly=true;
			s=m.section(form.NamedSection,'main','controller',_('Service'));
			s.tab('binding', _('Controller and binding'));
			s.tab('monitoring', _('Client monitoring'));
			s.tab('maintenance', _('Maintenance'));
			serviceTab = 'binding';
			field(form.Flag,'enabled',_('Enable controller'),null,'0');
			field(form.Flag,'discovery_only',_('Discovery only'),null,'0').description=_('Listen without replying. Closes active sessions and suspends scheduled operations.');
			field(form.Value,'interface',_('Network device'),null,'br-lan','maxlength(15)').description=_('Used when OpenWrt network is blank.');
			field(form.Value,'network',_('OpenWrt network'),null,null,'uciname').description=_('Optional logical network name, such as lan. This takes precedence over Network device and follows the active device and IPv4 address.');
			serviceTab = 'monitoring';
			field(form.Value,'grace',_('Departure grace (seconds)'),null,'15','range(0,600)');
			field(form.Value,'retention',_('Client retention (days)'),null,'7','range(1,365)');
			field(form.Flag,'monitor',_('Log weak signal events'),null,'0').description=_('Monitoring only. Does not force a client to roam.');
			for(const [k,title,v] of [['warn1','2.4 GHz','-65'],['warn2','5 GHz','-70']])
				field(form.Value,k,title+' '+_('warning (dBm)'),null,v,'range(-95,-60)').depends('monitor','1');
			serviceTab = 'maintenance';
			field(form.Flag,'reboot',_('Weekly AP reboot'),null,'0').description=_('Interrupts service on all online adopted APs. Busy APs are skipped. Time is UTC.');
			field(form.ListValue,'day',_('Day (UTC)'),[_('Sunday'),_('Monday'),_('Tuesday'),_('Wednesday'),_('Thursday'),_('Friday'),_('Saturday')].map((v,i)=>[String(i),v]),'1').depends('reboot','1');
			const time=field(form.Value,'reboot_time',_('Reboot time (UTC)'),null,'04:00:00');
			time.depends('reboot','1');
			time.validate=(_,v)=>/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(v)||_('Use HH:MM:SS.');
			return m.render();
		}
		this.settingsActions = admin ? E('div') : null;
		const tabs = dashboardTabs([
			['aps',_('Access points'),entries.aps.node], ['clients',_('Clients'),entries.clients.node],
			['overview',_('Overview'),health.node], ['events',_('Events'),entries.log.node],
			['plan',_('Channel planner'),plan.node],
			...(admin ? [['settings',_('Settings'),E('div', {}, [await settings(),this.settingsActions])]] : [])
		], key => {
			activeTab = key;
			if (key === 'overview') health.update(current);
		});
		const heading = E('h2', { style: 'display:flex;align-items:center;gap:.45em' }, [
			E('img', { src: L.resource('pipit/logo.svg'), width: 36, height: 36, alt: '' }),
			_('Pipit AP Controller')
		]);
		const root = E('div', {class:'pipit-view'}, [
			E('link', {rel:'stylesheet', href:L.resource('pipit/dashboard.css')}), heading, summary, tabs
		]);
		poll.add(()=>automatic?refresh():Promise.resolve(),10);
		return root;
	}
});
