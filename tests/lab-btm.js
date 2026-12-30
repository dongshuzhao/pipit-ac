// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {roamingControl}=require('../tools/lab');
const {btmPath,btmRefusal,replayBtm,limit}=require('../tools/lab-btm');
const ap1200='ap1200gi-v3-20200812';
const encode=p=>Buffer.from(JSON.stringify(p));
const bad={status:'unsupported'};

const direct={event:'local_measure',source:'direct'};
const dispatched={...direct,dispatched:true,record:'zero',delivered:true,radioStation:true,buffer:true};

function ap1200LocalTests(steps,radio,visit,report,policy) {
  const idle=steps(visit);
  assert.equal(idle.control.bothRadiosMatchGoal,true);
  assert.equal(idle.measurement.decision,'no_trigger');
  assert.equal(idle.measurement.retained,true);
  assert.equal(idle.localMeasurement,undefined);
  const check=e=>steps(visit,e).localMeasurement;
  const unknown={source:'direct',producer:null,dispatched:null,eligible:null,stateWritten:null,
    sender:null,observedRequest:null,matchedReport:null};
  for (const source of ['signal','inactivity'])
    assert.deepEqual(check({event:'local_measure',source}),
      {...unknown,source,producer:'fit_skipped',eligible:false});
  const rx={event:'local_measure',source:'receive',wasInactive:true,activityEnabled:true};
  const active={...unknown,source:'receive'};
  if (radio===1) {
    for (const [patch,producer] of [[{},'active_only'],[{wasInactive:false},'unchanged'],
      [{activityEnabled:false},'disabled'],[{wasInactive:null},null],[{activityEnabled:null},null]])
      assert.deepEqual(check({...rx,...patch}),{...active,producer,eligible:false});
  } else assert.deepEqual(check(rx),active);

  // Selection, refusal and an available station cannot establish dispatch.
  assert.deepEqual(check(direct),unknown);
  assert.deepEqual(check({...dispatched,dispatched:null}),unknown);
  assert.deepEqual(check({...direct,dispatched:false}),{...unknown,dispatched:false,eligible:false});
  const entered={...unknown,dispatched:true};
  assert.deepEqual(check({...direct,dispatched:true}),entered);
  for (const record of ['failed','nonzero'])
    assert.deepEqual(check({...direct,dispatched:true,record}),{...entered,eligible:false});
  // A write of 4 cannot distinguish handoff failure from submission.
  const eligible={...entered,eligible:true,stateWritten:4};
  for (const key of ['delivered','radioStation','buffer'])
    assert.deepEqual(check({...dispatched,[key]:null}),eligible);
  for (const [key,sender] of [['delivered','handoff_failed'],['radioStation','no_station'],
    ['buffer','buffer_failed']])
    assert.deepEqual(check({...dispatched,[key]:false}),{...eligible,sender});
  const submitted={...eligible,sender:'submitted'};
  assert.deepEqual(steps(visit,dispatched),{...idle,localMeasurement:submitted});
  const expired=steps(visit,'pass',policy);
  assert.deepEqual(steps(visit,'pass',policy,dispatched),{...expired,localMeasurement:submitted});
  // Existing work can still reach collection or the fresh marker regardless
  // of the local event. Neither history attributes a report to this sender.
  const held={...visit,remaining:3};
  assert.deepEqual(steps(held,dispatched,'no_report'),{...steps(held,'no_report'),localMeasurement:submitted});
  const due=['no_report','no_report','row_copied'];
  assert.deepEqual(steps(held,dispatched,...due),{...steps(held,...due),localMeasurement:submitted});
  const restarted=steps(held,report,'submitted');
  assert.equal(restarted.countdown,3);
  assert.deepEqual(steps(held,dispatched,report,'submitted'),{...restarted,localMeasurement:submitted});
  assert.deepEqual(steps(held,direct,report,'submitted'),{...restarted,localMeasurement:unknown});
  assert.deepEqual(steps(dispatched,'measure_submitted'),bad);
  assert.deepEqual(steps(direct,direct),bad);
}

