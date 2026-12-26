'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require poll';
'require dom';
'require pipit.policy as policy';
'require pipit.catalog as catalog';

const statusCall = rpc.declare({ object: 'pipit', method: 'status', reject: true });
const stoppedService = message=>/no such file or directory|connection refused/i.test(message);
function actionFailure(error) {
	const message = stoppedService(error.message) ? _('Controller is not running') :
		/access denied|permission denied/i.test(error.message) ? _('You do not have permission for this action.') : error.message;
	ui.addNotification(null,E('p',{},[text(message)]));
}

const connectedClients = ap=>ap.connected ? ap.stations.filter(s=>s.evidence!=='left') : [];
// Only the AP's effective slots are public. Keep the map and the matrix
// independent of the administrator's UCI draft and its credentials.
// Group by exact SSID for display only. Slots still identify associations.
function groupBySSID(items) {
	const groups = new Map();
	for (const item of items) {
		if (!groups.has(item.ssid)) groups.set(item.ssid,[]);
		groups.get(item.ssid).push(item);
	}
	return Array.from(groups).sort(([a],[b])=>a.localeCompare(b));
}

function configuredChannel(ap,slot) {
	if (ap.driver!=='modern' || policy.legacy(ap)) return null;
	const radio = Number(policy.slotBand(slot));
	const channel = ap.radios?.find(r=>r.radio===radio)?.channel;
	return Number(channel)>0 ? channel : null;
}

function networkMatrix(aps) {
	const columns = new Map(), labels = new Map();
	const rows = aps.map(ap=>{
		const counts = new Map(), cells = new Map();
		for (const s of ap.stations) counts.set(s.slot,(counts.get(s.slot)||0)+1);
		for (const n of ap.networks || []) {
			const key = JSON.stringify([n.slot,n.ssid,n.vlan,n.security]);
			if (!columns.has(key)) {
				const label = JSON.stringify([n.ssid,band(n.slot)]);
				labels.set(label,(labels.get(label)||0)+1);
				columns.set(key,{...n,label,key});
			}
			cells.set(key,counts.get(n.slot)||0);
		}
		return {ap,cells};
	});
	if (!columns.size) return E('p',{class:'pipit-empty'},[text(_('No wireless networks assigned.'))]);
	const groups = groupBySSID(columns.values());
	const networks = groups.flatMap(([,items])=>items.sort((a,b)=>
		a.slot.localeCompare(b.slot) || a.key.localeCompare(b.key)));
	const titles = groups.map(([ssid,items])=>E('th',{class:'th',
		scope:items.length>1?'colgroup':'col', colspan:items.length
	},[text(ssid)]));
	const headers = networks.map(n=>{
		const detail = [band(n.slot)];
		if (labels.get(n.label)>1) {
			detail.push(n.slot);
			if (n.vlan!=null) detail.push('VLAN '+n.vlan);
			if (n.security!=null) detail.push(_('Security')+' '+n.security);
		}
		return E('th',{class:'th',scope:'col'},[text(detail.join(' · '))]);
	});
	return E('div',{class:'pipit-scroll',tabindex:'0',role:'region','aria-label':_('Network assignments')},[
		E('table',{class:'table valign-middle pipit-matrix'},[
			E('colgroup',{span:1}),
			...groups.map(([,items])=>E('colgroup',{span:items.length})),
			E('thead',{},[
				E('tr',{class:'tr'},[E('th',{class:'th',scope:'col',rowspan:2},[text(_('Access point'))]),...titles]),
				E('tr',{class:'tr pipit-bands'},headers)
			]),
			E('tbody',{},rows.map(({ap,cells})=>E('tr',{class:'tr'},[
				E('th',{class:'th',scope:'row'},[text(ap.displayName)]),
				...networks.map(({key,slot})=>{
					if (!cells.has(key)) return E('td',{class:'td','aria-label':_('Not assigned')},[text('—')]);
					const count = cells.get(key), channel = configuredChannel(ap,slot);
					return E('td',{class:'td'},[E('div',{class:'pipit-count-channel'},[
						E('span',{class:'pipit-assigned'+(ap.connected && count?' pipit-active':'')},
							[text(ap.connected ? count : _('Offline'))]),
						...(channel ? [E('span',{class:'pipit-channel'},[text(_('CH')+' '+channel)])] : [])
					])]);
				})
			])))
		])
	]);
}

function overview(notice, details) {
	const map = E('div',{class:'pipit-scroll',role:'region',tabindex:'0','aria-label':_('Wireless topology')});
	const matrix = E('div'), traffic = E('div'), empty = E('p',{class:'pipit-empty'});
	let scale = 100, signature;
	function zoom(delta) {
		scale = Math.max(75,Math.min(175,scale+delta));
		map.style.fontSize = scale+'%';
	}
	const topology = E('section',{},[
		E('h3',{},[text(_('Wireless topology'))]),
		E('div',{class:'pipit-toolbar'},[
			E('span',{class:'description'},[text(_('Lines show management relationships. Expand an AP to see networks and clients.'))]),
			button(_('Zoom in'),()=>zoom(25)),button(_('Zoom out'),()=>zoom(-25))
		]),
		map
	]);
	const assignments = E('section',{},[
		E('h3',{},[text(_('Network assignments'))]),
		E('p',{class:'description'},[text(_('Green means at least one connected client. CH shows the configured channel. 0 = idle · — = unassigned · Offline = count unknown.'))]),
		matrix
	]);
	const rates = E('section',{},[
		E('h3',{},[text(_('Wireless traffic by AP'))]),
		E('p',{class:'description'},[text(_('Rates sum client reports less than two minutes old. Coverage shows reporting clients out of connected clients.'))]),
		traffic
	]);
	function branch(ap,expanded) {
		const slots = new Map((ap.networks||[]).map(n=>[n.slot,{slot:n.slot,ssid:n.ssid,clients:[]}]));
		for (const station of ap.stations) {
			if (!slots.has(station.slot))
				slots.set(station.slot,{slot:station.slot,ssid:station.ssid||_('Unknown network'),clients:[]});
			slots.get(station.slot).clients.push(station);
		}
		const networks = groupBySSID(slots.values()).map(([ssid,entries])=>{
			const bands = [...new Set(entries.map(n=>band(n.slot)))].sort();
			const clients = entries.flatMap(n=>n.clients);
			return E('li',{},[
				E('strong',{},[text(ssid)]),
				E('small',{},[text(bands.join(' / '))]),
				...clients.map(c=>E('div',{class:'pipit-station'},[
					text(c.name||c.mac),
					...(bands.length>1 ? [E('small',{},[text(band(c.slot))])] : [])
				]))
			]);
		});
		const heading = E('div',{class:'pipit-ap-heading'},[
			deviceIcon(ap.model),
			E('div',{},[
				E('div',{class:'pipit-ap-name'},[text(ap.displayName)]),
				E('div',{class:'pipit-ap-state'},[text(state(ap) + ' · ' +
					(ap.connected ? _('Clients') + ' ' + ap.stations.length : _('No live data')))])
			])
		]);
		const model = text(ap.model || _('Unknown'));
		const node = networks.length ?
			E('details',{'data-ap':ap.identity,open:expanded.has(ap.identity)?'open':null},[
				E('summary',{},[model]),
				E('ul',{},networks)
			]) : E('div',{},[model]);
		return E('li',{class:ap.connected?'pipit-online':'pipit-offline'},[
			E('div',{class:'pipit-ap-card'},[heading,node])
		]);
	}
	function drawMap(aps) {
		// Polls can change client counts while a disclosure has keyboard focus.
		const expanded = new Set(Array.from(map.querySelectorAll('details[open]'),el=>el.dataset.ap));
		const focused = document.activeElement?.closest?.('details[data-ap]')?.dataset.ap;
		const left = map.scrollLeft;
		dom.content(map,E('div',{class:'pipit-topology'},[
			E('div',{class:'pipit-root'},[
				E('img',{src:L.resource('pipit/logo.svg'),width:24,height:24,alt:''}),
				E('strong',{},[text(_('Pipit AP Controller'))])
			]),
			E('ul',{class:'pipit-branches'},aps.map(a=>branch(a,expanded)))
		]));
		map.scrollLeft = left;
		if (focused) Array.from(map.querySelectorAll('details')).find(d=>d.dataset.ap===focused)
			?.querySelector('summary')?.focus({preventScroll:true});
	}
	function row(ap) {
		const reports = ap.stations.filter(s=>Number.isFinite(s.metrics_age) && s.metrics_age>=0 && s.metrics_age<120 &&
			Number.isFinite(s.metrics?.up_kbps) && Number.isFinite(s.metrics?.down_kbps));
		const sum = key=>reports.length ? reports.reduce((n,s)=>n+s.metrics[key],0) : null;
		return [ap.displayName,state(ap),ap.connected ? ap.stations.length : null,
			ap.connected ? reports.length+' / '+ap.stations.length : null,sum('up_kbps'),sum('down_kbps')];
	}
	function update(data) {
		const adopted = data.devices.filter(a=>a.status==='adopted').map(a=>({...a,stations:connectedClients(a)}));
		topology.hidden = assignments.hidden = rates.hidden = !adopted.length;
		empty.hidden = !!adopted.length || !!data.error;
		if (!adopted.length) {
			signature = null;
			dom.content(map,[]);
			dom.content(matrix,[]);
			dom.content(traffic,[]);
			dom.content(empty,text(data.devices.length ? _('Review discovered devices in Access points.') : _('Waiting for access points to announce themselves.')));
			return;
		}
		const names = new Set(), duplicates = new Set();
		for (const ap of adopted) {
			if (names.has(ap.name)) duplicates.add(ap.name);
			names.add(ap.name);
		}
		for (const ap of adopted)
			ap.displayName = ap.name && duplicates.has(ap.name) ? ap.name+' · '+ap.identity.slice(-8) : policy.name(ap);
		const next = JSON.stringify(adopted.map(a=>[a.identity,a.displayName,a.connected,a.model,a.networks,a.driver,a.radios,
			a.stations.map(s=>[s.slot,s.mac,s.name,s.ssid])]));
		if (next!==signature) {
			drawMap(adopted);
			preserve(matrix,()=>dom.content(matrix,networkMatrix(adopted)));
			signature = next;
		}
		preserve(traffic,()=>dom.content(traffic,table([_('Access point'),_('State'),_('Clients'),_('Coverage'),
			_('Upload (Kbps)'),_('Download (Kbps)')],adopted.map(row),_('Wireless traffic by AP'))));
	}
	return {node:E('div',{class:'cbi-section pipit-overview'},[
		E('h3',{},[text(_('Controller status'))]),notice,details,empty,topology,assignments,rates
	]),update};
}

