'use strict';
'require view';
'require form';
'require rpc';
'require ui';
'require poll';
'require dom';
'require pipit.policy as policy';
'require pipit.catalog as catalog';
'require pipit.roaming as profiles';
'require pipit.journal as journal';
'require pipit.activity as activity';
'require pipit.batch as batch';

// Same lookup as LuCI network.getHostHints(), without loading interface or UCI state.
const hostHintsCall = rpc.declare({object:'luci-rpc',method:'getHostHints',expect:{'':{}},reject:true});
const statusCall = rpc.declare({ object: 'pipit', method: 'status', reject: true });
const batchCall = rpc.declare({object:'pipit',method:'batch_review',params:['value'],reject:true});
const pendingConfig = rpc.declare({object:'uci',method:'changes',params:['config'],reject:true});
const portPreviewCall = rpc.declare({object:'pipit',method:'port_preview',params:['identity','value'],reject:true});
const stoppedService = message=>/no such file or directory|connection refused/i.test(message);
function actionFailure(error) {
	const message = /^Cannot persist(?: |$)/.test(error.message) ? _('Could not save controller state. Check free space and write permissions, then retry.') :
		stoppedService(error.message) ? _('Controller is not running') :
		/access denied|permission denied/i.test(error.message) ? _('You do not have permission for this action.') : error.message;
	ui.addNotification(null,E('p',{},[text(message)]));
}

const freshMetrics = (ap,s)=>ap.connected && s.evidence!=='left' && Number.isFinite(s.metrics_age) &&
	s.metrics_age>=0 && s.metrics_age<120 ? s.metrics : null;
function clientRates(m) {
	if (!Number.isFinite(m?.up_kbps) || !Number.isFinite(m?.down_kbps)) return null;
	const rate=(arrow,label,value)=>E('div',{class:'nowrap'},[
		E('span',{role:'img','aria-label':label,title:label},[text(arrow)]),text(' '+value)
	]);
	return E('div',{class:'pipit-client-rates'},[
		rate('↑',_('Upload (Kbps)'),m.up_kbps),
		rate('↓',_('Download (Kbps)'),m.down_kbps)
	]);
}
const connectedClients = ap=>ap.connected ? ap.stations.filter(s=>s.evidence!=='left') : [];
// Radio RSSI is an observation, never a slot assignment. Resolve the
// controller's optional display hint only within this status snapshot.
function radioSample(s) {
	return s.element===51 && s.evidence==='sample' && s.mapped===false &&
		!s.slot && !s.ssid && Number.isInteger(s.reported_radio) && s.reported_radio>0;
}
function hintedNetwork(ap,s) {
	if (!radioSample(s) || !ap.connected || !ap.configured || ap.provision_status!=='confirmed' ||
		ap.networks?.length!==1 || !s.slot_hint || s.slot_hint!==ap.networks[0].slot ||
		Number(policy.slotBand(s.slot_hint))!==s.reported_radio) return null;
	return ap.networks[0];
}
function clientBandName(s) {
	return radioSample(s) ? policy.bands[s.reported_radio-1] || '–' : band(s.slot);
}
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
		const counts = new Map(), cells = new Map(), observations = new Map();
		for (const s of ap.stations) {
			const hint=hintedNetwork(ap,s);
			if (hint) observations.set(hint.slot,(observations.get(hint.slot)||0)+1);
			else counts.set(s.slot,(counts.get(s.slot)||0)+1);
		}
		for (const n of ap.networks || []) {
			const key = JSON.stringify([n.slot,n.ssid,n.vlan,n.security]);
			if (!columns.has(key)) {
				const label = JSON.stringify([n.ssid,band(n.slot)]);
				labels.set(label,(labels.get(label)||0)+1);
				columns.set(key,{...n,label,key});
			}
			cells.set(key,counts.get(n.slot)||0);
		}
		return {ap,cells,observations};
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
		return E('th',{class:'th',scope:'col'},[text(detail.join(', '))]);
	});
	return E('div',{class:'pipit-scroll',tabindex:'0',role:'region','aria-label':_('Network assignments')},[
		E('table',{class:'table valign-middle pipit-matrix'},[
			E('colgroup',{span:1}),
			...groups.map(([,items])=>E('colgroup',{span:items.length})),
			E('thead',{},[
				E('tr',{class:'tr'},[E('th',{class:'th',scope:'col',rowspan:2},[text(_('Access point'))]),...titles]),
				E('tr',{class:'tr pipit-bands'},headers)
			]),
			E('tbody',{},rows.map(({ap,cells,observations})=>E('tr',{class:'tr'},[
				E('th',{class:'th',scope:'row'},[withDetail(ap.displayName,ap.groupLabel)]),
				...networks.map(({key,slot})=>{
					if (!cells.has(key)) return E('td',{class:'td','aria-label':_('Not assigned')},[text('—')]);
					const count = cells.get(key), channel = configuredChannel(ap,slot);
					const inferred=ap.connected && observations.get(slot);
					return E('td',{class:'td'},[E('div',{class:'pipit-count-channel'},[
						...(!count && inferred ? [] : [E('span',{class:'pipit-assigned'+(ap.connected && count?' pipit-active':'')},
							[text(ap.connected ? count : _('Offline'))])]),
						...(inferred ? [E('small',{},[text(_('%d inferred').replace('%d',inferred))])] : []),
						...(channel ? [E('span',{class:'pipit-channel'},[text(_('CH')+' '+channel)])] : [])
					])]);
				})
			])))
		])
	]);
}

function apNames(aps) {
	const names = new Set(), duplicates = new Set();
	for (const ap of aps) {
		if (names.has(ap.name)) duplicates.add(ap.name);
		names.add(ap.name);
	}
	return ap=>ap.name && duplicates.has(ap.name) ? ap.name+' ('+ap.identity.slice(-8)+')' : policy.name(ap);
}

// The setup guide and Overview follow the same status poll. Keep controls
// mounted so a discovery never opens a dialog or moves the operator.
function apSetup(admin, review, openSettings) {
	let dialog, state, inController = false;
	const add = button(_('Add new AP'),show,'cbi-button-add');
	function close() {
		dialog = null;
		ui.hideModal();
	}
	function prompt(modal) {
		const message = E('p',{role:'status'});
		const pending = button(_('Review pending APs'),()=>{
			if (!state.count) return;
			if (modal) close();
			review();
		},'cbi-button-action');
		const configure = admin && button(_('Open controller settings'),()=>{
			if (configure.hidden) return;
			if (modal) close();
			openSettings();
		});
		const dismiss = modal && cancelButton(_('Close'),()=>{
			close();
			add.focus({preventScroll:true});
		});
		const actions = E('div',{class:'pipit-toolbar pipit-setup-actions'+(modal ? ' right' : '')},[
			...(modal ? [dismiss] : [add]),...(configure ? [configure] : []),pending
		]);
		return {message,actions,update() {
			const value = modal ? state.guide : state.overview;
			if (message.textContent!==value) dom.content(message,text(value));
			message.hidden = !value;
			const active = document.activeElement;
			pending.hidden = !state.count;
			if (configure) configure.hidden = inController || !state.canEdit ||
				!(state.checkSettings || (modal && !state.count));
			// Only recover focus if a poll removed the currently focused action.
			if ((active===pending && pending.hidden) || (configure && active===configure && configure.hidden))
				(dismiss || add).focus({preventScroll:true});
		}};
	}
	const panel = prompt(false);
	function show() {
		dialog = prompt(true);
		dialog.update();
		const steps = E('ol',{class:'pipit-setup-steps'},[
			E('li',{},[
				text(_('If your AP has a FAT/FIT switch, set it to FIT (managed mode) before connecting power. Follow the printed label.')),
				E('span',{class:'pipit-fit-switch'},[
					E('img',{src:L.resource('pipit/fit-switch.svg'),width:168,height:72,
						alt:_('FAT/FIT switch set to FIT (managed mode)')})
				])
			]),
			E('li',{},[text(_('Connect the AP uplink by Ethernet to a router LAN port or a switch port on the same network as the controller.'))]),
			E('li',{},[text(_('Use compatible PoE or the power supply specified for your AP. Check power and the Ethernet link.'))])
		]);
		ui.showModal(_('Add new AP'),[E('div',{class:'pipit-dialog pipit-setup'},[steps,dialog.message,dialog.actions])],'cbi-modal');
	}
	function update(data, canEdit, status) {
		const count = data.error || data.stale ? 0 :
			data.devices.reduce((sum,ap)=>sum+(ap.status==='pending' ? 1 : 0),0);
		const waiting = _('Waiting for access points to announce themselves.');
		const found = count===1 ? _('One AP is waiting for review.') :
			_('%d APs are waiting for review.').replace('%d',count);
		let guide, overview, checkSettings = false;
		if (data.stale) {
			overview = guide = _('Resume LuCI polling to check for new APs.');
		} else if (data.error) {
			checkSettings = true;
			overview = canEdit ? '' : _('Ask an administrator to check the controller.');
			guide = [status,overview].join(' ').trim();
		} else {
			let next = '';
			if (data.discovery_only)
				next = canEdit ? _('Discovery only is on. Review controller settings before adoption.') :
					_('Discovery only is on. Ask an administrator to review controller settings.');
			else if (count)
				next = admin ? _('Check the AP label, then choose Manage → Adopt AP. Probe starts an active join without provisioning.') :
					_('Check the AP label and ask an administrator to adopt it.');
			guide = [count ? found : waiting,next].join(' ').trim();
			overview = count || !data.devices.length ? guide : '';
			checkSettings = data.discovery_only || !data.devices.length;
		}
		state = {count,guide,overview,canEdit:canEdit && !data.stale,checkSettings};
		panel.update();
		if (dialog?.message.isConnected) dialog.update();
		else dialog = null;
	}
	return {message:panel.message,actions:panel.actions,update,tab(key) {
		inController = key==='controller';
		panel.update();
	}};
}

// AP groups describe current inventory only. They never select a wireless
// profile, change a candidate set or limit the scope of a shared setting.
const groupId = ap=>ap.ap_group ?? 'default';
function apGroups(data) {
	if (!Array.isArray(data?.ap_groups) || data.ap_groups.length>64 || data.error || data.stale) return null;
	const labels = new Map([['default',_('Default')]]);
	for (const row of data.ap_groups) {
		if (typeof row?.id!=='string' || !/^g[1-9]\d{0,9}$/.test(row.id) ||
			labels.has(row.id) || typeof row.name!=='string' || !row.name)
			return null;
		labels.set(row.id,row.name);
	}
	return data.devices.every(ap=>labels.has(groupId(ap))) ? labels : null;
}

// Supply labels as text, including names that contain markup.
function optionsFor(input, entries, value) {
	dom.content(input,Array.from(entries,([id,name])=>E('option',{value:id},[text(name)])));
	input.value = value;
}

function groupFilter(change) {
	const node = E('div',{class:'pipit-group-filter',hidden:true}), input = select([],'');
	input.setAttribute('aria-label',_('AP group'));
	input.onchange = change;
	let labels, signature, instance;
	return {node,input,
		get active() { return labels?.size>1; },
		get value() { return input.value; },
		matches(ap) { return !input.value || (ap && groupId(ap)===input.value); },
		label(ap) { return labels?.size>1 && ap ? labels.get(groupId(ap)) : ''; },
		reset() { input.value = ''; },
		update(data) {
			labels = apGroups(data);
			const next = JSON.stringify(Array.from(labels || []));
			if (signature===next && instance===data.instance) return false;
			const value = instance===data.instance && labels?.has(input.value) ? input.value : '';
			signature = next;
			instance = data.instance;
			node.hidden = !labels || labels.size===1;
			optionsFor(input,node.hidden ? [] : [['',_('All groups')],...labels],value);
			if (node.hidden) dom.content(node,[]);
			else if (!node.contains(input)) dom.content(node,widgets.get(input).node);
			return true;
		}
	};
}

function overview(notice, details, setup) {
	const map = E('div',{class:'pipit-scroll',role:'region',tabindex:'0','aria-label':_('Wireless topology')});
	const matrix = E('div'), traffic = E('div');
	let scale = 100, signature, snapshot;
	const groups = groupFilter(()=>update(snapshot));
	groups.input.id = 'pipit-overview-group';
	groups.input.setAttribute('aria-describedby','pipit-overview-scope');
	const filter = E('div',{class:'pipit-toolbar pipit-overview-filter',hidden:true},[
		E('label',{for:groups.input.id},[text(_('AP group'))]),groups.node,
		E('span',{class:'description',id:'pipit-overview-scope'},[
			text(_('Filters the topology, network assignments and AP traffic.'))
		])
	]);
	const noMembers = E('p',{class:'pipit-empty',hidden:true});
	function zoom(delta) {
		scale = Math.max(75,Math.min(175,scale+delta));
		map.style.fontSize = scale+'%';
	}
	const topology = E('section',{},[
		E('h3',{},[text(_('Wireless topology'))]),
		E('div',{class:'pipit-toolbar'},[
			E('span',{class:'description'},[text(_('Lines show management relationships. Expand an AP to see networks and clients.'))]),
			E('div',{class:'pipit-zoom'},[
				button(_('Zoom in'),()=>zoom(25)),button(_('Zoom out'),()=>zoom(-25))
			])
		]),
		map
	]);
	const assignments = E('section',{},[
		E('h3',{},[text(_('Network assignments'))]),
		E('p',{class:'description'},[text(_('Green means at least one client is connected. CH shows the configured channel. A zero means idle. A dash means unassigned. Offline counts are unknown.'))]),
		matrix
	]);
	const rates = E('section',{},[
		E('h3',{},[text(_('Wireless traffic by AP'))]),
		E('p',{class:'description'},[text(_('Rates use complete radio reports when available. Otherwise, coverage shows reporting clients out of connected clients. Reports expire after two minutes.'))]),
		traffic
	]);
	const signalUpdates = new Map();
	function branch(ap,expanded) {
		const readings = new Map();
		function stationRow(c) {
			const reading = E('small',{hidden:true});
			if (c.mac) readings.set(c.mac,reading);
			return E('div',{class:'pipit-station'},[
				E('span',{title:c.name||c.mac},[text(c.name||c.mac),
					...(radioSample(c) ? [text(' ('+(hintedNetwork(ap,c) ? _('Inferred WLAN') : _('Signal only'))+')')] : [])]),reading
			]);
		}
		const slots = new Map((ap.networks||[]).map(n=>[n.slot,{slot:n.slot,ssid:n.ssid,clients:[]}]));
		for (const station of ap.stations) {
			const slot=hintedNetwork(ap,station)?.slot || station.slot;
			if (!slots.has(slot))
				slots.set(slot,{slot,ssid:station.ssid||_('Unknown network'),clients:[]});
			slots.get(slot).clients.push(station);
		}
		const networks = groupBySSID(slots.values()).map(([ssid,entries])=>{
			const bands = [...new Set(entries.map(n=>band(n.slot)))].sort();
			const clients = entries.flatMap(n=>n.clients);
			return E('li',{},[
				E('div',{class:'pipit-ssid-heading'},[
					E('strong',{},[text(ssid)]),
					E('small',{},[text(bands.join(' / '))])
				]),
				...clients.map(stationRow)
			]);
		});
		const heading = E('div',{class:'pipit-ap-heading'},[
			deviceIcon(ap),
			E('div',{},[
				E('div',{class:'pipit-ap-name'},[text(ap.displayName)]),
				...(ap.groupLabel || ap.source_ip ? [E('div',{class:'pipit-ap-meta'},[
					...(ap.source_ip ? [E('span',{class:'pipit-ap-ip',title:ap.source_ip},[
						...(ap.connected ? [] : [text(_('Last IP')+' ')]),
						E('span',{dir:'ltr'},[text(ap.source_ip)])
					])] : []),
					...(ap.groupLabel ? [E('span',{class:'pipit-ap-group',title:ap.groupLabel},[text(ap.groupLabel)])] : [])
				])] : []),
				E('div',{class:'pipit-ap-state'},[text(state(ap) + ', ' +
					(ap.connected ? _('Clients') + ' ' + ap.stations.length : _('No live data')))])
			])
		]);
		const model = text(modelLabel(ap) || _('Unknown'));
		const node = networks.length ?
			E('details',{'data-ap':ap.identity,open:expanded.has(ap.identity)?'open':null},[
				E('summary',{},[model]),
				E('ul',{},networks)
			]) : E('div',{},[model]);
		// Build bars only for expanded APs. Signal-only polls leave the map,
		// keyboard focus and network matrix intact.
		if (readings.size) {
			let latest=ap.stations;
			function updateReadings() {
				for (const s of latest) {
					const cell=readings.get(s.mac);
					if (!cell) continue;
					const visible=node.open && s.rssi!=null;
					cell.hidden=!visible;
					dom.content(cell,visible ? clientSignal(s) : []);
				}
			}
			node.addEventListener('toggle',updateReadings);
			signalUpdates.set(ap.identity,stations=>{
				latest=stations;
				if (node.open) updateReadings();
			});
		}
		return E('li',{class:ap.connected?'pipit-online':'pipit-offline'},[
			E('div',{class:'pipit-ap-card'},[heading,node])
		]);
	}
	function drawMap(aps) {
		signalUpdates.clear();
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
		const radios = freshStatistics(ap)?.radios;
		const expected = ap.capabilities?.source === 'join' ? ap.capabilities.radios.length : ap.radios?.length;
		if (expected && radios?.length === expected &&
			radios.every(r=>Number.isFinite(r.up_kbps) && Number.isFinite(r.down_kbps))) {
			const total = key=>radios.reduce((n,r)=>n+r[key],0);
			return [withDetail(ap.displayName,ap.groupLabel),state(ap),ap.stations.length,_('All radios'),total('up_kbps'),total('down_kbps')];
		}
		const reports = ap.stations.filter(s=>freshMetrics(ap,s) &&
			Number.isFinite(s.metrics?.up_kbps) && Number.isFinite(s.metrics?.down_kbps));
		const sum = key=>reports.length ? reports.reduce((n,s)=>n+s.metrics[key],0) : null;
		return [withDetail(ap.displayName,ap.groupLabel),state(ap),ap.connected ? ap.stations.length : null,
			ap.connected ? reports.length+' / '+ap.stations.length : null,sum('up_kbps'),sum('down_kbps')];
	}
	function update(data) {
		snapshot = data;
		groups.update(data);
		filter.hidden = !groups.active;
		const all = data.devices.filter(a=>a.status==='adopted'), names = apNames(all);
		const adopted = all.filter(groups.matches).map(a=>({...a,stations:connectedClients(a),
			displayName:names(a),groupLabel:groups.label(a)}));
		noMembers.hidden = !groups.value || adopted.length>0;
		dom.content(noMembers,noMembers.hidden ? [] : text(_('No access points in this group.')));
		topology.hidden = assignments.hidden = rates.hidden = !adopted.length;
		if (!adopted.length) {
			signalUpdates.clear();
			signature = null;
			dom.content(map,[]);
			dom.content(matrix,[]);
			dom.content(traffic,[]);
			return;
		}
		const next = JSON.stringify(adopted.map(a=>[a.identity,a.displayName,a.groupLabel,a.source_ip,a.awaiting_discovery,a.connected,iconModel(a),a.networks,a.driver,a.radios,
			a.stations.map(s=>[s.slot,s.mac,s.name,s.ssid,s.reported_radio,hintedNetwork(a,s)?.slot])]));
		if (next!==signature) {
			drawMap(adopted);
			preserve(matrix,()=>dom.content(matrix,networkMatrix(adopted)));
			signature = next;
		}
		for (const ap of adopted) signalUpdates.get(ap.identity)?.(ap.stations);
		preserve(traffic,()=>dom.content(traffic,table([_('Access point'),_('State'),_('Clients'),_('Coverage'),
			_('Upload (Kbps)'),_('Download (Kbps)')],adopted.map(row),_('Wireless traffic by AP'))));
	}
	return {node:E('div',{class:'cbi-section pipit-overview'},[
		E('h3',{},[text(_('Controller status'))]),
		E('div',{class:'pipit-toolbar pipit-overview-status'},[
			E('div',{},[notice,details,setup.message]),setup.actions
		]),
		filter,noMembers,topology,assignments,rates
	]),update};
}

const actionCall = rpc.declare({
	object: 'pipit', method: 'action', params: ['action', 'identity', 'value'], reject: true
});
const text = v => document.createTextNode(String(v ?? '–'));
// Keep details on a second line in narrow cells. All values stay plain text.
function withDetail(primary, detail) {
	if (primary == null || primary === '') return text(detail ?? primary);
	const value=primary instanceof Node ? primary : text(primary);
	if (detail == null || detail === '') return value;
	return E('span',{},[value,E('br'),E('small',{},[text(detail)])]);
}
function lines(values) {
	return E('div',{},values.filter(Boolean).map(value=>E('div',{},[text(value)])));
}
const button = (label, click, style = '') =>
	E('button', { type: 'button', class: 'btn cbi-button ' + style, click }, [text(label)]);

function cancelButton(label, click = () => ui.hideModal()) {
	const el = button(label, ev=>{
		// Escape can dispatch a programmatic click even while an RPC is pending.
		if (!ev?.currentTarget.closest('.modal')?.inert) click();
	});
	el.setAttribute('data-modal-cancel','');
	return el;
}

// LuCI handles the spinner and the clicked button. Block other modal actions
// too, so a slow RPC cannot close a newer dialog or submit twice.
function actionButton(label, run, style = 'cbi-button-action') {
	return button(label, ui.createHandlerFn(null, async ev => {
		const modal = ev.currentTarget.closest('.modal');
		if (modal?.inert) return;
		if (modal) modal.inert = true;
		try { await run(); }
		catch (e) { actionFailure(e); }
		finally { if (modal) modal.inert = false; }
	}), style);
}

const widgets = new WeakMap();
function widgetInput(widget, selector='input') {
	const node = widget.render();
	const input = node.querySelector(selector);
	widgets.set(input, {node,widget});
	return input;
}

function textInput(value, options={}) {
	return widgetInput(new ui.Textfield(value, options));
}

function formRow(key, title, input, help, actions=[]) {
	const id = 'pipit-field-'+key;
	const group = input.tagName==='DIV';
	input.setAttribute('aria-label',title);
	if (group && !input.hasAttribute('role')) input.setAttribute('role','group');
	if (!group && !input.id) input.id = id;
	if (help) input.setAttribute('aria-describedby','pipit-help-'+key);
	const field = widgets.get(input)?.node || input;
	return E('div',{class:'cbi-value'},[
		E(group?'div':'label',{class:'cbi-value-title',for:group?null:input.id},[text(title)]),
		E('div',{class:'cbi-value-field'},[
			actions.length ? E('div',{class:'pipit-toolbar'},[field,
				...(actions.length>1 ? [E('div',{class:'pipit-toolbar'},actions)] : actions)]) : field,
			...(help?[E('div',{class:'cbi-value-description',id:'pipit-help-'+key},[text(help)])]:[])
		])
	]);
}

function confirmAction(title, message, accept, cancel, identity, style='cbi-button-negative') {
	const root = E('div',{class:'pipit-dialog'},[E('p',{},[text(message)])]);
	let input;
	const proceed = actionButton(title, ()=>{
		if (!input || input.value===identity) return accept();
	},style);
	if (identity) {
		input = textInput('');
		proceed.disabled = true;
		input.setAttribute('autocomplete','off');
		input.oninput = ()=>{ proceed.disabled = input.value!==identity; };
		root.append(formRow('identity',_('Type the AP identity to confirm'),input,identity));
	}
	root.append(E('div',{class:'right pipit-toolbar'},[cancelButton(_('Dismiss'),cancel),proceed]));
	ui.showModal(title,[root],...(identity?['cbi-modal']:[]));
}

function table(headers, rows, label, keys, mobileTitles=false) {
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
		return E('td', {class:'td cbi-value-field' + col.extra,
			'data-title':mobileTitles && col.title!=='#' ? col.title : null
		}, [value instanceof Node ? value : text(value)]);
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
				E('tr', {class:'tr cbi-section-table-row cbi-rowstyle-' + (1 + i % 2), 'data-row-key':keys?.[i]},
					columns.map((col,j) => cell(col,row[j])))))
		])
	]);
}

function tabGroup(specs, onChange, scope='pipit', label=_('Pipit sections'), initial) {
	const panels = specs.map(([key,title,node]) => E('div', {
		'data-tab':key, 'data-tab-title':title, 'data-tab-active':key===initial?'true':null,
		id:scope+'-panel-'+key, role:'tabpanel',
		'aria-labelledby':scope+'-tab-'+key, tabindex:'0'
	}, [node]));
	const group = E('div',initial ? {'data-section-id':scope} : {},panels);
	const root = E('div',{},[group]);
	ui.tabs.initTabGroup(panels);
	const menu = root.firstChild;
	menu.classList.add('pipit-tabs');
	menu.setAttribute('role','tablist');
	menu.setAttribute('aria-label',label);
	const tabs = Array.from(menu.querySelectorAll('a'));
	// Let LuCI own selection, validation badges and session persistence.
	// Mirror its selection for keyboard navigation and the shared footer.
	function sync(index) {
		tabs.forEach((tab,i)=>{
			tab.setAttribute('aria-selected',String(i===index));
			tab.tabIndex = i===index ? 0 : -1;
			panels[i].inert = panels[i].hidden = i!==index;
		});
		const item = tabs[index].parentNode;
		const left = item.offsetLeft, right = left + item.offsetWidth;
		if (left<menu.scrollLeft) menu.scrollLeft=left;
		else if (right>menu.scrollLeft+menu.clientWidth) menu.scrollLeft=right-menu.clientWidth;
		onChange?.(specs[index][0]);
	}
	tabs.forEach((tab,i)=>{
		tab.id = scope+'-tab-'+specs[i][0];
		tab.setAttribute('role','tab');
		tab.setAttribute('aria-controls',panels[i].id);
		tab.addEventListener('keydown',ev=>{
			const next = {ArrowRight:(i+1)%tabs.length,ArrowLeft:(i+tabs.length-1)%tabs.length,
				Home:0,End:tabs.length-1,' ':i}[ev.key];
			if (!Number.isInteger(next)) return;
			ev.preventDefault();
			tabs[next].click();
			tabs[next].focus();
		});
		panels[i].addEventListener('cbi-tab-active',()=>{
			if (panels[i].getAttribute('data-tab-active')==='true') sync(i);
		});
	});
	sync(Math.max(0,panels.findIndex(p=>p.getAttribute('data-tab-active')==='true')));
	root.activate = key=>tabs[specs.findIndex(s=>s[0]===key)]?.click();
	return root;
}

function dialogTabs(scope, title, specs, initial=specs[0][0], onChange) {
	if (specs.length===1) return specs[0][2];
	return tabGroup(specs,onChange,'pipit-'+scope,title,initial);
}

const widthHelp = _('160 MHz requires one AP with confirmed 5 GHz support and a channel from 36 to 64.');
function previewWarning(w) {
	if (w.code==='width_unverified') return E('li',{},[text(widthHelp)]);
	const source = w.source === 'join' ? _('DTLS join') : _('Unverified discovery');
	const context = [source, w.band_ghz + ' GHz', w.slot].filter(Boolean).join(', ');
	const label = {
		radio_limit: _('Configured radio capacity exceeds the reported limit'),
		band_not_reported: _('The AP did not report this band. Check the network assignment.'),
		mode_unavailable: _('The AP reports no support for the selected wireless mode.'),
		be_unverified: _('Wi-Fi 7 reported. The standard radio template is untested on this AP and does not configure MLO.'),
		ambiguous_band: _('Several radios share this band. Check slot assignments before applying.'),
		ssid_limit: _('SSID count exceeds the reported limit'),
		station_limit: _('Client limit exceeds the reported radio limit'),
		wpa3_unavailable: _('The radio reports no WPA3 support')
	}[w.code];
	return E('li', {}, [withDetail(label, w.reported == null ? context : context+', '+w.requested+' / '+w.reported)]);
}

// Presentation only. Catalog and capability lookups always take raw model text.
const xap1800 = 'TL-XAP1800GI-PoE', xap1800Build = '1.0.11 Build 20220704 Rel.57012';
const joinLabel = Symbol('Join display hint');

