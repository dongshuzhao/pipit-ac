// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {roamingControl,roamingRestore,roamingScope}=require('../tools/lab');

module.exports=(run,secret,builds)=>{
  const [small,panel,standard,edition]=builds;
  const available={enabled:true,akm:2,wpa:2,driverAkm:2,mainBss:true,openAuth:false};
  // Independent observations. Inactive numbers differ between bands.
  // Distinct synthetic sentinels exercise all 15 omitted bytes.
  function fixture(before=[0,1,0],after=[1,1,0],feature='k',count=2) {
    const observe=(name,n,bits)=>[name,7,n,[0,87,0,36,...bits,
      1,181,1,171,29,0,4, 2,185,0,175,21,1,9, 4,8,3,2,...Buffer.from(secret)],
      Array.from({length:count},()=>bits.slice())];
    const bsses=()=>Array.from({length:count},()=>({...available}));
    return [[feature,after['kvr'.indexOf(feature)]],observe('baseline',20,before),observe('current',21,before),
      ['change',bsses()],observe('changed',22,after),observe('before_restore',23,after),
      ['restore',bsses()],observe('restored',24,before)];
  }
  const encode=rows=>Buffer.from(JSON.stringify(rows));
  const replay=(rows,build=standard)=>roamingRestore(encode(rows),build);
  const matched={status:'simulated',evidence:'synthetic_record_only',build:standard,stage:'complete',
    changeBytes:1,restoreBytes:1,applied:null,rolledBack:null,advertisement:null,action:null,outcome:null};
  const bad={status:'unsupported'};
  function blocked(rows,stage,reason,build=standard) {
    const report=replay(rows,build);
    assert.deepEqual(report,{...matched,build,status:'blocked',stage,reason,
      changeBytes:['changed','before_restore','restore','restored'].includes(stage)?1:null,
      restoreBytes:stage==='restored'?1:null});
  }

  // Both directions, with independent non-target switches already on.
  for (const build of builds) {
    for (const [key,before,after] of [
      ['k',[0,1,1],[1,1,1]],['v',[1,1,0],[1,0,0]],['r',[1,0,0],[1,0,1]]
    ]) {
      for (const [a,b] of [[before,after],[after,before]]) {
        const rows=fixture(a,b,key,8);
        if (key==='r' && [small,panel].includes(build)) blocked(rows,'change','setup_blocked',build);
        else assert.deepEqual(replay(rows,build),{...matched,build});
        const same=fixture(a,a,key).slice(0,3);
        assert.deepEqual(replay(same,build),{...matched,build,stage:'unchanged',changeBytes:0,restoreBytes:0});
        assert.deepEqual(replay(fixture(a,a,key),build),bad);
      }
    }
  }

  // Equal summaries cannot substitute for equality of the whole record.
  const drift=fixture(),decode=row=>roamingControl(Buffer.from(row[3]),standard);
  drift[5][3][7]=3;
  drift[5][3].fill(0,25);
  assert.deepEqual(decode(drift[4]),decode(drift[5]));
  blocked(drift,'before_restore','record_mismatch');
  for (const [i,stage] of [[1,'baseline'],[2,'current'],[4,'changed'],[5,'before_restore'],[7,'restored']]) {
    const missing=fixture().slice(0,i);
    blocked(missing,stage,'missing_readback');
    const mutate=fn=>{ const rows=fixture(); fn(rows[i]); return rows; };
    for (const source of [null,'ack','model'])
      blocked(mutate(row=>row[3]=source),stage,'missing_readback');
    blocked(mutate(row=>row[4][1]='failed'),stage,'bss_failed');
    for (const value of [null,[0,null,0]])
      blocked(mutate(row=>row[4][1]=value),stage,'incomplete_bss');
    blocked(mutate(row=>row[4][1][1]^=1),stage,'bss_mismatch');
    if (i===1) continue;
    blocked(mutate(row=>row[4].pop()),stage,'incomplete_bss');
    blocked(mutate(row=>row[1]++),stage,'stale_readback');
    for (const gap of [-1,1]) blocked(mutate(row=>row[2]+=gap),stage,'stale_readback');
    // One-byte differences include the target itself, inactive thresholds,
    // selector masks, strategy and every byte of the opaque tail.
    for (let j=4;j<40;j++) blocked(mutate(row=>row[3][j]^=1),stage,'record_mismatch');
  }
  const duplicate=fixture();
  duplicate[2]=duplicate[1];
  blocked(duplicate,'current','ambiguous_readback');
  const unchanged=fixture([1,1,0],[1,1,0]).slice(0,3);
  unchanged[2][1]++;
  blocked(unchanged,'current','stale_readback');
  for (const [offset,value] of [[0,2],[1,2],[2,2],[3,0],[10,4],[4,201],[7,0],[13,0],[19,11],[20,3]]) {
    const rows=fixture();
    rows[1][3][4+offset]=value;
    blocked(rows,'baseline','unknown_baseline');
  }
  for (const offset of [8,12]) {
    const rows=fixture();
    rows[1][3][4+offset]=1;
    blocked(rows,'baseline','inactive_removal');
  }
  const both=fixture();
  for (const i of [1,2,4,5,7]) {
    const bytes=both[i][3];
    bytes[7]=bytes[14]=3;
    bytes[24]=1;
    bytes.fill(0,25);
  }
  assert.deepEqual(replay(both),matched);

  // A matching synthetic post-image must not override a failed callback.
  for (const [at,stage] of [[3,'change'],[6,'restore']]) {
    for (const failure of [{enabled:false},{enabled:null},{akm:'failed'},{wpa:'failed'},{akm:null}]) {
      const rows=fixture([0,0,0],[0,0,1],'r');
      Object.assign(rows[at][1][1],failure);
      blocked(rows,stage,'setup_blocked',edition);
    }
    const rows=fixture([0,0,0],[0,0,1],'r');
    rows[at][1].pop();
    blocked(rows,stage,'missing_setup');
  }
  const changedSecurity=fixture([0,0,1],[0,0,0],'r');
  changedSecurity[6][1][1].akm=1026;
  blocked(changedSecurity,'restore','setup_blocked');

  for (const build of [standard,edition]) {
    for (const change of [{driverAkm:null},{driverAkm:3},{openAuth:null},{openAuth:true}]) {
      const rows=fixture([0,0,0],[0,0,1],'r');
      Object.assign(rows[3][1][0],change);
      blocked(rows,'change','builder_unconfirmed',build);
    }
    for (const mainBss of [null,false]) {
      const rows=fixture([0,1,1],[0,0,1],'v');
      rows[6][1][1].mainBss=mainBss;
      blocked(rows,'restore','builder_unconfirmed',build);
    }
  }

  const invalid=fn=>{ const rows=fixture(); fn(rows); assert.deepEqual(replay(rows),bad); };
  invalid(rows=>rows[0]=['kv',1]);
  invalid(rows=>rows[0]=['r',2]);
  invalid(rows=>rows[1][3].pop());
  invalid(rows=>rows[1][3].push(...rows[2][3]));
  invalid(rows=>rows[1][3][1]=88);
  invalid(rows=>rows[1][3][3]=35);
  invalid(rows=>rows[1][3][25]=256);
  invalid(rows=>rows[4][3][39]=-1);
  invalid(rows=>rows[3][1][1].name=secret);
  invalid(rows=>rows[1][4].push(...Array(7).fill([0,1,0])));
  invalid(rows=>rows.push(rows[7]));
  assert.deepEqual(replay(fixture(),'xap1800gi-v1-20220704'),bad);
  const args=['roam-restore','r5010',standard],padded=JSON.stringify(fixture()).padEnd(4096);
  const cli=(input,status,report)=>{
    const r=run(args,input);
    assert.equal(r.status,status);
    assert.equal(r.stderr,'');
    assert.deepEqual(JSON.parse(r.stdout),report);
  };
  cli(padded,0,matched);
  cli(encode(drift),2,replay(drift));
  cli('',2,{status:'missing'});
  for (const invalid of [padded+' ','{',secret]) cli(invalid,2,bad);
  assert.equal(run(['roam-restore','r488',standard],padded).status,1);
  assert.equal(run(['roam-restore','r5010','ap1200gi-v3-20200812'],padded).status,1);
  testShared(run,secret);
};