const actionCall = rpc.declare({
	object: 'pipit', method: 'action', params: ['action', 'identity', 'value'], reject: true
});
const text = v => document.createTextNode(String(v ?? '–'));
const button = (label, click, style = '') =>
	E('button', { type: 'button', class: 'btn cbi-button ' + style, click }, [text(label)]);

function table(headers, rows, label) {
	const columns = headers.map(h => ({
		title:h, action:h === '', extra:h === '#' ? ' pipit-index nowrap' : ''
	}));
	// Omit the actions column in read-only views.
	if (columns.at(-1)?.action && rows.every(row => row.at(-1) == null)) columns.pop();
	function cell(col, value) {
		if (col.action)
			return E('td', {class:'td cbi-section-table-cell nowrap cbi-section-actions'}, [
				E('div', {}, Array.isArray(value) ? value : [value])
			]);
		return E('td', {class:'td cbi-value-field' + col.extra}, [value instanceof Node ? value : text(value)]);
	}
	return E('div', {class:'pipit-scroll', tabindex:'0', role:'region',
		'aria-label':label || _('Details')}, [
		E('table', {class:'table cbi-section-table valign-middle'}, [
			E('thead', {class:'thead cbi-section-thead'}, [
				E('tr', {class:'tr cbi-section-table-titles anonymous'}, columns.map(col => E('th', {
					class:'th cbi-section-table-cell' + (col.action ? ' cbi-section-actions' : col.extra),
					scope:'col', 'aria-label':col.action ? _('Actions') : null
				}, [text(col.title)])))
			]),
			E('tbody', {class:'tbody cbi-section-tbody'}, rows.map((row,i) =>
				E('tr', {class:'tr cbi-section-table-row cbi-rowstyle-' + (1 + i % 2)},
					columns.map((col,j) => cell(col,row[j])))))
		])
	]);
}

function dashboardTabs(specs, onChange) {
	const navigation = E('ul', {class:'cbi-tabmenu pipit-tabs', role:'tablist', 'aria-label': _('Pipit sections')});
	const panels = specs.map(([key, , node]) => E('div', {
		'data-pipit-panel':key, id:'pipit-panel-' + key, role:'tabpanel',
		'aria-labelledby':'pipit-tab-' + key, tabindex:'0'
	}, [node]));
	const tabs = specs.map(([key,title], index) => E('a', {
		href:'#', role:'tab', id:'pipit-tab-' + key,
		'aria-controls':'pipit-panel-' + key,
		click:ev => { ev?.preventDefault(); activate(index); },
		keydown:ev => {
			let next;
			switch(ev.key) {
			case ' ': next = index; break;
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
	const items = tabs.map(tab=>E('li',{role:'presentation'},[tab]));
	function activate(index) {
		tabs.forEach((tab, i) => {
			items[i].setAttribute('class',i===index?'cbi-tab':'cbi-tab-disabled');
			tab.setAttribute('aria-selected', String(i === index));
			tab.tabIndex = i === index ? 0 : -1;
			panels[i].hidden = panels[i].inert = i !== index;
			panels[i].setAttribute('aria-hidden', String(i !== index));
		});
		if (navigation.isConnected) {
			const tab = items[index], left = tab.offsetLeft, right = left + tab.offsetWidth;
			if (left < navigation.scrollLeft) navigation.scrollLeft = left;
			else if (right > navigation.scrollLeft + navigation.clientWidth) navigation.scrollLeft = right-navigation.clientWidth;
		}
		onChange(specs[index][0]);
	}
	navigation.append(...items);
	const root = E('div', {}, [navigation, ...panels]);
	root.activate = key => activate(Math.max(0,specs.findIndex(([k])=>k===key)));
	activate(0);
	return root;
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

function apModel(ap, icon) {
	return E('span', {class:'pipit-ap-model'}, [
		apIcon(icon), text(ap.model || _('Unknown'))
	]);
}

function apIcon(icon) {
	const path = catalog.iconPath(icon);
	return E('span', {class:path ? 'pipit-ap-icon' : 'pipit-ap-icon pipit-ap-icon-generic',
		'aria-hidden':'true',
		style:path ? 'mask-image:url("' + L.resource(path) + '")' : null});
}

// Update only the decoration so late catalog responses preserve focus and selection.
function deviceIcon(model) {
	const slot = E('span', {class:'pipit-device-icon'}, [apIcon()]);
	if (model) catalog.load().then(index => {
		const icon = catalog.iconFor(index, model);
		if (icon) dom.content(slot, apIcon(icon));
	});
	return slot;
}

function hardwareReference(hardware, reportedRadios) {
	if (!hardware) return [];
	const notes = [];
	if (hardware.conflict)
		return [E('h4', {}, [text(_('Hardware reference'))]),
			E('p', {class:'description'}, [text(_('The catalog has conflicting model information.'))])];
	if (hardware.selectedId == null)
		notes.push(_('Edition unconfirmed. Showing shared catalog specifications.'));
	const editions = {standard:_('Standard'), mesh:_('Mesh (易展)'), turbo:_('Mesh Turbo')};
	// A partial report can contradict a known band. Missing flags or bands
	// convey no information, and the catalog never fills them in.
	const flag = {'802.11ac':'ac','802.11ax':'ax','802.11be':'be'}[hardware.standard];
	const contradicted = band => {
		const radios = reportedRadios.filter(r => Number(r.band_ghz) * 1000 === band);
		return flag && radios.length && radios.every(r => r[flag] === false);
	};
	const ratesToShow = hardware.rates.filter(r => !contradicted(r.band));
	const disputed = hardware.rates.length && !ratesToShow.length;
	const rows = [
		[_('Edition'), editions[hardware.edition]],
		[_('Wi-Fi standard'), disputed ? null : hardware.standard],
		[_('Marketing class'), disputed ? null : hardware.marketingClass]
	];
	const bandLabels = {2400:'2.4 GHz', 5000:'5 GHz', 6000:'6 GHz'};
	const rates = ratesToShow.map(({band, radio, mbps}) =>
		[bandLabels[band] || band + ' MHz', radio ? _('Radio %s').replace('%s', radio) : null,
			mbps + ' Mbps'].filter(Boolean).join(' · '));
	rows.push([_('Published PHY rates'), rates.join(' / ')]);
	if (hardware.dimensions)
		rows.push([_('Dimensions (W × H × D)'), hardware.dimensions.join(' × ') + ' mm']);
	const connectors = {rj45:'RJ45', ethernet:_('Ethernet'), lan:'LAN', 'wan/lan':'WAN/LAN',
		sc:'SC', sfp:'SFP', 'sfp+':'SFP+', hybrid:_('Hybrid'), optical:_('Optical')};
	const positions = {face:_('Front'), rear:_('Rear'), bottom:_('Bottom')};
	const ports = (hardware.ports || []).filter(g => Number.isInteger(g.count) && Object.hasOwn(connectors,g.kind))
		.map(({count,kind,position,speeds}) =>
			[count + ' × ' + connectors[kind], Object.hasOwn(positions,position) ? positions[position] : null,
				speeds?.length ? speeds.join('/') + ' Mbps' : null].filter(Boolean).join(' · '));
	rows.push([_('Network ports'), ports.join(' / ')], ['PoE', hardware.power?.join(', ')],
		[_('Mesh button'), hardware.buttonListed ? _('Listed') : null]);
	const visible = rows.filter(([,value]) => value);
	return [
		E('h4', {}, [text(_('Hardware reference'))]),
		...notes.map(note => E('p', {class:'description'}, [text(note)])),
		...(visible.length ? [table([_('Specification'), _('Catalog value')], visible)] : [])
	];
}

function deviceInformation(ap) {
	return E('div', {}, [
		E('p', {}, [text([ap.name, ap.identity, ap.source_ip].filter(Boolean).join(' · '))]),
		table([_('Device information'), _('Value')], [
			[_('Model'), E('span', {class:'pipit-ap-model'}, [deviceIcon(ap.model), text(ap.model || _('Unknown'))])],
			...(ap.hardware ? [[_('Hardware revision'), ap.hardware]] : []),
			...(ap.firmware ? [[_('Reported firmware'), ap.firmware]] : [])
		])
	]);
}

function showDetails(ap) {
	const details = deviceInformation(ap);
	const report = reportedCapabilities(ap);
	if (report) details.append(report);
	const reference = E('div', {class:'pipit-hardware-reference'});
	details.append(reference, E('div', {class:'right'}, [button(_('Close'), () => ui.hideModal())]));
	ui.showModal(_('Details'), [details]);
	catalog.load().then(index => {
		dom.content(reference, hardwareReference(catalog.match(index, ap.model), ap.capabilities?.radios || []));
	});
}

function manage(ap, data, refresh, openRadio) {
	const pending = ap.status === 'pending';
	const id = ap.identity;
	const details = deviceInformation(ap);
	details.append(E('p', {class:'description'}, [text(_('For manual updates, confirm the hardware revision on the device and use its supported update tool. Pipit does not download or install firmware.'))]));
	async function send(action, value = '') {
		try {
			const result = await actionCall(action, id, value);
			if (result.error) throw Error(result.error);
			ui.hideModal();
			ui.addNotification(null, E('p', {}, [text(_('Request accepted'))]), 'info');
			await refresh();
		} catch (e) {
			actionFailure(e);
		}
	}
	const modes = [['probe', _('Probe · no provisioning')], ['legacy', _('Legacy · 2.4 GHz, 4 slots')]];
	if (!(ap.model || '').includes('TL-AP306I-PoE'))
		modes.push(['modern', _('Modern · dual band')]);
	const driver = select(modes, ap.driver || 'probe');
	driver.setAttribute('aria-label',_('Controller mode'));
	if (!pending && openRadio) details.append(button(_('Radio overrides'),()=>{ ui.hideModal(); openRadio(id); }));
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
						button(_('Back'), () => manage(ap, data, refresh, openRadio))]);
				} catch (e) { actionFailure(e); }
			}),
			button(pending ? _('Adopt AP') : _('Change mode'), changeDriver, 'cbi-button-positive'),
			E('p', {}, [_('Probe participates in the join handshake. For passive listening use Discovery only under Controller.')]));
	}
	if (!pending) {
		details.append(table([_('Session'), _('Last operation'), _('Result'), _('Queued'), _('Retries'), _('Duplicates'), _('Rejected elements')],
			[[ap.phase, ap.operation, (ap.apply_status || '–') + (ap.result_code ? ' (' + ap.result_code + ')' : ''),
				ap.remaining, ap.retries, ap.duplicates, ap.rejected]]));
	}
	if (ap.transport?.version)
		details.append(E('p', {}, [text([ap.transport.version, ap.transport.cipher].filter(Boolean).join(' · '))]));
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
		alias.setAttribute('aria-label',_('Local name'));
		led.setAttribute('aria-label',_('LED at next join'));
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
		country.setAttribute('aria-label',_('Set country'));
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
		} catch (e) { actionFailure(e); }
	});
}

