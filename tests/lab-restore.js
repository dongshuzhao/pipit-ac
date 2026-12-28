// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {roamingControl,roamingRestore}=require('../tools/lab');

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
};