// Build separate invented records for every observation, including
// fresh reads in the reconciliation example.
function inventedRecord(bits) {
  return [0,87,0,36,...bits,1,181,0,171,29,0,4,2,185,0,175,21,0,9,4,8,3,2,
    ...Array.from({length:15},(_,j)=>j+31)];
}

// The first two APs provide the example pair. The third is a possible
// recipient on an unrelated WLAN. All three use invented, independent
// samples. Neither this builder nor the CLI prints a control.
function sharedFixture(feature='k',prior=0,value=1,roster=[
  ['xap3000gi-v1-20211209',11,[true,true,true],['radio1_wlan1','radio2_wlan3']],
  ['xap3000gi-v2-20230209',13,[true,true,true],['radio2_wlan1']],
  ['xap1800gi-v1-20211202',17,[false,true,true],['radio2_wlan5']]
]) {
  const phase=(name,entry)=>[name,7,'complete',roster.map(entry)];
  const observe=(name,n,bit)=>phase(name,([,session,,slots],i)=>{
    const bits=[1,0,0];
    bits['kvr'.indexOf(feature)]=bit;
    return [i+1,session,50*i+n,inventedRecord(bits),slots.map(slot=>[slot,bits.slice()])];
  });
  const setup=name=>phase(name,([,session,,slots],i)=>[i+1,session,slots.map(slot=>
    [slot,{enabled:true,akm:2,wpa:2,driverAkm:2,mainBss:true,openAuth:false}])]);
  const rows=[[feature,value],['scope',7,'complete',roster],
    observe('baseline',0,prior),observe('current',1,prior)];
  if (prior!==value) rows.push(setup('change'),observe('changed',2,value),
    observe('before_restore',3,value),setup('restore'),observe('restored',4,prior));
  return rows;
}

