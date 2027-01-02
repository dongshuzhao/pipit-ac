// End-to-end tests with an optional qemu-aarch64 runner.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const net = require('node:net');
const ipv6=process.env.PIPIT_TEST_IPV6==='1';
const host=ipv6?'::1':'127.0.0.1';
const udp = require('node:dgram').createSocket(ipv6?'udp6':'udp4');
const {once} = require('node:events');
const delay = ms => new Promise(r=>setTimeout(r,ms));
const dir = fs.mkdtempSync('/tmp/pipit-native-');
const file = dir+'/config.json', sock = dir+'/control';
const exe=process.argv.slice(2);
const driver=process.env.PIPIT_TEST_DRIVER||'modern';
const main={type:'controller',interface:'lo',ipv6:+ipv6,persist_history:driver==='modern'?1:0,monitor:1,warn1:-70,grace:0};
const dtlsClient=(version, extra=[])=>version==='1.2'
 ? ['s_client','-dtls1_2',...extra]
 : ['s_client','-dtls1','-cipher','DEFAULT@SECLEVEL=0',...extra];
const dtlsRecord=version=>version==='1.2'?'DTLSv1.2':'DTLSv1';
const dtlsHello=version=>version==='1.2'?'DTLSv1.2':'DTLSv1.0';
const wlan={type:'wlan',slot:'radio1_wlan1',profile:'default',ssid:'Lab',key:'secret-for-test'};

const id='02:00:00:00:00:01';
const rows=[main,{...wlan,isolate:1,rekey:600,vlan:19,aps:[id]},
 {...wlan,slot:'radio2_wlan1',aps:['02:00:00:00:00:02']},
 {...wlan,profile:'guest',ssid:'Guest',auth:driver==='modern'?'sae-mixed':'wpa2'},
 {type:'radio',radio:1,ap:id,channel:11,power:6,width:20,radio_max_sta:16,rssi_weak_kick_val:0},
 {type:'radio',radio:1,twt:1,channel:6,mode:'bgn',power:8},
 {type:'radio',radio:2,mode:'anac',width:80,power:1}];
let server,tls,peer;
function config(data){fs.writeFileSync(file,JSON.stringify(data));}
function run(...args){return cp.spawnSync(exe[0],[...exe.slice(1),...args],{encoding:'utf8'});}
async function start(source=['--config',file]){
 server=cp.spawn(exe[0],[...exe.slice(1),...source,'--state',dir,'--socket',sock],{stdio:'inherit'});
 for(let i=0;i<200;i++){
  assert.equal(server.exitCode,null);
  if(fs.existsSync(sock)){
   try {
    const status=await call('status');
    assert(Array.isArray(status.devices));
    return;
   } catch(e) {
    if(e.code!=='ECONNREFUSED' && e.code!=='ENOENT')throw e;
   }
  }
  await delay(50);
 }
 throw Error('Controller did not accept local status requests');
}
async function stop(){const ended=once(server,'exit');server.kill();assert.equal((await ended)[0],0);server=null;}
async function request(body){
 const c=net.connect(sock);let text='';
 c.on('data',b=>text+=b);
 c.write(JSON.stringify(body)+'\n');await once(c,'end');return JSON.parse(text);
}
const call=(method,value='',identity=id)=>request({method,identity,value});
const events=(limit,cursor)=>request({method:'events',limit,cursor});
const recent=async code=>(await events()).events.filter(e=>e.code===code);

