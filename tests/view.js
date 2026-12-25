// Exercise rendering and interaction without a router or a DOM library.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const file = 'luci-app-pipit/htdocs/luci-static/resources/view/pipit.js';
class Element {
	constructor(tag, attrs, children = []) {
		this.tag = tag;
		this.children = children;
		Object.assign(this, attrs);
	}
	append(...nodes) { this.children.push(...nodes); }
	appendChild(node) { this.append(node); }
	setAttribute(key, value) { this[key]=value; }
	focus() { this.focused=true; }
	get textContent() { return this.children.flat().map(n => n instanceof Element ? n.textContent : n).join(''); }
	*walk() {
		yield this;
		for (const child of this.children) if (child instanceof Element) yield* child.walk();
	}
	button(label) {
		return [...this.walk()].find(n => n.tag === 'button' && n.children[0] === label);
	}
}
const fields = [], sections = [];
const E = (...args) => new Element(...args);
const form = { Map: class {
	section() {
		const section = {
			option(type, name) { fields.push(name); return {value() {},depends() {}}; },
			tab() {},
			taboption(tab, type, name) { return this.option(type, name); },
			renderHeaderRows() { return 'original headers'; },
			cfgsections() { return []; }
		};
		sections.push(section);
		return section;
	}
	render() { return E('form'); }
}};
let modal, call, admin = true, statusOverride;
let routerCalls = 0;
global.confirm = () => false;
const data = {devices: [{identity: 'AP1', profiles: [], stations: [], apply_slots: {},
	status: 'pending', model: '<test>', capabilities: {source:'discovery',model_id:123,hardware:'3.0',
		radios:[{band_ghz:'2.4',max_ssids:4,max_stations:16,min_tx_power:1,max_tx_power:10,wpa3:false}]}}], profiles: ['default', 'office'], countries: ['CN'], events: []};
const rpc = {declare(spec) {
	return async (...args) => {
		if (spec.object === "system") { routerCalls++; return {uptime:100,load:[65536],memory:{free:1024,total:2048}}; }
		if (spec.object === "network.device") return {eth0:{up:true,statistics:{rx_bytes:42,tx_bytes:53}}};
		if (spec.method === 'status') {
			if (statusOverride instanceof Error) throw statusOverride;
			return statusOverride ?? data;
		}
		call = args;
        if(args[0]==='preview')return {commands:[],warnings:[{code:'wpa3_unavailable',band_ghz:'2.4',source:'discovery'}]};
		return {ok: true};
	};
}};
const view = new Function('view','rpc','ui','form','E','document','Node','_','poll','dom','prompt','L',
	fs.readFileSync(file, 'utf8'))({extend: v => v}, rpc,
	{tabs:{initTabGroup(){}}, showModal(title, children) { modal = children[0]; }, hideModal(){}, addNotification(){}},
	form, E, {createTextNode: s => s, createDocumentFragment: () => E('fragment')}, Element, s => s, {add(){}},
	{content(el, content) { el.children = Array.isArray(content) ? content : [content]; }}, () => "wrong",
	{hasViewPermission: () => admin, resource: path => '/luci-static/resources/' + path});
