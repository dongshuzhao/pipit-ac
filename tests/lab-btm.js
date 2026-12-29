// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {replayBtm,limit}=require('../tools/lab-btm');

module.exports=function tests(run,secret,builds) {
  // One selected station row, ordered by the AC. None of the AP-local
  // conditions below can be recovered from the selection itself.
  const fixture={localAp:true,radio:1,maxRadios:2,channels:[36,1,149,52,100,14],
    stationFound:true,context:'fresh_ac',stationMask:3,vEnabled:true,servingBss:true,events:[]};
  const encode=p=>Buffer.from(JSON.stringify(p));
  const accepted={source:'current',handlerReady:true,status:0};
  const refused={...accepted,status:1};
  const candidates=[{operatingClass:115,preference:255},{operatingClass:81,preference:254},
    {operatingClass:125,preference:253}];
  const bad={status:'unsupported'};
  const [unreviewed,,standard,edition]=builds;
  for (const build of [standard,edition]) {
    const args=['roam-btm','r5010',build];
    const replay=patch=>replayBtm(encode({...fixture,...patch}),build);
    const steps=(...events)=>replay({events});
    const ready={status:'simulated',stage:'builder',projectedRequest:{mode:3,disassociationTimer:0,
      validityInterval:255,candidates},submissions:0,responseMarker:'unset',finishWouldMarkSuccess:null,
      observedRequest:null,matchedResponse:null,targetReassociation:null,serviceContinuity:null};
    assert.deepEqual(replay({}),ready);
    assert.deepEqual(replay({channels:[36]}).projectedRequest.candidates,candidates.slice(0,1));
    assert.deepEqual(replay({channels:[149,36,149,1]}).projectedRequest.candidates,
      [125,115,125].map((operatingClass,i)=>({operatingClass,preference:255-i})));
    assert.deepEqual(replay({radio:2,stationMask:2}),ready); // RRM is not rechecked here.
    assert.deepEqual(replay({stationMask:7}),ready);
    for (const [patch,stage] of [[{localAp:false},'other_ap'],[{radio:3},'radio_out_of_range'],
      [{channels:[]},'no_selection'],[{stationFound:false},'no_station'],
      [{stationMask:5},'no_stored_btm'],[{vEnabled:false},'v_disabled'],
      [{context:'other'},'outside_ac_path'],[{context:'overlap'},'unknown'],
      [{servingBss:false},'no_serving_bss']]) {
      assert.deepEqual(replay(patch),{...ready,stage,projectedRequest:null,responseMarker:null,
        submissions:stage==='unknown'?null:0});
    }
    for (const field of Object.keys(fixture).filter(k=>k!=='events')) {
      for (const value of [null,undefined]) assert.equal(replay({[field]:value}).stage,'unknown');
    }
    const waiting={...ready,stage:'waiting',submissions:1};
    assert.deepEqual(steps('failed'),{...ready,stage:'handoff_failed'});
    assert.deepEqual(steps('submitted'),waiting);
    assert.deepEqual(steps('submitted',accepted),{...waiting,responseMarker:'accepted'});
    assert.deepEqual(steps('submitted',refused),{...waiting,responseMarker:'refused'});
    for (const source of ['other_station','other_bss','unassociated'])
      assert.deepEqual(steps('submitted',{...accepted,source}),waiting);
    assert.deepEqual(steps('submitted',{...refused,handlerReady:false}),waiting);
    for (const field of Object.keys(refused)) {
      const unknown=steps('submitted',{...refused,[field]:null},'finish');
      assert.equal(unknown.responseMarker,null);
      assert.equal(unknown.finishWouldMarkSuccess,null);
    }
    assert.deepEqual(steps('submitted',accepted,'gap'),replay({context:'overlap'}));

    // Only explicit callbacks reach these comparisons. A local success
    // branch still cannot demonstrate a matched radio response or a move.
    for (const [events,marker] of [[[],'unset'],[[refused],'refused'],[[accepted],'accepted']]) {
      const trace=['submitted',...events];
      const result={...waiting,responseMarker:marker};
      assert.deepEqual(steps(...trace,'finish'),
        {...result,stage:'finish_check',finishWouldMarkSuccess:marker==='accepted'});
      assert.deepEqual(steps(...trace,'timeout'),{...result,stage:'retry_branch'});
      assert.deepEqual(steps(...trace,'timeout','failed'),{...result,stage:'handoff_failed'});
      trace.push('timeout','submitted','timeout','submitted','timeout');
      assert.deepEqual(steps(...trace),{...result,stage:'later_policy',submissions:3});
      assert.deepEqual(steps(...trace,'submitted'),bad);
    }
    // A newly delivered status may replace the local marker. No attempt
    // is made to assign it to an air dialog here.
    assert.equal(steps('submitted',refused,'timeout','submitted',accepted).responseMarker,'accepted');
    assert.equal(steps('submitted',accepted,{...refused,status:8}).responseMarker,'refused');
    const cli=run(args,encode({...fixture,events:['submitted',refused,'timeout']}));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),{...waiting,stage:'retry_branch',responseMarker:'refused'});
  }
  const args=['roam-btm','r5010',standard];
  const replay=p=>replayBtm(encode({...fixture,...p}),standard);
  for (const events of [['timeout'],[accepted],['submitted','submitted'],['failed','timeout'],
    ['submitted','finish',refused],['submitted',{...accepted,status:9}],
    ['submitted',{...accepted,token:secret}],['submitted',{...refused,source:secret}],
    Array(17).fill('gap'),[null],[secret]]) assert.deepEqual(replay({events}),bad);
  for (const patch of [{channels:Array(7).fill(1)},{channels:[256]},{stationMask:8},
    {vEnabled:1},{radio:0},{context:secret},{station:secret}]) assert.deepEqual(replay(patch),bad);
  const exact=JSON.stringify(fixture).padEnd(limit);
  assert.equal(replayBtm(Buffer.from(exact),standard).status,'simulated');
  for (const input of [exact+' ','{',encode({secret}),encode({events:[{status:secret}]})]) {
    const cli=run(args,input);
    assert.equal(cli.status,2);
    assert.deepEqual(JSON.parse(cli.stdout),bad);
  }
  assert.deepEqual(JSON.parse(run(args,'').stdout),{status:'missing'});
  assert.deepEqual(replayBtm(encode(fixture),unreviewed),bad);
  for (const wrong of [['roam-btm','r5010',unreviewed],['roam-btm','r488',standard],
    ['roam-btm','r5010'],[...args,secret]]) assert.equal(run(wrong,encode(fixture)).status,1);
};