// Older controllers discard the product string in report 81. Use the
// observed Join profile for this one build, only in a fresh view copy.
// Never fill in a newer controller's explicit unknown or conflict.
function withJoinLabels(data) {
	if (data.discovery_only!==false || data.stale || data.devices.length>512 ||
		!data.devices.some(a=>a.firmware===xap1800Build && a.model_source===undefined) ||
		!profiles.sessionContext(data)) return data;
	const ages = profiles.sessionAges?.(data);
	if (!ages || new Set(data.devices.map(a=>a.identity)).size!==data.devices.length) return data;
	return {...data,devices:data.devices.map(ap=>{
		if (!ap.identity || typeof ap.identity!=='string' || ap.model!=='' ||
			ap.discovery_model_hint!==undefined || ap.model_source!==undefined ||
			ap.display_model!==undefined || ap.model_conflict || ap.invalid_model_name ||
			ap.hardware!=='1.0' || ap.firmware!==xap1800Build || ap.invalid_capabilities!==0 ||
			ap.phase!=='run' || ap.awaiting_discovery || !Number.isSafeInteger(ap.session) || ap.session<1) return ap;
		const age = ages.get(ap.identity), product = profiles.joinProduct(ap), c = ap.capabilities;
		if (!Number.isInteger(age) || age<0 || age>120 || product?.product!==26701133 ||
			product.revision!==ap.hardware || c.version!==1 || c.vendor!==0 ||
			!Array.isArray(c.radios) || c.radios.length!==2 ||
			!['2.4','5'].every(b=>c.radios.some(r=>r?.band_ghz===b && r.max_ssids===8 && r.max_stations===128))) return ap;
		const name = ap.name_automatic===true && /^AP-[A-F0-9]{4}$/.test(ap.name) ?
			xap1800+ap.name.slice(2) : ap.name;
		return {...ap,name,[joinLabel]:xap1800};
	})};
}

function discoveryHint(ap) {
	if (ap.model) return '';
	const hint=ap.discovery_model_hint;
	if (hint==='TL-AP306I-PoE' && ap.hardware==='3.0' && ap.firmware==='1.0.9 Build 20200812 Rel.2603')
		return hint;
	if (hint===xap1800 && ap.hardware==='1.0' && ap.firmware===xap1800Build)
		return hint;
	return '';
}
// Decoration only. Preserve old status support. Keep capability checks and
// assignment eligibility on the original discovery fields.
function iconModel(ap) {
	if (ap.model_source === 'conflict') return '';
	if (ap.model_source === 'join_apdb' || ap.model_source === 'discovery_apdb')
		return ap.display_model || '';
	return ap.model || discoveryHint(ap) || ap[joinLabel] || '';
}

function modelLabel(ap) {
	return catalog.displayModel(iconModel(ap));
}

function modelSource(ap) {
	if (ap.model_source === 'join_apdb') return _('Reported by the AP during Join');
	if (ap.model_source === 'discovery_apdb') return _('AP database report during discovery');
	if (ap.model_source === 'conflict') return _('Conflicting evidence');
	if (ap.model) return _('Reported by the AP during discovery');
	if (ap[joinLabel]) return _('Inferred from current Join profile');
	return discoveryHint(ap) ? _('Inferred from discovery profile') : '';
}

// An automatic name already contains the model. Keep the raw model
// available for the reference, icon and search even when the name is short.
function secondaryModel(ap) {
	return ap.name_automatic && ap.name?.startsWith(iconModel(ap)+'-') ? '' : modelLabel(ap);
}

function apModel(ap, icon) {
	return E('span', {class:'pipit-ap-model'}, [
		apIcon(icon), text(modelLabel(ap) || _('Unknown'))
	]);
}

function apIcon(icon) {
	const path = catalog.iconPath(icon);
	return E('span', {class:path ? 'pipit-ap-icon' : 'pipit-ap-icon pipit-ap-icon-generic',
		'aria-hidden':'true',
		style:path ? 'mask-image:url("' + L.resource(path) + '")' : null});
}

// Update only the decoration so late catalog responses preserve focus and selection.
function deviceIcon(ap) {
	const model = ap && iconModel(ap);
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
		return [E('p', {class:'description'}, [text(_('The catalog has conflicting model information.'))])];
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
			mbps + ' Mbps'].filter(Boolean).join(', '));
	rows.push([_('Published PHY rates'), rates.length ? lines(rates) : null]);
	if (hardware.dimensions)
		rows.push([_('Dimensions (W × H × D)'), hardware.dimensions.join(' × ') + ' mm']);
	const connectors = {rj45:'RJ45', ethernet:_('Ethernet'), lan:'LAN', 'wan/lan':'WAN/LAN',
		sc:'SC', sfp:'SFP', 'sfp+':'SFP+', hybrid:_('Hybrid'), optical:_('Optical')};
	const positions = {face:_('Front'), rear:_('Rear'), bottom:_('Bottom')};
	const ports = (hardware.ports || []).filter(g => Number.isInteger(g.count) && Object.hasOwn(connectors,g.kind))
		.map(({count,kind,position,speeds}) =>
			[count + ' × ' + connectors[kind], Object.hasOwn(positions,position) ? positions[position] : null,
				speeds?.length ? speeds.join('/') + ' Mbps' : null].filter(Boolean).join(', '));
	rows.push([_('Network ports'), ports.length ? lines(ports) : null], ['PoE', hardware.power?.join(', ')],
		[_('Mesh button'), hardware.buttonListed ? _('Listed') : null]);
	const visible = rows.filter(([,value]) => value);
	return [
		...notes.map(note => E('p', {class:'description'}, [text(note)])),
		...(visible.length ? [table([_('Specification'), _('Catalog value')], visible)] : [])
	];
}

function deviceHeader(ap) {
	const id = ap.identity;
	return E('div',{class:'pipit-device-header'},[
		deviceIcon(ap),
		E('div',{},[
			E('strong',{},[text(ap.name || modelLabel(ap) || id)]),
			text(' ('+state(ap)+')'),
			E('div',{class:'description'},[text([ap.name && secondaryModel(ap),(ap.name || modelLabel(ap)) && id,ap.source_ip].filter(Boolean).join(', '))])
		])
	]);
}

function section(title, children) {
	return E('div',{},[E('h4',{},[text(title)]),...children]);
}

function failedHandshake(ap) {
	const d = ap.dtls;
	return !ap.connected && !d?.current && d?.last_failure &&
		d.last_failure.attempt === d.attempts;
}

function handshakeDetails(ap) {
	const d = ap.dtls;
	const rows = [];
	if (ap.transport?.version)
		rows.push([_('Negotiated transport'), withDetail(ap.transport.version, ap.transport.cipher)]);
	if (!d) return rows.length ? table([_('DTLS handshake'), _('Value')], rows) : null;

	const stages = {
		client_hello:'ClientHello', cookie:'HelloVerifyRequest', server_hello:'ServerHello',
		certificate:'Certificate', key_exchange:'ClientKeyExchange', finished:'Finished'
	};
	const reasons = {
		protocol_version:_('Incompatible DTLS version'),
		no_protocols:_('No DTLS protocol available. Run pipit-ac --check-dtls on the controller.'),
		no_shared_cipher:_('No shared cipher suite'),
		signature:_('No compatible signature algorithm'),
		certificate:_('Certificate rejected. Check trust and device clocks.'),
		cookie:_('DTLS cookie mismatch'),
		peer_alert:_('The AP sent a DTLS alert.'),
		transport:_('The controller could not send a DTLS datagram.'),
		timeout:_('Handshake timed out. Check the AP link and UDP 5246.'),
		replaced:_('A new connection replaced this attempt.')
	};
	const summary = h => [
		stages[h.stage], h.client_version && 'ClientHello ' + h.client_version,
		h.elapsed_ms + ' ms', _('Retransmissions') + ' ' + h.retransmits
	].filter(Boolean).join(', ');
	rows.push([_('Attempts / failures / timeouts'), [d.attempts,d.failures,d.timeouts].join(' / ')]);
	if (d.current)
		rows.push([d.current.state === 'established' ? _('Handshake completed') : _('Handshake in progress'),
			summary(d.current)]);
	const last = d.last_failure;
	if (last) {
		rows.push([_('Last failed attempt') + ' #' + last.attempt, reasons[last.reason] || _('DTLS handshake failed')]);
		rows.push([_('Last handshake message'), summary(last)]);
		if (last.alert != null)
			rows.push([last.alert_from === 'ap' ? _('Alert from AP') : _('Alert from controller'), last.alert]);
	}
	return table([_('DTLS handshake'), _('Value')], rows);
}

function provisionReport(ap) {
	const failure = ap.provision_failure;
	const rows = [];
	if (failure) {
		const steps = {width_unverified:widthHelp,set:_('Set wireless network'),delete:_('Remove wireless network'),
			wireless:_('Wireless settings'),country:_('Country'),led:_('LED')};
		rows.push(E('h4',{},[text(_('Provisioning stopped'))]),
			table([_('Failed step'),_('Slot'),_('Result'),_('Completed'),_('Skipped')],
				[[steps[failure.step] || failure.step,failure.slot,failure.code,failure.completed,failure.skipped]]),
			E('p',{class:'description'},[text(_('Earlier changes may remain active. Review the preview before reapplying the full configuration.'))]));
	}
	if (ap.recovery) {
		const r=ap.recovery;
		rows.push(E('h4',{},[text(_('Recovery preview'))]),
			table([_('Action'),_('Slot')],[
				[_('Remove wireless network'),r.delete.join(', ')||'–'],
				[_('Set wireless network'),r.set.join(', ')||'–']
			]));
		if (!r.ready) rows.push(E('p',{},[text(_('Recovery is waiting for an idle, compatible AP.'))]));
	}
	if (ap.warnings?.length)
		rows.push(section(_('Configuration warnings'),[E('ul',{},ap.warnings.map(previewWarning))]));
	if (ap.reconciliation?.length) {
		const result = {confirmed:_('Acknowledged'),failed:_('Failed')};
		rows.push(section(_('WLAN status'),[
			E('p',{class:'description'},[text(_('Matching radio and WLAN IDs only. A client count cannot confirm the SSID or security settings.'))]),
			table([_('Slot'),_('Desired'),_('Last action'),_('Result'),_('Reported clients')],
				ap.reconciliation.map(r=>[r.slot,r.desired?_('Present'):_('Absent'),
					r.action==='set'?_('Set wireless network'):r.action==='delete'?_('Remove wireless network'):null,
					result[r.result]||null,r.reported_clients??null]))
		]));
	}
	if (ap.scheduled_off?.length)
		rows.push(E('p',{},[withDetail(_('Outside schedule'),ap.scheduled_off.join(', '))]));
	if (ap.schedule_deferred)
		rows.push(E('p',{role:'status'},[text(_('Waiting to apply the WLAN schedule.'))]));
	if (ap.declined_requests!=null)
		rows.push(E('p',{},[text(_('Association requests declined this session')+' '+ap.declined_requests)]));
	if (freshStatistics(ap) && ap.configured) {
		const checked = (ap.radios||[]).filter(r=>typeof r.channel_match==='boolean');
		if (checked.length)
			rows.push(table([_('Band'),_('Configured channel'),_('Reported channel'),_('Comparison')],
				checked.map(r=>[policy.bands[r.radio-1],r.channel,r.reported_channel,r.channel_match?_('Matches'):_('Different')])));
	}
	return rows;
}

function freshStatistics(ap) {
	const s = ap.statistics;
	return ap.connected && Number.isFinite(s?.age) && s.age >= 0 && s.age < 120 ? s : null;
}

function statisticsSection(s) {
	const metrics = [_('Retry (%)'),_('Loss (%)'),_('Upload (Kbps)'),_('Download (Kbps)')];
	const values = r=>[r.retry_pct,r.loss_pct,r.up_kbps,r.down_kbps];
	const rows = [E('p',{class:'description'},[text(
		_('Sample age (seconds)')+' '+s.age+'. '+_('IDs and channels are reported by the AP.')
	)])];
	if (s.radios.length)
		rows.push(table([_('Radio ID'),_('Channel'),_('Load (%)'),...metrics],
			s.radios.map(r=>[r.radio,r.channel || null,r.load_pct,...values(r)])));
	if (s.wlans.length)
		rows.push(table([_('Radio ID'),_('WLAN ID'),_('Clients'),...metrics],
			s.wlans.map(r=>[r.radio,r.wlan,r.clients,...values(r)])));
	rows.push(table([_('Associations'),_('Failed associations'),_('Authentication failures'),_('DHCP failures')],
		[[s.associated,s.failed,s.auth_failed,s.dhcp_failed]],_('Changes during the reporting interval')));
	return section(_('AP statistics'), rows);
}

// Same keys and two-minute lifetime as the controller. Never add reports
// across polls, radio IDs or RRM types. A missing sample is not a zero.
function freshReports(ap) {
	const latest = new Map();
	if (!ap.connected || !Array.isArray(ap.neighbor_reports)) return [];
	for (const r of ap.neighbor_reports) {
		if (!Number.isInteger(r?.age) || r.age < 0 || r.age >= 120 ||
		    !Number.isInteger(r.radio) || r.radio < 0 || r.radio > 255) continue;
		if (r.element !== 88 && !(r.element === 93 && r.radio <= 31 &&
		    Number.isInteger(r.neighbor_type) && r.neighbor_type >= 0 && r.neighbor_type <= 255)) continue;
		const key = r.element+'/'+r.radio+(r.element===93 ? '/'+r.neighbor_type : '');
		if (!latest.has(key) || r.age <= latest.get(key).r.age) latest.set(key,{key,ap,r});
	}
	return Array.from(latest.values());
}

const triggerTitle = _('Roaming triggers (88)');
const rrmTitle = _('RRM neighbor measurements (93)');
// Display scale only. Weak-client policy and steering use their own criteria.
function signalReading(rssi,label=rssi) {
	if (!Number.isInteger(rssi) || rssi < -127 || rssi >= 0) return text(label);
	const bars=rssi>=-55 ? 4 : rssi>=-65 ? 3 : rssi>=-75 ? 2 : 1;
	const svgNode=tag=>document.createElementNS('http://www.w3.org/2000/svg',tag);
	const icon=svgNode('svg');
	icon.setAttribute('viewBox','0 0 19 16');
	icon.setAttribute('aria-hidden','true');
	icon.setAttribute('fill','currentColor');
	for (let i=0;i<4;i++) {
		const bar=svgNode('rect');
		bar.setAttribute('x',5*i);
		bar.setAttribute('y',12-4*i);
		bar.setAttribute('width',4);
		bar.setAttribute('height',4*(i+1));
		bar.setAttribute('rx',.7);
		if (i>=bars) bar.setAttribute('opacity',.2);
		icon.appendChild(bar);
	}
	return E('span',{class:'pipit-signal',title:_('Signal strength (%d/4)').replace('%d',bars)},[icon,text(label)]);
}

function clientSignal(s) {
	return signalReading(s.rssi,s.rssi == null ? null : s.rssi+' dBm'+(s.weak ? ' ('+_('Weak')+')' : ''));
}

const reportHelp = _('Latest AP reports from the last two minutes. RSSI and noise are signed values as reported. These reports cannot confirm a steering decision or a client move.');

// AP Details includes the radio's load and noise. The cross-AP list
// links to the same snapshot and paginates before creating row controls.
function observationHeaders(trigger,detail=false) {
	return trigger ?
		[_('Radio ID'),_('Station rows'),_('With neighbors'),_('Neighbor entries'),_('Station RSSI'),
			...(detail ? [_('Load (%)'),_('Noise floor')] : []),_('Age (s)')] :
		[_('Radio ID'),_('Type code'),_('Neighbor rows'),_('With samples'),_('Samples'),_('Sample RSSI'),_('Age (s)')];
}

function observationCells(r,detail=false) {
	const range = !Number.isInteger(r.rssi_min) || !Number.isInteger(r.rssi_max) ? null :
		r.rssi_min === r.rssi_max ? signalReading(r.rssi_min) :
		E('span',{},[signalReading(r.rssi_min),text(' … '),signalReading(r.rssi_max)]);
	return r.element===88 ?
		[r.radio,r.station_rows,r.with_neighbors,r.observations,range,...(detail ? [r.load_pct,r.noise_floor] : []),r.age] :
		[r.radio,r.neighbor_type,r.neighbor_rows,r.with_samples,r.samples,range,r.age];
}

function observationTable(items) {
	const trigger = items[0].r.element===88;
	return table(observationHeaders(trigger,true),items.map(({r})=>observationCells(r,true)),
		trigger ? triggerTitle : rrmTitle,items.map(item=>item.ap.identity+'/'+item.key));
}

function radioObservations(ap) {
	const fresh = freshReports(ap);
	if (!fresh.length) return null;
	const triggers = fresh.filter(i=>i.r.element === 88);
	const neighbors = fresh.filter(i=>i.r.element === 93);
	const content = E('div',{},[
		E('p',{class:'description'},[text(reportHelp)])
	]);
	function sources(r) {
		const counts = [r.source_match,r.source_elsewhere,r.source_unknown];
		if (!counts.every(n=>Number.isInteger(n) && n >= 0 && n <= 200) ||
		    r.station_rows > 200 || counts[0]+counts[1]+counts[2] !== r.station_rows)
			return [null,null,null];
		return counts;
	}
	if (triggers.length)
		content.append(section(triggerTitle,[
			observationTable(triggers),
			E('p',{class:'description'},[text(_('Pipit compares each row with associations confirmed before this event. Unknown includes unmapped radio or WLAN IDs. These counts cannot confirm stock admission decisions or 802.11k/v/r outcomes.'))]),
			table([_('Radio ID'),_('AP and slot match'),_('Different AP or slot'),_('Unknown')],
				triggers.map(({r})=>[r.radio,...sources(r)]),_('Association check at receipt'))
		]));
	if (neighbors.length)
		content.append(section(rrmTitle,[observationTable(neighbors)]));
	return content;
}

function multiLinkSection(requests) {
	const rows = requests.flatMap(request=>request.links.map(link=>[
		request.mld, link.peer, link.radio, link.wlan, signalReading(link.rssi), request.age
	]));
	return section(_('Multi-link requests'), [
		E('p',{class:'description'},[text(_('Latest request per device in the last two minutes. Requests do not confirm a connection.'))]),
		table([_('Device address (MLD)'),_('Link address'),_('Radio ID'),_('WLAN ID'),'RSSI',_('Age (s)')],rows)
	]);
}

const templateWarning = _('The firmware reviewed for this build lists no handler for the Modern wireless template (element 118). Start with Probe.');

function showDetails(ap, initial, log) {
	const events = log.link;
	const details = E('div',{class:'pipit-dialog'},[deviceHeader(ap)]);
	const general = E('div');
	const source = modelSource(ap);
	const versions = [
		...(source ? [[_('Model source'), source]] : []),
		...(ap.hardware ? [[_('Hardware revision'), ap.hardware]] : []),
		...(ap.firmware ? [[_('Reported firmware'), ap.firmware]] : [])
	];
	if (versions.length) general.append(table([_('Device information'), _('Value')],versions));
	if (ap.model_conflict)
		general.append(E('p',{class:'alert-message warning'},[text(_('Reports disagree about the AP model or hardware revision.'))]));
	if (ap.invalid_model_name)
		general.append(E('p',{class:'description'},[text(_('The AP sent an invalid or duplicate product name. Check the printed label.'))]));
	if (catalog.needsTemplateCheck(ap))
		general.append(E('p',{class:'alert-message warning'},[text(templateWarning)]));
	const report = reportedCapabilities(ap);
	if (report) general.append(report);
	else if (!versions.length) general.append(E('p',{class:'description'},[text(_('No hardware details reported by this AP.'))]));
	const reference = E('div', {class:'pipit-hardware-reference'});
	general.append(reference);
	const panes = [['overview',_('Overview'),general]];
	const diagnostics = [handshakeDetails(ap),...provisionReport(ap)].filter(Boolean);
	if (diagnostics.length) panes.push(['diagnostics',_('Diagnostics'),E('div',{},diagnostics)]);
	const sample = freshStatistics(ap);
	const traffic = E('div');
	if (sample) traffic.append(statisticsSection(sample));
	if (ap.rate_history?.length) {
		const points = ap.rate_history.slice().reverse();
		const peak = Math.max(1,...points.flatMap(p=>p.slice(1)));
		const rate = n=>E('div',{},[E('meter',{min:0,max:peak,value:n,'aria-label':n+' Kbps'}),text(' '+n)]);
		traffic.append(section(_('AP traffic history'),[
			E('p',{class:'description'},[text(_('Last report per minute for up to one hour. Rates sum the reporting radios. Missing minutes have no sample.'))]),
			table([_('Time'),_('Upload (Kbps)'),_('Download (Kbps)')],
				points.map(([at,up,down])=>[new Date(at*1000).toLocaleTimeString(),rate(up),rate(down)]))
		]));
	}
	if (traffic.firstChild) panes.push(['traffic',_('Traffic'),traffic]);
	const observations = radioObservations(ap);
	if (observations) panes.push(['observations',_('Radio observations'),observations]);
	if (ap.connected && ap.multi_link_requests?.length)
		panes.push(['mlo',_('Multi-link requests'),multiLinkSection(ap.multi_link_requests)]);
	const history = ap.status==='adopted' ? log.activityPanel(ap) : null;
	if (history) panes.push(['activity',_('Activity'),history.node]);
	details.append(dialogTabs('details',_('Details'),panes,initial,key=>{
		if (key==='activity') history.open();
	}), E('div', {class:'right pipit-toolbar'}, [
		...(events ? [button(_('AP events'),()=>{ ui.hideModal(); events({ap:ap.identity}); })] : []),
		cancelButton(_('Close'))
	]));
	ui.showModal(_('Details'), [details], 'cbi-modal');
	catalog.load().then(index => {
		const rows = hardwareReference(catalog.match(index, ap.model), ap.capabilities?.radios || []);
		if (rows.length) dom.content(reference,[section(_('Hardware reference'),rows)]);
	});
}

// The controller owns the map and the baseline. LuCI keeps only a local
// selection and sends sparse UCI-shaped intent to the read-only planner.
function portMap(result, sample, count) {
	const setting = s=>s?.mode==='default' ? s.vlan==null :
		s?.mode==='access' && Number.isInteger(s.vlan) && !!policy.vlanId(s.vlan);
	const seen = new Set(), slots = new Set();
	return result?.state==='preview' && result.synthetic===sample && result.delivery==='none' &&
		Array.isArray(result.ports) && result.ports.length===count && count>=1 && count<=4 &&
		result.subtype===(count===1 ? 48 : 67) &&
		Array.isArray(result.changes) && result.changes.length<=count &&
		result.ports.every(p=>{
			if (!Number.isInteger(p?.jack) || p.jack<1 || p.jack>4 || seen.has(p.jack)) return false;
			if (!Number.isInteger(p.slot) || p.slot<1 || p.slot>(count===1 ? 1 : 4) || slots.has(p.slot)) return false;
			seen.add(p.jack);
			slots.add(p.slot);
			return typeof p.access==='boolean' && typeof p.clear==='boolean' &&
				setting(p.current) && setting(p.after) && result.changes.includes(p.jack)===
				(p.current.mode!==p.after.mode || p.current.vlan!==p.after.vlan);
		});
}

function portEditor(initial, target, hints, current) {
	const access = _('Access VLAN'), lan = _('Default LAN');
	const label = jack=>'LAN '+jack;
	const describe = s=>s.mode==='access' ? access+' '+s.vlan : lan;
	const same = (a,b)=>a.mode===b.mode && a.vlan===b.vlan;
	const summary = E('div',{'aria-live':'polite'}), result = E('div',{'aria-live':'polite'});
	const preview = button(_('Preview changes'),review,'cbi-button-action');
	const inputs = [];
	let generation = 0;
	const rows = initial.ports.map(p=>{
		const name = label(p.jack), before = p.current, tagged = before.mode==='access';
		const mode = select([['default',lan],['access',access]],before.mode);
		const canSwitch = tagged ? p.clear : p.access;
		mode.setAttribute('aria-label',name+', '+_('Mode'));
		// A widget's first suggestion must never supply a missing baseline ID.
		const input = {p,mode,selected:tagged};
		const vlan = p.access && vlanSelector(before.vlan,hints,{onchange:()=>{
			if (mode.value==='access') input.selected=true;
			changed();
		}});
		if (vlan) {
			vlan.node.setAttribute('aria-label',name+', '+_('VLAN ID'));
			vlan.node.addEventListener('input',changed);
		}
		const value = E('div',{},[vlan ? vlan.node : text(before.vlan)]);
		const dash = E('span',{},[text('—')]);
		function show() {
			value.hidden = mode.value!=='access';
			dash.hidden = !value.hidden;
		}
		mode.onchange = ()=>{ show(); changed(); };
		show();
		input.vlan = vlan;
		inputs.push(input);
		return [name,canSwitch ? mode : (tagged ? access : lan),E('div',{},[value,dash])];
	});
	function read() {
		const values = {}, pending = [], expected = [];
		for (const {p,mode,vlan,selected} of inputs) {
			const after = {mode:mode.value};
			if (after.mode==='access') {
				const vid = selected && (vlan ? vlan.getValue() : p.current.vlan);
				if (!vid) return {error:vlan && vlan.pending() ? _('Press Enter to confirm the VLAN ID.') : _('Use 1–4094.')};
				after.vlan = Number(vid);
			}
			expected.push(after);
			if (same(p.current,after)) continue;
			const row = {'.type':'ethernet_port',ap:target,jack:String(p.jack),mode:after.mode};
			if (after.mode==='access') row.vlan = String(after.vlan);
			values['port'+p.jack] = row;
			pending.push(label(p.jack)+', '+describe(p.current)+' → '+describe(after));
		}
		return {values,pending,expected};
	}
	function changed() {
		++generation;
		dom.content(result,[]);
		const draft = read();
		preview.disabled = !!draft.error || !draft.pending.length;
		dom.content(summary,draft.error ? text(draft.error) : draft.pending.length ?
			[E('h5',{},[text(_('Pending changes'))]),lines(draft.pending)] : text(_('No pending changes.')));
	}
	async function review() {
		const draft = read();
		if (preview.disabled || !current() || draft.error || !draft.pending.length) return;
		const ticket = ++generation;
		preview.disabled = true;
		dom.content(result,[]);
		try {
			const plan = await portPreviewCall(target,JSON.stringify({values:draft.values}));
			if (!current() || ticket!==generation) return;
			// A delayed answer for a different map cannot confirm this draft.
			if (!portMap(plan,initial.synthetic,inputs.length) || plan.subtype!==initial.subtype ||
				!plan.ports.every((p,i)=>{
					const old = inputs[i].p;
					return p.jack===old.jack && p.slot===old.slot && p.access===old.access &&
						p.clear===old.clear && same(p.current,old.current) && same(p.after,draft.expected[i]);
				})) throw Error();
			dom.content(result,table([_('Port'),_('Current'),_('Preview')],
				plan.ports.map(p=>[label(p.jack),describe(p.current),describe(p.after)]),_('Ethernet ports')));
		} catch {
			if (current() && ticket===generation)
				dom.content(result,text(_('Preview unavailable. Recheck the port inventory and settings.')));
		} finally {
			if (current() && ticket===generation) preview.disabled=false;
		}
	}
	changed();
	const titles = [_('Port'),_('Mode'),_('VLAN ID')];
	const controls = table(titles,rows,_('Ethernet ports'));
	controls.querySelectorAll('td').forEach((cell,i)=>cell.setAttribute('data-title',titles[i%titles.length]));
	controls.classList.add('pipit-port-map');
	return E('div',{},[
		E('p',{},[text(_('Preview only. Nothing is sent to the AP or saved. Check that the uplink carries the VLAN.'))]),
		controls,summary,E('div',{class:'pipit-toolbar'},[preview]),result
	]);
}

function portExample(hints, current) {
	const panel = E('div');
	const box = E('details',{},[
		E('summary',{},[text(_('Try an offline example'))]),
		E('p',{},[text(_('These two sample jacks and their settings are fictional and separate from this AP.'))]),panel
	]);
	let generation = 0;
	box.addEventListener('toggle',async()=>{
		const ticket = ++generation, valid = ()=>current() && box.open && ticket===generation;
		dom.content(panel,[]);
		if (!valid()) return;
		try {
			const plan = await portPreviewCall('example-panel','[]');
			if (!valid()) return;
			if (!portMap(plan,true,2) || plan.changes.length) throw Error();
			dom.content(panel,portEditor(plan,'example-panel',hints(),valid));
		} catch {
			if (valid()) dom.content(panel,text(_('The offline example is unavailable.')));
		}
	});
	return box;
}