// Use only reversible, memory-only operations. No AP or client is needed.
async function journalPages(){
 const {journalPage}=require('../tools/lab');
 function summarize(page){
  const summary=journalPage(Buffer.from(JSON.stringify(page)));
  assert.equal(summary.status,'decoded');
  assert(!JSON.stringify(summary).includes(id));
  return summary;
 }
 const empty=await events();
 assert.deepEqual(empty.events,[]);
 assert.equal(summarize(empty).returned,0);
 assert.deepEqual([empty.capacity,empty.retained,empty.oldest,empty.newest,empty.evicted,
  empty.snapshot,empty.gap,empty.stale,empty.next],[1024,0,0,0,0,0,false,false,'']);
 const before=await call('associations');
 const files=()=>fs.readdirSync(dir).filter(f=>f.startsWith('native.json'))
   .map(f=>[f,fs.statSync(dir+'/'+f).mtimeMs,fs.readFileSync(dir+'/'+f,'utf8')]);
 const disk=files();
 for(const limit of [0,-1,65,1.2,'4',false,null,2**32+1])
  assert((await events(limit)).error);
 for(const cursor of [false,1,{},'bad',empty.instance+':1:2',empty.instance+':1:1',
    empty.instance+':01:1',empty.instance+':2:0',empty.instance+':2:1x',
    empty.instance+':18446744073709551616:1',empty.instance+':1025:1'])
  assert((await events(1,cursor)).error);
 assert((await request({method:'events',action:'block_client',identity:id})).error);
 let n=0;
 const fill=async end=>{
  while(n<end)assert((await call('block_client',++n%2?'300':'0')).ok);
 };
 await fill(80);
 const head=await events(16);
 assert.equal(head.instance,before.instance);
 assert.equal(head.snapshot,80);
 await fill(83);
 const [older,again]=await Promise.all([events(64,head.next),events(64,head.next)]);
 assert.deepEqual(older,again);
 assert.equal(older.newest,83);
 assert.equal(older.snapshot,80);
 assert.equal(older.next,'');
 assert(!older.gap && !older.stale);
 assert.deepEqual(older.events.map(e=>e.sequence),Array.from({length:64},(_,i)=>64-i));

 // Both executable entry points must honor the same limits and cursor.
 const helper=dir+'/pipit';
 fs.symlinkSync(fs.realpathSync(exe[exe.length-1]),helper);
 function invoke(rpc,args,input){
  const command=rpc?[...exe.slice(0,-1),helper]:[...exe,'ctl'];
  return cp.spawnSync(command[0],[...command.slice(1),...args],{
   env:{...process.env,PIPIT_SOCKET:sock},encoding:'utf8',timeout:15000,
   input:input===undefined?'':JSON.stringify(input)});
 }
 const result=(...args)=>{
  const child=invoke(...args);
  assert.equal(child.status,0,child.stderr);
  assert(!child.stdout.includes(wlan.key));
  return JSON.parse(child.stdout);
 };
 assert.deepEqual(result(true,['list']).events,{limit:0,cursor:''});
 assert.deepEqual(result(true,['list']).activity,{identity:''});
 assert(result(true,['call','activity'],{identity:id}).error);
 assert(result(true,['call','action'],{action:'activity',identity:id}).error);
 assert.equal(invoke(false,['activity']).status,1);
 assert.equal(invoke(false,['activity',id,'extra']).status,1);
 assert.deepEqual(result(false,['events','64',head.next]),older);
 assert.deepEqual(result(true,['call','events'],{cursor:head.next,ubus_rpc_session:'private-session'}),older);
 assert.deepEqual(result(true,['call','events'],{limit:1}),await events(1));
 assert(result(true,['call','events'],{limit:65}).error);
 assert(result(true,['call','events'],{action:'block_client'}).error);
 assert(result(true,['call','action'],{action:'events'}).error);
 assert.equal(invoke(false,['events','0']).status,1);
 fs.unlinkSync(helper);

 await fill(1024);
 const all=[];
 let p=await events();
 const first=p;
 for(let i=0;i<16;i++){
  assert.equal(p.events.length,64);
  assert.equal(summarize(p).categories.client,64);
  assert(!p.gap && !p.stale && p.lost===0);
  assert(Buffer.byteLength(JSON.stringify(p))<33280);
  all.push(...p.events);
  assert.equal(Boolean(p.next),i!==15);
  if(p.next)p=await events(64,p.next);
 }
 assert.equal(all.length,1024);
 for(let i=0;i<all.length;i++){
  const row=all[i];
  assert.equal(row.sequence,1024-i);
  assert.equal(row.code,i%2?'client.block':'client.unblock');
  assert.equal(row.category,'client');
  assert.equal(row.client,id);
  assert.equal(row.identity,id);
  assert(row.time>0 && row.severity==='info' && !row.ap);
 }
 const status=await call('status');
 assert.deepEqual(status.journal,{capacity:1024,retained:1024,newest:1024,oldest:1,evicted:0});
 assert.deepEqual(status.events,all.slice(0,40).reverse().map(({identity,title,time})=>({identity,title,time})));
 assert(Buffer.byteLength(JSON.stringify(status))<8192);
 await fill(1025);
 const wrapped=await events(1);
 assert.equal(first.evicted_through,0);
 assert.equal(wrapped.evicted_through,all.at(-1).time);
 assert.deepEqual([wrapped.oldest,wrapped.newest,wrapped.retained,wrapped.evicted,
   wrapped.gap,wrapped.events[0].sequence],[2,1025,1024,1,false,1025]);
 const gap=await events(64,first.next);
 assert(gap.gap && !gap.stale && gap.lost===1 && gap.snapshot===1024);
 assert.equal(summarize(gap).lost,1);
 assert.deepEqual(gap.events,all.slice(64,128));
 await fill(1090);
 const gone=await events(64,head.next);
 assert(gone.gap && gone.lost===64 && gone.next==='' && !gone.events.length);
 assert.equal(summarize(gone).lost,64);
 assert.deepEqual(await call('associations'),before);
 assert.deepEqual(files(),disk);
 assert.equal((await call('status')).history_persistent,false);
 return first.next;
}
async function watch(){
 const socket=net.connect(sock);
 const messages=[];
 let partial='';
 socket.setEncoding('utf8');
 socket.on('data',chunk=>{
  const lines=(partial+chunk).split('\n');partial=lines.pop();
  for(const line of lines){
   assert(!line.includes(wlan.key));
   const message=JSON.parse(line);
   if(message.type!=='heartbeat')messages.push(message);
  }
 });
 socket.write('{"method":"watch"}\n');
 async function next(){
  for(let i=0;!messages.length && i<250;i++)await delay(20);
  assert(messages.length,'missing subscription message');
  return messages.shift();
 }
 return {socket,next,messages};
}
function report(radios=1,version=0,limited=false,seven=false){
 const header=Buffer.alloc(16);
 header[0]=version;header[2]=seven?1:3;header.writeUInt32BE(seven?505821461:0x81234567,4);
 header[15]=4+radios;
 const radio=band=>{
  const body=seven ? Buffer.from([band,11,0,0,1,2,0,7,2,2,1,0,3,2,0,band?25:24,4,2,0,band?5:3,
   6,1,band,9,1,band,10,1,1,16,1,band?3:2,17,1,band?3:2,18,1,1,21,1,1]) : Buffer.from([band,10,0,0,1,2,0,limited?1:7,2,2,limited?0:1,limited?8:0,3,2,0,22,4,2,0,3,
   10,1,1,18,1,band,16,1,2,17,1,2,21,1,version,201,1,7]);
  return Buffer.concat([Buffer.from([7,body.length]),body]);
 };
 const payload=Buffer.concat([header,Buffer.from([12,1,1,16,1,1,9,32]),Buffer.alloc(32,88),
  Buffer.from([1,7]),Buffer.from('TL-FAKE'),...Array.from({length:radios},(_,i)=>radio(i%2))]);
 return reportEnvelope(payload);
}
function portReport(...values) {
 const payload=report().subarray(14);
 payload[15]+=values.length;
 return reportEnvelope(Buffer.concat([payload,...values.map(v=>Buffer.from([4,v.length,...v]))]));
}
function reportEnvelope(payload) {
 const envelope=Buffer.from('0025000012345678005100510000','hex');
 envelope.writeUInt16BE(payload.length+10,2);envelope.writeUInt16BE(payload.length,12);
 return Buffer.concat([envelope,payload]);
}
function products(frame,...attributes) {
 const payload=Buffer.from(frame.subarray(14));
 payload[15]+=attributes.length;
 return reportEnvelope(Buffer.concat([payload,...attributes.map(([k,value])=>{
  const b=Buffer.from(value);
  return Buffer.concat([Buffer.from([k,b.length]),b]);
 })]));
}
// Generate reports from selected declarations, not from captured packets.
// An omitted flag is deliberately distinct from an explicit false.
function profileReport({id,revision,version,slots,clients,power,streams,ax,wpa3,wide,alternate}) {
 const header=Buffer.alloc(16);
 header[0]=version;
 header[2]=revision;
 header.writeUInt32BE(id,4);
 header[15]=2;
 function radio(band){
  const limits=[slots,clients[band],power[band],alternate?1:3,power[band]];
  const fields=limits.map((n,i)=>[i+1,2,0,n]);
  if(alternate) fields.push([11,2,0,alternate[band]],[12,2,0,3],[13,2,0,alternate[band]]);
  if(band) fields.push([6,1,1]);
  if(band && wide) fields.push([9,1,1]);
  if(ax) fields.push([10,1,1]);
  if(streams) fields.push([16,1,streams],[17,1,streams]);
  if(wpa3) fields.push([18,1,1]);
  const body=[band,fields.length,0,0,...fields.flat()];
  return Buffer.from([7,body.length,...body]);
 }
 return reportEnvelope(Buffer.concat([header,radio(0),radio(1)]));
}
function discoveryElement(id, value) {
 const header=Buffer.alloc(4);
 header.writeUInt16BE(id);
 header.writeUInt16BE(value.length,2);
 return Buffer.concat([header,value]);
}
function discover(extra=Buffer.alloc(0),modelName='',revision=0,identity=id,tx=udp,address=host,type=1,profile={}){
 const h=Buffer.from('00104300000000000000000101000000','hex');
 h.writeUInt32BE(type,8);
 const tlv=discoveryElement;
 // Use the field lengths observed in stock discovery, with synthetic values.
 const board=Buffer.concat([profile.vendor||Buffer.alloc(4),tlv(0,profile.code||Buffer.alloc(4)),...(profile.board||[]),
  tlv(1,Buffer.alloc(16)),tlv(4,Buffer.from(identity.replaceAll(':',''),'hex'))]);
 const descriptorField=(id,value)=>Buffer.concat([Buffer.alloc(4),tlv(id,value)]);
 const descriptor=Buffer.concat([Buffer.alloc(6),
  descriptorField(0,revision?Buffer.from([0,revision,0,0]):Buffer.from('00030002','hex')),
  descriptorField(1,profile.build||Buffer.from('00010002000307e8010200000007','hex')),
  descriptorField(2,Buffer.alloc(4)),...(profile.descriptor||[])]);
 const vendor=(subtype,value)=>Buffer.concat([Buffer.from('123456780000','hex'),tlv(subtype,value)]);
 const model=Buffer.alloc(Math.max(24,Buffer.byteLength(modelName)+1));
 if(!profile.code || modelName) model.write(modelName||(driver==='modern'?'TL-XAP3000GI-PoE':'TL-AP306I-PoE'));
 const message=Buffer.concat([h,tlv(20,Buffer.alloc(1)),tlv(38,board),tlv(39,descriptor),
  tlv(41,Buffer.alloc(1)),tlv(1048,Buffer.alloc(5)),tlv(1048,Buffer.alloc(5)),
  tlv(44,Buffer.alloc(1)),tlv(37,vendor(0,Buffer.alloc(4))),tlv(37,vendor(26,model)),extra]);
 message.writeUInt16BE(message.length-13,13);
 tx.send(message,5246,address);
}
async function exercise(){
 if(driver==='probe'){
  const self=run('--check-dtls');
  assert.equal(self.status,0,self.stdout+self.stderr);
  const info=JSON.parse(self.stdout);
  assert.equal(info.state,'established');
  assert.equal(info.version,'DTLSv1');
  assert.equal(info.client_version,'DTLSv1.0');
  assert(info.cipher && info.elapsed_ms>=0);
 }
 config([...rows,wlan]);assert.equal(run('--config',file,'--check').status,1);
 const paired={...rows[1],slot_5g:'radio2_wlan3'};
 config([main,paired]);assert.equal(run('--config',file,'--check').status,0);
 config([main,{...paired,schedule:'17@21:00-06:00',allow_mac:[id]}]);
 assert.equal(run('--config',file,'--check').status,0);
 const rf={type:'radio',radio:2};
 for(const bad of [
  ...['11@09:00-17:00','0@00:00-01:00','1@24:00-11:12','1@00:00-00:00','1@08:60-22:00']
   .map(schedule=>[main,{...wlan,schedule}]),
  [{...main,ipv6:2}],[{...main,persist_history:'invalid'}],
  [{...main,dtls_version:'1.1'}],[{...main,dtls_version:'1'}],[{...main,dtls_version:1}],
  [main,{...wlan,deny_mac:[id,id]}],[main,{...wlan,allow_mac:'bad'}],
  [main,{...rf,mode:'bgn'}],[main,{...rf,power:11}],
  [main,{...rf,power:0}],[main,{...rf,width:160}],[main,{...rf,ap:id,width:160,channel:149}],
  [main,{...rf,mode:'a',width:'auto'}],[main,{...rf,width:40,channel:165}],
  [main,{...rf,width:80,ap:id},{...rf,mode:'an'}],[main,{...rf,radio:1,width:80}],
  [{...main,allow_mac:[id,id]}],[{...main,allow_mac:"bad"}],[{...main,deny_mac:[id,id]}],[{...main,deny_mac:id.replace(/^02/, '01')}],
  [{...main,legacy_report_aps:[id,id]}],[{...main,legacy_report_aps:'invalid'}],
  [{...main,legacy_report_aps:[Array(6).fill('00').join(':')]}],[{...main,legacy_report_aps:[42]}],
  [main,{...paired,slot_5g:'radio1_wlan3'}],
  [main,{...paired,slot:'radio2_wlan1'}],[main,{...paired,slot_5g:'radio2_wlan8'}],
  [main,paired,{...wlan,slot:paired.slot_5g}],
  [main,{...wlan,slot:paired.slot_5g},paired],[{...main,reboot:1,reboot_time:'24:00:00',day:1}],[main,{...wlan,rekey:29}], [main,{...wlan,max_sta:129}], [main,{...wlan,auth:'sae-mixed',cipher:'tkip'}],
  [main,{...wlan,aps:['invalid']}],[main,{type:'radio',radio:1,channel:149}]]){
  config(bad);assert.equal(run('--config',file,'--check').status,1);
 }
 config(rows);assert.equal(run('--config',file,'--check').status,0);
 config([{...main,dtls_version:'1.0'},...rows.slice(1)]);
 assert.equal(run('--config',file,'--check').status,0);
 config([{...main,dtls_version:'1.2'},...rows.slice(1)]);
 assert.equal(run('--config',file,'--check').status,0);
 config(rows);
 assert(JSON.parse(run('ctl','list').stdout).action);
 // Exercise the committed UCI adapter and rpcd call contract.
 const malformed='{"key":"private-marker-for-json-test';
 fs.writeFileSync(file,malformed);
 const bad=run("--config",file,"--check");
 assert.equal(bad.status,1);
 assert.equal(bad.stderr.trim(),"Invalid JSON data");
 config(rows);
 const ubus=dir+'/ubus';
 fs.writeFileSync(ubus, '#!/bin/sh\n[ "$2" = uci ] && [ "$3" = get ] || exit 1\ncat "'+dir+'/uci"\n',{mode:0o700});
 const values={main:{'.type':'controller','.name':'main',interface:'lo'},cfg1:{...wlan,'.type':'wlan'}};
 fs.writeFileSync(dir+'/uci',JSON.stringify({values}));
 const old=process.env.PATH;
 process.env.PATH=dir+':'+old;
 assert.equal(run('--uci','--check').status,0);
 for(const [list,rc] of [[[id],0],[id,0],[[id,id],1]]){
  fs.writeFileSync(dir+'/uci',JSON.stringify({values:{...values,main:{...values.main,legacy_report_aps:list}}}));
  assert.equal(run('--uci','--check').status,rc);
 }
 const logical={...values,main:{'.type':'controller','.name':'main',network:'lab'}};
 fs.writeFileSync(dir+'/uci',JSON.stringify({values:logical}));
 assert.equal(run('--uci','--check').status,0);
 const unresolved=run('--uci','--state',dir,'--socket',sock);
 assert.equal(unresolved.status,1);
 assert.match(unresolved.stderr,/OpenWrt service/);
 let staleJournal, localGroup;
 if(driver==='probe'){
  process.env.PIPIT_DEVICE='lo';
  process.env.PIPIT_IPV4='127.0.0.1';
  await start(['--uci']);
  if(!ipv6) staleJournal=await journalPages();
  const ctl = cp.spawnSync(exe[0],[...exe.slice(1),'ctl','status'],{
   env:{...process.env,PIPIT_SOCKET:sock},encoding:'utf8',timeout:15000});
  assert.equal(ctl.status,0);
  assert.deepEqual(JSON.parse(ctl.stdout).devices,[]);
  // Local metadata uses the same state in UCI and standalone mode.
  const helper=dir+'/pipit';
  fs.symlinkSync(fs.realpathSync(exe.at(-1)),helper);
  const command=(args,body)=>{
   const cmd=body?[...exe.slice(0,-1),helper,'call']:[...exe,'ctl'];
   const r=cp.spawnSync(cmd[0],[...cmd.slice(1),...args],{env:{...process.env,PIPIT_SOCKET:sock},
    input:body?JSON.stringify(body):'',encoding:'utf8',timeout:5000});
   assert.equal(r.status,0);
   return JSON.parse(r.stdout);
  };
  const savedUci=fs.readFileSync(dir+'/uci','utf8');
  assert.deepEqual(command(['status'],{action:'group_create',value:'Ignored'}).ap_groups,[]);
  localGroup=command(['group_create','Office']).group;
  assert.deepEqual(command(['action'],{action:'group_rename',identity:localGroup,value:'楼上'}),
   {ok:true,group:localGroup,delivery:'none'});
  assert.deepEqual(command(['status']).ap_groups,[{id:localGroup,name:'楼上'}]);
  assert.equal(fs.readFileSync(dir+'/uci','utf8'),savedUci);
  fs.unlinkSync(helper);
  const watcher=cp.spawn(exe[0],[...exe.slice(1),'ctl','watch'],{
   env:{...process.env,PIPIT_SOCKET:sock},timeout:15000});
  const closed=once(watcher,'close');
  const first=await once(watcher.stdout,'data');
  assert.equal(JSON.parse(first[0]).type,'snapshot');
  assert(Array.isArray((await call('status')).devices));
  await stop();
  assert.equal((await closed)[0],1); // EOF invalidates the stream.
  // Reject incomplete, malformed and concatenated responses before stdout.
  for (const line of ['{"devices":[]}', '{"devices":[}\n', '{"devices":[]}\n{}\n',
                      '{"devices":[]}\0extra\n', '{"error":"Controller busy"}\n']) {
   const fake=net.createServer(s=>s.once('data',()=>s.end(line)));
   fake.listen(sock);
   await once(fake,'listening');
   try {
    const proc=cp.spawn(exe[0],[...exe.slice(1),'ctl','status'],{
     env:{...process.env,PIPIT_SOCKET:sock},timeout:15000});
    let output='';
    proc.stdout.on('data',chunk=>output+=chunk);
    assert.equal((await once(proc,'close'))[0],1);
    if(line.includes('busy'))assert.equal(JSON.parse(output).error,'Controller busy');
    else assert.equal(output,'');
   } finally { await new Promise(resolve=>fake.close(resolve)); }
  }
  delete process.env.PIPIT_DEVICE;
  delete process.env.PIPIT_IPV4;
 }
 fs.writeFileSync(dir+"/uci",malformed);
 assert.equal(run("--uci","--check").stderr.trim(),"Invalid JSON data");
 fs.writeFileSync(dir+"/uci",JSON.stringify({values}));
 process.env.PATH=old;
 await start();
 if(staleJournal){
  const reset=await events(64,staleJournal);
  assert(reset.stale && !reset.events.length && !reset.gap && !reset.next && !reset.retained);
  assert.notEqual(reset.instance,staleJournal.split(':')[0]);
  assert.deepEqual((await events()).events,[]);
  assert(!fs.readFileSync(dir+'/native.json','utf8').includes('client.block'));
 }
 const raw=net.connect(sock);
 let reply="";
 raw.on("data",b=>reply+=b);
 raw.write(malformed+"\n");
 await once(raw,"end");
 assert.deepEqual(JSON.parse(reply),{error:"Invalid JSON data"});
 assert.equal(fs.statSync(sock).mode & 0o077,0);
 assert.equal(fs.statSync(dir+"/pipit-ac.key").mode & 0o077,0);
 let responses=0, dropFlight=false;
 udp.on('message',packet=>{
  if(packet[0]===0){assert.equal(packet[11],2);responses++;return;}
  // Optional idle-expiry test. Forward the cookie challenge alone.
  if(dropFlight && !(packet[4]===22 && packet[17]===3))return;
  if(peer)proxy.send(packet.subarray(4),peer.port,peer.address);
 });
 // A WLAN request shares discovery's low byte but must not create an AP.
 discover(Buffer.alloc(0),'',0,'02:00:00:00:00:fe',udp,host,0x0033dd01);
 discover();await delay(250);
 assert.equal(responses,0);
 const initialInventory=await call('status');
 assert.deepEqual(initialInventory.devices.map(d=>d.identity),[id]);
 assert.equal(initialInventory.counters.discovery_requests,1);
 const device=async()=> (await call('status')).devices[0];
 // Hold an unfinished request across two successful reads. A blocking
 // server times out the first request before it can process either read.
 {
  const partial=net.connect(sock);
  let reply='';
  partial.setEncoding('utf8');
  partial.on('data',chunk=>reply+=chunk);
  const ended=once(partial,'end');
  partial.write('{"method":"sta');
  const [other,bindings]=await Promise.all([device(),call('associations')]);
  assert.equal(other.identity,id);
  assert.equal(other.awaiting_discovery,undefined);
  assert.deepEqual(bindings.associations,[]);
  partial.end('tus"}\n');
  await ended;
  assert(reply.endsWith('\n'));
  assert.equal(JSON.parse(reply).devices[0].identity,id);
 }
 // A directory in place of the temporary file fails even as root. Compare
 // durable bytes and stable live fields, excluding clocks and telemetry age.
 const state=dir+'/native.json';
 const readState=()=>fs.existsSync(state)?fs.readFileSync(state,'utf8'):null;
 async function failedWrites(actions){
  const snapshot=async()=>{
   const status=await call('status'), ap=status.devices[0];
   return {disk:readState(),events:status.events,groups:status.ap_groups,
    ap:Object.fromEntries(['status','ap_group','driver','session','profiles','name','default_led','country',
     'connected','configured','networks','apply_status','apply_slots','rate_history'].map(k=>[k,ap[k]])),
    clients:ap.stations.map(s=>[s.mac,s.name,s.generation]),
    bindings:(await call('associations')).associations.map(s=>[s.mac,s.ap,s.generation])};
  };
  const before=await snapshot();
  fs.mkdirSync(state+'.new');
  try {
   for(const args of actions){
    assert.match((await call(...args)).error,/Cannot persist/,args[0]);
    assert.deepEqual(await snapshot(),before,args[0]+' must leave no side effects');
   }
  } finally { fs.rmdirSync(state+'.new'); }
 }
 // Discovery cannot assign a peer by whichever conflicting board ID came last.
 const priorRequests=(await call('status')).counters.discovery_requests;
 const board=bytes=>discoveryElement(38,Buffer.concat([Buffer.alloc(4),discoveryElement(4,bytes)]));
 discover(board(Buffer.from([2,0,0,0,0,2])));
 discover(board(Buffer.alloc(6)));
 discover(board(Buffer.from([1,0,0,0,0,2])));
 await delay(150);
 const checked=await call('status');
 assert.equal(checked.counters.discovery_requests,priorRequests);
 assert.equal(checked.devices.length,1);
 const discovered=await device();
 assert.equal(discovered.name,discovered.model+'-0001');
 assert.equal(discovered.name_automatic,true);
 assert.equal(discovered.hardware,'3.2');
 assert.equal(discovered.source_ip,host);
 assert.equal((await call('status')).ipv6,ipv6);
 assert.equal(discovered.firmware,'1.2.3 Build 20240102 Rel.7');
 assert.equal(discovered.capabilities,undefined);
 assert.equal(discovered.ethernet_ports.count,null);
 const build=value=>discoveryElement(38,Buffer.concat([Buffer.alloc(4),discoveryElement(3,Buffer.from(value))]));
 // Invent the entire packet around public product fields. No text model or 81.
 const number32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
 const panel={vendor:number32(0x12345678),code:number32(0x2a126218),build:Buffer.alloc(14)};
 [1,0,9,2020].forEach((n,i)=>panel.build.writeUInt16BE(n,i*2));
 panel.build[8]=8;panel.build[9]=12;panel.build.writeUInt16BE(2603,12);
 const panelName='TL-AP306I-PoE';
 const xapHint={revision:1,code:number32(26701133),build:Buffer.alloc(14)};
 [1,0,11,2022].forEach((n,i)=>xapHint.build.writeUInt16BE(n,i*2));
 xapHint.build[8]=7;xapHint.build[9]=4;xapHint.build.writeUInt16BE(57012,12);
 const xapName='TL-XAP1800GI-PoE';
 const sampleName='TL-XAP2468GI-PoE';
 const sampleReport=(version=1)=>profileReport({id:0x12340056,revision:1,version,slots:8,
   clients:[80,80],power:[17,17],ax:true});
 const sampleDiscovery={revision:1,code:number32(0x12340056),build:xapHint.build};
 async function pendingTextless(opts={}){
  const before=(await call('status')).counters.discovery_requests;
  discover(opts.extra,opts.text,opts.revision||3,id,udp,host,1,{...panel,...opts});
  for(let i=0;i<50;i++){
   const state=await call('status');
   if(state.counters.discovery_requests>before)return state.devices[0];
   await delay(10);
  }
  assert.fail('Missing synthetic discovery');
 }
 if(driver==='probe'){
  const match=await pendingTextless();
  assert.equal(match.model,'');
  assert.equal(match.name,'TL-AP306I-PoE-0001');
  assert.equal(match.name_automatic,true);
  assert(!JSON.stringify(require('../tools/lab').observer()(await call('status'))).includes(match.name));
  assert.equal(match.discovery_model_hint,panelName);
  assert.equal(match.model_source,'inferred_discovery');
  assert.equal(match.display_model,panelName);
  assert.equal(match.hardware,'3.0');
  assert.equal(match.firmware,'1.0.9 Build 20200812 Rel.2603');
  assert.equal(match.capabilities,undefined);
  assert.equal(match.ethernet_ports.count,null);
  assert((await call('adopt','modern')).error);
  assert((await call('preview','modern')).error);
  const longModel='TL-'+'界'.repeat(42);
  assert.equal((await pendingTextless({text:longModel})).name,longModel+'-0001');
  assert.equal((await pendingTextless({text:longModel+'a'})).name,'AP-0001');
  // A new model can supply its own name without a catalog row, profile
  // exception, serial, hardware ID, or an invented discovery label.
  for(const [version,name] of [[0,sampleName],[1,sampleName+'易展版'],[1,'TL-HDAP4300GC-非标PoE/DC']]){
   const before=(await call('status')).counters.discovery_responses;
   const value=products(sampleReport(version),[1,name],[9,'TL-AP9999-Private']);
   const p=await pendingTextless({...sampleDiscovery,extra:value});
   assert.equal(p.model,'');
   assert.equal(p.display_model,name);
   assert.equal(p.model_source,'discovery_apdb');
   assert.equal(p.name,name+'-0001');
   assert.equal(p.discovery_model_hint,undefined);
   assert.equal(p.capabilities.source,'discovery');
   assert(!JSON.stringify(p).includes('Private'));
   const s=await call('status');
   assert.equal(s.counters.discovery_responses,before);
   const summary=require('../tools/lab').observer()(s);
   assert.equal(summary.devices[0].model_source,'discovery_apdb');
   assert(!JSON.stringify(summary).includes(name));
  }
  for(const attrs of [[[1,'']],[[1,'garage']],[[1,'TL-AP1\0trailing']],
       [[1,Buffer.concat([Buffer.from(sampleName),Buffer.from([255])])]],
       [[1,sampleName+'<html>']],[[1,sampleName+'A'.repeat(64)]],
       [[1,sampleName],[1,sampleName]],[[1,sampleName],[1,xapName]]]){
   const p=await pendingTextless({...sampleDiscovery,extra:products(sampleReport(),...attrs)});
   assert.equal(p.display_model,'');
   assert.equal(p.invalid_model_name,true);
   assert.equal(p.model_source,'unknown');
   assert.equal(p.name,'AP-0001');
   assert.equal(p.capabilities.radios.length,2);
  }
  const named=products(sampleReport(),[1,sampleName]);
  const foreign=Buffer.from(named); foreign[4]^=1;
  const otherVendor=Buffer.from(named);otherVendor[15]=1;
  for(const extra of [Buffer.concat([named,named]),foreign,otherVendor,
        products(sampleReport(),[9,sampleName]),sampleReport()]){
   const p=await pendingTextless({...sampleDiscovery,extra});
   assert.equal(p.model,'');
   assert.equal(p.display_model,'');
   assert.equal(p.name,'AP-0001');
   assert.equal(p.model_source,'unknown');
  }
  const conflicting=await pendingTextless({...sampleDiscovery,text:xapName,extra:named});
  assert.equal(conflicting.model,xapName);
  assert.equal(conflicting.model_conflict,true);
  assert.equal(conflicting.display_model,xapName);
  const alias=await pendingTextless({...sampleDiscovery,text:'TL-XAP1807GC-PoEDC',
   extra:products(sampleReport(),[1,'TL-XAP1807GC-PoE/DC'])});
  assert.equal(alias.model_conflict,undefined);
  assert.equal(alias.model_source,'reported');
  assert.equal(alias.model,'TL-XAP1807GC-PoEDC');
  const field=(k,b)=>Buffer.concat([Buffer.alloc(4),discoveryElement(k,b)]);
  const otherBuild=Buffer.from(panel.build);otherBuild[13]++;
  for(const opts of [{vendor:number32(1)},{code:number32(50732547)},{code:Buffer.alloc(3)},
    {revision:2},{build:otherBuild},{build:panel.build.subarray(1)},
    {board:[discoveryElement(0,panel.code)]},{board:[discoveryElement(0,number32(1))]},
    {extra:build(match.firmware)},{descriptor:[field(0,number32(0))]},
    {descriptor:[field(1,panel.build)]},{descriptor:[Buffer.from([1])]},
    {extra:report()},{extra:discoveryElement(37,Buffer.alloc(6))},
    {text:'TL-Other'},{text:panelName}]){
   const ap=await pendingTextless(opts);
   assert.equal(ap.discovery_model_hint,undefined);
   assert.equal(ap.model,opts.text||'');
   assert.equal(ap.name,(opts.text||'AP')+'-0001');
  }
  const pending=await pendingTextless(xapHint);
  assert.equal(pending.model,'');
  assert.equal(pending.discovery_model_hint,xapName);
  assert.equal(pending.name,xapName+'-0001');
  assert.equal(pending.firmware,'1.0.11 Build 20220704 Rel.57012');
  assert.equal(pending.capabilities,undefined);
  assert.equal(pending.ethernet_ports.count,null);
  assert.equal(pending.roaming_join,undefined);
  assert.equal((await call('preview','modern')).driver,'modern');
  const summary=require('../tools/lab').observer()(await call('status'));
  assert.equal(summary.devices[0].model_source,'inferred_discovery');
  assert(!JSON.stringify(summary).includes(xapName));
  const changed=Buffer.from(xapHint.build);changed[13]--;
  for(const opts of [{vendor:number32(1)},{code:panel.code},{code:Buffer.alloc(3)},
    {revision:2},{build:changed},{build:panel.build},{board:[discoveryElement(0,xapHint.code)]},
    {extra:report()},{descriptor:[field(1,xapHint.build)]},{extra:build(pending.firmware)},
    {text:xapName},{text:'TL-Other'}]){
   const ap=await pendingTextless({...xapHint,...opts});
   assert.equal(ap.discovery_model_hint,undefined);
   assert.equal(ap.name,(opts.text||'AP')+'-0001');
  }
 }
 const portProfiles=[
  ['TL-AP306I-PoE',3,'1.0.6 Build 20200813 Rel.54798',50732547,2],
  ['TL-XAP3000GI-PoE',1,'1.0.13 Build 20211209 Rel.59759',1943370824,1],
  ['TL-XAP3000GI-PoE 易展版',2,'1.0.3 Build 20230209 Rel.37843',1998006637,1]
 ];
 for(const [model,revision,firmware,product,count] of portProfiles){
  discover(build(firmware),model,revision);await delay(100);
  const ports=(await device()).ethernet_ports;
  assert.equal(ports.source,'firmware');
  assert.equal(ports.count,count);
  assert.equal(ports.inferred,true);
  const profile=portReport([0]);
  profile[16]=revision;
  profile.writeUInt32BE(product,18);
  const compare=async()=>{
   discover(Buffer.concat([build(firmware),profile]),model,revision);await delay(100);
   return (await device()).ethernet_ports;
  };
  const agreement=await compare();
  assert.equal(agreement.source,'discovery');
  assert.equal(agreement.count,0);
  assert.equal(agreement.firmware,count);
  assert(agreement.inferred && agreement.conflict && !agreement.profile_conflict);
  for (const offset of [16,18]) {
   profile[offset]^=1;
   const mismatch=await compare();
   assert(mismatch.profile_conflict && mismatch.firmware===null);
   profile[offset]^=1;
  }
  discover(build(firmware+'x'),model,revision);await delay(100);
  assert.equal((await device()).ethernet_ports.firmware,null);
 }
 discover(portReport([0]));await delay(100);
 assert.equal((await device()).ethernet_ports.discovery,0);
 const priorInvalid=(await device()).invalid_capabilities;
 assert.equal(priorInvalid,driver==='probe'?1:0); // Repeated named report above.
 const badCount=report(),badLen=report(),duplicate=report();
 badCount[29]++;
 badLen[12]=1;
 duplicate[duplicate.length-3]=18;
 for(const bad of [badCount,badLen,duplicate,report(9),report(1,2)])
   discover(bad);
 await delay(150);
 assert.equal((await device()).ethernet_ports.discovery,'invalid');
 discover(Buffer.concat([report(),report()]));
 await delay(250);
 assert.equal((await device()).invalid_capabilities,priorInvalid+6);
 assert.equal((await device()).ethernet_ports.discovery,'duplicate');
 assert.equal((await device()).capabilities,undefined);
 if(driver==='modern'){
  const xap={revision:1,version:0,slots:8,clients:[128,128],ax:true,wpa3:true};
  const xap30={...xap,slots:7,power:[22,23],streams:2,wide:true};
  const profiles=[
   {...xap,label:'TL-XAP1800GI-PoE',id:26701133,power:[19,18]},
   {...xap,label:'TL-XAP1807GC-PoE/DC',id:1323088867,power:[24,24]},
   {...xap30,label:'TL-XAP3000GI-PoE',id:1943370824},
   {...xap30,label:'TL-XAP3000GI-PoE 易展版',id:1998006637,revision:2},
   {label:'TL-AP1200GI-PoE',id:1649372156,revision:3,version:1,
    slots:8,clients:[32,50],power:[10,10],alternate:[17,18]}
  ];
  for(const profile of profiles){
   const {label,revision,version,slots,clients,power,alternate,ax,wpa3,streams,wide}=profile;
   const fixture=profileReport(profile);
   discover(fixture,label,revision);await delay(150);
   const simulated=await device(), caps=simulated.capabilities;
   assert.equal(simulated.model,label);
   assert.equal(simulated.hardware,revision+'.0');
   assert.equal(caps.hardware,simulated.hardware);
   assert.equal(caps.source,'discovery');
   assert.equal(caps.model_id,profile.id);
   assert.equal(caps.version,version);
   assert.deepEqual(caps.radios,[0,1].map(i=>({
    band_ghz:i?'5':'2.4',max_ssids:slots,max_stations:clients[i],
    max_tx_power:power[i],min_tx_power:alternate?1:3,default_tx_power:power[i],
    ...(alternate?{real_min_tx_power:3,real_max_tx_power:alternate[i],real_default_tx_power:alternate[i]}:{}),
    ...(i?{ac:true}:{}),...(ax?{ax:true}:{}),...(wpa3?{wpa3:true}:{}),
    ...(streams?{tx_streams:streams,rx_streams:streams}:{}),...(i && wide?{mhz160:true}:{})
   })));
   const preview=await call('preview','modern');
   assert(preview.commands.some(c=>c.command==='wireless' && c.element===118));
   assert(!preview.warnings.some(w=>w.code==='wpa3_unavailable' || w.code==='mode_unavailable'));
   assert.deepEqual(preview.warnings.filter(w=>w.code==='radio_limit'||w.code==='station_limit')
    .map(w=>[w.code,w.band_ghz,w.requested,w.reported]),alternate?
     [['station_limit','2.4',100,32],['radio_limit','5',128,50]]:[]);
   if(label.includes('/')){
    const alias=label.replace('/','');
    discover(fixture,alias,revision);await delay(150);
    assert.equal((await device()).model,alias);
   }
  }
  // Synthetic version-0 report built from the two 7AP radio declarations.
  discover(report(2,0,false,true));await delay(250);
  const seven=(await device()).capabilities;
  assert.equal(seven.model_id,505821461);
  assert.deepEqual(seven.radios.map(r=>[r.band_ghz,r.max_ssids,r.max_stations,r.be,r.tx_streams]),
    [['2.4',7,256,true,2],['5',7,256,true,3]]);
  assert.equal((await call('preview','modern')).warnings.filter(w=>w.code==='be_unverified').length,2);
  discover(report(3));await delay(250);
  assert((await call('preview','modern')).warnings.some(w=>w.code==='ambiguous_band'));
 }
 const joinBits=(word0,word1)=>{
  const flags=Buffer.alloc(16);
  flags.writeUInt32BE(word0);flags.writeUInt32BE(word1,4);
  return discoveryElement(50,flags);
 };
 const clearJoin=joinBits(0,0), testJoin=joinBits(1<<25,1<<21);
 const reported={ft18:false,control25:true,extra53:true};
 discover(Buffer.concat([report(),testJoin]));await delay(250);
 const observedAP=await device();
 assert.equal(observedAP.roaming_join,undefined);
 assert.equal(observedAP.capabilities.source,'discovery');
 assert.equal(observedAP.capabilities.model_id,0x81234567);
 assert.equal(observedAP.capabilities.mesh,true);
 assert.equal(observedAP.capabilities.radios[0].wpa3,false);
 assert.equal(observedAP.capabilities.radios[0].ac,undefined);
 assert(!/TL-FAKE|XXXXXXXX/.test(JSON.stringify(observedAP)));
 const plan=await call('preview',driver);
 assert.equal(plan.driver,driver);
 if(driver!=='modern')assert((await call('preview','modern')).error);
 assert.equal(plan.commands.length===0,driver==='probe');
 assert(!JSON.stringify(plan).includes(wlan.key));
 assert((await call('adopt','bad')).error);
 if(!localGroup) localGroup=(await call('group_create','楼上','')).group;
 assert.deepEqual((await call('status')).ap_groups,[{id:localGroup,name:'楼上'}]);
 assert((await call('group_move',localGroup)).error);
 assert((await request({method:'group_create',value:123})).error);
 await failedWrites([['adopt',driver]]);
 assert.deepEqual(JSON.parse(readState() || '{"devices":{}}').devices,{});
 if(driver==='probe')assert.equal((await pendingTextless()).discovery_model_hint,panelName);
 assert((await call('adopt')).ok);
 if(driver==='probe'){
  assert.equal((await device()).discovery_model_hint,panelName);
  assert.equal(JSON.parse(readState()).devices[id].info.discovery_model_hint,panelName);
  assert.equal(JSON.parse(readState()).devices[id].name,'');
  assert.equal((await device()).name,panelName+'-0001');
  assert((await call('driver','modern')).error);
 }
 const offline=await request({method:'activity',identity:id});
 assert.equal(offline.now,'offline');
 assert.equal(offline.hours.length,336);
 assert(offline.hours.every(s=>s==='unknown'));
 assert((await request({method:'activity',identity:id,value:'extra'})).error);
 assert.equal((await device()).ap_group,'default');
 await failedWrites([['group_move',localGroup]]);
 assert((await call('group_move',localGroup)).ok);
 assert.equal((await call('status')).devices[0].driver,'probe');
 assert((await call('default_led','on')).error);
 if(driver!=='probe')assert((await call('driver',driver)).ok);
 if(driver==='modern'){
  // A later matching discovery must fail validation before a Modern reply.
  await pendingTextless();
  assert.equal((await call('status')).counters.discovery_responses,0);
 }
 if(driver==='probe'){
  assert.equal((await pendingTextless()).discovery_model_hint,panelName);
  assert((await call('driver','modern')).error);
 }else discover(report());
 await delay(250);assert.equal(responses,1);
 assert((await call('firmware')).error);
 await failedWrites([['rename','Draft'],['forget',id],['driver','probe']]);
 const automatic=(await device()).name;
 assert(automatic.endsWith('-0001'));
 assert((await call('rename','Private alias')).ok);
 assert.equal((await device()).name_automatic,false);
 assert((await call('rename','')).ok);
 assert.equal((await device()).name,automatic);
 assert.equal((await device()).name_automatic,true);
 assert.equal(JSON.parse(readState()).devices[id].name,'');
 assert((await call('rename','Office')).ok);
 assert((await call('rename','a'.repeat(51))).error);
 if(driver!=='probe'){
 await failedWrites([['assign','guest'],['default_led','on'],...(driver==='modern'?[['country','CN']]:[])]);
 assert((await call('default_led','off')).ok);
 assert.equal((await call('status')).devices[0].led,'');
 assert((await call('assign','guest')).ok);
 assert.equal(!!(await call('country','CN')).ok,driver==='modern');
 }
 assert((await call('factory_reset')).error);
 assert(!JSON.stringify(await call('status')).includes(wlan.key));
 await stop();assert(!fs.readFileSync(dir+'/native.json','utf8').includes(wlan.key));
 config([{...main,discovery_only:1},...rows.slice(1)]);
 await start();assert.equal((await device()).capabilities,undefined);
 assert.equal((await device()).name,'Office');
 assert.equal((await device()).name_automatic,false);
 if(driver==='probe'){
  assert.equal((await device()).discovery_model_hint,panelName);
  assert((await call('preview','modern')).error);
 }
 assert.equal((await device()).ap_group,localGroup);
 discover(report());await delay(200);
 assert.equal((await device()).discovery_model_hint,undefined);
 assert.equal((await device()).name,'Office');
 assert.equal((await call('status')).counters.discovery_responses,0);
 assert((await call('reboot',id)).error);
 fs.writeFileSync(file,malformed);
 server.kill('SIGHUP');await delay(350);
 const rejected=await call('status');
 assert.equal(rejected.config_reload.result,'failed');
 assert.equal(rejected.discovery_only,true);
 assert(!JSON.stringify(rejected).includes('private-marker-for-json-test'));
 config(rows);server.kill('SIGHUP');await delay(350);
 assert.equal((await call('status')).config_reload.result,'accepted');
 assert.equal((await call('status')).discovery_only,false);
 config([{...main,dtls_version:'1.2'},...rows.slice(1)]);
 server.kill('SIGHUP');await delay(350);
 assert.equal((await call('status')).config_reload.result,'failed');
 config(rows);server.kill('SIGHUP');await delay(350);
 assert.equal((await call('status')).config_reload.result,'accepted');
 assert.equal((await device()).ap_group,localGroup);
 if(driver!=='probe'){
 assert.deepEqual((await call('status')).devices[0].profiles,['default','guest']);
 const ap=(await call('status')).devices[0];
 assert.equal(ap.name,'Office');assert.equal(ap.default_led,'off');
 assert.equal(ap.radios[0].configured_power,ap.driver==='modern'?'6':null);
 assert.equal(ap.radios[0].channel,'11');assert.equal(ap.radios[0].limit,'16');
 assert.deepEqual(ap.networks.map(n=>n.ssid),['Lab','Guest']);
 assert.equal(ap.networks[0].isolate,'1');
 assert.deepEqual(ap.networks.map(n=>[n.security,n.auth]),[[1,2],driver==='modern'?[4,3]:[1,2]]);
 assert(!JSON.stringify(ap.networks).includes(wlan.key));
 assert.equal(ap.driver,driver);
 discover(report(1,0,true));await delay(250);
 const preview=await call('preview');
 assert.equal(preview.warnings.find(w=>w.code==='ssid_limit').reported,1);
 assert.equal(preview.warnings.filter(w=>w.code==='station_limit').length,2);
 assert.equal(preview.warnings.some(w=>w.code==='wpa3_unavailable'),driver==='modern');
 assert.equal(preview.warnings.some(w=>w.code==='radio_limit'),driver==='modern');
 assert(preview.warnings.every(w=>w.source==='discovery'));
 assert.equal(preview.commands.filter(x=>x.command==='wlan').length,2);
 if(driver==='modern'){
  const effective=preview.commands.find(x=>x.element===118).radios;
  assert.deepEqual(effective.map(r=>[r.mode,r.bandwidth,r.power]),[['4','1','6'],['8','3','1']]);
  assert.equal(effective[0].channel,'11');
  assert.equal(effective[0].radio_max_sta,'16');
  assert.equal(effective[1].radio_max_sta,'128');
  assert(!JSON.stringify(preview).includes(wlan.key));
  assert((await call('preview','legacy')).error);
  assert.equal(preview.commands.find(x=>x.ssid==='Guest').security,4);
 }
 assert.equal(ap.radios.length,driver==='modern'?2:1);
 }
 config([...rows,{...wlan,profile:'extra'}]);server.kill('SIGHUP');await delay(400);
 assert((await call('status')).profiles.includes('extra'));
 // Only relay the CAPWAP transport prefix. OpenSSL handles both ends of DTLS.
 let firstHello;
 proxy.on('message',(packet,r)=>{
  if(packet[0]===22 && packet[13]===1 && !firstHello)firstHello=Buffer.from(packet);
  peer=r;udp.send(Buffer.concat([Buffer.from([1,0,0,0]),packet]),5246,host);});
 proxy.bind(0,'127.0.0.1');await once(proxy,'listening');
 const timedOut=driver==='probe' && process.env.PIPIT_TEST_DTLS_TIMEOUT==='1' ? 1 : 0;
 if(timedOut){
  dropFlight=true;
  tls=cp.spawn('openssl',[...dtlsClient('1.0',['-quiet']),'-connect','127.0.0.1:'+proxy.address().port]);
  for(let i=0;i<100 && (await device()).dtls?.current?.stage!=='certificate';i++)await delay(100);
  assert.equal((await device()).dtls.current.stage,'certificate');
  tls.kill();
  for(let i=0;i<135 && !(await device()).dtls.timeouts;i++)await delay(1000);
  const expired=(await device()).dtls;
  assert.equal(expired.timeouts,1);
  assert.equal(expired.last_failure.reason,'timeout');
  assert(expired.last_failure.retransmits>0);
  assert(expired.last_failure.elapsed_ms>0);
  dropFlight=false;
  discover(report());await delay(150);
 }
 if(driver==='probe'){
  // The server identity is RSA. A client offering only ECDSA cannot match it.
  tls=cp.spawn('openssl',['s_client','-dtls1','-cipher','ECDHE-ECDSA-AES128-SHA:@SECLEVEL=0',
    '-quiet','-connect','127.0.0.1:'+proxy.address().port]);
  for(let i=0;i<100 && tls.exitCode===null;i++)await delay(100);
  assert(tls.exitCode>0,'incompatible identity should be rejected');
  const incompatible=(await device()).dtls;
  assert.equal(incompatible.last_failure.reason,'no_shared_cipher');
  assert.equal(incompatible.last_failure.alert_from,'controller');
  // An independent client rejects our self-signed certificate. The reason
  // must remain visible after the failed session has been released.
  tls=cp.spawn('openssl',[...dtlsClient('1.0',['-verify_return_error','-quiet']),
    '-connect','127.0.0.1:'+proxy.address().port]);
  for(let i=0;i<100 && tls.exitCode===null;i++)await delay(100);
  assert(tls.exitCode>0,'untrusted certificate should be rejected');
  for(let i=0;i<20 && (await device()).dtls.failures<2+timedOut;i++)await delay(100);
  const rejected=await device();
  assert.equal(rejected.connected,false);
  assert.equal(rejected.phase,undefined);
  assert.equal(rejected.dtls.current,undefined);
  assert.equal(rejected.dtls.failures,2+timedOut);
  assert.equal(rejected.dtls.last_failure.reason,'certificate');
  assert.equal(rejected.dtls.last_failure.alert_from,'ap');
  assert.equal(rejected.dtls.last_failure.client_version,'DTLSv1.0');
  assert.equal(rejected.dtls.last_failure.attempt,2+timedOut);
 }
 tls=cp.spawn('openssl',[...dtlsClient('1.0',['-quiet']),'-connect','127.0.0.1:'+proxy.address().port]);
 let received=Buffer.alloc(0);
 tls.stdout.on('data',b=>received=Buffer.concat([received,b]));
 tls.stdin.on('error',()=>{});
 tls.stdin.write(Buffer.from('00104300000000000000000d05000300','hex'));
 for(let i=0;i<60&&received.length<16;i++)await delay(100);
 assert.equal(received[11],14,'DTLS echo');
 assert.equal(received[12],5);
 // A delayed initial flight must not evict an established peer.
 const current=await device();
 assert(firstHello);
 const staleHello=Buffer.concat([Buffer.from([1,0,0,0]),firstHello]);
 udp.send(staleHello,5246,host);
 await delay(150);
 assert.equal((await device()).session,current.session,'replayed ClientHello replaced the live AP');
 assert.equal((await device()).connected,true);
 const transport=(await device()).transport;
 assert.equal(transport.version,'DTLSv1');
 assert(transport.cipher.length);
 assert(transport.cipher_id>0);
 const diagnostic=(await device()).dtls;
 assert.equal(diagnostic.current.state,'established');
 assert.equal(diagnostic.current.client_version,'DTLSv1.0');
 assert.equal(diagnostic.current.stage,'finished');
 assert(diagnostic.current.elapsed_ms>=0);
 assert.equal(diagnostic.timeouts,timedOut);
 if(driver==='probe'){
  assert.equal(diagnostic.attempts,3+timedOut);
  assert.equal(diagnostic.last_failure.reason,'certificate');
  const safe=require('../tools/lab').observer()(await call('status'));
  assert.equal(safe.devices[0].dtls.last_failure.reason,'certificate');
 }
 let pos=16;
 const other='02:00:00:00:00:fe';
 async function concurrentPeer(){
   // An adopted but idle duplicate IP cannot displace an established peer.
   discover(report(),'TL-AP306I-PoE',0,other);
   await delay(150);
   assert((await call('adopt',driver==='probe'?'probe':'legacy',other)).ok);
   assert.equal((await call('status')).devices.find(d=>d.identity===other).name,'TL-AP306I-PoE-00FE');
   const echo=Buffer.from('00104300000000000000000d55000300','hex');
   tls.stdin.write(echo);
   assert.equal((await take())[12],85);
   const wire=require('node:dgram').createSocket('udp4');
   const relay=require('node:dgram').createSocket('udp4');
   let client,endpoint,second=Buffer.alloc(0);
   try {
    wire.bind(0,'127.0.0.2');await once(wire,'listening');
    relay.bind(0,'127.0.0.1');await once(relay,'listening');
    relay.on('message',(p,r)=>{
     endpoint=r;wire.send(Buffer.concat([Buffer.from([1,0,0,0]),p]),5246,'127.0.0.1');
    });
    wire.on('message',p=>{
     if(p[0]===1 && endpoint)relay.send(p.subarray(4),endpoint.port,endpoint.address);
    });
    discover(report(),'TL-AP306I-PoE',0,other,wire,'127.0.0.1');
    await once(wire,'message',{signal:AbortSignal.timeout(3000)});
    client=cp.spawn('openssl',[...dtlsClient('1.0',['-quiet']),'-connect','127.0.0.1:'+relay.address().port]);
    client.stdin.on('error',()=>{});
    client.stdout.on('data',p=>second=Buffer.concat([second,p]));
    client.stdin.write(Buffer.from('00104300000000000000000956000300','hex'));
    tls.stdin.write(echo);
    assert.equal((await take())[12],85);
    for(let i=0;i<60 && second.length<16;i++)await delay(100);
    assert.equal(second[11],10);
    assert.equal(second[12],86);
    const pair=(await call('status')).devices;
    assert.deepEqual(pair.map(a=>a.source_ip),[host,'127.0.0.2']);
    assert(pair.every(a=>a.connected));
    if(driver==='probe'){
     assert(pair.every(a=>a.apply_status==='observing'));
     assert.deepEqual((await call('status')).roaming_preflight,{state:'need_peer',groups:[],
      issues:[{device:0,reason:'probe'},{device:1,reason:'probe'}]});
    }else{
     let offset=second.readUInt16BE(13)+13;
     async function readPeer(){
      for(let n=0;n<150;n++){
       if(second.length>=offset+16){
        const end=offset+13+second.readUInt16BE(offset+13);
        if(end<=second.length){
         const frame=second.subarray(offset,end);offset=end;
         return frame;
        }
       }
       await delay(20);
      }
      throw Error('No transaction for second AP');
     }
     const frame=await readPeer();
     assert.equal(frame.readUInt16BE(16),1024);
     assert.equal(frame[21],3);
     const ack=Buffer.from('00104300000000000033dd0200000b000021000400000000','hex');
     ack[12]=frame[12];client.stdin.write(ack);
     const old='01010200000000cc',next='01030200000000cc';
     const delayed=neighborFrame(88,'0110a2000000010200000000cc01b40200',211);
     const counts=async()=>{
      const row=(await device()).neighbor_reports.find(r=>r.element===88 && r.radio===1);
      return [row.source_match,row.source_elsewhere,row.source_unknown];
     };
     // A join just before a trigger in the same event is still unconfirmed
     // at receipt. Compare the full reply with a standalone join below.
     const mixed=Buffer.concat([eventFrame(2,old+'ffffffb000000000',210),delayed.subarray(16)]);
     mixed.writeUInt16BE(mixed.length-13,13);
     tls.stdin.write(mixed);
     const mixedReply=await take();
     assert.equal(mixedReply[12],210);
     assert.deepEqual(await counts(),[0,0,1]);
     const bindings=async()=> (await call('associations')).associations.map(b=>b.ap);
     assert.deepEqual(await bindings(),[id]);
     const join=eventFrame(2,next+'ffffffb000000000',90);
     client.stdin.write(join);
     const answer=await readPeer();
     assert.equal(answer[11],10);
     assert.deepEqual(await bindings(),[other]);
     // A delayed trigger from A describes the old slot. B's confirmed
     // binding wins, even though the two APs use different slot numbers.
     const moved=await call('associations'), saved=readState();
     const move=(await recent('client.move'))[0];
     assert.deepEqual([move.previous_ap,move.previous_slot,move.ap,move.slot],
      [id,'radio1_wlan1',other,'radio1_wlan3']);
     assert.equal(move.client,moved.associations[0].mac);
     const afterMove=(await events()).newest;
     const compare=async(frame,expected)=>{
      tls.stdin.write(frame);
      const generic=Buffer.from('00104300000000000000000a00000b000021000400000000','hex');
      generic[12]=frame[12];
      assert.deepEqual(await take(),generic);
      assert.deepEqual(await counts(),expected);
     };
     await compare(delayed,[0,1,0]);
     assert.equal((await call('associations')).sequence,moved.sequence);
     assert.deepEqual(await bindings(),[other]);
     assert.equal(readState(),saved);
     await stationEvent(3,old);
     assert.deepEqual(await bindings(),[other]);
     assert.equal((await events()).newest,afterMove,'delayed source reports added events');
     const standalone=await stationEvent(2,old+'ffffffb000000000');
     mixedReply[12]=standalone[12];
     assert.deepEqual(mixedReply,standalone);
     // Even after B → A, an exact retry keeps the first receipt's result.
     const back=await call('associations');
     await compare(delayed,[0,1,0]);
     const current=Buffer.from(delayed);
     current[12]++;
     await compare(current,[1,0,0]);
     assert.equal((await call('associations')).sequence,back.sequence);
     assert.equal(readState(),saved);
     client.stdin.write(join);
     assert.deepEqual(await readPeer(),answer);
     client.stdin.write(eventFrame(3,next,91));
     assert.equal((await readPeer())[11],10);
     assert.deepEqual(await bindings(),[id]);
     const returns=(await recent('client.move')).filter(e=>e.client===move.client);
     assert.deepEqual(returns.map(e=>[e.previous_ap,e.ap]),[[other,id],[id,other]]);

     // The confirmed move did not establish a shared service. Resolve both
     // ends from this snapshot, even when profiles target different APs.
     const ends=[{device:0,slot:'radio1_wlan1'},{device:1,slot:'radio1_wlan3'}];
     const mismatch=reason=>({state:'no_match',groups:[],issues:ends.map(e=>({...e,reason}))});
     const match={state:'candidate',groups:[ends],issues:[]};
     const altKey='different-test-only';
     async function checkPair(expected){
      const snapshot=await call('status');
      const printed=JSON.stringify(snapshot);
      assert(!printed.includes(wlan.key) && !printed.includes(altKey));
      assert.deepEqual(snapshot.roaming_preflight,expected);
      // An unmatched or failed assignment still belongs in the inventory.
      const scope=require('../tools/lab').roamingScope(Buffer.from(printed));
      assert.equal(scope.preflight,true);
      assert.equal(scope.aps.length,2);
      for(const {device,slot} of ends){
       const entry=scope.aps.find(row=>row.device===device);
       const blocked=expected.issues.find(row=>row.device===device && !row.slot);
       assert.equal(entry.slots.find(row=>row.slot===slot).assignment,blocked?.reason || 'confirmed');
      }
      assert.equal(scope.delivery,null);
      assert(!JSON.stringify(scope).includes(wlan.key));
      if(expected.state==='candidate'){
       // The read-only LuCI pair review also needs live session continuity.
       assert(typeof snapshot.instance==='string' && snapshot.instance.length>0);
       for(const {device} of ends){
        const ap=snapshot.devices[device];
        assert(Number.isSafeInteger(ap.session) && ap.session>0);
        assert(snapshot.sessions.some(s=>s.identity===ap.identity && s.idle_seconds>=0 && s.idle_seconds<=120));
       }
      }
      const safe=require('../tools/lab').observer()(snapshot).roamingPreflight;
      const resolve=row=>({ap:row.device+1,slot:row.slot||null});
      assert.deepEqual(safe,{state:expected.state,groups:expected.groups.map(group=>group.map(resolve)),
       issues:expected.issues.map(row=>({...resolve(row),reason:row.reason}))});
      assert.equal((await call('associations')).sequence,back.sequence);
     }
     await checkPair(mismatch('vlan'));
     const base=rows.filter(row=>row.profile!=='guest');
     async function replacePeer(patch,failed=false){
      config([...base,{...rows[1],aps:[other],slot:ends[1].slot,...patch}]);
      server.kill('SIGHUP');
      for(const command of [1027,1024]){
       const request=await readPeer();
       assert.equal(request.readUInt16BE(16),command);
       assert.equal(request[21],3);
       await checkPair({state:'unknown',groups:[],issues:[
        {device:1,reason:'pending'},{...ends[0],reason:'no_peer'}]});
       const reply=Buffer.from(ack);
       reply[12]=request[12];
       if(failed && command===1024)reply[23]=3;
       client.stdin.write(reply);
      }
      for(let n=0;n<60;n++){
       if((await call('status')).devices[1].provision_status!=='pending')return;
       await delay(25);
      }
      throw Error('Second AP did not finish provisioning');
     }
     for(const patch of [{ssid:'Other'},{auth:'wpa'},{cipher:'tkip'},{key:altKey},{}]){
      await replacePeer(patch);
      await checkPair(patch.ssid?mismatch('ssid'):Object.keys(patch).length?mismatch('security'):match);
     }
     const savedPair=readState(),position=second.length;
     await checkPair(match);
     assert.equal(readState(),savedPair);
     assert.equal(second.length,position);
     await replacePeer({key:altKey},true);
     await checkPair({state:'unknown',groups:[],issues:[
      {device:1,reason:'failed'},{...ends[0],reason:'no_peer'}]});
    }
    assert((await call('forget',other,other)).ok);
    assert.equal((await call('status')).roaming_preflight.state,'need_peer');
    tls.stdin.write(echo);
    assert.equal((await take())[12],85);
   } finally {client?.kill();wire.close();relay.close();}
 }
 // The latest Join replaces the previous observation, even when unusable.
 // A nested element, a discovery or a Configure Request cannot supply it.
 assert.equal((await device()).roaming_join,undefined);
 discover(portReport([2]));await delay(100);
 assert.equal((await device()).ethernet_ports.source,'discovery');
 let joinReply;
 async function sendJoin(body){
  const frame=Buffer.concat([Buffer.from('00104300000000000000000305000300','hex'),body]);
  frame.writeUInt16BE(frame.length-13,13);
  tls.stdin.write(frame);
  const response=await take();
  assert.equal(response[11],4);
  if(joinReply)assert.deepEqual(response,joinReply);
  joinReply=response;
 }
 for(const [body,value,whole=true] of [
  [portReport([2]),2],[portReport([0]),0],[portReport([4]),4],[portReport([5]),5],[portReport([255]),255],
  [portReport([]),'invalid'],[portReport([1,2]),'invalid'],
  [portReport([0],[0]),'duplicate'],[portReport([1],[2]),'duplicate'],
  [Buffer.concat([portReport([1]),portReport([2])]),'duplicate',false],
  [Buffer.concat([portReport([2]),Buffer.from([0])]),'invalid',false],
  [portReport([1]),1],[report(),null],[portReport([2]),2]
 ]){
  await sendJoin(body);
  const {ethernet_ports:ports,capabilities}=await device();
  assert.equal(capabilities.source,whole?'join':'discovery');
  assert.equal(capabilities.radios[0].min_tx_power,3); // Nested attribute 4 is independent.
  assert.deepEqual(ports,{join:value,discovery:2,firmware:null,
    count:Number.isInteger(value)?value:2,source:Number.isInteger(value)?'join':'discovery',
    inferred:!Number.isInteger(value),conflict:Number.isInteger(value) && value!==2,
    profile_conflict:false,unsupported:Number.isInteger(value) && value>4,
    jack_map:null,supported_modes:null,observed_mode:null,vlan:null});
 }
 const different=portReport([2]);
 different[18]^=1;
 discover(different);await delay(100);
 const disputed=(await device()).ethernet_ports;
 assert(disputed.profile_conflict && !disputed.conflict && disputed.join===2);
 // A changed descriptor retires both the count and the old product ID.
 // A subsequent Join can contradict the fresh firmware hint independently.
 {
  const [model,revision,firmware,product,count]=portProfiles[driver==='modern'?1:0];
  discover(build(firmware),model,revision);await delay(100);
  const fresh=(await device()).ethernet_ports;
  assert(fresh.join===null && fresh.firmware===count && !fresh.profile_conflict);
  await sendJoin(report());
  const mismatch=(await device()).ethernet_ports;
  assert(mismatch.profile_conflict && mismatch.firmware===null);
  const draft=JSON.stringify([{type:'ethernet_port',ap:id,jack:1,mode:'access',vlan:100}]);
  assert.equal((await call('port_preview',draft)).reason,'check_inventory');
  const correct=portReport([count]);
  correct[16]=revision;
  correct.writeUInt32BE(product,18);
  for(const flags of [clearJoin,joinBits(1<<23,0)]) {
   await sendJoin(Buffer.concat([correct,flags]));
   const before=readState();
   assert.equal((await device()).port_preview,undefined);
   assert.deepEqual(await call('port_preview',draft),{state:'blocked',synthetic:false,delivery:'none',
    reason:driver==='modern'?'unverified_mapping':'join_response_iptv'});
   assert.equal((await call('port_preview',draft,'example-panel')).error,'Unknown AP');
   assert.equal(readState(),before);
   await delay(60);
   assert.equal(received.length,pos,'port preview produced an AP message');
  }
 }
 discover(build('changed'));await delay(100);
 assert.equal((await device()).ethernet_ports.count,null);
 await sendJoin(portReport([1]));
 assert.equal((await device()).ethernet_ports.join,1);
 discover(report());await delay(100);
 assert.equal((await device()).ethernet_ports.join,null);
 await sendJoin(portReport([2]));
 discover(report(),'',1);await delay(100);
 assert.equal((await device()).ethernet_ports.count,null); // Replacement revision.
 discover(report());await delay(100);
 assert.equal((await device()).ethernet_ports.join,null);
 for(const [body,expected] of [
   [clearJoin,{ft18:false,control25:false,extra53:false}],
   [Buffer.concat([testJoin,testJoin]),undefined],
   [joinBits(1<<18,0),{ft18:true,control25:false,extra53:false}],
   [Buffer.concat([clearJoin,testJoin]),undefined],
   [discoveryElement(50,Buffer.alloc(15)),undefined],
   [discoveryElement(50,Buffer.alloc(17)),undefined],
   [discoveryElement(37,testJoin),undefined],
   [Buffer.concat([testJoin,Buffer.from([0])]),undefined],
   [testJoin.subarray(0,-1),undefined],
   [testJoin,reported],[Buffer.alloc(0),undefined]
 ]){
   await sendJoin(body);
   assert.deepEqual((await device()).roaming_join,expected);
   assert.equal((await device()).ethernet_ports.count,null);
 }
 // The R5010 message switches belong only to a Configuration Status
 // Response for an explicitly selected, independently identified panel.
 {
  function panelReport(radios=1){
   const body=report(radios,1);
   panel.code.copy(body,18);
   return body;
  }
  const joined=panelReport();
  const switches=discoveryElement(37,Buffer.concat([Buffer.alloc(6),
   discoveryElement(38,Buffer.concat([number32(111),number32(46)]))]));
  async function configReply(){
   tls.stdin.write(Buffer.from('00104300000000000000000505000300','hex'));
   const reply=await take();
   assert.equal(reply.readUInt32BE(8),6);
   assert.equal(reply[12],5);
   assert.equal(reply.readUInt16BE(13),reply.length-13);
   return reply;
  }
  async function select(aps){
   const before=(await call('status')).reload_revision;
   config([{...main,legacy_report_aps:aps},...rows.slice(1)]);
   server.kill('SIGHUP');
   for(let i=0;i<80;i++){
    await delay(20);
    if((await call('status')).reload_revision>before)return;
   }
   assert.fail('Missing reporting policy reload');
  }
  if(driver!=='modern')await pendingTextless();
  await sendJoin(joined);
  const plain=await configReply();
  assert(!plain.includes(switches));
  await select(['02:00:00:00:00:02']);
  await sendJoin(joined);
  assert.deepEqual(await configReply(),plain);
  await select([id]);
  assert.deepEqual(await configReply(),plain); // Wait for a new Join.
  await sendJoin(joined);
  if(driver==='legacy'){
   const expected=Buffer.concat([plain,switches]);
   expected.writeUInt16BE(expected.length-13,13);
   assert.deepEqual(await configReply(),expected);
   assert.deepEqual(await configReply(),expected);
   const otherVendor=panelReport(),otherRevision=panelReport(),older=panelReport();
   otherVendor[15]=1;otherRevision[16]=2;older[14]=0;
   for(const body of [Buffer.alloc(0),report(1,1),otherVendor,otherRevision,older,
      panelReport(2),Buffer.concat([joined,joined]),joined.subarray(0,-1)]){
    await sendJoin(body);
    assert.deepEqual(await configReply(),plain);
   }
   await sendJoin(joined);
   assert.deepEqual(await configReply(),expected);
   const otherBuild=Buffer.from(panel.build);otherBuild[13]++;
   for(const opts of [{build:otherBuild},{code:number32(50732547)},
     {board:[discoveryElement(0,panel.code)]},{extra:report()}]){
    await pendingTextless(opts);
    assert.deepEqual(await configReply(),plain);
    await sendJoin(joined);
    assert.deepEqual(await configReply(),plain);
    await pendingTextless();
    assert.deepEqual(await configReply(),plain); // No reuse of a stale Join.
    await sendJoin(joined);
    assert.deepEqual(await configReply(),expected);
   }
  }else assert.deepEqual(await configReply(),plain);
  await select([]);
  assert.deepEqual(await configReply(),plain);
  await select([id]);
  assert.deepEqual(await configReply(),plain); // Re-enabling also needs a fresh Join.
  if(driver==='probe'){
   const profile={id:26701133,revision:1,version:0,slots:8,clients:[128,128],power:[19,18],ax:true,wpa3:true};
   await pendingTextless(xapHint);
   const sameBand=profileReport(profile);
   sameBand[32]=1; // Two 5 GHz radio reports conflict with this profile.
   for(const body of [joined,sameBand,profileReport({...profile,revision:2}),profileReport({...profile,id:1323088867})]){
    await sendJoin(body);
    const ap=await device();
    assert.equal(ap.capabilities.source,'join');
    assert.equal(ap.discovery_model_hint,undefined);
    assert.equal(ap.name,'Office'); // Keep the saved alias through conflicting evidence.
    assert.equal(ap.name_automatic,false);
   }
   await sendJoin(profileReport(profile));
   assert.equal((await device()).discovery_model_hint,xapName);
   assert.equal((await device()).name,'Office');
   assert.deepEqual(await configReply(),plain);
   assert.equal((await pendingTextless({...xapHint,code:number32(1)})).discovery_model_hint,undefined);
   await pendingTextless(sampleDiscovery);
   const named=products(sampleReport(),[1,sampleName]);
   await sendJoin(named);
   const reportedName=await device();
   assert.equal(reportedName.model,'');
   assert.equal(reportedName.model_source,'join_apdb');
   assert.equal(reportedName.display_model,sampleName);
   assert.equal(reportedName.name,'Office');
   assert.equal(reportedName.name_automatic,false);
   assert.deepEqual(await configReply(),plain);
   assert((await call('rename','')).ok);
   assert.equal((await device()).name,sampleName+'-0001');
   assert(!readState().includes(sampleName));
   assert((await call('rename','Office')).ok);
   assert.deepEqual((await call('preview','probe')).commands,[]);
   const sanitized=require('../tools/lab').observer()(await call('status'));
   assert.equal(sanitized.devices[0].model_source,'join_apdb');
   assert(!JSON.stringify(sanitized).includes(sampleName));
   for(const body of [sampleReport(),Buffer.alloc(0),Buffer.concat([named,named]),
       products(named,[1,xapName])]){
    await sendJoin(named);
    await sendJoin(body);
    const next=await device();
    assert.equal(next.display_model,'');
    assert.equal(next.name,'Office');
   }
   await sendJoin(named);
   const changed=Buffer.from(sampleDiscovery.build);changed[13]--;
   assert.equal((await pendingTextless({...sampleDiscovery,build:changed})).display_model,'');
   await pendingTextless(sampleDiscovery);
   await sendJoin(named);
   assert.equal((await pendingTextless({...sampleDiscovery,code:number32(123)})).display_model,'');
   await pendingTextless({...sampleDiscovery,extra:named});
   await sendJoin(products(profileReport(profile),[1,sampleName]));
   assert.equal((await device()).model_source,'conflict'); // Different reported product IDs.
   await sendJoin(products(sampleReport(),[1,xapName]));
   const clash=await device();
   assert.equal(clash.model_source,'conflict');
   assert.equal(clash.model_conflict,true);
   assert.equal(clash.display_model,'');
   await sendJoin(named);
   assert.equal((await device()).model_source,'join_apdb');
   await sendJoin(Buffer.alloc(0));
   assert.equal((await device()).model_source,'discovery_apdb');
   await pendingTextless(xapHint);
   await sendJoin(products(profileReport(profile),[1,xapName]));
   assert.equal((await device()).model_source,'join_apdb');
   assert.equal((await device()).display_model,xapName);
  }
  await select([]);
  config(rows);
  discover(report());await delay(100);
 }
 for(const t of [3,5,11]){
   const req=Buffer.from('00104300000000000000000005000300','hex');req[11]=t;
   const changeState=Buffer.from('0020000301010000200003020203','hex');
   const frame=t===3?Buffer.concat([req,driver==='legacy'?badCount:report(2,1),testJoin]):
       Buffer.concat([req,t===11?changeState:clearJoin]);
   frame.writeUInt16BE(frame.length-13,13);
   tls.stdin.write(frame);const reply=await take();
   assert.equal(reply[11],t+1);
   assert(!reply.includes('admin'));
 }
 assert.deepEqual((await device()).roaming_join,reported);
 assert.deepEqual(require('../tools/lab').observer()(await call('status')).devices[0].roamingJoin,reported);
 assert(!JSON.stringify(readState()).includes('roaming_join'));
 assert(!JSON.stringify(readState()).includes('ethernet_ports'));
 const radioState=[{radio:1,state:1,cause:0},{radio:2,state:2,cause:3}];
 assert.deepEqual((await device()).observed_radios,radioState);
 const invalidState=Buffer.from('00104300000000000000000b880011000020000301020300200003010100','hex');
 tls.stdin.write(invalidState);
 assert.equal((await take())[11],12);
 assert.deepEqual((await device()).observed_radios,radioState);
 const caps=(await device()).capabilities;
 if(driver==='legacy')assert.equal(caps.source,'discovery');
 else {
   assert.equal(caps.source,'join');
   assert.equal(caps.radios[1].max_stations,256);
   assert.equal(caps.radios[1].band_ghz,'5');
   assert.equal(caps.radios[1].wpa3,true);
   assert.equal(caps.radios[1].be,true);
   assert.equal(caps.large_fw_upgrade,true);
   if(driver==='modern')
    assert.equal((await call('preview')).warnings.filter(w=>w.code==='be_unverified').length,2);
 }
 tls.stdin.write(Buffer.from('00104300000000000000000906000300','hex'));
 await delay(400);
 if(driver==='probe'){
   assert.equal((await take())[11],10);
   assert.equal((await call('status')).devices[0].apply_status,'observing');
   assert.equal((await request({method:'activity',identity:id})).now,'connected');
   // Echo measurements are read-only even in Probe. The AP writer puts
   // zero in the reserved word preceding the nested type.
   const statsEcho=eventFrame(84,'010001'+'00'.repeat(39)+'0106'+'00'.repeat(30),7);
   statsEcho[11]=13;
   statsEcho.writeUInt16BE(0,24);
   tls.stdin.write(statsEcho);
   assert.equal((await take())[11],14);
   const measured=await device();
   assert.equal(measured.statistics.radios[0].channel,6);
   assert.equal(measured.apply_status,'observing');
   assert.equal(measured.stations.length,0);
   const attempt=eventFrame(138,'0101020000000011ffffffcb000000001700010013'+
     '02000000001001'+'0101020000000011ffffffcb',8);
   tls.stdin.write(attempt);
   const generic=await take();
   assert.equal(generic.length,24);
   tls.stdin.write(attempt);
   assert.deepEqual(await take(),generic);
   const observed=await device();
   assert.equal(observed.multi_link_requests.length,1);
   assert.equal(observed.multi_link_requests[0].links[0].rssi,-53);
   assert.equal(observed.stations.length,0);
   assert.equal(observed.apply_status,'observing');
   assert.equal((await call('associations')).associations.length,0);
   await neighborReports();
   for(const op of ['reapply','led','reboot','factory_reset','country','assign'])
     assert((await call(op,id)).error);
   await delay(250);assert.equal(pos,received.length);
   await concurrentPeer();
   if(!ipv6){
    if(tls){tls.kill();await once(tls,'close').catch(()=>{});tls=null;}
    await stop();
    const saved=fs.readFileSync(dir+'/native.json');
    async function handshake(serverVersion, clientVersion){
     config([{...main,dtls_version:serverVersion},...rows.slice(1)]);
     fs.writeFileSync(dir+'/native.json',saved);
     await start();
     discover(report());await delay(200);
     const child=cp.spawn('openssl',[...dtlsClient(clientVersion,['-quiet']),
      '-connect','127.0.0.1:'+proxy.address().port]);
     child.stdin.on('error',()=>{});
     let buf=Buffer.alloc(0);
     child.stdout.on('data',b=>buf=Buffer.concat([buf,b]));
     child.stdin.write(Buffer.from('00104300000000000000000d05000300','hex'));
     for(let i=0;i<60 && buf.length<16 && child.exitCode===null;i++)await delay(100);
     const current=await device();
     return {child,buf,current};
    }
    let selected=await handshake('1.2','1.2');
    assert.equal(selected.current.connected,true);
    assert.equal(selected.current.transport.version,'DTLSv1.2');
    assert.equal(selected.current.dtls.current.client_version,'DTLSv1.2');
    selected.child.kill();await once(selected.child,'close').catch(()=>{});
    await stop();
    selected=await handshake('1.2','1.0');
    assert.equal(selected.current.connected,false);
    selected.child.kill();
    await stop();
    selected=await handshake('1.0','1.2');
    assert.equal(selected.current.connected,false);
    selected.child.kill();
    await stop();
    selected=await handshake('1.0','1.0');
    assert.equal(selected.current.connected,true);
    assert.equal(selected.current.transport.version,dtlsRecord('1.0'));
    assert.equal(selected.current.dtls.current.client_version,dtlsHello('1.0'));
    selected.child.kill();
   }
   await stop();console.log('Probe mode and discovery-only guard passed');return;
 }
 assert.equal((await call('status')).devices[0].apply_status,'pending');
 // Consume the event reply, then acknowledge each vendor control transaction.
 async function take(){
  for(let i=0;i<150;i++){
   if(received.length>=pos+16){
    const len=received.readUInt16BE(pos+13)+13;
    if(received.length>=pos+len){
     const frame=received.subarray(pos,pos+len);
     pos+=len;
     return frame;
    }
   }
   await delay(20);
  }
  throw Error('No transaction at '+pos);
 }
 assert.equal((await take())[11],10);
 let networks=0;const wlanKeyLength=wlan.key.length;
 async function ackConfig(expectMixed=true,inventory=null){
  for(let i=0;i<80;i++){
   const frame=await take();
   const wlan=frame[11]===1;
   assert(wlan||frame[11]===7);
   if(wlan){
    if(inventory){
     assert.equal(frame.readUInt16BE(16),1024);
     assert.deepEqual([...frame.subarray(20,22)],[1,1]);
     inventory.add(frame[21]);
    }
    networks++;
    const v=24+frame.readUInt16BE(18);
    assert.equal(frame.readUInt16BE(v+6),driver==='modern'?99:9);
    assert.equal(frame.readUInt16BE(v+14),driver==='modern'?100:16);
    if(frame[21]===1){
     assert.equal(frame[v+17],1);
     assert.equal(frame.readUInt32BE(v+21),600);
    }
    assert.equal(frame[v+18],frame[21]===2&&driver==='modern'?4:1);
    if(frame[21]===2 && driver==='modern'){
     assert.equal(frame[v+19],3);
     assert.equal(frame[v+20],2);
    }
    assert.equal(frame.readUInt16BE(v+25),wlanKeyLength);
   }
   const reply=Buffer.from(wlan?'00104300000000000033dd0200000b000021000400000000':'00104300000000000000000800000b000021000400000000','hex');
   reply[12]=frame[12];
   tls.stdin.write(reply);
   const vendor=!wlan && frame.readUInt16BE(16)===37 ? frame.readUInt16BE(26) : 0;
   if(driver==='legacy')assert(wlan||vendor===57);
   assert(![61,80,159].includes(vendor));
   if(vendor===118){
    assert.equal(driver,'modern');
    const raw=cp.execFileSync('xz',['--format=lzma','-dc'],{input:frame.subarray(58)});
    assert(raw.includes('"key_update_intv":"600"'));
    assert(raw.includes('"isolate":"1"'));
    assert(raw.includes('"channel":"11"'));
    assert(raw.includes('"twt":"on"'));
    assert.equal(raw.readUInt32BE(114),raw.length-118);
    const wire=JSON.parse(raw.subarray(118).toString());
    assert.deepEqual(wire.radio_entry.map((r,i)=>{
     const {mode,bandwidth,power}=r['radio_entry_'+(i+1)];
     return [mode,bandwidth,power];
    }),[['4','1','6'],['8','3','1']]);
    if(expectMixed)assert(raw.includes('"encryption":"4"'));
    assert(!raw.includes('firewall'));
   }
   if(vendor===57)return;
  }
  throw Error('Configuration sequence did not finish');
 }
 await ackConfig();
 await delay(150);
 assert.equal(networks,2);
 const applied=(await call('status')).devices[0];
 assert.equal(applied.apply_status,'confirmed');
 const summary=require('../tools/lab').observer()(await call('status'));
 assert.equal(summary.devices[0].provisioning,'confirmed');
 assert.equal(summary.devices[0].phase,'run');
 assert.equal(summary.devices[0].capability_source,driver==='legacy'?'discovery':'join');
 assert(!JSON.stringify(summary).includes(id));
 assert.equal(applied.apply_slots.radio1_wlan2.ssid,'Guest');
 // Run the LuCI projection through the real CLI, rpcd helper and
 // controller. No extra AP datagrams, even for an edited credential.
 {
  const batch=new Function('baseclass',fs.readFileSync(
   'luci-app-pipit/htdocs/luci-static/resources/pipit/batch.js','utf8'))({extend:x=>x});
  const state=await call('status'), previous=received.length;
  const sections=rows.map(({type,...r},i)=>({...r,'.type':type,'.name':i?'cfg'+i:'main'}));
  const proposed=structuredClone(sections);
  proposed[1].key='edited-test-marker';
  proposed[1].vlan='29';
  const draft=batch.project({aps:[id]},proposed,sections,[]), value=JSON.stringify(draft);
  assert(!value.includes(proposed[1].key) && !value.includes(wlan.key));
  const helper=dir+'/pipit';
  fs.symlinkSync(fs.realpathSync(exe.at(-1)),helper);
  function check(args,input,expected=0) {
   const r=cp.spawnSync(args[0],args.slice(1),{
    input,env:{...process.env,PIPIT_SOCKET:sock},encoding:'utf8',timeout:9000});
   assert.equal(r.status,expected);
   for(const secret of [wlan.key,proposed[1].key])
    assert(!r.stdout.includes(secret) && !r.stderr.includes(secret));
   return r.stdout && JSON.parse(r.stdout);
  }
  const cmd=[...exe,'ctl','batch_review'], rpc=[...exe.slice(0,-1),helper,'call'];
  const observation=check([...exe,'ctl','activity',id]);
  const viaRpc=check([...rpc,'activity'],JSON.stringify({identity:id,ubus_rpc_session:'excluded'}));
  for (const p of [observation,viaRpc]) {
   assert.equal(p.instance,state.instance);
   assert.equal(p.identity,id);
   assert.equal(p.now,'connected');
   assert.equal(p.hours.length,336);
   assert(!JSON.stringify(p).includes('excluded'));
   assert.equal(require('../tools/lab').activityPage(Buffer.from(JSON.stringify(p))).status,'decoded');
  }
  if(observation.start===viaRpc.start)assert.deepEqual(observation.hours,viaRpc.hours);
  assert(!state.devices.some(d=>'activity' in d || 'hours' in d));
  assert(check([...rpc,'activity'],JSON.stringify({identity:id,action:'forget'})).error);
  assert(check([...rpc,'action'],JSON.stringify({identity:id,action:'activity'})).error);
  assert.equal(received.length,previous);
  const result=check(cmd,value);
  assert.deepEqual(check([...rpc,'batch_review'],JSON.stringify({value})),result);
  assert(check([...rpc,'action'],JSON.stringify({action:'batch_review',value})).error);
  assert(check(cmd,JSON.stringify({...draft,rows:proposed}),1).error);
  assert(check(cmd,'{"rows":[],"rows":[]}',1).error);
  check(cmd,' '.repeat(14337),1);
  fs.unlinkSync(helper);
  const scope=batch.inspect(state,draft.selection,result);
  assert.equal(scope.length,1);
  assert(scope[0].selected);
  const edit=scope[0].detail.items.find(item=>item.slot==='radio1_wlan1');
  assert.equal(edit.current.vlan,19);
  assert.equal(edit.after.vlan,29);
  assert(edit.credential_changed);
  assert.equal(received.length,previous);
  assert.equal((await device()).apply_status,'confirmed');
 }
 const feed=await watch();
 const initial=await feed.next();
 assert.equal(initial.type,'snapshot');
 assert.deepEqual(initial.associations,[]);
 const trace=[initial];
 let cursor=initial.sequence;
 async function expectEvent(type){
  const change=await feed.next();
  assert.equal(change.type,type);
  assert.equal(change.instance,initial.instance);
  assert.equal(change.sequence,++cursor);
  trace.push(change);
  return change;
 }
 // Subscribers are bounded. A full subscriber list must leave status usable.
 const idle=[];
 for(let i=0;i<3;i++){
  const peer=await watch();idle.push(peer);
  assert.equal((await peer.next()).type,'snapshot');
  peer.socket.pause();
 }
 const overflow=await watch();
 assert.match((await overflow.next()).error,/limit/);
 assert.equal((await call('associations')).sequence,cursor);
 idle.forEach(p=>p.socket.destroy());
 let sequence=10;
 // Upgrade an existing 2.4 GHz definition and then narrow it again.
 // The unchanged slot must never receive a delete or rekey.
 const dualRows=rows.map(row=>row===rows[1]?paired:row);
 if(driver==='modern'){
  for(const adding of [true,false]){
   config(adding?dualRows:rows);server.kill('SIGHUP');
   const change=await take();
   assert.equal(change.readUInt16BE(16),adding?1024:1027);
   assert.equal(change[20],2);assert.equal(change[21],3);
   if(adding){
    const offset=24+change.readUInt16BE(18);
    assert.equal(change.readUInt16BE(offset+12),19);
    assert.equal(change[offset+17],1);
    assert(change.includes(Buffer.from(wlan.key)));
   }
   const ok=Buffer.from('00104300000000000033dd0200000b000021000400000000','hex');
   ok[12]=change[12];tls.stdin.write(ok);
   const wireless=await take();assert.equal(wireless.readUInt16BE(26),118);
   const done=Buffer.from('00104300000000000000000800000b000021000400000000','hex');
   done[12]=wireless[12];
   if(adding)done[23]=3;
   tls.stdin.write(done);await delay(150);
   if(adding){
    const partial=await device();
    assert.deepEqual(partial.provision_failure,{step:'wireless',code:3,completed:1,skipped:0});
    assert.equal(partial.configured,false);
    assert.equal(partial.apply_slots.radio2_wlan3.state,'confirmed');
    assert.deepEqual((await call('status')).roaming_preflight,
     {state:'unknown',groups:[],issues:[{device:0,reason:'failed'}]});
    assert((await call('reapply')).ok);
    await ackConfig();await delay(150);
    assert.equal((await device()).provision_failure,undefined);
   }
   const view=await device();
   assert.equal(view.provision_status,'confirmed');
   assert.deepEqual(view.networks.filter(n=>n.ssid==='Lab').map(n=>n.slot),
    adding?['radio1_wlan1','radio2_wlan3']:['radio1_wlan1']);
   assert(!JSON.stringify(view).includes(wlan.key));
   // Both radios belong to this AP. Removing the second band leaves the
   // earlier confirmed assignments eligible even outside the last batch.
   const single=(await call('status')).roaming_preflight;
   single.issues.sort((a,b)=>a.slot.localeCompare(b.slot));
   assert.deepEqual(single,{state:'need_peer',groups:[],
    issues:view.networks.map(n=>({device:0,slot:n.slot,reason:'no_peer'}))});
   if(adding){
    const high='0203020000000003',low='0101020000000003';
    await stationEvent(2,high+'ffffffd000000000');
    const joined=await expectEvent('join');
    assert.equal(joined.slot,'radio2_wlan3');
    await stationEvent(2,low+'ffffffcc00000000');
    const moved=await expectEvent('move');
    assert.equal(moved.previous_generation,joined.generation);
    assert.equal(moved.previous_slot,joined.slot);
    assert.equal(moved.ssid,'Lab');
    const mobile=(await device()).stations[0];
    assert.equal(mobile.movement.count,1);
    assert.equal(mobile.alternative_slot,joined.slot);
    assert.equal((await call('status')).roaming_preflight.state,'need_peer');
    const redacted=require('../tools/lab').observer()(await call('status'));
    assert.equal(redacted.devices[0].stations[0].moves,1);
    assert(!JSON.stringify(redacted).includes(joined.mac));
    await stationEvent(3,high);
    await stationEvent(2,low+'ffffffaa00000000');
    assert.equal((await expectEvent('refresh')).previous_generation,moved.generation);
    assert.equal((await device()).stations[0].alternative_slot,undefined);
   } else {
    assert.equal((await expectEvent('leave')).reason,'invalidated');
   }
  }
  // A discovery flag alone or a join without 160 MHz must never enable it.
  const wideRows=[...rows,{...rf,ap:id,width:160}];
  config(wideRows);server.kill('SIGHUP');await delay(400);
  assert.equal((await call('status')).config_reload.result,'failed');
  assert.equal((await device()).configured,true);
  assert.deepEqual((await call('status')).roaming_preflight.issues,[{device:0,reason:'reload_failed'}]);
  const unknown=report(2,0,false,true);
  const flag=unknown.lastIndexOf(Buffer.from([9,1,1,10,1,1]));
  assert(flag>0);unknown[flag+2]=255;
  for(const caps of [report(4,0,false,true),unknown]){
   const msg=Buffer.concat([Buffer.from('00104300000000000000000307000300','hex'),caps]);
   msg.writeUInt16BE(msg.length-13,13);
   tls.stdin.write(msg);
   assert.equal((await take())[11],4);
   assert.equal((await device()).capabilities.source,caps===unknown?'discovery':'join');
   assert.equal((await device()).roaming_join,undefined);
   config(wideRows);server.kill('SIGHUP');await delay(350);
   assert.equal((await call('status')).config_reload.result,'failed');
   assert.equal(pos,received.length);
  }
  const joined=Buffer.concat([Buffer.from('00104300000000000000000308000300','hex'),report(2,0,false,true)]);
  joined.writeUInt16BE(joined.length-13,13);tls.stdin.write(joined);
  assert.equal((await take())[11],4);
  for(const [data,width] of [[wideRows,'5'],[rows,'3']]){
   config(data);server.kill('SIGHUP');
   const change=await take();
   assert.equal(change.readUInt16BE(26),118);
   const raw=cp.execFileSync('xz',['--format=lzma','-dc'],{input:change.subarray(58)});
   assert.equal(JSON.parse(raw.subarray(118)).radio_entry[1].radio_entry_2.bandwidth,width);
   const ok=Buffer.from('00104300000000000000000800000b000021000400000000','hex');
   ok[12]=change[12];tls.stdin.write(ok);await delay(150);
   assert.equal((await device()).provision_status,'confirmed');
  }
 } else {
  config(dualRows);server.kill('SIGHUP');await delay(450);
  assert.equal((await call('status')).config_reload.result,'failed');
  assert.equal((await device()).networks.length,2);
  config(rows);
 }
 // Radio RSSI lists are outer 51, not vendor 51. Two confirmed WLANs
 // share radio 1 here, so even a matching client has no slot hint.
 const radioList=async (body,extra='',seq=sequence++)=>{
  const field=hex=>discoveryElement(51,Buffer.from(hex,'hex'));
  const frame=Buffer.concat([Buffer.from('00104300000000000000000900000000','hex'),
   field(body),...(extra?[field(extra)]:[])]);
  frame.writeUInt16BE(frame.length-13,13);
  frame[12]=seq;
  tls.stdin.write(frame);
  const reply=await take();
  assert.equal(reply[11],10);
  assert.equal(reply[12],seq);
  assert.equal(reply.length,24); // Generic event ACK only
 };
 if(driver==='legacy'){
  const sample='01000000010200000000f9ca',empty='0100000000';
  const before=await device(), seq=sequence++;
  assert.equal(before.networks.length,2);
  await radioList(sample,'',seq);
  await radioList(sample,'',seq);
  const [seen]=(await device()).stations;
  assert.deepEqual([seen.evidence,seen.element,seen.reported_radio,seen.rssi,seen.slot,
   seen.slot_hint,seen.ssid,seen.vlan,seen.generation,seen.mapped],
   ['sample',51,1,-54,'',undefined,'',null,0,false]);
  assert.equal((await recent('client.sample')).filter(e=>e.client===seen.mac).length,1);
  const bad=[sample+'00',sample.slice(0,-2),'01ffffffff',empty+sample,
   '01000000020200000000f9ca0200000000f9cb','0100000001010000000001ca',
   '0100000001000000000000ca','01000000010200000000f900'];
  for(const body of bad)await radioList(body);
  await radioList(empty,sample);
  await radioList(empty,'01');
  await radioList('0200000000');
  const unchanged=await device();
  assert.equal(unchanged.rejected,before.rejected+bad.length+2);
  assert.equal(unchanged.stations.length,1);
  assert.equal(unchanged.stations[0].rssi,-54);
  assert.equal((await call('associations')).associations.length,0);
  await radioList(empty);
  assert.equal((await device()).stations.length,0);
  assert.equal((await recent('client.signal_end'))[0].client,seen.mac);
  assert(!(await recent('client.departure')).some(e=>e.client===seen.mac));
 }
 tls.stdin.write(Buffer.from('001043000000000000000009070021000025001a123456780002000200100101020000000003ffffffb000000000','hex'));
 const firstJoin=await take();
 assert.equal(firstJoin.toString('hex'),'00104300000000000000000a0700290000210004000000000025001a1234567800040004001001010200000000030000000000000000');
 assert.equal((await call('status')).devices[0].stations[0].ssid,'Lab');
 const station=(await call('status')).devices[0].stations[0];
 const live=await expectEvent('join');
 assert.equal(live.generation,station.generation);
 if(driver==='legacy'){
  await radioList('0100000001020000000003d0');
  await radioList('0100000000');
  const [bound]=(await device()).stations;
  assert.deepEqual([bound.mapped,bound.generation,bound.rssi,bound.slot],
   [true,live.generation,station.rssi,station.slot]);
 }
 // A different message type ending in 18 cannot reset this live AP.
 tls.stdin.write(Buffer.from('00104300000000000100001205000300','hex'));
 udp.send(staleHello,5246,host);
 await delay(120);
 const preserved=(await call('associations')).associations;
 assert.equal(preserved.length,1);
 assert.equal(preserved[0].generation,live.generation);
 assert.equal(preserved[0].session,live.session);
 const resumed=await watch();
 const snapshot=await resumed.next();
 assert.equal(snapshot.sequence,cursor);
 assert.equal(snapshot.associations[0].generation,live.generation);
 resumed.socket.destroy();
 assert(station.weak && station.since && station.vlan===19);
 const weakSignal=(await recent('signal.weak')).find(e=>e.client===station.mac);
 assert.deepEqual([weakSignal.severity,weakSignal.rssi,weakSignal.ap,weakSignal.slot],
  ['warning',-80,id,'radio1_wlan1']);
 await failedWrites([['client_name','Draft',station.mac]]);
 // Trigger ENOSPC at flush instead of open without consuming disk space.
 if(process.platform==='linux' && fs.existsSync('/dev/full')){
  const before=readState();
  fs.symlinkSync('/dev/full',state+'.new');
  assert.match((await call('assign','')).error,/Cannot persist/);
  assert.equal(fs.existsSync(state+'.new'),false);
  assert.equal(readState(),before);
  assert.deepEqual((await device()).profiles,['default','guest']);
  assert.equal((await call('associations')).associations[0].generation,live.generation);
 }
 assert((await call('client_name','Desk',station.mac)).ok);
 const named=await events();
 assert.equal(named.events[0].code,'client.name');
 for(const value of ['Desk',wlan.ssid,'Guest',wlan.key])
  assert(!JSON.stringify(named).includes(value));
 fs.mkdirSync(state+'.new');
 try {
  assert((await call('client_name','Desk',station.mac)).ok);
 } finally {fs.rmdirSync(state+'.new');}
 await failedWrites([['client_name','',station.mac],['client_name','Draft',station.mac],
  ['assign',''],['rename','Draft'],['default_led','on'],['driver','probe'],['forget',id],
  ...(driver==='modern'?[['country','HK']]:[])]);
 await delay(120);
 assert.equal(pos,received.length,'failed edits must not send AP commands');
 const beforeGroup=await device(), savedConfig=fs.readFileSync(file,'utf8');
 const guestGroup=(await call('group_create','guest','')).group;
 assert((await call('group_move',guestGroup)).ok);
 assert.equal((await device()).ap_group,guestGroup);
 assert((await call('group_rename','East',guestGroup)).ok);
 await failedWrites([['group_delete','East',guestGroup]]);
 assert((await call('group_delete','East',guestGroup)).ok);
 assert.equal((await device()).ap_group,'default');
 assert((await call('group_move',localGroup)).ok);
 assert((await call('group_move','default')).ok);
 assert((await call('group_delete','楼上',localGroup)).ok);
 assert.deepEqual((await call('status')).ap_groups,[]);
 const afterGroup=await device();
 for(const key of ['status','connected','driver','session','profiles','networks','radios','apply_slots','name','country'])
   assert.deepEqual(afterGroup[key],beforeGroup[key],key);
 assert.equal((await call('associations')).associations[0].generation,live.generation);
 assert.equal(fs.readFileSync(file,'utf8'),savedConfig);
 await delay(120);
 assert.equal(pos,received.length,'AP group edits must not send AP commands');
 assert.equal(JSON.parse(readState()).aliases[station.mac],'Desk');
 function eventFrame(type,hex,seq){
  const v=Buffer.from(hex,'hex');
  const h=Buffer.from('001043000000000000000009080000000025000012345678000000000000','hex');
  h.writeUInt16BE(17+v.length,13);
  h.writeUInt16BE(10+v.length,18);
  h.writeUInt16BE(type,24);
  h.writeUInt16BE(type,26);
  h.writeUInt16BE(v.length,28);
  h[12]=seq;
  return Buffer.concat([h,v]);
 }
 // AP event writers use a zero reserved word before the nested subtype.
 function neighborFrame(type,body,seq){
  const frame=eventFrame(type,body,seq);
  frame.writeUInt16BE(0,24);
  return frame;
 }
 async function neighborReports(){
  const before=await call('associations'), prior=await device(), saved=readState();
  // The first row matches the relocated Guest slot. The second client
  // is confirmed on slot 1, and the last has never associated.
  const trigger='0128a200000003'+'02000000000302b40202'+
    '0200000000f11e4006'+'0200000000f2ff0095'+'02000000000402c30100'+'0200000000f302d30100';
  const rrm='01050002'+'0200000000f18002'+'0102bf'+'f0ffa1'+'0200000000f20b00';
  const echo=neighborFrame(93,rrm,201);
  echo[11]=13;
  tls.stdin.write(echo);
  assert.equal((await take())[11],14);
  async function send(frame){
   tls.stdin.write(frame);
   const response=await take();
   assert.equal(response.length,24);
   assert.equal(response.readUInt32BE(8),10);
   assert.equal(response[12],frame[12]);
   assert.equal(response.readUInt16BE(16),33);
   assert.equal(response.readUInt32BE(20),0);
  }
  // Other wrappers and a controller result in the wrong direction are
  // inventory only. No such report can establish a decision or a client.
  await send(eventFrame(88,trigger,202));
  const result='00010000000100000001'+'0200000000f1'+'020000000003'+
    '01'+'00'.repeat(15)+'01'+'0002010200000000f224';
  await send(neighborFrame(89,result,203));
  assert.equal((await device()).neighbor_reports,undefined);
  const combined=Buffer.concat([neighborFrame(88,trigger,204),neighborFrame(93,rrm,204).subarray(16)]);
  combined.writeUInt16BE(combined.length-13,13);
  await send(combined);
  const rows=[
    {element:88,radio:1,load_pct:40,noise_floor:-94,station_rows:3,with_neighbors:1,
     source_match:driver==='probe'?0:1,source_elsewhere:driver==='probe'?0:1,
     source_unknown:driver==='probe'?3:1,observations:2,rssi_min:-76,rssi_max:-45},
    {element:93,radio:1,neighbor_type:5,neighbor_rows:2,with_samples:1,samples:2,
     rssi_min:-95,rssi_max:-65}
  ];
  const check=(d,expected)=>{
   assert(d.neighbor_reports.every(r=>Number.isInteger(r.age) && r.age>=0 && r.age<120));
   assert.deepEqual(d.neighbor_reports.map(({age,...r})=>r),expected);
  };
  const status=await call('status');
  check(status.devices[0],rows);
  assert.deepEqual(require('../tools/lab').observer()(status).devices[0].neighborReports,
    status.devices[0].neighbor_reports);
  await send(neighborFrame(88,trigger+'00',205));
  await send(neighborFrame(93,rrm.slice(0,-2),206));
  check(await device(),rows);
  // A complete empty trigger replaces only that radio's trigger. An old
  // exact retry must not resurrect the earlier nonempty sample.
  await send(neighborFrame(88,'01ffa200000000',207));
  await send(combined);
  const after=await device();
  check(after,[rows[1],{element:88,radio:1,load_pct:null,noise_floor:-94,station_rows:0,
   source_match:0,source_elsewhere:0,source_unknown:0,
   with_neighbors:0,observations:0,rssi_min:null,rssi_max:null}]);
  assert.equal(after.rejected,prior.rejected+2);
  assert.equal(after.duplicates,prior.duplicates+1);
  assert.equal(after.vendor_elements[88],4);
  assert.equal(after.vendor_elements[93],3);
  assert.equal(after.vendor_elements[89],1);
  assert.equal(after.apply_status,prior.apply_status);
  assert.equal(after.remaining,prior.remaining);
  const clients=d=>d.stations.filter(r=>r.evidence!=='left')
   .map(r=>[r.mac,r.slot,r.generation,r.evidence,r.mapped,r.rssi]);
  assert.deepEqual(clients(after),clients(prior));
  const ownership=await call('associations');
  assert.equal(ownership.sequence,before.sequence);
  assert.deepEqual(ownership.associations.map(r=>r.generation),before.associations.map(r=>r.generation));
  assert.equal(readState(),saved);
 }
 async function stationEvent(type,hex){
  tls.stdin.write(eventFrame(type,hex,sequence++));
  return take();
 }
 if(process.env.PIPIT_TEST_POLL==='1' && driver==='modern'){
  // Keep one real binding, then supply 128 measured stations in small DTLS records.
  for(let batch=0;batch<8;batch++){
   const rows=Buffer.alloc(4+16*38);
   rows.writeUInt32BE(16);
   for(let j=0;j<16;j++){
    const offset=4+j*38;
    Buffer.from('02010000000001010202cf0201b00000000400050903','hex').copy(rows,offset);
    rows.writeUInt16BE(1+16*batch+j,offset+4);
    [1234,5678,11,22].forEach((v,i)=>rows.writeUInt32BE(v,offset+22+i*4));
   }
   assert.equal((await stationEvent(82,rows.toString('hex')))[11],10);
  }
  let seq=120;
  for(const readers of [0,4]){
   const times=[],finishes=[];
   for(let round=0;round<6;round++){
    const sockets=Array.from({length:readers},()=>net.connect(sock));
    await Promise.all(sockets.map(s=>once(s,'connect')));
    await delay(20);
    const sent=[],returned=[];
    const record=packet=>{if(packet[0]===1)returned.push(performance.now());};
    udp.on('message',record);
    const start=performance.now();
    const results=Promise.all(sockets.map(async s=>{
     let data='';
     s.setEncoding('utf8');
     s.on('data',chunk=>data+=chunk);
     s.write('{"method":"status"}\n');
     await once(s,'end');
     finishes.push(performance.now()-start);
     return data;
    }));
    const firstSeq=seq;
    for(let i=0;i<8;i++){
     await delay(8);
     const echo=Buffer.from('00104300000000000000000d00000300','hex');
     echo[12]=seq++;
     const outbound=once(proxy,'message');
     tls.stdin.write(echo);
     await outbound;
     sent.push(performance.now());
    }
    for(let i=0;i<8;i++){
     const reply=await take();
     assert.equal(reply[11],14);
     assert.equal(reply[12],firstSeq+i);
    }
    udp.off('message',record);
    assert.equal(returned.length,sent.length);
    returned.forEach((time,i)=>times.push(time-sent[i]));
    for(const text of await results){
     const ap=JSON.parse(text).devices[0];
     assert.equal(ap.session,current.session);
     assert.equal(ap.stations.filter(s=>s.metrics?.rate_mbps===432).length,128);
    }
    assert.equal((await call('associations')).associations[0].generation,live.generation);
   }
   const stats=values=>{
    values.sort((a,b)=>a-b);
    return [.5,.95,1].map(p=>values[Math.ceil(values.length*p)-1].toFixed(1)).join('/');
   };
   console.log(readers,'readers, 48 echoes, median/p95/max ms',stats(times),
    'status ms',readers?stats(finishes):'none');
  }
  feed.socket.destroy();
  await stop();
  return;
 }
 const lab='0101020000000003', guest='0102020000000003';
 // The guest profile requests slot 1 but is relocated to slot 2.
 // A controller-only policy change must neither rekey nor revoke a binding.
 const restricted=rows.map(row=>row.profile==='guest'?{...row,allow_mac:[id]}:row);
 config(restricted);server.kill('SIGHUP');await delay(350);
 const rejectedGuest=await stationEvent(2,guest+'000000022000');
 assert.equal(rejectedGuest.readUInt32BE(46),37);
 const declinedGuest=(await recent('admission.refused'))[0];
 assert.deepEqual([declinedGuest.ap,declinedGuest.client,declinedGuest.slot,declinedGuest.reason],
  [id,station.mac,'radio1_wlan2','wlan_list']);
 assert.equal((await call('associations')).associations[0].generation,live.generation);
 // Refuse only new single-link associations. Reload rechecks cached decisions.
 const denied='01010200000000aa';
 const deniedFrame=eventFrame(2,denied+'000000022000',sequence++);
 config([{...main,deny_mac:['02:00:00:00:00:AA']},...rows.slice(1)]);
 server.kill('SIGHUP');await delay(350);
 tls.stdin.write(deniedFrame);
 const refusal=await take();
 assert.equal(refusal.subarray(38).toString('hex'),denied+'0000002500000000');
 const firstRefusal=await events();
 assert.equal(firstRefusal.events[0].reason,'controller_list');
 tls.stdin.write(deniedFrame);assert.deepEqual(await take(),refusal);
 assert.deepEqual(await events(),firstRefusal);
 const refusedExt=await stationEvent(138,denied+'ffffffcc0100000006000000022000');
 assert.equal(refusedExt.subarray(38).toString('hex'),denied+'000000250100000000');
 assert.equal((await device()).declined_requests,3);
 assert.equal((await call('associations')).sequence,cursor);
 assert.equal((await device()).stations.length,1);
 assert.equal((await call('associations')).associations.length,1);
 const target='02:00:00:00:00:aa';
 config([{...main,allow_mac:id},...rows.slice(1)]);
 server.kill('SIGHUP');await delay(350);
 assert.equal((await call('status')).allowlist_active,true);
 tls.stdin.write(deniedFrame);assert.deepEqual(await take(),refusal);
 assert((await call('block_client','86401',target)).error);
 assert((await call('block_client','30',id.replace(/^02/,'01'))).error);
 assert((await call('block_client','300',target)).ok);
 config([{...main,allow_mac:[id,target]},...rows.slice(1)]);
 server.kill('SIGHUP');await delay(350);
 const blocks=(await call('status')).temporary_blocks;
 assert.equal(blocks.length,1);
 assert.equal(blocks[0].mac,target);
 assert(blocks[0].seconds>0 && blocks[0].seconds<=300);
 tls.stdin.write(deniedFrame);assert.deepEqual(await take(),refusal);
 assert((await call('block_client','0',target)).ok);
 assert.deepEqual((await call('status')).temporary_blocks,[]);
 assert((await call('block_client','2',target)).ok);
 tls.stdin.write(deniedFrame);assert.deepEqual(await take(),refusal);
 await delay(2100);
 tls.stdin.write(deniedFrame);
 assert.equal((await take()).readUInt32BE(46),0);
 const accepted=await expectEvent('join');
 await stationEvent(3,denied);
 const departure=await expectEvent('leave');
 assert.deepEqual((await call('status')).temporary_blocks,[]);
 config(rows);server.kill('SIGHUP');await delay(350);
 assert.equal((await call('status')).allowlist_active,false);
 assert.equal(departure.reason,'departure');
 assert.equal(departure.generation,accepted.generation);
 const targetHistory=async()=>(await events()).events.filter(e=>e.client===target);
 const decisions=(await targetHistory()).filter(e=>e.category==='admission');
 assert.deepEqual(decisions.map(e=>e.code),['admission.allowed','admission.refused','admission.refused']);
 assert.deepEqual((await targetHistory()).filter(e=>e.code==='client.departure').map(e=>e.reason),['departure']);
 assert.deepEqual(require('../tools/lab').movements(trace.map(e=>JSON.stringify(e)).join('\n')),
  {apChanges:0,bandChanges:driver==='modern'?1:0,networkChanges:0,returnsWithin30s:0});
 feed.socket.destroy();
 await delay(1200);
 // Vendor 84. The records have different strides, and WLAN data must
 // never create an association or disclose a BSSID.
 const sample=Buffer.alloc(42+2*32+28);
 const priorStats=(await events()).newest;
 sample.set([2,1,4]); sample.writeUInt32BE(13,14); sample.writeUInt32BE(7,30);
 sample.set([1,11],42); sample.set([45,3,1],51);
 sample.writeUInt32BE(12345,54);
 sample.set([2,149],74); sample[83]=255; sample.writeUInt32BE(67890,90);
 sample.set([2,3,2,3,4,5,6,7,1,0,4,2],106); sample.writeUInt32BE(77,118);
 const beforeStats=await device();
 await stationEvent(84,sample.toString('hex'));
 const statsAP=await device(), snap=statsAP.statistics;
 assert.deepEqual(statsAP.rate_history.at(-1).slice(1),[12345,67890]);
 assert(statsAP.reconciliation.length>0);
 assert(statsAP.reconciliation.every(row=>row.reported_clients===undefined));
 assert(!JSON.stringify(statsAP.reconciliation).includes(wlan.key));
 if(driver==='modern'){
  assert.deepEqual(statsAP.radios.map(r=>[r.reported_channel,r.channel_match]),[[11,true],[149,false]]);
  const amb=Buffer.from(sample);amb[75]=6;
  await stationEvent(84,amb.toString('hex'));
  assert((await device()).radios.every(r=>r.channel_match===undefined));
  await stationEvent(84,sample.toString('hex'));
 } else assert(statsAP.radios.every(r=>r.channel_match===undefined));
 assert(snap.age>=0 && snap.age<120);
 assert.equal(snap.associated,13);assert.equal(snap.dhcp_failed,7);
 assert.deepEqual(snap.radios[0],{radio:1,channel:11,load_pct:45,retry_pct:3,loss_pct:1,up_kbps:12345,down_kbps:0});
 assert.equal(snap.radios[1].load_pct,null);assert.equal(snap.radios[1].down_kbps,67890);
 assert.deepEqual(snap.wlans,[{radio:2,wlan:3,clients:256,retry_pct:4,loss_pct:2,up_kbps:77,down_kbps:0}]);
 assert.equal(statsAP.stations.length,beforeStats.stations.length);
 const dup=Buffer.from(sample);dup[74]=1;
 for(const invalid of [dup,sample.subarray(0,-1),Buffer.concat([sample,Buffer.alloc(1)])])
  await stationEvent(84,invalid.toString('hex'));
 const afterStats=await device();
 assert.equal(afterStats.rejected,statsAP.rejected+3);
 assert.deepEqual(afterStats.statistics.radios,snap.radios);
 const matched=Buffer.from(sample);
 matched.set([1,1],106);
 matched.writeUInt16BE(0,114);
 await stationEvent(84,matched.toString('hex'));
 const matchedAP=await device();
 assert.equal((await events()).newest,priorStats,'invented events from counters');
 assert.equal(matchedAP.reconciliation.find(r=>r.slot==='radio1_wlan1').reported_clients,0);
 assert.equal(matchedAP.reconciliation.find(r=>r.slot==='radio1_wlan2').reported_clients,undefined);
 assert.equal(new Set(matchedAP.rate_history.map(p=>Math.floor(p[0]/60))).size,matchedAP.rate_history.length);
 const moved=await stationEvent(2,guest+'000000022000');
 assert.equal(moved.subarray(38).toString('hex'),guest+'00000000000000022000');
 assert.equal((await call('status')).devices[0].stations[0].ssid,'Guest');
 const back=await stationEvent(2,lab+'ffffffb0000000042000ab00');
 assert.equal(back.subarray(38).toString('hex'),lab+'00000000000000042000ab00');
 await stationEvent(3,guest);
 await delay(1200);
 assert.equal((await call('status')).devices[0].stations[0].ssid,'Lab');
 await stationEvent(82,'000000010200000000030102'+'00'.repeat(30));
 for(const invalid of ['0000000220','0000000400000000'])
  assert.equal((await stationEvent(2,guest+invalid)).length,24);
 assert.equal((await call('status')).devices[0].stations[0].ssid,'Lab');
 // Authentication is a separate exchange. Returning the AP data must
 // not create a new association record.
 const auth=await stationEvent(1,'010102000000000500000002abcd');
 assert.equal(auth.readUInt16BE(34),19);
 assert.equal(auth.subarray(38).toString('hex'),'01010200000000050000000000000002abcd');
 assert.equal((await call('associations')).associations.length,1);
 // Backfill type 0 becomes result type 1 in a single-link 138/139 exchange.
 // Type 138/1 is an MLD request, never single-link backfill.
 const peerA='0102020000000011ffffffcc',peerB='0203020000000012ffffffc1';
 const mldFrame=guest+'ffffffcc01000000230001001f02000000001002'+peerA+peerB;
 const ext=guest+'ffffffcc0100000006000000022000';
 const extended=await stationEvent(138,ext);
 assert.equal(extended.readUInt16BE(34),139);
 assert.equal(extended.subarray(38).toString('hex'),guest+'000000000100000006000100022000');
 const binding=(await call('associations')).associations[0];
 assert.equal(binding.ssid,'Guest');
 assert.equal(binding.slot,'radio1_wlan2');
 assert.equal(binding.source,'capwap');
 assert(binding.generation>station.generation);
 const signal=(await call('status')).devices[0].stations[0];
 assert.equal(signal.rssi,-52);
 assert(Number.isInteger(signal.signal_age) && signal.signal_age>=0 && signal.signal_age<15);
 assert.equal((await stationEvent(138,guest+'ffffffcc0100000006000100022000')).length,24);
 assert.equal((await stationEvent(138,ext+'00')).length,24);
 const priorRejected=(await device()).rejected;
 assert.equal((await stationEvent(138,mldFrame)).length,24);
 const requests=(await device()).multi_link_requests;
 assert.equal(requests.length,1);
 assert.equal(requests[0].mld,'02:00:00:00:00:10');
 assert.equal(requests[0].reassociated,true);
 assert.deepEqual(requests[0].links,[
  {radio:1,wlan:2,peer:'02:00:00:00:00:11',rssi:-52},
  {radio:2,wlan:3,peer:'02:00:00:00:00:12',rssi:-63}
 ]);
 for(const bad of [mldFrame.slice(0,-2),mldFrame.replace('001002'+peerA,'001003'+peerA),
     mldFrame.replace(peerB,'01'+peerB.slice(2)),mldFrame.replace('0012ffffff','0011ffffff'),
     mldFrame.replace('001f02','001f03')])
  assert.equal((await stationEvent(138,bad)).length,24);
 assert.equal((await device()).rejected,priorRejected+5);
 assert.deepEqual((await device()).multi_link_requests[0].links,requests[0].links);
 await stationEvent(138,mldFrame.slice(0,-2)+'c0');
 const updated=await device();
 assert.equal(updated.multi_link_requests.length,1);
 assert.equal(updated.multi_link_requests[0].links[1].rssi,-64);
 assert.equal((await call('associations')).associations[0].generation,binding.generation);
 assert.equal(updated.stations.length,1);
 // Legacy sample 31 and IPv4/IPv6 records, followed by a truncated list.
 await stationEvent(31,'010200000002020000000003020000000004');
 const ipList='0000000302000000000301c000020102000000000401c00002020200000000030220010db8000000000000000000000001';
 await stationEvent(77,ipList);
 await stationEvent(77,ipList.replace('c0000201','c0000209').slice(0,-2));
 const stats=Buffer.alloc(38);
 Buffer.from('02000000000301020202cf0201b00000000400050903','hex').copy(stats);
 [1234,5678,11,22].forEach((v,i)=>stats.writeUInt32BE(v,22+i*4));
 await stationEvent(82,'00000001'+stats.toString('hex'));
 const observed=(await call('status')).devices[0].stations;
 assert.equal(observed[0].metrics.rate_mbps,432);
 assert.equal(observed[0].metrics.up_kbps,1234);
 assert.equal(observed[0].metrics.down_kbps,5678);
 assert.equal(observed[0].metrics.retry_pct,9);
 assert.equal(observed[0].metrics.loss_pct,3);
 assert.equal(observed[0].metrics.down_delta_kb,22);
 assert.equal(observed[0].ip,'192.0.2.1');
 assert.equal(observed[0].ipv6,'2001:db8::1');
 assert.equal(observed[1].ip,'192.0.2.2');
 assert.equal(observed[1].evidence,'sample');
 const observedOnly=async()=>(await events()).events.filter(e=>e.client===observed[1].mac);
 assert.deepEqual((await observedOnly()).map(e=>e.code),['client.sample']);
 assert.equal((await call('associations')).associations.length,1);
 // Replay of a previous join after moving must not steal the binding.
 const replay=eventFrame(138,ext,59);
 tls.stdin.write(replay);const previous=await take();
 await stationEvent(2,lab+'000000020000');
 tls.stdin.write(replay);
 assert.deepEqual(await take(),previous);
 assert.equal((await call('associations')).associations[0].ssid,'Lab');
 // Recheck extended single-link policy without treating retransmission as a move.
 const ownerBeforeBlock=(await call('associations')).associations[0];
 assert((await call('block_client','30',ownerBeforeBlock.mac)).ok);
 tls.stdin.write(replay);
 assert.equal((await take()).readUInt32BE(46),37);
 assert((await call('block_client','0',ownerBeforeBlock.mac)).ok);
 tls.stdin.write(replay);
 assert.deepEqual(await take(),previous);
 const ownerAfterBlock=(await call('associations')).associations[0];
 assert.equal(ownerAfterBlock.generation,ownerBeforeBlock.generation);
 assert.equal(ownerAfterBlock.slot,ownerBeforeBlock.slot);
 // Separate CAPWAP elements in one request. Reassemble last fragment first.
 const combined=Buffer.concat([eventFrame(2,guest+'000000020000',60),
    eventFrame(2,'0101020000000004000000022000',61).subarray(16)]);
 combined.writeUInt16BE(combined.length-13,13);
 function fragment(offset,final,data){
  const header=Buffer.from(combined.subarray(0,8));
  header[3]=final?192:128;
  header.writeUInt16BE(321,4);
  header.writeUInt16BE(offset,6);
  return Buffer.concat([header,data]);
 }
 // A different fourth header byte must discard the entire partial report.
 // If accepted, its reply (62) would precede the valid retry (60).
 const mismatched=fragment(0,false,combined.subarray(8,40));
 mismatched[3]|=1;
 mismatched[12]=62;
 tls.stdin.write(mismatched);
 await delay(50);
 tls.stdin.write(fragment(32,true,combined.subarray(40)));
 await delay(50);
 tls.stdin.write(fragment(32,true,combined.subarray(40)));
 await delay(50);
 tls.stdin.write(fragment(0,false,combined.subarray(8,40)));
 const multi=await take();
 assert.equal(multi[12],60);
 assert.equal(multi.readUInt16BE(34),4);
 assert.equal(multi.readUInt16BE(66),4);
 assert.equal((await call('associations')).associations.length,2);
 // Check both live bindings before departure starts the cleanup timer.
 await neighborReports();
 await stationEvent(3,'0101020000000004');
 assert.equal((await call('associations')).associations.length,1);
 assert.deepEqual((await observedOnly()).filter(e=>e.code.startsWith('client.')).map(e=>e.code),
   ['client.departure','client.join','client.sample']);
 const diag=(await call('status')).devices[0];
 assert(diag.vendor_elements[138]>=3);
 assert(diag.duplicates>=1 && diag.rejected>=5);
 // A rejected update must stop the queue and revoke eligibility.
 assert((await call('reapply')).ok);
 const update=await take();
 assert.equal((await device()).statistics,undefined);
 assert.equal((await device()).neighbor_reports,undefined);
 tls.stdin.write(neighborFrame(93,'01050000',208));
 assert.equal((await take())[11],10);
 assert.equal((await device()).neighbor_reports,undefined);
 const reject=Buffer.from(update[11]===1?'00104300000000000033dd0200000b000021000400000003':'00104300000000000000000800000b000021000400000003','hex');
 // A wire value with the same low bits as the local timeout is still a reply.
 const rejectionCode=driver==="modern"?0xfffffffe:3;
 reject.writeUInt32BE(rejectionCode,reject.length-4);
 reject[12]=(update[12]+1)%256;
 tls.stdin.write(reject);await delay(100);
 assert.equal((await call('status')).devices[0].apply_status,'pending');
 reject[12]=update[12];tls.stdin.write(reject);await delay(150);
 const failed=(await call('status')).devices[0];
 assert.equal(failed.apply_status,'failed');
 assert.equal(failed.result_code,rejectionCode);
 assert.equal(failed.provision_status,'failed');
 assert.equal(failed.remaining,0);
 assert.deepEqual(failed.recovery.set,['radio1_wlan1','radio1_wlan2']);
 assert.equal(failed.recovery.ready,true);
 assert.equal(failed.provision_failure.code,rejectionCode);
 assert.equal(failed.provision_failure.completed,0);
 assert(failed.provision_failure.skipped>0);
 assert.equal(failed.provision_failure.step,update[11]===1?'set':'country');
 assert.equal((await call('associations')).associations.length,0);

 // Reload the same desired configuration. The AP rejected the first write,
 // so a delta against the previously accepted settings cannot recover it.
 server.kill('SIGHUP');
 await ackConfig();await delay(150);
 assert.equal((await call('status')).config_reload.result,'accepted');
 assert.equal((await device()).configured,true);
 assert.equal((await device()).provision_status,'confirmed');
 assert.equal((await device()).provision_failure,undefined);
 await stationEvent(2,lab+'000000020000');
 assert.equal((await call('status')).devices[0].stations[0].name,'Desk');
 assert.equal((await call('associations')).associations.length,1);
 // Verify a missing result code never confirms a setting.
 assert((await call('led','on')).ok);
 const command=await take();
 const bare=Buffer.from('00104300000000000000000800000300','hex');
 bare[12]=command[12];tls.stdin.write(bare);await delay(120);
 assert.equal((await call('status')).devices[0].apply_status,'failed');
 assert.equal((await device()).provision_status,'confirmed');
 assert((await call('led','on')).ok);
 const ledAgain=await take();
 const duplicateResult=Buffer.from('0010430000000000000000080000130000210004000000000021000400000000','hex');
 duplicateResult[12]=ledAgain[12];
 tls.stdin.write(duplicateResult);
 await delay(150);
 assert.equal((await device()).apply_status,'failed');
 assert.equal((await device()).result_code,-1);
 // An LED operation must not erase confirmed WLAN mappings.
 assert.equal((await call('associations')).associations.length,1);
 if(process.env.PIPIT_TEST_TIMEOUT==='1') {
  assert((await call('led','on')).ok);
  const sent=await take();
  await delay(21600);
  for(let i=0;i<4;i++)assert.deepEqual(await take(),sent);
  const timeoutState=(await call('status')).devices[0];
  assert.equal(timeoutState.apply_status,'timed_out');
  assert.equal(timeoutState.result_code,-2);
  assert.equal(timeoutState.remaining,0);
 }
 // A closed window deletes the relocated slot. A policy-only edit
 // inside an open window leaves the AP's other WLAN untouched.
 const closed=((new Date().getUTCDay()+1)%7+1)+'@22:00-06:00';
 async function windowChange(schedule,op){
  if(schedule){
   config(rows.map(r=>r.profile==='guest'?{...r,schedule}:r));
   server.kill('SIGHUP');
  }
  const change=await take();
  assert.equal(change.readUInt16BE(16),op);
  assert.equal(change[21],2);
  if(schedule){
   const work=(await device()).reload_work;
   assert(work.current);
   assert.equal(work.steps[0].state,'sent');
   assert(work.steps.slice(1).every(s=>s.state==='queued'));
  }
  const response=Buffer.from('00104300000000000033dd0200000b000021000400000000','hex');
  response[12]=change[12];tls.stdin.write(response);
  if(driver==='modern'){
   const radio=await take();
   assert.equal(radio.readUInt16BE(26),118);
   const reply=Buffer.from('00104300000000000000000800000b000021000400000000','hex');
   reply[12]=radio[12];tls.stdin.write(reply);
  }
  await delay(180);
  assert.equal((await device()).configured,true);
  if(schedule){
   const result=require('../tools/lab').observer()(await call('status')).devices[0].reload_work;
   assert(result.steps.length>0 && result.steps.every(s=>s.state==='acknowledged'));
   assert.deepEqual(result.channels,[]);
  }
 }
 await windowChange(closed,1027);
 assert.deepEqual((await device()).scheduled_off,['radio1_wlan2']);
 assert.equal((await stationEvent(2,guest+'000000022000')).readUInt32BE(46),37);
 const open=new Date().getUTCHours()<12?'1234567@22:00-14:00':'1234567@10:00-02:00';
 if(process.env.PIPIT_TEST_WINDOW==='1'){
  // Wait for the next real UTC boundary without manipulating the host clock.
  const boundary=Math.ceil((Date.now()+5500)/60000)*60000;
  const hhmm=t=>new Date(t).toISOString().slice(11,16);
  const schedule='1234567@'+hhmm(boundary)+'-'+hhmm(boundary+600000);
  config(rows.map(r=>r.profile==='guest'?{...r,schedule}:r));
  server.kill('SIGHUP');
  await delay(500);
  assert.deepEqual((await device()).scheduled_off,['radio1_wlan2']);
  await delay(boundary-Date.now());
  await windowChange(null,1024);
  assert((await call('status')).events.some(e=>e.title==='WLAN schedule changed'));
  console.log(driver,'WLAN clock transition passed');
 }else await windowChange(open,1024);
 assert.deepEqual((await device()).scheduled_off,[]);
 assert.equal((await stationEvent(2,guest+'000000022000')).readUInt32BE(46),0);
 // A durable state write failure must keep the prior config and send no
 // provisioning command. Removing the guest profile would change both.
 fs.mkdirSync(dir+'/native.json.new');
 config(rows.filter(row=>row.profile!=='guest'));
 server.kill('SIGHUP');
 await delay(1450);
 assert.equal((await call('status')).config_reload.result,'failed');
 assert.deepEqual((await device()).profiles,['default','guest']);
 assert.equal((await device()).networks.length,2);
 assert.equal((await device()).provision_status,'confirmed');
 assert.equal(pos,received.length);
 fs.rmdirSync(dir+'/native.json.new');
 // Schedule only this disposable loopback peer. Observe the command on the
 // simulated DTLS session and confirm reload does not send a second command.
 const when=new Date(Date.now()+4000);
 config([{...main,reboot:1,day:when.getUTCDay(),reboot_time:when.toISOString().slice(11,19)},...rows.slice(1)]);
 server.kill('SIGHUP');
 await delay(4600);
 assert.equal((await take())[11],17);
 server.kill('SIGHUP');await delay(1200);
 assert.equal((await call('status')).events.filter(e=>e.title==='Scheduled reboot requested').length,1);
 assert.equal((await call('associations')).associations.length,0);
 assert((await call('assign','')).ok);
 const removal=await take();
 assert.equal(removal.readUInt16BE(16),1027);
 assert.equal(removal[21],2);
 const removalAck=Buffer.from('00104300000000000033dd0200000b000021000400000003','hex');
 removalAck[12]=removal[12];
 // Same sequence and low 24 bits, but a different CAPWAP message type.
 const unrelated=Buffer.from(removalAck);
 unrelated[8]=1;
 unrelated.writeUInt32BE(0,unrelated.length-4);
 const pendingRemoval=readState();
 tls.stdin.write(unrelated);await delay(150);
 assert.equal((await device()).provision_status,'pending','unrelated reply completed deletion');
 assert.equal(readState(),pendingRemoval);
 tls.stdin.write(removalAck);
 await delay(150);
 assert.equal((await device()).apply_status,'failed');
 assert((await device()).recovery.delete.includes('radio1_wlan2'));
 assert.equal((await device()).provision_failure.step,'delete');
 assert.equal((await device()).provision_failure.slot,'radio1_wlan2');
 assert((await call('preview',driver)).commands.some(c=>c.command==='delete_wlan'));
 assert((await call('reapply')).ok);
 let retryRemoval=await take();
 // A full Modern reapply can restore the selected country before WLANs.
 for(let i=0;i<2 && retryRemoval[11]===7;i++){
  assert.equal(driver,'modern');
  assert.equal(retryRemoval.readUInt16BE(16),31);
  const radioAck=Buffer.from('00104300000000000000000800000b000021000400000000','hex');
  radioAck[12]=retryRemoval[12];
  tls.stdin.write(radioAck);
  retryRemoval=await take();
 }
 assert.equal(retryRemoval.readUInt16BE(16),1027);
 assert.equal(retryRemoval[21],2);
 removalAck[12]=retryRemoval[12];removalAck[removalAck.length-1]=0;
 tls.stdin.write(removalAck);
 await ackConfig(false);await delay(150);
 assert(!(await call('preview',driver)).commands.some(c=>c.command==='delete_wlan'));
 // This assignment introduces a new managed slot. It must share the
 // profile commit, and both must survive a crash before the first ACK.
 await failedWrites([['assign','guest']]);
 assert((await call('assign','guest')).ok);
 const guestAdd=await take();
 assert.equal(guestAdd.readUInt16BE(16),1024);
 assert.deepEqual([...guestAdd.subarray(20,22)],[1,2]);
 // Model installation before the ACK is lost. Slot four is unmanaged.
 const installed=new Set([1,4]);
 installed.add(guestAdd[21]);
 const committed=JSON.parse(readState()).devices[id];
 assert.deepEqual(committed.profiles,['default','guest']);
 assert(committed.managed_slots.includes('radio1_wlan2'));
 assert.equal(committed.info.source_ip,undefined);
 // Force an unclean Legacy restart. Modern separately tests the optional
 // rate-history checkpoint on a graceful shutdown.
 if(driver==='legacy'){
  const crashed=once(server,'exit');
  server.kill('SIGKILL');
  assert.equal((await crashed)[1],'SIGKILL');
  server=null;
 }else await stop();
 config([...rows.filter(row=>row.profile!=='guest'),{...wlan,slot:'radio1_wlan3',aps:[other]}]);
 await start();
 assert.equal((await device()).statistics,undefined);
 assert.equal((await device()).multi_link_requests,undefined);
 const restoredAP=await device();
 assert.equal(!!restoredAP.rate_history,driver==='modern');
 assert(restoredAP.reconciliation.some(row=>row.slot==='radio1_wlan2' && !row.desired && !row.result));
 assert.equal(fs.existsSync(dir+'/native.json.history'),driver==='modern');
 if(driver==='modern'){
  const history=fs.readFileSync(dir+'/native.json.history','utf8');
  assert(!history.includes(wlan.key) && !history.includes('Lab'));
  assert.equal(fs.statSync(dir+'/native.json.history').mode&0o077,0);
 }
 const cleanup=await call('preview',driver);
 assert(cleanup.commands.some(c=>c.command==='delete_wlan' && c.slot==='radio1_wlan2'));
 // Repeat recovery with fresh DTLS sessions. A successful deletion ACK
 // cannot advance to the next WLAN if the slot checkpoint failed.
 for(const attempt of ['checkpoint','reject','confirm']){
  tls.kill();
  await once(tls,'close');
  assert.equal((await device()).source_ip,undefined);
  assert.equal((await device()).ethernet_ports.count,null);
  udp.send(staleHello,5246,host);
  await delay(100);
  assert.equal((await device()).dtls,undefined);
  discover(report());await delay(150);
  received=Buffer.alloc(0);pos=0;
  tls=cp.spawn('openssl',[...dtlsClient('1.0',['-quiet']),'-connect','127.0.0.1:'+proxy.address().port]);
  tls.stdin.on('error',()=>{});
  tls.stdout.on('data',b=>received=Buffer.concat([received,b]));
  tls.stdin.write(Buffer.from('00104300000000000000000906000300','hex'));
  assert.equal((await take())[11],10);
  assert.equal((await device()).roaming_join,undefined);
  async function deletion(){
   let next=await take();
   for(let i=0;i<2 && next[11]===7;i++){
    assert.equal(next.readUInt16BE(16),31);
    const reply=Buffer.from('00104300000000000000000800000b000021000400000000','hex');
    reply[12]=next[12];tls.stdin.write(reply);next=await take();
   }
   assert.equal(next.readUInt16BE(16),1027);
   assert.equal(next[21],2);
   assert.equal(next[20],1);
   removalAck[12]=next[12];
  }
  await deletion();
  if(attempt==='checkpoint'){
   assert(installed.delete(2));
   const before=readState();
   fs.mkdirSync(state+'.new');
   try {
    tls.stdin.write(removalAck);
    for(let i=0;i<50 && (await device()).connected;i++)await delay(40);
    assert.equal((await device()).connected,false);
    assert.equal(readState(),before);
    assert.equal(pos,received.length);
    assert.equal((await call('associations')).associations.length,0);
    const events=(await call('status')).events.filter(e=>e.identity===id &&
      e.title==='WLAN deletion acknowledged but not saved');
    assert.equal(events.length,1,'missing delete checkpoint diagnostic');
    assert.equal(events[0].slot,'radio1_wlan2');
    const unsaved=await recent('wlan.delete_unsaved');
    assert.equal(unsaved.length,1);
    assert.deepEqual([unsaved[0].severity,unsaved[0].ap,unsaved[0].slot],
     ['error',id,'radio1_wlan2']);
   } finally {fs.rmdirSync(state+'.new');}
   await stop();await start();
  }else if(attempt==='reject'){
   const before=readState();
   for(let retry=0;retry<2;retry++){
    if(retry){
     assert((await call('reapply')).ok);
     await deletion();
    }
    assert(!installed.has(2));
    const rejected=Buffer.from(removalAck);
    rejected.writeUInt32BE(3,rejected.length-4);
    tls.stdin.write(rejected);
    for(let i=0;i<50 && (await device()).apply_status==='pending';i++)await delay(40);
    const failed=await device();
    assert.equal(failed.provision_status,'failed');
    assert.equal(failed.provision_failure.step,'delete');
    assert.equal(failed.provision_failure.slot,'radio1_wlan2');
    assert.equal(failed.provision_failure.code,3);
    assert(failed.provision_failure.skipped>0);
    assert.deepEqual(failed.recovery.delete,['radio1_wlan2']);
    assert.equal(failed.remaining,0);
    assert.equal((await call('associations')).associations.length,0);
    assert.equal(readState(),before);
    assert.equal(pos,received.length);
   }
   await stop();await start();
  }else{
   assert.deepEqual([...installed],[1,4]);
   tls.stdin.write(removalAck);
   await ackConfig(false,installed);await delay(200);
   assert.deepEqual([...installed],[1,4]);
   assert.equal((await device()).apply_status,'confirmed');
   assert.deepEqual(JSON.parse(readState()).devices[id].managed_slots,['radio1_wlan1']);
  }
 }
 await concurrentPeer();
 assert.deepEqual((await call('associations')).associations.map(b=>b.ap),[id]);
 // After all networks and overrides are gone, a managed Modern AP still
 // needs the controller's default wireless section after a restart.
 await stop();
 const savedState=JSON.parse(fs.readFileSync(dir+'/native.json','utf8'));
 assert.equal(savedState.devices[id].managed_wireless,driver==='modern');
 if(driver==='modern'){
  savedState.devices[id].managed_slots=[];
  const at=Math.floor(Date.now()/1000)-2;
  fs.writeFileSync(dir+'/native.json.history',JSON.stringify([[id,at-3601,5,6],[id,at,7,8],[id,at+600,9,10],
   [id,at-60,1,2],[id,at-120,3,4],[id,at-60,5,6],['02:00:00:00:00:fe',at,8,9]]));
 }
 fs.writeFileSync(dir+'/native.json',JSON.stringify(savedState));
 config([main]);
 await start();
 if(driver==='modern')assert.deepEqual((await device()).rate_history.map(row=>row.slice(1)),[[3,4],[5,6],[7,8]]);
 assert.equal((await device()).awaiting_discovery,true);
 const emptyPlan=await call('preview',driver);
 assert.equal(emptyPlan.commands.some(c=>c.element===118),driver==='modern');
 assert(!JSON.stringify(cleanup).includes(wlan.key));
 assert((await call('forget',id)).ok);
 await stop();
 if(driver==='modern'){
  assert.deepEqual(JSON.parse(fs.readFileSync(dir+'/native.json.history')),[]);
  fs.writeFileSync(dir+'/native.json.history','bad');
  await start();
  assert.equal((await call('status')).history_error,true);
  await stop();
 }
 const destination='02:00:00:00:00:12';
 const info=savedState.devices[id].info;
 const status={devices:[{...info,status:'adopted',connected:false},
  {...info,identity:destination,base_mac:destination,status:'pending',connected:false}]};
 const output=dir+'/transfer';
 require('../tools/lab-plans').replacement({from:id,to:destination,config:rows,state:savedState,status},output);
 const migrated=JSON.parse(fs.readFileSync(output+'/config.json'));
 config(migrated);
 fs.copyFileSync(output+'/native.json',dir+'/native.json');
 await start();
 const replacement=await device();
 assert.equal(replacement.identity,destination);
 assert.equal(replacement.driver,'probe');
 assert.equal((await call('status')).discovery_only,true);
 assert.equal(replacement.source_ip,undefined);
 assert((await call('preview',driver,destination)).commands.some(c=>c.ssid==='Lab'));
 await stop();
 // Check the private rollback copy using the same controller binary.
 config(JSON.parse(fs.readFileSync(output+'/rollback/config.json')));
 fs.copyFileSync(output+'/rollback/native.json',dir+'/native.json');
 await start();
 assert.equal((await device()).identity,id);
 assert.equal((await call('status')).discovery_only,true);
 await stop();
 if(driver==='modern'){
  // Exercise the shared checkpoint bound across 32 independent APs.
  const devices={},samples=[],now=Math.floor(Date.now()/1000)-5;
  for(let i=1;i<=32;i++){
   const identity='02:00:00:00:00:'+i.toString(16).padStart(2,'0');
   devices[identity]={info:{identity,base_mac:identity},driver:'probe',profiles:['default']};
   for(let j=31;j>=0;j--)samples.push([identity,now-j*60,100+j,200+j]);
  }
  fs.writeFileSync(dir+'/native.json',JSON.stringify({version:2,devices}));
  for(const overflow of [false,true]){
   if(overflow)samples.push(samples[0]);
   fs.writeFileSync(dir+'/native.json.history',JSON.stringify(samples));
   await start();
   const status=await call('status');
   assert.equal(status.history_error,overflow);
   assert.equal(status.devices.reduce((n,a)=>n+(a.rate_history?.length||0),0),overflow?0:1024);
   await stop();
  }
 }
 console.log(driver,'Validation, CLI, discovery, adoption, profiles, persistence, reload, DTLS 1.0, echo, configuration and association passed');
}
const proxy=require('node:dgram').createSocket('udp4');
exercise().catch(e=>{console.error(e);process.exitCode=1;}).finally(()=>{
 if(server)server.kill();if(tls)tls.kill();
 if(!server)fs.rmSync(dir,{recursive:true,force:true});
 for(const s of [udp,proxy])try{s.close();}catch{}
});