function ap1200ControlTests(run,row,secret,xaps) {
  // One synthetic 87, including a tail which must not reach the rehearsal.
  const input=Buffer.alloc(40);
  input.set([0,87,0,36,1,1,0,3,-75,0,-80,20,0,10,2,-76,0,-82,21,0,8,2,8,0]);
  input.write(secret,24);
  const requested=roamingControl(input,ap1200).target.requested;
  const active={triggers:3,signalRemoval:false,rateRemoval:false};
  assert.deepEqual(requested,{kEnabled:true,vEnabled:true,band24:active,band5:{...active,triggers:2}});
  const both=(band24,band5=band24)=>({band24,band5});
  const update={path:'update',saved:both(3,2),edit:both(0),running:both(3,2),requested};
  const compare=control=>replayBtm(encode({control}),ap1200).control;
  const missing={savedAfter:null,runningAfter:null,requestedMask:null,effectiveMask:null,
    maskMatchesPrediction:null,radioMatchesRequest:null,radioMatchesGoal:null};
  assert.deepEqual(compare({}),{...both(missing),bothRadiosMatchGoal:null});
  const retained=n=>({...missing,savedAfter:0,runningAfter:n,requestedMask:n,maskMatchesPrediction:true});
  assert.deepEqual(compare(update),{...both(retained(3),retained(2)),bothRadiosMatchGoal:null});
  const masks=c=>{
    const {band24:a,band5:b}=compare(c);
    return [a.savedAfter,a.runningAfter,b.savedAfter,b.runningAfter];
  };
  // The merged logical section also submits an unchanged band's saved list.
  assert.deepEqual(masks({...update,edit:both(1,'omit')}),[1,3,2,2]);
  assert.deepEqual(masks({...update,edit:both('omit',1),running:both(0,2)}),[3,3,1,3]);
  assert.deepEqual(masks({...update,edit:both('omit',0),running:both(0)}),[3,3,0,0]);
  assert.deepEqual(masks({...update,path:'save_only',edit:both(0,1)}),[0,3,1,2]);
  assert.deepEqual(masks({...update,running:both(0)}),[0,0,0,0]);
  assert.deepEqual(masks({...update,running:{band24:0}}),[0,0,0,null]);
  assert.deepEqual(masks({...update,edit:{band5:0}}),[null,null,0,2]);
  assert.deepEqual(masks({path:'startup',saved:both(0,1)}),[0,0,1,1]);
  assert.deepEqual(masks({path:'startup',saved:{band5:0}}),[null,null,0,0]);
  // Independent expected results for each initial mask and list membership.
  const unions=[[0,1,2,3],[1,1,3,3],[2,3,2,3],[3,3,3,3]];
  for (const [prior,results] of unions.entries()) {
    for (const [edit,expected] of results.entries()) {
      const c={path:'update',running:both(prior,3-prior),edit:both(edit,3-edit)};
      assert.deepEqual(masks(c),[edit,expected,3-edit,unions[3-prior][3-edit]]);
    }
  }
  input[7]=input[14]=0;
  const zero=roamingControl(input,ap1200).target.requested;
  const off={...active,triggers:0,kEnabled:true,vEnabled:true};
  const fresh={path:'startup',saved:both(0),requested:zero,effective:both(off)};
  const match={savedAfter:0,runningAfter:0,requestedMask:0,effectiveMask:0,
    maskMatchesPrediction:true,radioMatchesRequest:true,radioMatchesGoal:true};
  assert.deepEqual(compare(fresh),{...both(match),bothRadiosMatchGoal:true});
  assert.equal(compare({...update,requested:zero}).band24.maskMatchesPrediction,false);
  assert.deepEqual(compare({...fresh,effective:{band24:off}}),{band24:match,band5:{...match,
    effectiveMask:null,radioMatchesRequest:null,radioMatchesGoal:null},bothRadiosMatchGoal:null});
  for (const key of ['kEnabled','vEnabled','signalRemoval','rateRemoval']) {
    for (const value of [!off[key],null]) {
      const result=compare({...fresh,effective:both(off,{...off,[key]:value})});
      assert.deepEqual(result.band24,match);
      assert.deepEqual([result.band5.radioMatchesRequest,result.band5.radioMatchesGoal,
        result.bothRadiosMatchGoal],Array(3).fill(value===null?null:false));
    }
  }

  const before=['submitted',{event:'action8',status:1},'pass'];
  const visit={event:'measure',ready:true,kickHold:0,retained:true,remaining:0,age:19,phase:1,
    interval:2,rssi:-76,threshold:-75,lowSignal:2,required:3,bssInRange:true,bssRrm:true,
    stationRrm:true,room:true,reference:100,percent:20,tx:15,rx:0,lowTx:2};
  const report={event:'report',fit:true,apUpload:false,retained:true,stationBtm:true,
    vEnabled:true,radioBtm:true,bssInRange:true};
  const policy={event:'policy',signalRemoval:false,rateRemoval:false};
  const held={...visit,remaining:3};
  for (const radio of [1,2]) {
    const name=radio===1?'band24':'band5';
    const replay=(control,...events)=>replayBtm(encode({...row,radio,control,events:[...before,...events]}),ap1200);
    const stale={...fresh,effective:{...fresh.effective,[name]:{...off,triggers:1}}};
    const old=replay(stale,visit);
    assert.equal(old.control[name].radioMatchesRequest,false);
    assert.equal(old.control.bothRadiosMatchGoal,false);
    assert.equal(old.measurement.decision,'queued');
    // The sample describes admission. An earlier periodic sender and a
    // separately blocked local event can coexist in the same history.
    const prior=replay(stale,visit,'measure_submitted',{...direct,dispatched:false});
    assert.equal(prior.measurement.sender,'measure_submitted');
    assert.equal(prior.localMeasurement.eligible,false);
    assert.equal(prior.localMeasurement.sender,null);
    const noK={...fresh,effective:{[name]:{...off,triggers:1,kEnabled:false}}};
    assert.equal(replay(noK,{...visit,rssiUpload:false}).measurement.decision,'gated');
    assert.equal(replay({...fresh,effective:{[name]:{triggers:1}}},visit).measurement.decision,null);
    assert.equal(replay({...fresh,effective:{[name]:{...off,triggers:2}}},visit).measurement.decision,
      radio===1?'no_trigger':'queued');
    // Neither a predicted mask nor a decoded request fills the radio gap.
    const other=radio===1?{band5:off}:{band24:off};
    const gap=replay({...fresh,effective:other},visit);
    assert.deepEqual([gap.stage,gap.measurement.decision,gap.countdown],['unknown',null,null]);
    assert.equal(replay(update,visit).measurement.decision,null);
    assert.equal(replay({...update,effective:both(off)},visit).measurement.decision,'no_trigger');
    assert.equal(replay(fresh,visit).countdown,1);
    const expired=replay(fresh,visit,'pass',policy);
    assert.deepEqual([expired.stage,expired.countdown],['removal_disabled',0]);
    const waiting=replay(fresh,held);
    assert.deepEqual([waiting.measurement.decision,waiting.measurement.sender,
      waiting.measurement.remaining,waiting.countdown],['no_trigger',null,2,2]);
    const quiet=replay(fresh,held,'no_report');
    assert.deepEqual([quiet.report,quiet.measurement.remaining,quiet.countdown],[undefined,1,2]);
    const local=replay(fresh,held,report,'submitted');
    assert.deepEqual([local.report.route,local.report.countdownBefore,local.report.localSender,
      local.countdown,local.measurement.remaining],['local',2,'submitted',3,1]);
    assert.deepEqual([local.report.received88,local.report.received89,local.observedRequest,
      local.matchedResponse,local.targetReassociation,local.serviceContinuity],Array(6).fill(null));
    assert.equal(replay(fresh,held,{...report,apUpload:true}).stage,'upload_path');
    assert.equal(replay(fresh,held,{...report,vEnabled:null}).stage,'unknown');
    assert.deepEqual(replay(fresh,held,'measure_submitted'),bad);
    assert.deepEqual(replay(fresh,{...visit,triggers:0}),bad);
    assert.deepEqual(replay(fresh,{...visit,kEnabled:true}),bad);
    ap1200LocalTests((...events)=>replay(fresh,...events),radio,visit,report,policy);
  }
  const example={...row,control:fresh,events:[...before,held,report,'submitted']};
  const args=['roam-btm','r5010',ap1200];
  const cli=run(args,encode(example));
  assert.equal(cli.status,0);
  assert.deepEqual(JSON.parse(cli.stdout),replayBtm(encode(example),ap1200));
  assert(!cli.stdout.includes(secret));
  const conditional=encode({...example,events:[...before,held,dispatched]});
  const result=run(args,conditional);
  assert.equal(result.status,0);
  assert.deepEqual(JSON.parse(result.stdout),replayBtm(conditional,ap1200));
  for (const build of [...xaps,'xap1800gi-v1-20220704',ap1200+'-other']) {
    assert.deepEqual(replayBtm(encode({control:fresh}),build),bad);
    assert.deepEqual(replayBtm(encode({events:[direct]}),build),bad);
  }
  const withEvent=e=>encode({...row,events:[...before,e]});
  for (const patch of [{source:null},{source:'other'},{source:'signal',record:'zero'},
    {source:'receive',dispatched:true},{wasInactive:true},{record:'idle'},{dispatched:1},{buffer:0}])
    assert.deepEqual(replayBtm(withEvent({...direct,...patch}),ap1200),bad);
  const invalid=run(args,withEvent({...dispatched,station:secret}));
  assert.equal(invalid.status,2);
  assert.deepEqual(JSON.parse(invalid.stdout),bad);
  assert.equal(invalid.stderr,'');
  for (const control of [[],{path:'other'},{...fresh,edit:both(0)},{...fresh,running:both(3)},
    {saved:both(1)},{...update,edit:both('')},{...update,running:both(-1)},
    {...fresh,requested:{...zero,band5:{triggers:4}}},{...fresh,effective:{band24:{kEnabled:1}}},
    {...fresh,effective:{band5:{station:secret}}},{...fresh,requested:{tail:secret}}]) {
    assert.deepEqual(replayBtm(encode({control}),ap1200),bad);
  }
  const rejected=run(args,encode({...example,control:{...fresh,requested:{tail:secret}}}));
  assert.equal(rejected.status,2);
  assert.deepEqual(JSON.parse(rejected.stdout),bad);
  assert.equal(rejected.stderr,'');
}