// Keep controls mounted during polling so text selection and filter state survive.
function preserve(node, draw) {
	const active = document.activeElement;
	const controls = () => Array.from(node.querySelectorAll('button, summary, [tabindex]'));
	const index = active && node.contains(active) ? controls().indexOf(active) : -1;
	const scroll = node.querySelector('.pipit-scroll')?.scrollLeft;
	const opened = Array.from(node.querySelectorAll('details[open]')).map(d=>d.parentNode.textContent);
	draw();
	if (scroll && node.querySelector('.pipit-scroll')) node.querySelector('.pipit-scroll').scrollLeft=scroll;
	for (const d of node.querySelectorAll('details'))
		if (opened.includes(d.parentNode.textContent)) d.open=true;
	if (index>=0) controls()[index]?.focus({preventScroll:true});
}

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
			dom.content(body, E('p', {class:'pipit-empty'}, [text(_('Live data will appear here when the controller is running.'))]));
			dom.content(pager, []);
			tools.hidden = true;
			return;
		}
		const needle = search.value.trim().toLowerCase();
		const all = rows(data);
		tools.hidden = !all.length && !needle && !filter.value;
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
		find(value) { search.value=value; filter.value=''; search.oninput(); search.focus(); },
		redraw() { preserve(body,draw); },
		update(snapshot) {
			data = snapshot;
			preserve(body,draw);
		}};
}


function exportEvents(events) {
	const blob = new Blob([JSON.stringify(events,null,2)], {type:"application/json"});
	const url = URL.createObjectURL(blob);
	E("a",{href:url,download:"pipit-events.json"}).click();
	setTimeout(()=>URL.revokeObjectURL(url),1000);
}

function reportedCapabilities(ap) {
	const c = ap.capabilities;
	if (!c?.radios?.length) return null;
	const flags = (obj, names) => Object.entries(names)
		.filter(([k]) => typeof obj[k] === 'boolean')
		.map(([k,label]) => label + ' ' + (obj[k] ? _('Yes') : _('No'))).join(' · ') || '—';
	const rows = c.radios.map(r => [
		r.band_ghz + ' GHz', r.max_ssids, r.max_stations,
		r.min_tx_power + '–' + r.max_tx_power,
		(r.tx_streams ?? '—') + ' / ' + (r.rx_streams ?? '—'),
		flags(r,{ac:'11ac',ax:'11ax',be:'11be',wpa3:'WPA3',mhz160:'160 MHz',mhz80p80:'80+80 MHz',mhz240:'240 MHz'})
	]);
	return E('div', {}, [
		E('h4', {}, [text(_('Reported capabilities'))]),
		E('div', {}, [text([c.source === 'join' ? _('DTLS join') : _('Unverified discovery'),
			_('Model ID') + ' ' + c.model_id, _('Hardware') + ' ' + c.hardware].join(' · '))]),
		E('div', {}, [text(flags(c,{mesh:_('Mesh'),trunk:_('Trunk'),cloud_upgrade:_('Cloud upgrade')}))]),
		table([_('Band'), _('Max SSIDs'), _('Max clients'), _('TX range'), _('TX / RX streams'), _('Features')], rows)
	]);
}

