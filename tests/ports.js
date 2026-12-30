// SPDX-License-Identifier: GPL-3.0-only
// Exercise the installed CLI and rpcd adapter with no daemon or network.
'use strict';
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const [exe,...opts]=process.argv.slice(2);
const panel='example-panel',one='example-one',four='example-four', type='ethernet_port';
const secret='private-example';
function run(args,input,env={}) {
  const result=spawnSync(exe,[...opts,'ctl',...args],{
    input,encoding:'utf8',timeout:5000,maxBuffer:32768,
    env:{...process.env,PIPIT_SOCKET:'/dev/null/offline',...env}
  });
  if(result.error) throw result.error;
  assert(!result.stdout.includes(secret) && !result.stderr.includes(secret));
  return result;
}
function plan(ap,rows,rpc=false) {
  const value=typeof rows==='string'?rows:JSON.stringify(rows);
  const r=rpc?run(['call','port_preview'],JSON.stringify({identity:ap,value})):
    run(['port_preview',ap],value);
  assert.equal(r.status,0);
  assert(!r.stdout.includes(ap));
  const p=JSON.parse(r.stdout);
  assert.equal(p.synthetic,true);
  assert.equal(p.delivery,'none');
  return p;
}
const access=vlan=>({mode:'access',vlan}), lan={mode:'default'};
const edit=(jack,vlan,ap=panel)=>({type,ap,jack,...(vlan===null?lan:access(vlan))});
const uci=rows=>({values:Object.fromEntries(rows.map(({type,ap,jack,mode,vlan},i)=>['p'+i,{
  '.type':type,'.name':'p'+i,'.index':i,'.anonymous':true,ap,jack:String(jack),mode,
  ...(vlan===undefined?{}:{vlan:String(vlan)})}]))});
function equivalent(ap,rows) {
  const expected=plan(ap,rows);
  assert.deepEqual(plan(ap,uci(rows)),expected);
  assert.deepEqual(plan(ap,uci(rows),true),expected);
  return expected;
}
const first=edit(1,100);
const p=equivalent(panel,[first]);
// Exercise both source adapters. The mock accepts only a read of the
// isolated draft package. No running ubus or controller is involved.
const dir=fs.mkdtempSync(require('node:path').join(require('node:os').tmpdir(),'pipit-ports-'));
try {
  const json=JSON.stringify([first]);
  fs.writeFileSync(dir+'/draft',json);
  fs.writeFileSync(dir+'/ubus',`#!/bin/sh
[ "$*" = 'call uci get {"config":"pipit_preview"}' ] || exit 1
printf '%s\\n' "$FIXTURE"
`,{mode:0o700});
  const fromUci=rows=>run(['port_preview',panel,'--uci'],'',
    {PATH:dir+':'+process.env.PATH,FIXTURE:JSON.stringify(uci(rows))});
  assert.deepEqual(JSON.parse(run(['port_preview',panel,'--config',dir+'/draft']).stdout),p);
  assert.deepEqual(JSON.parse(fromUci([first]).stdout),p);
  blocked(JSON.parse(fromUci([first,first]).stdout),'duplicate_jack');
  assert.equal(fs.readFileSync(dir+'/draft','utf8'),json);
  assert.deepEqual(fs.readdirSync(dir).sort(),['draft','ubus']);
} finally {
  fs.rmSync(dir,{recursive:true,force:true});
}
assert.deepEqual(p,{state:'preview',synthetic:true,delivery:'none',subtype:67,changes:[1],
  preserved_slots:[3,4],ports:[
    {jack:1,slot:2,access:true,clear:false,current:lan,after:access(100)},
    {jack:2,slot:1,access:true,clear:true,current:access(20),after:access(20)}]});
for (const format of ['json','uci']) {
  const example=spawnSync(process.execPath,['tools/lab.js','port-example',format],
    {encoding:'utf8',timeout:5000});
  assert.equal(example.status,0);
  assert.deepEqual(plan(panel,example.stdout),p);
}
// Explicitly unchanged and omitted jacks have identical previews, even after
// other requests. The example baseline is never written back.
const noChange=equivalent(panel,[]);
assert.deepEqual(noChange.changes,[]);
assert.deepEqual(equivalent(panel,[edit(2,20),edit(1,null)]),noChange);
assert.deepEqual(equivalent(panel,[edit(2,null)]).ports[1].after,lan);
assert.deepEqual(equivalent(panel,[edit(2,1),edit(1,1)]).changes,[1,2]);
const single=equivalent(one,[edit(1,4094,one)]);
assert.equal(single.subtype,48);
assert.deepEqual(single.preserved_slots,[]);
assert.deepEqual(single.ports.map(r=>r.after),[access(4094)]);
const full=equivalent(four,[edit(4,100,four),edit(2,100,four),edit(1,1,four)]);
assert.deepEqual(full.ports.map(r=>r.after),[access(1),access(100),lan,access(100)]);
assert.deepEqual(full.preserved_slots,[]);
assert.deepEqual(plan(panel,[]),noChange);

function blocked(r,reason) {
  assert.deepEqual(r,{state:'blocked',reason,delivery:'none',synthetic:true});
}
for (const [ap,rows,reason] of [
  [one,[edit(1,null,one)],'clear_unverified'],
  [four,[edit(1,7,four),edit(3,42,four)],'access_unverified'],
  [panel,[first,edit(1,7)],'duplicate_jack'],
  [panel,[first,edit(2,2,one)],'wrong_target'],
  [panel,[first,edit(3,7)],'unknown_jack'],
  [panel,[edit(0,7)],'invalid_jack'],
  [panel,[edit(1,0)],'invalid_vlan'],
  [panel,[edit(1,4095)],'invalid_vlan'],
  [panel,[{...first,mode:'default'}],'invalid_mode']
]) blocked(equivalent(ap,rows),reason);
for(const value of [null,true,-1,1.5,'1',{},[],1e30,undefined])
  blocked(plan(panel,[{...first,vlan:value}]),'invalid_vlan');
for(const value of ['','1.0','1e2','0x10',' 30','-1','0','4095',30,[],true]) {
  const r=uci([first]);
  r.values.p0.vlan=value;
  blocked(plan(panel,r),'invalid_vlan');
}
for(const jack of ['uplink','management',5,2.5,'1',false])
  blocked(plan(panel,[{...first,jack}]),'invalid_jack');
for(const field of ['jack_map','session','slot','verified','baseline','subtype','roles','observed','join'])
  blocked(plan(panel,[{...first,[field]:secret}]),'invalid_field');
blocked(plan(panel,[{...first,mode:'iptv'}]),'invalid_mode');
blocked(plan(panel,JSON.stringify([first]).replace('"jack":1','"jack":1,"jack":2')),'duplicate_key');
blocked(plan(panel,{values:uci([first]).values,baseline:secret}),'invalid_draft');
blocked(plan(panel,Array(5).fill(first)),'invalid_draft');
blocked(plan(panel,'{"'+secret),'invalid_data');
blocked(plan(panel,'[]\0'+secret),'invalid_draft');
blocked(plan(panel,'['.repeat(20)+']'.repeat(20)),'invalid_draft');
assert.equal(run(['port_preview',panel],' '.repeat(8193)).status,1);
assert.equal(run(['call','action'],JSON.stringify({action:'port_preview',identity:panel,value:'[]'})).status,1);
console.log('Offline Ethernet JSON, UCI and rpcd previews passed');
