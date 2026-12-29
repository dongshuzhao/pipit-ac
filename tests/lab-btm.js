// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {btmPath,btmRefusal,replayBtm,limit}=require('../tools/lab-btm');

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
  const off={event:'timeout',signalRemoval:false,rateRemoval:false};
  const reset={event:'reset',post:'disabled'};
  const [gi,panel,standard,edition]=builds;
  for (const build of [gi,panel,standard,edition]) {
    assert.equal(btmPath(build),'ac_first_three');
    assert.equal(btmRefusal(build),'pending_can_retry');
    const args=['roam-btm','r5010',build];
    const replay=patch=>replayBtm(encode({...fixture,...patch}),build);
    const steps=(...events)=>replay({events});
    const ready={status:'simulated',stage:'builder',projectedRequest:{mode:3,disassociationTimer:0,
      validityInterval:255,candidates},submissions:0,timer:null,responseMarker:'unset',
      finishCause:null,markerAtFinish:null,finishWouldMarkSuccess:null,followUp:null,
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
    const waiting={...ready,stage:'waiting',submissions:1,timer:'requested'};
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
        {...result,stage:'finish_check',markerAtFinish:marker,finishWouldMarkSuccess:marker==='accepted'});
      const consumed={...result,timer:'consumed'};
      assert.deepEqual(steps(...trace,'timeout'),{...consumed,stage:'retry_branch'});
      assert.deepEqual(steps(...trace,'timeout','failed'),{...consumed,stage:'handoff_failed'});
      trace.push('timeout','submitted','timeout','submitted','timeout');
      assert.deepEqual(steps(...trace),{...consumed,stage:'later_policy',submissions:3});
      assert.deepEqual(steps(...trace,'submitted'),bad);
    }
    // No implicit timer cancellation. The separate APS abort does not
    // match the AC type. An event on another BSS cannot update the marker.
    const pending=['submitted','queued',refused];
    const queued={...waiting,timer:'queued',responseMarker:'refused'};
    assert.deepEqual(steps(...pending),queued);
    assert.deepEqual(steps(...pending,'aps_abort',{...accepted,source:'other_bss'}),queued);
    assert.deepEqual(steps(...pending,off),{...queued,timer:'consumed',stage:'retry_branch'});
    assert.deepEqual(steps(...pending,off,'submitted'),
      {...waiting,submissions:2,responseMarker:'refused'});
    assert.deepEqual(steps(...pending,'cleanup',accepted),
      {...waiting,stage:'cleaned_up',timer:'removed',responseMarker:'unset'});

    // A missing sample cannot establish a failed lookup. The two MIPS
    // callbacks can consume the timer and return before the stage switch.
    for (const miss of ['timeout_no_state','timeout_no_work']) {
      const stopped={...waiting,stage:miss,timer:'consumed',responseMarker:null};
      const traced=build===gi || build===panel;
      assert.deepEqual(steps(...pending,miss),traced?stopped:bad);
      assert.deepEqual(steps('submitted',accepted,miss),traced?stopped:bad);
      assert.deepEqual(steps(...pending,off,'submitted','queued',miss),
        traced?{...stopped,submissions:2}:bad);
      for (const e of ['submitted','timeout','finish',reset])
        assert.deepEqual(steps(...pending,miss,e),bad);
      assert.deepEqual(steps(miss),bad);
    }
    assert.deepEqual(steps(...pending,'gap'),replay({context:'overlap'}));

    for (const cause of ['association','disassociation']) {
      const checked={...queued,stage:'finish_check',finishCause:cause,
        markerAtFinish:'refused',finishWouldMarkSuccess:false};
      assert.deepEqual(steps(...pending,cause),checked);
      const done={...checked,stage:'finished',timer:'removed',responseMarker:'unset',followUp:'none'};
      assert.deepEqual(steps(...pending,cause,reset),done);
      assert.deepEqual(steps(...pending,cause,reset,accepted),done);
      assert.deepEqual(steps(...pending,cause,{...reset,post:'ineligible'}),done);
      assert.deepEqual(steps(...pending,cause,{event:'reset'}),{...done,followUp:null});
      assert.deepEqual(steps(...pending,cause,{...reset,post:'eligible'}),{...done,followUp:'post_check'});
      assert.deepEqual(steps(...pending,cause,{...reset,post:'eligible'},accepted),replay({context:'overlap'}));
      assert.deepEqual(steps(...pending,cause,{...reset,post:'eligible'},{...accepted,source:'other_station'}),
        {...done,followUp:'post_check'});
      assert.deepEqual(steps(...pending,cause,'gap'),replay({context:'overlap'}));
    }
    // A confirmed reset with no queue observation cannot prove removal
    // of a pending item. An unknown marker cannot select a follow-up.
    assert.deepEqual(steps('submitted',accepted,'finish',{...reset,post:'eligible'}),
      {...waiting,stage:'finished',timer:'cleared',markerAtFinish:'accepted',
        finishWouldMarkSuccess:true,followUp:'none'});
    assert.deepEqual(steps('submitted',{...refused,status:null},'finish',{...reset,post:'eligible'}),
      {...waiting,stage:'finished',timer:'cleared'});

    // The retry branches remain reachable with both removal switches off.
    // On the third dispatch the negative policy check goes to finish.
    const third=[...pending,off,'submitted','queued',off,'submitted','queued'];
    const exhausted={...queued,timer:'consumed',submissions:3};
    assert.deepEqual(steps(...third,off,reset),
      {...exhausted,stage:'finished',finishCause:'timeout',markerAtFinish:'refused',
        responseMarker:'unset',finishWouldMarkSuccess:false,followUp:'none'});
    for (const e of ['timeout',{event:'timeout'},{...off,signalRemoval:true},
      {...off,rateRemoval:true},{...off,signalRemoval:null},{...off,rateRemoval:undefined}])
      assert.deepEqual(steps(...third,e),{...exhausted,stage:'later_policy'});
    assert.deepEqual(steps(...third,accepted,off),
      {...exhausted,stage:'finish_check',finishCause:'timeout',responseMarker:'accepted',
        markerAtFinish:'accepted',finishWouldMarkSuccess:true});
    // Stay on the source, with no intervening finish and both current-band
    // removal switches off. Acceptance and refusal differ only at accounting.
    for (let status=0;status<=8;status++) {
      const marker=status===0?'accepted':'refused';
      const trace=['submitted','queued',{...accepted,status}];
      for (const submissions of [1,2]) {
        const retry={...waiting,stage:'retry_branch',submissions,timer:'consumed',responseMarker:marker};
        trace.push(off);
        assert.deepEqual(steps(...trace),retry);
        assert.deepEqual(steps(...trace,'failed'),{...retry,stage:'handoff_failed'});
        trace.push('submitted','queued');
      }
      trace.push(off,{...reset,post:'eligible'});
      const done={...waiting,stage:'finished',submissions:3,timer:'consumed',finishCause:'timeout',
        markerAtFinish:marker,finishWouldMarkSuccess:status===0,followUp:status===0?'none':'post_check'};
      assert.deepEqual(steps(...trace),done);
      if (status<=1) {
        const cli=run(args,encode({...fixture,events:trace}));
        assert.equal(cli.status,0);
        assert.deepEqual(JSON.parse(cli.stdout),done);
      }
    }
    // A newly delivered status may replace the local marker. No attempt
    // is made to assign it to an air dialog here.
    assert.equal(steps('submitted',refused,'timeout','submitted',accepted).responseMarker,'accepted');
    assert.equal(steps('submitted',accepted,{...refused,status:8}).responseMarker,'refused');
    const cli=run(args,encode({...fixture,events:['submitted',refused,'timeout']}));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),{...waiting,stage:'retry_branch',timer:'consumed',responseMarker:'refused'});
  }
  const args=['roam-btm','r5010',standard];
  const replay=p=>replayBtm(encode({...fixture,...p}),standard);
  for (const events of [['timeout'],[accepted],['submitted','submitted'],['failed','timeout'],
    ['queued'],['finish'],['submitted','queued','queued'],['submitted',reset],
    ['submitted','cleanup','timeout'],['submitted','association',reset,'timeout'],
    ['submitted','finish',{...reset,post:secret}],['submitted',{...off,rateRemoval:1}],
    ['submitted',{...off,station:secret}],['submitted','finish',{...reset,source:secret}],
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
  for (const unreviewed of ['xap1800gi-v1-20220704',panel+'-other',
    'ap1200gi-v3-20200812',gi+'-other',secret]) {
    assert.equal(btmPath(unreviewed),null);
    assert.equal(btmRefusal(unreviewed),null);
    assert.deepEqual(replayBtm(encode(fixture),unreviewed),bad);
    assert.equal(run(['roam-btm','r5010',unreviewed],encode(fixture)).status,1);
  }
  for (const wrong of [['roam-btm','r488',gi],['roam-btm','r488',standard],
    ['roam-btm','r5010'],[...args,secret]]) assert.equal(run(wrong,encode(fixture)).status,1);
};
