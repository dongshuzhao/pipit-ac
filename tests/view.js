// Exercise rendering and interaction without a router or a DOM library.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const file = 'luci-app-pipit/htdocs/luci-static/resources/view/pipit.js';
// Check authored UI strings (including translations, attributes and CSS)
// without normalizing user-supplied names on render or search.
const middleDot=String.fromCodePoint(0xb7);
for (const path of fs.readFileSync('tools/source-files','utf8').split('\n')) {
	if (!path.startsWith('luci-app-pipit/') || !/\.(js|css|json|svg|po|uc|htm)$/.test(path)) continue;
	const source=fs.readFileSync(path,'utf8');
	assert(!source.includes(middleDot) &&
		!/(?:\\u(?:00b7|\{0*b7\})|\\x(?:c2\\x)?b7|\\0{0,4}b7\b|&(?:middot|#(?:x0*b7|0*183));|%c2%b7)/i.test(source),path);
}
class Element {
	constructor(tag, attrs, children = []) {
		this.tag = tag;
		this.children = [];
		this.append(...children);
		this.isConnected = true;
		if (tag==='select') this.value = (children.find(c=>c.selected)||children[0])?.value||'';
		Object.assign(this, attrs);
	}
	append(...nodes) { this.children.push(...nodes); for(const child of nodes) if(child instanceof Element) Object.defineProperty(child,'parentNode',{value:this,configurable:true}); }
	get firstChild(){return this.children[0];}
	removeAttribute(k){delete this[k];}
	get tagName(){return this.tag.toUpperCase();}
	getAttribute(k){return this[k];}
	hasAttribute(k){return this[k]!=null;}
	get classList(){
		return {add:k=>{this.class=[...new Set([...(this.class||'').split(' ').filter(Boolean),k])].join(' ');},
			remove:k=>{this.class=(this.class||'').split(' ').filter(v=>v!==k).join(' ');}};
	}
	addEventListener(name,cb){this[name]=cb;}
	closest(){return null;}
	dispatchEvent(){}
	contains(el){return [...this.walk()].includes(el);}
	querySelectorAll(q){
		const all=[...this.walk()];
		if(q.startsWith('.'))return all.filter(n=>n.class===q.slice(1));
		if(q.startsWith('[data-name='))return all.find(n=>n['data-name']===q.split('"')[1])?.children||[];
		return all.filter(n=>q===n.tag || (q.startsWith('input') && n.tag==='input'));
	}
	querySelector(q){return this.querySelectorAll(q)[0];}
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
const fields = [], optionsByName = {};
const downloads = [], blobs = new Map();
const urls = {
	createObjectURL(blob) { const href='blob:test-'+blobs.size; blobs.set(href,blob); return href; },
	revokeObjectURL(href) { blobs.delete(href); }
};
const E = (...args) => {
	const node=new Element(...args);
	if (node.tag==='a' && node.download) node.click=async ()=>{
		const blob=blobs.get(node.href);
		downloads.push({name:node.download, json:JSON.parse(await blob.text())});
	};
	return node;
};
const policy = new Function('baseclass','_',fs.readFileSync(file.replace('view/pipit.js','pipit/policy.js'),'utf8'))({extend:v=>v},s=>s);
const resourceRoot = 'luci-app-pipit/htdocs/luci-static/resources/';
const batch = new Function('baseclass',fs.readFileSync(resourceRoot+'pipit/batch.js','utf8'))({extend:v=>v});
const journal = new Function('baseclass','_',fs.readFileSync(resourceRoot+'pipit/journal.js','utf8'))({extend:v=>v},s=>s);
const catalogRaw = JSON.parse(fs.readFileSync(resourceRoot + 'pipit/ap-catalog/catalog.json', 'utf8'));
const loadCatalogModule = get => new Function('baseclass','request','L',
	fs.readFileSync(resourceRoot + 'pipit/catalog.js','utf8'))(
	{extend:v=>v}, {get}, {resource:path=>'/luci-static/resources/'+path});
const profileData = JSON.parse(fs.readFileSync(resourceRoot+'pipit/roaming-profiles.json','utf8'));
const loadProfiles = get=>new Function('baseclass','request','L',
	fs.readFileSync(resourceRoot+'pipit/roaming.js','utf8'))(
	{extend:v=>v},{get},{resource:path=>'/luci-static/resources/'+path});
let profileRequests = 0;
const profiles = loadProfiles(async path=>{
	assert.equal(path,'/luci-static/resources/pipit/roaming-profiles.json');
	profileRequests++;
	return {ok:true,json:()=>profileData};
});
let catalogRequests = 0, finishCatalogRequest;
const catalog = loadCatalogModule(path => {
	assert.equal(path,'/luci-static/resources/pipit/ap-catalog/catalog.json');
	catalogRequests++;
	return new Promise(resolve => { finishCatalogRequest=resolve; });
});
const config = {main:{'.type':'controller','.name':'main', enabled:'0',interface:'br-lan'}};
const bridge = (device,vlan)=>({'.type':'bridge-vlan',device,vlan});
const dot1q = (name,vid)=>({'.type':'device',type:'8021q',name,vid,ifname:'eth1'});
let networkReads=0, localNetwork={
	first:bridge('br-lan','100'), duplicate:bridge('br-lan',100), second:bridge('br-lab','100'),
	guest:{'.type':'interface',device:'br-guest'}, guestVlan:dot1q('br-guest','12'),
	lab:{'.type':'interface',device:'br-lab.100'}, other:dot1q('eth1.4094','4094'),
	literal:dot1q('<b>lab</b>','7'), reserved:bridge('br-lan','4095'),
	untagged:dot1q('vlan0',0), bogus:dot1q('vlan5','5x'),
	service:{...dot1q('provider','90'),type:'8021ad'},
	withoutTag:{'.type':'interface',device:'eth1.900'}
};
assert.equal(policy.vlanId('0'),null);
assert.equal(policy.vlanId('0',true),'0');
assert.equal(policy.vlanId('0023'),'23');
assert.equal(policy.vlanId('010',true),'10');
assert.equal(policy.vlanId('008',true),'8');
for (const id of [1,'4094']) assert.equal(policy.vlanId(id),String(id));
for (const id of [null,undefined,[],['1'],'','-1','1.0','1e2','0x1','4095','1 (LAN)'])
	assert.equal(policy.vlanId(id,true),null);
assert.deepEqual(policy.vlanHints(null),{});
assert.deepEqual(policy.vlanHints([bridge('br0','010'),bridge('br0','008'),dot1q('ten','010')]),{});
assert.deepEqual(policy.vlanHints([null,{},bridge(null,'1'),dot1q(['a'],'1')]),{});
assert.deepEqual(policy.vlanHints([bridge('br0','1'),dot1q('vlan2','2'),dot1q('vlan2','3')],
	[{interface:'lan',l3_device:'br0.1'},{interface:'unclear',device:'vlan2'}]),
	{1:'lan (br0.1)',2:'vlan2',3:'vlan2'});
assert.deepEqual(policy.vlanHints({lab:{'.type':'interface',device:'br0.5'},v:bridge('br0','5')},
	[{interface:'lab',device:'elsewhere'}]),{5:'br0.5'});
let configReads=0, saves=0, applies=0, invalid;
const uci = {
	sections() { return Object.values(config).map(v=>({...v})); },
	get(_,id,key) { return key ? config[id]?.[key] : config[id]; },
	add(_,type) {
		const id='cfg'+Object.keys(config).length;
		config[id]={'.name':id,'.type':type};
		return id;
	},
	remove(_,id) { delete config[id]; },
	set(_,id,key,v) { config[id][key]=v; },
	unset(_,id,key) { delete config[id][key]; }
};
const form = { Map: class {
	constructor(){this.data=uci;}
	section() {
		const rows=[];
		return this.s={
			option(type,name,title,description) {
				fields.push(name);
				const input=E('input',{type:'text'});
				const row=E('div',{'data-name':name},[E('div',{class:'cbi-value-field'},[input])]);
				if(description) row.firstChild.append(E('div',{class:'cbi-value-description'},[description]));
				const option = {rmempty:true,keylist:[],value(k){this.keylist.push(k);},
					depends(key,value){this.dependency=[key,value];},cfgvalue(){return config.main[name]??this.default;},
					formvalue(){return this.cfgvalue();},isActive(){return true;},isValid(){return invalid!==name;},
					getValidationError(){return 'invalid '+name;}};
				optionsByName[name]=option;
				rows.push({row,option});
				return option;
			},
			async renderChildren(){return rows.map(({row,option})=>{
				if(option.renderWidget) row.firstChild.children=[option.renderWidget()];
				if(option.dependency){
					const [key,expected]=option.dependency, current=config.main[key]||'';
					row.hidden=expected instanceof RegExp ? !expected.test(current) : expected!==current;
				}
				return row;
			});}
		};
	}
	checkDepends(){}
	async render(){ this.node=E('div'); await this.reset(); return this.node; }
	async reset(){ this.node.children=[await this.s.renderOptions(null,'main')]; }
	async save(cb){ cb(); saves++; await this.reset(); savedHook?.(); }
}};
let modal, modalTitle, closes = 0, call, actionCalls = 0, admin = true, statusOverride;
const dialogPanes = ()=>[...modal.walk()].filter(n=>n.role==='tabpanel');
const dialogTabs = ()=>[...modal.walk()].filter(n=>n.role==='tab');
let routerCalls = 0, statusReads = 0;
let checkboxId = 0;
const nativeUI = {
	tabs:{initTabGroup(panes) {
		const group=panes[0].parentNode, root=group.parentNode;
		const items=panes.map((p,i)=>E('li',{},[E('a',{click:()=>selectTab(i)},[p['data-tab-title']])]));
		function selectTab(i) {
			panes.forEach((panel,j)=>{
				panel['data-tab-active']=String(i===j);
				items[j].class=i===j?'cbi-tab':'cbi-tab-disabled';
			});
			panes[i]['cbi-tab-active']?.();
		}
		root.children.unshift(E('ul',{class:'cbi-tabmenu'},items));
		selectTab(Math.max(0,panes.findIndex(p=>p['data-tab-active']==='true')));
	}},
	Textfield:class {
		constructor(value,options){this.value=value;this.options=options;}
		render(){return E('div',{},[E('input',{value:this.value,...this.options,
			type:this.options.password?'password':'text',class:this.options.password?'cbi-input-password':'cbi-input-text'})]);}
	},
	Checkbox:class {
		constructor(value){this.value=value;}
		render(){
			const id = 'cb'+(++checkboxId);
			return E('div',{class:'cbi-checkbox'},[E('input',{id,type:'checkbox',checked:this.value==='1'}),E('label',{for:id})]);
		}
	},
	DynamicList:class {
		constructor(values,choices){this.values=values;this.choices=choices;}
		render(){return E('div',{class:'cbi-dynlist',list:this},[E('input',{type:'text'})]);}
		getValue(){return this.values;}
	},
	Combobox:class {
		constructor(value,choices,options){Object.assign(this,{value,choices,options});}
		render(){
			this.manual=E('input',{type:'text',class:'create-item-input',value:''});
			// The visible label and the editable input are not the selected ID.
			this.node=E('div',{class:'cbi-dropdown',tabindex:0,combo:this},[this.manual]);
			return this.node;
		}
		getValue(){return this.value;}
		select(value){
			this.value=value;
			this.node['cbi-dropdown-change']();
		}
	},
	addValidator(el,type,optional,validate,event){
		return el[event]=()=>validate(el.value);
	},
	Select:class {
		constructor(value,choices,options){Object.assign(this,{value,choices,options});}
		render(){return E('div',{},[E('select',{},this.options.sort.map(value=>
			E('option',{value,selected:value===this.value},[this.choices[value]])))]);}
	},
	createHandlerFn(ctx,fn){return function(){return fn({currentTarget:this});};}
};
const data = {discovery_only:false, devices: [{identity: 'AP1', profiles: [], stations: [], apply_slots: {},
	status: 'pending', model: '<test>', capabilities: {source:'discovery',model_id:123,hardware:'3.0',
		radios:[{band_ghz:'2.4',max_ssids:4,max_stations:16,min_tx_power:1,max_tx_power:10,wpa3:false}]}}], profiles: ['default', 'office'], countries: ['CN'], events: []};
let actionError,notification,previewOverride,eventRequest,activityRequest;
let portRequest,groupRequest;
let batchRequest, pendingEdits=[], savedHook;
const batchCalls=[];
function batchResponse(data,selection,plans) {
	const rows=data.devices.filter(a=>a.status==='adopted');
	return {delivery:'none',instance:data.instance,revision:data.reload_revision,inventory:rows.length,
		blocked:plans.some(p=>p.state==='blocked'),plans,unaffected:[],
		targets:rows.map((a,i)=>({identity:a.identity,session:a.session,group:a.ap_group,plan:i%plans.length,
			selected:!!(selection.all || selection.aps?.includes(a.identity) || selection.group===a.ap_group)}))};
}
let hostHints={}, hostReads=0;
const portCalls=[];
const eventCalls=[];
const activityCalls=[];
const rpc = {declare(spec) {
	return async (...args) => {
		if (spec.object==='luci-rpc' && spec.method==='getHostHints') {
			hostReads++;
			if (hostHints instanceof Error) throw hostHints;
			return hostHints;
		}
		if (spec.object === 'uci' && args[0]==='network') {
			networkReads++;
			if (localNetwork instanceof Error) throw localNetwork;
			return localNetwork;
		}
		if (spec.object === 'uci' && spec.method==='changes') {
			assert.deepEqual(args,['pipit']);
			return {changes:pendingEdits};
		}
		if (spec.object === 'uci') { configReads++; return config; }
		if (spec.object === 'network.interface') {
			if (localNetwork instanceof Error) throw localNetwork;
			return {interface:[{interface:'lan',device:'eth0',l3_device:'br-lan'},{interface:'guest',device:'br-guest'}]};
		}
		if (spec.object === "system") { routerCalls++; return {uptime:100,load:[65536],memory:{free:1024,total:2048}}; }
		if (spec.object === "network.device") return {eth0:{up:true,statistics:{rx_bytes:42,tx_bytes:53}}};
		if (spec.method === 'status') {
			statusReads++;
			if (statusOverride instanceof Error) throw statusOverride;
			return statusOverride ?? data;
		}
		if (spec.method==='activity') {
			assert.equal(spec.object,'pipit');
			assert.deepEqual(spec.params,['identity']);
			assert(spec.reject);
			activityCalls.push(args);
			return activityRequest(...args);
		}
		if (spec.method==='events') {
			eventCalls.push(args);
			assert.equal(spec.object,'pipit');
			assert.deepEqual(spec.params,['limit','cursor']);
			assert(spec.reject);
			return eventRequest(...args);
		}
		if (spec.method==='batch_review') {
			assert.equal(spec.object,'pipit');
			assert.deepEqual(spec.params,['value']);
			assert(spec.reject);
			batchCalls.push(JSON.parse(args[0]));
			return batchRequest(batchCalls.at(-1));
		}
		if (spec.method==='port_preview') {
			assert.equal(spec.object,'pipit');
			assert.deepEqual(spec.params,['identity','value']);
			assert(spec.reject);
			portCalls.push(args);
			return portRequest(...args);
		}
		actionCalls++;
		call = args;
		if (actionError) return {error:actionError};
		if (groupRequest && args[0].startsWith('group_')) return groupRequest(...args);
		if(args[0]==='preview')return previewOverride ?? {commands:[{command:'wireless',element:118,
			radios:[{radio:1,channel:'11',mode:'9',bandwidth:'1',power:'6',ofdma:'on',radio_max_sta:'128'}]}],warnings:[
			{code:'be_unverified',band_ghz:'5',source:'join'},{code:'wpa3_unavailable',band_ghz:'2.4',source:'discovery'}]};
		return {ok: true};
	};
}};
const polls = [], timers = new Set();
const poll = {add(fn, interval) { polls.push({fn, interval}); }};
const schedule = (fn, delay) => {
	const timer = {fn,delay};
	timers.add(timer);
	return timer;
};
let dialogLanguage = new Map();
function signalLevels(root) {
	return root.querySelectorAll('.pipit-signal').map(node=>{
		const icon=node.firstChild;
		assert.equal(icon['aria-hidden'],'true');
		assert.equal(icon.children.length,4);
		return icon.children.filter(bar=>bar.opacity==null).length;
	});
}
const mockDocument={createElementNS(ns,tag){
	assert.equal(ns,'http://www.w3.org/2000/svg');
	return new Element(tag);
},createTextNode: s => s, createDocumentFragment: () => E('fragment')};
const dom={content(el,content){ el.children=Array.isArray(content) ? content : [content]; }};
const activity = new Function('baseclass','rpc','dom','E','document','_',
	fs.readFileSync(resourceRoot+'pipit/activity.js','utf8'))({extend:v=>v},rpc,dom,E,mockDocument,s=>dialogLanguage.get(s) ?? s);
const view = new Function('setTimeout','clearTimeout','policy','catalog','profiles','journal','activity','batch','view','rpc','ui','form','E','document','Node','_','poll','dom','L','URL',
	fs.readFileSync(file, 'utf8'))(schedule,timer=>timers.delete(timer),policy,catalog,profiles,journal,activity,batch,{extend: v => v}, rpc,
	{changes:{apply(checked){assert(checked);applies++;}},...nativeUI, showModal(title, children) { modalTitle=title; modal = children[0]; }, hideModal(){closes++;}, addNotification(_,msg){notification=msg.textContent;}},
	form, E, mockDocument, Element, s => dialogLanguage.get(s) ?? s, poll,
	dom,
	{hasViewPermission: () => admin, resource: path => '/luci-static/resources/' + path},urls);
const trigger={element:88,radio:1,age:119,station_rows:7,with_neighbors:1,observations:3,
	source_match:4,source_elsewhere:1,source_unknown:2,
	rssi_min:-74,rssi_max:-60,noise_floor:-96,load_pct:0};
const neighbors={element:93,radio:2,age:0,neighbor_type:5,neighbor_rows:2,with_samples:0,
	samples:0,rssi_min:null,rssi_max:null};

function profileAP(name,id) {
	const p = profileData.profiles.find(row=>row.id===id);
	return {identity:name,name,status:'adopted',connected:true,driver:'modern',phase:'run',
		model:p.model,hardware:p.revision,firmware:p.firmware,roaming_join:p.join,
		profiles:[],stations:[],radios:[],configured:true,provision_status:'confirmed',apply_slots:{},
		networks:[{ssid:'Live',slot:'radio1_wlan1',auth:2,security:1}],
		capabilities:{source:'join',hardware:p.revision,model_id:p.product,radios:[]}};
}

function roamingPanel(pane) {
	const details=pane.querySelector('details');
	const hint=k=>[...pane.walk()].find(n=>n.id==='pipit-advice-'+k);
	const row=key=>[...pane.walk()].find(n=>n.id==='pipit-roam-'+key);
	assert.equal(details.querySelector('summary').textContent,'Roaming diagnostics');
	assert.match(row('k').textContent,/find nearby access points/);
	assert.match(row('v').textContent,/Devices can decline/);
	assert.match(row('r').textContent,/Speed up handoffs/);
	function simple() {
		assert(!details.open);
		assert(!/Join flags|R5010|Firmware comparison|Hardware tests|RRM|\(88\)|\(93\)|radio2_wlan|Bit clear|Bit set|Build 20/.test(pane.textContent));
		assert.equal(details.querySelectorAll('table').length,0);
		assert(!/network mode/i.test(pane.textContent));
	}
	function inspect(open) {
		details.open=open;
		details.toggle();
	}
	return {details,hint,row,simple,inspect};
}

async function testPortEditor(ap,live) {
	// The example is a separate local action. In make test and CI route
	// it through the actual C++ rpcd adapter, without starting a daemon.
	const [exe,...args]=process.argv.slice(2);
	const lan={mode:'default'}, access=vlan=>({mode:'access',vlan});
	const fixture={state:'preview',synthetic:true,delivery:'none',subtype:67,changes:[],
		preserved_slots:[3,4],ports:[
			{jack:1,slot:2,current:lan,after:lan,access:true,clear:false},
			{jack:2,slot:1,current:access(20),after:access(20),access:true,clear:true}]};
	const reply=(identity,value)=>{
		assert.equal(identity,'example-panel');
		if (exe) {
			const r=require('node:child_process').spawnSync(exe,[...args,'ctl','call','port_preview'],{
				encoding:'utf8',input:JSON.stringify({identity,value}),timeout:5000,
				env:{...process.env,PIPIT_SOCKET:'/dev/null/offline'}});
			assert.equal(r.status,0);
			return JSON.parse(r.stdout);
		}
		if (value==='[]') return fixture;
		return {...fixture,changes:[1,2],ports:[
			{...fixture.ports[0],after:access(321)},{...fixture.ports[1],after:lan}]};
	};
	const before=[actionCalls,saves,applies,networkReads,JSON.stringify(config)];
	assert.equal(portCalls.length,0);
	portRequest=reply;
	dialogTabs()[2].click();
	const pane=()=>dialogPanes()[2];
	const box=pane().querySelector('details');
	assert(box && !box.open && !pane().querySelector('select'));
	box.open=true;
	await box.toggle();
	assert.deepEqual(portCalls,[['example-panel','[]']]);
	const [one,two]=box.querySelectorAll('select');
	const [first,second]=[...box.walk()].filter(n=>n.combo).map(n=>n.combo);
	assert.equal(one.value,'default');
	assert.equal(two.value,'access');
	assert.equal(second.getValue(),'20');
	assert.equal(first.node.parentNode.hidden,true);
	assert.equal(first.choices['0'],undefined);
	assert(first.choices['100'].textContent.includes('br-lab'));
	const button=box.button('Preview changes');
	assert(button.disabled && box.textContent.includes('No pending changes.'));
	first.value='100'; // A suggestion selected by the widget alone supplies no intent.
	one.value='access';
	one.onchange();
	assert(button.disabled && !first.node.parentNode.hidden);
	first.manual.value='0';
	first.node.input();
	assert(button.disabled && box.textContent.includes('Use 1–4094.'));
	first.manual.value='321';
	first.node.input();
	assert(button.disabled && box.textContent.includes('Press Enter'));
	first.select('321');
	assert(!button.disabled && box.textContent.includes('LAN 1, Default LAN → Access VLAN 321'));
	// An inactive, incomplete custom ID must not leak into a Default LAN row.
	second.manual.value='4095';
	second.node.input();
	assert(button.disabled);
	two.value='default';
	two.onchange();
	assert(!button.disabled && second.node.parentNode.hidden);
	dialogTabs()[0].click();
	await live.fn();
	dialogTabs()[2].click();
	assert(pane().contains(box) && one.value==='access' && first.getValue()==='321');
	await button.click();
	assert.equal(portCalls.length,2);
	const values=JSON.parse(portCalls.at(-1)[1]).values;
	const row={'.type':'ethernet_port',ap:'example-panel'};
	assert.deepEqual(values,{port1:{...row,jack:'1',mode:'access',vlan:'321'},
		port2:{...row,jack:'2',mode:'default'}});
	assert.equal(box.querySelectorAll('table').length,2);
	assert.deepEqual(box.querySelectorAll('tbody').at(-1).children.map(r=>r.children.map(c=>c.textContent)),
		[['LAN 1','Default LAN','Access VLAN 321'],['LAN 2','Access VLAN 20','Default LAN']]);
	portRequest=()=>({...fixture,synthetic:false});
	await button.click();
	assert(box.textContent.includes('Preview unavailable') && box.querySelectorAll('table').length===1);
	portRequest=()=>({state:'blocked',reason:'private'});
	await button.click();
	assert(box.textContent.includes('Preview unavailable') && !box.textContent.includes('private'));
	let complete;
	portRequest=()=>new Promise(resolve=>{complete=resolve;});
	const delayed=button.click();
	one.value='default';
	one.onchange();
	two.value='access';
	two.onchange();
	second.manual.value='';
	second.select('20');
	assert(button.disabled && box.textContent.includes('No pending changes.'));
	complete(fixture);
	await delayed;
	assert(!box.textContent.includes('Preview unavailable') && box.querySelectorAll('table').length===1);
	// A stale load cannot bring back a discarded example.
	box.open=false;
	await box.toggle();
	box.open=true;
	const loading=box.toggle();
	ap.ethernet_ports={join:2,discovery:1,conflict:true};
	await live.fn();
	complete(fixture);
	await loading;
	assert(!pane().contains(box) && !pane().querySelector('select'));
	assert(pane().textContent.includes('disagree'));
	// Never install an example as a baseline for this AP.
	ap.ethernet_ports={join:2,firmware:2,count:2,source:'join'};
	ap.port_preview=fixture;
	await live.fn();
	assert(!pane().querySelector('select') && !pane().querySelector('details'));
	delete ap.port_preview;
	ap.ethernet_ports={join:2};
	await live.fn();
	portRequest=reply;
	const reopened=pane().querySelector('details');
	reopened.open=true;
	await reopened.toggle();
	assert(reopened.querySelector('select'));
	const prior=ap.session;
	ap.session=73;
	await live.fn();
	assert(!pane().contains(reopened) && !pane().querySelector('select'));
	if (prior===undefined) delete ap.session;
	else ap.session=prior;
	await live.fn();
	assert.deepEqual([actionCalls,saves,applies,networkReads,JSON.stringify(config)],before);
}

async function testPreview(tab,pane,live) {
	const prior = statusOverride, state = ()=>[configReads,saves,applies,call,JSON.stringify(config)];
	const untouched = state();
	const checkboxes = ()=>pane.querySelectorAll('input').filter(n=>n.type==='checkbox');
	const controls = checkboxes();
	const {hint,inspect,simple,row,details}=roamingPanel(pane);
	assert.deepEqual(controls.map(c=>c['aria-label']),[
		'802.11k Neighbor Report','802.11v BSS Transition Management','802.11r Fast Transition']);
	assert(controls.every(c=>!c.checked && !c.name && c.parentNode.class==='cbi-checkbox'));
	assert(!pane.button('Save') && !pane.button('Save & Apply'));
	for(const [i,key] of ['k','v','r'].entries()) {
		assert.equal(row(key).for,controls[i].id);
		assert.equal(controls[i]['aria-describedby'],row(key).id+' '+hint(key).id);
		assert.equal(row(key).parentNode.parentNode.parentNode.class,'cbi-value');
	}
	const region = label=>[...pane.walk()].find(n=>n.role==='region' && n['aria-label']===label);
	const aps = ()=>region('AP compatibility'), networks = ()=>region('WLAN compatibility');
	const headings = ()=>networks().querySelector('thead').querySelectorAll('th').map(n=>n.textContent).slice(4);
	const rows = ()=>networks().querySelector('tbody').children.map(tr=>tr.children.map(n=>n.textContent));
	const flip = i=>{controls[i].checked=!controls[i].checked; controls[i].change();};
	const a=profileAP('Study','xap3000gi-v1-20211209'), b=profileAP('Hall','xap1807gc-v1-20211202');
	const c=profileAP('Office','xap1800gi-v1-20220704'), d=profileAP('Spare','ap1200gi-v3-20200812');
	const e=profileAP('Side','xap3000gi-v2-20230209');
	const liveWlan=a.networks[0];
	a.networks.push({...liveWlan,slot:'radio2_wlan2',ssid:'Guest',security:4,auth:3});
	b.model='TL-XAP1807GC-PoEDC';
	c.roaming_join={ft18:true,control25:false,extra53:true};
	e.networks[0].auth=1;
	d.driver='probe';
	d.networks[0].ssid='IgnoreProbe';
	statusOverride={discovery_only:false,devices:[a,b,c,d,e,{...a,identity:'stale',name:'Old',connected:false},
		{...a,identity:'pending',name:'New',status:'pending'}],events:[]};
	const start=JSON.stringify(statusOverride);
	await live.fn();
	assert(view.settingsActions.hidden);
	assert(!networks());
	simple();
	assert.match(pane.textContent,/Local preview only.*cannot read or change roaming settings/);
	assert(!details.hidden && !aps() && !networks());
	assert(['k','v','r','other'].every(key=>hint(key).hidden));
	const reads=statusReads;
	flip(0);
	assert.match(hint('k').textContent,/Hall.*list of nearby access points/);
	assert.equal(hint('k').querySelectorAll('strong').length,0);
	assert.match(hint('other').textContent,/Office.*different software version.*unknown/);
	assert(hint('r').hidden && hint('v').hidden);
	simple();
	inspect(true);
	assert.match(aps().textContent,/Exact inventory match/);
	assert.match(aps().textContent,/TL-XAP1807GC-PoE\/DC/);
	assert.match(aps().textContent,/Related build only.*1\.0\.9.*1\.0\.11/);
	assert.match(aps().textContent,/Same revision, different build\. Inference only/);
	assert.match(aps().textContent,/Outside the usual R5010/);
	assert.match(aps().textContent,/Build listed, setup unknown/);
	assert(!/Old|New|IgnoreProbe|joinkey/.test(aps().textContent));
	assert.deepEqual(headings(),['802.11k']);
	assert.match(aps().textContent,/11k \(Unknown\)/);
	assert.deepEqual(rows().map(r=>r.at(-1)),['Neighbor Report bit','Neighbor Report bit','RRM setting only','Unknown','Neighbor Report bit']);
	flip(1);
	flip(0);
	assert(hint('k').hidden && hint('r').hidden);
	assert.match(hint('v').textContent,/Study, Side.*main Wi-Fi network/);
	assert.deepEqual(headings(),['802.11v']);
	assert.match(aps().textContent,/11v \(Unknown\)/);
	assert(!aps().textContent.includes('11k (Unknown)'));
	assert.equal(rows()[0].at(-1),'Main BSS required');
	assert.equal(rows()[2].at(-1),'Per-WLAN scope unknown');
	flip(2);
	flip(1);
	assert(hint('k').hidden && hint('v').hidden);
	assert.match(hint('r').textContent,/Study \(Guest, 5 GHz\).*WPA3.*Hall.*ignores fast handoff.*Side \(Live, 2.4 GHz\).*WPA1/);
	assert(!/IgnoreProbe|Office|Old|New/.test(hint('r').textContent));
	assert.deepEqual(headings(),['802.11r']);
	assert.deepEqual(rows().map(r=>r.at(-1)),['Verify FT suite','Forced off if SAE is active','No effect','Unknown','Forced off for WPA1 only']);
	assert.match(aps().textContent,/ignores both enable and disable/);
	assert.match(aps().textContent,/reference build ignores FT changes/);
	assert(!networks().textContent.includes('IgnoreProbe'));
	flip(0);
	flip(1);
	assert.deepEqual(headings(),['802.11k','802.11v','802.11r']);
	inspect(false);
	simple();
	assert(!aps() && !networks());
	assert(controls.every(c=>c.checked));
	inspect(true);
	assert.equal(statusReads,reads);
	assert.equal(JSON.stringify(statusOverride),start);
	// A conflicting bit or stale status cannot leave a previous assessment visible.
	a.roaming_join={...a.roaming_join,ft18:false};
	b.roaming_join=undefined;
	await live.fn();
	assert.match(aps().textContent,/Differs from this build.*18/);
	assert.match(hint('other').textContent,/Study.*Conflicting information.*Hall.*Only the software version/);
	assert(!hint('r').textContent.includes('Guest'));
	assert(rows()[0].slice(4).every(v=>v==='Conflicting evidence'));
	assert.equal(rows()[2].at(-1),'No effect'); // Static evidence remains separate.
	assert(!networks().textContent.includes('Forced off if SAE'));
	assert(controls.every((c,i)=>c===checkboxes()[i] && c.checked));
	tab('plan').click();
	a.networks=[]; b.provision_status='failed'; e.configured=false;
	await live.fn();
	tab('roaming').click();
	assert.equal(rows().length,1);
	assert.equal(rows()[0][1],'Office');
	assert.match(hint('other').textContent,/Hall, Side.*No confirmed Wi-Fi networks/);
	[...timers].at(-1).fn();
	assert(!aps() && !networks());
	assert(!pane.textContent.includes('Office'));
	assert(details.hidden && !hint('r').textContent);
	await live.fn();
	assert.equal(rows().length,1);
	statusOverride.discovery_only=true;
	await live.fn();
	assert.match(pane.textContent,/Discovery only.*managed access point/);
	assert(details.hidden && hint('other').hidden);
	assert(!aps() && !networks());
	statusOverride={error:'Connection refused'};
	await live.fn();
	assert(!aps() && !networks());
	statusOverride=JSON.parse(start);
	await live.fn();
	assert.equal(rows().length,5);
	assert.equal(profileRequests,1);
	assert(controls.every(c=>c.checked));
	inspect(false);
	statusOverride.devices=[a];
	a.roaming_join=profileData.profiles.find(p=>p.product===a.capabilities.model_id).join;
	a.networks=[liveWlan];
	await live.fn();
	simple();
	assert.match(hint('other').textContent,/second access point/);
	assert.match(hint('k').textContent,/device receives a list/);
	assert.match(hint('r').textContent,/compatible Wi-Fi security/);
	a.networks=[{...liveWlan,auth:null}];
	await live.fn();
	assert.match(hint('r').textContent,/Study \(Live, 2.4 GHz\).*Check the Wi-Fi security mode/);
	statusOverride.devices=[b];
	b.provision_status='confirmed';
	await live.fn();
	assert.match(hint('v').textContent,/separately on each Wi-Fi network/);
	// References use the unfiltered status order. Check a cross-band
	// match independently of firmware, preview choices and effective RF.
	const hall=profileAP('Hall','xap3000gi-v1-20211209');
	const living=profileAP('Living Room','xap3000gi-v2-20230209');
	const w={...liveWlan,vlan:19}, high={...w,slot:'radio2_wlan3'};
	hall.networks=[w];living.networks=[high];
	const ends=[{device:1,slot:w.slot},{device:2,slot:high.slot}];
	const paired={state:'candidate',groups:[ends],issues:[]};
	statusOverride={discovery_only:false,devices:[{...hall,identity:'gone',name:'Offline',connected:false},hall,living],
		events:[],roaming_preflight:paired};
	const both=hint('other'), pairs=()=>region('Two-AP WLAN check');
	await live.fn();
	simple();
	assert.match(both.textContent,/Live.*Hall.*2\.4 GHz.*Slot 1.*Living Room.*5 GHz.*Slot 3.*Matching configuration only/);
	assert.equal(both.querySelectorAll('strong').length,0);
	assert.equal(hint('v').querySelectorAll('strong').length,0);
	assert.match(hint('v').textContent,/Hall, Living Room/);
	assert.match(fs.readFileSync(resourceRoot+'pipit/dashboard.css','utf8'),
		/\.pipit-advice > div\s*\{\s*font-weight:\s*normal;/);
	assert.equal(pane.querySelector('h3').textContent,'Roaming');
	inspect(true);
	assert.match(both.textContent,/Session details are missing/);
	assert(!pairs().button('Use as source'));
	assert.deepEqual(pairs().querySelector('tbody').children.map(tr=>tr.children.map(n=>n.textContent)),[
		['1','Hall (2.4 GHz, Slot 1)','Live','19','Living Room (5 GHz, Slot 3)'],
		['2','Living Room (5 GHz, Slot 3)','Live','19','Hall (2.4 GHz, Slot 1)']]);
	assert.deepEqual(aps().querySelector('thead').querySelectorAll('th').map(n=>n.textContent),
		['#','Access point','What to check','Join flags (50)','Firmware comparison','Hardware tests']);
	flip(1);
	assert.deepEqual(headings(),['802.11k','802.11r']);
	assert.match(both.textContent,/Matching configuration only/);
	flip(1);
	living.roaming_join={...living.roaming_join,ft18:false};
	await live.fn();
	assert.match(both.textContent,/Conflicting information/);
	assert.match(both.textContent,/Matching configuration only/);
	assert(rows()[1].slice(4).every(x=>x==='Conflicting evidence'));
	for (const [reason,pattern] of [['ssid',/No confirmed network with this name/],
		['vlan',/VLAN differs/],['security',/Check the security settings/]]) {
		living.networks=[{...high,ssid:reason==='ssid'?'Other':high.ssid,vlan:reason==='vlan'?22:19}];
		statusOverride.roaming_preflight={state:'no_match',groups:[],issues:ends.map(e=>({...e,reason}))};
		await live.fn();
		assert.match(both.textContent,pattern);
		assert.match(pairs().textContent,pattern);
		assert(!both.textContent.includes('↔'));
	}
	living.networks=[high];
	statusOverride.roaming_preflight={state:'unknown',groups:[],issues:[
		{...ends[0],reason:'no_peer'},{device:2,reason:'pending'}]};
	await live.fn();
	assert.match(both.textContent,/incomplete.*Living Room.*Waiting for provisioning/);
	assert.equal(rows().length,1);
	statusOverride.roaming_preflight=paired;
	living.scheduled_off=[high.slot];
	await live.fn();
	assert(!pairs() && !both.textContent.includes('↔'));
	assert.match(both.textContent,/two-AP comparison is unavailable/);
	assert(!networks());
	living.networks=[];
	statusOverride.roaming_preflight={state:'need_peer',groups:[],issues:[
		{...ends[1],reason:'scheduled_off'},{...ends[0],reason:'no_peer'}]};
	await live.fn();
	assert.match(both.textContent,/Living Room \(5 GHz, Slot 3\).*Off by schedule/);
	assert(!both.textContent.includes('↔'));
	assert.equal(rows().length,1);
	living.networks=[high];
	statusOverride.roaming_preflight=paired;
	living.scheduled_off=[];
	await live.fn();
	assert(pairs());
	living.connected=false;
	await live.fn();
	assert(!pairs() && !both.textContent.includes('Living Room'));
	assert.match(both.textContent,/second access point/);
	living.connected=true;
	await live.fn();
	assert(pairs());
	[...timers].at(-1).fn();
	assert(!pairs() && !both.textContent);
	await live.fn();
	await testSelectedPair(tab,pane,live,true);
	flip(0);flip(1);flip(2);
	assert(!pairs());
	inspect(false);
	assert(['k','v','r','other'].every(k=>hint(k).hidden && hint(k).textContent===''));
	simple();
	assert(!networks());
	statusOverride=prior;
	await live.fn();
	assert.deepEqual(state(),untouched);
}

async function testSelectedPair(tab,pane,live,canEdit) {
	const {details,hint,inspect,simple}=roamingPanel(pane);
	const checks=pane.querySelectorAll('input').filter(n=>n.type==='checkbox');
	assert.equal(checks.length,canEdit?3:0);
	assert(checks.every(c=>c.checked));
	const unchanged=()=>[actionCalls,configReads,saves,applies,eventCalls.length,profileRequests,
		networkReads,polls.length,JSON.stringify(config)];
	const before=unchanged(), prior=statusOverride;
	let reads=statusReads;
	const poll=async data=>{
		statusOverride=data;
		await live.fn();
		assert.equal(statusReads,++reads);
	};
	const hall='Hall', room='Living Room', other='Storage';
	const model='xap3000gi-v1-20211209', edition='xap3000gi-v2-20230209', stub='xap1800gi-v1-20211202';
	const service=(slot,extra={})=>({slot,ssid:'Lab',vlan:19,security:1,auth:2,...extra});
	const low=service('radio1_wlan1'), high=service('radio2_wlan3'), second=service('radio1_wlan4');
	const guest=service('radio2_wlan2',{ssid:'Guest',security:4,auth:3});
	const ap=(name,build,networks)=>({...profileAP(name,build),session:17,networks});
	const devices=[
		ap(hall,model,[low,high,guest]),ap(other,stub,[low,high]),
		ap(room,edition,[high,second,guest]),ap('Office',model,[low])
	];
	const member=(device,w)=>({device,slot:w.slot});
	const groups=[
		[member(0,low),member(0,high),member(1,low),member(2,high),member(2,second)],
		// Same public fields, separate controller-confirmed services.
		[member(1,high),member(3,low)],
		[member(0,guest),member(2,guest)]
	];
	const frame=(devices,groups)=>({instance:'test-controller',devices,events:[],discovery_only:false,
		sessions:devices.map(({identity})=>({identity,idle_seconds:10})),
		roaming_preflight:{state:'candidate',groups,issues:[]}});
	const data=frame(devices,groups), original=JSON.stringify(data);
	const region=label=>[...details.walk()].find(n=>n.role==='region' && n['aria-label']===label);
	const review=()=>region('Selected pair');
	const targets=()=>region('Matching peers');
	const sources=()=>region('Two-AP WLAN check');
	const scope=pane.querySelectorAll('details').find(n=>n.querySelector('summary').textContent==='Shared setting scope');
	const showScope=open=>{
		if (open) {
			pane.button('View shared scope').click();
			assert(scope.open && scope.querySelector('summary').focused);
		} else scope.open=false;
		scope.toggle();
	};
	const filterScope=value=>{
		const filter=scope.querySelector('select');
		filter.value=value;
		filter.onchange();
	};
	const inventory=()=>scope.querySelector('tbody').children.map(tr=>tr.children.map(n=>n.textContent));
	const row=label=>review().querySelector('tbody').children.find(tr=>tr.firstChild.textContent===label);
	const cells=label=>row(label)?.children.slice(1).map(n=>n.textContent);
	const action=(list,label,name,slot)=>{
		const match=list.querySelector('tbody').children.filter(tr=>tr.children[1].textContent===name && tr.children[2].textContent===slot);
		assert.equal(match.length,1,name);
		const control=match[0].button(label);
		assert(control['aria-label'].includes(name) && control['aria-label'].includes(slot));
		return control;
	};
	const pick=()=>action(sources(),'Use as source','Hall (2.4 GHz, Slot 1)','Lab').click();
	const compare=()=>action(targets(),'Compare','Living Room (5 GHz, Slot 3)','Lab').click();
	const select=()=>{pick();compare();};
	const flip=i=>{checks[i].checked=!checks[i].checked;checks[i].change();};
	inspect(false);
	await poll(data);
	assert.match(hint('other').textContent,/Hall.*↔.*Storage/);
	assert.match(hint('r').textContent,/Storage.*ignores fast handoff/);
	assert.match(hint('r').textContent,/Guest.*WPA3/);
	inspect(true);
	pick();
	assert(!sources() && !review() && !hint('other').textContent.includes('↔'));
	assert.deepEqual(targets().querySelector('tbody').children.map(r=>r.children[1].textContent),[
		'Storage (2.4 GHz, Slot 1)','Living Room (5 GHz, Slot 3)','Living Room (2.4 GHz, Slot 4)']);
	assert(details.querySelector('h4').focused);
	compare();
	assert(review() && !targets() && !sources());
	assert(details.querySelector('h4').focused);
	assert.equal(details.querySelector('h4').textContent,'Selected pair');
	assert.deepEqual(review().querySelectorAll('th').map(n=>n.textContent),['Evidence','Source','Peer']);
	assert.match(cells('Access point')[0],/^Hall \(2.4 GHz, Slot 1\)/);
	assert.match(cells('Access point')[1],/^Living Room \(5 GHz, Slot 3\)/);
	assert.deepEqual(cells('Network name (SSID)'),['LabVLAN 19','LabVLAN 19']);
	assert.deepEqual(cells('Configured security'),['WPA2-PSK','WPA2-PSK']);
	assert(cells('Firmware comparison').every(t=>t.includes('Exact inventory match')));
	assert(cells('Join product and revision (81)')[1].endsWith('V2.0'));
	assert.deepEqual(cells('802.11k (E41)'),['Neighbor Report bit','Neighbor Report bit']);
	assert(cells('802.11v (E42)').every(t=>/Main BSS required.*retry after the client declines/.test(t)));
	assert.deepEqual(cells('802.11r (E43)'),['Verify FT suite','Verify FT suite']);
	assert(cells('Hardware tests').every(t=>/E41 Untested.*E42 Untested.*E43 Untested/.test(t)));
	assert.match(details.textContent,/peer BSSID.*service intact.*FT authentication and reassociation/);
	assert.match(hint('other').textContent,/Hall.*→.*Living Room.*Matching configuration only/);
	const advice=()=>['k','v','r','other'].map(k=>hint(k).textContent).join(' ');
	assert(!/Office|Storage|Guest|WPA3|ignores fast handoff|test-controller|network mode/i.test(details.textContent+advice()));
	assert(!details.querySelector('strong') && !hint('other').querySelector('strong'));
	assert(!view.settingsActions || view.settingsActions.hidden);
	assert(!pane.button('Apply') && !pane.button('Save'));
	if (canEdit) {
		flip(0);flip(1);
		assert(!/E41|E42|refusal/.test(details.textContent));
		assert(row('802.11r (E43)'));
		flip(2);
		assert(!review() && !advice().trim());
		flip(1);
		assert(row('802.11v (E42)') && !/E41|E43/.test(details.textContent));
		flip(0);flip(1);
		assert(row('802.11k (E41)') && !/E42|E43/.test(details.textContent));
		flip(1);flip(2);
	}
	const expected=review().textContent;
	assert(!scope.querySelector('table'));
	assert.match(pane.textContent,/A shared setting can reach other APs and WLANs/);
	await checkSharedScope();
	async function checkSharedScope() {
		// Remove the example peer from the candidate group. The selected
		// pair and its advice must stay separate from every scope filter.
		const wide=structuredClone(data);
		const [a,b,c,d]=wide.devices;
		b.networks=[{...low,ssid:'Archive'}];
		b.scheduled_off=['radio2_wlan6'];
		d.connected=false;
		d.networks=[{...low,ssid:'Former'}];
		const pending=ap('Studio',model,[{...high,ssid:'Setup'}]);
		pending.provision_status='pending';
		wide.devices.push(pending,{...pending,identity:'detected',name:'Unadopted',status:'pending',connected:false});
		wide.sessions=[a,b,c,pending].map(({identity})=>({identity,idle_seconds:2}));
		wide.roaming_preflight={state:'candidate',groups:[
			groups[0].filter(r=>r.device!==1),groups[2]],issues:[
			{device:1,slot:low.slot,reason:'ssid'},{device:1,slot:b.scheduled_off[0],reason:'scheduled_off'},
			{device:4,reason:'pending'}]};
		assert(profiles.preflight(wide));
		await poll(wide);
		assert.equal(review().textContent,expected);
		showScope(true);
		const locate=(ap,part)=>inventory().find(r=>r[1].startsWith(ap) && r[2].includes(part));
		const storage=()=>locate(other,'Archive');
		const headers=()=>scope.querySelectorAll('th').map(n=>n.textContent);
		assert.equal(scope.querySelector('h4').textContent,'Managed APs and WLANs');
		assert.equal(inventory().length,10);
		assert.match(scope.textContent,/Join bit 25 is required.*Bit 18.*Bit 53/);
		assert.match(scope.textContent,/cannot confirm the controller record or delivery.*remain unknown/);
		assert(!/Unadopted|test-controller|network mode/i.test(scope.textContent));
		assert(!scope.querySelector('strong'));
		assert.deepEqual(headers().slice(-3),['802.11k','802.11v','802.11r']);
		assert.match(locate(hall,'Slot 1')[1],/Source/);
		assert.match(locate(room,'Slot 3')[1],/Peer/);
		assert.match(locate(hall,'Guest')[1],/Same AP/);
		assert.match(locate(hall,'Guest')[6],/main BSS for BTM advertising/);
		assert.match(locate(room,'Guest')[2],/5 GHz.*Confirmed assignment/);
		assert.equal(locate(room,'Guest').at(-1),'Forced off if SAE is active');
		assert.match(storage()[1],/Other AP/);
		assert.match(storage()[2],/2.4 GHz.*Confirmed assignment/);
		assert.match(storage()[3],/Possible recipient.*Flag 18 is clear/);
		assert.deepEqual(storage().slice(5),['RRM setting only','Per-WLAN scope unknown','FT setter has no effect']);
		assert.equal(locate(other,'Off by schedule').at(-1),'Unknown');
		assert.match(locate('Studio','Setup')[2],/Waiting for provisioning/);
		assert.match(locate('Office','Former')[2],/Offline/);
		assert(locate('Office','Former').slice(3).every(v=>v==='Unknown'));
		for (const [value,count] of [['outside',8],['same',4],['other',4],['possible',9],['2',6]]) {
			filterScope(value);
			assert.equal(inventory().length,count,value);
		}
		filterScope('other');
		assert(!inventory().some(r=>r[1].includes(hall) || r[1].includes(room)));
		const search=scope.querySelector('input');
		search.value='Archive';search.oninput();
		assert.equal(inventory().length,1);
		if (canEdit) {
			flip(1);flip(2);
			assert.deepEqual(headers().slice(5),['802.11k']);
			assert(!/FT setter|Flag 18|Main BSS/.test(storage().join(' ')));
			flip(1);flip(0);
			assert.deepEqual(headers().slice(5),['802.11v']);
			flip(2);flip(1);
			assert.deepEqual(headers().slice(5),['802.11r']);
			flip(0);flip(1);
		}
		const saved=b.roaming_join;
		b.roaming_join={...saved,control25:false};
		await poll(wide);
		assert.equal(inventory().length,1);
		assert.equal(scope.querySelector('input'),search);
		assert.match(storage()[3],/Join bit 25 is clear/);
		assert.match(storage()[4],/Differs from this build.*25/);
		assert(storage().slice(5).every(s=>s==='Conflicting evidence'));
		b.roaming_join=null;
		await poll(wide);
		assert.equal(storage()[3],'Join flags missing');
		assert.equal(storage().at(-1),'FT setter has no effect');
		b.roaming_join={...saved,ft18:true,extra53:false};
		b.firmware=profileAP(other,'xap1800gi-v1-20220704').firmware;
		await poll(wide);
		assert.equal(storage()[3],'Possible recipient');
		assert.match(storage()[4],/Related build only.*Inference only/);
		assert(storage().slice(5).every(s=>s==='Unknown'));
		assert.equal(review().textContent,expected);
		assert(!/Archive|Storage|Guest|Former|Studio/.test(advice()));
		// All managed APs offline still need review. Remove the obsolete
		// pair filters and invalidate even an open disclosure on expiry.
		await poll({...wide,devices:wide.devices.map(p=>({...p,connected:false})),sessions:[],
			roaming_preflight:{state:'need_peer',groups:[],issues:[]}});
		assert(!review() && !scope.hidden && inventory().length===10);
		assert(inventory().every(r=>r[3]==='Unknown' && r.at(-1)==='Unknown'));
		assert(!scope.textContent.includes('Outside the pair'));
		[...timers].at(-1).fn();
		assert(scope.hidden && !scope.querySelector('table') && !pane.textContent.includes('Archive'));
		await poll({...data,roaming_preflight:null});
		assert(!scope.hidden && !scope.querySelector('p').hidden);
		assert(inventory().every(r=>r.at(-1)==='Unknown'));
		await poll({error:'Controller unavailable'});
		assert(scope.hidden && !scope.querySelector('table'));
		await poll({...data,discovery_only:true});
		assert(scope.hidden && !scope.querySelector('table'));
		await poll(data);
		assert(!review() && sources() && !scope.textContent.includes('Archive'));
		assert.equal(scope.querySelector('p').hidden,true);
		if (canEdit) {
			flip(0);flip(1);flip(2);
			assert(scope.hidden && !scope.querySelector('table'));
			flip(0);flip(1);flip(2);
			assert(!scope.hidden && inventory().length===9);
		}
		showScope(false);
		assert(!scope.querySelector('table'));
		select();
		assert.equal(review().textContent,expected);
	}
	const next=structuredClone(data);
	next.devices.reverse();
	for (const ap of next.devices) ap.networks.reverse();
	next.sessions.reverse();
	next.roaming_preflight.groups.reverse();
	for (const g of next.roaming_preflight.groups)
		for (const ref of g.reverse()) ref.device=next.devices.length-1-ref.device;
	next.devices[2].roaming_join=null;
	next.devices[2].session++;
	await poll(next);
	assert.equal(review().textContent,expected);
	// Losing the example peer leaves the chosen pair and its evidence intact.
	const fewer=frame([devices[0],devices[2]],[
		[member(0,low),member(0,high),member(1,high),member(1,second)],
		[member(0,guest),member(1,guest)]
	]);
	await poll(fewer);
	assert.equal(review().textContent,expected);
	assert.equal(statusReads,reads);
	inspect(false);
	simple();
	assert.match(advice(),/Hall.*→.*Living Room/);
	tab('plan').click();
	await poll(data);
	tab('roaming').click();
	pane.button('View pair in diagnostics').click();
	details.toggle();
	assert.equal(review().textContent,expected);
	details.button('Change peer').click();
	action(targets(),'Compare','Living Room (2.4 GHz, Slot 4)','Lab').click();
	assert.match(cells('Access point')[1],/^Living Room \(2.4 GHz, Slot 4\)/);
	details.button('All assignments').click();
	assert(!review() && sources());
	// Firmware observations change independently of assignment confirmation.
	// A related build, a missing Join and a flag conflict all need different advice.
	select();
	const changed=edit=>{
		const current=structuredClone(data);
		edit(current,current.devices[2]);
		return current;
	};
	const replaceBuild=build=>changed((s,peer)=>{
		const {model,hardware,capabilities,firmware,roaming_join}=profileAP(room,build);
		Object.assign(peer,{model,hardware,capabilities,firmware,roaming_join});
	});
	await poll(replaceBuild(stub));
	assert.deepEqual(cells('802.11k (E41)'),['Neighbor Report bit','RRM setting only']);
	assert.match(cells('802.11v (E42)')[1],/Per-WLAN scope unknown.*can retry/);
	assert.deepEqual(cells('802.11r (E43)'),['Verify FT suite','No effect']);
	assert.match(hint('r').textContent,/Living Room.*ignores fast handoff/);
	await poll(replaceBuild('xap1800gi-v1-20220704'));
	assert.match(cells('Firmware comparison')[1],/Related build only.*Inference only.*1\.0\.9.*1\.0\.11/);
	assert.equal(cells('802.11r (E43)')[1],'Unknown');
	assert(!cells('802.11v (E42)')[1].includes('can retry'));
	assert.match(cells('Hardware tests')[1],/E41 Unknown.*E42 Unknown.*E43 Unknown/);
	await poll(replaceBuild('ap1200gi-v3-20200812'));
	assert.match(cells('802.11v (E42)')[1],/Unknown.*refusal does not confirm/);
	assert.equal(cells('802.11r (E43)')[1],'Unknown');
	await poll(changed((s,peer)=>peer.roaming_join=null));
	assert.equal(cells('Join flags (50)')[1],'Unknown');
	assert.match(cells('Firmware comparison')[1],/Exact inventory match/);
	assert.match(hint('other').textContent,/Living Room.*Only the software version/);
	await poll(changed((s,peer)=>peer.capabilities.source='discovery'));
	assert.equal(cells('Join product and revision (81)')[1],'Unknown');
	assert.match(cells('Firmware comparison')[1],/Join product or revision missing/);
	assert.match(cells('Join flags (50)')[1],/18 \(Bit set\)/);
	assert.equal(cells('802.11k (E41)')[1],'Unknown');
	await poll(changed((s,peer)=>peer.roaming_join.control25=false));
	assert.match(cells('Join flags (50)')[1],/Differs from this build \(25\)/);
	for(const key of ['802.11k (E41)','802.11v (E42)','802.11r (E43)'])
		assert.equal(cells(key)[1],'Conflicting evidence');
	await poll(changed((s,peer)=>peer.hardware='1.0'));
	assert.match(cells('Firmware comparison')[1],/Product or revision mismatch/);
	assert.equal(cells('802.11r (E43)')[1],'Conflicting evidence');
	await poll(data);
	assert.equal(review().textContent,expected);
	details.button('All assignments').click();
	action(sources(),'Use as source','Hall (5 GHz, Slot 2)','Guest').click();
	targets().button('Compare').click();
	assert(cells('802.11r (E43)').every(t=>t==='Forced off if SAE is active'));
	assert(!/Verify FT suite|Storage/.test(review().textContent));
	assert.match(hint('r').textContent,/Guest.*WPA3/);

	// Changing both ends together still invalidates the old selection. A
	// different service can have the same visible SSID, VLAN and auth.
	const wpa=changed(s=>{for(const i of [0,2]) Object.assign(s.devices[i].networks.at(-1),{security:1,auth:1});});
	await poll(wpa);
	assert(!review() && !targets());
	assert.match(advice(),/Selection cleared/);
	action(sources(),'Use as source','Hall (5 GHz, Slot 2)','Guest').click();
	targets().button('Compare').click();
	assert(cells('802.11r (E43)').every(t=>t==='Forced off for WPA1 only'));
	await poll(data);
	const split=changed(s=>{
		const [one,two]=s.roaming_preflight.groups;
		[one[3],two[1]]=[two[1],one[3]];
	});
	assert(profiles.preflight(split));
	const lost=async next=>{
		await poll(next);
		assert(!review() && !targets() && !pane.button('Change peer'));
		assert(!advice().includes('↔') && !advice().includes('→'));
		await poll(data);
		assert(!review() && !targets() && sources());
		assert.match(hint('other').textContent,/Selection cleared/);
	};
	select();
	await lost(split);
	pick();
	await lost(changed(s=>s.devices[0].session++));
	select();
	tab('plan').click();
	await poll(changed((s,peer)=>peer.provision_status='pending'));
	await poll(data);
	tab('roaming').click();
	assert(!review() && sources() && /Selection cleared/.test(advice()));
	select();
	inspect(false);
	[...timers].at(-1).fn();
	await poll(data);
	inspect(true);
	assert(!review() && !targets() && sources());
	pane.button('Show all advice').click();
	assert.match(hint('other').textContent,/Hall.*↔.*Storage/);
	if (canEdit) {
		for (const edit of [
			s=>s.instance='other-controller',s=>delete s.instance,s=>delete s.sessions,
			(s,peer)=>peer.session++, (s,peer)=>delete peer.session, (s,peer)=>peer.session=0,
			s=>s.sessions[0].idle_seconds=121, s=>s.config_reload={result:'failed'},
			(s,peer)=>peer.connected=false, (s,peer)=>peer.provision_status='failed',
			(s,peer)=>peer.scheduled_off=[high.slot], (s,peer)=>peer.schedule_deferred=true,
			(s,peer)=>peer.apply_slots[high.slot]={op:'set',ssid:'Lab',state:'pending'},
			s=>s.roaming_preflight.groups[0].pop(), s=>delete s.roaming_preflight,
			s=>s.discovery_only=true
		]) {
			select();
			await lost(changed(edit));
		}
		select();
		await lost({error:'Connection refused'});
		select();
		flip(0);flip(1);flip(2);
		await poll(split);
		await poll(data);
		flip(0);flip(1);flip(2);
		assert(!review() && /Selection cleared/.test(advice()));
		pane.button('Show all advice').click();
	} else {
		// Many slots per AP still use one row per assignment. Only the
		// selected group is searched, and only one page gets buttons.
		const many=Array.from({length:32},(_,i)=>ap('Zone '+i,model,
			Array.from({length:14},(_,j)=>service('radio'+(j<7?1:2)+'_wlan'+(j%7+1)))));
		const batch=frame(many,[many.flatMap((a,i)=>a.networks.map(w=>member(i,w)))]);
		await poll(batch);
		assert.equal(sources().querySelectorAll('button').length,10);
		sources().button('Use as source').click();
		const matching=details.querySelector('section');
		assert.equal(matching.querySelector('.pipit-results').textContent,'Results '+(many.length-1)*14);
		assert.equal(targets().querySelectorAll('button').length,10);
		const query=matching.querySelector('input');
		query.value='Zone '+(many.length-1);
		query.oninput();
		assert.equal(matching.querySelector('.pipit-results').textContent,'Results 14 / '+(many.length-1)*14);
		matching.button('Next').click();
		assert.equal(targets().querySelectorAll('button').length,4);
		await poll(batch);
		assert.equal(targets().querySelectorAll('button').length,4);
		action(targets(),'Compare',query.value+' (5 GHz, Slot 7)','Lab').click();
		assert(cells('Access point')[1].startsWith(query.value+' (5 GHz, Slot 7)'));
		assert.equal(review().querySelectorAll('th').length,3);
		showScope(true);
		filterScope('outside');
		assert.equal(scope.querySelector('.pipit-results').textContent,'Results '+(many.length*14-2)+' / '+many.length*14);
		assert.equal(inventory().length,10);
		scope.button('Next').click();
		assert.equal(inventory()[0][0],'11');
		showScope(false);
		details.button('All assignments').click();
	}
	assert.equal(JSON.stringify(data),original);
	assert.equal(statusReads,reads);
	assert.deepEqual(unchanged(),before);
	inspect(false);
	await poll(prior);
	inspect(true);
}

async function testRoaming(monitor) {
	const pane = [...monitor.walk()].find(n=>n.id==='pipit-panel-roaming');
	const {details,hint,simple,inspect}=roamingPanel(pane);
	const tabs = [...monitor.walk()].filter(n=>n.role==='tab');
	assert.deepEqual(tabs.map(t=>t.textContent),['Overview','Access points','Roaming','Channel planner','Clients','Events']);
	const live = polls.at(-1), reads = statusReads;
	assert.equal(polls.length,1);
	tabs[2].click();
	assert(!pane.hidden && view.settingsActions.hidden);
	assert.equal(pane.querySelectorAll('h3')[0].textContent,'Roaming');
	assert.equal(pane.querySelectorAll('a').length,0);
	assert(pane.textContent.includes('Waiting for a managed access point'));
	const rows = label=>[...pane.walk()].find(n=>n.role==='region' && n['aria-label']===label)
		?.querySelector('tbody').children.map(tr=>tr.children.map(td=>td.textContent));
	assert(!rows('AP compatibility') && details.hidden);
	assert.equal(profileRequests,0);
	for (const response of [{ok:false},{ok:true,json:()=>({})},{ok:true,json:()=>{throw Error();}}])
		assert.equal(await loadProfiles(async()=>response).load(),null);
	assert.equal(statusReads,reads);
	const ap = (identity,name)=>({identity,name,status:'adopted',connected:true,driver:'modern',
		profiles:[],stations:[],networks:[],radios:[],model:'Test AP'});
	const a = {...profileAP('Hall','xap1800gi-v1-20211202'),identity:'AP1'}, b = ap('AP2','Study');
	const move = {mac:'02:00:00:00:00:12',name:'Phone',evidence:'join',mapped:true,slot:'radio2_wlan1',
		ssid:'Lab',movement:{ap:a.identity,slot:'radio1_wlan1',count:3,age:181}};
	b.stations=[move,{...move,mac:'02:00:00:00:00:13',name:'Tablet',rssi:-78,weak:true,movement:{...move.movement,ap:b.identity,count:1,age:0}},
		...['left','sample','unmapped','incomplete'].map((name,i)=>({...move,mac:'ignored'+i,name,
			evidence:i<2 ? name : 'join',mapped:i!==2,movement:i===3 ? {count:1} : move.movement}))];
	a.neighbor_reports=[trigger,{...trigger,element:89},{...trigger,age:120,radio:3},neighbors,
		{...neighbors,neighbor_type:6,with_samples:1,samples:2,rssi_min:-54,rssi_max:-51}];
	b.neighbor_reports=[{...trigger,age:0,station_rows:0,observations:0,with_neighbors:0,
			source_match:0,source_unknown:0,source_elsewhere:0,rssi_min:null,rssi_max:null},
		{...trigger,age:24}, {...neighbors,age:-1}];
	const offline = {...ap('AP3','Offline'),connected:false,neighbor_reports:[trigger],stations:[move]};
	statusOverride={discovery_only:false,devices:[a,b,offline],events:[{identity:move.mac,title:'Moved to AP2',time:1}]};
	const before = JSON.stringify(statusOverride);
	await live.fn();
	await live.fn();
	assert.equal(statusReads,reads+2);
	assert.equal(JSON.stringify(statusOverride),before);
	simple();
	assert(!details.hidden && !rows('AP compatibility') && !rows('Roaming triggers (88)'));
	assert.match(hint('r').textContent,/Hall.*ignores fast handoff/);
	assert(!hint('r').querySelector('strong'));
	assert.match(hint('other').textContent,/Study.*Compatibility is unknown/);
	assert(!pane.textContent.includes('Slot 1'));
	assert.equal(pane.querySelectorAll('table').length,1);
	inspect(true);
	assert.equal(statusReads,reads+2);
	assert.deepEqual(rows('Roaming triggers (88)'),[
		['1','Hall','1','7','1','3','-74 … -60','119','Details'],['2','Study','1','0','0','0','–','0','Details']]);
	assert.deepEqual(rows('RRM neighbor measurements (93)'),[
		['1','Hall','2','5','2','0','0','–','0','Details'],['2','Hall','2','6','2','1','2','-54 … -51','0','Details']]);
	assert.deepEqual(signalLevels(pane),[2,3,4,4]);
	assert.deepEqual(rows('Recent moves'),[
		['1','TabletLab','Study2.4 GHz to 5 GHz','Just now','Details'],
		['2','PhoneLab','Hall to Study2.4 GHz to 5 GHz','3 min ago','Details']]);
	assert.equal(profileRequests,1);
	const support = rows('AP compatibility');
	assert.equal(support.length,2);
	assert.match(support[0][2],/ignores both enable and disable/);
	assert.match(support[0][3],/18 \(Bit clear\)25 \(Bit set\)53 \(Bit set\)/);
	assert.equal(support[1][3],'Unknown');
	assert.equal(support[0][5],'Untested');
	assert.equal(support[1][5],'Unknown');
	assert.match(pane.textContent,/Read-only preview.*Current roaming settings are unknown/);
	const movement=pane.querySelectorAll('section').find(n=>n.firstChild?.textContent.startsWith('Recent moves'));
	assert(pane.querySelectorAll('input').every(n=>n.type==='search'));
	assert(pane.button('Movement history').hidden);
	assert(pane.button('Show all advice').hidden);
	assert(pane.querySelectorAll('button').every(n=>n===pane.button('Movement history') || n===pane.button('Show all advice') ||
		['Details','Next','Previous','View all in diagnostics','View shared scope'].includes(n.textContent)));
	details.button('Details').click();
	const active = dialogPanes().find(n=>!n.hidden);
	assert.equal(active['data-tab'],'observations');
	assert(active.textContent.includes('AP and slot match'));
	const filter = movement.querySelector('select');
	assert(filter.parentNode.parentNode.hidden); // Compact table until paging is necessary.
	movement.button('Details').click();
	assert.match(modal.textContent,/Observed moves1.*Previous access pointStudy/);
	assert.deepEqual(signalLevels(modal),[1]);
	assert(modal.textContent.includes('Latest signal-78 dBm (Weak)'));
	filter.value='ap'; filter.onchange();
	assert.deepEqual(rows('Recent moves').map(r=>r[1]),['PhoneLab']);
	movement.button('Details').click();
	assert.match(modal.textContent,/Current slotradio2_wlan1.*Previous access pointHall.*Previous slotradio1_wlan1/);
	filter.value='slot'; filter.onchange();
	assert.deepEqual(rows('Recent moves').map(r=>r[1]),['TabletLab']);
	filter.value=''; filter.onchange();
	assert.equal(call,undefined);
	assert.equal(configReads,0);
	assert.equal(polls.length,1);
	assert.equal(timers.size,1);
	tabs[3].click();
	await live.fn();
	[...timers][0].fn();
	tabs[2].click();
	assert(pane.textContent.includes('Resume LuCI polling to refresh roaming data.'));
	assert(!pane.textContent.includes('Phone') && !rows('Roaming triggers (88)') && !rows('RRM neighbor measurements (93)'));
	await live.fn();
	assert.equal(rows('Recent moves').length,2);
	tabs[3].click();
	// A later snapshot replaces the last change, even with an older event log.
	a.neighbor_reports=[{...neighbors,age:120}];
	b.neighbor_reports=[];
	a.stations=[{...move,slot:'radio1_wlan1',movement:{ap:b.identity,slot:move.slot,count:4,age:1}}];
	b.stations=[];
	await live.fn();
	tabs[2].click();
	assert(pane.textContent.includes('No recent roaming triggers'));
	assert.deepEqual(rows('Recent moves'),[['1','PhoneLab','Study to Hall5 GHz to 2.4 GHz','Just now','Details']]);
	a.stations=[];
	await live.fn();
	assert(!rows('Recent moves') && pane.textContent.includes('No moves recorded'));
	assert.deepEqual(rows('AP compatibility'),support);
	assert.equal(statusReads,reads+6);
	// Only the ten visible records get row controls. Filtering applies to all pages.
	b.stations=Array.from({length:11},(_,i)=>({...move,name:'Device '+i,
		mac:'02:00:00:00:01:'+String(i).padStart(2,'0'),movement:{...move.movement,age:i}}));
	await live.fn();
	assert.equal(rows('Recent moves').length,10);
	assert(!filter.parentNode.parentNode.hidden);
	movement.button('Next').click();
	assert.deepEqual(rows('Recent moves').map(row=>row[1]),['Device 10Lab']);
	const query=movement.querySelector('input');
	query.value='Device 5'; query.oninput();
	assert.deepEqual(rows('Recent moves').map(row=>row[1]),['Device 5Lab']);
	query.value=''; query.oninput();
	b.stations=[10,59,60,3599,3600,86400].map((age,i)=>({...move,name:'Station '+i,mac:'station-'+i,
		movement:{...move.movement,age,ap:i===5?'gone':a.identity}}));
	await live.fn();
	assert.deepEqual(rows('Recent moves').map(r=>r[3]),['10 sec ago','59 sec ago','1 min ago','59 min ago','1 hr ago','1 d ago']);
	assert.match(rows('Recent moves').at(-1)[2],/Previous AP unknown/);
	assert(!pane.textContent.includes('gone'));
	inspect(false);
	simple();
	// Shared advice stays compact. Large diagnostic lists stay searchable,
	// even with a single observer and no management permissions.
	statusOverride.devices=Array.from({length:12},(_,i)=>({
		...profileAP('Office '+i,'xap3000gi-v1-20211209'),
		neighbor_reports:[trigger,neighbors],networks:[{slot:'radio1_wlan1',ssid:'Guest',vlan:0,security:4,auth:3}]
	}));
	statusOverride.roaming_preflight={state:'candidate',issues:[],groups:[
		statusOverride.devices.map((_,device)=>({device,slot:'radio1_wlan1'}))]};
	await live.fn();
	simple();
	assert.match(hint('other').textContent,/Guest.*Office 0.*↔.*Office 1.*Matching configuration only/);
	assert.match(hint('v').textContent,/Office 0 and 11 more/);
	assert.match(hint('r').textContent,/Office 0 \(Guest, .*and 11 more/);
	assert(!pane.textContent.includes('Office 11'));
	const more=pane.button('View all in diagnostics');
	assert(!more.hidden);
	const readsBefore=statusReads;
	more.click();
	assert(details.open && details.querySelector('summary').focused);
	details.toggle();
	for (const title of ['Two-AP WLAN check','AP compatibility','WLAN compatibility','Roaming triggers (88)','RRM neighbor measurements (93)']) {
		const group=details.querySelectorAll('section').find(n=>n.firstChild?.textContent.startsWith(title));
		assert.equal(group.firstChild.textContent,title);
		assert.equal(rows(title).length,10);
		group.button('Next').click();
		assert.deepEqual(rows(title).map(r=>r[0]),['11','12']);
		const search=group.querySelector('input');
		search.value='Office 11'; search.oninput();
		assert.equal(group.firstChild.textContent,title);
		assert.equal(group.querySelector('.pipit-results').textContent,'Results 1 / 12');
		assert.equal(rows(title).length,1);
		assert.match(rows(title)[0][1],/Office 11/);
	}
	assert.equal(statusReads,readsBefore);
	await live.fn();
	assert.equal(rows('Two-AP WLAN check').length,1);
	assert.match(rows('Two-AP WLAN check')[0].at(-1),/Office 0 \(2.4 GHz, Slot 1\)/);
	assert.equal(rows('Roaming triggers (88)').length,1);
	// Changing inventory groups only filters the display. The peer outside
	// this group must remain part of the existing service comparison.
	const ungrouped=statusOverride;
	statusOverride={...ungrouped,ap_groups:[{id:'g1',name:'Second floor'}],
		devices:ungrouped.devices.map((a,i)=>({...a,ap_group:i===11?'g1':'default'}))};
	await live.fn();
	for (const title of ['Two-AP WLAN check','AP compatibility','WLAN compatibility','Roaming triggers (88)','RRM neighbor measurements (93)']) {
		const section=details.querySelectorAll('section').find(n=>n.firstChild?.textContent===title);
		const input=section.querySelector('input');
		input.value=''; input.oninput();
		const filter=section.querySelectorAll('select').find(n=>n['aria-label']==='AP group');
		filter.value='g1'; filter.onchange();
		assert.equal(rows(title).length,1);
		assert(rows(title)[0].includes('Second floor'));
	}
	assert.match(rows('Two-AP WLAN check')[0].at(-1),/Office 0 \(2.4 GHz, Slot 1\)/);
	statusOverride=ungrouped;
	await live.fn();
	assert.equal(rows('Two-AP WLAN check').length,10);
	assert.equal(polls.length,1);
	assert.equal(profileRequests,1);
	assert.equal(call,undefined);
	assert.equal(configReads,0);
	await testSelectedPair(id=>tabs.find(t=>t.id==='pipit-tab-'+id),pane,live,false);
	statusOverride={error:'Connection refused'};
	await live.fn();
	assert(!rows('Recent moves') && !pane.textContent.includes('Office 11'));
	assert(details.hidden && !details.querySelector('table') && hint('v').hidden);
}

(async () => {
	const acl=JSON.parse(fs.readFileSync('luci-app-pipit/root/usr/share/rpcd/acl.d/luci-app-pipit.json'));
	assert(!acl['luci-app-pipit'].read.uci);
	assert(!acl['luci-app-pipit'].read.ubus.pipit.includes('action'));
	assert.deepEqual(acl['luci-app-pipit'].read.ubus.pipit,['status','associations','events','activity']);
	assert.deepEqual(acl['luci-app-pipit'].write.ubus.pipit,['action','port_preview']);
	assert.deepEqual(acl['pipit-settings'].read.uci,['pipit']);
	assert.deepEqual(acl['pipit-settings'].write.ubus.pipit,['batch_review']);
	assert(!acl['pipit-settings'].read.ubus);
	const product = id => catalogRaw.products.find(p => p.id===id);
	const index = catalog.createIndex(catalogRaw);
	assert.equal(index.products.size,246);
	assert.equal(index.lookup.size,181);
	const lookup = model => catalog.match(index,model);
	const wall = lookup('TL-AP306I-PoE');
	assert.equal(wall.selectedId,910);
	assert.equal(wall.icon,'wall-two');
	assert.deepEqual(wall.dimensions,[86,87.5,33]);
	assert.deepEqual(wall.rates,[{band:2400,radio:null,mbps:300}]);
	const ceiling = lookup(product(1706).model);
	assert.deepEqual(ceiling.candidateIds,[1706,1782]);
	assert.equal(ceiling.selectedId,null);
	assert.equal(ceiling.edition,null);
	assert.equal(ceiling.buttonListed,null);
	assert.equal(ceiling.icon,'ceiling-rings');
	assert.equal(ceiling.marketingClass,'AX1800');
	assert.deepEqual(ceiling.rates.map(r=>r.mbps),[574,1201]);
	assert.equal(lookup(product(1706).listing).edition,'standard');
	assert.equal(lookup(product(1706).listing).selectedId,1706);
	const mesh = lookup(product(1782).model+'易展版');
	assert.deepEqual(mesh.candidateIds,[1706,1782]);
	assert.equal(mesh.selectedId,1782);
	assert.equal(mesh.edition,'mesh');
	assert.equal(mesh.buttonListed,true);
	assert.equal(lookup(product(2872).listing).edition,'turbo');
	assert.deepEqual(lookup(product(3113).model).rates,[{band:5000,radio:1,mbps:5765}]);
	assert.deepEqual(lookup(product(2410).model).rates,[]);
	assert.deepEqual(lookup(product(3949).model).rates,[]);
	assert.deepEqual(lookup(product(4565).model),{candidateIds:[4565],selectedId:null,conflict:true});
	assert.equal(lookup('TL-XAP1807GC'),null);
	const alias1807='TL-XAP1807GC-PoEDC', canonical1807=product(1706).model;
	assert.equal(canonical1807,'TL-XAP1807GC-PoE/DC');
	assert.equal(catalog.displayModel(alias1807),canonical1807);
	// Static build cautions are independent of the optional icon/catalog data.
	const xap18 = {model:'TL-XAP1800GI-PoE',hardware:'1.0',firmware:'1.0.9 Build 20211202 Rel.58279'};
	const wifi5 = {model:'TL-AP1200GI-PoE',hardware:'3.0',firmware:'1.0.4 Build 20200812 Rel.43255'};
	for (const [ap,model_id] of [[xap18,26701133],[wifi5,1649372156],...[alias1807,canonical1807].map(model=>
		[{model,hardware:'1.0',firmware:'1.0.7 Build 20211202 Rel.60892'},1323088867])]) {
		assert(catalog.needsTemplateCheck(ap));
		const caps = {model_id,hardware:ap.hardware};
		assert(catalog.needsTemplateCheck({...ap,capabilities:caps}));
		for (const patch of [{model:ap.model+' 易展版'},{hardware:'2.0'},{firmware:ap.firmware+'0'},
			{firmware:''},{model:undefined},{capabilities:{...caps,hardware:'2.0'}},{capabilities:{...caps,model_id:0}}])
			assert(!catalog.needsTemplateCheck({...ap,...patch}));
	}
	assert(!catalog.needsTemplateCheck({...xap18,firmware:'1.0.11 Build 20220704 Rel.57012'}));
	assert(!catalog.needsTemplateCheck({...xap18,model:'TL-XAP3000GI-PoE'}));
	assert.equal(catalog.displayModel(canonical1807),canonical1807);
	assert.equal(catalog.displayModel('XAP1807GC-PoEDC 易展版 V2.0'),'XAP1807GC-PoE/DC 易展版 V2.0');
	for(const other of ['TL-XAP9907GC-PoEDC',alias1807+'2','prefix '+alias1807])
		assert.equal(catalog.displayModel(other),other);
	assert.deepEqual(lookup(alias1807),lookup(canonical1807));
	const iconFor = model => catalog.iconFor(index,model);
	assert.equal(lookup(' tl-ap306i - POE V3.0 ').selectedId,910);
	assert.equal(lookup('TL-xap1807gc-poedc').selectedId,null);
	assert.equal(lookup('tl-xap1807gc-poe / dc 易展版 V2').selectedId,1782);
	assert.equal(lookup(product(1706).listing.toLowerCase()).selectedId,1706);
	for (const p of catalogRaw.products)
		assert(lookup(p.model.toLowerCase()).candidateIds.includes(p.id));
	assert.equal(iconFor('TL-XAP1807GC'),'ceiling-rings');
	assert.equal(iconFor('ap306i'),'wall-two');
	assert.equal(iconFor('TL-XAP9907GC-PoE/DC'),'ceiling-rings');
	assert.equal(iconFor('TL-XAP9906GC'),'ceiling-square');
	assert.equal(iconFor('TL-XAP9900GI'),'wall-edge');
	assert.equal(iconFor('TL-AP1205I'),null);
	assert.equal(iconFor('TL-XAP9999XX'),null);
	assert.equal(iconFor(product(4565).model),null);
	assert.equal(catalog.iconFor(null,'TL-XAP1807GC'),null);
	for (const name of ['TL-XAP9907GC-PoE/DC','TL-AP306I-PoE Plus','foo TL-AP306I-PoE','TL-AP306I-PoE2','AP306I']) {
		assert.equal(lookup(name),null);
	}
	assert.equal(iconFor('foo TL-AP306I-PoE'),null);
	assert.equal(iconFor('TL-AP306I-PoE Plus'),null);
	assert.equal(lookup('constructor'),null);
	assert.equal(lookup('unlisted <img src=x>'),null);
	assert.equal(catalog.createIndex({schema_version:2}),null);
	assert.equal(catalog.match(null,wall.model),null);
	const iconDir = resourceRoot + 'pipit/ap-catalog/icons/';
	const referencedIcons = [...new Set(catalogRaw.products.map(p => p.icon))].sort();
	assert.deepEqual(referencedIcons.map(key=>key+'.svg'),fs.readdirSync(iconDir).sort());
	assert.equal(referencedIcons.length,16);
	const genericPath = 'pipit/ap-generic.svg';
	assert(fs.readFileSync(resourceRoot+'pipit/dashboard.css','utf8').includes('url("ap-generic.svg")'));
	for (const icon of [...referencedIcons, null]) {
		const path = icon ? catalog.iconPath(icon) : genericPath;
		if (icon) assert.equal(path,'pipit/ap-catalog/icons/'+icon+'.svg');
		const svg = fs.readFileSync(resourceRoot+path,'utf8');
		const svgTags = Array.from(svg.matchAll(/<\/?([a-zA-Z][a-zA-Z0-9]*)/g),m=>m[1]);
		assert(svgTags.length>2 && svgTags.every(tag=>['svg','rect','circle','ellipse','path'].includes(tag)));
		assert(!/\b(?:href|on\w+)=|url\(/i.test(svg));
	}
	assert.equal(catalog.iconPath('../wall-two'),null);
	const unavailable = loadCatalogModule(async () => { throw Error('missing'); });
	assert.equal(unavailable.load(),unavailable.load());
	assert.equal(await unavailable.load(),null);
	assert.equal(await loadCatalogModule(async()=>({ok:false})).load(),null);
	assert.equal(await loadCatalogModule(async()=>({ok:true,json(){throw Error('invalid');}})).load(),null);
	admin = false;
	data.config_reload = {result:'failed'};
	data.allowlist_active=true;
	data.temporary_blocks=[{mac:'02:00:00:00:00:ac',seconds:20}];
	const monitor = await view.render();
	assert.equal(fields.length,0);
	assert.equal(configReads,0);
	assert.equal(networkReads,0);
	assert(!monitor.button('Manage'));
	assert.equal(portCalls.length,0);
	assert(monitor.textContent.includes('Client allowlist active'));
	assert(monitor.textContent.includes('Temporary blocks'));
	assert(!monitor.button('Remove temporary block'));
	delete data.allowlist_active;
	delete data.temporary_blocks;
	assert.equal(catalogRequests,0);
	assert([...monitor.walk()].some(n => n.role === 'status' &&
		n.children.includes('Pipit could not finish reloading settings. Check the system log before retrying.')));
	delete data.config_reload;
	assert(!monitor.textContent.includes('Reported capabilities'));
	monitor.button('Details').click();
	assert(!modal.button('Adopt AP'));
	assert(modal.button('Close'));
	const report = modal;
	assert(JSON.stringify(report).includes('Unverified discovery'));
	const radioTables = () => modal.querySelector('.pipit-radio-report').querySelectorAll('table')
		.map(t=>t.querySelectorAll('tr').map(row=>row.children.map(cell=>cell.textContent)));
	assert.deepEqual(radioTables()[1],[['Features','2.4 GHz'],['WPA3','No']]);
	assert(!JSON.stringify(report).includes('11ax'));
	// Overview requests icons even before the Access points tab opens.
	statusOverride={devices:[{...data.devices[0],status:'adopted',model:alias1807}],events:[]};
	await polls.at(-1).fn();
	assert(monitor.querySelector('.pipit-topology').textContent.includes(canonical1807));
	assert.equal(statusOverride.devices[0].model,alias1807);
	const pendingIcon=monitor.querySelector('.pipit-device-icon');
	assert(pendingIcon.firstChild.class.includes('generic'));
	assert.equal(catalogRequests,1);
	await testRoaming(monitor);
	statusOverride=undefined;
	delete data.devices[0].capabilities;
	assert(![...monitor.walk()].some(n => n['data-tab']==='controller'));
	admin = true;
	const stations = data.devices[0].stations;
	const multicast = Array(6).fill('01').join(':');
	const candidates = [
		{mac:'02:00:00:00:00:AB',name:'Laptop',ip:'192.0.2.11'},
		{mac:'02:00:00:00:00:ab',evidence:'left'},
		{mac:multicast}, {mac:Array(6).fill('00').join(':')}, {}
	];
	data.devices[0].stations=candidates;
	const tree = await view.render();
	for (const key of ['allow_mac','deny_mac'])
		assert.deepEqual(optionsByName[key].keylist,['02:00:00:00:00:ab']);
	data.devices[0].stations=stations;
	const panel = key => [...tree.walk()].find(n => n.id === 'pipit-panel-'+key);
	const tab = key => [...tree.walk()].find(n => n.id === 'pipit-tab-'+key);
	assert.equal(tab('overview')['aria-selected'],'true');
	assert.equal(panel('controller').hidden,true);
	assert.equal(panel('overview').firstChild.class,'cbi-section pipit-overview');
	assert(!panel('controller').textContent.includes('Configured'));
	assert.deepEqual(optionsByName.interface.keylist,['eth0','br-lan','br-guest']);
	const bindingRow=key=>[...panel('controller').walk()].find(el=>el['data-name']===key);
	const boundDevice=()=>bindingRow('_resolved_device').firstChild.firstChild;
	assert(!bindingRow('interface').hidden && bindingRow('_resolved_device').hidden);
	const networkHelp=()=>bindingRow('network').querySelector('.cbi-value-description');
	assert.equal(bindingRow('network').firstChild.children[1],networkHelp());
	assert.match(networkHelp().textContent,/logical interface.*wired APs.*Network → Interfaces.*lan.*device and IPv4 address.*Use direct device.*Linux device.*br-lan/);
	for (const [name,expected] of [['lan','br-lan'],['guest','br-guest'],['missing','Unavailable']]) {
		config.main.network=name;
		await view.handleReset();
		assert(networkHelp() && !networkHelp().hidden && !bindingRow('network').hidden);
		assert.equal(config.main.network,name);
		assert(bindingRow('interface').hidden && !bindingRow('_resolved_device').hidden);
		assert(boundDevice().disabled);
		assert.equal(boundDevice().value,expected);
	}
	delete config.main.network;
	await view.handleReset();
	assert(!bindingRow('interface').hidden && bindingRow('_resolved_device').hidden);
	assert.equal(routerCalls,0);
	assert.equal([...tree.walk()].filter(n=>n.role==='tablist').length,1);
	assert.equal(tab('overview').parentNode.class,'cbi-tab');
	assert.equal(tab('aps').parentNode.class,'cbi-tab-disabled');
	assert.equal(tab('aps').tag,'a');
	assert(!tree.textContent.includes('Router resources'));
	assert(!tree.textContent.includes('Interface traffic'));
	assert.deepEqual(Object.keys(acl['luci-app-pipit'].read.ubus),['pipit']);
	tab('overview').keydown({key:'ArrowRight',preventDefault() {}});
	assert.equal(tab('aps')['aria-selected'],'true');
	assert(tab('aps').focused);
	assert.equal(catalogRequests,1);
	const injectedModel = '<test>';
	const currentAP = data.devices[0];
	currentAP.model = product(1706).model;
	currentAP.capabilities = {source:'join',model_id:1706,hardware:'4.0',mesh:true,trunk:false,radios:[
		{band_ghz:'2.4',max_ssids:2,max_stations:8,min_tx_power:3,max_tx_power:20,wpa3:false}
	]};
	await polls.at(-1).fn();
	assert(!panel('aps').textContent.includes('Reported capabilities'));
	tree.button('Details').click();
	assert(!modal.textContent.includes('Hardware reference'));
	finishCatalogRequest({ok:true,json:()=>catalogRaw});
	await catalog.load();
	await new Promise(resolve=>setImmediate(resolve));
	assert.match(pendingIcon.firstChild.style,/ceiling-rings\.svg/);
	assert(modal.textContent.includes('Edition unconfirmed'));
	assert(modal.textContent.includes('AX1800'));
	assert(modal.textContent.includes('Published PHY rates'));
	assert.deepEqual(radioTables()[1],[['Features','2.4 GHz'],['WPA3','No']]);
	assert.deepEqual(modal.querySelector('.pipit-report-info').children.map(pair=>pair.children.map(n=>n.textContent)),[
		['Report source','DTLS join'],['Model ID','1706'],['Hardware revision','4.0'],['Mesh','Yes'],['Trunk','No']
	]);
	assert.deepEqual(radioTables()[0],[['Radio limits','2.4 GHz'],['Max SSIDs','2'],['Max clients','8'],
		['TX range','3–20'],['TX / RX streams','—']]);
	assert(!modal.textContent.includes('Mesh button'));
	assert(modal.textContent.includes('Reported capabilities'));
	assert(modal.textContent.includes('Hardware reference'));
	const sample={age:0,radios:[{radio:1,channel:11,load_pct:30,retry_pct:0,loss_pct:2,up_kbps:32,down_kbps:64}],
		wlans:[{radio:1,wlan:3,clients:256,up_kbps:42,down_kbps:80}],associated:1,failed:0,auth_failed:0,dhcp_failed:0};
	const originalConnected=currentAP.connected;
	currentAP.connected=true;
	currentAP.statistics=sample;
	const originalRadios=currentAP.radios, priorConfigured=currentAP.configured;
	currentAP.radios=[{radio:1,channel:'6',reported_channel:11,channel_match:false}];
	currentAP.configured=true;
	currentAP.reconciliation=[{slot:'radio1_wlan1',desired:true,action:'set',result:'confirmed',reported_clients:0}];
	currentAP.rate_history=[[1705000111,125,444],[1705000171,256,900]];
	currentAP.warnings=[{code:'radio_limit',source:'join',band_ghz:'2.4',reported:8,requested:32}];
	currentAP.declined_requests=2;
	currentAP.scheduled_off=['radio1_wlan2'];
	currentAP.recovery={ready:false,set:['radio1_wlan1'],delete:['radio1_wlan2']};
	currentAP.provision_failure={step:'wireless',completed:1,skipped:2,code:3};
	currentAP.neighbor_reports=[trigger,neighbors,{...neighbors,age:120},{...trigger,element:89}];
	currentAP.multi_link_requests=[{mld:'02:00:00:00:00:ab',age:5,links:[
		{radio:1,wlan:1,peer:'02:00:00:00:00:cd',rssi:-51},
		{radio:2,wlan:3,peer:'02:00:00:00:00:ef',rssi:-63}]}];
	await polls.at(-1).fn();
	tree.button('Details').click();
	assert.deepEqual(dialogTabs().map(t=>t.textContent),['Overview','Diagnostics','Traffic','Radio observations','Multi-link requests']);
	dialogTabs()[3].click();
	const observations=dialogPanes()[3];
	assert(!observations.hidden && observations.textContent.includes('Roaming triggers (88)'));
	assert(observations.textContent.includes('RRM neighbor measurements (93)'));
	assert(observations.textContent.includes('cannot confirm a steering decision'));
	assert(observations.textContent.includes('AP and slot match') && observations.textContent.includes('Different AP or slot'));
	assert(observations.textContent.includes('confirmed before this event'));
	assert(observations.textContent.includes('cannot confirm stock admission decisions'));
	assert.equal(observations.querySelectorAll('button').length,0);
	assert.deepEqual(signalLevels(observations),[2,3]);
	assert.deepEqual(observations.querySelectorAll('tbody').map(t=>t.querySelectorAll('tr')
		.map(row=>row.children.map(cell=>cell.textContent))),[
		[['1','7','1','3','-74 … -60','0','-96','119']],[['1','4','1','2']],[['2','5','2','0','0','–','0']]
	]);
	dialogTabs()[2].click();
	assert(!dialogPanes()[2].hidden && dialogPanes()[2].textContent.includes('AP traffic history'));
	assert(modal.textContent.includes('Provisioning stopped') && modal.textContent.includes('Wireless settings'));
	assert(modal.textContent.includes('Association requests declined this session 2'));
	assert(modal.textContent.includes('Reported channel') && modal.textContent.includes('Different'));
	currentAP.radios=originalRadios;
	currentAP.configured=priorConfigured;
	assert(modal.textContent.includes('Recovery preview') && modal.textContent.includes('Outside schedule'));
	assert(modal.textContent.includes('WLAN status') && modal.textContent.includes('Acknowledged'));
	assert(modal.textContent.includes('AP traffic history') && modal.textContent.includes('444'));
	assert(modal.textContent.includes('32 / 8'));
	delete currentAP.reconciliation;
	delete currentAP.rate_history;
	delete currentAP.warnings;
	delete currentAP.scheduled_off;
	delete currentAP.recovery;
	delete currentAP.provision_failure;
	delete currentAP.declined_requests;
	assert(modal.textContent.includes('AP statistics') && modal.textContent.includes('WLAN ID'));
	assert(modal.textContent.includes('256') && modal.textContent.includes('DHCP failures'));
	assert(modal.textContent.includes('Multi-link requests'));
	assert(modal.textContent.includes('02:00:00:00:00:cd') && modal.textContent.includes('02:00:00:00:00:ef'));
	assert(modal.textContent.includes('-63'));
	assert.deepEqual(signalLevels(dialogPanes()[4]),[4,3]);
	delete currentAP.multi_link_requests;
	delete currentAP.statistics;
	// Missing or inconsistent counts stay distinct from a measured zero.
	currentAP.neighbor_reports=[{...trigger,source_match:undefined},{...trigger,radio:2,source_unknown:3},
		{...trigger,radio:3,source_match:0,source_elsewhere:0,source_unknown:7}];
	tree.button('Details').click();
	assert.deepEqual(dialogPanes().at(-1).querySelectorAll('tbody')[1].querySelectorAll('tr')
		.map(row=>row.children.map(cell=>cell.textContent)),[
		['1','–','–','–'],['2','–','–','–'],['3','0','0','7']
	]);
	currentAP.neighbor_reports=[{...trigger,age:120},{...neighbors,age:-1},{...trigger,element:89}];
	tree.button('Details').click();
	assert(!dialogTabs().some(t=>t.textContent==='Radio observations'));
	currentAP.neighbor_reports=[{...neighbors,with_samples:1,samples:1,rssi_min:-83,rssi_max:-83}];
	tree.button('Details').click();
	assert(modal.textContent.includes('RRM neighbor measurements (93)') && modal.textContent.includes('-83'));
	assert(!modal.textContent.includes('Roaming triggers (88)'));
	currentAP.connected=false;
	tree.button('Details').click();
	assert(!dialogTabs().some(t=>t.textContent==='Radio observations'));
	delete currentAP.neighbor_reports;
	currentAP.connected=originalConnected;
	const reported = currentAP.capabilities;
	delete currentAP.capabilities;
	tree.button('Details').click();
	await new Promise(resolve=>setImmediate(resolve));
	assert(!dialogTabs().some(t=>['Traffic','Multi-link requests'].includes(t.textContent)));
	assert(!modal.textContent.includes('Reported capabilities'));
	assert(modal.textContent.includes('Hardware reference'));
	currentAP.capabilities = reported;
	currentAP.capabilities.radios[0].ax = false;
	tree.button('Details').click();
	await new Promise(resolve=>setImmediate(resolve));
	assert(!modal.textContent.includes('574 Mbps'));
	assert(modal.textContent.includes('1201 Mbps'));
	assert.deepEqual(radioTables()[1],[['Features','2.4 GHz'],['802.11ax','No'],['WPA3','No']]);
	reported.radios.push({band_ghz:'5',max_ssids:4,max_stations:32,min_tx_power:2,max_tx_power:20,ax:true,ac:true});
	tree.button('Details').click();
	assert.deepEqual(radioTables()[1],[['Features','2.4 GHz','5 GHz'],['802.11ac','—','Yes'],
		['802.11ax','No','Yes'],['WPA3','No','—']]);
	reported.radios.pop();
	assert.equal([...panel('aps').walk()].find(n=>n.class==='pipit-ap-icon').style,
		'mask-image:url("/luci-static/resources/pipit/ap-catalog/icons/ceiling-rings.svg")');
	assert.equal(catalogRequests,1);
	currentAP.model=alias1807;
	await polls.at(-1).fn();
	assert(panel('aps').querySelector('.pipit-ap-model').textContent.includes(canonical1807));
	tree.button('Details').click();
	assert(modal.textContent.includes(canonical1807));
	assert.equal(currentAP.model,alias1807);
	currentAP.model='TL-XAP9907GC';
	await polls.at(-1).fn();
	tree.button('Details').click();
	await new Promise(resolve=>setImmediate(resolve));
	assert.match(modal.querySelector('.pipit-ap-icon').style,/ceiling-rings\.svg/);
	assert(!modal.textContent.includes('Hardware reference'));
	assert(modal.textContent.includes('Reported capabilities'));
	currentAP.model=injectedModel;
	delete currentAP.capabilities;
	await polls.at(-1).fn();
	assert([...panel('aps').walk()].some(n=>n.class==='pipit-ap-icon pipit-ap-icon-generic'));
	tab('controller').click();
	assert.equal(panel('controller').hidden,false);
	let footers=0;
	view.super = (method,args) => {
		assert.equal(method,'addFooter');
		assert.deepEqual(args,[]);
		footers++;
		return E('div',{},[E('button',{},['Save & Apply'])]);
	};
	view.addFooter();
	view.addFooter();
	assert.equal(footers,1);
	assert.equal(view.settingsActions.textContent,'Save & Apply');
	assert(!view.settingsActions.hidden);
	tab('wireless').click();
	assert(!view.settingsActions.hidden);
	tab('aps').click();
	assert(view.settingsActions.hidden && panel('controller').inert);
	assert(!panel('aps').button('Download events'));
	assert(panel('events').button('Download events').disabled);
	const heading = [...tree.walk()].find(n => n.tag === 'h2');
	const logo = heading.children[0];
	assert.equal(logo.tag, 'img');
	assert.equal(logo.alt, '');
	assert.equal(heading.children[1], 'Pipit AP Controller');
	assert.deepEqual(fs.readFileSync('luci-app-pipit/htdocs' + logo.src),
		fs.readFileSync('design/pipit/pipit.svg'));
	assert.equal(optionsByName.allow_mac.validate('main',['02:00:00:00:00:ab']),true);
	assert.notEqual(optionsByName.allow_mac.validate('main',['02:00:00:00:00:ab','02:00:00:00:00:ab']),true);
	const checkDeny=values=>optionsByName.deny_mac.validate('main',values);
	assert.equal(checkDeny(['02:00:00:00:00:AB']),true);
	for(const invalid of [[Array(6).fill('01').join(':')],[Array(6).fill('00').join(':')],['02:00:00:00:00:AB','02:00:00:00:00:ab']])
		assert.notEqual(checkDeny(invalid),true);
	assert(['network','discovery_only','dtls_version','warn2','reboot_time'].every(k=>fields.includes(k)));
	const oldAP = {...currentAP};
	Object.assign(currentAP,wifi5,{capabilities:{hardware:wifi5.hardware,model_id:1649372156,source:'discovery',
		radios:[{band_ghz:'2.4',max_ssids:8,max_stations:32,min_tx_power:1,max_tx_power:10,default_tx_power:10,
			real_min_tx_power:3,real_max_tx_power:17,real_default_tx_power:17},
			{band_ghz:'5',max_ssids:8,max_stations:50,min_tx_power:1,max_tx_power:10,ac:true}]}});
	await polls.at(-1).fn();
	tree.button('Details').click();
	const caution = 'Modern wireless template (element 118)';
	assert(modal.textContent.includes(caution));
	assert.deepEqual(radioTables()[0].slice(3,5),[
		['TX range','1–10, Default 10','1–10'],['Additional TX range','3–17, Default 17','—']]);
	assert.deepEqual(radioTables()[1],[['Features','2.4 GHz','5 GHz'],['802.11ac','—','Yes']]);
	assert(modal.textContent.includes('units are unverified'));
	tree.button('Manage').click();
	const mode = [...modal.walk()].find(n=>n.id==='pipit-field-driver');
	assert.equal(mode.value,'probe');
	mode.value='modern';
	previewOverride = {commands:[{command:'wlan',element:99,security:3,vlan:0}]};
	await modal.button('Preview').click();
	assert(!modal.textContent.includes(caution));
	modal.button('Back').click();
	previewOverride = undefined;
	await modal.button('Preview').click();
	assert.deepEqual(call,['preview','AP1','modern']);
	assert(modal.textContent.includes(caution));
	assert(modal.textContent.includes('Unverified discovery'));
	modal.button('Back').click();
	await modal.button('Adopt AP').click();
	assert(modal.textContent.includes(caution));
	assert.deepEqual(call,['preview','AP1','modern']);
	modal.button('Dismiss').click();
	mode.value='legacy';
	await modal.button('Adopt AP').click();
	assert(!modal.textContent.includes(caution));
	assert.deepEqual(call,['preview','AP1','modern']);
	for (const key of [...Object.keys(wifi5),'capabilities']) delete currentAP[key];
	Object.assign(currentAP,oldAP);
	await polls.at(-1).fn();
	tree.button('Manage').click();
	await modal.button('Preview').click();
	assert.deepEqual(call,['preview','AP1','probe']);
	assert(!modal.textContent.includes(caution));
	assert(JSON.stringify(modal).includes('Unverified discovery'));
	assert(JSON.stringify(modal).includes('The radio reports no WPA3 support'));
	assert(modal.textContent.includes('Wi-Fi 7 reported'));
	assert(modal.textContent.includes('802.11b/g/n/ax') && modal.textContent.includes('20 MHz') && modal.textContent.includes('TX power level 6'));
	assert(modal.textContent.includes('OFDMA On') && modal.textContent.includes('Client limit 128'));
	tree.button('Manage').click();
	data.devices[0].status = 'adopted';
	await modal.button('Adopt AP').click();
	assert.deepEqual(call, ['adopt','AP1','probe']);
	data.devices[0].driver='probe';
	tree.button('Manage').click();
	assert.equal(modal.button('LED on'),undefined);
	assert(modal.button('Rename'));
	assert.equal(modal.button('Factory reset'),undefined);
	const diagnosticAP = data.devices[0];
	const priorConnection = diagnosticAP.connected;
	diagnosticAP.connected = false;
	diagnosticAP.dtls = {attempts:1, failures:1, timeouts:0,
		last_failure:{attempt:1,state:'failed',stage:'certificate',reason:'certificate',alert:48,
			alert_from:'ap',client_version:'DTLSv1.2',elapsed_ms:320,retransmits:1}};
	await polls.at(-1).fn();
	assert(panel('aps').textContent.includes('DTLS handshake failed'));
	tree.button('Details').click();
	assert(modal.textContent.includes('Certificate rejected'));
	assert(modal.textContent.includes('Alert from AP'));
	assert(modal.textContent.includes('320 ms'));
	tree.button('Manage').click();
	assert(dialogPanes().some(g=>!g.hidden && g.textContent.includes('DTLS handshake')));
	diagnosticAP.connected = priorConnection;
	diagnosticAP.dtls.attempts++;
	diagnosticAP.dtls.current = {state:'established',stage:'finished',client_version:'DTLSv1.2',elapsed_ms:24,retransmits:0};
	data.devices[0].driver='modern';
	data.devices[0].hardware='3.0';
	data.devices[0].firmware='1.2.3 Lab';
	data.devices[0].transport={version:'DTLSv1.2',cipher:'ECDHE-RSA-AES256-GCM-SHA384'};
	data.devices[0].provision_status='confirmed';
	data.devices[0].apply_status='failed';
	await polls.at(-1).fn();
	const applied=panel('aps').querySelector('tbody').firstChild.children.at(-2);
	assert.equal(applied.firstChild.firstChild,'modern');
	assert.equal(applied.querySelector('small').textContent,'confirmed');
	assert(!applied.textContent.includes('failed'));
	data.devices[0].observed_radios=[{radio:2,state:2,cause:3}];
	diagnosticAP.connected=true;
	const portActions=()=>[actionCalls,configReads,saves,applies];
	const beforePorts=portActions();
	for (const [ports,expected] of [
		[undefined,'No reliable'],[{join:0,discovery:1},'disagree'],
		[{join:'private'},'Malformed report'],[{join:'duplicate'},'Duplicate report'],
		[{join:0,discovery:'invalid'},'Malformed report'],[{join:255},'unsupported'],
		[{join:0,profile_conflict:true},'hardware revision'],
		[{discovery:0},'inferred'],[{firmware:2},'inferred'],[{join:2},'Current Join']
	]) {
		diagnosticAP.ethernet_ports=ports;
		await polls.at(-1).fn();
		tree.button('Manage').click();
		assert.equal(dialogTabs()[2].textContent,'Ethernet ports');
		dialogTabs()[2].click();
		const inventory=dialogPanes()[2];
		assert(!inventory.hidden && inventory.textContent.includes(expected),inventory.textContent);
		assert(!/private|LAN 1/.test(inventory.textContent));
		for (const tag of ['input','select','button']) assert(!inventory.querySelector(tag));
	}
	// Use the existing poll to refresh an open dialog. Dropping or adding
	// the tab must preserve unsaved choices in the other panels.
	const portMode=[...modal.walk()].find(n=>n.id==='pipit-field-driver');
	portMode.value='probe';
	const portCount=()=>dialogPanes()[2].querySelectorAll('td')[1]?.textContent;
	assert.equal(portCount(),'2');
	diagnosticAP.ethernet_ports={join:3};
	await polls.at(-1).fn();
	assert.equal(portCount(),'3');
	assert.equal(dialogPanes()[2].hidden,false);
	for (const snapshot of [
		{...data,devices:[]},
		{...data,devices:[{...diagnosticAP,model:'Replacement'}]},
		{...data,devices:[{...diagnosticAP,awaiting_discovery:true}]},
		{...data,devices:[{...diagnosticAP,status:'pending'}]},
		{...data,instance:'restarted'},
		{...data,discovery_only:true},
		{...data,discovery_only:undefined},
		{error:'Unavailable'}
	]) {
		statusOverride=snapshot;
		await polls.at(-1).fn();
		assert(dialogPanes()[2].textContent.includes('No reliable'));
		assert.equal(portCount(),undefined);
	}
	statusOverride=undefined;
	await polls.at(-1).fn();
	assert.equal(portCount(),'3');
	[...timers].at(-1).fn();
	assert(dialogPanes()[2].textContent.includes('No reliable'));
	diagnosticAP.ethernet_ports={join:0};
	await polls.at(-1).fn();
	assert.equal(dialogTabs()[2].textContent,'Diagnostics');
	assert.equal(dialogPanes()[2].hidden,false);
	diagnosticAP.ethernet_ports={join:2};
	await polls.at(-1).fn();
	assert.equal(dialogTabs()[2].textContent,'Ethernet ports');
	assert.equal(dialogPanes()[3].hidden,false);
	assert.equal(portCount(),'2');
	assert(modal.contains(portMode));
	assert.equal(portMode.value,'probe');
	assert.deepEqual(portActions(),beforePorts);
	await testPortEditor(diagnosticAP,polls.at(-1));
	assert.deepEqual(portActions(),beforePorts);
	for (const lang of ['zh_Hans','zh_Hant']) {
		const po=fs.readFileSync('luci-app-pipit/po/'+lang+'/pipit.po','utf8');
		dialogLanguage=new Map([...po.matchAll(/^msgid "(.+)"\nmsgstr "(.+)"$/gm)].map(m=>[m[1],m[2]]));
		tree.button('Manage').click();
		assert.equal(dialogTabs()[2].textContent,dialogLanguage.get('Ethernet ports'));
		assert(dialogPanes()[2].textContent.includes(dialogLanguage.get('Current Join')));
		assert.equal(dialogPanes()[2].querySelectorAll('td')[1].textContent,'2');
		const example=dialogPanes()[2].querySelector('details');
		example.open=true;
		await example.toggle();
		assert(example.button(dialogLanguage.get('Preview changes')).disabled);
		for (const key of ['Mode','VLAN ID','Default LAN','Access VLAN','Try an offline example'])
			assert(example.textContent.includes(dialogLanguage.get(key)));
		for (const message of ['Malformed report','Duplicate report','Reports disagree about the AP model or hardware revision.'])
			assert(dialogLanguage.get(message));
		dialogLanguage.clear();
	}
	diagnosticAP.ethernet_ports={join:0};
	diagnosticAP.connected=false;
	await polls.at(-1).fn();
	tree.button('Manage').click();
	assert.equal(dialogTabs()[2].textContent,'Ethernet ports');
	diagnosticAP.connected=true;
	await polls.at(-1).fn();
	tree.button('Manage').click();
	assert(modal.button('Reapply configuration'));
	const groups = dialogPanes();
	assert.deepEqual(groups.map(g=>g['data-tab-title']),
		['General settings','Assigned wireless networks','Diagnostics','Maintenance']);
	assert.deepEqual(groups.map(g=>g.hidden),[false,true,true,true]);
	dialogTabs()[2].click();
	assert(!groups[2].hidden);
	assert(groups[2].textContent.includes('Reported firmware'));
	assert(groups[2].textContent.includes('Handshake completed'));
	assert(groups[2].textContent.includes('Last failed attempt #1'));
	assert(!panel('aps').textContent.includes('DTLS handshake failed'));
	delete diagnosticAP.dtls;
	assert(groups[3].button('Factory reset'));
	delete diagnosticAP.ethernet_ports;
	diagnosticAP.connected=priorConnection;
	assert(modal.button('Radio overrides'));
	assert(JSON.stringify(modal).includes('AP-reported radio state'));
	assert(JSON.stringify(modal).includes('Administrative setting'));
	await modal.button('LED on').click();
	assert.deepEqual(call, ['led','AP1','on']);
	modal.button('Factory reset').click();
	assert(modal.button('Factory reset').disabled);
	const identity=modal.querySelector('input');
	identity.value='wrong'; identity.oninput();
	assert(modal.button('Factory reset').disabled);
	identity.value='AP1'; identity.oninput();
	assert(!modal.button('Factory reset').disabled);
	modal.button('Dismiss').click();
	assert.equal(call[0], 'led');
	assert.equal(modal.button('Check vendor firmware'), undefined);
	assert(JSON.stringify(modal).includes('Reported firmware'));
	const negotiated=modal.querySelectorAll('td').find(n=>n.firstChild?.firstChild==='DTLSv1.2');
	assert.equal(negotiated.querySelector('small').textContent,'ECDHE-RSA-AES256-GCM-SHA384');
	assert(JSON.stringify(modal).includes('1.2.3 Lab'));
	assert(JSON.stringify(modal).includes('3.0'));
	const names = [...tree.walk()].filter(e=>e.role==="tabpanel").map(e=>e['data-tab']);
	// Network mode belongs only to "plan", never to the preview or Controller.
	// Keep "plan" and Channel planner until automatic power management ships,
	// then rename to Radio optimization (射频调优 / 射頻調校) in all catalogs.
	assert.deepEqual(names,['overview','aps','wireless','roaming','plan','radio','clients','events','controller']);
	assert.equal(tab('plan').textContent,'Channel planner');
	assert.equal(tab('roaming').textContent,'Roaming');
	tab('wireless').click();
	assert(!view.settingsActions.hidden);
	tab('wireless').keydown({key:'ArrowRight',preventDefault() {}});
	assert(!panel('roaming').hidden && view.settingsActions.hidden);
	assert(!panel('roaming').button('Calculate preview'));
	await testPreview(tab,panel('roaming'),polls.at(-1));
	assert.equal(polls.length,2);
	tab('roaming').keydown({key:'ArrowRight',preventDefault() {}});
	assert(!panel('plan').hidden && view.settingsActions.hidden);
	for (const [key,title] of [['overview','Controller status'],['aps','Access points'],['wireless','Wireless networks'],
		['roaming','Roaming'],['plan','Channel planner'],['radio','Radio overrides']]) {
		const section = panel(key).firstChild;
		assert(section.class.includes('cbi-section'));
		assert.equal(section.firstChild.tag,'h3');
		assert.equal(section.firstChild.textContent,title);
	}
	const live = polls.at(-1);
	const finder = [...panel('aps').walk()].find(e=>e.type==='search');
	finder.focus();
	assert([...panel('aps').walk()].find(n=>n.id===finder.list).children.some(o=>o.value==='AP1'));
	finder.value='missing'; finder.oninput();
	assert.equal(panel('aps').querySelector('h3').textContent,'Access points');
	assert.equal(panel('aps').querySelector('.pipit-results').textContent,'Results 0 / 1');
	assert.equal(tree.button('Manage'),undefined);
	finder.value='ap1'; finder.oninput();
	assert(tree.button('Manage'));
	const calc=tree.button('Calculate preview');
	assert(calc.disabled);
	data.devices[0].radios=[{radio:1,channel:'11',limit:'16'}];
	await live.fn();
	assert(calc.disabled);
	data.devices[0].connected=true;
	tab('plan').click();
	assert.equal(live.interval,10);
	await live.fn();
	assert(!calc.disabled);
	const expiry = [...timers].at(-1);
	assert.equal(expiry.delay,30000);
	await live.fn();
	assert(!timers.has(expiry));
	// Pausing LuCI stops network polls. The local preview must still expire.
	[...timers].at(-1).fn();
	assert(calc.disabled);
	assert(panel('plan').textContent.includes('Resume LuCI polling to recalculate.'));
	await live.fn();
	assert(!calc.disabled);
	const inputs=[...panel('plan').walk()].filter(n=>n.name==='pipit-pool-0-false');
	assert.deepEqual(inputs.filter(n=>n.checked).map(n=>n.value),['1','6','11']);
	inputs.forEach(el=>{el.checked=false;});
	inputs[0].change();
	assert(calc.disabled);
	tree.button('Restore defaults').click();
	calc.click();
	assert(panel('plan').textContent.includes('Preview only'));
	assert(panel('plan').textContent.includes('TX level trial'));
	assert(!panel('plan').textContent.includes('At least 75%'));
	const originalStations=data.devices[0].stations;
	data.devices[0].stations=Array.from({length:12},()=>({slot:'radio1_wlan1',mapped:true,evidence:'join'}));
	await live.fn();
	calc.click();
	assert(panel('plan').textContent.includes('At least 75%'));
	data.devices[0].stations=originalStations;
	data.devices[0].stations.push({slot:'radio1_wlan1'});
	await live.fn();
	assert(!panel('plan').textContent.includes('Preview only'));
	assert.equal(saves,0);
	await modal.button('Save default').click();
	assert.equal(call[0],'default_led');
	tab('overview').click();
	const reportClient = (age,rate,extra={})=>({slot:'radio1_wlan1',ssid:'Lab',metrics_age:age,
		metrics:{up_kbps:rate,down_kbps:rate*2},...extra});
	statusOverride={events:[],devices:[
		{...data.devices[0],name:'Lobby',source_ip:'192.0.2.11',configured:true,stations:[reportClient(0,30,{rssi:-55,name:'Phone',vlan:20,since:100,ipv6:'2001:db8::ac',mac:'02:00:00:00:00:ac',mapped:true,evidence:'join',
			movement:{ap:data.devices[0].identity,slot:'radio2_wlan1',count:1,age:2},alternative_slot:'radio2_wlan1'}),reportClient(119,50,{vlan:0}),reportClient(120,99,{vlan:'0'}),
			reportClient(null,77),reportClient(5,55,{evidence:'left'}),{slot:'radio1_wlan1'}]},
		{...data.devices[0],identity:'AP1-office',name:'Office',source_ip:'192.0.2.12',connected:false,stations:[reportClient(1,77)]},
		{...data.devices[0],identity:'AP1-study',name:'Study',statistics:{...sample,age:120},radios:[{}],stations:[reportClient(2,0)]}
	]};
	await live.fn();
	const topology=panel('overview').querySelector('.pipit-topology');
	const branch=topology.querySelector('details');
	assert.deepEqual(signalLevels(topology),[]);
	branch.open=true;
	branch.toggle();
	assert.deepEqual(signalLevels(topology),[4]);
	const sampleStation=statusOverride.devices[0].stations[0];
	sampleStation.rssi=-78;
	sampleStation.weak=true;
	await live.fn();
	assert.equal(panel('overview').querySelector('.pipit-topology'),topology);
	assert.deepEqual(signalLevels(topology),[1]);
	assert(topology.textContent.includes('-78 dBm (Weak)'));
	sampleStation.rssi=null;
	await live.fn();
	assert.deepEqual(signalLevels(topology),[]);
	branch.open=false;
	branch.toggle();
	sampleStation.rssi=-55;
	sampleStation.weak=false;
	await live.fn();
	assert.deepEqual(signalLevels(topology),[]);
	const radioHeadings=()=>panel('aps').querySelector('thead').firstChild.children.map(h=>h.textContent);
	const radioCells=i=>panel('aps').querySelector('tbody').children[i].children.slice(5,8);
	assert.deepEqual(radioHeadings().slice(5,9),['Band','Channel','Clients / limit','Profiles']);
	assert.deepEqual(radioCells(0).map(c=>c['data-title']),radioHeadings().slice(5,8));
	assert.deepEqual(radioCells(1).map(c=>c.textContent),['2.4 GHz','11','– / 16']);
	assert.deepEqual(radioCells(2).map(c=>c.textContent),['–','–','– / –']);
	const traffic = [...panel('overview').walk()].find(n => n.tag === 'table' && n.textContent.includes('Upload (Kbps)'));
	assert.deepEqual(traffic.children.map(n => n.tag), ['thead','tbody']);
	assert(traffic.children[0].children[0].children.every(n => n.tag === 'th' && n.scope === 'col'));
	const rates=traffic.children[1].children.map(row=>row.children.map(cell=>cell.textContent));
	assert.deepEqual(rates,[['Lobby','Online','5','2 / 5','80','160'],['Office','Offline','–','–','–','–'],
		['Study','Online','1','1 / 1','0','0']]);
	tab('clients').click();
	const clientQuery = [...panel('clients').walk()].find(el=>el.type==='search');
	clientQuery.value='2001:db8::ac';
	clientQuery.focus();
	assert([...panel('clients').walk()].find(n=>n.id===clientQuery.list).children.some(o=>o.value===clientQuery.value));
	clientQuery.oninput();
	assert.equal(panel('clients').querySelector('h3').textContent,'Clients');
	const clientRow=panel('clients').querySelector('tbody').firstChild;
	const clientTraffic=clientRow.querySelector('.pipit-client-rates');
	assert.deepEqual(clientTraffic.children.map(n=>n.textContent),['↑ 30','↓ 60']);
	assert.deepEqual(clientTraffic.children.map(n=>n.firstChild['aria-label']),['Upload (Kbps)','Download (Kbps)']);
	assert.deepEqual(panel('clients').querySelector('thead').firstChild.children.map(c=>c.textContent),
		['#','MAC / Name','IP','Access point','SSID','Band','Signal / link','Up / down (Kbps)','']);
	assert.deepEqual(signalLevels(clientRow),[4]);
	assert.equal(clientRow.children[1].firstChild.firstChild,'02:00:00:00:00:ac');
	assert.equal(clientRow.children[1].querySelector('small').textContent,'Phone');
	assert.equal(clientRow.children[4].querySelector('small').textContent,'VLAN 20');
	assert(!clientRow.textContent.includes('join'));
	assert(!clientTraffic.querySelector('button') && !clientRow.button('5 GHz candidate'));
	assert.deepEqual(clientRow.querySelectorAll('.pipit-shortcut').map(b=>b.textContent),['Lobby','Lab']);
	assert.deepEqual(clientRow.querySelectorAll('button').filter(b=>b.class.includes('cbi-button')).map(b=>b.textContent),['Details']);
	const addressCell=()=>panel('clients').querySelector('tbody').firstChild.children[2];
	assert.equal(addressCell().textContent,'2001:db8::ac');
	clientRow.button('Details').click();
	assert(modal.textContent.includes('IPv4–IPv62001:db8::ac'));
	modal.button('Close').click();
	statusOverride.devices[0].stations[0].ip='192.0.2.73';
	await live.fn();
	assert.equal(addressCell().textContent,'192.0.2.73');
	assert(!addressCell().querySelector('small'));
	assert(!addressCell().textContent.includes('2001:db8::ac'));
	clientQuery.value='';
	clientQuery.oninput();
	panel('clients').button('Details').click();
	assert.equal(modalTitle,'Client details');
	assert.deepEqual(signalLevels(modal),[4]);
	for (const label of ['IPv4192.0.2.73','IPv62001:db8::ac','First seen on AP','Evidencejoin','Retry / loss (%)','VLAN20']) assert(modal.textContent.includes(label),label);
	assert.equal(modal.querySelectorAll('meter').length,2);
	assert(modal.textContent.includes('Traffic history'));
	assert(modal.textContent.includes('Previous band') && modal.textContent.includes('has not requested a move'));
	modal.button('Close').click();
	statusOverride.devices[0].stations[0].evidence='sample';
	await live.fn();
	assert(!panel('clients').button('5 GHz candidate'));
	assert(panel('clients').textContent.includes('Observed moves (1)'));
	const clientRows=panel('clients').querySelector('tbody').children;
	for (const row of clientRows.slice(1,3)) assert.equal(row.children[4].textContent,'Lab');
	assert.deepEqual(panel('clients').querySelectorAll('.pipit-client-rates').map(n=>n.textContent),
		['↑ 30↓ 60','↑ 50↓ 100','↑ 0↓ 0']);
	tab('overview').click();
	const trafficAP=statusOverride.devices[0];
	const savedRadios=trafficAP.radios; trafficAP.radios=[{},{}];
	trafficAP.statistics=sample;
	await live.fn();
	assert(!panel('overview').textContent.includes('All radios'));
	trafficAP.statistics={...sample,radios:[...sample.radios,{radio:2,up_kbps:10,down_kbps:7}]};
	await live.fn();
	const totals=[...panel('overview').walk()].find(n=>n.tag==='tr' && n.textContent.includes('All radios'));
	assert.deepEqual(totals.children.map(n=>n.textContent),['Lobby','Online','5','All radios','42','71']);
	delete trafficAP.statistics;
	trafficAP.radios=savedRadios;
	assert(panel('overview').textContent.includes('Lab'));
	assert(panel('overview').textContent.includes('No wireless networks assigned.'));
	const lab={slot:'radio1_wlan1',ssid:'Lab',vlan:0,security:1};
	const five={...lab,slot:'radio2_wlan1'};
	const guest={...lab,ssid:'Guest',slot:'radio1_wlan2'};
	statusOverride.devices[0].networks=[lab,five,guest];
	statusOverride.devices[1].networks=[lab];
	statusOverride.devices[2].networks=[five];
	await live.fn();
	const matrix=()=>[...panel('overview').walk()].find(n=>n.class==='table valign-middle pipit-matrix');
	const headerRows=()=>matrix().children.find(n=>n.tag==='thead').children;
	const headings=()=>headerRows()[1].children.map(c=>c.textContent);
	assert.deepEqual(headerRows()[0].children.map(c=>c.textContent),['Access point','Guest','Lab']);
	assert.equal(headerRows()[0].children[2].colspan,2);
	assert.deepEqual(headings(),['2.4 GHz','2.4 GHz','5 GHz']);
	const matrixRows=()=>matrix().children.find(n=>n.tag==='tbody').children;
	assert(matrixRows().every(row=>row.children[0].scope==='row'));
	assert.deepEqual(matrixRows().map(row=>row.children.map(c=>c.textContent)),[
		['Lobby','0CH 11','5CH 11','0'],['Office','—','OfflineCH 11','—'],['Study','—','—','0']
	]);
	const badge=(row,col)=>matrixRows()[row].children[col].firstChild;
	assert.equal(badge(0,1).firstChild.class,'pipit-assigned');
	assert.equal(badge(0,2).firstChild.class,'pipit-assigned pipit-active');
	assert.equal(badge(0,2).children[1].class,'pipit-channel');
	assert.deepEqual(badge(0,2).children[1].children,['CH 11']);
	assert.equal(badge(0,3).children.length,1);
	assert.equal(badge(1,2).firstChild.class,'pipit-assigned');
	const lobby=[...panel('overview').walk()].find(n=>n.tag==='details');
	assert(lobby.querySelectorAll('.pipit-ssid-heading').some(h=>h.textContent==='Lab2.4 GHz / 5 GHz'));
	const stationRows=lobby.querySelectorAll('.pipit-station');
	assert.equal(stationRows.length,5);
	assert(stationRows.every(row=>!row.textContent.includes('GHz') && row.children.length===2));
	assert.equal([...lobby.walk()].filter(n=>n.tag==='strong' && n.textContent==='Lab').length,1);
	assert.equal(lobby.querySelector('summary').textContent,'<test>');
	const card=lobby.parentNode;
	assert.equal(card.firstChild.class,'pipit-ap-heading');
	assert.equal(card.firstChild.firstChild.class,'pipit-device-icon');
	assert.equal(card.querySelector('.pipit-ap-name').textContent,'Lobby');
	assert.equal(card.querySelector('.pipit-ap-meta').children.length,1);
	assert.equal(card.querySelector('.pipit-ap-state').textContent,'Online, Clients 5');
	assert.equal(panel('overview').querySelectorAll('.pipit-ap-state')[1].textContent,'Offline, No live data');
	const addresses=()=>panel('overview').querySelectorAll('.pipit-ap-card').map(n=>n.querySelector('.pipit-ap-ip')?.textContent);
	assert.deepEqual(addresses(),['192.0.2.11','Last IP 192.0.2.12',undefined]);
	statusOverride.devices[1].awaiting_discovery=true;
	delete statusOverride.devices[1].source_ip;
	await live.fn();
	assert.equal(panel('overview').querySelectorAll('.pipit-ap-state')[1].textContent,'Waiting for AP discovery, No live data');
	delete statusOverride.devices[1].awaiting_discovery;
	statusOverride.devices[1].source_ip='192.0.2.12';
	statusOverride.devices[0].source_ip='192.0.2.111';
	await live.fn();
	assert.equal(addresses()[0],'192.0.2.111');
	delete statusOverride.devices[0].source_ip;
	await live.fn();
	assert.equal(addresses()[0],undefined);
	statusOverride.devices[0].radios=[{radio:2,channel:'44',limit:48},{radio:1,channel:'6',limit:16}];
	statusOverride.devices[1].driver='legacy';
	await live.fn();
	assert.deepEqual(radioCells(0).map(c=>c.firstChild.children.map(line=>line.textContent)),
		[['5 GHz','2.4 GHz'],['44','6'],['0 / 48','5 / 16']]);
	assert.deepEqual(matrixRows()[0].children.map(c=>c.textContent),['Lobby','0CH 6','5CH 6','0CH 44']);
	assert.equal(matrixRows()[1].children[2].textContent,'Offline');
	// A second same-band WLAN with the same SSID is a separate assignment.
	statusOverride.devices[0].networks.push({...lab,slot:'radio1_wlan3',vlan:42});
	await live.fn();
	assert.equal(headings().length,4);
	assert.equal(headerRows()[0].children[2].colspan,3);
	assert(headings().some(h=>h.includes('radio1_wlan3') && h.includes('VLAN 42')));
	assert([...panel('overview').walk()].some(n=>n.class==='pipit-topology'));
	statusOverride = {error:'No such file or directory'};
	await live.fn();
	assert(tree.textContent.includes('Controller disabled'));
	assert.equal(panel('aps').querySelector('h3').textContent,'Access points');
	assert(!tree.textContent.includes('Technical details'));
	assert(!panel('overview').textContent.includes('Lobby'));
	assert.equal(matrix(),undefined);
	tree.button('Open controller settings').click();
	assert(tree.button('Open controller settings').hidden);
	assert(!panel('controller').hidden);

	config.main.enabled='1';
	await view.handleReset();
	statusOverride={error:'Connection refused'};
	await live.fn();
	assert(tree.textContent.includes('Controller is not running'));
	assert(panel('roaming').textContent.includes('Live data will appear here'));
	assert(!panel('roaming').textContent.includes('Connection refused'));
	assert(panel('overview').textContent.includes('Technical details'));
	assert(!tree.button('Refresh'));
	assert(!tree.textContent.includes('Auto refresh'));
	assert(tree.textContent.includes('Manage access points, wireless networks and connected clients.'));
	config.main.enabled='0';
	await view.handleReset();
	assert([...panel('aps').walk()].find(n => n.type === 'search')['aria-label']);
	statusOverride = new Error('Access denied');
	await live.fn();
	assert(tree.textContent.includes('You do not have permission to view controller status.'));
	assert(panel('roaming').textContent.includes('Controller status unavailable. See Overview'));
	assert(!panel('roaming').textContent.includes('Access denied'));
	assert(!tree.textContent.includes('Controller is not running'));
	statusOverride = {devices:[],events:[]};
	await live.fn();
	assert.equal(panel('aps').querySelector('h3').textContent,'Access points');
	assert(panel('aps').querySelector('.pipit-results').hidden);
	tab('roaming').click();
	assert(panel('roaming').textContent.includes('Waiting for a managed access point'));
	assert(panel('aps').textContent.includes('No access points discovered yet'));
	statusOverride = {...data, events:[{identity:'AP1',title:'Probe joined',time:1},
		{identity:'AP1',title:'WLAN deletion acknowledged but not saved',slot:'radio1_wlan2',time:2}]};
	await live.fn();
	assert(!panel('events').button('Download events').disabled);
	assert(panel('events').textContent.includes('Pipit could not save the change. radio1_wlan2'));
	for (const key of ['events','clients','aps']) {
		const table = panel(key).querySelector('table');
		assert(table.class.includes('cbi-section-table'));
		assert(table.querySelector('th').class.includes('pipit-index'));
		assert(table.querySelector('td').class.includes('pipit-index'));
	}
	const get = name=>[...modal.walk()].find(n=>n['aria-label']===name);
	const keep=()=>modal.button('Save').click();
	const add=ssid=>{
		tree.button('Add wireless network').click();
		get('Network name (SSID)').value=ssid;
		get('Passphrase').value='fixture-only';
	};
	const networkSearch=[...panel('wireless').walk()].find(n=>n.type==='search');
	assert(networkSearch.hidden);
	for (const [key,title] of [['wireless','Add wireless network'],['radio','Add radio override']]) {
		const actions = panel(key).button(title).parentNode;
		assert.equal(actions.class,'cbi-section-create');
		assert.equal(actions.parentNode.children.at(-1),actions);
		assert.equal(actions.parentNode.class,'cbi-section pipit-editor');
	}
	tab('wireless').click();
	add('canceled');
	const sections = ()=>dialogPanes().map(n=>[n['data-tab-title'],!n.hidden]);
	assert(!dialogPanes()[0].hidden);
	dialogTabs()[0].keydown({key:'End',preventDefault(){}});
	assert(!dialogPanes()[3].hidden);
	assert.equal(panel('wireless').hidden,false);
	get('Group key interval (seconds)').value='9';
	keep();
	assert.deepEqual(sections(),[['General settings',false],['Security',true],['Advanced settings',false],['Availability and admission',false]]);
	assert(get('Group key interval (seconds)').focused);
	get('Group key interval (seconds)').value='86400';
	modal.onchange();
	const vlan = ()=>get('VLAN').combo;
	assert.equal(networkReads,1);
	assert.equal(vlan().getValue(),'0');
	assert.equal(vlan().choices['0'],'0 (Untagged)');
	assert.deepEqual(Object.keys(vlan().choices),['0','7','12','100','4094']);
	assert.equal(vlan().choices['12'].textContent,'12 guest (br-guest)');
	assert.equal(vlan().choices['100'].textContent,'100 lab (br-lab.100) / br-lan.100');
	assert.equal(vlan().choices['100'].querySelector('small').textContent,'lab (br-lab.100) / br-lan.100');
	assert.equal(vlan().choices['7'].textContent,'7 <b>lab</b>');
	assert.equal(vlan().choices['7'].querySelectorAll('b').length,0);
	vlan().select(undefined);
	keep();
	assert(get('VLAN').focused && !dialogPanes()[2].hidden);
	for (const invalid of ['-1','4095','3.5','100 Lab']) {
		vlan().manual.value=invalid;
		assert.equal(vlan().manual.input(),'Use 0–4094.');
		keep();
		assert.equal(get('VLAN')['aria-invalid'],'true');
	}
	vlan().select('100');
	assert.equal(get('VLAN')['aria-invalid'],undefined);
	assert.equal(vlan().manual.value,'');
	vlan().manual.value='321';
	assert.equal(vlan().manual.input(),true);
	vlan().select('100'); // Ordinary close still reports the old ID.
	keep();
	assert(modal.textContent.includes('Press Enter to confirm the VLAN ID.'));
	assert.equal(view.editor.lists.rows().wlan.length,0);
	get('VLAN').click({type:'click',target:{closest:q=>q==='ul.dropdown > li[selected]'}});
	vlan().select('100');
	assert.equal(vlan().manual.value,'');
	vlan().manual.value='321';
	vlan().select('321');
	assert(!modal.textContent.includes('Press Enter to confirm the VLAN ID.'));
	assert.equal(get('Profile').value,'default');
	assert.equal(get('Profile').parentNode.parentNode.parentNode.class,'cbi-value');
	assert(get('Profile')['aria-describedby']);
	assert(!modal.textContent.includes('radio1_wlan1'));
	const ssidInput=get('Network name (SSID)');
	assert([...modal.walk()].some(n=>n.tag==='label' && n.for===ssidInput.id));
	assert.equal(get('Allow only these clients').list.choices,null);
	assert(modal.textContent.includes('Stop broadcasting the network name'));
	const password=get('Passphrase');
	password.type='text'; // Visible passwords must also be erased on cancellation.
	assert([...modal.walk()].find(n=>n.role==='status').hidden);
	modal.button('Dismiss').click();
	assert.equal(password.value,'');
	const bandChoice = value=>[...modal.walk()].find(n=>n.name==='pipit-band' && n.value===value);
	data.devices[0].stations=candidates;
	add('one');
	data.devices[0].stations=stations;
	for (const label of ['Allow only these clients','Decline new associations'])
		assert.deepEqual(get(label).list.choices,{'02:00:00:00:00:ab':'02:00:00:00:00:ab (Laptop, 192.0.2.11)'});
	get('Weekly schedule (UTC)').checked=true;
	modal.onchange();
	const days=get('Start days').querySelectorAll('input');
	assert.equal(days.length,7);
	const dayNames = ['Monday','Tuesday','Wednesday','Thursday','Friday','Saturday','Sunday'];
	days.forEach((input,i)=>{
		const group = input.parentNode.parentNode;
		assert.equal(group.tag,'div');
		assert(group.children.some(el=>el.tag==='label' && el.for===input.id && el.textContent===dayNames[i]));
		input.checked=i===0 || i===6;
	});
	get('Start (UTC)').value=get('End (UTC)').value='12:00';
	keep();
	assert(modal.textContent.includes('two different UTC times'));
	get('Start (UTC)').value='22:30';
	get('End (UTC)').value='04:00';
	get('Allow only these clients').list.values=['invalid'];
	keep();
	assert(modal.textContent.includes('distinct unicast'));
	get('Allow only these clients').list.values=['02:00:00:00:00:AB'];
	get('Decline new associations').list.values=['02:00:00:00:00:BC, 02:00:00:00:00:CD'];
	bandChoice('both').change();
	vlan().select('100');
	assert(modal.textContent.includes('One SSID and passphrase'));
	keep();
	assert.equal(view.editor.lists.rows().wlan[0].vlan,'100');
	assert.equal(view.editor.lists.rows().wlan[0].slot_5g,'radio2_wlan1');
	assert.deepEqual(view.editor.lists.rows().wlan[0].allow_mac,['02:00:00:00:00:ab']);
	assert.deepEqual(view.editor.lists.rows().wlan[0].deny_mac,['02:00:00:00:00:bc','02:00:00:00:00:cd']);
	assert.equal(view.editor.lists.rows().wlan[0].schedule,'17@22:30-04:00');
	assert(panel('wireless').textContent.includes('2.4 GHz / 5 GHz'));
	assert(!networkSearch.hidden);
	assert(panel('wireless').button('Edit').class.includes('cbi-button-edit'));
	assert(panel('wireless').button('Remove').class.includes('cbi-button-remove'));
	assert(panel('wireless').button('Edit').parentNode.parentNode.class.includes('cbi-section-actions'));
	add('two');
	keep();
	assert.deepEqual(view.editor.lists.rows().wlan.map(r=>r.slot),['radio1_wlan1','radio1_wlan2']);
	assert(!panel('wireless').textContent.includes('fixture-only'));
	assert.equal(view.settingsActions.textContent,'Save & Apply');
	tab('controller').click();
	tab('radio').click();
	tree.button('Add radio override').click();
	assert([...modal.walk()].find(n=>n.role==='status').hidden);
	assert.equal(get('Applies to')['aria-describedby'],'pipit-help-ap');
	assert([...modal.walk()].some(n=>n.class==='cbi-value-description' && n.textContent.includes('AP-specific values')));
	keep();
	assert(modal.textContent.includes('Choose an access point'));
	get('Applies to').value='all';
	get('Band').value='1';
	modal.onchange();
	keep();
	assert(modal.textContent.includes('Choose at least one setting'));
	get('Removal threshold (dBm)').value='-96';
	keep();
	assert.deepEqual(sections(),[['General settings',false],['Advanced settings',false],['Weak signal controls',true]]);
	assert(get('Removal threshold (dBm)').focused);
	get('Removal threshold (dBm)').value='';
	modal.onchange();
	get('Wireless mode').value='bg';
	get('Channel width').value='40';
	keep();
	assert(modal.textContent.includes('Check channel width'));
	get('Wireless mode').value='bgn';
	get('Band').value='2';modal.onchange();
	assert.equal(get('Wireless mode').value,'');
	assert(!get('Wireless mode').textContent.includes('802.11b/'));
	assert(get('Channel width').textContent.includes('80 MHz'));
	get('Band').value='1';modal.onchange();
	assert.equal(get('Wireless mode').value,'bgn');
	assert.equal(get('Channel width').value,'40');
	get('TX power level').value='11';
	keep();
	assert(get('TX power level').focused);
	get('TX power level').value='6';
	get('Airtime fairness').value='0';
	keep();
	assert(panel('radio').textContent.includes('Airtime fairness Off'));
	assert.equal(view.settingsActions.textContent,'Save & Apply');
	tree.button('Add radio override').click();
	get('Applies to').value='all';
	get('Band').value='1';
	keep();
	assert(modal.button('Edit existing override'));
	modal.button('Dismiss').click();
	tab('wireless').click();
	Object.assign(statusOverride,{ap_groups:[],instance:'batch',reload_revision:0});
	for (const ap of statusOverride.devices) Object.assign(ap,{ap_group:'default',session:1});
	batchRequest=({selection})=>batchResponse(statusOverride,selection,[{
		state:'skipped',reason:'probe',items:[],warnings:[]}]);
	const fromFooter=async()=>{
		await view.handleSaveApply(null,'0');
		assert.equal(modalTitle,'Batch configuration review');
		await modal.button('Compare changes').click();
		assert(modal.button('Save & Apply'), notification || 'Missing apply');
		assert(!JSON.stringify(batchCalls).match(/fixture-only|allow_mac|deny_mac|"key"/));
		await modal.button('Save & Apply').click();
	};
	invalid='grace';
	await fromFooter();
	assert.equal(applies,0);
	assert(!panel('controller').hidden);

	assert.equal(saves,0);
	invalid=null;
	config.main.grace='99';
	assert.equal(await view.handleSave(),false);
	delete config.main.grace;
	assert.equal(saves,0);
	assert.equal(applies,0);
	await fromFooter();
	assert.equal(applies,1);
	assert.equal(saves,1);
	assert.equal(config.cfg1.slot,'radio1_wlan1');
	assert.equal(config.cfg1.slot_5g,'radio2_wlan1');
	assert.equal(config.cfg1.vlan,'100');
	assert.equal(config.cfg2.slot,'radio1_wlan2');
	assert.equal(config.cfg3.airtime,'0');
	assert.deepEqual([config.cfg3.mode,config.cfg3.width,config.cfg3.power],['bgn','40','6']);
	panel('wireless').button('Edit').click();
	assert.equal(get('Passphrase').value,'');
	assert.equal(vlan().getValue(),'100');
	vlan().manual.value='321';
	vlan().select('321');
	assert(bandChoice('both').checked);
	assert(!modal.button('Add on other band'));
	get('Network name (SSID)').value='renamed';
	keep();
	await view.handleSave();
	assert.equal(config.cfg1.key,'fixture-only');
	assert.equal(config.cfg1.ssid,'renamed');
	assert.equal(config.cfg1.vlan,'321');
	assert.equal(config.cfg1.slot_5g,'radio2_wlan1');
	panel('wireless').button('Edit').click();
	assert.equal(vlan().getValue(),'321');
	assert(!vlan().choices['321']);
	bandChoice('2').change();
	assert(modal.textContent.includes('Saving removes'));
	keep();
	await view.handleSave();
	assert.equal(config.cfg1.slot,'radio2_wlan1');
	assert.equal(config.cfg1.slot_5g,undefined);
	assert.equal(config.cfg1.key,'fixture-only');
	assert.equal(config.cfg1.vlan,'321');
	panel('wireless').button('Edit').click();
	vlan().select('0');
	bandChoice('both').change();
	assert(modal.button('Add on other band').hidden);
	keep();
	await view.handleSave();
	assert.equal(config.cfg1.slot,'radio1_wlan1');
	assert.equal(config.cfg1.slot_5g,'radio2_wlan1');
	assert.equal(config.cfg1.vlan,'0');
	add('three');
	keep();
	await view.handleReset();
	assert.equal(view.editor.lists.rows().wlan.length,2);
	const id='02:00:00:00:00:01', id2='02:00:00:00:00:02';
	const devices=[id,id2].map((identity,i)=>({identity,model:i?'unknown':alias1807,name:'AP '+i,driver:'modern',status:'adopted',connected:true,
		profiles:['default','office'],stations:[],radios:[{radio:1,channel:'1'}]}));
	// Refresh a modal in place. Never broaden an empty or missing selection.
	statusOverride={error:'unavailable'};
	await live.fn();
	add('manual');
	get('Applies to').value='some';
	modal.onchange();
	const typed=get('Search access points');
	typed.value=multicast; typed.oninput();
	assert(modal.button('Select AP').disabled);
	typed.value='02:00:00:00:00:AB'; typed.oninput();
	typed.onkeydown({key:'Enter',preventDefault(){}});
	assert([...modal.walk()].some(el=>el.name==='pipit-target' && el.checked && el.value==='02:00:00:00:00:ab'));
	modal.button('Dismiss').click();
	add('selected');
	get('Applies to').value='some';
	modal.onchange();
	keep();
	assert(modal.textContent.includes('Select at least one AP.'));
	statusOverride={devices,events:[]};
	await live.fn();
	assert.equal(get('Network name (SSID)').value,'selected');
	assert(modal.textContent.includes(canonical1807));
	const pick=()=>[...modal.walk()].find(el=>el.name==='pipit-target' && el.value===id);
	const checkIcons = async container => {
		await new Promise(resolve=>setImmediate(resolve));
		const slots=container.querySelectorAll('.pipit-device-icon');
		assert.equal(slots.length,2);
		assert.match(slots[0].firstChild.style,/ceiling-rings\.svg/);
		assert.equal(slots[1].firstChild.class,'pipit-ap-icon pipit-ap-icon-generic');
		assert.equal(catalogRequests,1);
	};
	await checkIcons(panel('overview'));
	await checkIcons(modal);
	assert(modal.textContent.includes('AP 0'));
	const query=[...modal.walk()].find(n=>n.placeholder==='Name, MAC, IP or model');
	for(const model of [alias1807,canonical1807]){
		query.value=model; query.oninput();
		assert(!pick().parentNode.hidden);
	}
	devices[0].source_ip=devices[1].source_ip='192.0.2.11';
	await live.fn();
	query.value='192.0.2.11'; query.oninput();
	assert(modal.button('Select AP').disabled);
	devices[1].source_ip='192.0.2.12';
	await live.fn();
	assert(!modal.button('Select AP').disabled);
	statusOverride.devices=[...devices,{...devices[0],identity:'02:00:00:00:00:ee',status:'pending',connected:false}];
	await live.fn();
	assert(modal.button('Select AP').disabled);
	statusOverride.devices=devices;
	await live.fn();
	assert(!modal.button('Select AP').disabled);
	modal.button('Select AP').click();
	assert(pick().checked && pick().parentNode.textContent.includes('192.0.2.11'));
	query.value=id; query.oninput();
	assert(!pick().parentNode.hidden);
	query.value='';query.oninput();
	pick().checked=true;
	pick().change();
	statusOverride={devices:[],events:[]};
	await live.fn();
	assert(pick().checked && modal.textContent.includes('Unavailable'));
	keep();
	await view.handleSave();
	assert.deepEqual(config.cfg4.aps,[id]);
	assert.equal(config.cfg4.slot,'radio1_wlan3');
	const edits=()=>[...panel('wireless').walk()].filter(el=>el.tag==='button' && el.textContent==='Edit');
	edits()[2].click();
	assert(pick().checked);
	keep();
	// Replacing an offline AP moves only explicit assignments, in the draft.
	const pair=devices.map((a,i)=>({...a,connected:!!i,hardware:'1.0',model:devices[0].model,apply_slots:{}}));
	statusOverride={...data,devices:pair,events:[]};
	await live.fn();
	panel('aps').button('Manage').click();
	await modal.button('Move assignments').click();
	get('Replacement AP').value=id2;
	await keep();
	assert.deepEqual(config.cfg4.aps,[id]);
	assert.deepEqual(view.editor.lists.rows().wlan[2].aps,[id2]);
	pair[1].session=42;
	await live.fn();
	assert(!await view.handleSave());
	delete pair[1].session;
	pair[0].connected=true;
	assert(!await view.handleSave());
	assert.deepEqual(config.cfg4.aps,[id]);
	await view.handleReset();
	statusOverride={devices,events:[]};
	await live.fn();
	// Delete slot one and save. Slot three remains pinned even after adoption.
	panel('wireless').button('Remove').click();
	modal.button('Dismiss').click();
	assert.equal(view.editor.lists.rows().wlan.length,3);
	panel('wireless').button('Remove').click();
	await modal.button('Remove').click();
	assert(await view.handleSave());
	statusOverride={devices,events:[]};
	await live.fn();
	await view.handleReset();
	assert.deepEqual(view.editor.lists.rows().wlan.map(r=>r.slot),['radio1_wlan2','radio1_wlan3']);
	tree.button('Add radio override').click();
	get('Applies to').value='one';
	modal.onchange();
	await checkIcons(modal);
	pick().checked=true;
	pick().change();
	get('Band').value='2';
	modal.onchange();
	const wide=()=>get('Channel width').children.find(o=>o.value==='160');
	assert(wide().disabled);
	devices[0].capabilities={source:'join',radios:[{band_ghz:'5',mhz160:true}]};
	await live.fn();modal.onchange();
	assert(!wide().disabled);
	get('Channel width').value='160';
	get('Channel').value='149';keep();
	assert(modal.textContent.includes('160 MHz requires one AP'));
	devices[0].capabilities.radios.push({band_ghz:'5',mhz160:true});
	modal.onchange();assert(wide().disabled);
	delete devices[0].capabilities;
	get('Band').value='1';
	modal.onchange();
	get('Channel').value='6';
	keep();
	assert.equal(view.editor.lists.rows().radio.length,2);
	assert.equal(view.editor.lists.rows().radio[1].ap,id);
	assert.equal(view.editor.lists.rows().radio[0].airtime,'0');
	await view.handleReset();
	assert.equal(view.editor.lists.rows().radio.length,1);
	const w=(i,extra)=>({slot:'radio1_wlan'+i,profile:'default',...extra});
	const free=(rows,draft={},band='1')=>policy.allocation(rows,{profile:'default',...draft},band,devices);
	assert.equal(free([w(1,{enabled:'0',aps:[id]}),w(3)],{aps:[id2]}).slot,'radio1_wlan2');
	const dual=(rows,draft={})=>policy.networkSlots(rows,{profile:'default',...draft},'both',devices);
	const reserved=w(1,{slot_5g:'radio2_wlan3',enabled:'0'});
	assert.equal(free([reserved],{slot:'radio2_wlan3'},'2').error.includes('Already assigned'),true);
	const converted=dual([reserved],{slot:'radio2_wlan4'});
	assert.equal(converted.slot,'radio1_wlan2');
	assert.equal(converted.slot_5g,'radio2_wlan4');
	assert(dual(Array.from({length:7},(_,i)=>w(1,{slot:'radio2_wlan'+(i+1)}))).error);
	const pinned=w(2,{'.name':'slot-two'});
	assert.equal(free([pinned,w(3)],pinned).slot,'radio1_wlan2');
	assert.equal(free([w(1,{profile:'office',aps:[id]})],{aps:[id2]}).slot,'radio1_wlan1');
	assert.equal(free([w(1,{profile:'office',aps:[id]})]).slot,'radio1_wlan2');
	devices[0].driver='legacy';
	assert(free([],{},'2').error);
	assert(dual([]).error);
	assert(!dual([],{aps:[id2]}).error);
	assert(free([],w(5)).error);
	const full=[pinned,w(1),w(3),w(4)];
	assert(free(full).error);
	assert(!free(full,pinned).error);
	const split=full.map((r,i)=>({...r,profile:'office',aps:[i%2?id:id2]}));
	assert(free(split).error);
	assert(!free(split,{aps:[id]}).error);
	devices[0].driver='modern';
	devices[1].capabilities={source:'join',radios:[{band_ghz:'2.4',max_ssids:1},{band_ghz:'2.4',max_ssids:7}]};
	const ambiguous=free([w(1)],{aps:[id2]});
	assert(ambiguous.uncertain && !ambiguous.error);
	devices[1].capabilities={source:'discovery',radios:[{band_ghz:'2.4',max_ssids:2}]};
	const tentative=free([w(1),w(2)],{aps:[id2]});
	assert(tentative.uncertain && !tentative.error);
	devices[1].capabilities.source='join';
	devices[1].connected=false;
	assert(!free([w(1),w(2)]).error);
	devices[1].connected=true;
	assert(free([w(1),w(2)]).error);
	const third={...devices[0],identity:'02:00:00:00:00:03',radios:[{radio:1},{radio:2}]};
	const measuredAP={...devices[0],configured:true,stations:[{slot:'radio1_wlan1',evidence:'left'}],
		capabilities:{source:'join',radios:[{band_ghz:'2.4'}]},
		statistics:{age:1,radios:[{radio:1,channel:6,load_pct:0}]}};
	const limited={...measuredAP,capabilities:{source:'join',radios:[{band_ghz:'2.4',max_stations:10,wpa3:false}]}};
	assert.equal(policy.serviceWarnings(limited,{auth:'sae-mixed'},'1').length,2);
	assert.equal(policy.serviceWarnings(limited,{max_sta:'10'},'1').length,0);
	assert.equal(policy.serviceWarnings({...limited,connected:false},{},'1').length,0);
	assert.equal(policy.serviceWarnings(limited,{},'2').length,1);
	for (const radios of [undefined,[],[...limited.capabilities.radios,{band_ghz:'2.4',wpa3:true}]]) {
		const ap={...limited,capabilities:{source:'join',radios}};
		assert.deepEqual(policy.serviceWarnings(ap,{auth:'sae-mixed'},'1'),['Check the reported band assignment.']);
	}
	const reporting={...measuredAP,neighbor_reports:[{element:88,radio:1,age:0,load_pct:99,
		station_rows:100,source_match:70,source_elsewhere:20,source_unknown:10,rssi_max:-42}]};
	assert.deepEqual(policy.planRows([reporting]),policy.planRows([measuredAP]));
	const measure=()=>policy.planRows([measuredAP]).radios[0];
	assert.equal(measure().measured,6);
	assert.equal(measure().load,0);
	assert.equal(measure().clients,0);
	const strongClient={slot:'radio1_wlan1',evidence:'join',mapped:true,rssi:-50,signal_age:1};
	measuredAP.stations=[strongClient];
	measuredAP.radios=[{radio:1,configured_power:'7',channel:'6'}];
	measuredAP.statistics.radios[0].load_pct=73;
	const peer={...measure(),id:id2,clients:2};
	const trial=(changes={},choice=6)=>policy.powerPlan([{...measure(),...changes},peer],[choice,6]);
	assert.deepEqual(trial(),[6,null]);
	assert.deepEqual(trial({},11),[null,null]);
	for (const change of [{load:69},{power:1},{power:null},{measured:null},{channel:'1'}])
		assert.equal(trial(change)[0],null);
	for (const change of [{rssi:null},{rssi:-65},{signal_age:30},{mapped:false},{evidence:'sample'}]) {
		measuredAP.stations=[{...strongClient,...change}];
		assert.equal(trial()[0],null);
	}
	measuredAP.statistics.age=120;
	assert.equal(measure().measured,null);
	measuredAP.statistics.age=0;
	measuredAP.statistics.radios.push({radio:2,channel:11});
	assert.equal(measure().measured,null);
	const {radios}=policy.planRows([third,...devices]);
	assert.equal(radios[0].id,id);
	assert.deepEqual(policy.suggest(radios,[[1,6,11],[44]]),[1,6,11,44]);
	assert.deepEqual(policy.suggest(radios,[[6],[36]]),[6,6,6,36]);
	radios[0].clients=5;
	assert.deepEqual(policy.suggest(radios,[[1,6],[36]]),[1,6,6,36]);
	const busy=[{index:0,clients:1,channel:'6',measured:6,load:10},
		{index:0,clients:8,channel:'1',measured:1,load:90},{index:0,clients:2,channel:'6'}];
	assert.deepEqual(policy.suggest(busy,[[1,6]]),[1,6,1]);
	busy[0].load=null;
	assert.deepEqual(policy.suggest(busy,[[1,6]]),[6,1,6]);
	busy[0].load=90;
	assert.deepEqual(policy.suggest(busy,[[1,6]]),[6,1,6]);
	// Ubus action access does not grant permission to edit wireless settings.
	const formMap = form.Map;
	form.Map = class extends formMap { constructor(){super();this.readonly=true;} };
	statusOverride={...data,temporary_blocks:[],devices:[{...data.devices[0],stations:[{mac:id,ssid:'Lab',slot:'radio1_wlan1'}]}],
		events:Array.from({length:11},(_,i)=>({title:'Test '+i,time:i,identity:id}))};
	hostHints={[id]:{name:'laptop.local'}};
	const restricted=await view.render();
	hostHints={};
	assert(!view.editor);
	assert.equal(networkReads,1);
	assert(!restricted.button('Lab'));
	restricted.button('Manage').click();
	assert(!modal.button('Radio overrides'));
	const eventPanel=[...restricted.walk()].find(n=>n.id==="pipit-panel-events");
	assert(eventPanel.button('Previous').disabled);
	assert(!eventPanel.button('Next').disabled);
	eventPanel.button('Next').click();
	assert(!eventPanel.button('Previous').disabled);
	assert(eventPanel.button('Next').disabled);
	restricted.button('Download events').click();
	assert(modal.button('Dismiss').hasAttribute('data-modal-cancel'));
	modal.button('Dismiss').click();
	const restrictedClients=[...restricted.walk()].find(n=>n.id==='pipit-panel-clients');
	assert(!restrictedClients.button('Block temporarily'));
	restrictedClients.button('Details').click();
	assert(!modal.textContent.includes('Traffic history'));
	assert(modal.textContent.includes('OpenWrt hostnamelaptop.local'));
	modal.button('Block temporarily').click();
	statusOverride.temporary_blocks=[{mac:id,seconds:300}];
	await modal.button('Block temporarily').click();
	assert.deepEqual(call,['block_client',id,'300']);
	restrictedClients.button('Details').click();
	assert(!modal.button('Block temporarily'));
	modal.button('Close').click();
	restricted.button('Remove temporary block').click();
	statusOverride.temporary_blocks=[];
	await modal.button('Remove temporary block').click();
	assert.deepEqual(call,['block_client',id,'0']);
	assert(!restricted.button('Remove temporary block'));
	restrictedClients.button('Details').click();
	modal.button('Rename').click();
	const newName=modal.querySelector('input');
	assert.equal(newName.value,'');
	newName.value='  New name  ';
	actionError='Cannot persist /private/example';
	await modal.button('Save').click();
	assert.equal(notification,'Could not save controller state. Check free space and write permissions, then retry.');
	assert.equal(newName.value,'  New name  ');
	actionError=null;
	await modal.button('Save').click();
	assert.deepEqual(call,['client_name',id,'New name']);
	// The initial status can expire while the administrator's settings load.
	form.Map = class extends formMap {
		async render(){ [...timers].at(-1).fn(); return super.render(); }
	};
	const delayed = await view.render();
	const slowTab = id=>[...delayed.walk()].find(n=>n.id===id);
	slowTab('pipit-tab-roaming').click();
	assert.match(slowTab('pipit-panel-overview').textContent,/Resume LuCI polling to check for new APs/);
	assert(slowTab('pipit-panel-roaming').textContent.includes('Resume LuCI polling'));
	assert(slowTab('pipit-panel-plan').textContent.includes('Resume LuCI polling'));
	await polls.at(-1).fn();
	assert(!slowTab('pipit-panel-roaming').textContent.includes('Resume LuCI polling'));
	form.Map = formMap;
	let deliver;
	const late = new Promise(resolve=>{deliver=resolve;});
	for (localNetwork of [new Error('Access denied'),undefined,{},late]) {
		const fallback = await Promise.race([view.render(),new Promise((_,reject)=>
			setImmediate(()=>reject(new Error('Optional VLAN discovery blocked editing'))))]);
		fallback.button('Add wireless network').click();
		assert.deepEqual(vlan().choices,{0:'0 (Untagged)'});
		get('Network name (SSID)').value='External';
		get('Passphrase').value='fixture-only';
		vlan().select('4094');
		if (localNetwork===late) {
			deliver({vlan:bridge('br0','123')});
			await polls.at(-1).fn();
			assert.deepEqual(vlan().choices,{0:'0 (Untagged)'});
		}
		keep();
		assert.equal(view.editor.lists.rows().wlan.at(-1).vlan,'4094');
		if (localNetwork===late) {
			fallback.button('Add wireless network').click();
			assert.equal(vlan().choices['123'].textContent,'123 br0.123');
			modal.button('Dismiss').click();
		}
	}
	await testJournal();
	await testActivity();
	await testAPSetup();
	await testAPGroups();
	await testBatchReview();
	await testHostHints();
	await testRadioSamples();
	console.log('LuCI mock render and actions passed');
})();

async function testRadioSamples() {
	const mac='02:00:00:00:00:77', slot='radio1_wlan1', ssid='Lab signal';
	const client={mac,element:51,evidence:'sample',mapped:false,generation:0,rssi:-57,
		reported_radio:1,signal_age:0,age:0,slot:'',ssid:'',vlan:null,slot_hint:slot};
	const ap={...data.devices[0],identity:'AP1',driver:'legacy',connected:true,configured:true,
		status:'adopted',provision_status:'confirmed',networks:[{slot,ssid,vlan:0}],
		radios:[{radio:1,limit:16}],stations:[]};
	const state=rows=>{
		const newest=rows.length, instance='sample', journal={capacity:1024,retained:newest,
			evicted:0,newest,oldest:newest?1:0};
		eventRequest=()=>({...journal,instance,snapshot:newest,next:'',stale:false,lost:0,gap:false,
			events:rows.map((code,i)=>({code,sequence:i+1,category:'client',severity:'info',title:code,
				time:100+i,identity:mac,ap:ap.identity,client:mac})).reverse()});
		statusOverride={instance,journal,devices:[ap],events:[],discovery_only:false};
	};
	const initial=[actionCalls,saves,applies];
	admin=false;
	state([]);
	const tree=await view.render(), poll=polls.at(-1);
	const find=id=>[...tree.walk()].find(n=>n.id==='pipit-'+id);
	const tab=key=>find('tab-'+key).click(), panel=key=>find('panel-'+key);
	const clients=panel('clients'), log=panel('events'), overview=panel('overview');
	const flush=()=>new Promise(resolve=>setImmediate(resolve));
	tab('events'); await flush();
	assert.match(log.textContent,/No events recorded yet/);
	const reads=eventCalls.length;
	ap.stations=[client];
	state(['client.sample']);
	await poll.fn();
	assert.equal(eventCalls.length,reads);
	assert.match(log.textContent,/New events are available/);
	assert.match(overview.querySelector('.pipit-station').textContent,/Inferred WLAN/);
	assert.match(overview.textContent,/1 inferred/);
	assert.equal(overview.querySelectorAll('.pipit-active').length,0);
	assert.match(panel('aps').textContent,/1 \/ 16/);
	tab('clients');
	assert.match(clients.textContent,/Lab signalInferred WLAN2.4 GHz/);
	assert(!clients.button(ssid));
	clients.button('Details').click();
	assert.match(modal.textContent,/association is unconfirmed/);
	assert(!modal.button('Rename'));
	modal.button('Client events').click(); await flush();
	assert.equal(eventCalls.length,reads+1);
	assert.match(log.textContent,/Client observed/);
	assert(!log.textContent.includes('Client joined'));
	for (const change of [{slot_hint:undefined},{reported_radio:2}]) {
		ap.stations=[{...client,...change}];
		await poll.fn();
		assert.match(clients.textContent,/Signal only/);
		assert(!clients.textContent.includes(ssid));
		assert.match(overview.textContent,/Unknown network/);
	}
	ap.stations=[client];
	ap.networks.push({slot:'radio1_wlan2',ssid:'Another'});
	await poll.fn();
	assert(!clients.textContent.includes(ssid));
	ap.networks.pop();
	const presence={mac,slot,ssid,element:2,evidence:'join',mapped:true,generation:3,
		rssi:-52,age:157,signal_age:4,radio_presence_age:4};
	const explained='The AP reported this client on the same radio. The WLAN comes from the last association report.';
	for (const change of [{},{mapped:false},{radio_presence_age:null},{radio_presence_age:-1}]) {
		ap.stations=[{...presence,...change}];
		await poll.fn();
		clients.button('Details').click();
		assert.equal(modal.textContent.includes(explained),!Object.keys(change).length);
		if (!Object.keys(change).length) {
			assert.match(modal.textContent,/join, 2, 157s/);
			assert.match(modal.textContent,/Seconds since radio report4/);
		}
		modal.button('Close').click();
	}
	for (const lang of ['zh_Hans','zh_Hant']) {
		ap.stations=[client];
		const po=fs.readFileSync('luci-app-pipit/po/'+lang+'/pipit.po','utf8');
		dialogLanguage=new Map([...po.matchAll(/^msgid "(.+)"\nmsgstr "(.+)"$/gm)].map(m=>[m[1],m[2]]));
		const tr=key=>dialogLanguage.get(key);
		const translated=await view.render();
		const pane=[...translated.walk()].find(n=>n.id==='pipit-panel-clients');
		assert(pane.textContent.includes(tr('Inferred WLAN')));
		pane.button(tr('Details')).click();
		assert(modal.textContent.includes(tr('The AP reported a signal on this radio. Pipit suggests the only configured WLAN. The association is unconfirmed.')));
		modal.button(tr('Close')).click();
		ap.stations=[presence];
		await polls.at(-1).fn();
		pane.button(tr('Details')).click();
		assert(tr(explained) && modal.textContent.includes(tr(explained)));
		assert(modal.textContent.includes(tr('Seconds since radio report')+'4'));
		modal.button(tr('Close')).click();
		const history=new Function('baseclass','_',fs.readFileSync(resourceRoot+'pipit/journal.js','utf8'))({extend:v=>v},tr);
		for (const code of ['client.sample','client.signal_end','client.signal_expired'])
			assert(history.title({code}));
		dialogLanguage.clear();
	}
	ap.stations=[];
	state(['client.sample','client.signal_end']);
	await poll.fn();
	assert(!overview.querySelector('.pipit-station'));
	assert.match(clients.textContent,/No clients reported yet/);
	await log.button('Refresh history').click();
	assert.match(log.textContent,/no clients on this radio/);
	log.button('Details').click();
	assert.match(modal.textContent,/No client departure was confirmed/);
	assert.deepEqual([actionCalls,saves,applies],initial);
}

async function testHostHints() {
	admin=false;
	// Host hints are per-view labels only, including for a read-only user.
	const hintMac='02:00:00:00:00:ac';
	const station={mac:hintMac,slot:'radio1_wlan1',name:''};
	statusOverride={devices:[{...data.devices[0],stations:[station]}],events:[]};
	hostHints={[hintMac.toUpperCase()]:{name:'desk.local'},other:{name:'unrelated.local'}};
	const hintView=await view.render(), hintPoll=polls.at(-1);
	const hinted=[...hintView.walk()].find(n=>n.id==='pipit-panel-clients');
	const firstCell=()=>hinted.querySelector('tbody').firstChild.children[1];
	const reads=hostReads;
	assert.equal(firstCell().querySelector('small').textContent,'desk.local');
	assert.equal(station.name,'');
	assert(!hinted.textContent.includes('unrelated.local'));
	const lookup=hinted.querySelector('input');
	lookup.value='desk.local';
	lookup.oninput();
	assert(firstCell().textContent.includes(hintMac));
	lookup.value='';
	lookup.oninput();
	station.name='Manual';
	await hintPoll.fn();
	assert.equal(firstCell().querySelector('small').textContent,'Manual');
	assert(!hinted.textContent.includes('desk.local'));
	station.name='';
	await hintPoll.fn();
	assert.equal(firstCell().querySelector('small').textContent,'desk.local');
	assert.equal(hostReads,reads);
	hinted.button('Details').click();
	assert(!modal.button('Rename'));
	modal.button('Close').click();
	hostHints=new Error('Permission denied');
	const limited=await view.render();
	const limitedClients=[...limited.walk()].find(n=>n.id==='pipit-panel-clients');
	const unnamed=limitedClients.querySelector('tbody').firstChild.children[1];
	assert.equal(unnamed.textContent,hintMac);
	assert(!unnamed.querySelector('small') && !unnamed.querySelector('br'));
	const samples=[-127,-76,-75,-66,-65,-56,-55,-1];
	statusOverride.devices[0].stations=samples.map((rssi,i)=>({...station,mac:hintMac.slice(0,-1)+i,rssi}));
	await polls.at(-1).fn();
	assert.deepEqual(signalLevels(limitedClients),[1,1,2,2,3,3,4,4]);
	statusOverride.devices[0].stations=[null,0,15,-128].map((rssi,i)=>({...station,mac:hintMac.slice(0,-1)+i,rssi}));
	await polls.at(-1).fn();
	assert.deepEqual(signalLevels(limitedClients),[]);
	assert(limitedClients.textContent.includes('-128 dBm'));
	hostHints={};
}

async function testBatchReview() {
	for (const key of Object.keys(config)) delete config[key];
	const ssid='Test <Service>', privateValue='private-draft-marker';
	config.main={'.name':'main','.type':'controller',enabled:'1',interface:'lo'};
	config.w={'.name':'w','.type':'wlan',profile:'default',slot:'radio1_wlan1',ssid,
		vlan:'3',key:privateValue,allow_mac:['02:00:00:00:00:09']};
	const ap=(i,name,ap_group='default')=>({identity:'02:00:00:00:00:0'+i,name,status:'adopted',
		ap_group,session:i,driver:'modern',profiles:['default'],networks:[],radios:[],stations:[],
		connected:i!==3,configured:i!==3,model:'Test',hardware:'1.0',firmware:'Example'});
	const base={instance:'test',reload_revision:4,discovery_only:false,events:[],profiles:['default'],
		ap_groups:[{id:'g1',name:'First floor'},{id:'g2',name:'Empty'}],
		devices:[ap(1,'Hall','g1'),ap(2,'Living Room'),ap(3,'Studio')]};
	const before={ssid,vlan:3,profile:'default',enabled:true,active:true,auth:2,cipher:2,security:1,
		rekey:'30',hidden:0,isolate:'0',max_sta:0};
	const wlan={kind:'wlan',slot:'radio1_wlan1',current:before,
		after:{...before,vlan:19,window:[1,540,1080]},state:'ready',remove:true,set:true};
	const radio={radio:1,channel:'6',mode:'4',bandwidth:'1',power:'3'};
	const plans=[
		{state:'ready',items:[wlan,{kind:'radio',radio:1,current:radio,after:radio,state:'unchanged'},
			{kind:'port',state:'skipped',reason:'no_map',current:null,after:null}],warnings:[]},
		{state:'ready',items:[wlan,{kind:'radio',state:'ready',radio:1,current:radio,after:{...radio,channel:'11'}}],warnings:[]},
		{state:'skipped',reason:'offline',items:[{...wlan,state:'skipped',reason:'offline'}],warnings:[]}
	];
	const reply=({selection})=>batchResponse(statusOverride,selection,plans);
	const fresh=()=>structuredClone(base);
	const initial=[saves,applies,actionCalls,portCalls.length];
	const tr=key=>dialogLanguage.get(key) || key;
	const button=key=>modal.button(tr(key));
	const compare=()=>button('Compare changes').click();
	const confirm=()=>button('Save & Apply');
	const choose=value=>{
		const el=modal.querySelector('select');
		el.value=value;
		el.onchange();
	};
	const render=async()=>{
		const tree=await view.render();
		const live=polls.at(-1);
		const list=[...tree.walk()].find(n=>n.id==='pipit-panel-aps');
		return {list,open:()=>list.button(tr('Review changes')).click(),poll:async(next)=>{
			statusOverride=next; await live.fn();
		}};
	};
	batchRequest=reply;
	statusOverride=fresh();
	admin=true;
	const app=await render();
	const rows=view.editor.lists.rows();
	rows.wlan[0].vlan='19';
	rows.wlan[0].key='edited-draft-marker';
	const checkGroup=async()=>{
		app.open();
		choose('g2');
		assert(button('Compare changes').disabled);
		choose('g1');
		await compare();
		assert.equal(modalTitle,'Batch configuration review');
		assert(confirm() && !confirm().disabled,notification);
		assert.deepEqual(batchCalls.at(-1).selection,{group:'g1'});
	};
	await checkGroup();
	const content=modal.textContent;
	for (const part of ['Selected APs 1','Also affected 2','Hall','Living Room','Studio','First floor',
		'VLAN 3','VLAN 19','Monday 09:00–18:00 UTC','Channel 11','AP','Unchanged','Ready','Skipped',
		'Jack mapping','No active managed session','Save & Apply is global','Unknown']) assert(content.includes(part),part);
	assert(!content.includes(privateValue) && !content.includes('edited-draft-marker'));
	const projection=batchCalls.at(-1);
	assert(projection.rows[1].credential_changed);
	assert(!/key"|allow_mac|deny_mac|private-draft-marker|edited-draft-marker|00:09/.test(JSON.stringify(projection)));
	const outside=reply(projection);
	assert(!batch.inspect(statusOverride,projection.selection,{...outside,targets:outside.targets.slice(1)}));
	assert(!batch.inspect(statusOverride,projection.selection,{...outside,targets:outside.targets.slice(0,2)}));
	assert(!batch.inspect(statusOverride,projection.selection,{...outside,delivery:'sent'}));
	const changed=fresh();
	changed.devices.reverse();
	changed.devices[0].stations.push({mac:'fixture',name:'Another'});
	await app.poll(changed);
	assert.equal(modal.textContent,content);
	button('Change selection').click();
	choose('some');
	assert(button('Compare changes').disabled);
	const boxes=modal.querySelectorAll('input');
	boxes[0].checked=true; boxes[0].onchange();
	boxes[1].checked=true; boxes[1].onchange();
	await compare();
	assert.deepEqual(batchCalls.at(-1).selection.aps,changed.devices.slice(0,2).map(a=>a.identity));
	assert(modal.textContent.includes('Also affected 1'));
	for (const edit of [
		d=>d.devices[1].ap_group='g1',d=>d.devices[1].session++,d=>d.devices[1].profiles.push('extra'),
		d=>d.devices[1].identity='replacement',d=>d.devices[1].connected=false,
		d=>d.devices[1].capabilities={source:'join',radios:[]},d=>d.devices[1].networks.push({slot:'radio2_wlan1',ssid:'New'}),
		d=>d.devices[1].ethernet_ports={join:1},d=>d.reload_revision++,d=>d.instance='restart'
	]) {
		await app.poll(fresh());
		await checkGroup();
		const apply=confirm(), next=fresh();
		edit(next);
		await app.poll(next);
		assert(!confirm() && button('Review again'));
		await apply.click();
	}
	await app.poll(fresh());
	await checkGroup();
	admin=false;
	await confirm().click();
	admin=true;
	assert(!confirm() && button('Review again'));
	await checkGroup();
	// No intervening status poll. The last check itself must reject a move.
	statusOverride=fresh();
	statusOverride.devices[1].ap_group='g1';
	await confirm().click();
	assert(!confirm() && button('Review again'));
	await app.poll(fresh());
	await checkGroup();
	rows.wlan[0].vlan='20';
	await confirm().click();
	assert(!confirm());
	rows.wlan[0].vlan='19';
	await checkGroup();
	config.w.key='changed-elsewhere';
	await confirm().click();
	assert(!confirm());
	config.w.key=privateValue;
	await checkGroup();
	batchRequest=draft=>({...reply(draft),revision:8});
	await confirm().click();
	assert(!confirm());
	batchRequest=draft=>batchResponse(statusOverride,draft.selection,[plans[0],
		{state:'blocked',reason:'busy',warnings:[],items:[{...wlan,state:'blocked',reason:'busy'}]},plans[2]]);
	app.open();
	choose('g1');
	await compare();
	assert(confirm().disabled && modal.textContent.includes('AP busy'));
	await confirm().click();
	// A delayed comparison after a session change cannot reopen the dialog.
	let respond;
	batchRequest=draft=>new Promise(resolve=>{respond=()=>resolve(reply(draft));});
	app.open();
	const pending=compare();
	await new Promise(resolve=>setImmediate(resolve));
	assert(respond);
	const other=fresh();
	other.devices[0].session++;
	await app.poll(other);
	respond();
	await pending;
	assert(!confirm());
	await app.poll(fresh());
	batchRequest=draft=>batchResponse(statusOverride,draft.selection,[plans[0],
		{state:'blocked',reason:'preview_only',warnings:[],items:[{
			kind:'port',state:'blocked',reason:'preview_only',jack:1,
			current:{mode:'default'},after:{mode:'access',vlan:101}
		}]},plans[2]]);
	app.open();
	choose('g1');
	await compare();
	assert(confirm().disabled && modal.textContent.includes('Default LAN') &&
		modal.textContent.includes('Access VLAN 101') && modal.textContent.includes('Port changes are preview only.'));
	button('Close').click();
	const many=fresh();
	for (let i=4;i<=10;i++) many.devices.push({...ap(i,'Spare '+i),identity:'fixture-'+i});
	await app.poll(many);
	batchRequest=reply;
	await checkGroup();
	assert(!modal.textContent.includes('Spare 10') && button('Previous').disabled);
	button('Next').click();
	assert(modal.textContent.includes('Spare 10') && button('Next').disabled);
	button('Previous').click();
	assert(modal.textContent.includes('Hall') && !modal.textContent.includes('Spare 10'));
	button('Close').click();
	assert.deepEqual([saves,applies,actionCalls,portCalls.length],initial);
	await app.poll(fresh());
	await checkGroup();
	savedHook=()=>{statusOverride=fresh(); statusOverride.devices[1].session++;};
	await confirm().click();
	savedHook=null;
	assert.equal(applies,initial[1]);
	assert.equal(saves,initial[0]+1);
	assert.match(notification,/staged but were not applied/);
	await app.poll(fresh());
	pendingEdits=[['set','w','key','edited-draft-marker']];
	await checkGroup();
	assert(batchCalls.at(-1).rows[1].credential_changed);
	await confirm().click();
	assert.equal(applies,initial[1]+1,notification);
	assert.equal(saves,initial[0]+2);
	assert.equal(actionCalls,initial[2]);
	pendingEdits=[];
	await checkGroup();
	savedHook=()=>{config.w.key='concurrent-private-edit';};
	await confirm().click();
	savedHook=null;
	assert.equal(applies,initial[1]+1);
	assert.match(notification,/staged but were not applied/);
	assert(!JSON.stringify(batchCalls).includes('concurrent-private-edit'));
	const report=fresh();
	report.devices[0].reload_work={current:true,reason:'',steps:[{op:'delete',state:'acknowledged'},
		{op:'set',state:'failed'},{op:'wireless',state:'skipped'}]};
	report.devices[1].reload_work={current:true,reason:'',steps:[{op:'wireless',state:'sent'}]};
	report.devices[2].reload_work={current:false,reason:'offline',steps:[]};
	await app.poll(report);
	app.list.button('Last reload results').click();
	for (const key of ['Sent','Acknowledged','Skipped','Failed']) assert(modal.textContent.includes(key));
	assert(!modal.textContent.includes('independently verified'));
	const reported=structuredClone(report);
	reported.devices[1].reload_work={current:true,reason:'',steps:[{op:'wireless',state:'acknowledged'}],
		channels:[{radio:1,match:true},{radio:2,match:false}]};
	await app.poll(reported);
	assert(button('Refresh'));
	button('Refresh').click();
	assert(modal.textContent.includes('Failed') && modal.textContent.includes('Channel independently verified'));
	assert(modal.textContent.includes('Reported channel differs'));
	const reads=[batchCalls.length,saves,applies,actionCalls,configReads];
	admin=false;
	const reader=await render();
	assert(!reader.list.button('Review changes'));
	reader.list.button('Last reload results').click();
	assert(modal.textContent.includes('Failed'));
	await view.handleSaveApply(null,'0');
	assert.deepEqual([batchCalls.length,saves,applies,actionCalls,configReads],reads);
	for (const lang of ['zh_Hans','zh_Hant']) {
		admin=true;
		const po=fs.readFileSync('luci-app-pipit/po/'+lang+'/pipit.po','utf8');
		dialogLanguage=new Map([...po.matchAll(/^msgid "(.+)"\nmsgstr "(.+)"$/gm)].map(m=>[m[1],m[2]]));
		const translated=await render();
		translated.open();
		choose('g1');
		await compare();
		assert(confirm() && modal.textContent.includes(tr('Also affected')));
		assert(!modal.textContent.includes('edited-draft-marker'));
		button('Close').click();
		translated.list.button(tr('Last reload results')).click();
		assert(modal.textContent.includes(tr('Failed')));
		button('Close').click();
		dialogLanguage.clear();
	}
	// Empty inventory may use the ordinary footer. The first adoption
	// during Save must invalidate that path before global Apply.
	statusOverride={...fresh(),devices:[]};
	await render();
	const initialApplies=applies, calls=batchCalls.length;
	await view.handleSaveApply(null,'0');
	assert.equal(applies,initialApplies+1,notification);
	savedHook=()=>{statusOverride=fresh();};
	await view.handleSaveApply(null,'0');
	savedHook=null;
	assert.equal(applies,initialApplies+1);
	assert.match(notification,/staged but were not applied/);
	assert.equal(batchCalls.length,calls);
	await view.handleSaveApply(null,'0');
	assert.equal(modalTitle,'Batch configuration review');
	button('Close').click();
}

async function testAPGroups() {
	const acl=JSON.parse(fs.readFileSync('luci-app-pipit/root/usr/share/rpcd/acl.d/luci-app-pipit.json'))['luci-app-pipit'];
	assert(!acl.read.ubus.pipit.includes('action') && acl.write.ubus.pipit.includes('action'));
	const initial={instance:'one',ap_groups:[],discovery_only:true,events:[],devices:[],profiles:['default','office']};
	const ap=(identity,name,ap_group='default')=>({identity,name,ap_group,status:'adopted',connected:true,
		driver:'modern',profiles:['default','office'],networks:[{slot:'radio1_wlan1',ssid:'Wi-Fi '+name}],
		stations:[{name:'Client '+name,mac:'Station '+identity,slot:'radio1_wlan1',evidence:'join'}]});
	const aps=[{...ap('one','Hall'),source_ip:'192.0.2.10'},{...ap('two','Studio'),connected:false,stations:[]},ap('three','Kitchen'),
		{...ap('new','New AP'),connected:false,status:'pending',stations:[]}];
	const group='Upper '+middleDot+' <Floor>';
	const select=(node,label)=>node.querySelectorAll('select').find(x=>x['aria-label']===label);
	const choose=(input,value)=>{input.value=value; input.onchange();};
	const setName=value=>{
		const input=modal.querySelector('input');
		input.value=value;
		input.oninput();
	};
	const views=tree=>{
		const panel=id=>[...tree.walk()].find(n=>n.id==='pipit-panel-'+id);
		const poll=polls.at(-1);
		return {home:panel('overview'),list:panel('aps'),clients:panel('clients'),
			poll:async next=>{statusOverride=next; await poll.fn();}};
	};
	admin=true;
	statusOverride=initial;
	const jobs=[];
	let serial=0;
	groupRequest=(op,id,value)=>{
		jobs.push([op,id,value]);
		const state=structuredClone(statusOverride);
		if (op==='group_create') state.ap_groups.push({id:'g'+(++serial),name:value});
		else if (op==='group_rename') state.ap_groups.find(g=>g.id===id).name=value;
		else if (op==='group_move') state.devices.find(d=>d.identity===id).ap_group=value;
		else {
			assert.equal(op,'group_delete');
			assert.equal(state.ap_groups.find(g=>g.id===id).name,value);
			state.ap_groups=state.ap_groups.filter(g=>g.id!==id);
			for (const d of state.devices) if (d.ap_group===id) d.ap_group='default';
		}
		statusOverride=state;
		return {ok:true,delivery:'none'};
	};
	const tree=await view.render(), {home,list,clients,poll}=views(tree);
	const draft=[...tree.walk()].find(n=>n.id==='pipit-panel-controller').querySelector('input');
	draft.value='local draft';
	const unchanged=()=>[saves,applies,configReads,networkReads,JSON.stringify(config),draft.value,polls.length];
	const prior=unchanged();
	const manage=list.button('Manage groups'), filter=node=>select(node,'AP group');
	const scope='Filters the topology, network assignments and AP traffic.';
	const toolbar=node=>[...node.walk()].find(n=>n.class?.split(' ').includes('pipit-overview-filter'));
	const hidden=()=>{
		for(const node of [home,list,clients]) assert(!filter(node));
		assert(toolbar(home).hidden);
	};
	hidden();
	assert(manage && !manage.disabled && !manage.parentNode.hidden);
	manage.click();
	assert.equal(modalTitle,'Manage groups');
	assert(!modal.button('Rename') && !modal.button('Delete group'));
	for(const value of ['   ','X'.repeat(51)]) {
		setName(value);
		assert(modal.button('Create group').disabled);
	}
	setName('  North  ');
	await modal.button('Create group').click();
	assert.deepEqual(jobs,[['group_create','','North']]);
	assert(!modal.button('Move AP'));
	assert(modal.textContent.includes('Adopt an access point'));
	modal.button('Close').click();
	await poll({...statusOverride,discovery_only:false,devices:aps});
	for(const node of [home,list,clients]) assert.equal(filter(node).children.length,3);
	const bar=toolbar(home), summary=home.button('Add new AP').parentNode.parentNode;
	assert(!bar.hidden && bar.contains(filter(home)));
	assert.equal(bar.querySelector('label').for,filter(home).id);
	assert.equal(bar.querySelector('label').textContent,'AP group');
	assert.equal(bar.querySelector('span').id,filter(home)['aria-describedby']);
	assert.equal(bar.querySelector('span').textContent,scope);
	assert(summary.contains(home.button('Review pending APs')) && !summary.contains(bar));
	assert.equal(summary.parentNode,bar.parentNode);
	assert(bar.parentNode.children.indexOf(bar)<bar.parentNode.children.indexOf(home.querySelector('section')));
	assert.equal(home.button('Zoom in').parentNode,home.button('Zoom out').parentNode);
	assert.equal(list.querySelector('h3').textContent,'Access points');
	assert.equal(clients.querySelector('h3').textContent,'Clients');
	manage.click();
	const move=async (id,destination)=>{
		const input=select(modal,'Access point');
		assert(!input.children.some(o=>o.value==='new'));
		choose(input,id);
		assert(modal.button('Move AP').disabled);
		choose(filter(modal),destination);
		assert(!modal.button('Move AP').disabled);
		await modal.button('Move AP').click();
		assert.deepEqual(jobs.at(-1),['group_move',id,destination]);
	};
	await move('one','g1');
	await move('two','g1');
	await move('two','default');
	const totals=summary.textContent;
	assert.match(totals,/2 APs online, 2 clients/);
	for(const node of [home,list,clients]) choose(filter(node),'g1');
	assert.equal(summary.textContent,totals);
	assert(!home.button('Review pending APs').hidden);
	assert(home.textContent.includes('Wi-Fi Hall') && !home.textContent.includes('Wi-Fi Kitchen'));
	assert.equal(home.querySelector('.pipit-branches').children.length,1);
	const meta=home.querySelector('.pipit-ap-meta');
	assert.deepEqual(meta.children.map(n=>n.textContent),['192.0.2.10','North']);
	assert.equal(meta.parentNode.children.length,3);
	assert(home.querySelectorAll('tbody').every(t=>t.children.length===1 && t.textContent.includes('North')));
	assert.equal(list.querySelector('tbody').children.length,1);
	assert.match(clients.querySelector('tbody').textContent,/Client Hall/);
	assert.equal(clients.querySelector('tbody').firstChild.children[3].querySelector('small').textContent,'North');
	assert(!clients.querySelector('tbody').textContent.includes('Kitchen'));
	modal.button('Rename').click();
	setName(group);
	await poll({...statusOverride,devices:[...statusOverride.devices].reverse()});
	assert.equal(modal.querySelector('input').value,group);
	await modal.button('Save').click();
	assert.deepEqual(jobs.at(-1),['group_rename','g1',group]);
	for(const node of [home,list,clients]) {
		assert.equal(filter(node).value,'g1');
		assert(node.querySelector('tbody').textContent.includes(group));
	}
	assert.equal(filter(list).children.at(-1).textContent,group);
	choose(filter(list),'default');
	const state=select(list,'Filter Access points');
	choose(state,'offline');
	assert.equal(list.querySelector('tbody').children.length,1);
	assert.match(list.querySelector('tbody').textContent,/Studio/);
	choose(filter(list),'g1');
	assert(!list.querySelector('tbody'));
	home.button('Review pending APs').click();
	assert.equal(filter(list).value,'');
	assert.equal(state.value,'pending');
	assert.match(list.querySelector('tbody').textContent,/New AP/);
	assert.deepEqual(list.querySelector('tbody').firstChild.children.slice(6,9).map(c=>c.textContent),['–','–','–']);
	choose(state,'');
	choose(filter(list),'g1');
	manage.click();
	const populated=statusOverride;
	modal.button('Delete group').click();
	assert(modal.textContent.includes(group));
	modal.button('Dismiss').click();
	assert.equal(jobs.length,5);
	// A stale open edit cannot silently target a different group or membership.
	modal.button('Delete group').click();
	await poll({...populated,ap_groups:[{id:'g1',name:'Changed'}]});
	await modal.button('Delete group').click();
	assert.equal(jobs.length,5);
	assert.match(notification,/Reopen Manage groups/);
	await poll(populated);
	manage.click();
	actionError='Duplicate AP group name';
	setName(group);
	await modal.button('Create group').click();
	assert.equal(modal.querySelector('input').value,group);
	assert.match(notification,/already in use/);
	actionError=null;
	modal.button('Delete group').click();
	await modal.button('Delete group').click();
	assert.deepEqual(jobs.at(-1),['group_delete','g1',group]);
	hidden();
	assert(list.button('Manage groups') && !list.button('Manage groups').disabled);
	assert.equal(list.querySelector('tbody').children.length,4);
	assert.equal(clients.querySelector('tbody').children.length,2);
	assert(statusOverride.devices.every(a=>a.ap_group==='default'));
	assert(!modal.button('Move AP'));
	modal.button('Close').click();
	await poll({error:'Connection refused'});
	assert(manage.disabled);
	await poll(populated);
	assert(!manage.disabled);
	assert.deepEqual(unchanged(),prior);
	const access=()=>[actionCalls,saves,applies,configReads,networkReads,jobs.length,JSON.stringify(config)];
	const baseline=access();
	admin=false;
	const reader=views(await view.render());
	assert(!reader.list.button('Manage groups') && !reader.list.button('Manage'));
	choose(filter(reader.clients),'default');
	assert(!reader.clients.querySelector('tbody').textContent.includes('Client Hall'));
	assert(reader.clients.querySelector('tbody').textContent.includes('Client Kitchen'));
	choose(filter(reader.home),'g1');
	await reader.poll({...populated,devices:aps});
	assert.match(reader.home.textContent,/No access points in this group/);
	assert(!toolbar(reader.home).hidden && !filter(reader.home).disabled);
	await reader.poll({...initial,devices:aps});
	assert(!filter(reader.list) && !filter(reader.clients) && !filter(reader.home));
	assert.deepEqual(access(),baseline);
	for(const lang of ['zh_Hans','zh_Hant']) {
		const po=fs.readFileSync('luci-app-pipit/po/'+lang+'/pipit.po','utf8');
		dialogLanguage=new Map([...po.matchAll(/^msgid "(.+)"\nmsgstr "(.+)"$/gm)].map(m=>[m[1],m[2]]));
		const tr=key=>dialogLanguage.get(key);
		admin=true;
		statusOverride=populated;
		const translated=views(await view.render());
		assert.equal(select(translated.home,tr('AP group')).children[0].textContent,tr('All groups'));
		assert(tr(scope) && toolbar(translated.home).textContent.includes(tr(scope)));
		const headers=translated.list.querySelector('thead').firstChild.children.map(h=>h.textContent);
		assert.deepEqual(headers.slice(6,9),['Band','Channel','Clients / limit'].map(tr));
		translated.list.button(tr('Manage groups')).click();
		for (const key of ['Create group','Rename','Delete group','Move AP']) assert(modal.button(tr(key)));
		assert(modal.textContent.includes(tr('Default')) && modal.textContent.includes(group));
		modal.button(tr('Close')).click();
		dialogLanguage.clear();
	}
	groupRequest=null;
}

async function testAPSetup() {
	const ap=(i,pending)=>({identity:'Fixture '+i,status:pending?'pending':'adopted',connected:false,
		driver:'modern',profiles:[],stations:[],networks:[],apply_slots:{}});
	const status=(devices,passive=false)=>({devices,discovery_only:passive,events:[],profiles:[],countries:[]});
	const inventory=Array.from({length:12},(_,i)=>ap(i,false));
	const literal='Studio '+middleDot+' West';
	inventory[0].name=literal;
	inventory[0].networks=[{slot:'radio1_wlan1',ssid:'Guest '+middleDot+' WLAN'}];
	const peers=Array.from({length:11},(_,i)=>ap(20+i,true));
	config.main.enabled='0';
	for (admin of [true,false]) {
		statusOverride=status([]);
		const start=polls.length;
		const tree=await view.render(), live=polls.at(-1);
		const panel=id=>[...tree.walk()].find(n=>n.id==='pipit-panel-'+id);
		const tab=id=>[...tree.walk()].find(n=>n.id==='pipit-tab-'+id);
		const home=panel('overview'), list=panel('aps');
		const add=home.button('Add new AP'), review=node=>node.button('Review pending APs');
		const settings=node=>node.button('Open controller settings');
		const filter=list.querySelector('select'), search=list.querySelector('input');
		assert.equal(search['aria-label'],'Search Access points');
		assert.equal(filter['aria-label'],'Filter Access points');
		const rows=()=>list.querySelector('tbody').children;
		assert.equal(live.interval,10);
		assert.equal(polls.length,start+1);
		const draft=admin && panel('controller').querySelector('input');
		if (draft) draft.value='unsaved';
		const unchanged=()=>[actionCalls,saves,applies,networkReads,configReads,eventCalls.length,
			JSON.stringify(config),draft && draft.value,polls.length];
		const initial=unchanged();
		let expectedReads=statusReads;
		const poll=async next=>{
			statusOverride=next;
			await live.fn();
			assert.equal(statusReads,++expectedReads);
		};
		assert(!home.hidden && !add.hidden && review(home).hidden);
		assert.match(home.textContent,/Waiting for access points/);
		const notice=[...home.walk()].find(n=>n.role==='status' && n.firstChild?.tag==='strong');
		assert.equal(notice.role,'status');
		assert.equal(notice.firstChild.textContent,'Controller running');
		assert.equal(notice.children[1].textContent,'0 APs online, 0 clients, 0 discovery requests');
		add.click();
		assert.equal(modalTitle,'Add new AP');
		const guide=modal, steps=guide.querySelector('ol').children;
		assert.equal(steps.length,3);
		assert.match(steps[0].textContent,/FAT\/FIT.*FIT \(managed mode\).*before connecting power.*printed label/);
		assert.match(steps[1].textContent,/uplink.*Ethernet.*router LAN port.*switch port.*same network.*controller/);
		assert.match(steps[2].textContent,/compatible PoE.*power supply.*power.*Ethernet link/);
		const img=steps[0].querySelector('img');
		assert.equal(img.src,'/luci-static/resources/pipit/fit-switch.svg');
		assert.match(img.alt,/FAT\/FIT switch set to FIT/);
		assert.deepEqual([img.width,img.height],[168,72]);
		assert.equal(img.parentNode.class,'pipit-fit-switch');
		assert(!guide.button('Adopt AP') && review(guide).hidden);
		assert(guide.button('Close').hasAttribute('data-modal-cancel'));
		assert.equal(!!settings(guide),admin);
		const closeCount=closes;
		const first=review(guide);
		await poll({...status([peers[0]]),counters:{discovery_requests:1}});
		assert.equal(notice.children[1].textContent,'0 APs online, 0 clients, 1 discovery request');
		assert.equal(modal,guide);
		assert(!home.hidden && !review(home).hidden && !first.hidden);
		assert.match(guide.textContent,/One AP is waiting for review/);
		assert.match(home.textContent,admin ? /Manage → Adopt AP.*active join without provisioning/ : /ask an administrator to adopt/);
		assert.equal(home.textContent.includes('Manage → Adopt AP'),admin);
		assert.equal(first,review(guide));
		first.click();
		assert.equal(closes,closeCount+1);
		assert(!list.hidden && filter.focused);
		assert.equal(filter.value,'pending');
		assert.equal(rows().length,1);
		assert.equal(!!list.button('Manage'),admin);
		if (admin) {
			list.button('Manage').click();
			assert.equal([...modal.walk()].find(n=>n.id==='pipit-field-driver').value,'probe');
			assert(modal.button('Adopt AP'));
			modal.button('Close').click();
		}
		// A hint is searchable but cannot grant catalog support or Modern.
		const panelAP={...peers[0],model:'',driver:'probe',hardware:'3.0',
			firmware:'1.0.9 Build 20200812 Rel.2603',discovery_model_hint:'TL-AP306I-PoE'};
		const automatic={...panelAP,identity:'02:00:00:00:00:fe',name:'TL-AP306I-PoE-00FE',name_automatic:true};
		await poll(status([automatic,{...automatic,identity:'02:00:00:00:00:aa',name:'TL-AP306I-PoE-00AA'}]));
		search.value='ap306i-poe-00fe'; search.oninput();
		assert.equal(rows().length,1);
		assert(rows()[0].textContent.includes(automatic.name));
		assert(rows()[0].textContent.includes(automatic.identity));
		function checkModel(node) {
			assert(node.textContent.includes('TL-AP306I-PoE'));
			assert(!node.textContent.includes('(?)'));
			assert(!node.textContent.includes('Inferred from discovery profile'));
		}
		checkModel(list.querySelector('tbody'));
		const checkPanelIcon=node=>assert([...node.walk()].some(n=>n.class==='pipit-ap-icon' && n.style?.includes('wall-two.svg')));
		checkPanelIcon(list);
		list.button('Details').click();
		await new Promise(resolve=>setImmediate(resolve));
		checkModel(modal.querySelector('.pipit-device-header'));
		assert.equal(modal.querySelector('.pipit-device-header').textContent.split('TL-AP306I-PoE').length,2);
		assert(modal.querySelector('.pipit-device-header').textContent.includes(automatic.name));
		assert(modal.textContent.includes('Model source'));
		assert(modal.textContent.includes('Inferred from discovery profile'));
		checkPanelIcon(modal);
		assert(!modal.textContent.includes('Hardware reference'));
		modal.button('Close').click();
		if (admin) {
			list.button('Manage').click();
			const mode=[...modal.walk()].find(n=>n.id==='pipit-field-driver');
			assert.equal(mode.value,'probe');
			assert.deepEqual(mode.children.map(n=>n.value),['probe','legacy']);
			modal.button('Close').click();
		}
		filter.value=''; filter.onchange();
		await poll(status([{...automatic,status:'adopted'}]));
		assert(home.querySelector('.pipit-topology').textContent.includes(automatic.name));
		if (admin) {
			list.button('Manage').click();
			const alias=[...modal.walk()].find(n=>n.id==='pipit-field-alias');
			assert.equal(alias.value,'');
			assert.equal(alias.placeholder,automatic.name);
			assert(modal.textContent.includes('Leave blank to use the model'));
			modal.button('Close').click();
		}
		else assert(![...list.walk()].some(n=>n.tagName==='BUTTON' && n.textContent==='Manage'));
		search.value='ap306i';search.oninput();
		await poll(status([{...automatic,status:'adopted',name:'Hall',name_automatic:false}]));
		assert(home.querySelector('.pipit-topology').textContent.includes('Hall'));
		assert(!home.querySelector('.pipit-topology').textContent.includes(automatic.name));
		checkModel(home.querySelector('.pipit-topology'));
		checkModel(rows()[0]);
		await new Promise(resolve=>setImmediate(resolve));
		checkPanelIcon(home.querySelector('.pipit-topology'));
		search.value=''; search.oninput();
		for (const change of [{firmware:'other'},{hardware:'2.0'},{model:'TL-Other'},{model:'TL-AP306I-PoE'},{discovery_model_hint:'unknown'}]) {
			await poll(status([{...panelAP,...change}]));
			assert.equal(list.querySelector('.pipit-ap-model').textContent,change.model || 'Unknown');
			if (change.model==='TL-AP306I-PoE') {
				list.button('Details').click();
				assert(modal.textContent.includes('Reported by the AP during discovery'));
				assert(!modal.textContent.includes('Inferred from discovery profile'));
				modal.button('Close').click();
			}
			if (!change.model) assert([...list.walk()].some(n=>n.class==='pipit-ap-icon pipit-ap-icon-generic'));
		}
		// A textless XAP has its own exact discovery profile. Its icon
		// and plain label do not grant catalog details or panel policy.
		const xap={...panelAP,hardware:'1.0',firmware:'1.0.11 Build 20220704 Rel.57012',
			discovery_model_hint:'TL-XAP1800GI-PoE'};
		await poll(status([xap,panelAP]));
		search.value='xap1800gi'; search.oninput();
		assert.equal(rows().length,1);
		assert.equal(list.querySelector('.pipit-ap-model').textContent,xap.discovery_model_hint);
		assert([...list.walk()].some(n=>n.class==='pipit-ap-icon' && n.style?.includes('wall-edge.svg')));
		list.button('Details').click();
		await new Promise(resolve=>setImmediate(resolve));
		assert(modal.textContent.includes('Inferred from discovery profile'));
		assert(!modal.textContent.includes('Hardware reference'));
		modal.button('Close').click();
		if (admin) {
			list.button('Manage').click();
			const mode=[...modal.walk()].find(n=>n.id==='pipit-field-driver');
			assert.equal(mode.value,'probe');
			assert.deepEqual(mode.children.map(n=>n.value),['probe','legacy','modern']);
			modal.button('Close').click();
		}
		else assert(!list.button('Manage'));
		search.value=''; search.oninput();
		for (const change of [{firmware:'1.0.9 Build 20211202 Rel.58279'},{hardware:'2.0'},
			{discovery_model_hint:'TL-AP306I-PoE'},{model:'TL-Other'}]) {
			await poll(status([{...xap,...change}]));
			assert.equal(list.querySelector('.pipit-ap-model').textContent,change.model || 'Unknown');
		}
		// The old status API has the numeric Join profile, but no product text.
		// Keep the inference inside this view. A newer controller owns the result.
		const older={...xap,identity:'02:00:00:00:00:cd',status:'adopted',connected:true,phase:'run',session:7,
			discovery_model_hint:undefined,name:'AP-00CD',name_automatic:true,invalid_capabilities:0,
			capabilities:{source:'join',vendor:0,version:1,hardware:'1.0',model_id:26701133,
				radios:['5','2.4'].map(band_ghz=>({band_ghz,max_ssids:8,max_stations:128}))}};
		const olderSession={identity:older.identity,idle_seconds:17};
		const oldStatus=(changes={},report={},data={})=>({...status([{...older,...changes,
			capabilities:{...older.capabilities,...report}}]),instance:'test',sessions:[olderSession],...data});
		const oldPayload=oldStatus();
		await poll(oldPayload);
		const oldLabel='TL-XAP1800GI-PoE-00CD';
		assert.equal(oldPayload.devices[0].name,older.name);
		assert.equal(oldPayload.devices[0].model,'');
		assert.equal(oldPayload.devices[0].model_source,undefined);
		assert.equal(list.querySelector('.pipit-ap-model').textContent,xap.discovery_model_hint);
		assert(home.querySelector('.pipit-topology').textContent.includes(oldLabel));
		assert([...list.walk()].some(n=>n.class==='pipit-ap-icon' && n.style?.includes('wall-edge.svg')));
		assert(!list.textContent.includes('Inferred from current Join profile'));
		search.value=oldLabel.toLowerCase();search.oninput();
		assert.equal(rows().length,1);
		list.button('Details').click();
		await new Promise(resolve=>setImmediate(resolve));
		assert(modal.textContent.includes('Inferred from current Join profile'));
		assert(!modal.textContent.includes('Reported by the AP during Join'));
		assert(!modal.textContent.includes('Hardware reference'));
		modal.button('Close').click();
		search.value='';search.oninput();
		await poll(oldStatus({name_automatic:false}));
		assert(!list.textContent.includes(oldLabel));
		assert(list.textContent.includes(older.name));
		for (const changes of [
			[{status:'pending'}],[{connected:false}],[{phase:'joining'}],[{session:0}],[{awaiting_discovery:true}],
			[{invalid_capabilities:1}],[{model_source:'unknown'}],[{model_source:'conflict'}],[{model_conflict:true}],
			[{hardware:'2.0'}],[{firmware:'1.0.9 Build 20211202 Rel.58279'}],
			[{}, {source:'discovery'}],[{}, {vendor:1}],[{}, {version:0}],[{}, {model_id:1}],[{}, {hardware:'1.1'}],
			[{}, {radios:[]}],[{}, {radios:[older.capabilities.radios[0],older.capabilities.radios[0]]}],
			[{}, {radios:older.capabilities.radios.map(r=>({...r,max_stations:64}))}],
			[{},{},{discovery_only:true}],[{},{},{sessions:[]}],[{},{},{sessions:[{...olderSession,idle_seconds:121}]}],
			[{},{},{sessions:[olderSession,olderSession]}],[{},{},{sessions:[{...olderSession,identity:'another'}]}]
		]) {
			await poll(oldStatus(...changes));
			assert.equal(list.querySelector('.pipit-ap-model').textContent,'Unknown');
			assert(!list.textContent.includes(oldLabel));
		}
		await poll(oldStatus({model:'TL-Other'}));
		assert.equal(list.querySelector('.pipit-ap-model').textContent,'TL-Other');
		await poll(oldStatus({model_source:'join_apdb',display_model:'TL-XAP2468GI-PoE'}));
		assert.equal(list.querySelector('.pipit-ap-model').textContent,'TL-XAP2468GI-PoE');
		// Reported text can arrive after adoption. Re-render even when an
		// alias, the session, and the original discovery model stay the same.
		const reportedAP={...xap,status:'adopted',connected:true,name:'Lobby',name_automatic:false,
			model_source:'join_apdb',display_model:'TL-XAP1800GI-PoE'};
		await poll(status([reportedAP]));
		const mapText=()=>home.querySelector('.pipit-topology').textContent;
		assert(mapText().includes('Lobby') && mapText().includes(reportedAP.display_model));
		list.button('Details').click();
		assert(modal.textContent.includes('Reported by the AP during Join'));
		assert(!modal.textContent.includes('Inferred from discovery profile'));
		assert(!modal.textContent.includes('Hardware reference'));
		modal.button('Close').click();
		const different={...reportedAP,display_model:'TL-XAP2468GI-PoE',discovery_model_hint:undefined};
		await poll(status([different]));
		assert(mapText().includes(different.display_model));
		assert(!mapText().includes(reportedAP.display_model));
		search.value='2468';search.oninput();
		assert.equal(rows().length,1);
		assert.equal(list.querySelector('.pipit-ap-model').textContent,different.display_model);
		search.value='';search.oninput();
		await poll(status([{...different,model_source:'conflict',model_conflict:true,display_model:''}]));
		assert.equal(list.querySelector('.pipit-ap-model').textContent,'Unknown');
		assert(!mapText().includes(different.display_model));
		list.button('Details').click();
		assert(modal.textContent.includes('Reports disagree about the AP model or hardware revision.'));
		modal.button('Close').click();
		await poll(status([{...different,status:'pending',connected:false,model_source:'discovery_apdb'}]));
		list.button('Details').click();
		assert(modal.textContent.includes('AP database report during discovery'));
		modal.button('Close').click();
		await poll(status([{...different,model_source:'unknown',display_model:'',invalid_model_name:true}]));
		assert.equal(list.querySelector('.pipit-ap-model').textContent,'Unknown');
		list.button('Details').click();
		assert(modal.textContent.includes('The AP sent an invalid or duplicate product name.'));
		modal.button('Close').click();
		filter.value='pending'; filter.onchange();
		// Keep an unrelated filter, search, pagination and native tab badge
		// on discovery. Only an explicit shortcut opens page one of Pending.
		const badge=E('span',{class:'badge'},['1']);
		tab('aps').append(badge);
		await poll(status([{...inventory[0],connected:true,stations:[{name:literal}]}]));
		assert.equal(notice.children[1].textContent,'1 AP online, 1 client, 0 discovery requests');
		await poll(status(inventory));
		assert(review(home).hidden && !list.hidden && !home.textContent.includes('waiting for review'));
		filter.value='offline';filter.onchange();
		assert(home.textContent.includes(literal));
		assert(home.textContent.includes(inventory[0].networks[0].ssid));
		search.value=literal;search.oninput();
		assert.equal(rows().length,1);
		assert(rows()[0].textContent.includes(literal));
		assert.equal(list.querySelector('h3').textContent,'Access points');
		search.value='Fixture';search.oninput();
		list.button('Next').click();
		assert.equal(rows().length,2);
		assert.equal(list.querySelector('h3').textContent,'Access points');
		tab('overview').click();
		const last=modal;
		await poll(status([...inventory,...peers]));
		assert.equal(modal,last);
		assert(!home.hidden && !review(home).hidden && !add.focused);
		assert.match(home.textContent,/11 APs are waiting for review/);
		assert(home.querySelector('.pipit-topology'));
		assert.equal(filter.value,'offline');
		assert.equal(search.value,'Fixture');
		assert.equal(rows().length,2);
		assert.equal(tab('aps').children.at(-1),badge);
		review(home).click();
		assert.equal(filter.value,'pending');
		assert.equal(search.value,'');
		assert(!list.hidden && tab('aps')['aria-selected']==='true');
		assert.equal(rows().length,10);
		assert.equal(rows()[0].children[0].textContent,'1');
		assert.equal(list.querySelector('.pipit-results').textContent,'Results 11 / 23');
		assert.equal(list.querySelector('h3').textContent,'Access points');
		assert(list.button('Previous').disabled && !list.button('Next').disabled);
		search.value='previous selection'; search.oninput();
		assert(!list.querySelector('table'));
		tab('aps').keydown({key:'Home',preventDefault(){}});
		assert(!home.hidden && tab('overview').focused);
		add.click();
		const connected=modal;
		mockDocument.activeElement=review(connected);
		await poll(status([...inventory,...peers.map(ap=>({...ap,status:'adopted'}))]));
		assert(review(connected).hidden && review(home).hidden && connected.button('Close').focused);
		assert(!connected.textContent.includes('waiting for review'));
		assert.match(home.querySelector('.pipit-topology').textContent,/Fixture 20/);
		if (admin) assert(!settings(connected).hidden && settings(home).hidden);
		mockDocument.activeElement=null;
		await poll(status(peers,true));
		assert.equal(modal,connected);
		assert.match(connected.textContent,/Discovery only is on/);
		assert(!connected.textContent.includes('Manage → Adopt AP'));
		assert.equal(!!settings(connected),admin);
		assert(!review(connected).hidden);
		[...timers].at(-1).fn();
		assert(review(connected).hidden && review(home).hidden);
		assert(!settings(connected) || settings(connected).hidden);
		assert.match(connected.textContent,/Resume LuCI polling/);
		review(connected).click();
		assert(!home.hidden);
		await poll(status(peers,true));
		review(connected).click();
		assert(!list.hidden && filter.value==='pending');
		assert.equal(search.value,'');
		assert.equal(rows().length,10);
		if (admin) {
			list.button('Manage').click();
			assert.match(modal.textContent,/Discovery only/);
			assert(!modal.button('Adopt AP') && !modal.button('Preview'));
			modal.button('Close').click();
		}
		tab('overview').click();
		add.click();
		await poll({error:'Connection refused'});
		assert(review(home).hidden && review(modal).hidden);
		assert.match(modal.textContent,admin ? /Controller disabled/ : /Controller is not running/);
		assert.equal(!!settings(modal),admin);
		if (admin) assert(!settings(modal).hidden);
		await poll(new Error('Access denied'));
		assert.match(modal.textContent,/permission to view controller status/);
		assert(!settings(modal) || settings(modal).hidden);
		assert(!modal.textContent.includes('waiting for review'));
		await poll(status(peers,true));
		if (admin) {
			settings(modal).click();
			assert(!panel('controller').hidden);
		} else {
			modal.button('Close').click();
			assert(add.focused && !panel('controller'));
		}
		assert.equal(statusReads,expectedReads);
		assert.deepEqual(unchanged(),initial);
	}
	const fileName=resourceRoot+'pipit/fit-switch.svg';
	const svg=fs.readFileSync(fileName,'utf8');
	assert(fs.readFileSync('tools/source-files','utf8').split('\n').includes(fileName));
	assert.match(svg,/role="img" aria-labelledby="switch-title switch-detail"/);
	assert.match(svg,/<title id="switch-title">.*set to FIT<\/title>/);
	assert.match(svg,/<desc id="switch-detail">.*under FIT/);
	assert.match(svg,/viewBox="0 0 168 72"/);
	assert.match(svg,/text-anchor="middle"/);
	const labels=[...svg.matchAll(/<text x="(\d+)" y="(\d+)">(FIT|FAT)<\/text>/g)];
	assert.deepEqual(labels.map(m=>m[3]),['FAT','FIT']);
	const rectangles=[...svg.matchAll(/<rect x="(\d+)" y="(\d+)" width="(\d+)" height="(\d+)"[^>]*>/g)];
	assert.equal(rectangles.length,2);
	const [rail,slider]=rectangles;
	assert.match(rail[0],/fill="none" stroke="currentColor"/);
	assert.match(slider[0],/fill="currentColor"/);
	assert(labels.every(m=>Number(m[2])<Number(rail[2])));
	assert.equal(Number(slider[1])+Number(slider[3])/2,Number(labels[1][1]));
	assert(Number(slider[1])>Number(labels[0][1]));
	assert(!/<(?:path|filter|linearGradient|radialGradient|pattern|style)\b|#[0-9a-f]{3,8}/i.test(svg));
	const css=fs.readFileSync(resourceRoot+'pipit/dashboard.css','utf8');
	assert.match(css,/\.pipit-fit-switch\s*\{[^}]*inline-size:\s*min\(100%, 168px\);/);
	assert.match(css,/\.pipit-fit-switch img\s*\{[^}]*inline-size:\s*100%;[^}]*block-size:\s*auto;/);
	assert.match(css,/\.pipit-fit-switch\s*\{[^}]*background:\s*currentColor;[^}]*mask:\s*url\("fit-switch.svg"\)/);
	assert.match(css,/\.pipit-setup-actions \.cbi-button\s*\{[^}]*white-space:\s*normal;/);
	assert(!/\b(?:href|on\w+)=|url\(|<(?:script|image|foreignObject|use)\b/i.test(svg));
}

async function testActivity() {
	const flush=()=>new Promise(resolve=>setImmediate(resolve));
	const a='02:00:00:00:00:0a', b='02:00:00:00:00:0b';
	const ap=(identity,name,ap_group)=>({identity,name,ap_group,status:'adopted',connected:false,
		driver:'probe',profiles:['default'],stations:[]});
	const devices=[ap(a,'Hall','default'),ap(b,'Studio','g1')];
	const start=Date.UTC(2026,0,1)/1000, current=start+336*3600, last=current-3600;
	const hours=[...Array(333).fill('unknown'),'offline','connected','interrupted'];
	const page={instance:'first',identity:a,start,as_of:current+120,hours,
		now:'offline',current:'offline',extra:'discard-this'};
	function row(sequence) {
		const item={sequence,ap:a,identity:a,title:'Event',category:'ap',code:'ap.joined',severity:'info',
			time:sequence===1 ? last : current-1};
		if (sequence===22) Object.assign(item,{category:'client',code:'client.move',ap:b,previous_ap:a,
			slot:'radio1_wlan1',previous_slot:'radio2_wlan1',client:'station'});
		if (sequence===23) item.time=current;
		if (sequence===24) item.time=last-1;
		if (sequence>24) item.ap=item.identity=b;
		return item;
	}
	function journalData(newest=47,evicted_through=0) {
		const retained=Math.min(1024,newest);
		const journal={newest,capacity:1024,retained,oldest:newest-retained+1,evicted:newest-retained};
		statusOverride={devices,discovery_only:false,instance:page.instance,ap_groups:[{id:'g1',name:'Upstairs'}],
			journal,events:[{title:'unfiltered fallback',time:last,identity:b}]};
		eventRequest=(limit,token)=>{
			const offset=Number(token);
			assert.equal(limit,64);
			return {...journal,evicted_through,instance:page.instance,snapshot:newest,gap:false,lost:0,stale:false,
				next:retained>offset+64 ? String(offset+64) : '',
				events:Array.from({length:Math.min(64,retained-offset)},(_,i)=>row(newest-offset-i))};
		};
	}
	for (const lang of ['en','zh_Hans','zh_Hant']) {
		admin=lang==='zh_Hans';
		if (lang!=='en') {
			const po=fs.readFileSync('luci-app-pipit/po/'+lang+'/pipit.po','utf8');
			dialogLanguage=new Map([...po.matchAll(/^msgid "(.+)"\nmsgstr "(.+)"$/gm)].map(m=>[m[1],m[2]]));
		}
		const t=s=>dialogLanguage.get(s) ?? s;
		journalData();
		activityRequest=()=>page;
		const tree=await view.render(), live=polls.at(-1);
		const find=id=>[...tree.walk()].find(n=>n.id==='pipit-'+id);
		const tab=id=>find('tab-'+id).click(), events=find('panel-events'), list=find('panel-aps');
		const effects=()=>[actionCalls,saves,applies,downloads.length,configReads,portCalls.length,batchCalls.length];
		const before=effects();
		const sequences=()=>events.querySelectorAll('tr').slice(1).map(n=>Number(n['data-row-key']));
		const field=label=>[...events.walk()].find(n=>n['aria-label']===t(label));
		const search=field('Search events'), group=field('AP group'), category=field('Event category');
		const next=events.button(t('Next')), back=events.button(t('Return to event list'));
		const open=async()=>{
			tab('aps');
			const reads=activityCalls.length;
			list.button(t('Details')).click();
			const lastTab=dialogTabs().at(-1);
			assert.equal(lastTab.textContent,t('Activity'));
			assert.equal(activityCalls.length,reads);
			lastTab.click();
			await flush();
			assert.deepEqual(activityCalls.slice(reads),[[a]]);
			return dialogPanes().at(-1);
		};
		const cells=pane=>pane.querySelectorAll('button').filter(n=>n['data-state']);
		const select=async i=>{ cells(await open()).at(i).click(); await flush(); };
		tab('events');
		await flush();
		search.value='Studio';
		search.oninput();
		for (const [field,value] of [[group,'g1'],[category,'ap']]) {
			field.value=value;
			field.onchange();
		}
		next.click();
		assert.deepEqual(sequences(),[27,26,25]);
		const requestCount=eventCalls.length;
		const pane=await open(), buttons=cells(pane);
		assert.equal(buttons.length,336);
		assert(pane.textContent.includes(t('As of %s').replace('%s','2026-01-15 00:02:00 UTC')));
		assert.equal(buttons.filter(b=>b.tabIndex===0).length,1);
		assert.equal(buttons[0].tabIndex,-1);
		const latest=buttons.find(el=>el['data-state']==='interrupted');
		assert.equal(latest.tabIndex,0);
		assert.equal(latest.textContent,'23!');
		assert(latest['aria-label'].includes('2026-01-14 23:00 – 2026-01-15 00:00 UTC'));
		assert(buttons.some(el=>el.title.includes('2026-01-01 00:00 – 01:00 UTC')));
		for (const label of ['Connected throughout','Interrupted','Offline throughout','Unknown',
			'Current hour (partial)','Offline so far','Refresh activity']) assert(pane.textContent.includes(t(label)));
		assert(!pane.textContent.includes(page.extra));
		assert.equal(new Set(buttons.map(n=>n.textContent.slice(-1))).size,4);
		const activityCount=activityCalls.length;
		await live.fn();
		dialogTabs()[0].click();
		dialogTabs().at(-1).click();
		assert.equal(activityCalls.length,activityCount);
		assert.equal(eventCalls.length,requestCount);
		const key=(button,key)=>{
			let prevented=false;
			button.keydown({key,preventDefault(){prevented=true;}});
			assert(prevented);
			const active=buttons.filter(n=>n.tabIndex===0);
			assert.equal(active.length,1);
			assert(active[0].focused && pane.textContent.includes(active[0].title));
			return active[0];
		};
		assert.equal(key(key(latest,'ArrowLeft'),'ArrowRight'),latest);
		assert.equal(key(key(latest,'ArrowDown'),'ArrowUp'),latest);
		assert.equal(key(key(latest,'Home'),'End'),latest);
		latest.click();
		await flush();
		assert.equal(eventCalls.length,requestCount+1);
		assert(!events.hidden && search.hidden && back.focused);
		assert(events.textContent.includes('2026-01-14 23:00 – 2026-01-15 00:00 UTC'));
		assert(events.textContent.includes('Hall') && events.textContent.includes('Upstairs'));
		assert.deepEqual(sequences(),Array.from({length:20},(_,i)=>22-i));
		assert(events.button(t('Download events')).disabled);
		next.click();
		assert.deepEqual(sequences(),[2,1]);
		back.click();
		assert.deepEqual(sequences(),[27,26,25]);
		assert(!search.hidden && search.focused && group.value==='g1' && category.value==='ap' && search.value==='Studio');
		// Newest date first, 00 through 23 in each UTC day.
		await select(21);
		assert(events.textContent.includes(t('No events for this AP during this hour.')));
		await select(20);
		assert(events.textContent.includes(t('Coverage is unknown. Only retained events can be shown.')));
		assert(!events.textContent.includes(t('No events for this AP during this hour.')));
		(await open()).querySelectorAll('button').find(n=>n.class.includes('pipit-current-hour')).click();
		await flush();
		assert.deepEqual(sequences(),[23]);
		assert(events.textContent.includes(t('Current hour (partial)')));
		journalData(1025,last-7200);
		await live.fn();
		const reads=eventCalls.length;
		await select(21);
		assert.equal(eventCalls.length,reads+16);
		assert(events.textContent.includes(t('Older events have expired. Events for this hour may be missing.')));
		assert(events.textContent.includes(t('No matching events in the retained history.')));
		await select(22);
		assert.deepEqual(sequences(),[24]);
		assert(!events.textContent.includes(t('Older events have expired. Events for this hour may be missing.')));
		journalData(1025,null);
		await select(21);
		assert(events.textContent.includes(t('Coverage is unknown. Only retained events can be shown.')));
		assert(!events.textContent.includes(t('No events for this AP during this hour.')));
		const lateStart={...page,start:start+13*3600,as_of:page.as_of+13*3600};
		activityRequest=()=>lateStart;
		const offset=await open();
		assert.equal(cells(offset).length,336);
		assert.equal(offset.querySelectorAll('.pipit-hours').length,15);
		assert.equal(offset.querySelectorAll('.pipit-hours').at(-1).children[13].textContent,'13?');
		activityRequest=()=>page;
		statusOverride={...statusOverride,journal:undefined};
		await live.fn();
		const noJournal=eventCalls.length;
		await select(23);
		assert.equal(eventCalls.length,noJournal);
		assert(events.textContent.includes(t('Hourly events are unavailable. Check the controller and read permission.')));
		assert(!events.textContent.includes('unfiltered fallback') && !events.querySelector('table'));
		journalData();
		await live.fn();
		eventRequest=()=>{throw Error('denied');};
		await select(23);
		assert(events.textContent.includes(t('Hourly events are unavailable. Check the controller and read permission.')));
		assert(!events.textContent.includes('unfiltered fallback') && !events.querySelector('table'));
		for (const bad of [{identity:b},{instance:'second'},{hours:hours.slice(1)},{as_of:current-1},
			{now:'interrupted'},{current:'connected'},{hours:[...hours.slice(1),'constructor']}]) {
			activityRequest=()=>({...page,...bad});
			const failed=await open();
			assert(!cells(failed).length && failed.textContent.includes(t('Activity is unavailable. Check the adopted AP, controller clock and read permission, then refresh.')));
		}
		activityRequest=()=>{throw Error('denied');};
		const empty=await open();
		assert(!cells(empty).length);
		activityRequest=()=>page;
		await empty.button(t('Refresh activity')).click();
		assert.equal(cells(empty).length,336);
		const old=cells(empty)[0];
		let resolve;
		activityRequest=()=>new Promise(done=>{resolve=done;});
		const late=empty.button(t('Refresh activity')).click();
		statusOverride={...statusOverride,instance:'second'};
		await live.fn();
		resolve(page);
		await late;
		assert(!cells(empty).length && !events.querySelector('table'));
		assert(events.textContent.includes(t('The controller restarted. Reopen Activity to select an hour from the new session.')));
		const previous=eventCalls.length;
		old.click();
		assert.equal(eventCalls.length,previous);
		journalData();
		await live.fn();
		activityRequest=()=>({...page,current:'unknown',now:'unknown'});
		const pending=await open();
		assert.equal(cells(pending).length,336);
		statusOverride={...statusOverride,devices:[{...devices[0],status:'pending'}]};
		await live.fn();
		assert(!cells(pending).length);
		list.button(t('Details')).click();
		assert(!dialogTabs().some(n=>n.textContent===t('Activity')));
		assert.deepEqual(effects(),before);
		dialogLanguage.clear();
	}
	const css=fs.readFileSync(resourceRoot+'pipit/dashboard.css','utf8');
	for (const n of [6,12,24]) assert(css.includes('repeat('+n+',minmax(0,1fr))'));
	assert(css.includes('.pipit-hours button.pipit-hour:focus-visible'));
	admin=true;
}

// The oldest page holds all the interesting records. Sequence, not wall time,
// selects their order. The recent view deliberately has no codes.
async function testJournal() {
	const a='02:00:00:00:00:0a', b='02:00:00:00:00:0b', client='02:00:00:00:00:11';
	const slot='radio2_wlan1', previous_slot='radio1_wlan1';
	const ap=(identity,name,stations=[])=>({identity,name,status:'adopted',connected:true,driver:'modern',profiles:[],stations});
	const devices=[ap(a,'Hall'),ap(b,'Living Room',[{mac:client,name:'Phone',mapped:true,evidence:'join',slot,
		ssid:'Lab',movement:{ap:a,slot:previous_slot,age:12,count:1}}])];
	const station={ap:b,client,slot};
	const oldest=[
		{ap:a,slot:'radio1_wlan2',code:'wlan.delete_unsaved',severity:'error',title:'WLAN deletion acknowledged but not saved'},
		{...station,code:'client.move',previous_ap:a,previous_slot,title:'Moved to another access point'},
		{...station,code:'client.move',previous_ap:b,previous_slot,title:'频段切换'},
		{...station,code:'admission.refused',reason:'wlan_list',severity:'warning'},
		{...station,code:'admission.allowed'}, {...station,code:'client.sample'}, {...station,code:'client.join'},
		{...station,code:'signal.weak',severity:'warning',rssi:-83}, {ap:a,code:'ap.reboot_requested'},
		{ap:a,code:'ap.rejected',severity:'error',operation:'provision',result_code:3}
	];
	function row(sequence) {
		const e=oldest[sequence-1] || {code:'controller.reload',title:'roam'};
		return {sequence,time:2000-Math.min(sequence,10),identity:e.client||e.ap||'',title:e.code,
			severity:'info',category:e.code.split('.')[0],...e,extra:'excluded'};
	}
	const bounds=newest=>({capacity:1024,newest,retained:Math.min(newest,1024),
		oldest:newest?Math.max(1,newest-1023):0,evicted:Math.max(0,newest-1024)});
	const status=(newest,instance='first')=>({instance,devices,discovery_only:false,journal:bounds(newest),
		events:Array.from({length:Math.min(40,newest)},(_,i)=>row(newest-i)).reverse()
			.map(({time,title,identity,slot})=>({time,title,identity,slot,extra:'excluded'}))});
	const cursor=n=>'opaque-'+n+'~';
	function page(snapshot,offset=0,newest=snapshot,instance='first') {
		const remaining=bounds(snapshot).retained-offset;
		const lost=Math.min(remaining,bounds(newest).oldest-bounds(snapshot).oldest);
		const count=Math.min(64,remaining-lost), more=count+lost<remaining;
		return {...bounds(newest),instance,snapshot,gap:lost>0,lost,stale:false,next:more?cursor(offset+count):'',
			events:Array.from({length:count},(_,i)=>row(snapshot-offset-i))};
	}
	// Retries, overlap and corrupt continuations. A partial result must never
	// escape the reader, even if next is missing or an RPC fails mid-read.
	async function read(...pages) {
		return journal.read(async()=>pages.shift(),'first',0,()=>true);
	}
	const head=page(80), tail=page(80,64,83);
	const overlap=await read(head,page(80,63,83));
	assert.deepEqual(overlap.events.map(e=>e.sequence),Array.from({length:80},(_,i)=>80-i));
	assert.equal(overlap.newest,83);
	assert.equal((await read(page(0))).events.length,0);
	for (const bad of [null,head,{...tail,next:'more'},{...tail,snapshot:83},{...tail,oldest:2},
		{...tail,events:tail.events.slice(1)},{...tail,events:tail.events.slice(0,-1)},
		{...tail,events:[{...row(17),time:0},...tail.events]},
		{...tail,events:[{...row(16),sequence:'16'},...tail.events.slice(1)]}])
		assert.deepEqual(await read(head,bad),{error:'incomplete'});
	assert.deepEqual(await read({...head,next:''}),{error:'incomplete'});
	assert.deepEqual(await read(head,{...tail,instance:'second'}),{error:'restart'});
	assert.deepEqual(await read(head,{...tail,stale:true}),{error:'restart'});
	assert.deepEqual(await read({...head,events:[...head.events,row(16)]}),{error:'incomplete'});
	assert.deepEqual(await read({...head,next:17}),{error:'incomplete'});
	assert.deepEqual(await read({...page(2),events:[{...row(2),previous_ap:undefined},row(1)]}),{error:'incomplete'});
	let repeated=0;
	const stuck=await journal.read(async()=>({...head,next:cursor(++repeated)}),'first',0,()=>true);
	assert.deepEqual(stuck,{error:'incomplete'});
	assert(repeated<=18);
	assert.deepEqual(await read(head,{...tail,gap:true,lost:1}),{error:'incomplete'});
	const truncated=await read(head,page(80,64,2048));
	assert.equal(truncated.events.length,64);
	assert.equal(truncated.lost,16);

	const flush=()=>new Promise(resolve=>setImmediate(resolve));
	const serve=(n,instance='first')=>{
		let offset=0;
		eventRequest=(limit,token)=>{
			assert.equal(limit,64);
			assert.equal(token,offset ? cursor(offset) : '');
			const result=page(n,offset,n,instance);
			offset+=result.events.length;
			return result;
		};
	};
	const before=[polls.length,saves,applies,call,configReads];
	admin=false;
	statusOverride=status(1024);
	serve(1024);
	const tree=await view.render(), live=polls.at(-1);
	const find=id=>[...tree.walk()].find(n=>n.id==='pipit-'+id);
	const tab=key=>find('tab-'+key).click(), panel=key=>find('panel-'+key);
	const pane=panel('events'), roam=panel('roaming');
	const control=label=>[...pane.walk()].find(n=>n['aria-label']===label);
	const field=(label,value)=>{
		const node=control(label);
		node.value=value;
		if (node.tag==='select') node.onchange();
		else node.oninput();
	};
	const sequences=()=>pane.querySelectorAll('tr').slice(1).map(n=>n['data-row-key']);
	const counts=(title,results)=>{
		assert.equal(pane.querySelector('h3').textContent,title);
		const total=pane.querySelector('.pipit-results');
		assert.equal(total.textContent,'Results '+results);
		assert.equal(total.parentNode.querySelector('input')['aria-label'],'Search events');
	};
	const download=pane.button('Download events'), refresh=pane.button('Refresh history');
	const clear=()=>pane.button('Clear filters').click();
	const confirm=async()=>{await modal.button('Download events').click(); await flush();};
	tab('roaming');
	await live.fn();
	assert.equal(eventCalls.length,0);
	assert(!roam.button('Movement history').hidden && !panel('clients').button('Rename'));
	tab('events');
	assert(download.disabled);
	await flush();
	assert.equal(eventCalls.length,16);
	counts('Events','1024');
	assert.equal(control('Event category').value,'');
	assert.deepEqual(sequences(),Array.from({length:20},(_,i)=>1024-i));
	pane.button('Next').click();
	assert.equal(sequences()[0],1004);
	field('Event page','51');
	assert.deepEqual(sequences(),[4,3,2,1]);
	assert.match(pane.textContent,/Pipit could not save the change. radio1_wlan2/);
	field('Event category','client.move');
	assert.deepEqual(sequences(),[3,2]);
	assert.match(pane.textContent,/Changed slots on one AP/);
	assert.match(pane.textContent,/Hall to Living Room/);
	field('Event category','within');
	assert.deepEqual(sequences(),[3]);
	field('Event category','between');
	assert.deepEqual(sequences(),[2]);
	const context=[...pane.querySelector('tbody').walk()].filter(e=>e.hasAttribute('data-event-label'));
	assert.deepEqual(context.map(e=>e['data-event-label']),['Access point','Client']);
	assert.equal(context[0].querySelector('small').textContent,'2.4 GHz WLAN 1 to 5 GHz WLAN 1');
	assert.equal(context[1].textContent,'Phone');
	// Resolve current groups without changing the historical snapshot.
	const original=statusOverride;
	statusOverride={...original,ap_groups:[{id:'g1',name:'Upstairs'}],
		devices:devices.map(d=>({...d,ap_group:d.identity===a?'g1':'default'}))};
	await live.fn();
	field('AP group','g1');
	assert.deepEqual(sequences(),[2]);
	assert.match(pane.textContent,/Upstairs to Default/);
	field('Event category','');
	assert.deepEqual(sequences(),[10,9,2,1]);
	statusOverride={...statusOverride,devices:devices.map(d=>({...d,ap_group:'default'}))};
	await live.fn();
	assert.deepEqual(sequences(),[]);
	statusOverride=original;
	await live.fn();
	assert(!control('AP group'));
	assert.equal(eventCalls.length,16);
	field('Event category','between');
	pane.button('Details').click();
	assert.match(modal.textContent,/Previous access pointHall/);
	assert.match(modal.textContent,/does not confirm fast roaming/);
	clear();
	field('AP name or MAC','hall');
	assert.deepEqual(sequences(),[10,9,2,1]);
	field('Client name or MAC','PHONE');
	assert.deepEqual(sequences(),[2]);
	field('Severity','warning');
	assert.match(pane.textContent,/No matching entries/);
	field('AP name or MAC',b);
	field('Event category','admission');
	assert.deepEqual(sequences(),[4]);
	pane.button('Details').click();
	assert.match(modal.textContent,/Wireless network access list/);
	assert.match(modal.textContent,/Authentication and connection results are unknown/);
	counts('Events','1 / 1024');
	download.click();
	assert.match(modal.textContent,/all 1024 events.*filtered-out/);
	assert.match(modal.textContent,/Keep it private/);
	modal.button('Dismiss').click();
	assert.equal(downloads.length,0);
	download.click();
	await confirm();
	assert.equal(downloads.length,1);
	const file=downloads[0];
	assert.equal(file.name,'pipit-events.json');
	assert.equal(file.json.complete,true);
	assert.equal(file.json.snapshot,1024);
	assert.equal(file.json.instance,'first');
	assert.deepEqual(file.json.events.map(e=>e.sequence),Array.from({length:1024},(_,i)=>1024-i));
	assert(!/excluded|Living Room|Phone/.test(JSON.stringify(file.json)));
	clear();
	field('Search events','sample');
	assert.deepEqual(sequences(),[6]);
	pane.button('Details').click();
	assert.match(modal.textContent,/sample alone/);
	field('Search events','-83');
	assert.deepEqual(signalLevels(pane),[1]);
	assert.deepEqual(sequences(),[8]);
	field('Search events','client.join');
	assert.deepEqual(sequences(),[7]);
	clear();
	field('Event category','reboots');
	assert.deepEqual(sequences(),[9]);
	clear();
	field('Severity','error');
	assert.deepEqual(sequences(),[10,1]);
	pane.button('Details').click();
	assert.match(modal.textContent,/Result code3/);

	// Context links and polls must reuse the same window. A later arrival
	// changes the notice without repainting the filtered table or export.
	tab('aps');
	panel('aps').button('Details').click();
	modal.button('AP events').click();
	assert(!pane.hidden);
	assert.equal(control('AP name or MAC').value,a);
	assert.deepEqual(sequences(),[10,9,2,1]);
	tab('clients');
	panel('clients').button('Details').click();
	assert(!modal.button('Rename') && !modal.button('Block temporarily'));
	modal.button('Client events').click();
	assert.equal(control('Client name or MAC').value,client);
	assert.deepEqual(sequences(),[8,7,6,5,4,3,2]);
	tab('roaming');
	roam.button('Details').click();
	modal.button('Client events').click();
	assert.deepEqual(sequences(),[8,7,6,5,4,3,2]);
	tab('roaming');
	roam.button('Movement history').click();
	assert.deepEqual(sequences(),[3,2]);
	const table=pane.querySelector('table');
	statusOverride={...status(1025),devices:[]};
	await live.fn(); await live.fn();
	assert.equal(eventCalls.length,16);
	assert.equal(pane.querySelector('table'),table);
	assert.match(pane.textContent,/New events are available/);
	assert.deepEqual(sequences(),[3,2]);
	tab('roaming');
	assert.match(roam.textContent,/No moves recorded/);
	roam.button('Movement history').click();
	assert.deepEqual(sequences(),[3,2]);
	download.click();
	await confirm();
	assert.deepEqual(downloads[1],file);
	serve(1025);
	await refresh.click();
	assert.equal(eventCalls.length,32);
	clear();
	field('Event page','51');
	assert.deepEqual(sequences(),[5,4,3,2]);

	// Mark incomplete reads, even if many rows survived. A restarted
	// controller must invalidate a pending read and an open download.
	let offset=0;
	eventRequest=(_,token)=>{
		assert.equal(token,offset ? cursor(offset) : '');
		const result=page(1025,offset,1025+Math.min(3,offset/64));
		offset+=result.events.length;
		return result;
	};
	await refresh.click();
	assert.match(pane.textContent,/3 events were overwritten/);
	assert(download.disabled);
	counts('Events','1021');
	field('Event page','51');
	assert.deepEqual(sequences(),[5]);
	eventRequest=(_,token)=>{ if (token) throw Error(); return page(1025); };
	await refresh.click();
	assert.match(pane.textContent,/History is incomplete/);
	assert(download.disabled);
	let resolve;
	eventRequest=(_,token)=>token ? new Promise(done=>{resolve=done;}) : page(1025);
	const pending=refresh.click();
	await flush();
	assert(refresh.disabled);
	statusOverride=status(2,'second');
	await live.fn();
	assert.match(pane.textContent,/controller restarted/);
	assert(!pane.querySelector('table') && download.disabled);
	serve(2,'second');
	await refresh.click();
	assert.deepEqual(sequences(),[2,1]);
	const reads=eventCalls.length;
	resolve(page(1025,64));
	await pending;
	assert.equal(eventCalls.length,reads);
	assert.deepEqual(sequences(),[2,1]);
	download.click();
	statusOverride=status(0,'third');
	await live.fn();
	await confirm();
	assert.equal(downloads.length,2);
	assert.match(notification,/History changed/);
	serve(0,'third');
	await refresh.click();
	assert.match(pane.textContent,/No events recorded yet/);
	assert(download.disabled);

	statusOverride=status(40,'third');
	await live.fn();
	eventRequest=()=>{throw Error('Access denied');};
	await refresh.click();
	assert.match(pane.textContent,/Full history is unavailable/);
	assert.match(pane.textContent,/read permission/);
	assert(download.disabled);
	counts('Recent events','40');
	assert(!pane.textContent.includes('Access denied'));
	serve(40,'third');
	await refresh.click();
	const beforeExpiry=eventCalls.length;
	[...timers].reverse().find(t=>t.delay===30000).fn();
	assert.match(pane.textContent,/Resume LuCI polling/);
	assert(download.disabled && !pane.querySelector('table'));
	await live.fn();
	assert.equal(eventCalls.length,beforeExpiry);
	assert.match(pane.textContent,/Refresh history to load/);
	statusOverride={...status(40,'third'),journal:bounds(0)};
	statusOverride.journal.retained=40;
	await live.fn();
	assert.match(pane.textContent,/History is incomplete/);
	assert(download.disabled);
	statusOverride={error:'Connection refused'};
	await live.fn();
	assert(download.disabled && !pane.querySelector('table'));
	await live.fn();
	const legacy=status(40);
	statusOverride={devices,events:legacy.events};
	await live.fn();
	counts('Recent events','40');
	assert.match(pane.textContent,/Recent events only/);
	assert(control('Event category').parentNode.hidden);
	field('Search events','radio1_wlan2');
	counts('Recent events','1 / 40');
	assert.match(pane.textContent,/Pipit could not save the change. radio1_wlan2/);
	assert(!download.disabled);
	download.click();
	assert.match(modal.textContent,/only the 40 recent events/);
	await live.fn();
	await confirm();
	assert.equal(downloads.length,3);
	assert.equal(downloads[2].name,'pipit-recent-events.json');
	assert.equal(downloads[2].json.complete,false);
	assert.equal(downloads[2].json.events.length,40);
	assert.equal(downloads[2].json.events.at(-1).slot,'radio1_wlan2');
	assert(!JSON.stringify(downloads[2]).includes('excluded'));
	assert.equal(eventCalls.length,beforeExpiry);
	assert.deepEqual([polls.length-1,saves,applies,call,configReads],before);

	// An administrator can start a read from a client, without opening
	// Events first or mixing its snapshot into a settings draft.
	admin=true;
	statusOverride=status(10);
	serve(10);
	const editor=await view.render();
	const clientPane=[...editor.walk()].find(n=>n.id==='pipit-panel-clients');
	assert(!clientPane.button('Rename'));
	clientPane.button('Details').click();
	assert(modal.button('Rename'));
	modal.button('Client events').click();
	await flush();
	assert.equal(eventCalls.length,beforeExpiry+1);
	const events=[...editor.walk()].find(n=>n.id==='pipit-panel-events');
	assert.equal(events.querySelector('h3').textContent,'Events');
	assert.equal(events.querySelector('.pipit-results').textContent,'Results 7 / 10');
	assert(view.settingsActions.hidden);
	assert(eventCalls.every(([limit,token])=>limit===64 && typeof token==='string'));
}

// Keep the source modules and both Chinese catalogs in sync.
const menu=JSON.parse(fs.readFileSync('luci-app-pipit/root/usr/share/luci/menu.d/luci-app-pipit.json'));
assert.equal(menu['admin/network/pipit'].title,'AP Controller');
for (const lang of ['zh_Hans','zh_Hant']) {
	const catalog = fs.readFileSync('luci-app-pipit/po/'+lang+'/pipit.po','utf8');
	const translations = new Set([...catalog.matchAll(/^msgid "(.+)"\nmsgstr ".+"$/gm)].map(m=>m[1]));
	assert(translations.has('AP Controller'));
	assert(catalog.includes('msgid "Roaming"\nmsgstr "'+(lang==='zh_Hans'?'漫游':'漫遊')+'"'));
	assert(catalog.includes('msgid "Channel planner"\nmsgstr "'+(lang==='zh_Hans'?'信道规划':'頻道規劃')+'"'));
	for (const path of [file,resourceRoot+'pipit/policy.js',resourceRoot+'pipit/journal.js',resourceRoot+'pipit/activity.js']) {
		for (const [,key] of fs.readFileSync(path,'utf8').matchAll(/_\('([^']+)'\)/g))
			assert(translations.has(key),'Missing translation for '+key);
	}
}