function ap1200MeasurementTests(steps,pending,radio,off,secret) {
  const refusal={event:'action8',status:1};
  const before=['submitted',refusal,'pass'];
  const original={...pending,action8:'default_return',countdown:2};
  const signal={event:'measure',ready:true,kickHold:0,roamHold:0,retained:true,remaining:0,
    age:19,phase:1,interval:2,triggers:1,rssi:-76,threshold:-75,lowSignal:2,required:3,
    bssInRange:true,kEnabled:true,bssRrm:true,stationRrm:true,room:true};
  const check=(changes,...later)=>steps(...before,{...signal,...changes},...later);
  const queued={countdownBefore:2,trigger:'signal',decision:'queued',sender:null,remaining:3,
    retained:true,collection:null,received88:null,received89:null};
  const waiting={...original,measurement:queued};
  const sent={...queued,sender:'measure_submitted'};
  const local={event:'report',fit:true,apUpload:false,retained:true,stationBtm:true,
    vEnabled:true,radioBtm:true,bssInRange:radio===2?true:undefined};
  const restart=check({},'measure_submitted',local,'submitted');
  assert.deepEqual(check({}),waiting);
  assert.deepEqual(check({},'measure_submitted'),{...waiting,measurement:sent});
  assert.deepEqual(restart,{...original,countdown:3,measurement:{...sent,remaining:2},
    report:{countdownBefore:2,route:'local',localSender:'submitted',collection:null,
      selectionCountAfterCollection:null,received88:null,received89:null}});
  assert.deepEqual(check({},'measure_submitted','no_report',local,'submitted'),
    {...restart,measurement:{...sent,remaining:1}});
  assert.deepEqual(check({},'measure_submitted',local,'buffer_failed'),
    {...restart,report:{...restart.report,localSender:'buffer_failed'}});
  for (const sender of ['dispatch_blocked','measure_buffer_failed'])
    assert.deepEqual(check({},sender),{...waiting,measurement:{...queued,sender}});
  const upload=check({},'measure_submitted',{event:'report',fit:true,apUpload:true},'row_copied','received88');
  assert.deepEqual(upload,{...original,stage:'received88',measurement:{...sent,remaining:0,retained:false},report:{
    countdownBefore:2,route:'upload',localSender:null,collection:'row_copied',
    selectionCountAfterCollection:0,received88:true,received89:null}});
  assert.deepEqual(check({},'received89'),{...waiting,stage:'new_selection',countdown:null,
    measurement:{...queued,received89:true}});
  assert.deepEqual(steps('submitted',{...refusal,status:0},'pass',signal),waiting);
  assert.deepEqual(steps('submitted','pass',signal),{...waiting,action8:null});

  // A measurement scheduled before the last BTM check holds it at one.
  // With no trigger the same visit proceeds to the weak-client check.
  const last=(...events)=>steps(...before,'pass',...events);
  assert.deepEqual(last(signal),{...waiting,countdown:1,measurement:{...queued,countdownBefore:1}});
  const expired=last({...signal,age:18},off);
  assert.deepEqual([expired.stage,expired.countdown,expired.measurement.retained],
    ['removal_disabled',0,true]);
  const after=(changes,...later)=>last('pass',off,{...signal,...changes},...later);
  assert.deepEqual(after({},'measure_submitted',local,'submitted'),{...restart,policyCheck:'countdown',
    measurement:{...restart.measurement,countdownBefore:0},report:{...restart.report,countdownBefore:0}});
  assert.deepEqual(check({roamHold:1800}),waiting);
  assert.equal(after({roamHold:1}).measurement.decision,'roam_hold');
  assert.equal(after({roamHold:null}).stage,'unknown');
  assert.deepEqual(check({roamHold:null}),waiting);
  for (const [changes,decision] of [[{ready:false},'not_ready'],[{kickHold:1},'kick_hold'],
    [{bssInRange:false},'bss_out_of_range']]) {
    assert.deepEqual(check(changes),{...original,measurement:{...queued,decision,remaining:0,
      trigger:changes.bssInRange===false?'signal':null}});
  }

  function decision(changes,reason,count,trigger=null) {
    const out=check(changes);
    assert.deepEqual([out.measurement?.decision,out.measurement?.trigger,out.countdown],
      [reason,trigger,count]);
  }
  decision({phase:0},'interval',1);
  decision({phase:255,interval:1},'interval',1);
  decision({age:18},'spacing',1);
  decision({lowSignal:1},'no_trigger',1,'none');
  decision({rssi:-75},'no_trigger',1,'none');
  decision({rssi:-97,threshold:-95},'no_trigger',1,'none');
  decision({rssi:-97,threshold:-94},'queued',2,'signal');
  decision({triggers:0},'no_trigger',1,'none');
  decision({triggers:0,age:0},'no_trigger',1,'none');
  decision({room:false,rssiUpload:true},'queue_full',1,'signal');
  decision({stationRrm:false,attempts:1},'queued',2,'signal');
  decision({stationRrm:true,attempts:2},'queued',2,'signal');
  for (const gate of [{kEnabled:false},{bssRrm:false},{stationRrm:false,attempts:2}]) {
    decision({...gate,rssiUpload:false},'gated',1,'signal');
    const fallback=check({...gate,rssiUpload:true});
    assert.deepEqual(fallback,{...original,measurement:{...queued,decision:'report_only',
      remaining:0,retained:null,retainedBeforeCollection:true,collection:'due'}});
    const unknown=check(gate);
    assert.deepEqual([unknown.stage,unknown.countdown,unknown.measurement.decision],
      ['unknown',null,'gated']);
  }
  const rates={triggers:2,reference:103,percent:20,tx:20,rx:0,lowTx:2,lowRx:0};
  for (const values of [rates,{...rates,tx:0,rx:20,lowTx:0,lowRx:2},
    {...rates,triggers:3,lowSignal:1},{...rates,rssi:-66}]) {
    if (radio===2) decision(values,'queued',2,'rate');
    else decision(values,'no_trigger',1,'none');
  }
  for (const values of [{tx:21},{tx:0},{lowTx:1},{rssi:-65},{lowTx:1,lowRx:1,rx:20}])
    decision({...rates,...values},'no_trigger',1,'none');
  decision({...rates,triggers:3},'queued',2,'signal');
  for (const key of ['tx','reference','percent','lowTx']) {
    const result=check({...rates,[key]:null});
    if (radio===2) assert.equal(result.stage,'unknown');
    else assert.equal(result.measurement.decision,'no_trigger');
  }

  // A complete visit with no fresh marker is positive evidence. Missing
  // observations cannot stand in for the countdown or the collector.
  const empty=['measure_submitted','no_report','no_report','no_report'];
  const due={...sent,remaining:0,retained:null,retainedBeforeCollection:true,collection:'due'};
  assert.deepEqual(check({},...empty),{...original,measurement:due});
  assert.deepEqual(check({},...empty,'received88'),{...original,measurement:{...due,received88:true}});
  assert.deepEqual(check({},'measure_submitted','gap'),{...original,stage:'unknown',countdown:null,measurement:sent});
  assert.deepEqual(check({phase:0,remaining:2}),{...original,
    measurement:{...queued,decision:'interval',trigger:null,remaining:1}});
  assert.deepEqual(check({remaining:1}),waiting);
  for (const collection of ['row_copied','row_skipped']) {
    const cleared={...due,retained:false,collection};
    assert.deepEqual(check({},...empty,collection),{...original,measurement:cleared});
    assert.equal(check({},...empty,collection,{...local,retained:false}).stage,'no_candidates');
    assert.deepEqual(check({},...empty,collection,local),bad);
    assert.deepEqual(check({},...empty,collection,'pass'),bad);
    // Local BTM submission does not cancel the measurement countdown.
    // Collection can clear the list even with a new three still pending.
    assert.deepEqual(check({},'measure_submitted',local,'submitted','no_report','no_report',collection),
      {...restart,measurement:cleared});
    assert.deepEqual(check({},'measure_submitted','no_report','no_report',local,'submitted',collection),
      {...restart,measurement:cleared});
  }
  const result=check({},...empty,'row_copied','received88','received89');
  assert.deepEqual(result,{...original,stage:'new_selection',countdown:null,measurement:{
    ...due,retained:false,collection:'row_copied',received88:true,received89:true}});
  const missed={...due,retained:true,collection:'row_missed'};
  assert.deepEqual(check({},...empty,'row_missed','pass'),{...original,countdown:1,measurement:missed});
  assert.deepEqual(check({},...empty,'row_missed','pass',local,'submitted'),
    {...restart,measurement:missed,report:{...restart.report,countdownBefore:1}});
  assert.deepEqual(check({},...empty,'row_missed',local),bad);
  assert.deepEqual(check({},'measure_submitted',local,'submitted','pass'),bad);
  assert.deepEqual(check({},'measure_submitted',local,'submitted','no_report','no_report','row_missed','pass'),
    {...restart,measurement:missed,countdown:2});
  assert.deepEqual(check({retained:false},local),bad);
  assert.equal(check({retained:false},{...local,retained:false}).stage,'no_candidates');
  for (const key of ['ready','kickHold','age','phase','interval','triggers','rssi','threshold',
    'lowSignal','required','bssInRange','stationRrm','kEnabled','bssRrm','room']) {
    for (const value of [null,undefined]) {
      const out=check({[key]:value});
      assert.deepEqual([out.stage,out.countdown,out.measurement.decision,out.measurement.sender],
        ['unknown',null,null,null]);
    }
  }
  assert.equal(check({age:18,remaining:null}).stage,'unknown');
  assert.equal(check({age:18,retained:null}).stage,'unknown');
  assert.deepEqual(check({remaining:null}),waiting);
  assert.equal(check({retained:null},'measure_submitted',{...local,retained:null}).stage,'unknown');
  for (const patch of [{ready:1},{room:secret},{station:secret},{rssi:-129},{triggers:4},{lowTx:4},
    {remaining:5},{phase:256},{age:21},{tx:-1},{rx:65536},{kickHold:7201},{roamHold:1801}])
    assert.deepEqual(check(patch),bad);
  for (const events of [[signal],['pass'],['row_copied'],['received88'],['no_report','measure_submitted'],
    ['measure_submitted','dispatch_blocked'],[...empty,'no_report'],[...empty,'row_skipped','received88'],
    ['received89','measure_submitted'],['received89','received89']])
    assert.deepEqual(check({},...events),bad);
  assert.deepEqual(check({kickHold:1},'measure_submitted'),bad);
  assert.deepEqual(steps(signal),bad);
  assert.deepEqual(steps(...before,'no_report'),bad);
  return [...before,signal,'measure_submitted',local,'submitted'];
}