function monitoring(refresh, admin, go, openRadio, openNetwork) {
	let reference = null, catalogRequest;
	const aps = listing(_('Access points'), [_('Name / MAC'), _('Model'), 'IPv4', _('State'),
		_('Band · configured channel · clients / limit'), _('Profiles'), _('Apply'), ''],
		[['online', _('Online')], ['offline', _('Offline')], ['pending', _('Pending')]],
		_('Name, MAC, IP or model'), _('No access points discovered yet'), data => data.devices.map(a => {
			const radios = (a.radios || []).map(r => {
				const count = a.stations.filter(s => s.slot?.startsWith('radio' + r.radio + '_')).length;
				return E('div', {}, [text((r.radio === 1 ? '2.4' : '5') + ' GHz · ' + r.channel + ' · ' + count + ' / ' + r.limit)]);
			});
			const actions = [button(_('Details'), () => showDetails(a))];
			if (admin) actions.push(button(_('Manage'), () => manage(a, data, refresh, openRadio)));
			return {tags:[a.status === 'pending' ? 'pending' : a.connected ? 'online' : 'offline'],
				search:[a.name,a.identity,a.model,a.source_ip], cells:[
				E('div', {}, [text(a.name || a.identity), ...(a.name ? [E('br'), text(a.identity)] : [])]),
				apModel(a, catalog.iconFor(reference, a.model)), a.source_ip, state(a), a.status === 'pending' ? null : E('div', {}, radios),
				a.profiles.join(', '), [a.driver,a.provision_status ?? a.apply_status].filter(Boolean).join(' · '), actions]};
		}));
	aps.loadCatalog = () => catalogRequest ??= catalog.load().then(index => {
		if (index) {
			reference = index;
			aps.redraw();
		}
		return index;
	});
	const clients = listing(_('Clients'), [_('Name'), 'MAC', 'IP', _('Access point'), _('Band'), 'SSID',
		'VLAN', _('Evidence'), 'RSSI', _('Link (Mbps)'), _('Up / down (Kbps)'), _('Retry / loss (%)'), _('First seen on AP'), ''], [['weak', _('Weak signal')], ['2.4 GHz','2.4 GHz'],['5 GHz','5 GHz']],
		_('Name, MAC, AP or SSID'), _('No clients reported yet'), data => data.devices.flatMap(a => a.stations.map(s => ({
			tags:[band(s.slot), s.weak ? 'weak' : ''], search:[s.name,s.ip,s.mac,s.ssid,a.identity,a.name],
			cells:[s.name,s.mac,[s.ip,s.ipv6].filter(Boolean).join(' · '),button(a.name||a.identity,()=>{go('aps'); aps.find(a.identity);}),band(s.slot),
				admin && s.ssid ? button(s.ssid,()=>openNetwork(s.ssid)) : s.ssid,s.vlan,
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
function planner(openRadio) {
	const result = E('div'), availability = E('p', {role:'status'}), participation = E('div');
	const defaults = [[1,6,11],[36,44,149,157]];
	let shared = false, radios = [], error, signature;
	const calculate = button(_('Calculate preview'), preview, 'cbi-button-action');
	const strategies = [
		[_('Stagger channels'), _('Spread APs across selected channels using reported client counts.')],
		[_('Shared channel'), _('Use one channel for every participating AP on each band.')]
	].map(([title,help], i) => E('label', {}, [
		E('input', {type:'radio', name:'pipit-strategy', checked:i ? null : 'checked',
			change:() => { shared = !!i; update(); }}), text(' '+title),
		E('small', {}, [text(help)])
	]));
	const groups = policy.channels.map((pool,i) => {
		const sets = [false,true].map(single => {
			const inputs = pool.map(n => E('input', {type:single?'radio':'checkbox',
				name:'pipit-pool-'+i+'-'+single, value:String(n), change:update}));
			const node = E('div', {class:'pipit-options'}, inputs.map(el =>
				E('label', {}, [el,text(' '+el.value)])));
			return {node, inputs};
		});
		const note = E('p');
		const node = E('fieldset', {}, [E('legend',{},[text(policy.bands[i])]), ...sets.map(s=>s.node), note]);
		return {sets, node, note};
	});
	function restore() {
		groups.forEach(({sets},i) => sets.forEach(({inputs},j) => inputs.forEach(el => {
			el.checked = j ? Number(el.value) === defaults[i][0] : defaults[i].includes(Number(el.value));
		})));
		update();
	}
	function selected(group) {
		return group.sets[Number(shared)].inputs.filter(el=>el.checked).map(el=>Number(el.value));
	}
	function update() {
		dom.content(result, []);
		let reason = error || (
			!radios.length ? _('No online APs with configurable radios.') : '');
		groups.forEach((g,i) => {
			g.node.hidden = !radios.length;
			g.node.disabled = !radios.some(r=>r.index===i);
			g.sets.forEach((s,j) => { s.node.hidden = !!j !== shared; });
			const choices = selected(g);
			const invalid = !g.node.disabled && (!choices.length || (shared && choices.length !== 1));
			if (invalid) reason = _('Select a channel for each participating band.');
			dom.content(g.note, text(g.node.disabled ? _('No participating radios') :
				invalid ? reason : _('Selected')+' · '+choices.join(', ')));
		});
		calculate.disabled = !!reason;
		dom.content(availability, text(reason));
	}
	function preview() {
		if (calculate.disabled) return;
		const suggestions = policy.suggest(radios, groups.map(selected));
		const rows = radios.map((r,i) => [r.name, policy.bands[r.index], r.clients, r.channel,
			Number(r.channel) === suggestions[i] ? suggestions[i] :
				E('strong',{},[text(suggestions[i]+' · '+_('Changed'))]),
			openRadio ? button(_('Radio overrides'),()=>openRadio(r.id)) : null]);
		dom.content(result, [E('p', {}, [text(_('Preview only. No settings have changed.'))]),
			table([_('Access point'),_('Band'),_('Clients'),_('Configured'),_('Suggested'),''],rows,_('Suggested channels'))]);
	}
	const controls = E('div',{},[
		E('p',{},[text(_('Load estimate only. No RF scan. Verify device support and local channel rules.'))]),
		E('fieldset',{class:'pipit-strategies'},[E('legend',{},[text(_('Strategy'))]), ...strategies]),
		...groups.map(g=>g.node)
	]);
	const actions = E('div',{class:'pipit-toolbar'},[calculate,button(_('Restore defaults'),restore)]);
	restore();
	return {update(data) {
		const next = policy.planRows(data.devices);
		const key = JSON.stringify([data.error,next]);
		if (key === signature) return;
		signature = key;
		error = data.stale ? data.error : data.error ? _('The planner needs live radio reports.') : '';
		radios = next.radios;
		controls.hidden = actions.hidden = !radios.length;
		dom.content(participation, [
			...(radios.length ? [E('p', {}, [text(_('Participating')+' · '+[...new Set(radios.map(r=>r.name))].join(', '))])] : []),
			...(next.excluded.length ? [E('p', {}, [text(_('Excluded')+' · '+next.excluded.join(', '))])] : [])
		]);
		update();
	}, node:E('div',{class:'cbi-section pipit-planner'},[
		E('h3',{},[text(_('Channel planner'))]), controls, participation, availability, actions, result])};
}

const authModes = [['wpa2','WPA2-PSK'],['sae-mixed',_('WPA2-PSK / WPA3-SAE (experimental, modern APs only)')],
	['auto','WPA/WPA2-PSK'],['wpa','WPA-PSK']];
const switches = {airtime:_('Airtime fairness'), radio_isolate:_('Radio isolation'), ofdma:'OFDMA',
	twt:_('Target wake time'), vhtmubfer:_('MU beamforming'), rssi_weak_kick:_('Remove weak clients'),
	rssi_weak_restrict:_('Restrict weak clients')};
const limits = {radio_max_sta:[_('Client limit'),1,128], beacon_intv:[_('Beacon interval'),50,1000],
	dtim_period:[_('DTIM period'),1,255], rssi_weak_kick_val:[_('Removal threshold (dBm)'),-95,0],
	rssi_weak_restrict_val:[_('Admission threshold (dBm)'),-95,0]};
const radioFields = {channel:_('Channel'), radio_max_sta:_('Client limit'), ...switches,
	...Object.fromEntries(Object.entries(limits).map(([key,[title]])=>[key,title]))};
const mac = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const bytes = v => new TextEncoder().encode(v || '').length;
const inRange = (v,min,max) => /^-?\d+$/.test(v) && Number(v)>=min && Number(v)<=max;
const describeRadio = r => Object.entries(radioFields).filter(([key])=>r[key])
	.map(([key,label])=>label+' '+(switches[key] ? (r[key]==='1'?_('On'):_('Off')) : r[key])).join(' · ');

function networkError(w, allocation) {
	if (!bytes(w.ssid) || bytes(w.ssid)>32) return ['ssid',_('SSID must contain 1–32 bytes.')];
	if ((w.enabled !== '0' || w.key) && (bytes(w.key)<8 || bytes(w.key)>63)) return ['key',_('Use 8–63 bytes.')];
	if (!/^[\w-]{1,32}$/.test(w.profile)) return ['profile',_('Use 1–32 letters, digits, underscores or hyphens.')];
	if (policy.targets(w).some(id=>!mac.test(id))) return ['aps',_('Invalid AP address')];
	if (!policy.slotBand(w.slot) || allocation.error) return ['slot',allocation.error || _('Choose a band to repair this assignment.')];
	if (w.auth==='sae-mixed' && (w.cipher !== 'aes' && w.cipher || allocation.matched.some(policy.legacy)))
		return ['auth',_('WPA3 mixed mode requires AES and modern APs.')];
	if (!inRange(w.vlan??'0',0,4094)) return ['vlan',_('Use 0–4094.')];
	if (!inRange(w.max_sta??'0',0,allocation.matched.some(policy.legacy)?16:128))
		return ['max_sta',_('Use 0–128, or 0–16 for legacy APs.')];
	if (w.rekey != null && w.rekey !== '0' && !inRange(w.rekey,30,2147483647))
		return ['rekey',_('0 disables rotation. Otherwise use at least 30 seconds.')];
}

function radioError(r, radios, ap) {
	if (r.ap == null || (r.ap && !mac.test(r.ap))) return ['ap',_('Choose an access point or All APs.')];
	if (!['1','2'].includes(r.radio)) return ['radio',_('Choose a band.')];
	const duplicate = radios.find(other=>other['.name']!==r['.name'] && other.radio===r.radio &&
		(other.ap||'').toLowerCase()===r.ap.toLowerCase());
	if (duplicate) return ['radio',_('An override already exists for this AP and band.'),duplicate];
	if (ap && policy.legacy(ap)) return ['ap',_('Driver does not apply radio overrides')];
	if (r.channel && !policy.channels[r.radio-1].includes(Number(r.channel)))
		return ['channel',_('Check the selected band and channel.')];
	for (const [key,[title,min,max]] of Object.entries(limits))
		if (r[key] && !inRange(r[key],min,max)) return [key,title+' · '+min+' … '+max];
	if (!describeRadio(r)) return ['channel',_('Choose at least one setting to override.')];
}

// A modal edits a private copy. Only the page footer writes UCI.
function closeDialog(root) {
	const secret = root.querySelector('input[type="password"]');
	if (secret) secret.value='';
	root.hidden=true;
	ui.hideModal();
}

function dialog(title, submit) {
	const root = E('div',{class:'pipit-dialog'}), alert = E('div',{role:'alert'});
	const advanced = E('details',{},[E('summary',{},[text(_('Advanced'))])]);
	const controls = {};
	function field(key,label,input,help,more=false) {
		controls[key] = input;
		input.setAttribute('aria-label',label);
		if (help) input.setAttribute('aria-describedby','pipit-help-'+key);
		if (input.tagName === 'DIV' && !input.hasAttribute('role')) input.setAttribute('role','group');
		const row = E('div',{class:'cbi-value'},[
			E('div',{class:'cbi-value-title'},[text(label)]),
			E('div',{class:'cbi-value-field'},[input,...(help?[E('div',{class:'cbi-value-description',id:'pipit-help-'+key},[text(help)])]:[])])
		]);
		(more?advanced:root).append(row);
		return input;
	}
	function fail([key,message,duplicate]) {
		const el = controls[key];
		if (advanced.contains(el)) advanced.open = true;
		dom.content(alert,[text(message),...(duplicate?[button(_('Edit existing override'),()=>submit(duplicate))]:[])]);
		el.setAttribute('aria-invalid','true');
		(el.querySelector('input:not(:disabled),select,button') || (el.getAttribute?.('role')==='radiogroup' ? controls.scope : el)).focus();
	}
	function show(summary, refresh, problem) {
		root.append(advanced,summary,alert,E('div',{class:'right pipit-toolbar'},[
			button(_('Cancel'),()=>closeDialog(root)),button(_('Keep changes'),()=>submit(), 'cbi-button-positive')
		]));
		root.oninput = root.onchange = () => {
			dom.content(alert,[]);
			for (const el of Object.values(controls)) el.removeAttribute('aria-invalid');
			refresh();
		};
		ui.showModal(title,[root]);
		refresh();
		if (problem) fail(problem);
	}
	return {root,field,show,fail};
}

function editors(getStatus, changed) {
	let known = [], networks, radios, serial = 0, filter = '', updateDialog;
	const networkList = E('div'), radioList = E('div');
	const search = E('input',{type:'search',placeholder:_('Find a network'), 'aria-label':_('Find a network'),value:''});
	search.oninput = drawNetworks;
	const adopted = () => known;
	function remember() {
		const data = getStatus();
		if (!data.error) known = data.devices.filter(a=>a.status==='adopted');
	}
	const find = id => adopted().find(a=>a.identity.toLowerCase()===id?.toLowerCase());
	const label = id => {
		const ap = find(id);
		const duplicate = ap?.name && known.some(other=>other!==ap && other.name===ap.name);
		return ap ? [policy.name(ap), ap.model, duplicate ? id.slice(-8) : '',getStatus().error?_('Unavailable'):state(ap)].filter(Boolean).join(' · ') :
			id+' · '+_('Unavailable');
	};
	function picker(ids, single, refresh) {
		const selected = new Set(ids.map(id=>id.toLowerCase()));
		const options = E('div',{class:'pipit-picker'});
		const query = E('input',{type:'search',value:'',placeholder:_('Name, MAC or model'),'aria-label':_('Search access points')});
		let previous;
		function update() {
			const keys = [...new Set([...adopted().map(a=>a.identity.toLowerCase()),...selected])];
			const signature = JSON.stringify(keys.map(label));
			if (signature === previous) return;
			previous = signature;
			const position = options.scrollTop, active = document.activeElement;
			const nodes = keys.map(id => {
				const el = E('input',{type:single?'radio':'checkbox',name:'pipit-target',value:id,
					change:() => {
						if (single) selected.clear();
						if (el.checked) selected.add(id); else selected.delete(id);
						refresh();
					}});
				el.checked = selected.has(id);
				return E('label',{},[el,deviceIcon(find(id)?.model),E('span',{},[text(label(id))])]);
			});
			dom.content(options,nodes.length ? nodes : text(_('No access points available')));
			query.oninput = () => nodes.forEach(n=>{ n.hidden = !n.textContent.toLowerCase().includes(query.value.toLowerCase()); });
			query.oninput();
			options.scrollTop = position;
			if (active && options !== active && active.name==='pipit-target')
				nodes.find(n=>n.firstChild.value===active.value)?.firstChild.focus();
		}
		update();
		return {node:E('div',{},[query,options]),update,values:()=>[...selected]};
	}
	function save(root, rows, original, value) {
		if (original) Object.assign(original,value);
		else rows.push({...value,'.name':'draft-'+(++serial)});
		closeDialog(root);
		draw();
		changed();
	}
	function actions(rows,row,edit) {
		return [button(_('Edit'),()=>edit(row),'cbi-button-edit'),button(_('Remove'),()=>{
			if (!confirm(rows===radios ? _('Remove this override and restore inherited settings?') : _('Remove this network?'))) return;
			rows.splice(rows.indexOf(row),1);
			draw();
			changed();
		},'cbi-button-remove')];
	}
	function allocation(w,radio) {
		return policy.allocation(networks,w,radio,known);
	}
	function networkProblem(w) { return networkError(w,allocation(w,policy.slotBand(w.slot)||'1')); }
	function drawNetworks() {
		search.hidden = !networks.length;
		if (search.hidden) search.value='';
		const rows = networks.filter(w=>(w.ssid||'').toLowerCase().includes(search.value.toLowerCase())).map(w=>{
			const ids = policy.targets(w), problem = networkProblem(w);
			const first = find(ids[0]);
			const short = first?.name && known.filter(a=>a.name===first.name).length===1 ? first.name : ids.length ? label(ids[0]) : '';
			const scope = ids.length ? short+(ids.length>1?' + '+(ids.length-1)+' '+_('more'):'') : _('All APs in this profile');
			return [E('div',{},[text(w.ssid),...(problem?[E('p',{class:'alert-message warning'},[text(problem[1])])]:[])]),
				band(w.slot)==='–'?w.slot:band(w.slot),w.profile==='default' ? (ids.length?scope:_('All APs')) : scope+' · '+w.profile,
				authModes.find(([key])=>key===(w.auth||'wpa2'))?.[1] || w.auth,
				w.enabled==='0'?_('No'):_('Yes'), actions(networks,w,editNetwork)];
		});
		dom.content(networkList,rows.length ? table([_('Network name (SSID)'),_('Band'),_('Applies to'),_('Security'),_('Enabled'),''],rows) :
			E('p',{class:'pipit-empty'},[text(networks.length?_('No matching entries'):_('Create a Wi-Fi network and choose which access points broadcast it.'))]));
	}
	function drawRadios() {
		const rows = radios.filter(r=>!filter || !r.ap || r.ap.toLowerCase()===filter.toLowerCase()).map(r=>[
			r.ap?label(r.ap):_('All APs'),policy.bands[r.radio-1],
			[describeRadio(r) || _('Inherit'),radioError(r,radios,find(r.ap))?.[1]].filter(Boolean).join(' · '),actions(radios,r,editRadio)]);
		dom.content(radioList,[
			...(filter ? [button(label(filter)+' ×',()=>{ filter=''; drawRadios(); })] : []),
			rows.length ? table([_('Access point'),_('Band'),_('Changed settings'),''],rows) :
				E('p',{class:'pipit-empty'},[text(radios.length?_('No matching entries'):_('APs use their default radio settings. Add an override only when a band needs different settings.'))])
		]);
	}
	function draw() { preserve(networkList,drawNetworks); preserve(radioList,drawRadios); }
	function watch(d,picker,refresh) {
		updateDialog = () => {
			if (d.root.hidden || !d.root.isConnected) { updateDialog = null; return; }
			picker.update();
			refresh();
		};
	}
	function editNetwork(original, problem, copy) {
		const w = original || (copy && copy.value) || {};
		const d = dialog(original?_('Edit wireless network'):_('Add wireless network'),()=>{
			const draft = read();
			if (scope.value==='some' && !draft.aps.length) return d.fail(['aps',_('Select at least one AP.')]);
			if (!radio) return d.fail(['slot',_('Choose a band.')]);
			const check = allocation(draft,radio);
			if (check.error) return d.fail(['slot',check.error]);
			draft.slot = check.slot;
			const issue = networkError(draft,check);
			if (issue) return d.fail(issue);
			save(d.root,networks,original,draft);
		});
		const input = (key,def='',type='text')=>E('input',{type,value:w[key]??def,class:'cbi-input-text'});
		const flag = (key,def='0')=>E('input',{type:'checkbox',checked:(w[key]??def)==='1'?'checked':null});
		const ssid = d.field('ssid',_('Network name (SSID)'),input('ssid'));
		const enabled = d.field('enabled',_('Enabled'),flag('enabled','1'));
		const auth = d.field('auth',_('Security'),select(authModes,w.auth||'wpa2'));
		const secret = d.field('key',_('Passphrase'),E('input',{type:'password',value:'',autocomplete:'new-password'}),
			w.key?_('Leave blank to keep the existing passphrase.'):_('Use 8–63 bytes.'));
		let radio = original ? policy.slotBand(w.slot) : copy ? copy.radio : '1';
		const choices = policy.bands.map((title,i)=>{
			const el = E('input',{type:'radio',name:'pipit-band',value:String(i+1),change:()=>{ radio=el.value; refresh(); }});
			el.checked = el.value===radio;
			const reason = E('small');
			return {el,reason,node:E('label',{},[el,text(' '+title),reason])};
		});
		d.field('slot',_('Band'),E('div',{role:'radiogroup',class:'pipit-strategies'},choices.map(c=>c.node)),
			original && !radio ? w.slot+' · '+_('Choose a band to repair this assignment.') : '');
		const profile = d.field('profile',_('Profile'),input('profile','default'),
			_('A profile groups wireless networks. Every AP uses the default profile. Assign additional profiles under Access points.'));
		const profiles = new Set(['default',...(getStatus().profiles||[]),...networks.map(n=>n.profile).filter(Boolean)]);
		profile.setAttribute('list','pipit-profiles');
		d.root.append(E('datalist',{id:'pipit-profiles'},Array.from(profiles,name=>E('option',{value:name}))));
		const scope = d.field('scope',_('Applies to'),select([['all',_('All APs in this profile')],['some',_('Selected APs')]],policy.targets(w).length?'some':'all'));
		const pickerUI = picker(policy.targets(w),false,refresh);
		d.field('aps',_('Selected APs'),pickerUI.node);
		const more = (k,title,node,help)=>d.field(k,title,node,help,true);
		const vlan = more('vlan','VLAN',input('vlan','0'),_('0 · Untagged'));
		const max = more('max_sta',_('SSID client limit'),input('max_sta','0'),_('0 · Device default. Legacy supports up to 16 clients.'));
		const hidden = more('hidden',_('Hidden'),flag('hidden'));
		const isolate = more('isolate',_('Client isolation'),flag('isolate'),_('Experimental AP setting. Verify isolation before relying on it.'));
		const cipher = more('cipher',_('Cipher'),select(['aes','auto','tkip'].map(k=>[k,k.toUpperCase()]),w.cipher||'aes'));
		const rekey = more('rekey',_('Group key interval (seconds)'),input('rekey','86400'),_('0 disables rotation. Otherwise use at least 30 seconds.'));
		const summary = E('div',{class:'cbi-value-description',role:'status'});
		function read() {
			return {...w,ssid:ssid.value,enabled:enabled.checked?'1':'0',auth:auth.value,key:secret.value||w.key||'',
				aps:scope.value==='all'?[]:pickerUI.values(),profile:profile.value,vlan:vlan.value,max_sta:max.value,
				hidden:hidden.checked?'1':'0',isolate:isolate.checked?'1':'0',cipher:cipher.value,rekey:rekey.value};
		}
		function refresh() {
			const draft = read();
			pickerUI.node.parentNode.parentNode.hidden = scope.value==='all';
			choices.forEach(({el,reason})=>{
				const check = allocation(draft,el.value);
				el.disabled = !!check.error;
				dom.content(reason,text(check.error || (check.uncertain?_('Device limit unverified'):'')));
			});
			const outside = draft.aps.filter(id=>find(id) && !policy.applies(draft,find(id)));
			summary.hidden = !outside.length;
			dom.content(summary,outside.length ? text(_('Selected APs must also belong to this profile.')+' '+outside.map(label).join(', ')) : []);
		}
		if (original && radio) d.root.append(button(_('Add on other band'),()=>{
			if (confirm(_('Start a separate network from the saved entry? Dialog edits will be discarded.'))) {
				const {['.name']:id,slot,...other} = original;
				editNetwork(null,null,{value:other,radio:policy.slotBand(slot)==='1'?'2':'1'});
			}
		}));
		watch(d,pickerUI,refresh);
		d.show(summary,refresh,problem);
	}
	function editRadio(original, problem) {
		const r = original || {};
		const d = dialog(original?_('Edit radio override'):_('Add radio override'),duplicate=>{
			if (duplicate) return editRadio(duplicate);
			const draft = read(), issue = radioError(draft,radios,find(draft.ap));
			if (issue) return d.fail(issue);
			save(d.root,radios,original,draft);
		});
		const target = r.ap || (!original && filter);
		const scope = d.field('ap',_('Applies to'),select([['',_('Choose a target')],['one',_('One access point')],['all',_('All APs')]],
			target?'one':original?'all':''),
			_('AP-specific values take priority over shared values. Unchanged fields inherit their settings.'));
		const pickerUI = picker(target?[target]:[],true,refresh);
		d.field('target',_('Access point'),pickerUI.node);
		const radio = d.field('radio',_('Band'),select([['',_('Choose a band.')],['1','2.4 GHz'],['2','5 GHz']],r.radio||''));
		const fields = {};
		const channel = fields.channel = d.field('channel',_('Channel'),E('select',{class:'cbi-input-select'}),
			_('Experimental. Verify device support and local channel rules.'));
		const summary = E('div',{class:'pipit-rule-summary',role:'status'});
		for (const [k,title] of Object.entries(radioFields)) {
			if (k==='channel') continue;
			const help = k.startsWith('rssi_weak_') ? (k.endsWith('_val') ?
				_('Only effective when the corresponding weak-client control is on.') :
				_('Enforcement may disconnect clients or prevent association.')) : limits[k] ? limits[k].slice(1).join(' … ') : '';
			fields[k] = d.field(k,title,switches[k] ?
				select([['',_('Inherit')],['1',_('On')],['0',_('Off')]],r[k]||'') :
				E('input',{type:'text',value:r[k]||'',placeholder:_('Inherit')}),help,k!=='radio_max_sta');
		}
		let lastBand;
		const choices = {[r.radio]:r.channel};
		function read() {
			return {...r,ap:scope.value==='all'?'':scope.value==='one'?pickerUI.values()[0]:undefined,radio:radio.value,
				...Object.fromEntries(Object.entries(fields).map(([k,el])=>[k,el.value]))};
		}
		function refresh() {
			pickerUI.node.parentNode.parentNode.hidden = scope.value!=='one';
			if (radio.value!==lastBand) {
				if (lastBand) choices[lastBand] = channel.value;
				lastBand = radio.value;
				const pool = (policy.channels[lastBand-1]||[]).map(String);
				const selected = choices[lastBand]||'';
				if (selected && !pool.includes(selected)) pool.push(selected);
				dom.content(channel,['',...pool].map(v=>E('option',{value:v},[text(v||_('Inherit'))])));
				channel.value = selected;
				channel.disabled = !lastBand;
			}
			const draft = read(), ap = find(draft.ap);
			for (const option of radio.children)
				option.disabled = !!(option.value && ap && policy.legacy(ap));
			const shared = draft.ap && radios.find(o=>o!==original && !o.ap && o.radio===lastBand);
			const base = key => shared?.[key] ? shared[key]+' ('+_('All APs')+')' :
				(key==='channel'?(lastBand==='1'?'1':'36'):'128')+' ('+_('Template')+')';
			// Show inheritance on the fields it affects, even when another value is selected.
			const ready = draft.ap!=null && !!lastBand;
			if (channel.firstChild) dom.content(channel.firstChild,text(ready ? _('Inherit')+' · '+base('channel') : _('Inherit')));
			fields.radio_max_sta.placeholder = ready ? _('Inherit')+' · '+base('radio_max_sta') : _('Inherit');
			const changes = describeRadio(draft);
			const warning = draft.ap==='' ? _('Includes future APs. Only modern drivers apply overrides.') :
				ap && (policy.legacy(ap) || ap.driver==='probe') ? _('Driver does not apply radio overrides') : '';
			const preview = ready && changes ? [draft.ap?(ap?policy.name(ap):draft.ap):_('All APs'),policy.bands[lastBand-1],changes].join(' · ') : '';
			summary.hidden = !warning && !preview;
			dom.content(summary,[
				...(warning ? [E('div',{class:'cbi-value-description'},[text(warning)])] : []),
				...(preview ? [E('div',{class:'cbi-value'},[
					E('div',{class:'cbi-value-title'},[text(_('Override preview'))]),
					E('div',{class:'cbi-value-field'},[text(preview)])
				])] : [])
			]);
		}
		watch(d,pickerUI,refresh);
		d.show(summary,refresh,problem);
	}
	function load(rows) {
		remember();
		networks = rows.filter(r=>r['.type']==='wlan').map(w=>({...w}));
		radios = rows.filter(r=>r['.type']==='radio').map(r=>({ap:'',...r}));
		draw();
	}
	function validate(navigate) {
		for (const w of networks) {
			const issue = networkProblem(w);
			if (issue) { navigate('wireless'); editNetwork(w,issue); throw Error(issue[1]); }
		}
		for (const r of radios) {
			const issue = radioError(r,radios,find(r.ap));
			if (issue) { navigate('radio'); editRadio(r,issue); throw Error(issue[1]); }
		}
	}
	return {load,validate,
		rows:()=>({wlan:networks,radio:radios}),
		update() { remember(); draw(); updateDialog?.(); },
		filter(id) { filter=id; drawRadios(); },
		findNetwork(ssid) { search.value=ssid; drawNetworks(); },
		wireless:E('div',{class:'cbi-section pipit-editor'},[
			E('h3',{},[text(kindLabels.wlan)]),search,networkList,
			E('div',{class:'cbi-section-create'},[button(_('Add wireless network'),()=>editNetwork(),'cbi-button-add')])]),
		radio:E('div',{class:'cbi-section pipit-editor'},[
			E('h3',{},[text(kindLabels.radio)]),radioList,
			E('div',{class:'cbi-section-create'},[button(_('Add radio override'),()=>editRadio(),'cbi-button-add')])])};
}

const interfaces = rpc.declare({object:'network.interface',method:'dump',reject:true});
const readConfig = rpc.declare({object:'uci',method:'get',params:['config'],expect:{values:{}},reject:true});
const kindLabels = {wlan:_('Wireless networks'),radio:_('Radio overrides')};
const serviceLabels = {binding:_('Controller and binding'),monitoring:_('Client monitoring'),maintenance:_('Maintenance')};
const same = (a,b) => JSON.stringify(a)===JSON.stringify(b);
function snapshot(rows) {
	return rows.map(row=>Object.entries(row).filter(([k])=>k!=='.index').sort(([a],[b])=>a.localeCompare(b)));
}

// Keep LuCI's map and transaction workflow. No UCI writes while editing rows.
function writeRows(uci, base, groups) {
	for (const [type, rows] of Object.entries(groups)) {
		const old = base.filter(r=>r['.type']===type);
		for (const r of old)
			if (!rows.some(v=>v['.name']===r['.name'])) uci.remove('pipit',r['.name']);
		for (const row of rows) {
			const before = old.find(r=>r['.name']===row['.name']);
			const id = before ? row['.name'] : uci.add('pipit',type);
			for (const [k,v] of Object.entries(row)) {
				if (k.startsWith('.') || same(v,before?.[k])) continue;
				if (v === '' || (Array.isArray(v) && !v.length)) {
					if (before?.[k]!=null) uci.unset('pipit',id,k);
				} else uci.set('pipit',id,k,v);
			}
		}
	}
}

async function settings(getStatus, go, refresh, renderStatus) {
	const m = new form.Map('pipit'), uci = m.data;
	const s = m.section(form.NamedSection,'main','controller');
	const resolved = await interfaces().then(r=>r.interface||[]).catch(()=>[]);
	const scope = E('div',{role:'status',class:'pipit-scope'});
	const device = E('div',{class:'cbi-value-description',role:'status'}), schedule = E('p');
	const options = [], lists = editors(getStatus,dirty);
	let base, group = 'binding', saving = false;
	function field(type,key,title,def,datatype,help) {
		const o = s.option(type,key,title,help);
		if (def!=null) { o.default=def; o.rmempty=false; }
		if (datatype) o.datatype=datatype;
		o.retain=true;
		options.push({group,key,title,o});
		return o;
	}
	field(form.Flag,'enabled',_('Enable controller'),'0');
	field(form.Flag,'discovery_only',_('Discovery only'),'0',null,
		_('Listen without replying. Closes active sessions and suspends scheduled operations.'));
	const network = field(form.Value,'network',_('OpenWrt network'),null,'uciname',
		_('Takes precedence over the direct device. Clear to bind directly.'));
	network.value('',_('Use direct device'));
	for (const entry of resolved) network.value(entry.interface,entry.interface);
	field(form.Value,'interface',_('Direct device'),'br-lan','maxlength(15)',_('Used when OpenWrt network is blank.'));
	group='monitoring';
	field(form.Value,'grace',_('Departure grace (seconds)'),'15','range(0,600)');
	field(form.Value,'retention',_('Client retention (days)'),'7','range(1,365)');
	field(form.Flag,'monitor',_('Log weak signal events'),'0',null,_('Logging alone does not disconnect clients.'));
	for (const [k,title,v] of [['warn1','2.4 GHz','-65'],['warn2','5 GHz','-70']])
		field(form.Value,k,title+' '+_('warning (dBm)'),v,'range(-95,-60)').depends('monitor','1');
	group='maintenance';
	field(form.Flag,'reboot',_('Weekly AP reboot'),'0',null,
		_('Interrupts service on managed APs. Offline, busy and Probe APs are skipped. Time is UTC.'));
	const day = field(form.ListValue,'day',_('Day (UTC)'),'1');
	[_('Sunday'),_('Monday'),_('Tuesday'),_('Wednesday'),_('Thursday'),_('Friday'),_('Saturday')].forEach((v,i)=>day.value(String(i),v));
	day.depends('reboot','1');
	const time = field(form.Value,'reboot_time',_('Reboot time (UTC)'),'04:00:00');
	time.depends('reboot','1');
	time.validate=(_,v)=>/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(v)||_('Use HH:MM:SS.');
	const value = key=>options.find(f=>f.key===key).o.formvalue('main');
	function stateInfo() {
		const status = getStatus();
		const net = value('network');
		const info = resolved.find(n=>n.interface===net);
		device.hidden = !net;
		const name = info?.l3_device || info?.device;
		const message = !net ? '' : name ? _('Network device') + ': ' + name :
			_('OpenWrt could not identify the device for this network.');
		if (device.textContent !== message) dom.content(device,text(message));
		const t = value('reboot_time'), weekday = Number(value('day'));
		schedule.hidden = value('reboot')!=='1' || time.validate(null,t)!==true || !Number.isInteger(weekday);
		if (!schedule.hidden) {
			const date = new Date();
			date.setUTCDate(date.getUTCDate()+(weekday-date.getUTCDay()+7)%7);
			date.setUTCHours(...t.split(':').map(Number),0);
			if (date.getTime()<=Date.now()) date.setUTCDate(date.getUTCDate()+7);
			const names = status.devices.filter(a=>a.connected && a.status==='adopted' && a.driver!=='probe').map(policy.name);
			dom.content(schedule,text(_('Next occurrence in browser time')+' · '+date.toLocaleString()+' · '+
				_('Online now')+' · '+(status.error?_('Unavailable'):names.join(', ')||'0')));
		}
	}
	function dirty() {
		const parts = [];
		for (const [type,rows] of Object.entries(lists.rows())) {
			const old = base.filter(r=>r['.type']===type);
			if (rows.length!==old.length || rows.some((row,i)=>Object.entries(row).some(([k,v])=>!same(v??'',old[i]?.[k]??''))))
				parts.push(kindLabels[type]);
		}
		for (const [key,title] of Object.entries(serviceLabels))
			if (options.some(f=>f.group===key && (f.o.formvalue('main')??'')!==(f.o.cfgvalue('main')??f.o.default??''))) parts.push(title);
		dom.content(scope,text((parts.length?_('Unsaved edits')+' · '+parts.join(' / '):_('No unsaved edits'))+' · '+
			_('Save & Apply includes all pending LuCI changes.')));
		stateInfo();
	}
	// Group the native option nodes inside the section, retaining data-field,
	// data-section-id and LuCI dependency tracking across redraws.
	s.renderOptions = async function(tab,sid) {
		const nodes = await this.renderChildren(tab,sid,false);
		const groups = {binding:[],monitoring:[],maintenance:[]};
		nodes.forEach((node,i)=>{
			const {key,group,title} = options[i];
			if (key==='monitor') groups[group].push(E('h4',{},[text(_('Weak signal'))]));
			node.querySelector('input[type="checkbox"]')?.setAttribute('aria-label',title);
			if (key==='network') node.querySelector('.cbi-value-field').appendChild(device);
			groups[group].push(node);
		});
		groups.maintenance.push(schedule);
		return E('div',{class:'pipit-controller'},Object.entries(serviceLabels).map(([key,title])=>
			E('section',{},[E('h3',{},[text(title)]),...groups[key]])));
	};
	const node = await m.render();
	if (m.readonly || !uci.get('pipit','main')) return null;
	function load() {
		base = uci.sections('pipit');
		lists.load(base);
		dirty();
		renderStatus(getStatus());
	}
	load();
	node.addEventListener('change',dirty);
	node.addEventListener('input',dirty);
	function navigate(key) {
		go(key==='wireless' || key==='radio' ? key : 'controller');
	}
	async function save() {
		if (saving) throw Error(_('Save in progress'));
		saving=true;
		node.inert = lists.radio.inert = lists.wireless.inert = true;
		try {
			m.checkDepends();
			for (const {o,group,key} of options) {
				if (!o.isActive('main')) continue;
				const el = node.querySelector('[data-name="'+key+'"] input, [data-name="'+key+'"] select');
				el?.dispatchEvent(new Event('blur'));
				if (!o.isValid('main') || (!o.rmempty && !value(key))) {
					node.inert = false;
					navigate(group);
					el?.focus();
					throw Error(o.getValidationError('main') || _('Check the highlighted field.'));
				}
			}
			const [config] = await Promise.all([readConfig('pipit'), refresh()]);
			lists.validate(navigate);
			const fresh = Object.values(config).sort((a,b)=>a['.index']-b['.index']);
			if (!same(snapshot(fresh),snapshot(base)))
				throw Error(_('Pipit settings changed elsewhere. Reload before saving.'));
			try {
				await m.save(()=>writeRows(uci,base,lists.rows()),true);
			} catch (e) {
				// Drop only this package's unsent mutations before a retry.
				uci.unload('pipit');
				await uci.load('pipit');
				throw e;
			}
			load();
		} catch (e) {
			ui.addNotification(null,E('p',{},[text(e.message)]));
			throw e;
		} finally { saving = node.inert = lists.radio.inert = lists.wireless.inert = false; }
	}
	return {node,scope,lists,save,
		disabled:()=>base.find(r=>r['.name']==='main')?.enabled==='0',
		async reset() { if (!saving) { await m.reset(); load(); } },
		update() { stateInfo(); lists.update(); },
		openRadio(id) { lists.filter(id); navigate('radio'); }};
}

return view.extend({
	// UI handlers must settle after a validation error. LuCI's button wrapper
	// does not catch rejected promises. Never proceed to Apply on failure.
	async handleSave() {
		try { await this.editor.save(); return true; }
		catch { return false; } // The editor already showed the specific error.
	},
	async handleSaveApply(ev, mode) {
		if (await this.handleSave()) return ui.changes.apply(mode == '0');
	},
	handleReset() { return this.editor.reset(); },
	addFooter() {
		if (this.editor && !this.footerMounted) {
			this.settingsActions.appendChild(this.super('addFooter', []));
			this.footerMounted = true;
		}
		return document.createDocumentFragment();
	},

	async render() {
		const notice = E('strong', {role:'status'}, [text(_('Loading controller status…'))]);
		const details = E('div',{class:'pipit-status-details'});
		let expiry, current, pending, tabs, editor;
		let lastStatus, lastReloadFailed;
		const admin = L.hasViewPermission() === true;
		const go = key=>tabs.activate(key);
		const openController = button(_('Open controller settings'),()=>{
			go('controller');
			document.getElementById?.('pipit-tab-controller')?.focus();
		});
		const openRadio = id=>editor?.openRadio(id);
		const openNetwork = ssid=>{ if (!editor) return; go('wireless'); editor.lists.findNetwork(ssid); };
		const entries = monitoring(refresh, admin, go, openRadio, openNetwork);
		const plan = planner(admin ? openRadio : null), health = overview(notice, details);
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
			renderStatus(data);
			current = data;
			// Expire the local preview even when LuCI has paused polling.
			clearTimeout(expiry);
			if (!error) expiry = setTimeout(() => {
				plan.update({error:_('Resume LuCI polling to recalculate.'),devices:[],stale:true});
			}, 30000);
			for (const item of Object.values(entries)) item.update(data);
			plan.update(data);
			editor?.update();
			health.update(data);
			return data;
		}
		function renderStatus(data) {
			const {error} = data;
			const stopped = stoppedService(error);
			const disabled = stopped && editor?.disabled();
			const denied = /access denied|permission denied/i.test(error);
			const online = data.devices.filter(a=>a.connected).length;
			const clients = data.devices.reduce((n,a)=>n+connectedClients(a).length,0);
			const status = error ? (disabled ? _('Controller disabled') :
				denied ? _('You do not have permission to view controller status.') :
				stopped ? _('Controller is not running') : _('Could not read controller status. Try refreshing.')) :
				[data.discovery_only ? _('Discovery only') : _('Controller running'),
					online + ' ' + _('APs online'), clients + ' ' + _('clients'),
					(data.counters?.discovery_requests || 0) + ' ' + _('discovery requests')].join(' · ');
			if (notice.textContent !== status) dom.content(notice, text(status));
			const reloadFailed = data.config_reload?.result === 'failed';
			if (status !== lastStatus || reloadFailed !== lastReloadFailed || error!==current?.error) {
				dom.content(details, disabled ? openController :
					error ? E('details', {}, [
					E('summary', {}, [text(_('Technical details'))]), E('p', {}, [text(error)])
				]) : reloadFailed ? E('p', {class:'alert-message warning', role:'status'}, [
					text(_('Pipit could not finish reloading settings. Check the system log before retrying.'))
				]) : []);
				lastStatus = status;
				lastReloadFailed = reloadFailed;
			}
		}
		function refresh() {
			if (!pending) pending = fetchStatus().finally(() => { pending = null; });
			return pending;
		}
		await refresh();
		if (admin) {
			try { editor = await settings(()=>current,go,refresh,renderStatus); }
			catch (e) { ui.addNotification(null,E('p',{},[text(_('Unable to load Pipit settings.'))])); }
		}
		this.editor = editor;
		renderStatus(current);
		this.footerMounted = false;
		this.settingsActions = E('div',{},editor?[editor.scope]:[]);
		tabs = dashboardTabs([
			['overview',_('Overview'),health.node], ['aps',_('Access points'),entries.aps.node],
			...(editor ? [['wireless',kindLabels.wlan,editor.lists.wireless]] : []),
			['plan',_('Channel planner'),plan.node],
			...(editor ? [['radio',kindLabels.radio,editor.lists.radio]] : []),
			['clients',_('Clients'),entries.clients.node],
			['events',_('Events'),entries.log.node],
			...(editor ? [['controller',_('Controller'),editor.node]] : [])
		], key => {
			openController.hidden = key==='controller';
			if (key==='aps') entries.aps.loadCatalog();
			this.settingsActions.hidden = !['controller','wireless','radio'].includes(key);
		});
		const heading = E('h2', {class:'pipit-title'}, [
			E('img', { src: L.resource('pipit/logo.svg'), width: 36, height: 36, alt: '' }),
			_('Pipit AP Controller')
		]);
		const root = E('div', {class:'pipit-view'}, [
			E('link', {rel:'stylesheet', href:L.resource('pipit/dashboard.css')}), heading,
			E('p', {class:'cbi-map-descr'}, [text(_('Manage access points, wireless networks and connected clients.'))]), tabs, this.settingsActions
		]);
		poll.add(refresh, 10);
		return root;
	}
});