function ethernetInventory(ap, passive, verified) {
	const ports = ap && !ap.awaiting_discovery ? ap.ethernet_ports : null;
	const join = passive === false && ap?.connected === true && ap.status === 'adopted' ? ports?.join : null;
	const mismatch = ports?.profile_conflict === true;
	const values = [join, ports?.discovery, mismatch ? null : ports?.firmware];
	const valid = v => Number.isInteger(v) && v >= 0 && v <= 255;
	const counts = values.filter(valid);
	const invalid = values.some(v => v != null && !valid(v));
	const conflict = new Set(counts).size > 1;
	if (join === 0 && !invalid && !conflict && !mismatch) return null;

	const pane = E('div');
	const note = message => pane.append(E('p',{},[text(message)]));
	if (mismatch) note(_('Reports disagree about the AP model or hardware revision.'));
	if (conflict) note(_('Port counts disagree. Check the AP model and firmware.'));
	if (counts.some(v => v > 4)) note(_('Counts above four are unsupported.'));
	if (!counts.length) note(_('No reliable front port count is available.'));
	else if (!valid(join)) note(_('The port count is inferred. No valid current Join count is available.'));
	if (counts.length || invalid) {
		const sources = [_('Current Join'),_('Discovery hint'),_('Firmware hint')];
		const value = v => valid(v) ? v : v == null ? _('Not reported') :
			v === 'duplicate' ? _('Duplicate report') : _('Malformed report');
		pane.append(table([_('Evidence'),_('Front ports')],values.map((v,i) =>
			[sources[i],value(v)]),_('Ethernet ports')));
	}
	if (!verified) note(_('Jack mapping, supported modes, current mode and VLAN are unknown.'));
	return pane;
}

function manage(ap, data, refresh, openRadio, moveAssignments, ports) {
	const pending = ap.status === 'pending';
	const id = ap.identity;
	const details = E('div',{class:'pipit-dialog'},[deviceHeader(ap)]);
	const controls = E('div',{class:'pipit-manage-controls'});
	const panes = [['general',_('General settings'),controls]];
	const show = ()=>{
		ports.dialog = {root:details, update:refreshPorts};
		refreshPorts();
		ui.showModal(_('Access point'),[details],'cbi-modal');
	};
	async function send(action, value = '') {
		const result = await actionCall(action, id, value);
		if (result.error) throw Error(result.error);
		ui.hideModal();
		ui.addNotification(null, E('p', {}, [text(_('Request accepted'))]), 'info');
		await refresh();
	}
	const modes = [['probe', _('Probe (no provisioning)')], ['legacy', _('Legacy (2.4 GHz, 4 slots)')]];
	if (discoveryHint(ap)!=='TL-AP306I-PoE' && !(ap.model || '').includes('TL-AP306I-PoE'))
		modes.push(['modern', _('Modern (dual band)')]);
	const driver = select(modes, pending ? 'probe' : ap.driver || 'probe');
	const modeTitle = pending ? _('Adopt AP') : _('Change mode');
	const checkTemplate = catalog.needsTemplateCheck(ap);
	function changeDriver() {
		const selected = driver.value || 'probe';
		const apply = ()=>send(pending ? 'adopt' : 'driver',selected);
		if (pending && selected==='probe') return apply();
		const notice = selected==='modern' && checkTemplate ? templateWarning+' ' : '';
		confirmAction(modeTitle,notice+_('Changing mode closes the session. Managed modes may replace AP settings at the next join. Continue?'),apply,show);
	}
	async function preview() {
		const selected = driver.value || 'probe';
		const result = await actionCall('preview',id,selected);
		if (result.error) throw Error(result.error);
		const warnings = (result.warnings || []).map(previewWarning);
		if (selected==='modern' && checkTemplate && result.commands.some(c=>c.element===118))
			warnings.unshift(E('li',{},[text(templateWarning)]));
		ui.showModal(_('Commands at next join'), [E('div',{},[
			...(warnings.length ? [E('ul',{class:'alert-message warning'},warnings)] : []),
			result.commands.length ? table([_('Command'),_('Slot'),'SSID',_('Element'),_('Value')],
				result.commands.map(c=>[c.command,c.slot,c.ssid,c.element,c.radios ?
					E('div',{},c.radios.map(r=>E('p',{},[withDetail(policy.bands[r.radio-1],describeRadio(r))]))) :
					c.command==='wlan' ? withDetail(c.security===4 ? 'WPA2 / WPA3' : 'PSK','VLAN '+c.vlan) :
					c.value || c.country])) :
				E('p',{},[text(_('No provisioning commands.'))]),
			E('div',{class:'right'},[cancelButton(_('Back'),show)])
		])],'cbi-modal');
	}
	if (data.discovery_only)
		controls.append(E('p',{},[text(_('Discovery only. The controller does not reply to access points.'))]));
	else
		controls.append(formRow('driver',_('Controller mode'),driver,
			_('Probe participates in the join handshake. For passive listening use Discovery only under Controller.'),
			[actionButton(_('Preview'),preview),actionButton(modeTitle,changeDriver,'cbi-button-positive')]));

	const diagnostics = E('div',{},provisionReport(ap));
	const handshake = handshakeDetails(ap);
	if (handshake) diagnostics.append(handshake);
	if (!pending && ap.phase)
		diagnostics.append(table([_('Session'),_('Last operation'),_('Result'),_('Queued'),_('Retries'),_('Duplicates'),_('Rejected elements')],
			[[ap.phase,ap.operation,(ap.apply_status || '–') + (ap.result_code ? ' (' + ap.result_code + ')' : ''),
				ap.remaining,ap.retries,ap.duplicates,ap.rejected]]));
	if (ap.observed_radios?.length) {
		const causes = [_('Normal'), _('Radio failure'), _('Software failure'), _('Administrative setting')];
		diagnostics.append(E('h4', {}, [_('AP-reported radio state at join')]),
			table([_('Radio ID'), _('State'), _('Cause')], ap.observed_radios.map(r => [
				r.radio, r.state === 1 ? _('Enabled') : r.state === 2 ? _('Disabled') : r.state,
				causes[r.cause] ?? r.cause
			])));
	}
	if (ap.vendor_elements)
		diagnostics.append(E('p', {}, [text(_('Received vendor elements (ID × count)') + ' ' +
			Object.entries(ap.vendor_elements).map(([k,v])=>k + ' × ' + v).join(', '))]));
	const adopted = !pending && !data.discovery_only;
	const managed = adopted && ap.driver!=='probe';
	if (adopted) {
		const alias = textInput(ap.name_automatic ? '' : ap.name || '',
			{maxlength:50,placeholder:ap.name_automatic ? ap.name : ''});
		controls.append(formRow('alias',_('Local name'),alias,
			_('Leave blank to use the model and the last four characters of the MAC address.'),[
			actionButton(_('Rename'),()=>send('rename',alias.value.trim()))]));
	}
	if (managed) {
		const led = select([['',_('Keep device setting')],['on',_('On')],['off',_('Off')]],ap.default_led);
		const networks = E('div');
		networks.append(
			table([_('Band'),'SSID','VLAN',_('Isolation requested')],(ap.networks || []).map(n=>
				[band(n.slot),n.ssid,n.vlan,n.isolate==='1'?_('Yes'):_('No')]))
		);
		const profiles = data.profiles.filter(n=>n!=='default').map(n=>
			E('input',{type:'checkbox',value:n,checked:ap.profiles.includes(n)?'checked':null}));
		if (profiles.length)
			networks.append(formRow('profiles',_('Additional profiles'),E('div',{class:'pipit-options'},profiles.map(input=>
				E('label',{},[input,text(' '+input.value+' ')]))),
				_('The default profile always applies. Changes affect this AP immediately.'),
				[actionButton(_('Apply profiles'),()=>send('assign',profiles.filter(i=>i.checked).map(i=>i.value).join(',')))]));
		panes.push(['networks',_('Assigned wireless networks'),networks]);
		controls.append(
			formRow('default-led',_('LED at next join'),led,null,[
				actionButton(_('Save default'),()=>send('default_led',led.value))]),
			formRow('led',_('Current LED'),E('div',{},[text(ap.led === 'on' ? _('On') : ap.led === 'off' ? _('Off') : ap.led || _('Unknown'))]),null,[
				actionButton(_('LED on'),()=>send('led','on')),actionButton(_('LED off'),()=>send('led','off'))]));
		if (ap.driver!=='legacy' && data.countries.length) {
			const country = select(data.countries.map(c=>[c,c]),ap.country);
			controls.append(formRow('country',_('Country'),country,null,[
				button(_('Set country'),()=>confirmAction(_('Set country'),
					_('Confirm the country matches the installation location. The AP may reconnect.')+' '+country.value,
					()=>send('country',country.value),show))]));
		}
		diagnostics.append(E('h4',{},[text(_('Network results'))]),table([_('Slot'),'SSID',_('Operation'),_('Result')],
			Object.entries(ap.apply_slots || {}).map(([slot,r])=>[slot,r.ssid,r.op,r.message || r.state])));
	}
	if (!pending && openRadio)
		controls.append(formRow('radio',_('AP controls'),E('div',{},[
			button(_('Radio overrides'),()=>{ ui.hideModal(); openRadio(id); }),
			...(moveAssignments && ap.connected===false && ap.model && ap.hardware ?
				[actionButton(_('Move assignments'),()=>moveAssignments(id))] : [])
		])));
	const versions = [
		ap.hardware && _('Hardware revision')+' '+ap.hardware,
		ap.firmware && _('Reported firmware')+' '+ap.firmware
	].filter(Boolean);
	for (const version of versions) diagnostics.append(E('p',{},[text(version)]));
	diagnostics.append(E('p', {class:'description'}, [text(_('For manual updates, confirm the hardware revision on the device and use its supported update tool. Pipit does not download or install firmware.'))]));
	const portIndex = panes.length;
	panes.push(['diagnostics',_('Diagnostics'),diagnostics]);
	if (!pending) {
		const maintenance = E('div',{class:'pipit-toolbar'});
		if (managed)
			maintenance.append(button(_('Reapply configuration'),()=>confirmAction(_('Reapply configuration'),
				_('Reapply all assigned networks? Wireless clients may disconnect.'),()=>send('reapply'),show)));
		const actions = managed ? [['reboot',_('Reboot')],['factory_reset',_('Factory reset')]] : [];
		actions.push(['forget',_('Forget')]);
		for (const [action,title] of actions)
			maintenance.append(button(title,()=>confirmAction(title,title+' '+(ap.name ? ap.name+' ('+id+')' : id),
				()=>send(action,id),show,id),'cbi-button-negative'));
		panes.push(['maintenance',_('Maintenance'),maintenance]);
	}
	// Only refresh this read-only pane. Keep the other controls and their
	// unsaved values mounted, even when a confirmed zero removes the tab.
	const tabs = E('div'), inventory = E('div'), workspace = E('div');
	const ethernet = E('div',{},[inventory,workspace]);
	const binding = [ap.model,ap.hardware,ap.firmware];
	let active = failedHandshake(ap) || ap.provision_failure ? 'diagnostics' : 'general';
	let visible, portContext;
	function refreshPorts() {
		const status = ports.current;
		const matches = status?.devices.filter(d=>d.identity===id) || [];
		const latest = matches.length===1 && data.instance===status.instance &&
			['model','hardware','firmware'].every((k,i)=>matches[0][k]===binding[i]) ? matches[0] : null;
		const p = latest?.ethernet_ports;
		const live = status?.discovery_only===false && latest?.connected===true &&
			latest.status==='adopted' && !latest.awaiting_discovery && Number.isInteger(p?.join) &&
			p.join>=1 && p.join<=4 && !p.conflict && !p.profile_conflict && !p.unsupported &&
			[p.discovery,p.firmware].every(v=>v==null || v===p.join);
		const base = latest?.port_preview;
		const verified = live && p.source==='join' && p.count===p.join && p.firmware===p.join &&
			p.conflict===false && p.profile_conflict===false && p.unsupported===false && p.inferred===false &&
			status.instance && latest.session && portMap(base,false,p.join) && !base.changes.length;
		const next = ethernetInventory(latest,status?.discovery_only,verified);
		if (next && next.textContent!==inventory.textContent)
			preserve(inventory,()=>dom.content(inventory,next));
		// Keep draft widgets mounted on harmless polls. Discard both the
		// draft and outstanding results on rejoin or changed evidence.
		const key = live ? JSON.stringify([latest.session,p,base]) : null;
		if (portContext?.key!==key) {
			const context = portContext = {key};
			const current = ()=>portContext===context && ports.dialog?.root===details && details.isConnected;
			dom.content(workspace,verified ? portEditor(base,id,ports.hints(),current) :
				live && !base ? portExample(ports.hints,current) : []);
		}
		if (visible===!!next) return;
		visible = !!next;
		const items = panes.slice();
		if (visible) items.splice(portIndex,0,['ethernet',_('Ethernet ports'),ethernet]);
		else if (active==='ethernet') active='diagnostics';
		const focused = document.activeElement;
		const restoreFocus = focused && tabs.contains(focused);
		dom.content(tabs,tabGroup(items,key=>{ active=key; },'pipit-manage',_('Access point'),active));
		if (restoreFocus)
			(tabs.contains(focused) ? focused : document.getElementById?.('pipit-manage-tab-'+active))?.focus({preventScroll:true});
	}
	details.append(tabs,
		E('div',{class:'right pipit-toolbar'},[cancelButton(_('Close'))]));
	show();
}

function select(choices, value) {
	return widgetInput(new ui.Select(value,Object.fromEntries(choices),{
		sort:choices.map(([key])=>key)
	}),'select');
}

function vlanSelector(value, hints, {untagged=false, onchange}={}) {
	const choices = {};
	if (untagged) choices['0'] = _('0 (Untagged)');
	for (const [id,context] of Object.entries(hints))
		choices[id] = E('span',{},[text(id+' '),E('small',{},[text(context)])]);
	// LuCI includes a custom current value even when it has no local device.
	const id = value=>policy.vlanId(value,untagged);
	const combo = new ui.Combobox(id(value??'0'),choices,{
		custom_placeholder:_('VLAN ID (1–4094)')
	});
	const node = combo.render(), manual = node.querySelector('.create-item-input');
	manual.setAttribute('inputmode','numeric');
	manual.setAttribute('aria-label',_('VLAN ID (1–4094)'));
	const validate = ui.addValidator(manual,'string',true,value=>
		!value || id(value)!=null || (untagged?_('Use 0–4094.'):_('Use 1–4094.')),'input');
	function clearManual() {
		manual.value = '';
		validate?.();
	}
	// LuCI emits the same change event on close and reselect. Discard a
	// pending entry only on an explicit choice, even for the current ID.
	function reselect(ev) {
		if (manual.value && (ev.type==='click' || ev.key==='Enter' || ev.key===' ') &&
			ev.target.closest('ul.dropdown > li[selected]')) clearManual();
	}
	node.addEventListener('click',reselect,true);
	node.addEventListener('keydown',reselect,true);
	let previous = combo.getValue();
	node.addEventListener('cbi-dropdown-change',()=>{
		const current = combo.getValue();
		if (current!==previous || current===manual.value) clearManual();
		previous = current;
		onchange?.();
	});
	// Closing a combobox without Enter leaves the old hidden value selected.
	return {node, getValue:()=>manual.value ? '' : id(combo.getValue())??'',
		pending:()=>id(manual.value)!=null};
}

function band(slot) {
	return /^radio1_/.test(slot) ? '2.4 GHz' : /^radio2_/.test(slot) ? '5 GHz' : '–';
}

function state(ap) {
	return ap.status === 'pending' ? _('Pending') : ap.connected ? _('Online') :
		ap.awaiting_discovery ? _('Waiting for AP discovery') : _('Offline');
}

function stationName(s, refresh) {
	return button(_('Rename'),()=>{
		const name = textInput(s.name || '',{maxlength:50});
		const save = actionButton(_('Save'),async ()=>{
			const result = await actionCall('client_name',s.mac,name.value.trim());
			if (result.error) throw Error(result.error);
			ui.hideModal();
			await refresh();
		},'cbi-button-positive');
		ui.showModal(_('Rename'),[E('div',{class:'pipit-dialog'},[
			formRow('client',_('Local name (up to 50 characters)'),name,s.mac),
			E('div',{class:'right pipit-toolbar'},[cancelButton(_('Dismiss')),save])
		])],'cbi-modal');
	});
}

// Keep controls mounted during polling so text selection and filter state survive.
function preserve(node, draw) {
	const active = document.activeElement;
	const focused = active && node.contains(active) ? active : null;
	const row = focused?.closest?.('[data-row-key]');
	const controls = scope=>Array.from(scope.querySelectorAll('button, summary, [tabindex]'));
	const index = focused ? controls(row || node).indexOf(focused) : -1;
	const scroll = node.querySelector('.pipit-scroll')?.scrollLeft;
	draw();
	if (scroll && node.querySelector('.pipit-scroll')) node.querySelector('.pipit-scroll').scrollLeft=scroll;
	if (index<0) return;
	const target = row ? Array.from(node.querySelectorAll('[data-row-key]'))
		.find(r=>r.dataset.rowKey===row.dataset.rowKey) : node;
	if (target) {
		const replacement = controls(target)[index];
		if (replacement?.textContent===focused.textContent || (!row && focused.getAttribute('role')==='region'))
			replacement?.focus({preventScroll:true});
	}
}

// Keep searches editable and bound the number of suggestions on busy controllers.
function searchHints(input, id) {
	const list = E('datalist',{id:'pipit-search-'+id});
	input.setAttribute('list',list.id);
	let values = [];
	function suggest() {
		const needle = input.value.trim().toLowerCase();
		const matches = new Set();
		for (const value of values) {
			if (typeof value==='string' && value && value.toLowerCase().includes(needle)) matches.add(value);
			if (matches.size===64) break;
		}
		dom.content(list,Array.from(matches,value=>E('option',{value})));
	}
	input.addEventListener('focus',suggest);
	input.addEventListener('input',suggest);
	return {list, update(items) {
		values = items;
		if (document.activeElement===input) suggest();
		else if (!items.length) dom.content(list,[]);
	}};
}

// Keep titles stable while the list changes. Announce totals in the controls.
function resultCount() {
	const node = E('span',{class:'pipit-results','aria-live':'polite'});
	return {node, update(count,total) {
		const value = total ? _('Results')+' '+(count===total ? count : count+' / '+total) : '';
		if (value!==node.textContent) dom.content(node,text(value));
		node.hidden = !total;
	}};
}

function listing(id, title, headers, filters, placeholder, empty, rows, options, caption, compact=false) {
	const extra = options?.extra;
	const groups = (options?.groupColumn!=null || options?.inlineGroup) ? groupFilter(()=>{ page=0; draw(); }) : null;
	const search = E('input', {type:'search', placeholder, value:'',
		'aria-label':_('Search') + ' ' + title});
	const hints = searchHints(search,id);
	const filter = select([['', _('All')], ...filters], '');
	filter.setAttribute('aria-label', _('Filter') + ' ' + title);
	const heading = E(caption!=null ? 'h4' : 'h3', {}, [text(title)]);
	const results = resultCount();
	const body = E('div', {}, [text(_('Loading…'))]);
	const previous = button(_('Previous'), () => { page--; draw(); });
	const next = button(_('Next'), () => { page++; draw(); });
	const position = E('span',{'aria-live':'polite'});
	const pager = E('div', {class:'pipit-toolbar'},[previous,position,next]);
	const tools = E('div', {class:'pipit-toolbar'}, [search,hints.list, ...(filters.length ? [widgets.get(filter).node] : []),
		...(groups ? [groups.node] : []),...(extra ? [extra] : []),results.node]);
	let page = 0, data;
	function draw(updateHints=false) {
		if (!data) return;
		if (data.error) {
			hints.update([]);
			results.update(0,0);
			dom.content(body, E('p', {class:'pipit-empty'}, [text(_('Live data will appear here when the controller is running.'))]));
			pager.hidden = true;
			tools.hidden = true;
			return;
		}
		const needle = search.value.trim().toLowerCase();
		const all = rows(data);
		if (groups?.active) for (const row of all) row.search = [...row.search,groups.label(row.ap)];
		if (updateHints) hints.update(all.flatMap(r=>r.search));
		const emptyTools = !groups?.active && (!all.length || (compact && all.length<=10)) && !needle && !filter.value;
		tools.hidden = !extra && emptyTools;
		if (extra) search.hidden = widgets.get(filter).node.hidden = !!emptyTools;
		const items = all.filter(r => (!groups || groups.matches(r.ap)) && (!filter.value || r.tags.includes(filter.value)) &&
			r.search.join(' ').toLowerCase().includes(needle));
		const pages = Math.max(1, Math.ceil(items.length / 10));
		page = Math.min(page, pages - 1);
		results.update(items.length,all.length);
		const visible = items.slice(page * 10, page * 10 + 10);
		const columns = (values,label)=>{
			if (!groups?.active || options.inlineGroup) return values;
			const out = values.slice();
			out.splice(options.groupColumn,0,label);
			return out;
		};
		const titles = columns(typeof headers==='function' ? headers(data) : headers,_('AP group'));
		dom.content(body, items.length ? table(['#', ...titles], visible
			.map((r,i) => [page * 10 + i + 1, ...columns(typeof r.cells==='function' ? r.cells(groups?.label(r.ap)) : r.cells,
				groups?.label(r.ap))]), title, visible.map(r=>r.key), options?.mobileTitles)
			: E('p', {class:'pipit-empty'}, [text(all.length ? _('No matching entries') : empty)]));
		previous.disabled = page===0;
		next.disabled = page===pages-1;
		pager.hidden = pages===1;
		const label = (page + 1) + ' / ' + pages;
		if (position.textContent!==label) dom.content(position,text(label));
	}
	search.oninput = filter.onchange = () => { page = 0; draw(); };
	const node = caption!=null ? E('section',{},[heading,...(caption ? [E('p',{class:'description'},[text(caption)])] : []),tools,body,pager])
		: E('div',{class:'cbi-section'},[heading,tools,body,pager]);
	return {node,
		find(value,scope='') {
			groups?.reset();
			search.value=value;
			filter.value=scope;
			search.oninput();
			(scope ? filter : search).focus();
		},
		redraw() { preserve(body,draw); },
		update(snapshot,inventory=snapshot) {
			data = snapshot;
			const group = groups?.value;
			groups?.update(inventory);
			if (group && !groups.value) page=0;
			preserve(body,()=>draw(true));
		}};
}

const direction = (from,next)=>from+' '+_('to')+' '+next;
const eventCall = rpc.declare({
	object:'pipit', method:'events', params:['limit','cursor'], reject:true
});

function exportEvents(snapshot) {
	const blob = new Blob([JSON.stringify(snapshot,null,2)], {type:'application/json'});
	const url = URL.createObjectURL(blob);
	E('a',{href:url,download:snapshot.complete ? 'pipit-events.json' : 'pipit-recent-events.json'}).click();
	setTimeout(()=>URL.revokeObjectURL(url),1000);
}