function ap1200ReportTests(steps,pending,radio,off,secret) {
  const refusal={event:'action8',status:1};
  const before=['submitted',refusal,'pass'];
  const original={...pending,action8:'default_return',countdown:2};
  const report={event:'report',fit:true,apUpload:true};
  const gates={stationBtm:true,vEnabled:true,radioBtm:true,bssInRange:radio===2?true:undefined};
  const local={...report,fit:false,retained:true,...gates};
  const observe=(e,...later)=>steps(...before,e,...later);
  const trace={countdownBefore:2,route:null,localSender:null,collection:null,
    selectionCountAfterCollection:null,received88:null,received89:null};
  const unresolved={...original,stage:'unknown',countdown:null,report:trace};
  const upload={...original,stage:'upload_path',report:{...trace,route:'upload'}};
  const builder={...original,stage:'local_builder',report:{...trace,route:'local'}};
  const restarted={...original,countdown:3,report:{...builder.report,localSender:'submitted'}};
  // Control with the original countdown only. A refusal is neither a gate
  // nor a source of the effective settings.
  assert.deepEqual(steps(...before),original);
  for (const fit of [true,false,null,undefined]) for (const apUpload of [true,false,null,undefined]) {
    const e={...report,fit,apUpload};
    if (fit===false || apUpload===false) {
      assert.deepEqual(observe(e),{...unresolved,report:builder.report});
      assert.deepEqual(observe({...e,...gates,retained:true}),builder);
      assert.deepEqual(observe({...e,...gates,retained:true},'submitted'),restarted);
    } else assert.deepEqual(observe(e),fit && apUpload ? upload : unresolved);
  }
  assert.deepEqual(observe({event:'report'}),unresolved);
  assert.deepEqual(observe({...local,retained:false}),{...builder,stage:'no_candidates'});
  assert.deepEqual(observe({...local,retained:null}),{...unresolved,report:builder.report});
  for (const gate of ['vEnabled','radioBtm','stationBtm']) {
    assert.deepEqual(observe({...local,[gate]:undefined}),{...unresolved,report:builder.report});
    const closedGate={...local,[gate]:false};
    const fallback={...builder,stage:'removal_check',policyCheck:'report'};
    assert.deepEqual(observe(closedGate),fallback);
    assert.deepEqual(observe(closedGate,off),{...fallback,stage:'removal_disabled'});
    assert.deepEqual(observe(closedGate,{...off,signalRemoval:true}),
      {...fallback,stage:'later_policy',countdown:null});
  }
  if (radio===2) {
    assert.deepEqual(observe({...local,bssInRange:false}),{...builder,stage:'bss_out_of_range'});
    assert.deepEqual(observe({...local,bssInRange:null}),{...unresolved,report:builder.report});
  }
  assert.deepEqual(observe(local,'buffer_failed'),
    {...restarted,report:{...builder.report,localSender:'buffer_failed'}});
  assert.deepEqual(observe(local,'submitted','held','pass'),{...restarted,countdown:2});
  assert.deepEqual(observe(local,'submitted','pass','pass','pass',off),
    {...restarted,stage:'removal_disabled',policyCheck:'countdown',countdown:0});
  // A quiet end to the first countdown does not block a later local request.
  assert.deepEqual(steps(...before,'pass','pass',off,local,'submitted'),
    {...restarted,policyCheck:'countdown',report:{...restarted.report,countdownBefore:0}});
  assert.deepEqual(steps('submitted',{...refusal,status:0},'pass',local,'submitted'),restarted);
  assert.deepEqual(steps('submitted','pass',local,'submitted'),{...restarted,action8:null});
  assert.deepEqual(observe(local,'gap'),{...unresolved,report:builder.report});

  // Reaching collection does not establish receipt, selection or another
  // BTM. The original request and its exclusion attempt stay separate.
  const copied={...upload,stage:'row_copied',
    report:{...upload.report,collection:'row_copied',selectionCountAfterCollection:0}};
  const received={...copied,stage:'received88',report:{...copied.report,received88:true}};
  const newRow=out=>({...out,stage:'new_selection',countdown:null,report:{...out.report,received89:true}});
  assert.deepEqual(observe(report,'row_skipped'),
    {...upload,stage:'row_skipped',report:{...upload.report,collection:'row_skipped',selectionCountAfterCollection:0}});
  assert.deepEqual(observe(report,'row_copied'),copied);
  assert.deepEqual(observe(report,'row_copied','gap'),{...copied,stage:'unknown',countdown:null});
  assert.deepEqual(observe(report,'row_copied','received88'),received);
  assert.deepEqual(observe(report,'received88'),{...received,report:{...upload.report,received88:true}});
  assert.deepEqual(observe({event:'report'},'received88'),
    {...unresolved,stage:'received88',report:{...trace,received88:true}});
  assert.deepEqual(observe(report,'row_copied','received88','received89'),newRow(received));
  assert.deepEqual(observe(report,'received89'),newRow(upload));
  assert.deepEqual(observe({event:'report'},'received89'),newRow(unresolved));
  assert.deepEqual(observe(local,'submitted','received89'),newRow(restarted));
  assert.deepEqual(steps(...before,'gap',report),{...original,stage:'unknown',countdown:null});
  assert.deepEqual(steps('submitted','held',refusal,report),
    {...upload,countdown:3,report:{...upload.report,countdownBefore:3}});
  for (const invalid of [[report,'submitted'],[report,'row_skipped','received88'],
    [report,'received88','received88'],[report,'received89','submitted'],[report,'received89','received89'],
    [local,'received88'],[local,'submitted',report],[{...local,retained:false},'submitted'],
    [{...local,apUpload:1}],[{...report,fit:25}],[{...report,join:true}],[{...report,station:secret}]])
    assert.deepEqual(steps(...before,...invalid),bad);
  assert.deepEqual(steps(report),bad);
  assert.deepEqual(steps(...before,'received89'),bad);
}