(async () => {
	const acl=JSON.parse(fs.readFileSync('luci-app-pipit/root/usr/share/rpcd/acl.d/luci-app-pipit.json'));
	assert(!acl['luci-app-pipit'].read.uci);
	assert(!acl['luci-app-pipit'].read.ubus.pipit.includes('action'));
	assert.deepEqual(acl['pipit-settings'].read.uci,['pipit']);
	admin = false;
	data.config_reload = {result:'failed'};
	const monitor = await view.render();
	assert.equal(fields.length,0);
	assert(!monitor.button('Manage'));
	assert([...monitor.walk()].some(n => n.role === 'status' &&
		n.children.includes('Pipit could not finish reloading settings. Check the system log before retrying.')));
	delete data.config_reload;
	const report = [...monitor.walk()].find(n => n.tag === 'details');
	assert(JSON.stringify(report).includes('Unverified discovery'));
	assert(JSON.stringify(report).includes('WPA3 No'));
	assert(!JSON.stringify(report).includes('11ax'));
	delete data.devices[0].capabilities;
	assert(![...monitor.walk()].some(n => n['data-pipit-panel']==='settings'));
	admin = true;
	const tree = await view.render();
	const panel = key => [...tree.walk()].find(n => n.id === 'pipit-panel-'+key);
	const tab = key => [...tree.walk()].find(n => n.id === 'pipit-tab-'+key);
	assert.equal(tab('aps')['aria-selected'],'true');
	assert.equal(panel('settings').hidden,true);
	assert.equal(routerCalls,0);
	tab('aps').keydown({key:'ArrowRight',preventDefault() {}});
	assert.equal(tab('clients')['aria-selected'],'true');
	assert(tab('clients').focused);
	tab('settings').click();
	assert.equal(panel('settings').hidden,false);
	view.super = method => {
		assert.equal(method,'addFooter');
		return E('div',{},[E('button',{},['Save & Apply'])]);
	};
	view.addFooter();
	assert(panel('settings').button('Save & Apply'));
	tab('aps').click();
	assert(panel('settings').hidden && panel('settings').button('Save & Apply'));
	assert(!panel('aps').button('Download events'));
	assert(panel('events').button('Download events').disabled);
	assert.equal(sections[0].addbtntitle,'Add wireless network');
	assert.equal(sections[0].renderHeaderRows().tag,'fragment');
	sections[0].cfgsections = () => ['wlan1'];
	assert.equal(sections[0].renderHeaderRows(),'original headers');
	const heading = [...tree.walk()].find(n => n.tag === 'h2');
	const logo = heading.children[0];
	assert.equal(logo.tag, 'img');
	assert.equal(logo.alt, '');
	assert.equal(heading.children[1], 'Pipit AP Controller');
	assert.deepEqual(fs.readFileSync('luci-app-pipit/htdocs' + logo.src),
		fs.readFileSync('design/pipit/pipit.svg'));
	assert(fields.includes('twt') && fields.includes("key") && ["max_sta","network","discovery_only","isolate","aps","rekey","warn2","reboot_time","channel"].every(k=>fields.includes(k)));
	tree.button('Manage').click();
	await modal.button('Preview').click();
	assert.deepEqual(call,['preview','AP1','probe']);
	assert(JSON.stringify(modal).includes('Unverified discovery'));
	assert(JSON.stringify(modal).includes('The radio reports no WPA3 support'));
	tree.button('Manage').click();
	data.devices[0].status = 'adopted';
	await modal.button('Adopt AP').click();
	assert.deepEqual(call, ['adopt','AP1','probe']);
	data.devices[0].driver='probe';
	tree.button('Manage').click();
	assert.equal(modal.button('LED on'),undefined);
	assert.equal(modal.button('Factory reset'),undefined);
	data.devices[0].driver='modern';
	data.devices[0].hardware='3.0';
	data.devices[0].firmware='1.2.3 Lab';
	data.devices[0].observed_radios=[{radio:2,state:2,cause:3}];
	tree.button('Manage').click();
	assert(modal.button('Reapply configuration'));
	assert(JSON.stringify(modal).includes('AP-reported radio state'));
	assert(JSON.stringify(modal).includes('Administrative setting'));
	await modal.button('LED on').click();
	assert.deepEqual(call, ['led','AP1','on']);
	modal.button('Factory reset').click();
	assert.equal(call[0], 'led');
	assert.equal(modal.button('Check vendor firmware'), undefined);
	assert(JSON.stringify(modal).includes('Reported firmware'));
	assert(JSON.stringify(modal).includes('1.2.3 Lab'));
	assert(JSON.stringify(modal).includes('3.0'));
	const names = [...tree.walk()].filter(e=>e['data-pipit-panel']).map(e=>e['data-pipit-panel']);
	assert.deepEqual(names,['aps','clients','overview','events','plan','settings']);
	const finder = [...tree.walk()].find(e=>e.type==='search');
	finder.value='missing'; finder.oninput();
	assert.equal(tree.button('Manage'),undefined);
	finder.value='ap1'; finder.oninput();
	assert(tree.button('Manage'));
	assert(tree.button('Calculate preview').disabled);
	data.devices[0].radios=[{radio:1,channel:'11',limit:'16'}];
	await tree.button('Refresh').click();
	tab('plan').click();
	const channels = [...panel('plan').walk()].find(n => n.type === 'text');
	channels.value = '99';
	tree.button('Calculate preview').click();
	assert(panel('plan').textContent.includes('Check the channel list'));
	channels.value = '1,6,11';
	tree.button('Calculate preview').click();
	assert([...tree.walk()].some(n=>n.children.includes('Suggested')));
	await modal.button('Save default').click();
	assert.equal(call[0],'default_led');
	statusOverride = {error:'No such file or directory'};
	tab('overview').click();
	await tree.button('Refresh').click();
	assert(tree.textContent.includes('Pipit controller is not responding'));
	assert(!tree.textContent.includes('Access points · 0'));
	assert(tree.textContent.includes('Technical details'));
	assert(panel('overview').textContent.includes('RX KiB/s'));
	const traffic = [...panel('overview').walk()].find(n => n.tag === 'table' && n.textContent.includes('RX KiB/s'));
	assert.deepEqual(traffic.children.map(n => n.tag), ['thead','tbody']);
	assert(traffic.children[0].children[0].children.every(n => n.tag === 'th' && n.scope === 'col'));
	assert([...panel('aps').walk()].find(n => n.type === 'search')['aria-label']);
	statusOverride = new Error('Access denied');
	await tree.button('Refresh').click();
	assert(tree.textContent.includes('Pipit status unavailable'));
	assert(!tree.textContent.includes('Pipit controller is not responding'));
	statusOverride = {devices:[],events:[]};
	await tree.button('Refresh').click();
	assert(panel('aps').textContent.includes('Access points · 0'));
	assert(panel('aps').textContent.includes('No access points discovered yet'));
	statusOverride = {...data, events:[{identity:'AP1',title:'Probe joined',time:1}]};
	await tree.button('Refresh').click();
	assert(!panel('events').button('Download events').disabled);
	console.log('LuCI mock render and actions passed');
})();