// Keep a single, pinned window. A status poll updates the notice, never
// appends rows or walks the journal. Context links reuse these same filters.
function eventHistory(go, refreshStatus) {
	const title = E('h3',{},[text(_('Events'))]);
	const notice = E('p',{role:'status',class:'cbi-section-descr'});
	const body = E('div');
	const reload = button(_('Refresh history'),async ()=>{
		if (mode==='restart' || !journal.supported(data)) await refreshStatus();
		await load();
	},'cbi-button-action');
	const download = button(_('Download events'),confirmDownload);
	download.disabled=true;
	const searchBox = placeholder=>E('input',{type:'search',value:'',placeholder,'aria-label':placeholder,
		autocomplete:'off',spellcheck:'false'});
	const search = searchBox(_('Search events'));
	const results = resultCount();
	const groups = groupFilter(()=>{ page=0; draw(); });
	const actions = E('div',{class:'pipit-toolbar pipit-event-search'},[search,groups.node,reload,download,results.node]);
	const ap = searchBox(_('AP name or MAC')), client = searchBox(_('Client name or MAC'));
	const aps = searchHints(ap,'event-ap'), clients = searchHints(client,'event-client');
	const category = select([['',_('All categories')], ...Object.entries(journal.categories),
		['client.move',_('All moves')],['between',_('Between APs')],['within',_('Within one AP')],
		['reboots',_('Reboots')]],'');
	category.setAttribute('aria-label',_('Event category'));
	const severity = select([['',_('All severities')],...Object.entries(journal.severities)],'');
	severity.setAttribute('aria-label',_('Severity'));
	const reset = button(_('Clear filters'),()=>{ filters(); draw(); });
	const advanced = [widgets.get(category).node, widgets.get(severity).node,ap,client];
	const tools = E('div',{class:'pipit-toolbar pipit-event-filters'},[
		...advanced,aps.list,clients.list,reset
	]);
	const previous = button(_('Previous'),()=>{ page--; draw(); });
	const next = button(_('Next'),()=>{ page++; draw(); });
	const position = select([], '');
	position.setAttribute('aria-label',_('Event page'));
	position.onchange = ()=>{ page=Number(position.value); draw(); };
	const pager = E('div',{class:'pipit-toolbar'},[previous,widgets.get(position).node,next]);
	const interval = E('span');
	const back = button(_('Return to event list'),()=>{
		if (!range) return;
		page=range.page;
		range=null;
		draw();
		if (!search.hidden) search.focus();
		else if (!reload.hidden) reload.focus();
	});
	const contextBar = E('div',{class:'pipit-toolbar'},[interval,back]);
	contextBar.hidden=true;
	const node = E('div',{class:'cbi-section pipit-events'},[title,contextBar,notice,actions,tools,body,pager]);
	let data, snapshot, mode='idle', page=0, revision=0, range, activePanel;
	const names = new Map(), aliases = new Map();
	const name = id=>names.get(id) || id;
	const alias = mac=>aliases.get(mac) || mac;
	const recent = ()=>!range && (mode==='legacy' || mode==='unavailable');
	const context = (label,value)=>value ? E('span',{'data-event-label':label},[value]) :
		E('span',{class:'pipit-event-absent'},[text(null)]);
	const when = e=>range ? activity.stamp(e.time)+' UTC' : new Date(e.time*1000).toLocaleString();
	const endpoint = slot=>policy.slotBand(slot) ? band(slot)+' '+_('WLAN %d').replace('%d',slot.split('_wlan')[1]) : slot;
	const scope = e=>e.code==='client.move' ? [e.previous_ap,e.ap] : [e.ap];
	// Resolve both ends against current membership. The journal never
	// records or exports group names or historical assignments.
	let inventory = new Map();
	function currentGroups(e) {
		const names = scope(e).map(id=>groups.label(inventory.get(id)));
		if (names.length===1 || names[0]===names[1]) return names[0] || _('Unknown');
		return direction(names[0] || _('Unknown'),names[1] || _('Unknown'));
	}
	function location(e) {
		if (!e.ap) return null;
		if (e.code!=='client.move') return withDetail(name(e.ap),endpoint(e.slot));
		const between=e.previous_ap!==e.ap;
		const from=endpoint(e.previous_slot), to=endpoint(e.slot);
		return withDetail(between ? direction(name(e.previous_ap),name(e.ap)) : name(e.ap),from===to ? to : direction(from,to));
	}
	function eventLabel(e) {
		const label=journal.title(e);
		if (e.code==='wlan.delete_unsaved' && e.slot) return label+' '+e.slot;
		const detail=journal.reason(e) || (e.rssi!=null ? e.rssi+' dBm' : '');
		return detail ? label+' ('+detail+')' : label;
	}
	function details(e) {
		const rows=[[_('Time'),when(e)],[_('Event'),signalReading(e.rssi,eventLabel(e))],[_('Event category'),journal.categories[e.category]],
			[_('Severity'),journal.severities[e.severity]]];
		const device=(id,label)=>label && label!==id ? withDetail(label,id) : id;
		if (e.client) rows.push([_('Client'),device(e.client,alias(e.client))]);
		if (e.previous_ap) rows.push([_('Previous access point'),device(e.previous_ap,name(e.previous_ap))]);
		if (e.previous_slot) rows.push([_('Previous slot'),e.previous_slot]);
		if (e.ap) rows.push([_('Access point'),device(e.ap,name(e.ap))]);
		if (e.slot) rows.push([_('Slot'),e.slot]);
		for (const [key,label] of [['driver',_('Driver')],['operation',_('Operation')],['result_code',_('Result code')]])
			if (e[key]!=null) rows.push([label,e[key]]);
		rows.push([_('Event code'),e.code],[_('Sequence'),e.sequence]);
		const help=e.category==='admission' ? _('This is a controller admission decision. Authentication and connection results are unknown.') :
			e.code==='client.move' ? _('This records a change of access point or slot. It does not confirm fast roaming.') :
			e.code==='client.sample' ? _('A sample alone does not confirm that the client joined.') :
			['client.signal_end','client.signal_expired'].includes(e.code) ?
				_('Pipit stopped showing a signal observation. No client departure was confirmed.') : '';
		ui.showModal(_('Event details'),[E('div',{class:'pipit-dialog'},[
			table([_('Details'),_('Value')],rows),
			...(help ? [E('p',{class:'description'},[text(help)])] : []),
			E('div',{class:'right pipit-toolbar'},[
				...(e.ap ? [button(_('AP events'),()=>{ ui.hideModal(); show({ap:e.ap}); })] : []),
				...(e.client ? [button(_('Client events'),()=>{ ui.hideModal(); show({client:e.client}); })] : []),
				cancelButton(_('Close'))
			])
		])],'cbi-modal');
	}
	function filters(preset={}) {
		groups.reset();
		page=0;
		search.value=severity.value='';
		ap.value=preset.ap || '';
		client.value=preset.client || '';
		category.value=preset.category || '';
	}
	function show(preset,fromClient=false) {
		range=null;
		filters(preset);
		go('events');
		// A live client may have appeared after the pinned page was read.
		// Only an explicit shortcut from Clients starts a new read.
		if (fromClient && (mode==='restart' || (mode==='ready' && data.journal.newest>snapshot.snapshot)))
			return load();
		draw();
	}
	function activityPanel(ap) {
		const current=()=>data.devices.find(a=>a.identity===ap.identity && a.status==='adopted');
		const owner=()=>!data.error && !data.stale && typeof data.instance==='string' &&
			data.instance.length<=256 && current() ? data.instance : null;
		activePanel=activity.create(ap.identity,owner,hour=>{
			ui.hideModal();
			activePanel=null;
			// Use a fresh pinned read. Keep the ordinary filters intact and
			// bypass them during this exact AP and UTC hour comparison.
			range={...hour,page:range?.page ?? page};
			dom.content(interval,withDetail(apNames(data.devices)(current()),activity.interval(hour.start)+
				(hour.partial ? '  '+_('Current hour (partial)') : '')));
			clear(journal.supported(data) ? 'idle' : data.journal==null ? 'legacy' : 'incomplete');
			go('events');
			if (mode==='idle') load();
			else if (mode!=='loading') draw();
			back.focus();
		});
		return activePanel;
	}
	function missingCoverage() {
		if (!range || !snapshot) return '';
		if (snapshot.lost || snapshot.evictedThrough>=range.start)
			return _('Older events have expired. Events for this hour may be missing.');
		if (range.state==='unknown' || snapshot.evictedThrough==null)
			return _('Coverage is unknown. Only retained events can be shown.');
		return '';
	}
	function updateNotice() {
		const newer = snapshot && Math.max(snapshot.newest,data.journal.newest)>snapshot.snapshot;
		const messages = {
			idle:_('Refresh history to load events.'),
			legacy:_('Recent events only. Update the controller and LuCI to browse the full history.'),
			unavailable:_('Full history is unavailable. Check the rpcd package and read permission. Only recent events are shown.'),
			incomplete:_('History is incomplete. Refresh history before downloading.'),
			evicted:_('%d events were overwritten during this read. Refresh history before downloading.').replace('%d',snapshot?.lost),
			restart:range ? _('The controller restarted. Reopen Activity to select an hour from the new session.') :
				_('The controller restarted. Refresh history for the new session.'),
			stale:_('Resume LuCI polling to refresh event history.'),
			offline:_('Live data will appear here when the controller is running.'),
			loading:_('Loading event history…'),
			ready:newer ? _('New events are available. Refresh history to include them.') :
				_('Newest first. Restarting the controller clears this history.')
		};
		const message=range && (mode==='unavailable' || mode==='legacy') ?
			_('Hourly events are unavailable. Check the controller and read permission.') :
			[messages[mode],missingCoverage()].filter(Boolean).join(' ');
		if (message!==notice.textContent) dom.content(notice,text(message));
	}
	function draw() {
		updateNotice();
		const legacy=recent(), rows=snapshot?.events || (legacy ? data.events.slice(-40).reverse() : []);
		const needle=input=>input.value.trim().toLowerCase();
		const query=needle(search), accessPoint=needle(ap), station=needle(client);
		const contains=(values,q)=>values.some(v=>v!=null && String(v).toLowerCase().includes(q));
		const deviceMatch=(id,label,q)=>id && (id.toLowerCase()===q ||
			(!/^(?:[\da-f]{2}:){5}[\da-f]{2}$/.test(q) && contains([id,label],q)));
		const items=rows.filter(e=>{
			if (range) return scope(e).includes(range.ap) && e.time>=range.start && e.time<range.start+3600;
			if (legacy) return !query || contains([e.title,e.identity,e.slot],query);
			if (groups.value && !scope(e).some(id=>groups.matches(inventory.get(id)))) return false;
			if (!journal.matches(e,category.value) || (severity.value && severity.value!==e.severity)) return false;
			if (accessPoint && !scope(e).some(id=>deviceMatch(id,name(id),accessPoint))) return false;
			if (station && !deviceMatch(e.client,alias(e.client),station)) return false;
			return !query || contains([...Object.values(e),name(e.ap),name(e.previous_ap),alias(e.client),
				eventLabel(e),journal.categories[e.category],journal.severities[e.severity],endpoint(e.slot),endpoint(e.previous_slot)],query);
		});
		const size=legacy ? 10 : 20, pages=Math.max(1,Math.ceil(items.length/size));
		if (mode!=='loading') page=Math.max(0,Math.min(page,pages-1));
		const heading=legacy ? _('Recent events') : _('Events');
		if (title.textContent!==heading) dom.content(title,text(heading));
		results.update(items.length,rows.length);
		contextBar.hidden=!range;
		tools.hidden=!!range || legacy || !rows.length;
		search.hidden=!!range || !rows.length;
		for (const el of advanced) el.hidden=legacy;
		reset.disabled=!(query || (!legacy && (groups.value || category.value || severity.value || accessPoint || station)));
		reload.hidden=['legacy','offline','stale'].includes(mode) || !!(range && range.instance!==data.instance);
		reload.disabled=mode==='loading';
		download.hidden=!!range;
		download.disabled=!!range || !rows.length || (mode!=='ready' && mode!=='legacy');
		actions.hidden=reload.hidden && download.disabled && !rows.length;
		previous.disabled=!page;
		next.disabled=page===pages-1;
		pager.hidden=pages===1;
		if (position.children.length!==pages) dom.content(position,Array.from({length:pages},(_,i)=>
			E('option',{value:String(i)},[text((i+1)+' / '+pages)])));
		position.value=String(page);
		const visible=items.slice(page*size,page*size+size);
		groups.node.hidden=!!range || legacy || !groups.active;
		const extra=groups.active ? [_('Current AP group')] : [];
		const headers=legacy ? [_('Time'),_('Device'),_('Event')] : [_('Time'),_('Event'),_('Access point'),...extra,_('Client'),''];
		const empty = !range ? (rows.length ? _('No matching entries') : _('No events recorded yet')) :
			missingCoverage() ? _('No matching events in the retained history.') :
			range.partial ? _('No events for this AP so far this hour.') : _('No events for this AP during this hour.');
		preserve(body,()=>dom.content(body,visible.length ? table(['#',...headers],visible.map((e,i)=>{
			const n=page*size+i+1;
			if (legacy) return [n,when(e),e.identity,e.slot && e.title==='WLAN deletion acknowledged but not saved' ?
				_('The AP confirmed WLAN deletion, but Pipit could not save the change.')+' '+e.slot : e.title];
			return [n,when(e),withDetail(signalReading(e.rssi,eventLabel(e)),journal.categories[e.category]+' ('+journal.severities[e.severity]+')'),
				context(_('Access point'),location(e)),
				...(groups.active ? [context(_('Current AP group'),e.ap && text(currentGroups(e)))] : []),
				context(_('Client'),e.client && text(alias(e.client))),
				button(_('Details'),()=>details(e))];
		}),_('Events'),visible.map(e=>e.sequence)) : rows.length || snapshot || legacy ?
			E('p',{class:'pipit-empty'},[text(empty)]) : []));
	}
	function confirmDownload() {
		if (download.disabled) return;
		const version=revision;
		const count=snapshot ? snapshot.events.length : Math.min(40,data.events.length);
		const message=snapshot ? _('Download all %d events from this snapshot, including filtered-out entries? Newer events are excluded.') :
			_('Download only the %d recent events from status? Full history is unavailable.');
		confirmAction(_('Download events'),message.replace('%d',count)+' '+_('This file contains device addresses. Keep it private.'),()=>{
			ui.hideModal();
			if (revision!==version || download.disabled) {
				ui.addNotification(null,E('p',{},[text(_('History changed. Review the events before downloading.'))]));
				return;
			}
			exportEvents(snapshot ? {complete:true,instance:snapshot.instance,snapshot:snapshot.snapshot,events:snapshot.events} :
				{complete:false,events:data.events.slice(-40).reverse().map(({time,title,identity,slot})=>({time,title,identity,slot}))});
		},undefined,null,'cbi-button-action');
	}
	function clear(state) {
		revision++;
		mode=state;
		snapshot=null;
		page=0;
		names.clear();
		aliases.clear();
		aps.update([]);
		clients.update([]);
	}
	function index() {
		const label=apNames(data.devices);
		const ids=new Set(), macs=new Set();
		for (const e of snapshot.events) {
			if (e.ap) ids.add(e.ap);
			if (e.previous_ap) ids.add(e.previous_ap);
			if (e.client) macs.add(e.client);
		}
		for (const a of data.devices) {
			if (ids.has(a.identity)) names.set(a.identity,label(a));
			for (const s of a.stations || []) if (s.name && macs.has(s.mac)) aliases.set(s.mac,s.name);
		}
		aps.update([...names.values(),...ids]);
		clients.update([...aliases.values(),...macs]);
	}
	async function load() {
		if (mode==='loading' || !journal.supported(data) || (range && range.instance!==data.instance)) return;
		clear('loading');
		draw();
		const version=revision;
		const result=await journal.read(eventCall,data.instance,data.journal.newest,()=>revision===version);
		if (revision!==version || !result) return;
		if (result.error) {
			mode=result.error;
		} else {
			mode=result.lost ? 'evicted' : 'ready';
			snapshot=result;
			index();
		}
		draw();
	}
	function update(latest) {
		const previous=data;
		data=latest;
		if (activePanel?.node.isConnected) activePanel.sync();
		else activePanel=null;
		const changed=previous?.instance && previous.instance!==data.instance;
		const groupsChanged = groups.update(data);
		const members = groups.active ? new Map(data.devices.map(a=>[a.identity,a])) : new Map();
		const moved = groupsChanged || inventory.size!==members.size ||
			Array.from(members).some(([id,a])=>!inventory.has(id) || groupId(inventory.get(id))!==groupId(a));
		inventory = members;
		if (data.stale || data.error) {
			clear(data.stale ? 'stale' : 'offline');
		} else if (data.journal==null) {
			// An unchanged recent view must not cancel a download confirmation.
			if (mode==='legacy' && !changed && JSON.stringify(previous.events)===JSON.stringify(data.events)) return;
			clear('legacy');
		} else if (!journal.supported(data)) {
			clear('incomplete');
		} else if (changed || (range && range.instance!==data.instance)) {
			clear('restart');
			if (!range) filters();
		} else if (['legacy','offline','stale'].includes(mode)) {
			clear('idle');
		} else if (mode==='ready') {
			if (moved) draw();
			else updateNotice();
			return;
		} else if (mode!=='unavailable') return;
		draw();
	}
	for (const field of [search,ap,client]) field.oninput=()=>{ page=0; draw(); };
	category.onchange=severity.onchange=()=>{ page=0; draw(); };
	return {node,update,activityPanel,
		get link() { return journal.supported(data) ? show : null; },
		activate() { if (mode==='idle') load(); }
	};
}

function reportedCapabilities(ap) {
	const c = ap.capabilities;
	if (!c?.radios?.length) return null;
	const yesNo = value => value ? _('Yes') : _('No');
	const info = [
		[_('Report source'), c.source === 'join' ? _('DTLS join') : _('Unverified discovery')],
		[_('Model ID'), c.model_id],
		[_('Hardware revision'), c.hardware]
	];
	for (const [key,label] of Object.entries({mesh:_('Mesh'),trunk:_('Trunk'),cloud_upgrade:_('Cloud upgrade'),large_fw_upgrade:_('Large firmware upgrade')}))
		if (typeof c[key] === 'boolean') info.push([label,yesNo(c[key])]);

	const radios = c.radios;
	const bands = radios.map((r,i) => r.band_ghz+' GHz' +
		(radios.some(other=>other!==r && other.band_ghz===r.band_ghz) ? ' #'+(i+1) : ''));
	const missing = () => E('span',{title:_('Not reported'),'aria-label':_('Not reported')},[text('—')]);
	// The AP can declare two separate power scales. Do not convert units
	// or borrow a missing limit or default from the other scale.
	const power = (r,prefix='') => {
		const min = r[prefix+'min_tx_power'], max = r[prefix+'max_tx_power'], def = r[prefix+'default_tx_power'];
		const range = min==null && max==null ? '' : (min ?? '—')+'–'+(max ?? '—');
		return [range,def==null ? '' : _('Default')+' '+def].filter(Boolean).join(', ') || missing();
	};
	const alternate = radios.some(r=>r.real_min_tx_power!=null || r.real_max_tx_power!=null || r.real_default_tx_power!=null);
	const limits = [
		[_('Max SSIDs'), ...radios.map(r=>r.max_ssids)],
		[_('Max clients'), ...radios.map(r=>r.max_stations)],
		[_('TX range'), ...radios.map(r=>power(r))],
		...(alternate ? [[_('Additional TX range'), ...radios.map(r=>power(r,'real_'))]] : []),
		[_('TX / RX streams'), ...radios.map(r=>r.tx_streams == null && r.rx_streams == null ?
			missing() : (r.tx_streams ?? '—')+' / '+(r.rx_streams ?? '—'))]
	];
	const features = {ac:'802.11ac',ax:'802.11ax',be:'802.11be',wpa3:'WPA3',mhz160:'160 MHz',mhz80p80:'80+80 MHz',mhz240:'240 MHz'};
	const support = Object.entries(features)
		.filter(([key])=>radios.some(r=>typeof r[key]==='boolean'))
		.map(([key,label])=>[label,...radios.map(r=>typeof r[key]==='boolean' ? yesNo(r[key]) : missing())]);
	const report = E('div',{class:'pipit-radio-report'},[
		table([_('Radio limits'),...bands],limits,_('Radio limits')),
		...(alternate ? [E('p',{class:'description'},[text(_('Both TX ranges use raw values reported by the AP. Their units are unverified.'))])] : []),
		...(support.length ? [table([_('Features'),...bands],support,_('Features'))] : [])
	]);
	return section(_('Reported capabilities'),[
		E('dl',{class:'pipit-report-info'},info.map(([label,value])=>
			E('div',{},[E('dt',{},[text(label)]),E('dd',{},[text(value)])]))),
		report
	]);
}

const candidate = (ap,s)=>ap.connected && ap.configured && s.evidence==='join' && s.mapped &&
	band(s.slot)==='2.4 GHz' && band(s.alternative_slot)==='5 GHz';

function movementContent(data,a,s,details=false,hostname='') {
	const m=s.movement, names=apNames(data.devices);
	const presence=details && s.evidence==='join' && s.mapped && s.element===2 &&
		Number.isSafeInteger(s.radio_presence_age) && s.radio_presence_age>=0;
	const rows=[[_('Access point'),names(a)],[_('Band'),clientBandName(s)]];
	if (details || s.rssi!=null) rows.push([_('Latest signal'),clientSignal(s)]);
	if (details) {
		rows.unshift(['IPv4',s.ip || null],['IPv6',s.ipv6 || null]);
		if (s.name) rows.unshift(['MAC',s.mac]);
		else if (hostname) rows.unshift([_('OpenWrt hostname'),hostname]);
		const metrics=freshMetrics(a,s);
		const evidence=[s.evidence,s.element,s.age == null ? '' : s.age + 's'].filter(Boolean).join(', ');
		const hint=hintedNetwork(a,s);
		rows.push([hint ? _('Inferred WLAN') : 'SSID',hint?.ssid || s.ssid || null],['VLAN',s.vlan===0 || s.vlan==='0' ? _('0 (Untagged)') : s.vlan],[_('First seen on AP'),s.since ? new Date(1000*s.since).toLocaleString() : null],
			[_('Evidence'),evidence || null],[_('Retry / loss (%)'),Number.isFinite(metrics?.retry_pct) && Number.isFinite(metrics?.loss_pct) ? metrics.retry_pct+' / '+metrics.loss_pct : null]);
		if (presence) rows.push([_('Seconds since radio report'),s.radio_presence_age]);
	}
	if (m) {
		const previous=data.devices.find(other=>other.identity===m.ap);
		rows.push([_('Current slot'),s.slot],[_('Observed moves'),m.count],[_('Previous access point'),previous?names(previous):m.ap],
			[_('Previous band'),band(m.slot)],[_('Previous slot'),m.slot],[_('Seconds since last move'),m.age]);
	}
	const content=[table([details ? _('Client') : _('Client movement'),s.name||s.mac],rows)];
	if (presence)
		content.push(E('p',{class:'description'},[text(_('The AP reported this client on the same radio. The WLAN comes from the last association report.'))]));
	if (radioSample(s))
		content.push(E('p',{class:'description'},[text(hintedNetwork(a,s) ?
			_('The AP reported a signal on this radio. Pipit suggests the only configured WLAN. The association is unconfirmed.') :
			_('The AP reported a signal on this radio. The WLAN and association are unknown.'))]));
	if (candidate(a,s))
		content.push(E('p',{class:'description'},[text(_('This client previously used 5 GHz and has a strong 2.4 GHz signal. A matching 5 GHz network is configured here. Pipit has not requested a move.'))]));
	return content;
}

function showMovement(data,a,s,events) {
	const content=movementContent(data,a,s);
	content.push(E('div',{class:'right pipit-toolbar'},[
		...(events ? [button(_('Client events'),()=>{ ui.hideModal(); events({client:s.mac}); })] : []),
		cancelButton(_('Close'))
	]));
	ui.showModal(_('Client movement'),[E('div',{class:'pipit-dialog'},content)]);
}

// Movement is a property of a current binding. Never build a second event
// history from repeated polls, log text or neighbor report row counts.
function moveAge(seconds) {
	if (seconds < 10) return _('Just now');
	const [unit, scale] = seconds < 60 ? [_('%d sec ago'),1] :
		seconds < 3600 ? [_('%d min ago'),60] :
		seconds < 86400 ? [_('%d hr ago'),3600] : [_('%d d ago'),86400];
	return unit.replace('%d',Math.floor(seconds / scale));
}

function movementRows(data,events) {
	const names = apNames(data.devices);
	const previous = new Map(data.devices.map(a=>[a.identity,names(a)]));
	const moves = [];
	for (const a of data.devices) {
		if (!a.connected || a.status!=='adopted') continue;
		for (const s of a.stations) {
			const m = s.movement;
			if (!s.mac || s.mapped!==true || s.evidence!=='join' || !policy.slotBand(s.slot) ||
			    !policy.slotBand(m?.slot) || typeof m.ap!=='string' || !m.ap ||
			    !Number.isSafeInteger(m.age) || m.age < 0 || !Number.isSafeInteger(m.count) || m.count < 1 ||
			    (m.ap===a.identity && m.slot===s.slot)) continue;
			const from = previous.get(m.ap), within = m.ap===a.identity;
			moves.push({key:s.mac,ap:a,age:m.age,tags:[within ? 'slot' : 'ap'],
				search:[s.name,s.mac,s.ssid,from,m.ap,a.name,a.identity],
				cells:()=>{
					const where = within ? names(a) : direction(from || _('Previous AP unknown'),names(a));
					const bands = band(m.slot)!==band(s.slot) ? direction(band(m.slot),band(s.slot)) :
						within ? band(s.slot)+' ('+_('Within one AP')+')' : band(s.slot);
					return [withDetail(s.name || s.mac,s.ssid),withDetail(where,bands),moveAge(m.age),
						button(_('Details'),()=>showMovement(data,a,s,events))];
				}});
		}
	}
	return moves.sort((a,b)=>a.age-b.age);
}

function assignmentReasons() {
	return {
		confirmed:_('Confirmed assignment'),offline:_('Offline'),unknown:_('Unknown'),
		no_slot:_('No confirmed WLAN on this band.'),
		probe:_('Probe has no managed WLANs.'), no_wlans:_('No active Wi-Fi assignments.'),
		pending:_('Waiting for provisioning.'), failed:_('Provisioning failed. Check the AP details.'),
		unconfirmed:_('The current session has not confirmed this assignment.'),
		reload_failed:_('Configuration reload failed.'), stale:_('The AP session is stale.'),
		deferred:_('A schedule change is pending.'), scheduled_off:_('Off by schedule.'),
		no_peer:_('No second AP with a confirmed network.'), ssid:_('No confirmed network with this name on another AP.'),
		vlan:_('The network name matches but the VLAN differs.'),
		security:_('The name and VLAN match. Check the security settings on both APs.')
	};
}

// A group can contain several slots on either AP. Show each endpoint with
// one example on another owner, keeping even a large shared network linear.
function wlanPairs(data,names) {
	const check = profiles.preflight(data);
	if (!check) return null;
	const reason = assignmentReasons();
	function describe(row) {
		const ap = data.devices[row.device];
		const confirmed = profiles.confirmedSlot(row);
		const w = confirmed ? ap.networks.find(n=>n.slot===row.slot) : null;
		const label = row.slot ? names(ap)+' ('+band(row.slot)+', '+_('Slot')+' '+row.slot.slice(-1)+')' : names(ap);
		return {key:ap.identity+'/'+(row.slot || ''),instance:data.instance,ap,w,label,ssid:w?.ssid,vlan:w?.vlan};
	}
	const rows = [], confirmed = new Set(), members = new Map();
	function add(a,b,problem) {
		const key = a.key;
		if (a.ssid) confirmed.add(key);
		const result = b ? b.label : reason[problem];
		rows.push({key,ap:a.ap,problem,tags:[b?'pair':'issue'],search:[a.label,a.ssid,result],
			cells:[a.label,a.ssid,a.vlan,result]});
	}
	// Older snapshots can still show examples. A persistent choice also
	// needs the controller lifetime, AP session and current session age.
	const current = profiles.sessionContext(data);
	for (const refs of check.groups) {
		const group = refs.map(describe);
		const left = group[0], right = group.find(a=>a.ap!==left.ap);
		for (const a of group) add(a,a.ap===left.ap ? right : left);
		if (!current) continue;
		const choices = group.filter(({ap})=>Number.isSafeInteger(ap.session) && ap.session>0);
		if (choices.length<2 || !choices.some(a=>a.ap!==choices[0].ap)) continue;
		for (const a of choices) members.set(a.key,{...a,group:choices});
	}
	for (const row of check.issues) add(describe(row),null,row.reason);
	return {state:check.state,rows,confirmed,members};
}

// Remember only the selected public assignments. Device and group indexes
// are local to one poll. Only a fresh group can confirm service equality.
function pairReference({key,instance,ap,w}) {
	return {key,instance,session:ap.session,driver:ap.driver,ssid:w.ssid,vlan:w.vlan,
		security:w.security,auth:w.auth,max_sta:w.max_sta,isolate:w.isolate};
}

function resolvePair(comparison,selection) {
	const ends = [];
	for (const ref of selection) {
		const end = comparison?.members.get(ref.key);
		if (!end) return null;
		const now = pairReference(end);
		if (Object.keys(now).some(k=>ref[k]!==now[k])) return null;
		if (ends.length && (end.ap===ends[0].ap || end.group!==ends[0].group)) return null;
		ends.push(end);
	}
	return ends;
}

function refusalLimit(result) {
	if (result.differences?.length) return _('Conflicting evidence');
	if (result.refusal==='pending_can_retry') return _('The AP can retry after the client declines.');
	if (result.refusal==='wnm_default_return') return _('A refusal does not confirm that pending steering has stopped.');
	return _('Behavior after refusal is unknown.');
}

// Summarize shared limits once and put security exceptions beside the
// affected network. The diagnostic lists retain all APs and assignments.
function roamingAdvice(peers, selected, pairs, loading, review, cleared) {
	const notes = {k:new Map(),v:new Map(),r:new Map(),other:new Map()};
	function add(group, message, target) {
		if (!group.has(message)) group.set(message,{names:[],count:0});
		const row = group.get(message);
		if (++row.count<=3) row.names.push(target);
	}
	const {k,v,r,other} = notes;
	if (review.length===1) {
		add(other,_('Choose a matching slot on another AP in diagnostics.'),review[0].label);
		return notes;
	}
	if (cleared) {
		other.set(pairs?.members.size ?
			_('Selection cleared. The session, assignment or match changed. Choose a source again in diagnostics.') :
			_('Selection cleared. No current pair can be verified. Check sessions and assignments before trying again.'));
		return notes;
	}
	let checkK = false, checkV = false, checkR = false;
	// The local service check is independent of the firmware catalog.
	if (loading) other.set(_('Loading…'));
	for (const {name,wlan,result} of loading ? [] : peers) {
		const {kind,profile,flags,differences,reviewFT} = result;
		if (kind==='conflict' || differences?.length) {
			add(other,_('Conflicting information. Check the model and software version in diagnostics.'),name);
			continue;
		}
		if (review.length && selected.v) add(v,refusalLimit(result),name);
		const setup = profile?.setup;
		if (!setup) {
			add(other,kind==='related' ? _('Only a different software version was reviewed. Compatibility is unknown.') :
				_('Compatibility is unknown. See diagnostics for missing information.'),name);
			continue;
		}
		if (!wlan.length) add(other,_('No confirmed Wi-Fi networks. Review this device under Access points.'),name);
		else if (!flags) add(other,_('Only the software version could be checked.'),name);
		if (selected.k) {
			if (setup.k==='neighbor_bit') checkK = true;
			else add(k,setup.k==='rrm' ? _('It is unclear whether devices get a list of nearby access points.') : _('Compatibility is unknown.'),name);
		}
		if (selected.v) {
			if (setup.v==='interface_btm') checkV = true;
			else add(v,setup.v==='main_bss' ? _('Suggestions may work only on the main Wi-Fi network.') :
				_('Compatibility is unknown.'),name);
		}
		if (!selected.r) continue;
		if (reviewFT) {
			add(r,_('Conflicting information. Check the model and software version in diagnostics.'),name);
			continue;
		}
		if (setup.r!=='ft_checked') {
			add(r,setup.r==='ft_stub' ? _('This software version ignores fast handoff settings.') :
				_('Compatibility is unknown.'),name);
			continue;
		}
		for (const network of wlan) {
			const mode = profiles.security(network);
			const target = name+' ('+network.ssid+', '+band(network.slot)+')';
			if (mode==='sae-mixed') add(r,_('Fast handoff turns off when WPA3 is active, even in mixed mode.'),target);
			else if (mode==='wpa') add(r,_('Fast handoff turns off with WPA1-only security.'),target);
			else if (!mode) add(r,_('Check the Wi-Fi security mode before relying on fast handoff.'),target);
			else checkR = true;
		}
	}
	// When no specific limitation is known, offer a check, never a pass.
	if (!k.size && checkK) k.set(_('Check that the device receives a list that includes the other access point.'));
	if (!v.size && checkV) v.set(_('Check switching suggestions separately on each Wi-Fi network.'));
	if (!r.size && checkR) r.set(_('Both access points and the device need compatible Wi-Fi security.'));
	if (review.length) {
		const [a,b] = review;
		add(other,_('Matching configuration only. Verify both radios and the client separately.'),a.ssid+', '+a.label+' → '+b.label);
		return notes;
	}
	if (peers.length===1 || pairs?.state==='need_peer')
		other.set(_('Roaming needs a second access point on the same Wi-Fi network.'));
	if (!pairs) {
		if (peers.length>1) other.set(_('A current two-AP comparison is unavailable.'));
	} else if (pairs.state==='candidate') {
		const [a,ssid,,b] = pairs.rows[0].cells;
		add(other,_('Matching configuration only. Verify both radios and the client separately.'),ssid+', '+a+' ↔ '+b);
		other.set(pairs.members.size ? _('Choose a source in diagnostics to review a specific pair.') :
			_('Session details are missing. Refresh before choosing a pair.'));
	} else {
		if (pairs.state==='unknown') other.set(_('The two-AP check is incomplete.'));
		const problem = pairs.rows.find(row=>pairs.state==='no_match' ? pairs.confirmed.has(row.key) :
			!pairs.confirmed.has(row.key) && !['probe','no_wlans','scheduled_off'].includes(row.problem))
			|| pairs.rows.find(row=>!pairs.confirmed.has(row.key));
		if (problem && (pairs.state!=='need_peer' || !pairs.confirmed.has(problem.key))) {
			const [label,ssid,,message] = problem.cells;
			add(other,message,ssid ? label+', '+ssid : label);
		}
	}
	return notes;
}