function ap1200Tests(run,secret,xaps) {
  const args=['roam-btm','r5010',ap1200];
  assert.equal(btmPath(ap1200),'radio_countdown');
  assert.equal(btmRefusal(ap1200),'wnm_default_return');
  const row={localAp:true,radio:2,maxRadios:2,channels:[36,14,149,52,100,165],
    context:'fresh_ac',rowDelivered:true,stationReady:true,configReady:true,
    stationBtm:true,vEnabled:true,radioBtm:true,bssInRange:true,exclusionEnabled:false};
  const replay=patch=>replayBtm(encode({...row,...patch}),ap1200);
  ap1200ControlTests(run,row,secret,xaps);
  const off={event:'policy',signalRemoval:false,rateRemoval:false};
  const candidates=[{operatingClass:115,phy:9,preference:128},{operatingClass:81,phy:7,preference:128},
    {operatingClass:125,phy:9,preference:128}];
  const request={mode:3,disassociationTimer:0,validityInterval:255,candidates};
  const ready={status:'simulated',stage:'builder',storedCandidates:6,projectedRequest:request,
    exclusionOnReturn:false,sender:null,countdown:null,action8:null,policyCheck:null,
    responseMarker:null,finishWouldMarkSuccess:null,observedRequest:null,matchedResponse:null,
    targetReassociation:null,serviceContinuity:null};
  const pending={...ready,stage:'pending',sender:'submitted',countdown:3};
  for (const radio of [1,2]) {
    const band={radio,bssInRange:radio===2?true:undefined};
    const steps=(...events)=>replay({...band,events});
    ap1200ReportTests(steps,pending,radio,off,secret);
    const sequence=ap1200MeasurementTests(steps,pending,radio,off,secret);
    const restart=run(args,encode({...row,...band,events:sequence}));
    assert.equal(restart.status,0);
    assert.deepEqual(JSON.parse(restart.stdout),steps(...sequence));
    const events=['submitted',{event:'action8',status:1},'pass',
      {event:'report',fit:true,apUpload:true},'row_copied','received88'];
    const example=run(args,encode({...row,...band,exclusionEnabled:true,events}));
    assert.equal(example.status,0);
    assert.deepEqual(JSON.parse(example.stdout),{...pending,exclusionOnReturn:true,stage:'received88',
      action8:'default_return',countdown:2,report:{route:'upload',countdownBefore:2,localSender:null,
        collection:'row_copied',selectionCountAfterCollection:0,received88:true,received89:null}});
    assert.deepEqual(steps(),ready);
    for (const size of [1,2,3,4,5,6]) {
      const result=replay({...band,channels:row.channels.slice(0,size)});
      assert.deepEqual(result,{...ready,storedCandidates:size,projectedRequest:{
        ...request,mode:size===2?2:3,candidates:candidates.slice(0,size)}});
    }
    assert.deepEqual(replay({...band,channels:[52,165,169]}).projectedRequest.candidates,
      [{operatingClass:0,phy:9,preference:128},candidates[2],{operatingClass:0,phy:0,preference:128}]);
    assert.deepEqual(steps('submitted'),pending);
    assert.deepEqual(steps('buffer_failed'),{...pending,sender:'buffer_failed'});
    // The sender result does not guard the counter write. No response is
    // necessary to reach the local check and no pass invokes a retry.
    const passes=['pass','pass','pass'];
    const checked={...pending,stage:'removal_check',policyCheck:'countdown',countdown:1};
    const closed={...checked,stage:'removal_disabled',countdown:0};
    assert.deepEqual(steps('submitted',...passes),checked);
    assert.deepEqual(steps('submitted',...passes,off),closed);
    assert.deepEqual(steps('buffer_failed',...passes,off),{...closed,sender:'buffer_failed'});
    // The ordinary dispatcher has no status reader. A gap in status alone
    // does not imply a gap in our observations of the radio countdown.
    for (const status of [0,1,8,null,undefined]) {
      const response={event:'action8',status};
      const local={...pending,action8:'default_return'};
      const trace=['submitted',response];
      assert.deepEqual(steps(...trace),local);
      assert.deepEqual(steps(...trace,'held'),local);
      assert.deepEqual(steps(...trace,'pass','held'),{...local,countdown:2});
      assert.deepEqual(steps('submitted','pass','pass',response),{...local,countdown:1});
      assert.deepEqual(steps(...trace,'gap'),{...local,stage:'unknown',countdown:null});
      if (status==null) continue;
      const cli=run(args,encode({...row,...band,events:[...trace,...passes,off]}));
      assert.equal(cli.status,0);
      assert.deepEqual(JSON.parse(cli.stdout),{...closed,action8:'default_return'});
    }
    assert.deepEqual(steps('submitted',...Array(11).fill('held'),...passes,off),closed);
    const unresolved={...checked,stage:'later_policy',countdown:null};
    for (const signalRemoval of [true,null,undefined])
      assert.deepEqual(steps('submitted',...passes,{...off,signalRemoval}),unresolved);
    for (const rateRemoval of [true,null,undefined])
      assert.deepEqual(steps('submitted',...passes,{...off,rateRemoval}),radio===2?unresolved:closed);
    for (const gate of ['stationBtm','vEnabled','radioBtm']) {
      const fallback={...ready,stage:'removal_check',projectedRequest:null,policyCheck:'immediate'};
      assert.deepEqual(replay({...band,[gate]:false}),fallback);
      assert.deepEqual(replay({...band,[gate]:false,events:[off]}),{...fallback,stage:'removal_disabled'});
    }
  }
  for (const [patch,stage] of [[{localAp:false},'other_ap'],[{radio:3},'radio_out_of_range'],
    [{channels:[]},'no_selection'],[{rowDelivered:false},'handoff_failed'],
    [{stationReady:false},'no_station'],[{configReady:false},'no_config'],
    [{context:'other'},'outside_ac_path'],[{context:'overlap'},'unknown'],
    [{radio:3,maxRadios:3},'unknown'],[{bssInRange:false},'bss_out_of_range']]) {
    const result=replay(patch);
    assert.equal(result.stage,stage);
    assert.equal(result.projectedRequest,null);
    assert.equal(result.countdown,null);
  }
  for (const field of Object.keys(row).filter(k=>k!=='exclusionEnabled'))
    for (const value of [null,undefined]) assert.equal(replay({[field]:value}).stage,'unknown');
  assert.equal(replay({configReady:false}).storedCandidates,6);
  assert.equal(replay({stationReady:false}).storedCandidates,null);
  assert.deepEqual(replay({exclusionEnabled:null}),{...ready,exclusionOnReturn:null});
  assert.equal(replay({rowDelivered:false,exclusionEnabled:true}).exclusionOnReturn,true);
  assert.equal(replay({localAp:false,exclusionEnabled:true}).exclusionOnReturn,null);
  assert.equal(replay({channels:[],exclusionEnabled:true}).exclusionOnReturn,null);
  assert.deepEqual(replay({events:['submitted'],exclusionEnabled:true}),{...pending,exclusionOnReturn:true});
  for (const build of xaps) assert.deepEqual(replayBtm(encode(row),build),bad);
  for (const events of [['pass'],['submitted','submitted'],['submitted','timeout'],['submitted','queued'],
    ['submitted','finish'],['submitted','pass',off],['submitted','pass','pass','pass','pass'],
    ['submitted',{event:'action8',status:9}],['submitted',{event:'action8',status:1,token:secret}],
    [{event:'policy',signalRemoval:1}],['submitted',...Array(16).fill('held')],[null]])
    assert.deepEqual(replay({events}),bad);
  for (const patch of [{channels:Array(7).fill(1)},{channels:[256]},{radio:0},{rowDelivered:1},
    {stationMask:3},{station:secret},{events:['submitted',{source:'current',handlerReady:true,status:1}]}])
    assert.deepEqual(replay(patch),bad);
  assert.equal(replayBtm(Buffer.from(JSON.stringify(row).padEnd(limit)),ap1200).stage,'builder');
  for (const input of [JSON.stringify(row).padEnd(limit+1),encode({...row,token:secret}),
    encode({...row,events:['submitted',{event:'measure',station:secret}]}),
    encode({...row,events:['submitted',{event:'report',station:secret}]}),'[']) {
    const cli=run(args,input);
    assert.equal(cli.status,2);
    assert.deepEqual(JSON.parse(cli.stdout),bad);
  }
  assert.deepEqual(JSON.parse(run(args,'').stdout),{status:'missing'});
  assert.equal(run(['roam-btm','r488',ap1200],encode(row)).status,1);
}