const encodeShared=rows=>Buffer.from(JSON.stringify(rows));
const rehearse=rows=>roamingRestore(encodeShared(rows),'shared');

function testShared(run,secret) {
  const all=[1,2,3], example=sharedFixture(), roster=example[1][3];
  const complete={status:'simulated',evidence:'synthetic_shared_record_only',targets:3,
    stage:'complete',changeBytes:1,restoreBytes:1,matchedChange:all,matchedRestore:all,reconcile:[],
    delivery:null,applied:null,rolledBack:null,advertisement:null,action:null,outcome:null};
  const mutate=(edit,rows=sharedFixture())=>{edit(rows);return rows;};
  function blocked(rows,stage,reason,target=null,reviewScope=false) {
    const out=rehearse(rows);
    assert.equal(out.status,'blocked');
    assert.deepEqual([out.stage,out.reason,out.target,out.reviewScope],[stage,reason,target,reviewScope]);
    assert.equal(out.changeBytes,['changed','before_restore','restore','restored'].includes(stage)?1:null);
    assert.equal(out.restoreBytes,stage==='restored'?1:null);
    for(const key of ['delivery','applied','rolledBack','advertisement','action','outcome']) assert.equal(out[key],null);
    const pending=Array.from({length:out.targets},(_,i)=>i+1);
    assert.deepEqual(out.reconcile,out.changeBytes===null?[]:pending.filter(n=>!out.matchedRestore.includes(n)));
    return out;
  }
  // Check the same synthetic roster against the inventory preview. No
  // selected-pair option can filter out another AP or the source's guest.
  const devices=roster.map(([id,session,[ft18,control25,extra53],slots],i)=>{
    const p=require('../tools/lab-profiles').profiles().get(id);
    return {identity:secret+i,session,model:p.model,hardware:p.revision,firmware:p.firmware,
      status:'adopted',connected:true,driver:'modern',configured:true,provision_status:'confirmed',
      capabilities:{source:'join',model_id:p.product,hardware:p.revision},roaming_join:{ft18,control25,extra53},
      networks:slots.map((slot,j)=>({slot,ssid:i===2?'Other':j?'Guest':'Shared',vlan:0,auth:2,security:1}))};
  });
  const member=(device,i=0)=>({device,slot:devices[device].networks[i].slot});
  const scope=roamingScope(encodeShared({devices,instance:secret,discovery_only:false,
    sessions:devices.map(({identity})=>({identity,idle_seconds:1})),roaming_preflight:{
      state:'candidate',groups:[[member(0),member(1)]],issues:[member(0,1),member(2)].map(m=>({...m,reason:'ssid'}))}}));
  assert(scope.preflight && scope.aps.length===roster.length);
  assert(scope.aps.every(a=>a.recipient==='possible'));
  assert.deepEqual(scope.aps.map(a=>a.slots.map(b=>b.slot)),roster.map(ap=>ap[3]));
  assert.deepEqual(rehearse(example),complete);
  for (const feature of ['k','v','r']) {
    for (const value of [0,1]) {
      const same=sharedFixture(feature,value,value);
      assert.deepEqual(rehearse(same),{...complete,stage:'unchanged',changeBytes:0,restoreBytes:0,
        matchedChange:[],matchedRestore:[]});
      const pair=sharedFixture(feature,1-value,value,roster.slice(0,2));
      assert.deepEqual(rehearse(pair),{...complete,targets:2,matchedChange:[1,2],matchedRestore:[1,2]});
      const three=sharedFixture(feature,1-value,value);
      if(feature==='r') blocked(three,'change','setup_blocked',3);
      else assert.deepEqual(rehearse(three),complete);
    }
  }
  const reordering=sharedFixture();
  for(const phase of reordering.slice(2)) {
    phase[3][0].at(-1).reverse();
    phase[3].reverse();
  }
  assert.deepEqual(rehearse(reordering),complete);
  const panel=mutate(r=>r[1][3][2][0]='xap1807gc-v1-20211202');
  assert.deepEqual(rehearse(panel),complete);
  blocked(sharedFixture('r',0,1,panel[1][3]),'change','setup_blocked',3);
  blocked(sharedFixture('k',0,1,roster.slice(0,1)),'scope','incomplete_scope',null,true);

  // All baselines and all current observations precede even the first
  // setup. A per-AP scratch edit cannot preserve a divergent record.
  for(let i=4;i<40;i++) {
    const before=sharedFixture();
    const record=before[2][3][2][3];
    if(i<=6) before[2][3][2][4][0][1][i-4]^=1;
    if([9,12,16,19].includes(i)) continue; // Removal switches have their own safety guards.
    record[i]=i===7 || i===14?3:i===24?1:record[i]^1;
    blocked(before,'baseline','divergent_records',3);
  }
  for(const [offset,reason] of [[7,'unknown_baseline'],[9,'removal_enabled'],[12,'inactive_removal'],
    [16,'inactive_removal'],[19,'removal_enabled']])
    blocked(mutate(rows=>rows[2][3][2][3][offset]=offset===7?0:1),'baseline',reason,3);
  const early=sharedFixture();
  early[3][3][2][3]='ack';
  early[4][3][0][2][0][1].enabled=false;
  blocked(early,'current','missing_readback',3);
  blocked(mutate(r=>r[3][3][2][3][39]^=1,sharedFixture('v',0,0)),'current','record_mismatch',3);
  blocked(mutate(r=>r[3][3][2][4][0][1]=null,sharedFixture('r',1,1)),'current','incomplete_bss',3);
  blocked(mutate(r=>r.push(example[4]),sharedFixture('k',0,0)),'current','unexpected_phase');
  blocked(mutate(r=>r[1]=['v',0]),'scope','incomplete_scope',null,true);
  blocked(mutate(r=>r[4][3][1][2][0][1].request=['k',0]),'change','invalid_evidence',2);
  blocked(mutate(r=>r[1][2]=null),'scope','incomplete_scope',null,true);
  blocked(mutate(r=>r[1][3][0][1]=0),'scope','incomplete_scope',1,true);
  blocked(mutate(r=>r[1][3][0][2]=null),'scope','incomplete_scope',1,true);
  blocked(mutate(r=>r[1][3][2][2][1]=null),'scope','uncertain_recipient',3,true);
  for(const bit of [0,1,2]) blocked(mutate(r=>r[1][3][0][2][bit]=false),'scope','join_conflict',1,true);
  for(const id of ['xap1800gi-v1-20220704','ap1200gi-v3-20200812',secret])
    blocked(mutate(r=>r[1][3][2][0]=id),'scope','unreviewed_path',3,true);
  blocked(mutate(r=>r[1][3][0][3].fill('radio1_wlan1')),'scope','incomplete_bss_scope',1,true);
  blocked(mutate(r=>r[1][3][0][3]=[]),'scope','incomplete_bss_scope',1,true);
  blocked(mutate(r=>r[1][3][0][3]=Array(9).fill('radio1_wlan1')),'scope','incomplete_bss_scope',1,true);
  // Dropping the outside AP from the header or the first exchange cannot
  // turn a three-recipient transaction into a pair-only rehearsal.
  blocked(mutate(r=>r[1][3].pop()),'baseline','membership_changed',null,true);

  const phases=['baseline','current','change','changed','before_restore','restore','restored'];
  for(const [i,stage] of phases.entries()) {
    const at=edit=>mutate(rows=>edit(rows[i+2],rows[i+2][3][0]));
    blocked(sharedFixture().slice(0,i+2),stage,'missing_phase',null,true);
    blocked(at(p=>p[0]='repeat'),stage,'ambiguous_phase',null,true);
    blocked(at(p=>p[1]++),stage,'scope_changed',null,true);
    blocked(at(p=>p[2]='partial'),stage,'scope_changed',null,true);
    blocked(at(p=>p[3].pop()),stage,'membership_changed',null,true);
    blocked(at(p=>p[3][1][0]=1),stage,'membership_changed',null,true);
    blocked(at(p=>p[3][1][0]=4),stage,'membership_changed',null,true);
    blocked(at(p=>p[3][2][1]++),stage,'session_changed',3,true);
    blocked(at((p,row)=>row.at(-1)[0][0]='radio1_wlan7'),stage,'bss_scope_changed',1,true);
    blocked(at((p,row)=>row.at(-1)[1][0]=row.at(-1)[0][0]),stage,'bss_scope_changed',1,true);
    if(['change','restore'].includes(stage)){
      blocked(at((p,row)=>row[2][1][1].enabled=false),stage,'setup_blocked',1);
      blocked(at((p,row)=>row[2]=null),stage,'missing_setup',1);
      continue;
    }
    for(const marker of [null,'ack','model','retry'])
      blocked(at(p=>p[3][2][3]=marker),stage,'missing_readback',3);
    blocked(at((p,row)=>row[4][1][1]='failed'),stage,'bss_failed',1);
    blocked(at((p,row)=>row[4][0][1]=null),stage,'incomplete_bss',1);
    blocked(at((p,row)=>row[4][1][1][2]^=1),stage,'bss_mismatch',1);
    if(i===0) continue;
    blocked(at(p=>p[3][1][2]--),stage,'stale_readback',2);
    blocked(at(p=>p[3][1][2]++),stage,'stale_readback',2);
    for(let byte=4;byte<40;byte++)
      blocked(at(p=>p[3][1][3][byte]^=1),stage,'record_mismatch',2);
  }

  // The reverse direction needs a fresh, compatible setup on every BSS.
  for(const [n,stage,prior] of [[4,'change',0],[7,'restore',1]]) {
    const restrict=(key,field,value)=>mutate(r=>r[n][3][0][2][1][1][field]=value,
      sharedFixture(key,prior,1-prior,roster.slice(0,2)));
    for(const [field,value] of [['akm',1026],['wpa',1],['akm','failed'],['wpa',null]])
      blocked(restrict('r',field,value),stage,'setup_blocked',1);
    blocked(restrict('r','driverAkm',null),stage,'builder_unconfirmed',1);
    blocked(restrict('v','mainBss',false),stage,'builder_unconfirmed',1);
  }

  // A third AP outside the pair can turn the switch off but cannot
  // necessarily turn it back on. Check its second BSS before any edit.
  const outside=[...roster.slice(0,2),[roster[1][0],17,[true,true,true],['radio1_wlan5','radio2_wlan5']]];
  const disable=feature=>sharedFixture(feature,1,0,outside);
  const restricted=(feature,patch,phase=4)=>{
    const rows=disable(feature);
    Object.assign(rows[phase][3][2][2][1][1],patch);
    return rows;
  };
  for (const feature of ['v','r']) assert.deepEqual(rehearse(disable(feature)),complete);
  const unsafe=restricted('r',{akm:1026});
  const veto=blocked(unsafe,'change','restore_setup_blocked',3);
  assert.deepEqual(veto.matchedChange,[]);
  assert.deepEqual(veto.matchedRestore,[]);
  assert.deepEqual(rehearse(unsafe.slice(0,5)),veto); // No future input needed.
  assert.deepEqual(rehearse(restricted('r',{wpa:1})),veto);
  for (const [feature,patch] of [['r',{driverAkm:null}],['r',{driverAkm:3}],
    ['r',{openAuth:true}],['v',{mainBss:false}],['v',{mainBss:null}]]) {
    const rows=restricted(feature,patch);
    rows[4][3].reverse();
    blocked(rows,'change','restore_builder_unconfirmed',3);
  }
  // Eligibility now cannot stand in for the fresh checks at restore.
  const late=blocked(restricted('r',{akm:1026},7),'restore','setup_blocked',3);
  assert.deepEqual(late.matchedChange,all);
  assert.deepEqual(late.reconcile,all);

  const partial=sharedFixture();
  partial[5][3][1][4][0][1]='failed';
  // The later rows contain an apparently successful restore. They must
  // never clear the changed or unconfirmed targets in this transaction.
  const stopped=blocked(partial,'changed','bss_failed',2);
  assert.deepEqual(stopped.matchedChange,[1,3]);
  assert.deepEqual(stopped.matchedRestore,[]);
  assert.deepEqual(stopped.reconcile,all);
  assert.deepEqual(rehearse(partial.slice(0,6)),stopped);
  const interrupted=sharedFixture();
  interrupted[8][3][1][3]='ack';
  const unresolved=blocked(interrupted,'restored','missing_readback',2);
  assert.deepEqual(unresolved.matchedRestore,[1,3]);
  assert.deepEqual(unresolved.reconcile,[2]);
  interrupted[8][3][2][3][39]^=1;
  assert.deepEqual(blocked(interrupted,'restored','missing_readback',2).reconcile,[2,3]);
  interrupted[8][3][2][1]++;
  assert.deepEqual(blocked(interrupted,'restored','session_changed',3,true).reconcile,all);
  const retry=mutate(r=>r[8]=r[5]);
  const duplicate=blocked(retry,'restored','ambiguous_phase',null,true);
  assert.deepEqual(duplicate.reconcile,all);
  const stale=blocked(mutate(r=>r[8][3][0][2]=r[6][3][0][2]),'restored','stale_readback',1);
  assert.deepEqual(stale.reconcile,[1]);
  const missing=blocked(mutate(r=>r[8][3][0][4]=null),'restored','missing_readback',1);
  assert.deepEqual(missing.matchedRestore,[2,3]);
  assert.deepEqual(missing.reconcile,[1]);
  // Agreement among recipients cannot replace agreement with the
  // original. Even a common change to one opaque byte invalidates all.
  const drift=mutate(r=>r[8][3].forEach(row=>row[3][39]^=1));
  const failed=blocked(drift,'restored','record_mismatch',1);
  assert.deepEqual(failed.matchedRestore,[]);
  assert.deepEqual(failed.reconcile,all);
  const some=mutate(r=>{
    r[8][3][0][4][1][1]='failed';
    r[8][3][2][3]='retry';
  });
  assert.deepEqual(blocked(some,'restored','bss_failed',1).reconcile,[1,3]);
  const args=['roam-restore','r5010','shared'];
  function cli(input,code,expected) {
    const response=run(args,input);
    assert.equal(response.status,code);
    assert.equal(response.stderr,'');
    assert.deepEqual(JSON.parse(response.stdout),expected);
  }
  const padded=JSON.stringify(example).padEnd(65536);
  cli(padded,0,complete);
  cli(encodeShared(unsafe),2,veto);
  cli(encodeShared(partial),2,stopped);
  cli(encodeShared(retry),2,duplicate);
  const privateRow=mutate(r=>r[8][3][2][3]=secret);
  const invalid=blocked(privateRow,'restored','invalid_evidence',3);
  assert.deepEqual(invalid.reconcile,[3]);
  cli(encodeShared(privateRow),2,invalid);
  cli(encodeShared(mutate(r=>r[1][3][2][0]=secret)),2,
    {...invalid,stage:'scope',reason:'unreviewed_path',reviewScope:true,changeBytes:null,
      restoreBytes:null,matchedChange:[],matchedRestore:[],reconcile:[]});
  for(const input of [padded+' ',secret,'{}','[["r",2]]','[["k",1],["r",0],null,null,null,null,null,null,null,null]'])
    cli(input,2,{status:'unsupported'});
  cli('',2,{status:'missing'});
  assert.equal(run(['roam-restore','r488','shared'],padded).status,1);
  const max=Array.from({length:8},(_,i)=>[roster[i%2][0],20+i,[true,true,true],
    Array.from({length:8},(_,n)=>'radio'+(1+Math.floor(n/4))+'_wlan'+(1+n%4))]);
  const large=sharedFixture('r',0,1,max);
  const numbers=[1,2,3,4,5,6,7,8];
  cli(encodeShared(large),0,{...complete,targets:8,matchedChange:numbers,matchedRestore:numbers});
  max.push(max[0]);
  blocked(large,'scope','incomplete_scope',null,true);
}

module.exports.sharedFixture=sharedFixture;
module.exports.inventedRecord=inventedRecord;

// Runnable example. Keep even invented controls in memory.
if (require.main===module) {
  const example=sharedFixture();
  console.log(JSON.stringify(rehearse(example)));
  example[8][3][1][3]='ack';
  console.log(JSON.stringify(rehearse(example)));
}