function firmwareLabel(kind,setup,loading) {
	const labels = {
		unavailable:loading ? _('Loading…') : _('Firmware profiles unavailable'),
		missing:_('Join product or revision missing'),incomplete:_('Incomplete firmware version'),
		conflict:_('Product or revision mismatch'),unknown:_('No reviewed build'),
		related:_('Related build only'),
		exact:setup ? _('Exact inventory match') : _('Build listed, setup unknown')
	};
	return labels[kind] || _('Unknown');
}

function pathLabel(code) {
	const labels = {
		conflict:_('Conflicting evidence'),rrm:_('RRM setting only'),neighbor_bit:_('Neighbor Report bit'),
		main_bss:_('Main BSS required'),interface_btm:_('Per-WLAN scope unknown'),
		ft_stub:_('No effect'),ft_sae:_('Forced off if SAE is active'),ft_wpa1:_('Forced off for WPA1 only'),
		ft_checked:_('Verify FT suite'),ft_security_unknown:_('Check for SAE or WPA1 only')
	};
	return labels[code] || _('Unknown');
}

function securityLabel(w) {
	const mode = profiles.security(w);
	return mode==='sae-mixed' ? 'WPA2-PSK / WPA3-SAE' : authModes.find(([key])=>key===mode)?.[1] || _('Unknown');
}

// Within the same disclosure, show the inventory, peers for one source,
// or evidence for exactly two slots. Keep the active list across polls.
function roamingDiagnostics(loading,log,selectedCount,choose) {
	const features = ['k','v','r'];
	const cases = {k:'E41',v:'E42',r:'E43'};
	const flagHelp = _('R5010 checks bit 18 for FT warnings, 25 for ordinary delivery and 53 for an extra broadcast. No flag proves support. Verify the inventory build on the AP.');
	function hardware(profile,keys) {
		if (!keys && !profile) return _('Unknown');
		if (!keys && !Object.values(profile.hardware).some(Boolean)) return _('Untested');
		return lines((keys || features).map(k=>{
			const record = profile?.hardware[k];
			const verdict = !profile ? _('Unknown') : !record ? _('Untested') :
				record.result==='passed' ? _('Passed') : _('Failed');
			return (keys ? cases[k] : '11'+k+(record ? ' '+record.test : ''))+' '+verdict;
		}));
	}
	function joinCell({flags,differences}) {
		if (!flags) return _('Unknown');
		const bit = v=>v ? _('Bit set') : _('Bit clear');
		return lines(['18 ('+bit(flags.ft18)+')','25 ('+bit(flags.control25)+')','53 ('+bit(flags.extra53)+')',
			differences?.length && _('Differs from this build')+' ('+differences.map(b=>b.replace(/\D/g,'')).join(', ')+')']);
	}
	function firmwareCell({kind,profile,hint},ap) {
		return lines([firmwareLabel(kind,profile?.setup,loading()),profile?.firmware,kind==='related' && _('Same revision, different build. Inference only.'),
			hint && _('Reference')+' '+hint.firmware,kind==='related' && _('Inventory')+' '+ap.firmware]);
	}
	function guidance({result,wlan,ap},selected) {
		const {kind,profile,flags,differences,hint} = result;
		const notes = [];
		if (flags?.control25===false) notes.push(_('Outside the usual R5010 delivery path.'));
		if (selected.r && flags?.ft18===false) notes.push(_('Flag 18 is clear. R5010 may warn about FT.'));
		if (kind==='conflict' || differences?.length || result.reviewFT) notes.push(_('Conflicting evidence. Verify model, edition and build.'));
		if (kind==='missing') notes.push(_('Check for a Join capability report (81). Discovery alone is insufficient.'));
		if (kind==='incomplete') notes.push(_('Verify the version, build date and release on the AP.'));
		if (kind==='related') notes.push(selected.r && hint.setup.r==='ft_stub' ?
			_('The reference build ignores FT changes. Check this build separately.') : _('Check this build separately. The reference is only a hint.'));
		if (kind==='unknown' || (profile && !profile.setup)) notes.push(_('Review the exact wired firmware before relying on these features.'));
		const setup = differences?.length ? null : profile?.setup;
		if (!setup) {
			const unknown = Object.keys(selected).filter(k=>selected[k]).map(k=>'11'+k);
			if (unknown.length) notes.push(unknown.join(' / ')+' ('+_('Unknown')+')');
		}
		if (setup && selected.k) notes.push(setup.k==='rrm' ? _('Only the 11k RRM setting is known. Check for a usable neighbor reply.') :
			setup.k==='neighbor_bit' ? _('For 11k, check that the neighbor reply includes the other AP.') : _('11k setup is unknown.'));
		if (setup && selected.v) notes.push(setup.v==='interface_btm' ? _('For 11v, verify BTM responses on each WLAN.') :
			setup.v==='main_bss' ? _('For 11v, check which BSS the AP considers primary.') : _('11v setup is unknown.'));
		if (setup && selected.r) notes.push(setup.r==='ft_stub' ? _('This firmware path ignores both enable and disable requests for 11r.') :
			setup.r==='ft_checked' ? _('Any SAE mode or WPA1-only mode forces 11r off. Verify the FT suite.') : _('11r setup is unknown.'));
		if (!wlan.length) notes.push(ap.driver==='probe' ? _('Probe has no managed WLANs.') : _('No confirmed WLAN layout available.'));
		if (!notes.length) notes.push(_('Confirmed WLAN slots')+' '+wlan.length);
		return lines(notes);
	}
	function constraint(key,result,mode) {
		return pathLabel(profiles.featurePath(key,result,mode));
	}
	function pick(label,end,source) {
		const refs = source ? [pairReference(source),pairReference(end)] : [pairReference(end)];
		const action = button(label,()=>choose(refs));
		action.setAttribute('aria-label',label+' '+end.label+', '+end.ssid);
		return action;
	}
	const all = selectedCount && button(_('All assignments'),()=>choose([]));
	if (selectedCount===1) {
		const source = E('span',{role:'status'});
		const targets = listing('roaming-targets',_('Matching peers'),
			[_('Access point'),_('Network name (SSID)'),'VLAN',_('Configured security'),''],
			[['1','2.4 GHz'],['2','5 GHz']],_('AP or SSID'),_('No matching entries'),
			a=>a.group.filter(b=>a.ap!==b.ap).map(b=>({
				key:b.key,search:[b.label,b.ssid],tags:[policy.slotBand(b.w.slot)],
				cells:()=>[b.label,b.ssid,b.vlan,securityLabel(b.w),pick(_('Compare'),b,a)]
			})),null,_('Choose one slot on a different AP. Only matching confirmed assignments are listed.'),true);
		return {selectedCount,nodes:[E('div',{class:'pipit-toolbar'},[all,source]),targets.node],
			update(peers,selected,comparison,[a]) {
				const label = _('Source')+' '+a.label+', '+a.ssid+', VLAN '+a.vlan;
				if (source.textContent!==label) dom.content(source,text(label));
				targets.update(a);
			}};
	}
	if (selectedCount===2) {
		const title = _('Selected pair');
		const body = E('div',{class:'pipit-pair-review'});
		const steps = {
			k:_('Match the client request and Neighbor Report. Verify the peer BSSID, operating class and channel on the second AP.'),
			v:_('Verify the source BSS and proposed peer. Check acceptance and refusal separately. Refusal must leave service intact without retries or removal.'),
			r:_('Verify a common mobility domain and FT suite, then confirm FT authentication and reassociation on the peer.')
		};
		function finding(key,{result,wlan}) {
			const detail = constraint(key,result,profiles.security(wlan[0]));
			if (key==='v' && result.kind!=='conflict' && !result.differences?.length)
				return lines([detail,refusalLimit(result)]);
			return detail;
		}
		let source;
		return {selectedCount,nodes:[E('section',{},[
			E('h4',{},[text(title)]),
			E('div',{class:'pipit-toolbar'},[button(_('Change peer'),()=>choose([source])),all]),
			E('p',{class:'description'},[text(_('The WLAN configuration matches. Verify both builds and active radio settings. A build test cannot validate this pair.'))]),
			body
		])],update(peers,selected,comparison,review) {
			source = pairReference(review[0]);
			const keys = features.filter(k=>selected[k]);
			const rows = [
				[_('Access point'),...review.map(({label,ap})=>withDetail(label,
					[modelLabel(ap),ap.hardware && 'V'+ap.hardware].filter(Boolean).join(' ')))],
				[_('Network name (SSID)'),...review.map(end=>withDetail(end.ssid,'VLAN '+end.vlan))],
				[_('Configured security'),...review.map(end=>securityLabel(end.w))],
				[_('Join product and revision (81)'),...peers.map(({ap})=>{
					const join = profiles.joinProduct(ap);
					return join ? join.product+' V'+join.revision : _('Unknown');
				})],
				[_('Join flags (50)'),...peers.map(p=>joinCell(p.result))],
				[_('Firmware comparison'),...peers.map(p=>firmwareCell(p.result,p.ap))],
				...keys.map(k=>['802.11'+k+' ('+cases[k]+')',...peers.map(p=>finding(k,p))]),
				[_('Hardware tests'),...peers.map(p=>hardware(p.result.profile,keys))]
			];
			preserve(body,()=>dom.content(body,[
				table([_('Evidence'),_('Source'),_('Peer')],rows,title),
				E('p',{class:'description'},[text(flagHelp)]),
				E('p',{},[text(_('Live roaming settings are unknown. Pipit does not steer clients.'))]),
				...keys.map(k=>E('p',{},[text(cases[k]+' '+steps[k])]))
			]));
		}};
	}
	const aps = listing('roaming-aps',_('AP compatibility'),
		[_('Access point'),_('What to check'),_('Join flags (50)'),_('Firmware comparison'),_('Hardware tests')],
		[['exact',_('Exact inventory match')],['related',_('Related build only')],['conflict',_('Conflicting evidence')]],
		_('AP or model'),_('No connected access points.'),({peers,selected})=>peers.map(p=>{
			const {ap,name,result} = p;
			return {key:ap.identity,ap,search:[name,ap.model,modelLabel(ap),ap.firmware],tags:[result.kind,...(result.differences?.length || result.reviewFT?['conflict']:[])],
				cells:()=>[lines([name,modelLabel(ap),ap.hardware && 'V'+ap.hardware]),guidance(p,selected),
					joinCell(result),firmwareCell(result,ap),hardware(result.profile)]};
		}),{groupColumn:2},flagHelp,true);
	const pairs = listing('roaming-pairs',_('Two-AP WLAN check'),
		[_('Access point'),_('Network name (SSID)'),'VLAN',_('Example peer or reason'),''],
		[['pair',_('Matching configuration')],['issue',_('Needs attention')]],_('AP or SSID'),
		_('A current two-AP comparison is unavailable.'),comparison=>comparison.rows.map(row=>({
			...row,cells:()=>[...row.cells,comparison.members.has(row.key) ?
				pick(_('Use as source'),comparison.members.get(row.key)) : null]
		})),{groupColumn:1},
		_('Each slot shows one matching slot on another AP, when available. Check firmware and client behavior separately.'),true);
	const wlans = listing('roaming-wlans',_('WLAN compatibility'),
		({columns})=>[_('Access point'),_('Network name (SSID)'),_('Configured security'),...columns.map(k=>'802.11'+k)],
		[['1','2.4 GHz'],['2','5 GHz']],_('AP or SSID'),_('No confirmed WLAN layout available.'),
		({peers,columns})=>peers.flatMap(({ap,name,result,wlan})=>wlan.map(w=>({
			key:ap.identity+'/'+w.slot,ap,search:[name,w.ssid],tags:[policy.slotBand(w.slot)],
			cells:()=>{
				const mode = profiles.security(w);
				return [name,lines([w.ssid,band(w.slot)+', '+_('Slot')+' '+w.slot.slice(-1)]),securityLabel(w),
					...columns.map(k=>constraint(k,result,mode))];
			}
		}))),{groupColumn:1},_('These are confirmed controller assignments. Check that each BSS is enabled on the AP. Driver security and client capabilities are unknown.'),true);

	aps.node.classList.add('pipit-builds');
	wlans.node.classList.add('pipit-wlan-checks');

	const notice = E('p',{class:'description'});
	function reportList(element) {
		const trigger = element===88;
		return listing('roaming-'+element,trigger ? triggerTitle : rrmTitle,
			[_('Access point'),...observationHeaders(trigger),''],[],_('AP or model'),_('No matching entries'),
			items=>items.map(({ap,name,key,r})=>({
				key:ap.identity+'/'+key,ap,search:[name,ap.model,modelLabel(ap),ap.identity],
				cells:()=>[name,...observationCells(r),button(_('Details'),()=>showDetails(ap,'observations',log))]
			})),{groupColumn:1},'',true);
	}
	const triggers = reportList(88), neighbors = reportList(93);
	return {selectedCount,nodes:[pairs.node,aps.node,wlans.node,notice,triggers.node,neighbors.node], update(peers,selected,comparison,review,inventory) {
		const columns = features.filter(k=>selected[k]);
		pairs.node.hidden = !columns.length || !comparison;
		pairs.update(pairs.node.hidden ? {rows:[]} : comparison,inventory);
		const show = columns.length && peers.some(p=>p.wlan.length);
		wlans.node.hidden = !show;
		aps.update({peers,selected},inventory);
		wlans.update({peers:show?peers:[],columns},inventory);
		const items = peers.flatMap(p=>freshReports(p.ap).map(i=>({...i,name:p.name})));
		dom.content(notice,text(items.length ?
			_('At the last refresh, these reports were under two minutes old. Station rows can repeat. Open Details for the association check on each trigger report.') :
			_('No recent roaming triggers or radio measurements available.')));
		for (const [list,type] of [[triggers,88],[neighbors,93]]) {
			const rows = items.filter(i=>i.r.element===type);
			list.node.hidden = !rows.length;
			list.update(rows,inventory);
		}
	}};
}

// The pair changes labels and filters only. Every adopted AP still comes
// from the shared inventory, including APs outside all matching groups.
function scopeList(paired) {
	const reasons = assignmentReasons();
	const filters = paired ? [['outside',_('Outside the pair')],['same',_('Other slots on these APs')],
		['other',_('Other APs')]] : [];
	const relation = {source:_('Source'),peer:_('Peer'),same:_('Same AP'),other:_('Other AP')};
	function limit(code) {
		if (code==='ft_stub') return _('FT setter has no effect');
		if (code==='main_bss') return _('Check the main BSS for BTM advertising.');
		return pathLabel(code);
	}
	function rows({scope,data,names,review,columns,loading}) {
		if (!scope) return [];
		return scope.aps.flatMap(entry=>{
			const ap = data.devices[entry.device], name = names(ap);
			const end = review.find(e=>e.ap===ap);
			const recipient = entry.recipient==='possible' ? _('Possible recipient') : entry.recipient==='bit_clear' ? _('Join bit 25 is clear') :
				entry.session==='current' ? _('Join flags missing') : _('Unknown');
			const firmware = entry.session==='current' ? firmwareLabel(entry.firmware,entry.reviewedSetup,loading) : _('Unknown');
			return entry.slots.map(row=>{
				const {slot,radio,assignment} = row;
				const role = !paired ? null : !end ? 'other' : slot!==end.w.slot ? 'same' :
					end===review[0] ? 'source' : 'peer';
				const bandName = radio===1 ? '2.4 GHz' : radio===2 ? '5 GHz' : '';
				const label = slot ? bandName+', '+_('Slot')+' '+slot.slice(-1) : bandName;
				const network = slot && ap.driver!=='probe' && Array.isArray(ap.networks) && ap.networks.length<=14 &&
					ap.networks.find(w=>w?.slot===slot);
				const ssid = typeof network?.ssid==='string' && network.ssid.length<=32 ? network.ssid : '';
				const tags = [role,String(radio),entry.recipient];
				if (role==='other' || role==='same') tags.push('outside');
				if (!entry.join || columns.some(k=>['unknown','conflict','interface_btm'].includes(row[k]))) tags.push('uncertain');
				if (columns.some(k=>['rrm','main_bss','ft_stub','ft_sae','ft_wpa1'].includes(row[k]))) tags.push('limits');
				return {key:ap.identity+'/'+(slot || radio),tags,search:[name,label,ssid],
					cells:()=>[
						withDetail(name,relation[role]),
						lines([ssid,label,assignment==='confirmed' && securityLabel(network),reasons[assignment]]),
						lines([recipient,columns.includes('r') && entry.join?.ft18===false && _('Flag 18 is clear. R5010 may warn about FT.')]),
						lines([firmware,entry.firmware==='related' && _('Same revision, different build. Inference only.'),
							entry.disagreements.length && _('Differs from this build')+' ('+entry.disagreements.map(b=>b.replace(/\D/g,'')).join(', ')+')']),
						...columns.map(k=>limit(row[k]))
					]};
			});
		});
	}
	const list = listing('roaming-scope',_('Managed APs and WLANs'),
		({columns})=>[_('Access point'),_('WLAN assignment'),_('Ordinary delivery'),_('Firmware comparison'),
			...columns.map(k=>'802.11'+k)],
		[...filters,['possible',_('Possible recipients')],['bit_clear',_('Join bit 25 is clear')],
			['limits',_('Known limitations')],['uncertain',_('Missing or conflicting evidence')],['1','2.4 GHz'],['2','5 GHz']],
		_('AP or SSID'),_('Scope is unknown. Refresh the controller inventory.'),rows,null,
		_('R5010 shares one setting across recipients. Join bit 25 is required for ordinary delivery. Bit 18 informs the FT warning. Bit 53 belongs to a separate broadcast.'));
	list.node.classList.add('pipit-scope');
	return list;
}

function sharedPreview(draw) {
	const summary = E('summary',{},[text(_('Shared setting scope'))]);
	const body = E('div',{class:'pipit-roam-reports'});
	const node = E('details',{},[summary,body]);
	node.addEventListener('toggle',draw);
	const show = button(_('View shared scope'),()=>{
		node.open = true;
		summary.focus();
	});
	const feedback = E('div',{class:'cbi-value'},[
		E('span',{class:'cbi-value-title'},[text(_('Scope'))]),
		E('div',{class:'cbi-value-field'},[
			E('div',{class:'cbi-value-description pipit-advice'},[
				text(_('A shared setting can reach other APs and WLANs. Selecting a pair only narrows the comparison.'))
			]),show
		])
	]);
	const warning = E('p',{role:'status'},[text(_('WLAN confirmation is incomplete. Refresh status and check provisioning.'))]);
	let list, paired;
	return {node,feedback,update(enabled,data,names,index,review,selected) {
		node.hidden = feedback.hidden = !enabled;
		if (!enabled || !node.open) {
			if (list) dom.content(body,[]);
			list = null;
			return;
		}
		const scope = profiles.sharedScope(data,index);
		if (!list || paired!==(review.length===2)) {
			paired = review.length===2;
			list = scopeList(paired);
			dom.content(body,[warning,list.node,
				E('p',{},[text(_('Join flags alone cannot confirm the controller record or delivery. Feature columns show firmware limits. Effective settings on each WLAN remain unknown.'))]),
				E('p',{},[text(_('On reviewed XAPs, a changed value can reach every enabled WLAN. Check active settings and revisit offline APs and inactive slots when they return. No change is sent.'))])
			]);
		}
		warning.hidden = !scope || scope.preflight;
		list.update({scope,data,names,review,columns:Object.keys(selected).filter(k=>selected[k]),loading:index===undefined});
	}};
}

// These choices only select checks. They have no UCI fields or draft values.
function roaming(admin,log) {
	const options = [
		['k',_('802.11k Neighbor Report'),_('Help devices find nearby access points.')],
		['v',_('802.11v BSS Transition Management'),_('Suggest a better access point. Devices can decline.')],
		['r',_('802.11r Fast Transition'),_('Speed up handoffs for compatible devices.')]
	];
	const checks = new Map(), hints = {};
	function hint(key) {
		hints[key] = E('div',{id:'pipit-advice-'+key,class:'cbi-value-description pipit-advice'});
		return hints[key];
	}
	const notice = E('p',{class:'cbi-section-descr',role:'status'});
	const choices = E('div',{class:'cbi-section-node pipit-roam-options',role:'group','aria-label':_('Features to preview')});
	for (const [key,title,benefit] of options) {
		const input = admin ? widgetInput(new ui.Checkbox('0')) : null;
		if (input) {
			input.setAttribute('aria-label',title);
			input.setAttribute('aria-describedby','pipit-roam-'+key+' pipit-advice-'+key);
			input.addEventListener('change',draw);
			checks.set(key,input);
		}
		const label = admin ? 'label' : 'span';
		choices.append(E('div',{class:'cbi-value'},[
			E(label,{class:'cbi-value-title',for:input?.id,title},[text('802.11'+key)]),
			E('div',{class:'cbi-value-field'},[
				E('div',{class:'pipit-choice'},[
					...(input ? [widgets.get(input).node] : []),
					E(label,{id:'pipit-roam-'+key,for:input?.id},[text(benefit)])
				]),hint(key)
			])
		]));
	}
	const summary = E('summary',{},[text(_('Roaming diagnostics'))]);
	const reports = E('div',{class:'pipit-roam-reports'});
	const details = E('details',{},[summary,reports]);
	details.addEventListener('toggle',draw);
	const more = button(_('View all in diagnostics'),()=>{
		details.open = true;
		summary.focus();
	});
	const shared = hint('other');
	const reset = button(_('Show all advice'),()=>choose([]));
	reset.hidden = true;
	const feedback = E('div',{class:'cbi-value'},[
		E('span',{class:'cbi-value-title'},[text(_('Compatibility'))]),
		E('div',{class:'cbi-value-field'},[shared,more,reset])
	]);
	const scope = sharedPreview(draw);
	choices.append(feedback,scope.feedback);
	const moves = listing('movement',_('Recent moves'),[_('Client'),_('Last move'),_('When'),''],
		[['ap',_('Between APs')],['slot',_('Within one AP')]],_('Name, MAC, AP or SSID'),
		_('No moves recorded for connected devices.'),data=>movementRows(data,log.link),{groupColumn:2},
		_('The latest change per connected device. A move alone does not confirm fast roaming.'),true);
	moves.node.classList.add('pipit-moves');
	const movementHistory=button(_('Movement history'),()=>log.link?.({category:'client.move'}));
	movementHistory.hidden=true;

	let active = false, pending, online = [], names, index, requestStarted = false, diagnostics, snapshot, pairs;
	let selection = [], cleared = false, managed = false;
	function choose(refs) {
		selection = refs;
		cleared = false;
		draw();
		const heading = reports.querySelector('h4');
		if (heading) {
			heading.setAttribute('tabindex','-1');
			heading.focus();
		} else summary.focus();
	}
	function draw() {
		const selected = Object.fromEntries(options.map(([k])=>[k,!admin || checks.get(k).checked]));
		const checking = Object.values(selected).some(Boolean);
		const show = online.length && checking;
		const inspect = online.length && details.open;
		if ((show || selection.length) && pairs===undefined) pairs = wlanPairs(snapshot,names);
		const resolved = resolvePair(pairs,selection);
		if (!resolved) {
			selection = [];
			cleared = true;
		}
		const review = show && resolved ? resolved : [];
		scope.update(managed && checking,snapshot,names,index,review,selected);
		const peers = review.length ? review.map(({ap,w})=>({
			ap,name:names(ap),result:profiles.compare(index,ap),wlan:[w]
		})) : show || inspect ? online.map(ap=>({
			ap,name:names(ap),result:profiles.compare(index,ap),
			wlan:profiles.networks(ap).filter(w=>!snapshot.roaming_preflight || pairs?.confirmed.has(ap.identity+'/'+w.slot))
		})) : [];
		const advice = show ? roamingAdvice(peers,selected,pairs,index===undefined,review,cleared) : {};
		let shortened = show && (cleared || pairs?.rows.length>1);
		for (const [key,node] of Object.entries(hints)) {
			const entries = advice[key] || new Map();
			const rows = Array.from(entries,([message,row])=>{
				if (!row) return E('div',{},[text(message)]);
				const {names,count} = row;
				if (count>names.length) shortened = true;
				const label = count>names.length ? names[0]+' '+_('and %d more').replace('%d',count-1) : names.join(', ');
				return E('div',{},[text(label+' — '+message)]);
			});
			node.hidden = !rows.length;
			dom.content(node,rows);
		}
		reset.hidden = !show || !cleared;
		const link = review.length ? _('View pair in diagnostics') : _('View all in diagnostics');
		if (more.textContent!==link) dom.content(more,text(link));
		more.hidden = !shortened;
		feedback.hidden = shared.hidden && more.hidden;
		if (inspect) {
			if (diagnostics?.selectedCount!==review.length) {
				diagnostics = roamingDiagnostics(()=>index===undefined,log,review.length,choose);
				dom.content(reports,diagnostics.nodes);
			}
			diagnostics.update(peers,selected,pairs,review,snapshot);
		}
		else if (diagnostics) {
			diagnostics = null;
			dom.content(reports,[]);
		}
	}

	// Keep the controls mounted. Replace only the latest observations and
	// invalidate them even on a hidden tab when status expires.
	function update(data) {
		// A failed confirmation on a hidden tab must still retire the choice,
		// even if a later poll shows the same two slots again.
		if (!active && !selection.length && !data.error && !data.stale) {
			pending = data;
			return;
		}
		pending = null;
		managed = !data.error && !data.stale && data.discovery_only===false && data.devices.some(a=>a.status==='adopted');
		online = managed ? data.devices.filter(a=>a.connected===true && a.status==='adopted') : [];
		names = apNames(data.devices);
		snapshot = data;
		pairs = undefined;
		const message = data.stale ? _('Resume LuCI polling to refresh roaming data.') :
			data.error ? (stoppedService(data.error) ? _('Live data will appear here when the controller is running.') :
				_('Controller status unavailable. See Overview for details.')) :
			data.discovery_only ? _('Discovery only. Roaming requires a managed access point.') :
			!online.length ? _('Waiting for a managed access point to connect.') :
			admin ? _('Local preview only. Select features to check compatibility. Pipit cannot read or change roaming settings.') :
				_('Read-only preview of all three features. Current roaming settings are unknown.');
		if (notice.textContent!==message) dom.content(notice,text(message));
		choices.hidden = !managed;
		moves.node.hidden = details.hidden = !online.length;
		movementHistory.hidden=!log.link;
		if (online.length && !requestStarted) {
			requestStarted = true;
			profiles.load().then(value=>{ index=value; draw(); });
		}
		draw();
		moves.update(online.length ? data : {devices:[]});
	}
	return {node:E('div',{class:'cbi-section pipit-roaming'},[
		E('h3',{},[text(_('Roaming'))]),notice,choices,moves.node,movementHistory,details,scope.node
	]),update,setActive(visible) {
		active = visible;
		if (active && pending) update(pending);
	}};
}