module.exports=function tests(run,secret,builds) {
  ap1200Tests(run,secret,builds);
  // One selected station row, ordered by the AC. None of the AP-local
  // conditions below can be recovered from the selection itself.
  const fixture={localAp:true,radio:1,maxRadios:2,channels:[36,1,149,52,100,14],
    stationFound:true,context:'fresh_ac',stationMask:3,vEnabled:true,servingBss:true,events:[]};
  assert.deepEqual(replayBtm(encode(fixture),ap1200),bad);
  const accepted={source:'current',handlerReady:true,status:0};
  const refused={...accepted,status:1};
  const candidates=[{operatingClass:115,preference:255},{operatingClass:81,preference:254},
    {operatingClass:125,preference:253}];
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
    assert.deepEqual(steps('submitted',refused,{event:'measure',ready:true}),bad);
    assert.deepEqual(steps('submitted',refused,'measure_submitted'),bad);
    assert.deepEqual(steps('submitted',refused,{event:'report',fit:true,apUpload:true}),bad);
    assert.deepEqual(steps('submitted',refused,'received89'),bad);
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
    ap1200+'-other','ap306i-v3-20200813',gi+'-other',secret]) {
    assert.equal(btmPath(unreviewed),null);
    assert.equal(btmRefusal(unreviewed),null);
    assert.deepEqual(replayBtm(encode(fixture),unreviewed),bad);
    assert.equal(run(['roam-btm','r5010',unreviewed],encode(fixture)).status,1);
  }
  for (const wrong of [['roam-btm','r488',gi],['roam-btm','r488',standard],
    ['roam-btm','r5010'],[...args,secret]]) assert.equal(run(wrong,encode(fixture)).status,1);
};