function groupManager(admin, refresh) {
	if (!admin) return {update() {}};
	let latest;
	const manage = button(_('Manage groups'),()=>open(),'cbi-button-action');
	function snapshot(data) {
		if (!apGroups(data)) return null;
		return JSON.stringify([data.instance,data.ap_groups.map(g=>[g.id,g.name]).sort(),
			data.devices.filter(a=>a.status==='adopted').map(a=>[a.identity,a.name,groupId(a)]).sort()]);
	}
	function open(selected='') {
		const labels = apGroups(latest);
		if (!labels) return;
		const original = snapshot(latest);
		const adopted = latest.devices.filter(a=>a.status==='adopted');
		const name = apNames(adopted);
		const counts = new Map();
		for (const a of adopted) counts.set(groupId(a),(counts.get(groupId(a)) || 0)+1);
		const root = E('div',{class:'pipit-dialog'},[
			E('p',{class:'description'},[text(_('Groups organize access points on this controller. Moving an AP keeps its Wi-Fi settings and connections.'))])
		]);
		const show = ()=>ui.showModal(_('Manage groups'),[root],'cbi-modal');
		async function save(action,id,value) {
			if (snapshot(latest)!==original)
				throw Error(_('Access points or groups changed. Reopen Manage groups and check your selection.'));
			const result = await actionCall(action,id,value);
			if (!result?.ok) {
				const messages = new Map([
					['Duplicate AP group name',_('This group name is already in use.')],
					['Reserved AP group name',_('Default is reserved for unassigned access points.')],
					['Invalid AP group name',_('Enter a group name of up to 50 characters.')],
					['AP group limit reached',_('You can create up to 64 groups.')],
					['Unknown AP group',_('Access points or groups changed. Reopen Manage groups and check your selection.')],
					['AP group name changed',_('Access points or groups changed. Reopen Manage groups and check your selection.')],
					['AP not adopted',_('Access points or groups changed. Reopen Manage groups and check your selection.')]
				]);
				throw Error(messages.get(result?.error) || result?.error || _('Could not save AP groups.'));
			}
			await refresh(true);
			if (apGroups(latest)) open(selected);
			else ui.hideModal();
		}
		function nameField(id) {
			const input = textInput(labels.get(id) || '');
			const submit = actionButton(id ? _('Save') : _('Create group'),()=>
				save(id ? 'group_rename' : 'group_create',id,input.value.trim()),'cbi-button-positive');
			input.oninput = ()=>{
				const value = input.value.trim();
				submit.disabled = !value || value===labels.get(id) || [...value].length>50;
			};
			input.oninput();
			return formRow(id ? 'rename-group' : 'new-group',_('Group name'),input,
				_('Enter a group name of up to 50 characters.'),[submit]);
		}
		function rename(id) {
			ui.showModal(_('Rename group'),[E('div',{class:'pipit-dialog'},[nameField(id),
				E('div',{class:'right pipit-toolbar'},[cancelButton(_('Dismiss'),show)])])],'cbi-modal');
		}
		function remove(id,label) {
			confirmAction(_('Delete group'),_('Delete “%s” and return its APs to Default?').replace('%s',()=>label),
				()=>save('group_delete',id,label),show);
		}
		root.append(nameField(''));
		if (labels.size>1 && adopted.length) {
			const ap = select([],''), to = select([],'');
			const current = new Map(adopted.map(a=>[a.identity,groupId(a)]));
			optionsFor(ap,[['',_('Choose an access point')],...adopted.map(a=>[a.identity,name(a)])],
				current.has(selected) ? selected : '');
			optionsFor(to,labels,'default');
			const move = actionButton(_('Move AP'),()=>save('group_move',selected,to.value));
			to.onchange = ()=>{ move.disabled = !selected || current.get(selected)===to.value; };
			ap.onchange = ()=>{
				selected = ap.value;
				to.disabled = !selected;
				to.value = current.get(selected) || 'default';
				to.onchange();
			};
			ap.onchange();
			root.append(E('h4',{},[text(_('Move AP'))]),formRow('group-ap',_('Access point'),ap),
				formRow('group-destination',_('AP group'),to,null,[move]));
		} else if (labels.size>1) {
			root.append(E('p',{class:'description'},[text(_('Adopt an access point before moving it to a group.'))]));
		}
		root.append(table([_('AP group'),_('Adopted APs'),''],
			Array.from(labels,([id,label])=>[label,counts.get(id) || 0,id==='default' ? null : [
				button(_('Rename'),()=>rename(id)),button(_('Delete group'),()=>remove(id,label),'cbi-button-negative')
			]]),_('AP groups')));
		root.append(E('div',{class:'right pipit-toolbar'},[cancelButton(_('Close'))]));
		show();
	}
	return {button:manage,update(data) {
		latest = data;
		manage.disabled = !apGroups(data);
		manage.title = manage.disabled ? _('Refresh controller status to check AP group support.') : '';
	}};
}

// Reuse the controller's merged slots and radio document fields. The
// display scope never selects recipients for the shared configuration.
const reviewExpired = ()=>_('The APs, settings or draft changed. Review again before applying.');
function batchState(code) {
	return ({ready:_('Ready'),unchanged:_('Unchanged'),blocked:_('Blocked'),skipped:_('Skipped'),
		queued:_('Queued'),sent:_('Sent'),acknowledged:_('Acknowledged'),failed:_('Failed')})[code] || _('Unknown');
}

function batchReason(code) {
	return ({
		offline:_('No active managed session. Check again after the next join.'),
		disabled:_('The controller will be disabled.'),
		restart:_('The controller may restart. Check the new sessions before assuming delivery.'),
		passive:_('Discovery only'),probe:_('Probe has no managed WLANs.'),
		busy:_('AP busy. Wait for the current operation to finish.'),
		stale:_('The AP session is stale.'),driver:_('Check the driver, band, security and client limit.'),
		slot_limit:_('No free WLAN slot. Check the assigned profiles.'),
		template:templateWarning,
		legacy_radio:_('Driver does not apply radio overrides'),
		inactive:_('Disabled or outside the schedule. Check again when active.'),
		checkpoint:_('The AP confirmed WLAN deletion, but Pipit could not save the change.'),
		capability:_('The proposed settings conflict with the Join report.'),
		width_unverified:widthHelp,preview_only:_('Port changes are preview only.'),
		no_map:_('Jack mapping and VLAN settings are unverified.'),
		port_conflict:_('Port reports disagree. Check the model and current Join.')
	})[code];
}

function batchValue(row,v) {
	if (row.kind==='profiles') return v.join(', ');
	if (row.kind==='controller') return lines([!v.enabled ? _('Controller disabled') :
		v.passive ? _('Discovery only') : _('Controller running'),_('See controller settings')]);
	if (row.kind==='recovery') return v==='failed' ? _('Failed') : _('Reapply configuration');
	if (v==null) return row.kind==='wlan' && row.slot ? _('Not assigned') : _('Unknown');
	if (row.kind==='port') return v.mode==='default' ? _('Default LAN') : _('Access VLAN')+' '+v.vlan;
	if (row.kind==='radio') {
		const other = v===row.current ? row.after : row.current;
		const fields = {...v,mode:modeNames[v.mode],width:v.bandwidth==='5'?'160':widthNames[v.bandwidth]};
		const changed = Object.keys(radioFields).filter(k=>fields[k]!=null &&
			(k==='width' ? v.bandwidth!==other?.bandwidth : v[k]!==other?.[k]));
		return E('div',{},[
			lines((changed.length ? changed : ['channel','width','power']).map(k=>radioFields[k]+' '+radioLabel(k,fields[k]))),
			E('details',{},[E('summary',{},[text(_('All radio settings'))]),text(describeRadio(v))])
		]);
	}
	let schedule;
	if (v.window) {
		const [days,start,end] = v.window;
		const clock = value=>[Math.floor(value/60),value%60].map(i=>String(i).padStart(2,'0')).join(':');
		const names = [_('Monday'),_('Tuesday'),_('Wednesday'),_('Thursday'),_('Friday'),_('Saturday'),_('Sunday')];
		schedule = names.filter((_,i)=>days & 1<<i).join(', ')+' '+clock(start)+'–'+clock(end)+' UTC';
	}
	return lines([v.ssid,_('Profile')+' '+v.profile,
		!v.enabled ? _('Disabled') : v.active ? _('Enabled') : _('Outside the network schedule'),schedule,
		securityLabel(v)+' / '+(['Auto','TKIP','AES'][v.cipher] || _('Unknown')),
		v.vlan ? 'VLAN '+v.vlan : _('Untagged'),
		_('Client limit')+' '+(v.max_sta || _('Default')),_('Group key interval')+' '+v.rekey,
		_('Hidden SSID')+' '+(v.hidden ? _('On') : _('Off')),
		_('Client isolation')+' '+(v.isolate==='1' ? _('On') : _('Off'))]);
}

function batchComparison(detail) {
	const labels = {controller:_('Controller'),profiles:_('Profiles'),recovery:_('Reapply configuration'),
		wlan:_('Wireless networks'),port:_('Ethernet ports')};
	const rows = detail.items.map(row=>{
		const label = row.kind==='radio' ? policy.bands[row.radio-1] : row.slot || (row.jack ?
			'LAN '+row.jack : labels[row.kind]+(row.count!=null ? ' ('+row.count+')' : ''));
		return [label,batchValue(row,row.current),batchValue(row,row.after),
			lines([batchState(row.state),batchReason(row.reason),
				row.remove && row.set ? _('Remove and replace') : row.remove ? _('Remove wireless network') :
					row.set ? _('Set wireless network') : '',
				row.credential_changed && _('Passphrase changed or staged'),
				row.policy_changed && _('Client admission rules changed or staged'),
				row.kind==='recovery' && _('The prior operation failed. Reload can repeat earlier steps.')])];
	});
	return E('div',{},[
		...(detail.warnings.length ? [E('ul',{class:'alert-message warning'},detail.warnings.map(previewWarning))] : []),
		table([_('Item'),_('Current configuration'),_('Proposed configuration'),_('Review')],rows,_('Batch configuration review'))
	]);
}

function batchResults(work) {
	const ops = {set:_('Set wireless network'),delete:_('Remove wireless network'),wireless:_('Wireless settings'),
		country:_('Country'),led:_('LED')};
	const nodes = [];
	if (work.previous) nodes.push(E('p',{},[text(_('These steps were still pending from an earlier reload.'))]));
	if (work.reason) nodes.push(E('p',{},[text(batchReason(work.reason) || batchState(work.reason))]));
	if (work.steps.length) {
		if (!work.current) nodes.push(E('p',{},[text(_('Historical steps. This operation is no longer current.'))]));
		nodes.push(table([_('Step'),_('Slot'),_('Result')],
			work.steps.map(s=>[ops[s.op],s.slot,batchState(s.state)]),_('Last reload results')));
	}
	for (const c of work.channels || [])
		nodes.push(E('p',{},[text(policy.bands[c.radio-1]+' '+(c.match ?
			_('Channel independently verified by a fresh AP report.') : _('Reported channel differs from the setting.')))]));
	return E('div',{},nodes);
}

function batchPager(entries,render) {
	let page = 0;
	const body = E('div',{class:'pipit-batch'}), count = E('span',{role:'status'});
	const back = button(_('Previous'),()=>{ if (page) { page--; draw(); } });
	const next = button(_('Next'),()=>{ if ((page+1)*8<entries.length) { page++; draw(); } });
	function draw() {
		const first = page*8;
		back.disabled = !page;
		next.disabled = first+8>=entries.length;
		dom.content(count,text((first+1)+'–'+Math.min(first+8,entries.length)+' / '+entries.length));
		dom.content(body,entries.slice(first,first+8).map((row,i)=>{
			const [title,nodes] = render(row);
			const details = E('details',{},[E('summary',{},[text(title)]),...nodes]);
			details.open = i===0;
			return details;
		}));
	}
	draw();
	return E('div',{},[body,E('div',{class:'pipit-toolbar',hidden:entries.length<=8},[back,count,next])]);
}

function batchManager(editor) {
	let data, active;
	const openReview = editor && button(_('Review changes'),()=>open('0'),'cbi-button-action');
	const outcomes = button(_('Last reload results'),showResults);
	const controls = E('div',{class:'pipit-toolbar'},[...(editor ? [openReview] : []),outcomes]);
	const title = _('Batch configuration review');
	const adopted = ()=>data.devices.filter(a=>a.status==='adopted');
	const changed = box=>!box.root.isConnected || box!==active ||
		box.scope!==batch.context(data) || box.serial!==editor.version();
	function close() {
		if (active) dom.content(active.root,[]);
		active = null;
		ui.hideModal();
	}
	function unavailable(root,mode) {
		active = null;
		dom.content(root,[E('p',{role:'alert'},[text(reviewExpired())]),
			E('div',{class:'right pipit-toolbar'},[cancelButton(_('Close'),close),
				button(_('Review again'),()=>open(mode))])]);
	}
	function showResults() {
		if (outcomes.hidden) return;
		const rows = adopted().filter(a=>a.reload_work), names = apNames(adopted());
		const entries = rows.map(a=>({name:names(a),work:a.reload_work}));
		const root = E('div',{class:'pipit-dialog'});
		active = {root,results:resultsKey()};
		if (data.config_reload?.result==='failed')
			root.append(E('p',{class:'alert-message warning'},[text(_('Reload failed. Earlier results are shown where available.'))]));
		if (entries.length) root.append(E('p',{class:'description'},[
			text(_('Last accepted reload on this controller. An acknowledgement does not verify the settings or client service.'))]),
			batchPager(entries,({name,work})=>{
				const states = [...new Set(work.steps.map(s=>batchState(s.state)))];
				if (!states.length) states.push(batchState(work.reason==='unchanged' ? 'unchanged' : 'skipped'));
				return [[name,...states].join(', '),[batchResults(work)]];
			}));
		root.append(E('div',{class:'right pipit-toolbar'},[cancelButton(_('Close'),close)]));
		ui.showModal(_('Last reload results'),[root],'cbi-modal');
	}
	function resultsKey() {
		return JSON.stringify([data.instance,data.reload_revision,data.config_reload,
			adopted().map(a=>[a.identity,a.session,a.name,a.reload_work])]);
	}
	function showPlan(box,check) {
		const map = new Map(adopted().map(a=>[a.identity,a]));
		const names = apNames(adopted()), groups = apGroups(data);
		const outside = check.rows.filter(r=>!r.selected).length;
		const caution = row=>map.get(row.id).driver==='modern' && row.detail.state==='ready' &&
			row.detail.items.some(i=>i.remove || i.set || i.kind==='recovery' ||
				i.kind==='radio' && i.state==='ready') && catalog.needsTemplateCheck(map.get(row.id));
		const blocked = check.result.blocked || check.rows.some(caution);
		const apply = actionButton(_('Save & Apply'),async ()=>{
			if (blocked || active!==box || box.saving) return;
			if (changed(box)) return unavailable(box.root,box.mode);
			box.saving = true;
			try {
				await editor.save(check);
			} catch {
				// A validation error may have opened a field editor instead.
				if (box===active && box.root.isConnected) unavailable(box.root,box.mode);
				return;
			}
			if (active!==box || !box.root.isConnected) return;
			if (L.hasViewPermission()!==true) return unavailable(box.root,box.mode);
			close();
			return ui.changes.apply(box.mode=='0');
		},'cbi-button-positive important');
		apply.disabled = blocked;
		dom.content(box.root,[
			E('p',{class:'alert-message warning'},[
				text(_('Save & Apply is global. It includes other pending LuCI changes. Check the changes indicator before continuing.'))]),
			E('p',{},[text(_('Selected APs')+' '+(check.rows.length-outside)+', '+_('Also affected')+' '+outside)]),
			E('p',{class:'description'},[text(_('Ready means eligible for this configuration. Check actual delivery under Last reload results. Offline APs can receive settings on a later join.'))]),
			batchPager(check.rows,row=>{
				const ap = map.get(row.id), detail = row.detail;
				const header = [names(ap),groups.size>1 && groups.get(ap.ap_group),
					row.selected ? _('Selected') : _('Also affected'),batchState(caution(row)?'blocked':detail.state)].filter(Boolean);
				return [header.join(', '),[
					E('p',{},[text([ap.identity,ap.driver,batchReason(detail.reason)].filter(Boolean).join(', '))]),
					...(caution(row) ? [E('p',{class:'alert-message warning'},[text(templateWarning)])] : []),
					batchComparison(detail)]];
			}),
			...(blocked ? [E('p',{role:'alert'},[text(_('Resolve blocked items and review again.'))])] : []),
			E('div',{class:'right pipit-toolbar'},[cancelButton(_('Close'),close),
				button(_('Change selection'),()=>open(box.mode)),apply])
		]);
	}
	function open(mode) {
		if (!editor || !apGroups(data) || !batch.context(data)) {
			actionFailure(Error(reviewExpired()));
			return;
		}
		const root = E('div',{class:'pipit-dialog'});
		const box = active = {root,mode,scope:batch.context(data),serial:editor.version()};
		const labels = apGroups(data);
		const scope = select([['all',_('All adopted APs')],['some',_('Selected APs')]],'all');
		if (labels.size>1) {
			for (const [id,name] of labels)
				scope.append(E('option',{value:id},[text(_('AP group')+' '+name)]));
		}
		const list = E('div',{class:'pipit-picker',hidden:true});
		const ids = new Set();
		const compare = actionButton(_('Compare changes'),async ()=>{
			if (changed(box)) return unavailable(root,mode);
			const selection = scope.value==='all' ? {all:true} :
				scope.value==='some' ? {aps:[...ids]} : {group:scope.value};
			const check = await editor.review(selection);
			if (box!==active || !root.isConnected) return;
			if (changed(box) || check.scope!==box.scope) return unavailable(root,mode);
			showPlan(box,check);
		});
		const aps = adopted(), names = apNames(aps);
		scope.onchange = ()=>{
			list.hidden = scope.value!=='some';
			compare.disabled = list.hidden ? scope.value!=='all' && !aps.some(a=>a.ap_group===scope.value) : !ids.size;
		};
		for (const ap of aps) {
			const input = widgetInput(new ui.Checkbox('0'));
			input.onchange = ()=>{
				if (input.checked) ids.add(ap.identity);
				else ids.delete(ap.identity);
				scope.onchange();
			};
			list.append(E('div',{class:'pipit-choice'},[widgets.get(input).node,
				E('label',{for:input.id},[text(names(ap)+' ('+ap.identity+')')])]));
		}
		root.append(E('p',{class:'description'},[text(_('Compare the shared draft with the running configuration. This selection only changes the review. No commands are sent.'))]),
			formRow('batch-scope',_('Review scope'),scope),list,
			E('div',{class:'right pipit-toolbar'},[cancelButton(_('Close'),close),compare]));
		ui.showModal(title,[root],'cbi-modal');
	}
	return {controls,open,update(next) {
		data = next;
		if (openReview) {
			openReview.hidden = !adopted().length;
			openReview.disabled = !openReview.hidden && (!apGroups(data) || !batch.context(data));
		}
		outcomes.hidden = data.error || data.stale ||
			(!adopted().some(a=>a.reload_work) && data.config_reload?.result!=='failed');
		controls.hidden = (!editor || openReview.hidden) && outcomes.hidden;
		if (active && !active.root.isConnected) active=null;
		if (!active) return;
		if (active.results) {
			if (active.results!==resultsKey()) {
				dom.content(active.root,[E('p',{role:'status'},[text(_('Reload results changed. Refresh to see the latest steps.'))]),
					E('div',{class:'right pipit-toolbar'},[cancelButton(_('Close'),close),button(_('Refresh'),showResults)])]);
				active=null;
			}
		} else if (!active.saving && changed(active)) unavailable(active.root,active.mode);
	}};
}

// Keep one AP row and one set of actions. Each column follows the same radio order.
function radioColumns(ap) {
	const radios = ap.status==='pending' ? [] : ap.radios || [];
	const clients = connectedClients(ap);
	const column = value=>E('div',{class:'pipit-radio-values nowrap'},radios.length ?
		radios.map(r=>E('div',{},[text(value(r))])) : [text(null)]);
	return [column(r=>policy.bands[r.radio-1]),column(r=>r.channel),column(r=>{
		const count = ap.connected && policy.bands[r.radio-1] ?
			clients.filter(s=>radioSample(s) ? s.reported_radio===r.radio : s.slot?.startsWith('radio'+r.radio+'_')).length : '–';
		return count+' / '+(r.limit ?? '–');
	})];
}

function monitoring(refresh, admin, go, openRadio, openNetwork, moveAssignments, hints=()=>({}), editor) {
	const reviews = batchManager(editor);
	let reference = null, catalogRequest;
	const groups = groupManager(admin,refresh);
	const ports = {hints,update(data) {
		this.current = data.error || data.stale ? null : data;
		if (this.dialog?.root.isConnected) this.dialog.update();
		else this.dialog = null;
	}};
	const log = eventHistory(go,refresh);
	const aps = listing('aps',_('Access points'), [_('Name / MAC'), _('Model'), 'IP', _('State'),
		_('Band'), _('Channel'), _('Clients / limit'), _('Profiles'), _('Apply'), ''],
		[['online', _('Online')], ['offline', _('Offline')], ['pending', _('Pending')]],
		_('Name, MAC, IP or model'), _('No access points discovered yet'), data => data.devices.map(a => {
			const actions = [button(_('Details'), () => showDetails(a,undefined,log))];
			if (admin) actions.push(button(_('Manage'), () => manage(a, data, refresh, openRadio, moveAssignments, ports)));
			return {key:a.identity,ap:a,tags:[a.status === 'pending' ? 'pending' : a.connected ? 'online' : 'offline'],
				search:[a.name,a.identity,a.model,modelLabel(a),a.source_ip], cells:[
				E('div', {}, [text(a.name || a.identity), ...(a.name ? [E('br'), text(a.identity)] : [])]),
				apModel(a, catalog.iconFor(reference, iconModel(a))), a.source_ip,
				!a.awaiting_discovery && failedHandshake(a) ? _('DTLS handshake failed') : a.dtls?.current?.state === 'pending' ? _('Handshake in progress') : state(a),
				...radioColumns(a),
				a.profiles.join(', '), withDetail(a.driver,a.provision_status ?? a.apply_status), actions]};
		}),{groupColumn:1,mobileTitles:true,extra:E('div',{class:'pipit-toolbar'},
			[...(groups.button ? [groups.button] : []),reviews.controls])});
	aps.loadCatalog = () => catalogRequest ??= catalog.load().then(index => {
		if (index) {
			reference = index;
			aps.redraw();
		}
		return index;
	});
	// Reuse the band cell so movement history does not widen the client table.
	function clientBand(a,s) {
		if (!s.movement && !candidate(a,s)) return clientBandName(s);
		const label = candidate(a,s) ? _('5 GHz candidate') : _('Observed moves')+' ('+s.movement.count+')';
		return withDetail(band(s.slot),label);
	}
	// These shortcuts switch filtered tabs in place, without a destination URL.
	function shortcut(label,click) {
		return E('button',{type:'button',class:'pipit-shortcut',click},[text(label)]);
	}
	function blockAction(mac,remove) {
		const title = remove ? _('Remove temporary block') : _('Block temporarily');
		return button(title,()=>{
			const duration = select([['300',_('5 minutes')],['3600',_('1 hour')],['86400',_('24 hours')]],'300');
			const save = actionButton(title,async ()=>{
				const reply = await actionCall('block_client',mac,remove?'0':duration.value);
				if (reply.error) throw Error(reply.error);
				ui.hideModal();
				await refresh();
			}, remove?'cbi-button-action':'cbi-button-negative');
			ui.showModal(title,[E('div',{class:'pipit-dialog'},[
				E('p',{},[text(mac)]),
				...(remove ? [] : [formRow('duration',_('Duration'),duration)]),
				E('p',{class:'description'},[text(remove ? _('Configured admission rules still apply.') :
					_('Decline new single-link associations on all managed APs. Existing connections stay active. Restarting the controller clears temporary blocks.'))]),
				E('div',{class:'right pipit-toolbar'},[cancelButton(_('Dismiss')),save])
			])],'cbi-modal');
		});
	}
	// A bounded sample history for the lifetime of this view. Keep one
	// observation per poll and never integrate stale rates into byte totals.
	const history = new Map();
	let instance;
	function sampleRates(data) {
		if (instance!==data.instance || data.error) history.clear();
		instance=data.instance;
		const now=Date.now();
		for (const a of data.devices) for (const s of a.stations) {
			const m=freshMetrics(a,s);
			if (!s.mac || !Number.isFinite(m?.up_kbps) || !Number.isFinite(m?.down_kbps)) continue;
			const points=history.get(s.mac)||[];
			const at=now-1000*s.metrics_age, last=points.at(-1);
			if (last && at<=last.at+1000 && last.ap===a.identity &&
				last.up===m.up_kbps && last.down===m.down_kbps) continue;
			points.push({at,ap:a.identity,up:m.up_kbps,down:m.down_kbps});
			if (points.length>30) points.shift();
			history.delete(s.mac);
			history.set(s.mac,points);
			if (history.size>256) history.delete(history.keys().next().value);
		}
	}
	function clientDetails(data,a,s) {
		const content=movementContent(data,a,s,true,hostname(s));
		const points=history.get(s.mac);
		if (points) {
			const peak=Math.max(1,...points.flatMap(p=>[p.up,p.down]));
			const bar=n=>E('div',{},[E('meter',{min:0,max:peak,value:n,'aria-label':n+' Kbps'}),text(' '+n)]);
			const names=apNames(data.devices);
			const labels=new Map(data.devices.map(ap=>[ap.identity,names(ap)]));
			const rows=points.slice().reverse().map(p=>[new Date(p.at).toLocaleTimeString(),labels.get(p.ap)||p.ap,bar(p.up),bar(p.down)]);
			content.push(E('h4',{},[text(_('Traffic history'))]),
				E('p',{class:'description'},[text(_('Up to 30 recent reports in this browser tab. Both bars use the same peak rate.'))]),
				table([_('Time'),_('Access point'),_('Upload (Kbps)'),_('Download (Kbps)')],rows,_('Traffic history')));
		}
		const actions=[], events=log.link;
		if (events && s.mac) actions.push(button(_('Client events'),()=>{ ui.hideModal(); events({client:s.mac},true); }));
		if (admin && s.mac) {
			actions.push(stationName(s,refresh));
			if (!data.discovery_only && Array.isArray(data.temporary_blocks) && !data.temporary_blocks.some(b=>b.mac===s.mac))
				actions.push(blockAction(s.mac,false));
		}
		actions.push(cancelButton(_('Close')));
		content.push(E('div',{class:'right pipit-toolbar'},actions));
		ui.showModal(_('Client details'),[E('div',{class:'pipit-dialog'},content)]);
	}
	// Keep only matching hostnames in this view. Never copy them into station
	// aliases, controller data, event exports or the Rename input.
	const hostnames=new Map();
	const hostname=s=>hostnames.get(s.mac?.toLowerCase());
	let snapshot, loadingHints=false, nextHints=0;
	async function updateHints(data) {
		snapshot=data;
		if (data.error) {
			hostnames.clear();
			nextHints=0;
			return;
		}
		if (loadingHints || Date.now()<nextHints ||
			!data.devices.some(a=>a.stations.some(s=>s.mac && !s.name))) return;
		loadingHints=true;
		let hints;
		try { hints=await hostHintsCall(); }
		catch { hints=null; } // Optional for operators without host-hint access.
		loadingHints=false;
		if (snapshot.error) return;
		nextHints=Date.now()+60000;
		hostnames.clear();
		// Status can change during the request. Use only the latest inventory.
		for (const a of snapshot.devices) for (const s of a.stations) {
			if (!s.mac) continue;
			const mac=s.mac.toLowerCase();
			const name=(hints?.[mac.toUpperCase()] ?? hints?.[mac])?.name;
			if (typeof name==='string' && name.length<=253 && name.trim() && !/[\x00-\x1f\x7f]/.test(name))
				hostnames.set(mac,name.trim());
		}
		clients.update(snapshot);
	}
	const blocks = E('div',{class:'cbi-section'});
	const clients = listing('clients',_('Clients'), [_('MAC / Name'), 'IP', _('Access point'), 'SSID', _('Band'),
		_('Signal / link'), _('Up / down (Kbps)'), ''], [['weak', _('Weak signal')], ['moved',_('Observed moves')], ['candidate',_('5 GHz candidate')], ['2.4 GHz','2.4 GHz'],['5 GHz','5 GHz']],
		_('Name, MAC, IP, AP or SSID'), _('No clients reported yet'), data => data.devices.flatMap(a => a.stations.map(s => ({
			key:a.identity+'/'+s.mac, ap:a, tags:[clientBandName(s), s.weak ? 'weak' : '',s.movement?'moved':'',candidate(a,s)?'candidate':''], search:[s.name || hostname(s),s.mac,s.ip,s.ipv6,s.ssid,hintedNetwork(a,s)?.ssid,a.identity,a.name,a.source_ip],
			cells:group=>{
				const metrics=freshMetrics(a,s), link=metrics?.rate_mbps, hint=hintedNetwork(a,s);
				return [withDetail(s.mac,s.name || hostname(s)),s.ip || s.ipv6 || null,
					withDetail(shortcut(a.name||a.identity,()=>{go('aps'); aps.find(a.identity);}),group),
					radioSample(s) ? (hint ? withDetail(hint.ssid,_('Inferred WLAN')) : _('Signal only')) :
					withDetail(openNetwork && s.ssid ? shortcut(s.ssid,()=>openNetwork(s.ssid)) : s.ssid,
						s.vlan == null || s.vlan===0 || s.vlan==='0' ? null : 'VLAN '+s.vlan),
					clientBand(a,s),withDetail(clientSignal(s),link == null ? null : link+' Mbps'),
					clientRates(metrics),button(_('Details'),()=>clientDetails(data,a,s))];
			}
		}))),{inlineGroup:true});
	return {log, reviews, aps, ports, groups, roaming:roaming(admin,log), clients:{node:E('div',{},[clients.node,blocks]), update(data) {
		sampleRates(data);
		updateHints(data);
		clients.update(data);
		const rows = data.temporary_blocks || [];
		blocks.hidden = !rows.length;
		preserve(blocks,()=>dom.content(blocks, rows.length ? [
			E('h3',{},[text(_('Temporary blocks'))]),
			table(['MAC',_('Seconds remaining'),''],rows.map(b=>[b.mac,b.seconds,
				admin && !data.discovery_only ? blockAction(b.mac,true) : null]),_('Temporary blocks'),rows.map(b=>b.mac))
		] : []));
	}}};
}

// A deterministic, local planning aid. No AP requests are issued by this view.
function planner(openRadio) {
	const result = E('div'), availability = E('p', {role:'status'}), participation = E('div');
	const defaults = [[1,6,11],[36,44,149,157]];
	let shared = false, radios = [], error, signature;
	const calculate = button(_('Calculate preview'), preview, 'cbi-button-action');
	const strategies = [
		[_('Stagger channels'), _('Place busy radios first. Break ties using recent load if all selected channels have reports, then prefer the configured channel.')],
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
				invalid ? reason : _('Selected')+' '+choices.join(', ')));
		});
		calculate.disabled = !!reason;
		dom.content(availability, text(reason));
	}
	function preview() {
		if (calculate.disabled) return;
		const suggestions = policy.suggest(radios, groups.map(selected));
		const power = policy.powerPlan(radios, suggestions);
		const busy = radios.filter(r=>r.limit>0 && r.clients*4>=r.limit*3)
			.map(r=>r.name+' ('+policy.bands[r.index]+', '+r.clients+' / '+r.limit+')');
		const rows = radios.map((r,i) => [r.name, policy.bands[r.index], r.limit ? r.clients+' / '+r.limit : r.clients, r.channel,
			r.measured && r.measured!==Number(r.channel) ? E('strong',{},[text(r.measured+' ('+_('Different')+')')]) : r.measured,
			r.load,
			Number(r.channel) === suggestions[i] ? suggestions[i] :
				E('strong',{},[text(suggestions[i]+' ('+_('Changed')+')')]),
			power[i] == null ? '—' : r.power+' → '+power[i],
			openRadio ? button(_('Radio overrides'),()=>openRadio(r.id)) : null]);
		dom.content(result, [E('p', {}, [text(_('Preview only. No settings have changed.'))]),
			...(busy.length ? [E('p',{class:'cbi-section-descr'},[
				text(_('At least 75% of the configured client limit')),E('br'),text(busy.join(', ')),
				E('br'),text(_('Check nearby AP coverage and channel load before moving clients.'))
			])] : []),
			table([_('Access point'),_('Band'),_('Clients / limit'),_('Configured'),_('Reported channel'),_('Load (%)'),_('Suggested'),_('TX level trial'),''],rows,_('Suggested channels')),
			E('p',{class:'cbi-section-descr'},[text(_('On busy shared channels, try one level less on one AP with strong client signals. Check coverage before keeping the change. A dash means no trial is suggested.'))])]);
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
			...(radios.length ? [E('p', {}, [withDetail(_('Participating'),[...new Set(radios.map(r=>r.name))].join(', '))])] : []),
			...(next.excluded.length ? [E('div', {}, [text(_('Excluded')),lines(next.excluded)])] : [])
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
const limits = {power:[_('TX power level'),1,10], radio_max_sta:[_('Client limit'),1,128], beacon_intv:[_('Beacon interval'),50,1000],
	dtim_period:[_('DTIM period'),1,255], rssi_weak_kick_val:[_('Removal threshold (dBm)'),-95,0],
	rssi_weak_restrict_val:[_('Admission threshold (dBm)'),-95,0]};
// Index by AP wireless document code when formatting a controller preview.
const modeNames = ['b','g','bg','n','bgn','a','n','an','anac','bgnax','anacax'];
const widthNames = ['auto','20','40','80','160'];
function supports160(ap) {
	const radios=ap?.capabilities?.radios?.filter(r=>r.band_ghz==='5');
	return ap?.connected && ap.capabilities?.source==='join' && radios?.length===1 && radios[0].mhz160===true;
}
const modeChoices = band => band==='1' ? modeNames.slice(0,5).concat('bgnax') :
	band==='2' ? modeNames.slice(5,9).concat('anacax') : [];
const radioFields = {channel:_('Channel'),mode:_('Wireless mode'),width:_('Channel width'), radio_max_sta:_('Client limit'), ...switches,
	...Object.fromEntries(Object.entries(limits).map(([key,[title]])=>[key,title]))};
const mac = /^(?:[0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const bytes = v => new TextEncoder().encode(v || '').length;
const inRange = (v,min,max) => /^-?\d+$/.test(v) && Number(v)>=min && Number(v)<=max;
function radioLabel(key,value) {
	if (key==='mode') return '802.11'+(value.match(/ac|ax|[abgn]/g)||[value]).join('/');
	if (key==='width') return value==='auto' ? _('Automatic') : value+' MHz';
	return switches[key] ? (['1','on'].includes(value)?_('On'):_('Off')) : value;
}
function describeRadio(r) {
	if (r.bandwidth!=null) r={...r,mode:modeNames[r.mode],width:r.bandwidth==='5'?'160':widthNames[r.bandwidth]};
	return Object.entries(radioFields).filter(([key])=>r[key])
		.map(([key,label])=>label+' '+radioLabel(key,r[key])).join(', ');
}

function clientChoices(data) {
	// Snapshot the Clients tab when the form opens. Polling must not reset a draft.
	const clients = new Map();
	for (const ap of data.devices) for (const s of ap.stations) {
		if (typeof s.mac!=='string' || !s.mac || admissionError(s.mac)) continue;
		const address = s.mac.toLowerCase();
		const active = ap.connected && s.evidence!=='left';
		if (!clients.has(address) || active) clients.set(address,s);
	}
	return Object.fromEntries([...clients].map(([address,s])=>{
		const details = [s.name,s.ip || s.ipv6].filter(Boolean).join(', ');
		return [address,details ? address+' ('+details+')' : address];
	}));
}

function admissionError(value) {
	const entries=policy.list(value).filter(Boolean).map(v=>v.toLowerCase());
	return entries.length<=256 && new Set(entries).size===entries.length &&
		entries.every(v=>mac.test(v) && /[1-9a-f]/.test(v) && !(parseInt(v.slice(0,2),16)&1))
		? null : _('Enter up to 256 distinct unicast MAC addresses.');
}

function networkError(w, allocation) {
	if (w.schedule) {
		const parts=/^([1-7]{1,7})@((?:[01]\d|2[0-3]):[0-5]\d)-((?:[01]\d|2[0-3]):[0-5]\d)$/.exec(w.schedule);
		if (!parts || new Set(parts[1]).size!==parts[1].length || parts[2]===parts[3])
			return ['schedule',_('Enter distinct weekdays and two different UTC times.')];
	}
	for (const k of ['allow_mac','deny_mac']) {
		const problem=admissionError(w[k]);
		if (problem) return [k,problem];
	}
	if (!bytes(w.ssid) || bytes(w.ssid)>32) return ['ssid',_('SSID must contain 1–32 bytes.')];
	if ((w.enabled !== '0' || w.key) && (bytes(w.key)<8 || bytes(w.key)>63)) return ['key',_('Use 8–63 bytes.')];
	if (!/^[\w-]{1,32}$/.test(w.profile)) return ['profile',_('Use 1–32 letters, digits, underscores or hyphens.')];
	if (policy.targets(w).some(id=>!mac.test(id))) return ['aps',_('Invalid AP address')];
	if (!policy.slotBand(w.slot) || allocation.error) return ['slot',allocation.error || _('Choose a band to repair this assignment.')];
	if (w.auth==='sae-mixed' && (w.cipher !== 'aes' && w.cipher || allocation.matched.some(policy.legacy)))
		return ['auth',_('WPA3 mixed mode requires AES and modern APs.')];
	if (!policy.vlanId(w.vlan??'0',true)) return ['vlan',_('Use 0–4094.')];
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
	const shared = r.ap && radios.find(o=>!o.ap && o.radio===r.radio && o['.name']!==r['.name']);
	const mode = r.mode || shared?.mode || (r.radio==='1'?'bgnax':'anacax');
	const width = r.width || shared?.width || 'auto';
	if (!modeChoices(r.radio).includes(mode)) return ['mode',_('Check wireless mode and band.')];
	if (width==='160' && (!r.ap || Number(r.channel||shared?.channel||36)>=149))
		return ['width',widthHelp];
	if (!widthNames.includes(width) || (!mode.includes('n') && width!=='20') || (Number(width)>20 &&
		((Number(width)>=80 && !mode.includes('ac')) || Number(r.channel||shared?.channel)===165)))
		return ['width',_('Check channel width, wireless mode and channel, including inherited values.')];
	for (const [key,[title,min,max]] of Object.entries(limits))
		if (r[key] && !inRange(r[key],min,max)) return [key,title+' ('+min+' … '+max+')'];
	if (!describeRadio(r)) return ['channel',_('Choose at least one setting to override.')];
}

// A modal edits a private copy. Only the page footer writes UCI.
function closeDialog(root) {
	const secret = root.querySelector('.cbi-input-password');
	if (secret) secret.value='';
	root.hidden=true;
	ui.hideModal();
}

function dialog(scope, title, submit) {
	const root = E('div',{class:'pipit-dialog'}), alert = E('div',{role:'alert'});
	const groups = new Map();
	const controls = {};
	let tabs;
	function group(title) {
		title = title || _('General settings');
		if (!groups.has(title)) groups.set(title,E('div'));
		return groups.get(title);
	}
	function field(key,label,input,help,category) {
		controls[key] = input;
		const row = formRow(key,label,input,help);
		group(category).append(row);
		return input;
	}
	function fail([key,message,duplicate]) {
		const el = controls[key];
		const index = Array.from(groups.values()).findIndex(pane=>pane.contains(el));
		if (index>=0) tabs.activate?.(String(index));
		dom.content(alert,[text(message),...(duplicate?[button(_('Edit existing override'),()=>submit(duplicate))]:[])]);
		el.setAttribute('aria-invalid','true');
		const widget = widgets.get(el)?.widget;
		if (widget?.setInvalid) widget.setInvalid(message);
		else el.classList.add('cbi-input-invalid');
		const focus = el.hasAttribute('tabindex') ? el : el.querySelector('.cbi-dropdown') ||
			el.querySelector('input:not(:disabled):not([type=hidden]),select,button');
		(focus || (el.getAttribute?.('role')==='radiogroup' ? controls.scope : el)).focus();
	}
	function show(summary, refresh, problem) {
		tabs = dialogTabs(scope,title,Array.from(groups,([label,node],i)=>[String(i),label,node]));
		root.append(tabs,summary,alert,E('div',{class:'right pipit-toolbar'},[
			cancelButton(_('Dismiss'),()=>closeDialog(root)),button(_('Save'),()=>submit(), 'cbi-button-positive important')
		]));
		root.oninput = root.onchange = () => {
			dom.content(alert,[]);
			for (const el of Object.values(controls)) {
				el.removeAttribute('aria-invalid');
				if (!widgets.get(el)?.widget?.setInvalid) el.classList.remove('cbi-input-invalid');
			}
			refresh();
		};
		ui.showModal(title,[root],'cbi-modal');
		refresh();
		if (problem) fail(problem);
	}
	return {root,group,field,show,fail,resume() { ui.showModal(title,[root],'cbi-modal'); root.onchange(); }};
}

function editors(getStatus,goWireless,getVlanHints,edited) {
	let known = [], networks, radios, serial = 0, filter = '', updateDialog;
	const networkList = E('div'), radioList = E('div');
	const search = E('input',{type:'search',placeholder:_('Find a network'), 'aria-label':_('Find a network'),value:''});
	const networkHints = searchHints(search,'wireless');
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
		return ap ? [policy.name(ap),secondaryModel(ap),duplicate ? id.slice(-8) : ''].filter(Boolean).join(', ') +
			' ('+(getStatus().error?_('Unavailable'):state(ap))+')' : id+' ('+_('Unavailable')+')';
	};
	function targetLabel(id, ap=find(id)) {
		if (!ap) return id+' ('+_('Unavailable')+')';
		return [ap.name,secondaryModel(ap),ap.source_ip,id].filter(Boolean).join(', ') +
			' ('+(getStatus().error?_('Unavailable'):state(ap))+')';
	}
	const apHelp = _('Select an AP or enter its MAC or unique IP address and press Enter. Assignments use the MAC address.');
	function picker(ids, single, refresh) {
		const selected = new Set(ids.map(id=>id.toLowerCase()));
		const options = E('div',{class:'pipit-picker'});
		const query = E('input',{type:'search',value:'',placeholder:_('Name, MAC, IP or model'),'aria-label':_('Search access points')});
		const add = button(_('Select AP'),()=>{
			if (add.disabled) return;
			if (single) selected.clear();
			selected.add(candidate);
			query.value='';
			update();
			query.oninput();
			refresh();
		},'cbi-button-add');
		let candidate, previous;
		query.onkeydown = ev=>{
			if (ev.key==='Enter' && !ev.isComposing && !add.disabled) {
				ev.preventDefault();
				add.click();
			}
		};
		function update() {
			const byId = new Map(adopted().map(a=>[a.identity.toLowerCase(),a]));
			const keys = [...new Set([...byId.keys(),...selected])];
			const signature = JSON.stringify(keys.map(id=>[id,targetLabel(id,byId.get(id)),selected.has(id)]));
			if (signature === previous) {
				// Pending APs can introduce an address conflict without changing
				// the list of assignable identities.
				query.oninput();
				return;
			}
			previous = signature;
			const position = options.scrollTop, active = document.activeElement;
			const nodes = keys.map(id => {
				const el = E('input',{type:single?'radio':'checkbox',name:'pipit-target',value:id,
					change:() => {
						if (single) selected.clear();
						if (el.checked) selected.add(id); else selected.delete(id);
						query.oninput();
						refresh();
					}});
				el.checked = selected.has(id);
				const ap=byId.get(id);
				return E('label',{},[el,deviceIcon(ap),E('span',{},[text(targetLabel(id,ap))])]);
			});
			const empty = E('div',{class:'description'});
			dom.content(options,[...nodes,empty]);
			query.oninput = () => {
				const needle = query.value.trim().toLowerCase();
				nodes.forEach((n,i)=>{
					const ap = byId.get(keys[i]);
					n.hidden = !n.textContent.toLowerCase().includes(needle) &&
						!(ap && [ap.model,modelLabel(ap)].some(m=>m?.toLowerCase().includes(needle)));
				});
				// Only a unique reported IP may resolve to an AP. Persist its MAC.
				const status = getStatus();
				const matches = needle && !status.error ? status.devices.filter(ap=>ap.source_ip===needle) : [];
				const unique = matches.length===1 && matches[0].status==='adopted' ?
					matches[0].identity.toLowerCase() : null;
				candidate = mac.test(needle) && !admissionError(needle) ? needle :
					unique;
				add.disabled = add.hidden = !candidate || selected.has(candidate);
				empty.hidden = nodes.some(n=>!n.hidden) || !add.hidden;
				dom.content(empty,text(needle?_('No matching entries'):_('No access points available')));
			};
			query.oninput();
			options.scrollTop = position;
			if (active && options !== active && active.name==='pipit-target')
				nodes.find(n=>n.firstChild.value===active.value)?.firstChild.focus();
		}
		update();
		return {node:E('div',{},[E('div',{class:'pipit-toolbar'},[query,add]),options]),update,values:()=>[...selected]};
	}
	function save(root, rows, original, value) {
		edited();
		if (original) Object.assign(original,value);
		else rows.push({...value,'.name':'draft-'+(++serial)});
		closeDialog(root);
		draw();
	}
	function actions(rows,row,edit) {
		return [button(_('Edit'),()=>edit(row),'cbi-button-edit'),button(_('Remove'),()=>{
			confirmAction(_('Remove'),rows===radios ? _('Remove this override and restore inherited settings?') : _('Remove this network?'),()=>{
				const index = rows.indexOf(row);
				if (index>=0) { rows.splice(index,1); edited(); }
				ui.hideModal();
				draw();
			});
		},'cbi-button-remove')];
	}
	function allocation(w,radio) {
		return policy.networkSlots(networks,w,radio,known);
	}
	function networkProblem(w) {
		if (w.slot_5g && (policy.slotBand(w.slot)!=='1' || policy.slotBand(w.slot_5g)!=='2'))
			return ['slot',_('Choose a band to repair this assignment.')];
		return networkError(w,allocation(w,w.slot_5g?'both':policy.slotBand(w.slot)||'1'));
	}
	function drawNetworks() {
		networkHints.update(networks.map(w=>w.ssid));
		search.hidden = !networks.length;
		if (search.hidden) search.value='';
		const visible = networks.filter(w=>(w.ssid||'').toLowerCase().includes(search.value.toLowerCase()));
		const rows = visible.map(w=>{
			const ids = policy.targets(w), problem = networkProblem(w);
			const first = find(ids[0]);
			const short = first?.name && known.filter(a=>a.name===first.name).length===1 ? first.name : ids.length ? label(ids[0]) : '';
			const scope = ids.length ? short+(ids.length>1?' + '+(ids.length-1)+' '+_('more'):'') : _('All APs in this profile');
			return [E('div',{},[text(w.ssid),...(problem?[E('p',{class:'alert-message warning'},[text(problem[1])])]:[])]),
				w.slot_5g ? policy.bands.join(' / ') : band(w.slot)==='–'?w.slot:band(w.slot),w.profile==='default' ? (ids.length?scope:_('All APs')) : withDetail(scope,w.profile),
				authModes.find(([key])=>key===(w.auth||'wpa2'))?.[1] || w.auth,
				w.enabled==='0'?_('No'):w.schedule?w.schedule+' UTC':_('Yes'), actions(networks,w,editNetwork)];
		});
		dom.content(networkList,rows.length ? table([_('Network name (SSID)'),_('Band'),_('Applies to'),_('Security'),_('Enabled'),''],rows,kindLabels.wlan,visible.map(w=>w['.name'])) :
			E('p',{class:'pipit-empty'},[text(networks.length?_('No matching entries'):_('Create a Wi-Fi network and choose which access points broadcast it.'))]));
	}
	function drawRadios() {
		const visible = radios.filter(r=>!filter || !r.ap || r.ap.toLowerCase()===filter.toLowerCase());
		const rows = visible.map(r=>[
			r.ap?label(r.ap):_('All APs'),policy.bands[r.radio-1],
			withDetail(describeRadio(r) || _('Inherit'),radioError(r,radios,find(r.ap))?.[1]),actions(radios,r,editRadio)]);
		dom.content(radioList,[
			...(filter ? [button(label(filter)+' ×',()=>{ filter=''; drawRadios(); })] : []),
			rows.length ? table([_('Access point'),_('Band'),_('Changed settings'),''],rows,kindLabels.radio,visible.map(r=>r['.name'])) :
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
		const d = dialog('network-editor',original?_('Edit wireless network'):_('Add wireless network'),()=>{
			const draft = read();
			if (scope.value==='some' && !draft.aps.length) return d.fail(['aps',_('Select at least one AP.')]);
			if (!radio) return d.fail(['slot',_('Choose a band.')]);
			const check = allocation(draft,radio);
			if (check.error) return d.fail(['slot',check.error]);
			draft.slot = check.slot;
			draft.slot_5g = check.slot_5g;
			if (vlan.pending()) return d.fail(['vlan',_('Press Enter to confirm the VLAN ID.')]);
			const issue = networkError(draft,check);
			if (issue) return d.fail(issue);
			save(d.root,networks,original,draft);
		});
		const input = (key,def='')=>textInput(w[key]??def);
		const flag = (key,def='0')=>widgetInput(new ui.Checkbox(w[key]??def));
		const ssid = d.field('ssid',_('Network name (SSID)'),input('ssid'));
		const enabled = d.field('enabled',_('Enabled'),flag('enabled','1'));
		const auth = d.field('auth',_('Security'),select(authModes,w.auth||'wpa2'),null,_('Security'));
		const secret = d.field('key',_('Passphrase'),textInput('',{password:true}),
			w.key?_('Leave blank to keep the existing passphrase.'):_('Use 8–63 bytes.'),_('Security'));
		secret.setAttribute('autocomplete','new-password');
		let radio = original ? (w.slot_5g ? 'both' : policy.slotBand(w.slot)) : copy ? copy.radio : '1';
		const choices = [...policy.bands,_('Both bands')].map((title,i)=>{
			const el = E('input',{type:'radio',name:'pipit-band',value:i===2?'both':String(i+1),change:()=>{ radio=el.value; refresh(); }});
			el.checked = el.value===radio;
			const reason = E('small');
			return {el,reason,node:E('label',{},[el,text(' '+title),reason])};
		});
		const bands = E('div',{role:'radiogroup',class:'pipit-strategies'},choices.map(c=>c.node));
		d.field('slot',_('Band'),bands,
			original && !radio ? _('Choose a band to repair this assignment.')+' ('+w.slot+')' : '');
		const profile = d.field('profile',_('Profile'),input('profile','default'),
			_('A profile groups wireless networks. Every AP uses the default profile. Assign additional profiles under Access points.'));
		const profiles = new Set(['default',...(getStatus().profiles||[]),...networks.map(n=>n.profile).filter(Boolean)]);
		profile.setAttribute('list','pipit-profiles');
		d.root.append(E('datalist',{id:'pipit-profiles'},Array.from(profiles,name=>E('option',{value:name}))));
		const scope = d.field('scope',_('Applies to'),select([['all',_('All APs in this profile')],['some',_('Selected APs')]],policy.targets(w).length?'some':'all'));
		const pickerUI = picker(policy.targets(w),false,refresh);
		d.field('aps',_('Selected APs'),pickerUI.node,apHelp);
		const more = (k,title,node,help)=>d.field(k,title,node,help,_('Advanced settings'));
		const vlan = vlanSelector(w.vlan,getVlanHints(),{untagged:true,onchange:()=>d.root.onchange()});
		more('vlan','VLAN',vlan.node,_('Choose a VLAN or enter an ID and press Enter. Check that the AP uplink carries the VLAN.'));
		const max = more('max_sta',_('SSID client limit'),input('max_sta','0'),_('Use 0 for the device default. Legacy supports up to 16 clients.'));
		const hidden = more('hidden',_('Hidden'),flag('hidden'),_('Stop broadcasting the network name (SSID). To connect, enter the exact name manually.'));
		const isolate = more('isolate',_('Client isolation'),flag('isolate'),_('Experimental AP setting. Verify isolation before relying on it.'));
		const cipher = d.field('cipher',_('Cipher'),select(['aes','auto','tkip'].map(k=>[k,k.toUpperCase()]),w.cipher||'aes'),null,_('Security'));
		const rekey = d.field('rekey',_('Group key interval (seconds)'),input('rekey','86400'),_('0 disables rotation. Otherwise use at least 30 seconds.'),_('Security'));
		const scheduleGroup=_('Availability and admission');
		const parts=(w.schedule||'1234567@08:00-18:00').split(/[@-]/);
		const schedule=d.field('schedule',_('Weekly schedule (UTC)'),widgetInput(new ui.Checkbox(w.schedule?'1':'0')),
			_('Overnight windows begin on the selected days. Turning off the schedule allows continuous service.'),scheduleGroup);
		const weekdays=[_('Monday'),_('Tuesday'),_('Wednesday'),_('Thursday'),_('Friday'),_('Saturday'),_('Sunday')];
		const days=weekdays.map((name,i)=>widgetInput(new ui.Checkbox(parts[0].includes(String(i+1))?'1':'0')));
		const week=d.field('days',_('Start days'),E('div',{class:'pipit-options'},days.map((input,i)=>
			E('div',{class:'pipit-choice'},[widgets.get(input).node,E('label',{for:input.id},[text(weekdays[i])])]))),null,scheduleGroup);
		const clock=(key,title,value)=>d.field(key,title,E('input',{type:'time',class:'cbi-input-text',step:60,value:value||''}),null,scheduleGroup);
		const start=clock('start',_('Start (UTC)'),parts[1]);
		const stop=clock('stop',_('End (UTC)'),parts[2]);
		function windowValue() {
			const selected=days.map((input,i)=>input.checked?String(i+1):'').join('');
			return schedule.checked?selected+'@'+start.value+'-'+stop.value:'';
		}
		const clients = clientChoices(getStatus());
		const choicesByMac = Object.keys(clients).length ? clients : null;
		function acl(key,label,help) {
			const values = policy.list(w[key]).map(v=>v.toLowerCase());
			const list = new ui.DynamicList(values,choicesByMac,{id:'pipit-'+key});
			const node = d.field(key,label,list.render(),help,scheduleGroup);
			node.addEventListener('cbi-dynlist-change',()=>d.root.onchange());
			return list;
		}
		const allow=acl('allow_mac',_('Allow only these clients'),_('Choose clients or enter MAC addresses. Leave empty for no additional restriction. Controller rules still apply.'));
		const deny=acl('deny_mac',_('Decline new associations'),_('Choose clients or enter MAC addresses. Declines take priority. Existing connections stay active.'));
		// Keep accepting pasted lists as well as individual LuCI selections.
		const addresses=list=>list.getValue().flatMap(v=>v.toLowerCase().split(/[,\s]+/)).filter(Boolean);
		const summary = E('div',{class:'cbi-value-description',role:'status'});
		function read() {
			return {...w,schedule:windowValue(),allow_mac:addresses(allow),deny_mac:addresses(deny),ssid:ssid.value,enabled:enabled.checked?'1':'0',auth:auth.value,key:secret.value||w.key||'',
				aps:scope.value==='all'?[]:pickerUI.values(),profile:profile.value,vlan:vlan.getValue(),max_sta:max.value,
				hidden:hidden.checked?'1':'0',isolate:isolate.checked?'1':'0',cipher:cipher.value,rekey:rekey.value};
		}
		function refresh() {
			const draft = read();
			for (const field of [week,start,stop]) field.parentNode.parentNode.hidden=!schedule.checked;
			pickerUI.node.parentNode.parentNode.hidden = scope.value==='all';
			choices.forEach(({el,reason})=>{
				const check = allocation(draft,el.value);
				el.disabled = !!check.error;
				dom.content(reason,text(check.error || (check.uncertain?_('Device limit unverified'):'')));
			});
			const outside = draft.aps.filter(id=>find(id) && !policy.applies(draft,find(id)));
			const hints = [];
			if (separate) separate.hidden = radio==='both';
			if (radio==='both') hints.push(_('One SSID and passphrase for both bands. Changes apply to both.'));
			else if (w.slot_5g) hints.push(_('Saving removes this network from the other band.'));
			if (outside.length) hints.push(_('Selected APs must also belong to this profile.')+' '+outside.map(label).join(', '));
			for (const a of known.filter(ap=>policy.applies(draft,ap)))
				for (const b of (radio==='both'?['1','2']:[radio])) {
					if (!b) continue;
					for (const issue of policy.serviceWarnings(a,draft,b))
						hints.push(policy.name(a)+' ('+policy.bands[Number(b)-1]+') '+issue);
				}
			summary.hidden = !hints.length;
			dom.content(summary,lines(hints));
		}
		const separate = original && radio && !w.slot_5g && button(_('Add on other band'),()=>{
			confirmAction(_('Add on other band'),_('Start a separate network from the saved entry? Dialog edits will be discarded.'),()=>{
				const {['.name']:id,slot,...other} = original;
				closeDialog(d.root);
				editNetwork(null,null,{value:other,radio:policy.slotBand(slot)==='1'?'2':'1'});
			},()=>{ watch(d,pickerUI,refresh); d.resume(); });
		});
		if (separate) bands.parentNode.append(separate);
		watch(d,pickerUI,refresh);
		d.show(summary,refresh,problem);
	}
	function editRadio(original, problem) {
		const r = original || {};
		const d = dialog('radio-editor',original?_('Edit radio override'):_('Add radio override'),duplicate=>{
			if (duplicate) return editRadio(duplicate);
			const draft = read(), issue = radioError(draft,radios,find(draft.ap));
			if (draft.width==='160' && !supports160(find(draft.ap)) &&
				(r.width!=='160' || r.ap!==draft.ap)) return d.fail(['width',widthHelp]);
			if (issue) return d.fail(issue);
			save(d.root,radios,original,draft);
		});
		const target = r.ap || (!original && filter);
		const scope = d.field('ap',_('Applies to'),select([['',_('Choose a target')],['one',_('One access point')],['all',_('All APs')]],
			target?'one':original?'all':''),
			_('AP-specific values take priority over shared values. Unchanged fields inherit their settings.'));
		const pickerUI = picker(target?[target]:[],true,refresh);
		d.field('target',_('Access point'),pickerUI.node,apHelp);
		const radio = d.field('radio',_('Band'),select([['',_('Choose a band.')],['1','2.4 GHz'],['2','5 GHz']],r.radio||''));
		const fields = {};
		fields.channel = d.field('channel',_('Channel'),select([['',_('Inherit')]],''),
			_('Experimental. Verify device support and local channel rules.'));
		const summary = E('div',{class:'pipit-rule-summary',role:'status'});
		// Keep each weak-client switch next to its threshold.
		const weak = Object.keys(switches).filter(k=>k.startsWith('rssi_weak_'));
		const order = Object.keys(radioFields).filter(k=>!k.startsWith('rssi_weak_'))
			.concat(weak.flatMap(k=>[k,k+'_val']));
		const weakTitle = _('Weak signal controls');
		for (const k of order) {
			if (k==='channel') continue;
			const isWeak = k.startsWith('rssi_weak_');
			const category = k==='radio_max_sta' ? null : isWeak ? weakTitle : _('Advanced settings');
			if (k===weak[0])
				d.group(weakTitle).append(E('p',{class:'description',id:'pipit-weak-help'},[
					text(_('Thresholds apply only when their control is on. These settings can disconnect clients or prevent them from joining.'))
				]));
			if (k==='mode' || k==='width') {
				fields[k] = d.field(k,radioFields[k],select([['',_('Inherit')]],''));
				continue;
			}
			fields[k] = d.field(k,radioFields[k],switches[k] ?
				select([['',_('Inherit')],['1',_('On')],['0',_('Off')]],r[k]||'') :
				textInput(r[k]||'',{placeholder:_('Inherit')}),k==='power' ? _('Relative level from 1 to 10. The AP determines the actual power.') :
				limits[k] ? limits[k].slice(1).join(' … ') : '',category);
			if (isWeak) fields[k].setAttribute('aria-describedby',
				['pipit-weak-help',fields[k].getAttribute('aria-describedby')].filter(Boolean).join(' '));
		}
		let lastBand;
		const choices = {[r.radio]:r};
		function read() {
			return {...r,ap:scope.value==='all'?'':scope.value==='one'?pickerUI.values()[0]:undefined,radio:radio.value,
				...Object.fromEntries(Object.entries(fields).map(([k,el])=>[k,el.value]))};
		}
		function refresh() {
			pickerUI.node.parentNode.parentNode.hidden = scope.value!=='one';
			if (radio.value!==lastBand) {
				if (lastBand) choices[lastBand] = read();
				lastBand = radio.value;
				const pools = {channel:(policy.channels[lastBand-1]||[]).map(String),
					mode:modeChoices(lastBand),width:widthNames.slice(0,lastBand==='1'?3:5)};
				for (const [key,pool] of Object.entries(pools)) {
					const selected = choices[lastBand]?.[key]||'';
					if (selected && !pool.includes(selected)) pool.push(selected);
					dom.content(fields[key],['',...pool].map(v=>E('option',{value:v},[text(v?radioLabel(key,v):_('Inherit'))])));
					fields[key].value = selected;
					fields[key].disabled = !lastBand;
				}
			}
			const draft = read(), ap = find(draft.ap);
			for (const option of fields.width.children)
				if (option.value==='160') option.disabled = !supports160(ap);
			for (const option of radio.children)
				option.disabled = !!(option.value && ap && policy.legacy(ap));
			const shared = draft.ap && radios.find(o=>o!==original && !o.ap && o.radio===lastBand);
			const defaults = {channel:lastBand==='1'?'1':'36',radio_max_sta:'128',width:'auto',
				mode:lastBand==='1'?'bgnax':'anacax',power:lastBand==='1'?'10':'9'};
			const base = key => radioLabel(key,shared?.[key]||defaults[key])+' ('+(shared?.[key]?_('All APs'):_('Template'))+')';
			// Show inheritance on the fields it affects, even when another value is selected.
			const ready = draft.ap!=null && !!lastBand;
			const inherit = key => ready ? _('Inherit')+' '+base(key) : _('Inherit');
			for (const key of ['channel','mode','width'])
				if (fields[key].firstChild) dom.content(fields[key].firstChild,text(inherit(key)));
			fields.power.placeholder = inherit('power');
			fields.radio_max_sta.placeholder = inherit('radio_max_sta');
			const changes = describeRadio(draft);
			const warning = draft.width==='160' && !supports160(ap) ? widthHelp : draft.ap==='' ? _('Includes future APs. Only modern drivers apply overrides.') :
				ap && (policy.legacy(ap) || ap.driver==='probe') ? _('Driver does not apply radio overrides') : '';
			const target = draft.ap ? (ap ? policy.name(ap) : draft.ap) : _('All APs');
			const preview = ready && changes ? withDetail(target+' ('+policy.bands[lastBand-1]+')',changes) : null;
			summary.hidden = !warning && !preview;
			dom.content(summary,[
				...(warning ? [E('div',{class:'cbi-value-description'},[text(warning)])] : []),
				...(preview ? [E('div',{class:'cbi-value'},[
					E('div',{class:'cbi-value-title'},[text(_('Override preview'))]),
					E('div',{class:'cbi-value-field'},[preview])
				])] : [])
			]);
		}
		watch(d,pickerUI,refresh);
		d.show(summary,refresh,problem);
	}
	// Stage only explicit UCI assignments. Adoption and global profiles
	// belong to the daemon and must already match before staging.
	let transfer;
	function compatible(from,to) {
		const a=find(from), b=find(to);
		return !getStatus().error && a && b && a!==b && a.connected===false &&
			(!a.capabilities?.hardware || a.capabilities.hardware===a.hardware) &&
			!b.remaining && !b.provision_failure &&
			a.model && a.model===b.model && a.hardware && a.hardware===b.hardware &&
			(!a.capabilities?.model_id || !b.capabilities?.model_id || a.capabilities.model_id===b.capabilities.model_id) &&
			(!b.capabilities?.hardware || b.capabilities.hardware===b.hardware) &&
			(b.driver==='probe' || a.driver===b.driver) && same(a.profiles,b.profiles);
	}
	function pairSnapshot(from,to) {
		return JSON.stringify([from,to].map(id=>{
			const a=find(id);
			return a && [a.model,a.hardware,a.driver,a.profiles,a.capabilities?.model_id,
				a.capabilities?.radios,a.session];
		}));
	}
	function moveAssignments(from) {
		const bound=id=>networks.filter(w=>policy.targets(w).includes(id));
		const overrides=id=>radios.filter(r=>r.ap?.toLowerCase()===id);
		const available=id=>compatible(from,id) && !bound(id).length && !overrides(id).length &&
			!overrides(from).some(r=>r.width==='160' && !supports160(find(id)));
		const choices=known.map(a=>a.identity).filter(available);
		const affected=bound(from), rules=overrides(from);
		const pairs=new Map(choices.map(to=>[to,pairSnapshot(from,to)]));
		if (transfer || !choices.length || !(affected.length+rules.length))
			throw Error(_('Choose an offline source with assignments and a matching adopted AP without overrides or explicit assignments.'));
		const target=select([['',_('Choose an access point')],...choices.map(id=>[id,targetLabel(id)])],'');
		const stage=actionButton(_('Save'),()=>{
			const to=target.value;
			remember();
			if (!choices.includes(to) || !available(to) || pairs.get(to)!==pairSnapshot(from,to)) throw Error(_('Check the replacement AP and refresh the preview.'));
			for (const row of affected) row.aps=policy.targets(row).map(id=>id===from?to:id);
			for (const row of rules) row.ap=to;
			edited();
			transfer={from,to,snapshot:pairs.get(to)};
			filter='';
			search.value='';
			draw();
			ui.hideModal();
			goWireless();
		},'cbi-button-positive');
		ui.showModal(_('Move assignments'),[E('div',{class:'pipit-dialog'},[
			E('p',{},[text(targetLabel(from))]),
			formRow('replacement',_('Replacement AP'),target,
				_('Moves explicit network assignments and radio overrides in this draft. Names, profiles, adoption and shared settings stay unchanged.')),
			...(affected.length ? [table([_('Network name (SSID)'),_('Slot')],affected.map(w=>[w.ssid,[w.slot,w.slot_5g].filter(Boolean).join(', ')]))] : []),
			...(rules.length ? [table([_('Radio overrides'),_('Channel'),_('TX power level')],
				rules.map(r=>[policy.bands[Number(r.radio)-1],r.channel||_('Inherit'),r.power||_('Inherit')]))] : []),
			E('div',{class:'right pipit-toolbar'},[cancelButton(_('Dismiss')),stage])
		])],'cbi-modal');
	}
	function load(rows) {
		transfer=null;
		remember();
		networks = rows.filter(r=>r['.type']==='wlan').map(w=>({...w}));
		radios = rows.filter(r=>r['.type']==='radio').map(r=>({ap:'',...r}));
		draw();
	}
	function validate(navigate) {
		remember();
		if (transfer && (!compatible(transfer.from,transfer.to) ||
			pairSnapshot(transfer.from,transfer.to)!==transfer.snapshot))
			throw Error(_('The replacement pair changed. Reset the draft before retrying.'));
		for (const w of networks) {
			const issue = networkProblem(w);
			if (issue) { navigate('wireless'); editNetwork(w,issue); throw Error(issue[1]); }
		}
		for (const r of radios) {
			const issue = radioError(r,radios,find(r.ap));
			if (issue) { navigate('radio'); editRadio(r,issue); throw Error(issue[1]); }
		}
	}
	return {load,validate,moveAssignments,
		rows:()=>({wlan:networks,radio:radios}),
		update() { remember(); draw(); updateDialog?.(); },
		filter(id) { filter=id; drawRadios(); },
		findNetwork(ssid) { search.value=ssid; drawNetworks(); },
		wireless:E('div',{class:'cbi-section pipit-editor'},[
			E('h3',{},[text(kindLabels.wlan)]),search,networkHints.list,networkList,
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
	const readInterfaces = () => interfaces().then(r=>Array.isArray(r?.interface) ? r.interface.filter(i=>i?.interface) : []).catch(()=>[]);
	let resolved = await readInterfaces();
	const schedule = E('p');
	const device = E('input',{type:'text',class:'cbi-input-text',disabled:'disabled','aria-label':_('Bind device')});
	let vlanHints = {};
	let version = 0;
	const edited = ()=>{ ++version; };
	const options = [], lists = editors(getStatus,()=>go('wireless'),()=>vlanHints,edited);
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
	field(form.Flag,'ipv6',_('Listen on IPv6'),'0',null,
		_('Also accept IPv6 unicast on the selected device. IPv4 is still required. Changing this restarts the controller.'));
	const dtls = field(form.ListValue,'dtls_version',_('DTLS version'),'1.0',null,
		_('DTLS 1.0 is the default for older access points. Select DTLS 1.2 for newer hardware. Changing this restarts the controller.'));
	dtls.value('1.0',_('DTLS 1.0'));
	dtls.value('1.2',_('DTLS 1.2'));
	const network = field(form.ListValue,'network',_('OpenWrt network'),null,null,
		_('Choose the logical interface for wired APs under Network → Interfaces, such as lan. Pipit follows its device and IPv4 address. Select “Use direct device” to enter a Linux device such as br-lan.'));
	network.optional = true;
	network.value('',_('Use direct device'));
	for (const entry of resolved) network.value(entry.interface,entry.interface);
	// Retain the manual UCI value while the network owns the binding.
	const direct = field(form.Value,'interface',_('Bind device'),'br-lan','maxlength(15)');
	direct.depends('network','');
	for (const name of new Set(resolved.flatMap(n=>[n.device,n.l3_device]).filter(Boolean)))
		direct.value(name,name);
	const bound = field(form.DummyValue,'_resolved_device',_('Bind device'));
	bound.depends('network',/.+/);
	bound.renderWidget = () => device;
	group='monitoring';
	field(form.Value,'grace',_('Departure grace (seconds)'),'15','range(0,600)');
	field(form.Value,'retention',_('Client retention (days)'),'7','range(1,365)');
	field(form.Flag,'persist_history',_('Save AP traffic history'),'0',null,
		_('Keep one hour of AP rates across restarts. Writes to storage hourly, on shutdown and when forgetting an AP. Leave off for RAM only.'));
	field(form.Flag,'monitor',_('Log weak signal events'),'0',null,_('Logging alone does not disconnect clients.'));
	for (const [k,title,v] of [['warn1','2.4 GHz','-65'],['warn2','5 GHz','-70']])
		field(form.Value,k,title+' '+_('warning (dBm)'),v,'range(-95,-60)').depends('monitor','1');
	const deny = field(form.DynamicList,'deny_mac',_('Decline new associations'),null,'macaddr',
		_('Experimental. Applies to single-link requests on all managed APs. Existing clients stay connected. Probe and multi-link requests are excluded.'));
	const allow = field(form.DynamicList,'allow_mac',_('Allow only these clients'),null,'macaddr',
		_('Leave empty to allow unlisted clients. Adding one address declines all other new single-link associations. Declines and temporary blocks take priority.'));
	for (const [address,label] of Object.entries(clientChoices(getStatus()))) {
		allow.value(address,label);
		deny.value(address,label);
	}
	allow.validate = deny.validate = (sid,value)=>admissionError(value)||true;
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
		device.value = info?.l3_device || info?.device || _('Unavailable');
		const t = value('reboot_time'), weekday = Number(value('day'));
		schedule.hidden = value('reboot')!=='1' || time.validate(null,t)!==true || !Number.isInteger(weekday);
		if (!schedule.hidden) {
			const date = new Date();
			date.setUTCDate(date.getUTCDate()+(weekday-date.getUTCDay()+7)%7);
			date.setUTCHours(...t.split(':').map(Number),0);
			if (date.getTime()<=Date.now()) date.setUTCDate(date.getUTCDate()+7);
			const names = status.devices.filter(a=>a.connected && a.status==='adopted' && a.driver!=='probe').map(policy.name);
			dom.content(schedule,[text(_('Next occurrence in browser time')+' '+date.toLocaleString()),E('br'),
				text(_('Online now')+' '+(status.error?_('Unavailable'):names.join(', ')||'0'))]);
		}
	}
	// Group the native option nodes inside the section, retaining data-field,
	// data-section-id and LuCI dependency tracking across redraws.
	s.renderOptions = async function(tab,sid) {
		// Keep an offline or missing network selected even if netifd omits it.
		const configured = uci.get('pipit',sid,'network');
		if (configured && !network.keylist.includes(configured)) network.value(configured,configured);
		const nodes = await this.renderChildren(tab,sid,false);
		const groups = {binding:[],monitoring:[],maintenance:[]};
		nodes.forEach((node,i)=>{
			const {key,group,title} = options[i];
			if (key==='deny_mac') groups[group].push(E('h4',{},[text(_('Client admission'))]));
			if (key==='monitor') groups[group].push(E('h4',{},[text(_('Weak signal'))]));
			node.querySelector('input[type="checkbox"]')?.setAttribute('aria-label',title);
			groups[group].push(node);
		});
		groups.maintenance.push(schedule);
		return E('div',{class:'pipit-controller'},Object.entries(serviceLabels).map(([key,title])=>
			E('section',{},[E('h3',{},[text(title)]),...groups[key]])));
	};
	const node = await m.render();
	if (m.readonly || !uci.get('pipit','main')) return null;
	// One optional read. Never delay editing or replace a widget in use.
	readConfig('network').then(config=>{ vlanHints=policy.vlanHints(config,resolved); }).catch(()=>{});
	function load() {
		edited();
		base = uci.sections('pipit');
		lists.load(base);
		stateInfo();
		renderStatus(getStatus());
	}
	load();
	const changed = ()=>{ edited(); stateInfo(); };
	node.addEventListener('change',changed);
	node.addEventListener('input',changed);
	function navigate(key) {
		go(key==='wireless' || key==='radio' ? key : 'controller');
	}
	function checkBase(config) {
		const fresh = Object.values(config).sort((a,b)=>a['.index']-b['.index']);
		if (!same(snapshot(fresh),snapshot(base)))
			throw Error(_('Pipit settings changed elsewhere. Reload before saving.'));
	}
	function sections() {
		const main = {...base.find(s=>s['.name']==='main')};
		for (const {key,o} of options)
			if (key!=='_resolved_device' && o.isActive('main')) main[key]=value(key);
		const rows = lists.rows();
		return [main,...Object.entries(rows).flatMap(([type,items])=>items.map(s=>({...s,'.type':type})))];
	}
	function defaults(rows) {
		return rows.map(row=>{
			if (row['.name']!=='main') return row;
			const main = {...row};
			for (const {key,o} of options)
				if (o.default!=null && main[key]==null) main[key] = o.default;
			return main;
		});
	}
	async function review(selection) {
		if (m.readonly || L.hasViewPermission()!==true) throw Error(_('You do not have permission for this action.'));
		const serial = version;
		const [config,data,staged] = await Promise.all([readConfig('pipit'),refresh(true),pendingConfig('pipit')]);
		checkBase(config);
		const changes = staged?.changes;
		const pending = Array.isArray(changes) ? changes : changes?.pipit ?? (changes && []);
		if (!Array.isArray(pending)) throw Error(_('Could not check pending Pipit changes.'));
		const scope = batch.context(data);
		if (!scope || !apGroups(data)) throw Error(reviewExpired());
		const draft = batch.project(selection,sections(),base,pending);
		const input = JSON.stringify(draft);
		if (bytes(input)>14336) throw Error(_('This draft is too large for batch review.'));
		const result = await batchCall(input);
		const rows = batch.inspect(data,selection,result);
		if (!rows) throw Error(_('Cannot review the full draft. Check the settings and controller version.'));
		if (version!==serial || batch.context(getStatus())!==scope) throw Error(reviewExpired());
		return {serial,scope,input,result,rows};
	}
	function emptyScope(data) {
		if (data.devices.some(a=>a.status==='adopted') || data.stale ||
			(data.error && !stoppedService(data.error))) return null;
		return JSON.stringify([!!data.error,data.instance,data.reload_revision,data.discovery_only]);
	}
	async function save(expected, applying=false) {
		if (saving) throw Error(_('Save in progress'));
		saving=true;
		node.inert = lists.radio.inert = lists.wireless.inert = true;
		try {
			m.checkDepends();
			for (const {o,group,key} of options) {
				if (!o.isActive('main')) continue;
				const el = node.querySelector('[data-name="'+key+'"] input, [data-name="'+key+'"] select');
				el?.dispatchEvent(new Event('blur'));
				const check = o===deny || o===allow ? o.validate('main',value(key)) : true;
				if (check!==true || !o.isValid('main') || (!o.rmempty && !value(key))) {
					node.inert = false;
					navigate(group);
					el?.focus();
					throw Error(check!==true ? check : o.getValidationError('main') || _('Check the highlighted field.'));
				}
			}
			let empty;
			if (expected) {
				const check = await review(JSON.parse(expected.input).selection);
				// Compare interned plans once. Serializing rows here would
				// duplicate the full comparison for every identical AP.
				if (check.result.blocked || check.serial!==expected.serial || check.scope!==expected.scope ||
					check.input!==expected.input || !same(check.result,expected.result)) throw Error(reviewExpired());
			} else {
				const [config,data] = await Promise.all([readConfig('pipit'), refresh(true)]);
				checkBase(config);
				empty = emptyScope(data);
				if (applying && !empty) throw Error(reviewExpired());
			}
			if (m.readonly || L.hasViewPermission()!==true) throw Error(_('You do not have permission for this action.'));
			lists.validate(navigate);
			const intended = (expected || applying) && sections();
			try {
				await m.save(()=>writeRows(uci,base,lists.rows()),true);
			} catch (e) {
				// Drop only this package's unsent mutations before a retry.
				uci.unload('pipit');
				await uci.load('pipit');
				throw e;
			}
			load();
			// Save stages UCI and may take long enough for a rejoin. Do not
			// proceed to global Apply with a different draft or recipient set.
			if (expected || applying) {
				try {
					const [config,data] = await Promise.all([readConfig('pipit'),refresh(true)]);
					checkBase(config);
					if (!batch.stagedMatches(defaults(intended),defaults(Object.values(config)))) throw Error();
					if (expected) {
						if (batch.context(data)!==expected.scope || !same(await batchCall(expected.input),expected.result) ||
							batch.context(getStatus())!==expected.scope) throw Error();
					} else if (emptyScope(data)!==empty) throw Error();
					if (m.readonly || L.hasViewPermission()!==true) throw Error();
				} catch {
					throw Error(_('Settings are staged but were not applied. Check pending changes and review again.'));
				}
			}
		} catch (e) {
			ui.addNotification(null,E('p',{},[text(e.message)]));
			throw e;
		} finally { saving = node.inert = lists.radio.inert = lists.wireless.inert = false; }
	}
	return {node,lists,save,review,version:()=>version,vlanHints:()=>vlanHints,
		disabled:()=>base.find(r=>r['.name']==='main')?.enabled==='0',
		async reset() { if (!saving) { await m.reset(); load(); } },
		async refreshDevice() {
			resolved = await readInterfaces();
			stateInfo();
		},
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
		if (!this.editor) return;
		if (this.editor.needsReview()) return this.editor.reviews.open(mode);
		try { await this.editor.save(null,true); }
		catch { return; }
		return ui.changes.apply(mode == '0');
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
		const notice = E('div', {role:'status'}, [text(_('Loading controller status…'))]);
		const details = E('div',{class:'pipit-status-details'});
		let expiry, current, pending, tabs, editor, expired = false;
		let lastStatus, lastReloadFailed;
		const admin = L.hasViewPermission() === true;
		const go = key=>tabs.activate(key);
		let entries, plan;
		const setup = apSetup(admin,()=>{
			go('aps');
			entries.aps.find('','pending');
		},()=>{
			go('controller');
			document.getElementById?.('pipit-tab-controller')?.focus();
		});
		const health = overview(notice, details, setup);
		function expireLiveData() {
			expired = true;
			setup.update({stale:true});
			plan?.update({error:_('Resume LuCI polling to recalculate.'),devices:[],stale:true});
			entries?.log.update({devices:[],events:[],stale:true});
			entries?.ports.update({stale:true});
			entries?.groups.update({stale:true});
			entries?.reviews.update({stale:true,devices:[]});
			entries?.roaming.update({devices:[],stale:true});
		}
		async function fetchStatus() {
			let payload;
			try {
				payload = await statusCall();
			} catch (e) {
				payload = {error:e.message || _('Status request failed')};
			}
			const error = payload?.error || (!Array.isArray(payload?.devices) ||
				!Array.isArray(payload?.events) ? _('Unexpected status response') : null);
			const data = error ? {error, devices:[], events:[]} : withJoinLabels(payload);
			expired = false;
			renderStatus(data);
			current = data;
			// Invalidate live views even when LuCI has paused polling.
			clearTimeout(expiry);
			if (!error) expiry = setTimeout(expireLiveData, 30000);
			if (entries) for (const item of Object.values(entries)) item.update(data);
			plan?.update(data);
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
				data.discovery_only ? _('Discovery only') : _('Controller running');
			const requests = data.counters?.discovery_requests || 0;
			const metrics = error ? '' : [
				online + ' ' + (online===1 ? _('AP online') : _('APs online')),
				clients + ' ' + (clients===1 ? _('client') : _('clients')),
				requests + ' ' + (requests===1 ? _('discovery request') : _('discovery requests')),
				...(data.ipv6 ? ['IPv4 + IPv6'] : []),
				...(data.history_error ? [_('Check AP history storage')] : []),
				...(data.allowlist_active && !data.discovery_only ? [_('Client allowlist active')] : [])].join(', ');
			if (notice.textContent !== status+metrics) dom.content(notice, [
				E('strong',{},[text(status)]),...(metrics ? [E('div',{},[text(metrics)])] : [])
			]);
			setup.update(expired ? {stale:true} : data,!!editor && !denied,status);
			const reloadFailed = data.config_reload?.result === 'failed';
			if (status !== lastStatus || reloadFailed !== lastReloadFailed || error!==current?.error) {
				dom.content(details, disabled ? [] :
					error ? E('details', {}, [
					E('summary', {}, [text(_('Technical details'))]), E('p', {}, [text(error)])
				]) : reloadFailed ? E('p', {class:'alert-message warning', role:'status'}, [
					text(_('Pipit could not finish reloading settings. Check the system log before retrying.'))
				]) : []);
				lastStatus = status;
				lastReloadFailed = reloadFailed;
			}
		}
		function refresh(afterWrite=false) {
			if (afterWrite===true && pending) return pending.then(()=>refresh());
			if (!pending) pending = fetchStatus().finally(() => { pending = null; });
			return pending;
		}
		await refresh();
		if (admin) {
			try { editor = await settings(()=>current,go,refresh,renderStatus); }
			catch (e) { ui.addNotification(null,E('p',{},[text(_('Unable to load Pipit settings.'))])); }
		}
		const openRadio = editor ? id=>editor.openRadio(id) : null;
		const openNetwork = editor ? ssid=>{ go('wireless'); editor.lists.findNetwork(ssid); } : null;
		entries = monitoring(refresh, admin, go, openRadio, openNetwork, editor?.lists.moveAssignments,editor?.vlanHints,editor);
		if (editor) {
			editor.reviews = entries.reviews;
			editor.needsReview = ()=>current.devices.some(a=>a.status==='adopted');
		}
		plan = planner(openRadio);
		for (const item of Object.values(entries)) item.update(current);
		plan.update(current);
		// Initial loading of settings can outlast the first status snapshot.
		if (expired) expireLiveData();
		this.editor = editor;
		renderStatus(current);
		this.footerMounted = false;
		this.settingsActions = E('div');
		tabs = tabGroup([
			['overview',_('Overview'),health.node], ['aps',_('Access points'),entries.aps.node],
			...(editor ? [['wireless',kindLabels.wlan,editor.lists.wireless]] : []),
			['roaming',_('Roaming'),entries.roaming.node],
			// Network mode belongs here alone once verified, never inferred from strategy.
			// Keep "plan". Rename to Radio optimization (射频调优 / 射頻調校) once
			// automatic power management ships. The TX trial is a manual preview.
			['plan',_('Channel planner'),plan.node],
			...(editor ? [['radio',kindLabels.radio,editor.lists.radio]] : []),
			['clients',_('Clients'),entries.clients.node],
			['events',_('Events'),entries.log.node],
			...(editor ? [['controller',_('Controller'),editor.node]] : [])
		], key => {
			setup.tab(key);
			entries.roaming.setActive(key==='roaming');
			if (key==='events') entries.log.activate();
			if (key==='aps') entries.aps.loadCatalog();
			if (key==='controller') editor.refreshDevice();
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
