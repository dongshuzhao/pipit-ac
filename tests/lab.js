// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { observer, movements, prepareTrigger, replayStations, roamingControl, roamingJoin, roamingScope, roamingSetup, roamingTrigger, roamingResult } = require('../tools/lab');
const { summarize } = require('../tools/lab-pcap');

const dir = fs.mkdtempSync('/tmp/pipit-lab-');
const secret = 'private-fixture';
const state = {
  allowlist_active:true, temporary_blocks:[{mac:secret,seconds:40}],
  instance: secret, discovery_only: false, counters: { discovery_requests: 3, discovery_responses: 1 },
  devices: [{ identity: secret, driver: 'legacy', phase: 'run', connected: true,
    transport: { version: 'DTLSv1.2' }, status: 'adopted', provision_status: 'confirmed',
    scheduled_off:['radio1_wlan1',secret], schedule_deferred:true,
    recovery:{set:[secret],delete:['radio2_wlan1'],ready:false},
    declined_requests: 2, provision_failure: {step:'wireless',slot:secret,completed:2,skipped:1,code:3},
    capabilities:{source:secret,model_id:secret},invalid_capabilities:2,
    rate_history:[[123,3,5]],reconciliation:[{slot:'radio1_wlan1',action:'set',result:'confirmed',desired:true,reported_clients:0},
      {slot:secret,action:secret,result:secret,reported_clients:secret}],
    radios:[{radio:1,configured_power:"6",channel_match:false,channel:secret},{radio:2,channel_match:secret}],
    apply_slots: { radio1_wlan1: { ssid: secret, op: 'set', code: 0, state: 'confirmed' },
      radio2_wlan3: { ssid: secret, op: 'set', code: 0, state: 'confirmed' } },
    multi_link_requests: [{ mld: secret, station: secret, links: [{peer:secret},{peer:secret}] }],
    statistics: { age: 3, radios: [{ channel: secret }], wlans: [{ name: secret }] },
    stations: [{ signal_age:7,movement:{ap:secret,count:2,slot:'radio2_wlan1'},alternative_slot:secret,mac: secret, name: secret, slot: 'radio1_wlan1', mapped: true, evidence: 'join' }] }]
};
function run(args, input) {
  fs.writeFileSync(dir + '/stdin', input || '');
  const fd = fs.openSync(dir + '/stdin', 'r');
  const r = spawnSync(process.execPath, ['tools/lab.js', ...args], {
    encoding: 'utf8', timeout: 15000, stdio: [fd, 'pipe', 'pipe'],
    env: { ...process.env, PATH: dir + ':' + process.env.PATH }
  });
  fs.closeSync(fd);
  if (r.error) throw r.error;
  assert(!(r.stdout + r.stderr).includes(secret));
  return r;
}
const wifi5Build='ap1200gi-v3-20200812';
const xapBuilds=['xap1800gi-v1-20211202','xap1807gc-v1-20211202',
  'xap3000gi-v1-20211209','xap3000gi-v2-20230209'];

function stationLifetimes() {
  const json=events=>JSON.stringify({events});
  const simulate=(events,inactiveLimit,build=xapBuilds[0])=>
    replayStations(Buffer.from(JSON.stringify({events,inactiveLimit})),build);
  const example=[[0,0,'associate',1],[299,0,'repeat',2],[300,0,'check'],
    [301,0,'readFailed'],[301,0,'check'],[302,0,'refresh',2],[302,0,'check']];
  for (const build of xapBuilds) {
    // The temporary read and its early failure leave both bits and age
    // alone. An actual refresh can clear RRM and set BTM in one copy.
    assert.deepEqual(simulate(example,undefined,build),{
      status:'simulated',evidence:'synthetic_station_checks_only',build,
      checks:{total:3,absent:0,detached:0,unknown:0,initialized:0,written:1,retained:2,
        rrmSet:2,btmSet:1,mboSet:0,retainedRrmSet:2,retainedBtmSet:0},
      repeats:{compared:1,rrmChanged:1,btmChanged:1},
      maintenanceIfRun:{refresh:1,remove:0,skip:2,unknown:0},
      timerActive:null,eligibility:null,report:null,advertisement:null,action:null,outcome:null
    });
  }

  // A probe can delay the next refresh check. Even a due check does
  // not run a query. The next normal association replaces all bits.
  const probe=simulate([[0,1,'associate',7],[300,1,'probe'],[600,1,'check'],
    [601,1,'check'],[602,1,'associate',0],[602,1,'check']]);
  assert.deepEqual(probe.maintenanceIfRun,{refresh:1,remove:0,skip:2,unknown:0});
  assert.equal(probe.checks.written,1);
  assert.equal(probe.checks.retained,2);
  for (const key of ['rrmSet','btmSet','mboSet','retainedRrmSet','retainedBtmSet'])
    assert.equal(probe.checks[key],2);

  // Two independent records. Neither a matched departure nor confirmed
  // timeout detachment clears the stored mask. A missing timeout result
  // is different from both. A list bind without history cannot fill it in.
  for (const end of ['depart','refreshDetached']) {
    const path=[[0,0,'associate',3],[0,7,'associate',4],[10,0,end],
      [40,0,'check'],[41,0,'check'],[42,0,'listBind'],[42,0,'check'],
      [43,7,'refreshFailed'],[43,7,'check'],[44,7,'listBind'],[44,7,'check']];
    const {checks,maintenanceIfRun}=simulate(path,30);
    assert.deepEqual(checks,{total:5,absent:0,detached:2,unknown:2,initialized:0,written:0,
      retained:1,rrmSet:1,btmSet:1,mboSet:0,retainedRrmSet:1,retainedBtmSet:1});
    assert.deepEqual(maintenanceIfRun,{refresh:0,remove:1,skip:3,unknown:1});
    assert.equal(simulate(path).maintenanceIfRun.unknown,3);
    assert.equal(simulate(path,60).maintenanceIfRun.remove,0);
  }

  // Explicit deletion, list allocation, probe allocation and reuse of
  // an anonymous track all start clean. The other track is unaffected.
  const reuse=simulate([[0,0,'associate',7],[0,1,'associate',2],
    [1,0,'delete'],[1,0,'check'],[2,0,'listBind'],[2,0,'check'],
    [3,0,'refresh',7],[4,0,'depart'],[5,0,'allocate'],[5,0,'check'],
    [6,0,'listBind'],[6,0,'check'],[7,1,'check']]);
  assert.deepEqual(reuse.checks,{total:5,absent:1,detached:1,unknown:0,initialized:2,written:1,
    retained:0,rrmSet:0,btmSet:1,mboSet:0,retainedRrmSet:0,retainedBtmSet:0});
  const gap=simulate([[0,0,'associate',7],[0,1,'associate',4],[1,0,'gap'],
    [2,0,'repeat',7],[2,0,'check'],[2,1,'check'],[3,'gap'],[3,1,'check'],
    [4,0,'listBind'],[4,0,'check'],[5,0,'refresh',0],[5,0,'check']]);
  assert.equal(gap.repeats.compared,0);
  assert.equal(gap.checks.unknown,3);
  assert.equal(gap.checks.mboSet,1);
  assert.equal(gap.checks.written,2);
  assert.equal(gap.checks.rrmSet+gap.checks.btmSet,0);
  assert.equal(simulate([[0,0,'check']]).checks.unknown,1);

  // Only explicit events change state. A whole day, the maximum
  // replay interval, cannot establish a sweep, expiry or delivery.
  const day=simulate([[0,2,'associate',3],[0,3,'associate',0],[0,3,'depart'],
    [86400,2,'check'],[86400,3,'check'],[86400,2,'check']],30);
  assert.equal(day.checks.detached,1);
  assert.equal(day.checks.written,2);
  assert.equal(day.checks.btmSet,2);
  assert.deepEqual(day.maintenanceIfRun,{refresh:2,remove:1,skip:0,unknown:0});

  const check=[86400,7,'check'];
  assert.equal(simulate(Array(128).fill(check)).checks.total,128);
  const bad={status:'unsupported'};
  for (const invalid of [[null],Array(129).fill(check),[check,[0,7,'check']],
       [[0,8,'check']],[[86401,0,'check']],[[0,0,'associate',8]],[[0,0,'repeat']],
       [[0,0,'check',1]],[[0,0,'probe',secret]],[[0,0,'allocate'],[1,0,'refresh',3]],
       [[0,0,'associate',1],[0,0,'listBind']],[[0,0,'delete'],[0,0,'repeat',2]]])
    assert.deepEqual(simulate(invalid),bad);
  assert.deepEqual(simulate([check],-1),bad);
  assert.deepEqual(simulate([[0,0,'associate',3]]),{status:'missing'});
  assert.deepEqual(replayStations(Buffer.alloc(0),xapBuilds[0]),{status:'missing'});
  const args=['roam-station',xapBuilds[0]];
  for (const build of [wifi5Build,'r5010','r488','xap1800gi-v1-20220704',undefined])
    assert.deepEqual(replayStations(Buffer.from(json(example)),build),bad);
  const padded=json(example).padEnd(4096);
  const ok=run(args,padded);
  assert.equal(ok.status,0);
  assert.deepEqual(JSON.parse(ok.stdout),simulate(example));
  for (const input of [padded+' ', '{', json([...example,[303,0,secret]]),
       JSON.stringify({events:example,priorChecks:[secret]})]) {
    const result=run(args,input);
    assert.equal(result.status,2);
    assert.deepEqual(JSON.parse(result.stdout),bad);
  }
  assert.equal(run(['roam-station',wifi5Build],json(example)).status,1);
  assert.equal(run([...args,secret],json(example)).status,1);
}

function setupChanges(control) {
  const unknown={eligibility:null,applied:null,advertisement:null,action:null,outcome:null};
  const bad={status:'unsupported'}, missing={status:'missing'};
  // Join flags use four network-order words. Bit 18 and the two
  // recipient filters must not be taken from each other or from 81.
  const join=Buffer.alloc(20);
  join.set([0,50,0,16]);
  const joinResult={status:'decoded',evidence:'r5010_join_flags_only',
    ft18:false,control25:false,extra53:false,...unknown};
  for (let i=0;i<128;i++) {
    const flag=Buffer.from(join);
    flag[4+4*Math.floor(i/32)+3-Math.floor(i%32/8)]=1<<(i%8);
    assert.deepEqual(roamingJoin(flag),{...joinResult,ft18:i===18,control25:i===25,extra53:i===53});
  }
  assert.deepEqual(roamingJoin(join),joinResult);
  const combined=Buffer.from(join);
  combined[4]=0x02; // word zero, bit 25
  combined[8+1]=0x20; // word one, bit 21
  assert.deepEqual(roamingJoin(combined),{...joinResult,control25:true,extra53:true});
  combined[5]=0x04;
  assert.deepEqual(roamingJoin(combined),{...joinResult,ft18:true,control25:true,extra53:true});
  assert.deepEqual(roamingJoin(Buffer.alloc(0)),missing);
  for (const input of [join.subarray(4),join.subarray(0,19),Buffer.concat([join,join]),
       Buffer.from(join).fill(81,1,2),Buffer.from(join).fill(15,3,4),control])
    assert.deepEqual(roamingJoin(input),bad);
  const joinArgs=['roam-join','r5010'];
  join.write(secret,4);
  const flags=run(joinArgs,join);
  assert.equal(flags.status,0);
  assert.deepEqual(JSON.parse(flags.stdout),roamingJoin(join));
  assert.equal(run(joinArgs,Buffer.concat([join,Buffer.alloc(1)])).status,2);
  assert.equal(run([...joinArgs,secret],join).status,1);
  assert.equal(run(['roam-join','r488'],join).status,1);

  // Feed the real 87 decoder's three codes to a notification with
  // several independent BSS contexts. The opaque tail never enters it.
  const read=(k,v,r)=>{
    const input=Buffer.from(control);
    input.set([k,v,r],4);
    return roamingControl(input).switchCodes;
  };
  const off=read(0,0,0), on=read(1,1,1), absent=read(255,255,255);
  const enabled={enabled:true,akm:2,wpa:2,driverAkm:2,openAuth:false,mainBss:true};
  const example={previous:off,switchCodes:on,bsses:[enabled,{enabled:false},{}]};
  const encode=x=>Buffer.from(JSON.stringify(x));
  const check=(build,plan)=>roamingSetup(encode(plan),build);
  const empty={neighborBit:null,btmBit:null,ftSuites:null,mobilityDomain:null};
  const row=(k=null,v=null,r=null,ifDriverSucceeds=empty)=>({k,v,r,ifDriverSucceeds});
  const same=x=>row(x,x,x);
  const add={neighborBit:true,btmBit:true,ftSuites:'add_ft_psk',mobilityDomain:true};
  const clear={neighborBit:false,btmBit:false,ftSuites:'clear_ft_bits',mobilityDomain:false};
  for (const build of xapBuilds) {
    const stub=build===xapBuilds[0] || build===xapBuilds[1];
    const up=stub?row('enable','enable','no_op'):row('enable','enable','enable',add);
    const down=stub?row('disable','disable','no_op'):row('disable','disable','disable',clear);
    const expected={status:'simulated',evidence:'synthetic_switch_change_only',build,
      bsses:[up,same('bss_disabled'),row()],...unknown};
    assert.deepEqual(check(build,example),expected);
    const entries=(switchCodes,previous,bsses=[enabled])=>check(build,{switchCodes,previous,bsses}).bsses;
    assert.deepEqual(entries(off,on),[down]);
    assert.deepEqual(entries(on,on),[same('unchanged')]);
    assert.deepEqual(entries(on,undefined),[row()]);
    assert.deepEqual(entries(absent,off),[row()]);
    assert.deepEqual(entries(read(1,255,0),off),[
      row('enable',null,'unchanged',stub?empty:{...empty,neighborBit:true})]);
    assert.deepEqual(entries(read(1,0,1),read(0,1,1)),[
      row('enable','disable','unchanged',stub?empty:{...empty,neighborBit:true,btmBit:false})]);
    const withFt=(r,ftSuites=null,mobilityDomain=null)=>
      row('enable','enable',r,{...add,ftSuites,mobilityDomain});
    const suppressed=withFt('forced_disable','clear_ft_bits',false);
    const enterprise=withFt('enable','add_ft_8021x',true);
    const noAdd=withFt('enable','no_addition',true);
    // Exercise the input bound in one mixed report. The second AKM
    // read can differ from the first or already include an FT suite.
    const cases=[
      [{akm:'failed'},withFt('akm_read_failed')],
      [{wpa:'failed'},withFt('wpa_read_failed')],
      [{akm:null},withFt(null)],
      [{wpa:null},withFt(null)],
      [{akm:1026,wpa:'failed'},withFt('wpa_read_failed')],
      [{akm:1024},suppressed],
      [{akm:1026},suppressed],
      [{wpa:1},suppressed],
      [{akm:1,driverAkm:1},enterprise],
      [{wpa:3},up],
      [{driverAkm:3},noAdd],
      [{driverAkm:66},noAdd],
      [{driverAkm:1},enterprise],
      [{driverAkm:null,openAuth:null},withFt('enable')],
      [{wpa:0,akm:0,driverAkm:0,openAuth:true},withFt('enable','no_addition',false)],
      [{mainBss:false},row('enable','enable','enable',{...add,btmBit:false})]
    ];
    const inputs=cases.map(([changes])=>({...enabled,...changes}));
    assert.deepEqual(entries(on,off,inputs),cases.map(([,result])=>stub?up:result));
    if (stub) {
      assert.deepEqual(entries(off,on,inputs),Array(16).fill(down));
      continue;
    }
    assert.deepEqual(entries(on,off,[{...enabled,mainBss:null},enabled]),
      [row('enable','enable','enable',{...add,btmBit:null}),up]);
    assert.deepEqual(entries(off,on,inputs.slice(0,8)).map(b=>b.r),
      ['akm_read_failed','wpa_read_failed',null,null,'wpa_read_failed','disable','disable','disable']);
    // The subscriber compares cached requests. It cannot establish that
    // the previous write worked or automatically retry a failed read.
    assert.deepEqual(entries(on,on,[inputs[0],enabled]),[same('unchanged'),same('unchanged')]);
  }

  const build=xapBuilds[2],args=['roam-setup','r5010',build];
  const padded=JSON.stringify(example).padEnd(4096);
  const result=run(args,padded);
  assert.equal(result.status,0);
  assert.deepEqual(JSON.parse(result.stdout),check(build,example));
  assert.deepEqual(roamingSetup(Buffer.alloc(0),build),missing);
  for (const invalid of ['{',padded+' ',JSON.stringify({...example,name:secret})]) {
    const r=run(args,invalid);
    assert.equal(r.status,2);
    assert.deepEqual(JSON.parse(r.stdout),bad);
    assert.equal(r.stderr,'');
  }
  assert.equal(run(['roam-setup','r488',build],padded).status,1);
  assert.equal(run(['roam-setup','r5010'],padded).status,1);
  assert.equal(run(['roam-setup','r5010',wifi5Build],padded).status,1);
  assert.deepEqual(check('xap1800gi-v1-20220704',example),bad);
  for (const x of [null,[],{},true,{...example,previous:[]},{...example,switchCodes:{r:2}},
       {...example,previous:{k:'1'}},{...example,bsses:[]},{...example,bsses:Array(17).fill({})},
       ...[null,[],{ssid:secret},{enabled:0},{mainBss:1},{openAuth:'on'},{wpa:4},{akm:-1},
         {akm:0.5},{driverAkm:0x2000000},{driverAkm:'2'}].map(b=>({...example,bsses:[enabled,b]}))])
    assert.deepEqual(check(build,x),bad);
}

function buildControls(control,expected) {
  const codes=new Map([[1,'ac_handoff'],[2,'check_bss_state']]);
  for (const build of [...xapBuilds,wifi5Build]) {
    for (const code of [0,1,2,3,255]) {
      const input=Buffer.from(control);
      input[24]=code;
      const wifi5=build===wifi5Build;
      const target={build,layout:wifi5?'20_octets_and_words':'21_octets_and_tail',
        strategyCode:!wifi5 && codes.has(code)?code:null,
        ifEligible:wifi5?null:codes.get(code)??null,
        stationCheck:wifi5?null:{first:'rrm_or_probe_upload',second24:'switch_set',second5:'switch_set'},
        report:null};
      if (wifi5) target.requested={kEnabled:true,vEnabled:false,
        band24:{triggers:null,signalRemoval:true,rateRemoval:false},
        band5:{triggers:null,signalRemoval:false,rateRemoval:true}};
      assert.deepEqual(roamingControl(input,build),{...expected,target});
      assert.deepEqual(roamingControl(input),expected);
      assert.deepEqual(roamingControl(input.fill(1,25),build),{...expected,target});
    }
  }
  const edited=Buffer.from(control);
  for (const mask of [0,1,2,3]) {
    edited[7]=mask;
    edited[14]=3-mask;
    const {requested}=roamingControl(edited,wifi5Build).target;
    assert.deepEqual([requested.band24.triggers,requested.band5.triggers],[mask,3-mask]);
    assert.equal(roamingControl(edited,xapBuilds[0]).target.requested,undefined);
    assert.deepEqual(roamingControl(edited),expected);
  }
  for (const offset of [4,5,7,9,12,14,16,19]) edited[offset]=4;
  const unknown={triggers:null,signalRemoval:null,rateRemoval:null};
  assert.deepEqual(roamingControl(edited,wifi5Build).target.requested,
    {kEnabled:null,vEnabled:null,band24:unknown,band5:unknown});
  // These are requirements on the AP, never evidence of a station,
  // the active probe-upload state, an actual report or a radio action.
  const check=(k,v,lowRssi,lowRate,highRssi,highRate,r=0)=>{
    const input=Buffer.from(control);
    input.set([k,v,r],4);
    input[9]=lowRssi;
    input[12]=lowRate;
    input[16]=highRssi;
    input[19]=highRate;
    const {target}=roamingControl(input,xapBuilds[0]);
    assert.equal(target.report,null);
    return target.stationCheck;
  };
  const closed={first:'probe_upload_required',second24:'fails_check',second5:'fails_check'};
  assert.deepEqual(check(0,0,0,0,0,0),closed);
  assert.deepEqual(check(0,0,0,0,0,0,1),closed);
  assert.deepEqual(check(1,1,0,0,0,0),
    {first:'rrm_or_probe_upload',second24:'btm_required',second5:'btm_required'});
  for (const flags of [[1,0],[0,1]]) {
    assert.deepEqual(check(0,0,...flags,0,0),{...closed,second24:'switch_set'});
    assert.deepEqual(check(0,0,0,0,...flags),{...closed,second5:'switch_set'});
  }
  assert.deepEqual(check(255,1,0,0,255,1),{first:null,second24:'btm_required',second5:null});
  assert.deepEqual(check(0,2,0,0,0,0),{...closed,second24:null,second5:null});
  const sample=Buffer.from(control);
  sample[24]=2;
  for (const name of [xapBuilds[0],wifi5Build]) {
    const r=run(['roam-control','r5010',name],sample);
    assert.equal(r.status,0);
    assert.deepEqual(JSON.parse(r.stdout),roamingControl(sample,name));
    assert.deepEqual(roamingControl(sample.subarray(1),name),{status:'unsupported'});
  }
  assert.equal(run(['roam-control','r5010','xap1800gi-v1-20220704'],control).status,1);
  assert.equal(run(['roam-control','r488',wifi5Build],control).status,1);
  assert.equal(run(['roam-prepare',wifi5Build,secret],'{}').status,1);
}

function buildRows(packet) {
  const half='halfStep', signed='signedByte', unsupported={status:'unsupported'};
  const simulate=(build,plan)=>prepareTrigger(Buffer.from(JSON.stringify(plan)),build);
  const older=observations=>simulate(wifi5Build,{observations});

  // A full group has an unsigned minimum of 1. The serving vote can
  // be overridden by the first decisive observation in the sorted row.
  const full=[128,1,2,3,4,5].map((code,i)=>[i,36,code,61]);
  const observations=[...full,[6,36,255,255]];
  const result=run(['roam-prepare',wifi5Build],JSON.stringify({observations}));
  assert.equal(result.status,0);
  const old=JSON.parse(result.stdout);
  assert.deepEqual(old,{status:'simulated',evidence:'synthetic_trigger_row_only',build:wifi5Build,
    received:7,skippedZeroPairs:0,apMethod:null,serving:'reported',
    row:{observations:6,updates:0,replacements:1,skippedFull:0,rcpi0:0,rcpi255:1,rsni255:1,
      zeroPairs:0,acBeforeOrder:signed,acWireOrder:signed},selection:null,action:null,outcome:null});
  const wire=(...codes)=>packet([[-69,...codes.map(c=>[c,c===255?255:61,36])]]);
  assert.equal(roamingTrigger(wire(128,255,5,4,3,2),'r5010').rowMethods[old.row.acWireOrder],1);
  for (const build of xapBuilds) {
    const xap=simulate(build,{observations});
    assert.equal(xap.row.skippedFull,1);
    assert.equal(xap.row.acWireOrder,half);
    assert.equal(roamingTrigger(wire(128,5,4,3,2,1),'r5010').rowMethods[xap.row.acWireOrder],1);
    for (const code of [1,127,128,220,255]) {
      const list=[...full,[6,36,code,1]];
      assert.equal(simulate(build,{observations:list}).row.replacements,+(code>1 && code<128));
      assert.equal(older(list).row.replacements,+(code>1));
    }
  }
  // Wi-Fi 5 keeps non-serving zero pairs and needs no synthetic serving
  // read. RCPI zero in the leading serving record suppresses the list.
  const noServing=older([[1,6,0,0],[2,36,255,255]]);
  assert.equal(noServing.serving,null);
  assert.equal(noServing.row.zeroPairs,1);
  assert.equal(noServing.row.acBeforeOrder,half);
  assert.equal(noServing.row.acWireOrder,signed);
  assert.equal(older([[1,6,0,0]]).row.observations,1);
  for (const rsni of [0,255]) {
    const leading=older([[1,36,255,255],[0,6,0,rsni]]);
    assert.equal(leading.serving,'suppressed');
    assert.equal(leading.row.observations,0);
    assert.equal(leading.row.acWireOrder,'empty');
  }
  const updated=older([[1,36,255,255],[0,1,0,1],[0,6,1,1]]);
  assert.equal(updated.row.updates,1);
  assert.equal(updated.row.observations,2);
  assert.equal(updated.row.acWireOrder,half);
  for (const plan of [{observations,servingRead:[1,29]},{observations,priorChecks:[]},
      {observations:[[1,6,1,2],[1,36,1,2]]},{observations:Array(33).fill(full[0])}])
    assert.deepEqual(simulate(wifi5Build,plan),unsupported);

  // Only decisive checks write the per-station cache. An explicit
  // allocation resets it. No method survives across separate inputs.
  const check=(priorChecks,observations=[],sample=29)=>
    simulate(xapBuilds[0],{priorChecks,observations,servingRead:[1,sample]});
  const conflict=[[128,61],[129,1],[255,255]];
  const fresh=check(['allocate']);
  assert.equal(fresh.cachedMethod,'fallback');
  assert.equal(fresh.apMethod,'fallback');
  assert.equal(fresh.row.acWireOrder,half); // generated 200,255
  assert.equal(check(['allocate'],[],85).row.zeroPairs,0);
  const known=check([[[220,0]],[[128,61]],conflict,[[0,255]]]);
  assert.equal(known.apMethod,signed);
  assert.equal(known.row.acWireOrder,signed); // generated 200,30
  assert.equal(check([[[255,255]],'allocate',[[128,60]]]).cachedMethod,'fallback');
  const voted=check([[[1,0]]],[[1,1,128,60]]);
  assert.equal(voted.apMethod,signed);
  assert.equal(voted.cachedMethod,half);
  assert.equal(check([[[127,0]],[[129,1],[255,0]]]).cachedMethod,signed);
  assert.equal(check([[[255,0]],[[0,255],[127,0]]]).cachedMethod,half);
  assert.equal(check([conflict]).reason,'unknown_cache');
  assert.equal(check([]).reason,'unknown_cache');
  assert.equal(check(Array(8).fill(Array(32).fill([1,1]))).apMethod,half);
  for (const bad of [null,secret,[[[1,256]]],[[[-1,0]]],[[[0,1,2]]],[Array(33).fill([0,1])],Array(9).fill([])])
    assert.deepEqual(check(bad),unsupported);
  const invalid=run(['roam-prepare',xapBuilds[0]],JSON.stringify({observations,priorChecks:[secret]}));
  assert.equal(invalid.status,2);
  assert.deepEqual(JSON.parse(invalid.stdout),unsupported);
}

function preparedRows(packet) {
  const cli=(input,code=0)=>{
    const r=run(['roam-prepare'],input);
    assert.equal(r.status,code);
    assert.equal(r.stderr,'');
    return JSON.parse(r.stdout);
  };
  const plan=(observations,servingRead)=>JSON.stringify({observations,servingRead});
  const prepare=(...args)=>prepareTrigger(Buffer.from(plan(...args)));
  const half='halfStep', signed='signedByte';
  // A zero pair is omitted, but a zero RCPI with RSNI 255 survives.
  // Putting the serving observation first flips the AC's interpretation.
  const mixed=[[1,36,0,0],[2,36,255,255],[0,1,0,255]];
  const example=cli(plan(mixed));
  assert.deepEqual(example,{status:'simulated',evidence:'synthetic_trigger_row_only',
    received:3,skippedZeroPairs:1,apMethod:signed,serving:'reported',
    row:{observations:2,updates:0,replacements:0,skippedFull:0,
      rcpi0:1,rcpi255:1,rsni255:2,zeroPairs:0,acBeforeOrder:signed,acWireOrder:half},
    selection:null,action:null,outcome:null});
  assert.deepEqual(prepare([[31,36,0,0],[32,36,255,255],[0,1,0,255]]),example);

  // A channel group change and an unsigned-code swap can each change
  // which observation ends the AC scan. Compare fixed wire-order rows.
  const grouped=prepare([[0,1,128,255],[1,14,255,0],[2,15,0,255]]);
  const sameGroup=prepare([[0,1,128,255],[1,14,0,255],[2,14,255,0]]);
  const sorted=prepare([[0,1,128,61],[1,36,129,0],[2,36,255,0]]);
  assert.equal(grouped.row.acBeforeOrder,signed);
  assert.equal(grouped.row.acWireOrder,half); // channel 15 wins even with code 0
  assert.equal(sameGroup.row.acBeforeOrder,half);
  assert.equal(sameGroup.row.acWireOrder,signed); // code 255 sorts ahead of 0
  assert.equal(sorted.row.acBeforeOrder,'unknown');
  assert.equal(sorted.row.acWireOrder,signed);
  const wire=packet([[-70,[0,255,1],[255,255,36]],[-71,[128,255,1],[0,255,15],[255,0,14]],
    [-72,[128,61,1],[255,0,36],[129,0,36]]]);
  const methods={empty:0,unknown:0,halfStep:0,signedByte:0};
  for (const r of [example,grouped,sorted]) methods[r.row.acWireOrder]++;
  for (const model of ['r488','r5010']) assert.deepEqual(roamingTrigger(wire,model).rowMethods,methods);

  // The first 255 still determines the AP method before its label is
  // updated. A second read of 29 generates (200,30), conflicting with
  // the retained (128,61). A default RSNI of 255 would miss this conflict.
  const updated=prepare([[1,36,255,0],[1,6,128,61]],[1,29]);
  assert.equal(updated.apMethod,signed);
  assert.equal(updated.serving,'generated');
  assert.deepEqual(updated.row,{observations:2,updates:1,replacements:0,skippedFull:0,
    rcpi0:0,rcpi255:0,rsni255:0,zeroPairs:0,acBeforeOrder:'unknown',acWireOrder:'unknown'});
  for (const [code,sample] of [[255,85],[127,18]]) {
    const generated=prepare([[0,1,0,0],[1,36,code,0]],[1,sample]);
    assert.equal(generated.skippedZeroPairs,1);
    assert.equal(generated.row.zeroPairs,1);
    assert.equal(generated.row.acWireOrder,half);
  }

  const generated255=prepare([[1,36,255,0]],[6,84]);
  assert.equal(generated255.row.rcpi255,2);
  assert.equal(generated255.row.rsni255,1);

  // At capacity, a late 255 loses, an equal code loses and 127
  // displaces the first non-serving minimum even when the serving code is 0.
  for (const channel of [14,36]) {
    const full=[0,1,1,3,4,5].map((code,i)=>[i,channel,code,i===1?255:1]);
    const r=prepare([...full,[6,channel,255,255],[7,channel,1,255],[8,channel,127,0]]);
    assert.deepEqual(r.row,{observations:6,updates:0,replacements:1,skippedFull:2,
      rcpi0:1,rcpi255:0,rsni255:0,zeroPairs:0,acBeforeOrder:half,acWireOrder:half});
    const forced=prepare([...full.slice(1),[6,channel,6,0],[0,channel,255,255]]);
    assert.equal(forced.row.replacements,1);
    assert.equal(forced.row.acWireOrder,signed);
  }

  // Missing AP state never fabricates a serving pair. When it is already
  // present, an unknown cache does not prevent ordering the reported data.
  assert.equal(cli(plan([[1,36,255,0]]),2).reason,'missing_read');
  for (const list of [[],[[1,36,0,255]],[[1,36,128,61],[2,36,129,255],[3,36,255,0]]]) {
    const r=prepare(list,[6,29]);
    assert.equal(r.status,'unresolved');
    assert.equal(r.reason,'unknown_cache');
    assert.equal(r.row,null);
  }
  const zero=prepare([[0,6,0,255]]);
  assert.equal(zero.apMethod,null);
  assert.equal(zero.row.acWireOrder,half);
  const slots=Array.from({length:12},(_,i)=>[i,i<6?6:36,100,1]);
  assert.equal(prepare([...slots,...Array(20).fill(slots[0])]).row.observations,12);
  const unsupported={status:'unsupported'};
  for (const invalid of [plan([...slots,[11,6,100,1],[12,36,100,1]]),plan(Array(33).fill(slots[0])),
      plan(mixed,[6,1]),plan([],[-1,2]),plan([[0,1,256,0]]),plan([[33,1,1,1]]),plan([[0,1,1]]),
      plan([[secret,1,1,1]]),'null','{}','[','{"observations":[],"profile":0}'])
    assert.deepEqual(prepareTrigger(Buffer.from(invalid)),unsupported);
  assert.deepEqual(cli(plan([[secret,6,0,255]]),2),unsupported);
  assert.deepEqual(cli(plan(mixed).padEnd(2048)),example);
  assert.deepEqual(cli(plan(mixed).padEnd(2049),2),unsupported);
  assert.deepEqual(cli('',2),{status:'missing'});
  assert.equal(run(['roam-prepare','unknown'],plan(mixed)).status,1);
}

function triggerReports() {
  const address=i=>[2,0,0,0,0,i];
  function packet(rows) {
    const bytes=[0,88,0,0, 1,37,-96,0,0,0,rows.length];
    for (const [i,[serving,...neighbors]] of rows.entries()) {
      bytes.push(...address(i+1),1,serving,3,neighbors.length);
      for (const [j,[rcpi,rsni,channel=36]] of neighbors.entries())
        bytes.push(...address(j+201),rcpi,rsni,channel);
    }
    const input=Buffer.from(bytes);
    input.writeUInt16BE(input.length-4,2);
    return input;
  }
  preparedRows(packet);
  buildRows(packet);
  const cli=(input,code=0,model='r5010')=>{
    const r=run(['roam-trigger',model],input);
    assert.equal(r.status,code);
    assert.equal(r.stderr,'');
    return JSON.parse(r.stdout);
  };
  const input=packet([[-69,[100,60],[102,0],[104,0]],[-59,[208,60],[211,255]],
    [-80,[128,61],[219,61],[42,1]],[-128]]);
  const expected={status:'decoded',evidence:'r5010_trigger_arithmetic_only',stationRows:4,
    rowMethods:{empty:1,unknown:1,halfStep:1,signedByte:1},observations:8,unresolved:3,
    raw:{rcpi0:0,rcpi1To127:4,rcpi128To219:4,rcpi220To254:0,rcpi255:0,rsni255:1},
    servingRssi:{min:-128,max:-59},arithmetic:{converted:{min:-60,max:-45},adjusted:{min:-70,max:-55},
      unpenalizedVsServing:{below:1,equal:1,above:3}},
    margin:null,selection:null,advertisement:null,action:null,outcome:null};
  assert.deepEqual(cli(input),expected);
  assert.deepEqual(cli(input,0,'r488'),{...expected,evidence:'r488_trigger_arithmetic_only',
    arithmetic:{...expected.arithmetic,unpenalizedVsServing:null}});

  // Station and neighbor addresses, WLAN, band mode, channel, load and noise
  // must neither leak nor determine the row method or serving comparison.
  const opaque=Buffer.from(input);
  opaque.fill(255,4,7);
  for (let pos=11;pos<opaque.length;) {
    opaque.fill(0,pos,pos+7);
    opaque[pos+8]=255;
    const count=opaque[pos+9];
    pos+=10;
    for (let j=0;j<count;j++,pos+=9) {
      opaque.fill(255,pos,pos+6);
      opaque[pos+8]=0;
    }
  }
  assert.deepEqual(cli(opaque),expected);
  const single=(...neighbors)=>roamingTrigger(packet([[-70,...neighbors]]),'r5010');
  // Fixed boundary vectors independent of the implementation. These are
  // numeric results, including edge codes, never a claim of usable signal.
  const half='halfStep', signed='signedByte';
  for (const [code,rsni,method,converted,adjusted] of [
    [0,0,half,-110,-95],[1,255,half,-110,-95],[49,1,half,-86,-95],
    [50,1,half,-85,-95],[51,1,half,-85,-95],[52,1,half,-84,-94],
    [127,0,half,-47,-57],[128,60,signed,-128,-95],[128,61,half,-46,-56],
    [129,255,signed,-127,-95],[170,60,signed,-86,-95],[171,61,signed,-85,-95],
    [172,60,signed,-84,-94],[218,255,half,-1,-11],[219,61,signed,-37,-47],
    [220,61,signed,-36,-46],[221,0,signed,-35,-45],[254,255,signed,-2,-12],
    [255,255,signed,-1,-11]
  ]) {
    const bytes=packet([[-70,[code,rsni]]]);
    for (const model of ['r5010','r488']) {
      const row=roamingTrigger(bytes,model);
      assert.equal(row.rowMethods[method],1);
      assert.deepEqual(row.arithmetic.converted,{min:converted,max:converted});
      assert.deepEqual(row.arithmetic.adjusted,{min:adjusted,max:adjusted});
    }
  }
  // First decisive code overrides earlier votes and applies even to entries
  // after it. A conflict before that point leaves the entire row unresolved.
  assert.deepEqual(single([128,60],[127,0],[255,0]).arithmetic.converted,{min:-47,max:17});
  assert.deepEqual(single([128,61],[220,0],[127,0]).arithmetic.converted,{min:-128,max:127});
  assert.deepEqual(single([0,0],[255,255],[220,0]).raw,
    {rcpi0:1,rcpi1To127:0,rcpi128To219:0,rcpi220To254:1,rcpi255:1,rsni255:1});
  assert.equal(single([128,61],[218,61]).rowMethods.halfStep,1);
  assert.equal(single([128,61],[0,0],[129,0]).rowMethods.halfStep,1);
  assert.equal(single([128,61],[255,0],[129,0]).rowMethods.signedByte,1);
  for (const row of [single([128,61],[128,60]),single([129,255],[128,61],[220,61])]) {
    assert.equal(row.rowMethods.unknown,1);
    assert.equal(row.unresolved,row.observations);
    assert.equal(row.arithmetic,null);
  }
  assert.equal(single().rowMethods.empty,1);
  assert.equal(single().arithmetic,null);
  const empty=cli(packet([]));
  assert.equal(empty.servingRssi,null);
  assert.equal(empty.arithmetic,null);
  assert.equal(empty.observations,0);
  assert.deepEqual(cli(Buffer.alloc(0),2),{status:'missing'});

  const invalid={status:'unsupported'};
  assert.equal(run(['roam-trigger','unknown'],input).status,1);
  assert.deepEqual(roamingTrigger(input,'unknown'),invalid);
  // Repair lengths to reach all nested truncation checks, including the
  // last row. Never return a partial summary for an invalid report.
  for (let len=1;len<input.length;len++) {
    const b=Buffer.from(input.subarray(0,len));
    if (len>=4) b.writeUInt16BE(len-4,2);
    assert.deepEqual(roamingTrigger(b,'r5010'),invalid);
  }
  const changed=(pos,value)=>Buffer.from(input).fill(value,pos,pos+1);
  for (const b of [changed(0,1),changed(1,93),changed(1,89),changed(3,0),changed(7,1),
       changed(10,3),changed(20,13),packet(Array(201).fill([-60])),
       packet([[-60,...Array(13).fill([99,60])]])])
    assert.deepEqual(roamingTrigger(b,'r488'),invalid);
  const full=packet(Array(200).fill([-60,...Array(12).fill([99,60])]));
  assert.equal(full.length,23611);
  assert.equal(cli(full).observations,2400);
  assert.deepEqual(cli(Buffer.concat([full,Buffer.alloc(65536)]),2),invalid);
  assert.deepEqual(cli(Buffer.concat([input,input]),2),invalid);
  assert.deepEqual(cli(changed(1,93),2),invalid);
}

function candidateLists() {
  const address=i=>[2,0,0,0,0,i+1];
  function packet(aps,lists) {
    const bytes=[0,89,0,0,0,1,0,0,0,lists.length,0,0,0,aps];
    for (let i=0;i<aps;i++) bytes.push(...address(i));
    for (const [row,radios] of lists.entries()) {
      const bits=Array(16).fill(0);
      bits[0]=1;
      for (const i of radios) bits[i>>3]|=1<<(i&7);
      bytes.push(...address(150+row%100),...bits,radios.length);
      for (const [j,i] of radios.entries()) bytes.push(i,j+1,1,...address(200+j),36+j*4);
    }
    const buf=Buffer.from(bytes);
    buf.writeUInt16BE(buf.length-4,2);
    return buf;
  }
  const cli=(input,code=0)=>{
    const r=run(['roam-result','r5010'],input);
    assert.equal(r.status,code);
    assert.equal(r.stderr,'');
    return JSON.parse(r.stdout);
  };
  // Same AP, multiple radios on one other AP, and two distinct APs.
  const input=packet(10,[[0],[8,8],[1,9]]);
  const expected={status:'decoded',evidence:'r5010_candidate_list_only',unionSize:10,stationRows:3,
    selectedRadios:5,otherApRadios:4,rowsWithOtherAp:2,rowsWithMultipleAps:1,
    advertisement:null,action:null,outcome:null};
  assert.deepEqual(cli(input),expected);
  const bitmap=14+10*6+6;
  input[bitmap]|=0x80; // Additional neighbor in the union, no selected radio.
  assert.deepEqual(roamingResult(input,'r5010'),expected);
  const full=packet(128,Array.from({length:128},()=>[0,1,7,8,64,127]));
  assert.equal(full.length,11406);
  assert.deepEqual(cli(full),{...expected,unionSize:128,stationRows:128,
    selectedRadios:768,otherApRadios:640,rowsWithOtherAp:128,rowsWithMultipleAps:128});
  assert.deepEqual(cli(Buffer.alloc(0),2),{status:'missing'});
  assert.equal(run(['roam-result','unknown'],input).status,1);
  // Independently written inner TLV. The declared origin selects the label,
  // never infer the AC model from the shared layout.
  const single=Buffer.from('0059003700010000000100000002'+'020000000001020000000002'+
    '02000000001103'+'00'.repeat(15)+'0101020102000000001224','hex');
  const older=run(['roam-result','r488'],single);
  assert.equal(older.status,0);
  assert.deepEqual(JSON.parse(older.stdout),{...expected,evidence:'r488_candidate_list_only',
    unionSize:2,stationRows:1,selectedRadios:1,otherApRadios:1,rowsWithOtherAp:1,rowsWithMultipleAps:0});
  const invalid={status:'unsupported'};
  // Repair the advertised length on every short prefix to reach nested checks.
  for (let len=1;len<input.length;len++) {
    const b=Buffer.from(input.subarray(0,len));
    if (len>=4) b.writeUInt16BE(len-4,2);
    assert.deepEqual(roamingResult(b,'r488'),invalid);
  }
  const extra=Buffer.concat([input,Buffer.alloc(1)]);
  extra.writeUInt16BE(extra.length-4,2);
  const changed=(pos,value)=>Buffer.from(input).fill(value,pos,pos+1);
  for (const b of [extra,changed(0,1),changed(1,88),changed(3,0),changed(4,1),changed(6,255),
       changed(10,255),changed(14,1),changed(25,1),changed(bitmap,0),changed(bitmap+1,4),
       changed(bitmap+17,10),changed(bitmap+17,2),changed(bitmap+20,1),
       packet(1,[]),packet(1,[[]]),packet(0,[[0]]),packet(2,[[1,1,1,1,1,1,1]]),
       packet(129,[[1]]),packet(1,Array.from({length:129},()=>[0]))])
    assert.deepEqual(roamingResult(b,'r5010'),invalid);
  assert.deepEqual(cli(Buffer.concat([full,Buffer.alloc(65536)]),2),invalid);
  assert.deepEqual(cli(changed(bitmap,0),2),invalid);
}

function frame(src, dst, data) {
  const b = Buffer.alloc(46);
  b.writeUInt16BE(0x8100, 12);
  b.writeUInt16BE(0x0800, 16);
  b[18] = 0x45;
  b[27] = 17;
  b.writeUInt16BE(28 + data.length, 20);
  b.writeUInt16BE(src, 38);
  b.writeUInt16BE(dst, 40);
  b.writeUInt16BE(8 + data.length, 42);
  return Buffer.concat([b, data]);
}
function testPreflight() {
  const a={slot:'radio1_wlan1',ssid:secret,security:1,auth:2,vlan:19,key:secret};
  const b={...a,slot:'radio2_wlan3'};
  const ap=(name,w)=>({identity:secret+name,name:secret,connected:true,status:'adopted',
    driver:'modern',configured:true,provision_status:'confirmed',stations:[],networks:[w],
    reconciliation:[{slot:w.slot,desired:true}],apply_slots:{},scheduled_off:[]});
  const first=ap('a',a), second=ap('b',b);
  const one={device:0,slot:a.slot},two={device:1,slot:b.slot};
  const good={state:'candidate',groups:[[one,two]],issues:[]};
  const input={...state,devices:[first,second],roaming_preflight:good};
  const read=observer();
  const pair=sample=>read(sample).roamingPreflight;
  const report={state:'candidate',groups:[[{ap:1,slot:a.slot},{ap:2,slot:b.slot}]],issues:[]};
  assert.deepEqual(pair(input),report);
  assert.deepEqual(JSON.parse(run(['snapshot'],JSON.stringify(input)).stdout).roamingPreflight,report);
  const fresh={identity:first.identity,idle_seconds:120}, recent={identity:second.identity,idle_seconds:1};
  assert.deepEqual(pair({...input,sessions:[recent,fresh]}),report);
  for (const sessions of [[fresh],[recent,recent],[recent,{...fresh,idle_seconds:121}],
    [recent,{...fresh,idle_seconds:-1}],[fresh,recent,recent]])
    assert.equal(pair({...input,sessions}),null);
  // Device positions can change between polls. Aliases belong to the AP.
  assert.deepEqual(pair({...input,devices:[second,first],roaming_preflight:{...good,
    groups:[[{...one,device:1},{...two,device:0}]]}}),report);
  for (const change of [{connected:false},{status:'pending'},{identity:first.identity},{configured:false},
    {driver:'probe'},{provision_status:'pending'},{provision_status:'failed'},{schedule_deferred:true},
    {scheduled_off:[b.slot]},{scheduled_off:Array(15).fill(a.slot)},
    {reconciliation:[]},{reconciliation:[{slot:b.slot,desired:false}]},
    {reconciliation:[{slot:b.slot,desired:true,action:'delete'}]},
    {reconciliation:[{slot:b.slot,desired:true,result:'failed'}]},
    {apply_slots:{[b.slot]:{state:'confirmed',op:'set',ssid:b.ssid,code:3}}},
    {apply_slots:{[b.slot]:{state:'failed',op:'set',ssid:b.ssid}}},
    {apply_slots:{[b.slot]:{state:'confirmed',op:'set',ssid:'Old'}}},
    ...[{ssid:'Other'},{vlan:null},{vlan:20},{auth:1},{security:4}].map(p=>({networks:[{...b,...p}]}))])
    assert.equal(pair({...input,devices:[first,{...second,...change}]}),null);
  const redacted=roaming_preflight=>pair({...input,roaming_preflight});
  const closed={device:1,slot:'radio2_wlan2',reason:'scheduled_off'};
  const withClosed={...good,issues:[closed]};
  assert.deepEqual(pair({...input,devices:[first,{...second,scheduled_off:[closed.slot]}],roaming_preflight:withClosed}),
    {...report,issues:[{ap:2,slot:closed.slot,reason:'scheduled_off'}]});
  assert.equal(redacted(withClosed),null);
  assert.equal(redacted({state:'need_peer',groups:[],issues:[]}),null);
  assert.equal(redacted({state:'no_match',groups:[],issues:[{...one,reason:'ssid'}]}),null);
  // A second radio on the same AP cannot supply another owner.
  const both={...first,networks:[a,b],reconciliation:[...first.reconciliation,...second.reconciliation]};
  assert.equal(pair({...input,devices:[both],roaming_preflight:{...good,groups:[[one,{...two,device:0}]]}}),null);
  const alone={state:'need_peer',groups:[],issues:[one,{...two,device:0}].map(e=>({...e,reason:'no_peer'}))};
  assert.deepEqual(pair({...input,devices:[both],roaming_preflight:alone}),
    {state:'need_peer',groups:[],issues:[a,b].map(w=>({ap:1,slot:w.slot,reason:'no_peer'}))});
  for (const change of [{groups:[]},{groups:[[one,one]]},{groups:[[one]]},{groups:[null]},
    {state:secret},{groups:[[one,{...two,slot:secret}]]},{groups:[[one,{...two,device:2}]]},
    {groups:[[one,{...two,private:secret}]]},{issues:[{...one,reason:'unconfirmed'}]},
    {issues:[{device:0,reason:'pending'}]},{issues:[{...two,reason:secret}]},{groups:Array(15).fill([one,two])}])
    assert.equal(redacted({...good,...change}),null);
  for (const change of [{stale:true},{discovery_only:true},{config_reload:{result:'failed'}}])
    assert.equal(pair({...input,...change}),null);
  const failed={state:'unknown',groups:[],issues:[{...one,reason:'no_peer'},{device:1,reason:'failed'}]};
  assert.deepEqual(pair({...input,devices:[first,{...second,provision_status:'failed'}],roaming_preflight:failed}),
    {state:'unknown',groups:[],issues:[{ap:1,slot:a.slot,reason:'no_peer'},{ap:2,slot:null,reason:'failed'}]});
}

function testSharedScope() {
  const {profiles}=require('../tools/lab-profiles');
  const wlan=(slot,extra={})=>({slot,ssid:secret,key:secret,vlan:9,security:1,auth:2,...extra});
  const left=wlan('radio1_wlan1'), right=wlan('radio2_wlan7');
  const mixed=wlan('radio2_wlan3',{ssid:secret+'Guest',security:4,auth:3});
  const old=wlan('radio1_wlan5',{ssid:secret+'Older',auth:1});
  const make=(n,build,networks)=>{
    const p=profiles().get(build);
    return {identity:secret+n,name:secret,session:n+12,connected:true,status:'adopted',
      driver:'modern',configured:true,provision_status:'confirmed',networks,
      model:p.model,hardware:p.revision,firmware:p.firmware,roaming_join:p.join,
      capabilities:{source:'join',model_id:p.product,hardware:p.revision}};
  };
  const devices=[make(0,xapBuilds[2],[left,mixed]),make(1,xapBuilds[3],[right,old]),
    make(2,xapBuilds[0],[old]),make(3,'xap1800gi-v1-20220704',[old]),
    {...make(4,xapBuilds[1],[left]),provision_status:'pending'},
    {...make(5,xapBuilds[2],[left]),connected:false,radios:[{radio:1},{radio:2}]},
    {...make(6,xapBuilds[3],[]),status:'pending',connected:false}];
  devices[2].scheduled_off=[mixed.slot];
  devices[2].reconciliation=[{slot:old.slot,desired:true},{slot:right.slot,desired:false}];
  devices[3].roaming_join={ft18:true,control25:true,extra53:false,other:secret};
  const groups=[[{device:0,slot:left.slot},{device:1,slot:right.slot}]];
  const issues=[{device:0,slot:mixed.slot,reason:'ssid'},{device:1,slot:old.slot,reason:'security'},
    {device:2,slot:old.slot,reason:'vlan'},{device:2,slot:mixed.slot,reason:'scheduled_off'},
    {device:3,slot:old.slot,reason:'security'},{device:4,reason:'pending'}];
  const sample={...state,devices,roaming_preflight:{state:'candidate',groups,issues},
    sessions:devices.slice(0,5).map(ap=>({identity:ap.identity,idle_seconds:120}))};
  const read=s=>roamingScope(Buffer.from(JSON.stringify(s)));
  const base=read(sample), {aps}=base;
  assert.equal(base.status,'decoded');
  assert.equal(base.preflight,true);
  assert.deepEqual(aps.map(a=>a.device),[0,1,2,3,4,5]);
  assert(aps.slice(0,5).every(a=>a.recipient==='possible'));
  assert.deepEqual([base.controllerRecord,base.delivery,base.effective],[null,null,null]);
  assert.deepEqual(aps[0].slots[0],{slot:left.slot,radio:1,assignment:'confirmed',k:'neighbor_bit',v:'main_bss',r:'ft_checked'});
  assert.equal(aps[0].slots[1].r,'ft_sae');
  assert.equal(aps[1].slots[1].r,'ft_wpa1');
  assert.deepEqual(aps[2].slots[0],{slot:old.slot,radio:1,assignment:'confirmed',k:'rrm',v:'interface_btm',r:'ft_stub'});
  assert.deepEqual(aps[2].slots.slice(1).map(s=>[s.assignment,s.r]),[['scheduled_off','unknown'],['unconfirmed','unknown']]);
  assert.equal(aps[3].firmware,'related');
  assert.equal(aps[3].slots[0].r,'unknown');
  assert.equal(aps[4].slots[0].assignment,'pending');
  assert.equal(aps[4].slots[0].r,'unknown');
  assert.equal(aps[5].join,null);
  assert.equal(aps[5].recipient,'unknown');
  assert.deepEqual(aps[5].slots.map(s=>[s.radio,s.assignment,s.k]),[[1,'offline','unknown'],[2,'offline','unknown']]);
  const change=edit=>{
    const next=structuredClone(sample);
    edit(next,next.devices[2]);
    return read(next);
  };
  for (const ft18 of [false,true]) for(const extra53 of [false,true]) for(const control25 of [false,true]) {
    const row=change((s,d)=>d.roaming_join={ft18,control25,extra53}).aps[2];
    assert.equal(row.recipient,control25?'possible':'bit_clear');
    assert.equal(row.slots[0].r,control25 && extra53 && !ft18?'ft_stub':'conflict');
  }
  const missing=change((s,d)=>delete d.roaming_join).aps[2];
  assert.equal(missing.recipient,'unknown');
  assert.equal(missing.slots[0].r,'ft_stub'); // Static setter evidence only.
  assert.equal(change((s,d)=>d.roaming_join.control25=1).aps[2].join,null);
  assert.equal(change((s,d)=>d.capabilities.source='discovery').aps[2].slots[0].r,'unknown');
  assert.equal(change((s,d)=>d.hardware='3.0').aps[2].slots[0].k,'conflict');
  const single=make(7,xapBuilds[3],[left]);
  const alone={...state,devices:[{...single,radios:[{radio:1},{radio:2}]}],
    sessions:[{identity:single.identity,idle_seconds:0}],
    roaming_preflight:{state:'need_peer',groups:[],issues:[{device:0,slot:left.slot,reason:'no_peer'}]}};
  assert.deepEqual(read(alone).aps[0].slots.map(s=>[s.radio,s.slot,s.assignment,s.r]),
    [[1,left.slot,'confirmed','ft_checked'],[2,null,'no_slot','unknown']]);
  const partial=read({...alone,devices:[{...single,networks:[]}],roaming_preflight:{
    state:'unknown',groups:[],issues:[{device:0,slot:right.slot,reason:'unconfirmed'}]}});
  assert.deepEqual(partial.aps[0].slots,[{slot:right.slot,radio:2,assignment:'unconfirmed',k:'unknown',v:'unknown',r:'unknown'}]);
  for(const reason of ['probe','no_wlans','failed','deferred','reload_failed','unconfirmed','stale']){
    const ap=read({...alone,devices:[{...single,networks:[]}],roaming_preflight:{
      state:['probe','no_wlans'].includes(reason)?'need_peer':'unknown',groups:[],issues:[{device:0,reason}]}}).aps[0];
    assert.deepEqual(ap.slots.map(s=>[s.slot,s.assignment,s.r]),[[null,reason,'unknown']]);
    if (reason==='stale') assert.equal(ap.join,null);
  }
  for(const networks of [[left,left],[{...left,slot:secret}],Array(15).fill(left)]) {
    const rows=read({...alone,devices:[{...single,networks}]}).aps[0].slots;
    assert(rows.length<=14 && rows.every(s=>s.r==='unknown' && s.slot!==secret));
  }
  for (const edit of [s=>s.sessions[2].idle_seconds=121,s=>delete s.sessions,s=>delete s.instance,
    (s,d)=>d.connected=false,(s,d)=>d.session=0]) {
    const ap=change(edit).aps[2];
    assert.equal(ap.recipient,'unknown');
    assert.equal(ap.join,null);
    assert(ap.slots.every(r=>r.r==='unknown'));
  }
  for (const edit of [s=>delete s.roaming_preflight,s=>s.roaming_preflight.issues.pop(),
    s=>s.roaming_preflight.issues[0].reason=secret,s=>s.config_reload={result:'failed'}]) {
    const value=change(edit);
    assert(!value.preflight && value.aps.every(a=>a.slots.every(r=>r.assignment!=='confirmed')));
    assert(!JSON.stringify(value).includes(secret));
  }
  const command=['roam-scope','r5010'];
  const result=run(command,JSON.stringify(sample));
  assert.equal(result.status,0);
  assert.deepEqual(JSON.parse(result.stdout),base);
  assert(!result.stdout.includes(devices[2].firmware));
  for(const input of ['',secret,JSON.stringify({...sample,stale:true}),Buffer.alloc(4194305,32)]) {
    const failure=run(command,input);
    assert.equal(failure.status,2);
    assert.deepEqual(JSON.parse(failure.stdout),{status:input.length?'unsupported':'missing'});
  }
  assert.notEqual(run(['roam-scope','r488'],JSON.stringify(sample)).status,0);
  for (const edit of [s=>s.discovery_only=true,s=>s.error=secret,
    (s,d)=>d.identity=s.devices[0].identity,s=>s.devices=Array(513).fill(null)])
    assert.deepEqual(change(edit),{status:'unsupported'});
}

function capture(le, frames) {
  const header = Buffer.alloc(24);
  const write = le ? 'writeUInt32LE' : 'writeUInt32BE';
  header[write](0xa1b2c3d4, 0);
  header[write](1, 20);
  const records = frames.map(([b, extra = 0, micros=0]) => {
    const h = Buffer.alloc(16);
    h[write](micros,4);
    h[write](b.length, 8);
    h[write](b.length + extra, 12);
    return Buffer.concat([h, b]);
  });
  fs.writeFileSync(dir + '/test', Buffer.concat([header, ...records]));
  return summarize(dir + '/test');
}
try {
  const draft={ap:'example-panel',mode:'access'};
  assert.deepEqual(JSON.parse(run(['port-example','json']).stdout),
    [{type:'ethernet_port',...draft,jack:1,vlan:100}]);
  assert.deepEqual(JSON.parse(run(['port-example','uci']).stdout),
    {values:{first:{'.type':'ethernet_port',...draft,jack:'1',vlan:'100'}}});
  assert.equal(run(['port-example',secret]).status,1);
  assert.equal(run(['port-example','json',secret]).status,1);
  for (const format of ['json','uci']) {
    const blocked=JSON.parse(run(['port-rehearsal',format,'blocked']).stdout);
    assert.equal(blocked.synthetic,true);
    assert.deepEqual(blocked.draft,JSON.parse(run(['port-example',format]).stdout));
    assert(!blocked.change && !blocked.restore);
    const trace=JSON.parse(run(['port-rehearsal',format,'rejoin']).stdout);
    assert.deepEqual(trace.before.slots,[20,'default','unused','unused']);
    assert.equal(trace.change.reply,'lost');
    assert(trace.before.now<trace.change.rejoin && trace.change.rejoin<trace.change.readback.observed);
    assert.equal(trace.change.readback.session,2);
    assert.deepEqual(trace.restore.readback.slots,trace.before.slots);
  }
  assert.equal(run(['port-rehearsal','json',secret]).status,1);
  assert.equal(run(['port-rehearsal',secret,'one']).status,1);
  testPreflight();
  testSharedScope();
  require("./lab-air")(dir,run);
  require("./lab-profiles")(run,secret);
  require("./lab-reply")(run,secret,xapBuilds);
  require("./lab-btm")(run,secret,xapBuilds);
  require("./lab-ft")(run,secret,xapBuilds);
  require("./lab-restore")(run,secret,xapBuilds);
  require("./lab-reconcile")(run,secret);
  for (const [fields,source] of [[{},'unknown'],[{discovery_model_hint:secret},'inferred_discovery'],
    [{model:secret,discovery_model_hint:secret},'reported'],
    [{model_source:'join_apdb',discovery_model_hint:secret},'join_apdb'],
    [{model_source:'discovery_apdb'},'discovery_apdb'],
    [{model_source:'conflict',model_conflict:true},'conflict'],
    [{model_source:secret,invalid_model_name:true},'unknown']]) {
    const device=observer()({...state,devices:[{...state.devices[0],display_model:secret,...fields}]}).devices[0];
    assert.equal(device.model_source,source);
    assert.equal(device.model_conflict,fields.model_conflict===true);
    assert.equal(device.invalid_model_name,fields.invalid_model_name===true);
    assert(!JSON.stringify(device).includes(secret));
  }
  for(const [name_automatic,source] of [[true,'automatic'],[false,'manual'],[undefined,'unknown'],[secret,'unknown']]){
    const device=observer()({...state,devices:[{...state.devices[0],name_automatic,name:secret+'-ABCD'}]}).devices[0];
    assert.equal(device.name_source,source);
    assert(!JSON.stringify(device).includes(secret) && !JSON.stringify(device).includes('ABCD'));
  }
  state.devices[0].dtls = {attempts: 2, failures: 1, timeouts: 0,
    current: {state:'established',stage:'finished',client_version:'DTLSv1.2',elapsed_ms:30},
    last_failure: {attempt:1,state:'failed',stage:'certificate',reason:'certificate',
      alert_from:'ap',alert:48,retransmits:2,debug:secret}};
  const input = JSON.stringify(state);
  const snapshot = JSON.parse(run(["snapshot"], input).stdout);
  assert.equal(snapshot.apGroups,null);
  const grouped={...state,ap_groups:[{id:'g131',name:secret},{id:'g2',name:'Empty'}],
    devices:['g131','default','g131'].map((ap_group,i)=>({...state.devices[0],
      status:'adopted',identity:'invented-'+i,ap_group}))};
  const report=run(['snapshot'],JSON.stringify(grouped)).stdout;
  assert.deepEqual(JSON.parse(report).apGroups,{unassigned:1,custom:[2,0]});
  assert(!/g131|Empty|invented-/.test(report));
  for (const ap_groups of [[],[grouped.ap_groups[0],grouped.ap_groups[0]],null])
    assert.equal(observer()({...grouped,ap_groups}).apGroups,null);
  assert.deepEqual(observer()({...grouped,ap_groups:[],devices:[]}).apGroups,{unassigned:0,custom:[]});
  const work={current:true,reason:secret,steps:[
    {op:'delete',slot:'radio1_wlan1',state:'acknowledged',detail:secret},
    {op:'set',state:'failed'},{op:'wireless',state:'skipped'},{op:secret,slot:secret,state:secret}],
    channels:[{radio:2,match:true,raw:secret}]};
  const reload=w=>observer()({...state,devices:[{...state.devices[0],reload_work:w}]}).devices[0].reload_work;
  assert.deepEqual(reload(work).steps.map(s=>s.state),['acknowledged','failed','skipped',null]);
  assert(!JSON.stringify(reload(work)).includes(secret));
  assert.deepEqual(reload(work).channels,[{radio:2,match:true}]);
  assert.deepEqual(reload({...work,current:false}).channels,[]);
  assert.equal(reload({...work,steps:Array(65).fill({})}),null);
  assert.equal(snapshot.allowlist_active,true);
  assert.equal(snapshot.temporary_blocks,1);
  assert.equal(snapshot.journal,null);
  const activity={identity:secret,instance:secret,start:1735689600,as_of:1735689600+336*3600+120,
    hours:[...Array(330).fill('unknown'),'connected','connected','interrupted','offline','offline','offline'],
    current:'interrupted',now:'connected',extra:secret};
  const summarizeActivity=(input,ok=true)=>{
    const result=run(['activity'],typeof input==='string'?input:JSON.stringify(input));
    assert.equal(result.status,ok?0:2);
    assert(!result.stdout.includes(secret) && !result.stdout.includes('1735689600'));
    return JSON.parse(result.stdout);
  };
  assert.deepEqual(summarizeActivity(activity),{status:'decoded',partial:'interrupted',now:'connected',
    completed:{connected:2,interrupted:1,offline:3,unknown:330}});
  assert.equal(summarizeActivity({...activity,current:'unknown',now:'unknown'}).partial,'unknown');
  for (const invalid of [{...activity,hours:activity.hours.slice(1)}, {...activity,start:0},
    {...activity,current:'offline'}, {...activity,now:'interrupted'}, {...activity,now:'unknown'},
    {...activity,hours:[...activity.hours.slice(1),'constructor']}, {...activity,now:secret},
    {...activity,as_of:activity.as_of+3600}, JSON.stringify(activity).padEnd(8193),'{'])
    assert.deepEqual(summarizeActivity(invalid,false),{status:'unsupported'});
  assert.equal(snapshot.roamingPreflight,null);
  const journal={capacity:1024,retained:1024,evicted:5,newest:1029,oldest:6};
  const journalState=observer()({...state,journal:{...journal,detail:secret}});
  assert.deepEqual(journalState.journal,{capacity:1024,retained:1024,evicted:5});
  assert.equal(observer()({...state,journal:{...journal,oldest:1}}).journal,null);
  const page={...journal,snapshot:1028,instance:secret,next:secret,gap:true,lost:1,stale:false,
    events:['client.move','client.sample','admission.refused','signal.weak','ap.joined','wlan.delete_unsaved',
      'controller.reload','client.join','client.departure','admission.allowed',
      'client.signal_end','client.signal_expired'].map((code,i)=>({
        code,category:code.split('.')[0],sequence:1028-i,client:secret,ap:secret,identity:secret,
        title:secret,time:123,previous_ap:secret,reason:secret,slot:secret}))};
  const readPage=(data,ok=true)=>{
    const r=run(['journal'],typeof data==='string'?data:JSON.stringify(data));
    assert.equal(r.status,ok?0:2);
    return JSON.parse(r.stdout);
  };
  assert.deepEqual(readPage(page),{status:'decoded',capacity:1024,retained:1024,evicted:5,
    returned:12,more:true,stale:false,gap:true,lost:1,
    categories:{controller:1,ap:1,wlan:1,client:6,signal:1,admission:2},
    counts:{joins:1,moves:1,departures:1,samples:1,signal_ends:1,signal_expiries:1,allowed:1,refused:1}});
  assert(readPage({...page,events:[],snapshot:0,next:'',gap:false,lost:0,stale:true}).stale);
  assert.equal(readPage({...page,events:[],next:''}).lost,1);
  assert.equal(readPage({...page,events:[{...page.events[0],sequence:6}],next:''}).more,false);
  for(const invalid of [{...page,events:Array(65).fill(page.events[0])},
    {...page,events:[page.events[0],page.events[0]]},{...page,events:[null]},
    {...page,events:[{category:secret,sequence:101}]},{...page,stale:true},
    {...page,events:[{...page.events[0],category:'ap'}]},{...page,lost:2},{...page,next:''},
    {...page,snapshot:0,next:'',events:[]},{...page,snapshot:0,next:'',events:[],stale:true},
    {...page,gap:false},JSON.stringify(page).padEnd(33281),'{"name":"'+secret])
    assert.deepEqual(readPage(invalid,false),{status:'unsupported'});
  const snapshotDevice = snapshot.devices[0];
  assert.equal(snapshotDevice.awaiting_discovery,false);
  assert.equal(snapshotDevice.roamingJoin,null);
  assert.equal(snapshotDevice.ethernet_ports,null);
  const inventory=(ports,override={},passive=false)=>observer()({...state,discovery_only:passive,
    devices:[{...state.devices[0],ethernet_ports:ports,...override}]}).devices[0].ethernet_ports;
  assert.deepEqual(inventory({join:0,discovery:2,firmware:2,source:secret,jack_map:secret}),
      {join:0,discovery:2,firmware:2,count:0,source:'join',inferred:false,conflict:true,profile_conflict:false,unsupported:false});
  for (const invalid of [secret,{},true,-1,256,1.5])
    assert.deepEqual(inventory({join:invalid,discovery:invalid,firmware:1}),
      {join:'invalid',discovery:'invalid',firmware:1,count:1,source:'firmware',inferred:true,conflict:false,profile_conflict:false,unsupported:false});
  assert.deepEqual(inventory({join:'duplicate',discovery:0,firmware:2,profile_conflict:true}),
    {join:'duplicate',discovery:0,firmware:null,count:0,source:'discovery',inferred:true,conflict:false,profile_conflict:true,unsupported:false});
  assert.equal(inventory({join:1},{status:'pending'}).count,null);
  assert.equal(inventory({join:1,firmware:2},{awaiting_discovery:true}),null);
  const stalePorts=observer()({...state,stale:true,devices:[{...state.devices[0],ethernet_ports:{join:1}}]});
  assert.equal(stalePorts.devices[0].ethernet_ports,null);
  assert.equal(inventory({join:255}).unsupported,true);
  assert.equal(inventory({join:1,discovery:0},{connected:false}).source,'discovery');
  assert.equal(inventory({join:1},{},true).count,null);
  const currentFlags=(flags,override={},passive=false)=>observer()({...state,discovery_only:passive,
    devices:[{...state.devices[0],roaming_join:flags,...override}]}).devices[0].roamingJoin;
  for(const ft18 of [false,true])for(const control25 of [false,true])for(const extra53 of [false,true]){
    const bits={ft18,control25,extra53};
    assert.deepEqual(currentFlags({...bits,private:secret}),bits);
    assert.equal(currentFlags(bits,{connected:false}),null);
    assert.equal(currentFlags(bits,{status:'pending'}),null);
    assert.equal(currentFlags(bits,{},true),null);
    for(const invalid of [secret,null,0,undefined])
      assert.equal(currentFlags({...bits,extra53:invalid}),null);
  }
  const waiting=observer()({...state,devices:[{...state.devices[0],connected:false,awaiting_discovery:true}]});
  assert.equal(waiting.devices[0].awaiting_discovery,true);
  assert(!JSON.stringify(waiting).includes(secret));
  const churn=observer()({...state,devices:['192.0.2.1','192.0.2.1','2001:db8::1',secret].map((ip,i)=>({
    ...state.devices[0],identity:'device'+i,connected:i!==1,source_ip:ip,session:i===3?secret:i+1
  }))});
  assert.deepEqual(churn.devices.map(d=>[d.address_family,d.shared_address,d.session]),
    [[4,true,1],[4,true,null],[6,false,3],[null,false,null]]);
  for(const raw of ['192.0.2.1','2001:db8::1',secret])assert(!JSON.stringify(churn).includes(raw));
  assert.equal(snapshotDevice.rate_samples,1);
  assert.equal(snapshotDevice.capability_source,null);
  assert.equal(snapshotDevice.invalid_capabilities,2);
  assert.equal(snapshotDevice.reconciliation[0].reported_clients,0);
  assert.equal(snapshotDevice.reconciliation[1].action,null);
  assert.deepEqual(snapshotDevice.power_levels,[6,null]);
  assert.equal(snapshotDevice.stations[0].signal_age,7);
  const presence=extra=>observer()({...state,devices:[{...state.devices[0],stations:[{
    element:2,mac:secret,ssid:secret,evidence:'join',slot:'radio1_wlan1',mapped:true,
    age:157,radio_presence_age:3,...extra}]}]}).devices[0].stations[0];
  assert.equal(presence().radio_presence_age,3);
  assert.equal(presence().slot_report_age,157);
  for (const change of [{mapped:false},{element:51},{evidence:'left'},{radio_presence_age:secret}])
    assert(!('radio_presence_age' in presence(change)));
  assert(!JSON.stringify(presence({age:secret})).includes(secret));
  const radioSample=(radio,hint)=>observer()({...state,devices:[{...state.devices[0],stations:[{
    element:51,mac:secret,ssid:secret,name:secret,evidence:'sample',slot:'',mapped:false,
    reported_radio:radio,slot_hint:hint}]}]}).devices[0].stations[0];
  const seen=radioSample(1,'radio1_wlan1');
  assert.deepEqual([seen.reported_radio,seen.slot_hint,seen.slot,seen.mapped],[1,'radio1_wlan1',null,false]);
  assert.equal(radioSample(2,'radio1_wlan1').slot_hint,null);
  assert(!JSON.stringify([seen,radioSample(secret,secret)]).includes(secret));
  assert.deepEqual(snapshotDevice.channel_checks,[{radio:1,match:false}]);
  assert.deepEqual(snapshotDevice.scheduled_off,['radio1_wlan1',null]);
  assert.equal(snapshotDevice.schedule_deferred,true);
  assert.deepEqual(snapshotDevice.recovery,{set:[null],delete:['radio2_wlan1'],ready:false});
  // The previous command and the current schedule can legitimately disagree.
  const slot2='radio1_wlan2', slot3='radio1_wlan3';
  const schedulePeers=observer()({...state,devices:[[slot2,slot3],[slot3]].map((remove,i)=>({
    ...state.devices[0],identity:secret+i,scheduled_off:[slot2,slot3],
    schedule_deferred:i===0,recovery:{set:['radio1_wlan1'],delete:remove,ready:true},
    reconciliation:[{slot:slot2,desired:false,action:i?'delete':'set',result:'confirmed'}]
  }))});
  assert.deepEqual(schedulePeers.devices.map(d=>[d.schedule_deferred,d.recovery.delete,
    d.reconciliation[0].desired,d.reconciliation[0].action]),
    [[true,[slot2,slot3],false,'set'],[false,[slot3],false,'delete']]);
  assert(!JSON.stringify(schedulePeers).includes(secret));
  const failure={step:"delete",slot:slot3,code:0xfffffffe,completed:1,skipped:2};
  const rejected=observer()({...state,devices:[{...state.devices[0],result_code:failure.code,
    provision_failure:failure,recovery:{set:[],delete:[slot3],ready:true}}]}).devices[0];
  assert.deepEqual(rejected.provision_failure,failure);
  assert.equal(rejected.code,failure.code);
  assert.deepEqual(rejected.recovery.delete,[slot3]);
  const unsaved={identity:secret,title:'WLAN deletion acknowledged but not saved',slot:slot2};
  const checkpoint=observer()({...state,events:[unsaved,{...unsaved,slot:secret},
    {...unsaved,identity:'other',slot:slot3},{...unsaved,title:secret,slot:slot3}]});
  assert.deepEqual(checkpoint.devices[0].recent_unsaved_deletes,[slot2]);
  assert(!JSON.stringify(checkpoint).includes(secret));
  assert.equal(snapshotDevice.declined_requests,2);
  assert.deepEqual(snapshotDevice.provision_failure,{step:'wireless',slot:null,completed:2,skipped:1,code:3});
  assert.equal(snapshotDevice.stations[0].moves,2);
  assert.equal(snapshotDevice.stations[0].previous_slot,'radio2_wlan1');
  assert.equal(snapshotDevice.stations[0].last_move,undefined); // Older, missing age.
  const observedMove=(movement={},station={},ap={})=>{
    const d=state.devices[0], c=d.stations[0];
    const report=observer()({...state,devices:[{...d,...ap,stations:[{...c,
      movement:{...c.movement,age:0,...movement},...station}]}]});
    assert(!JSON.stringify(report).includes(secret));
    return report.devices[0].stations[0].last_move;
  };
  assert.deepEqual(observedMove(),{scope:'within_ap',age:0});
  assert.deepEqual(observedMove({ap:secret+'2',age:181,slot:'radio1_wlan1'}),{scope:'between_aps',age:181});
  for (const fields of [{age:-1},{age:secret},{count:0},{ap:null},{slot:secret},{slot:'radio1_wlan1'}])
    assert.equal(observedMove(fields),undefined);
  for (const row of [{mapped:false},{evidence:'left'},{evidence:'sample'},{slot:secret}])
    assert.equal(observedMove({},row),undefined);
  assert.equal(observedMove({},{},{connected:false}),undefined);
  assert.equal(snapshotDevice.stations[0].alternative_slot,null);
  const diag = snapshotDevice.dtls;
  assert.equal(diag.last_failure.reason,'certificate');
  assert.equal(diag.last_failure.alert,48);
  assert.equal(diag.current.client_version,'DTLSv1.2');
  assert.equal(diag.current.elapsed_ms,30);
  assert.equal(diag.timeouts,0);
  assert.equal(snapshotDevice.slots[0].code, 0);
  assert.deepEqual(snapshotDevice.slots.map(s=>s.slot), ['radio1_wlan1','radio2_wlan3']);
  assert.deepEqual(snapshotDevice.multi_link, { requests: 1, links: 2 });
  assert.deepEqual(snapshotDevice.statistics,
    { age: 3, radios: 1, wlans: 1 });
  // Isolated R5010 inner TLV. Deliberately different bands and flags.
  const control=Buffer.from([0,87,0,36, 1,0,1,
    7,-95,1,-60,40,0,1, 9,-61,0,-94,1,1,20, 10,5,0,3,
    ...Buffer.from(secret)]);
  assert.equal(control.length,40);
  const decode=(bytes,status=0)=>{
    const result=run(['roam-control','r5010'],bytes);
    assert.equal(result.status,status);
    assert.equal(result.stderr,'');
    return JSON.parse(result.stdout);
  };
  const expectedControl={
    status:'decoded',evidence:'r5010_control_only',switchCodes:{k:1,v:0,r:1},
    band24:{triggerRssiDbm:-95,removeRssiSwitchCode:1,removeRssiDbm:-60,
      triggerRatePercent:40,removeRateSwitchCode:0,removeRatePercent:1},
    band5:{triggerRssiDbm:-61,removeRssiSwitchCode:0,removeRssiDbm:-94,
      triggerRatePercent:1,removeRateSwitchCode:1,removeRatePercent:20},
    checkSeconds:10,differenceDb:5,exclusionSeconds:0,
    advertisement:null,action:null,outcome:null
  };
  assert.deepEqual(decode(control),expectedControl);
  buildControls(control,expectedControl);
  setupChanges(control);
  stationLifetimes();
  const opaque=Buffer.from(control);
  opaque[7]=opaque[14]=255;
  opaque.fill(255,24);
  assert.deepEqual(decode(opaque),expectedControl);
  const unknown=decode(Buffer.from(control).fill(255,4));
  assert.deepEqual(unknown.switchCodes,{k:null,v:null,r:null});
  assert(Object.values(unknown.band24).concat(Object.values(unknown.band5),
    unknown.checkSeconds,unknown.differenceDb,unknown.exclusionSeconds).every(v=>v===null));
  assert.deepEqual(decode(Buffer.alloc(0),2),{status:'missing'});
  for (const bad of [control.subarray(1),control.subarray(4),Buffer.concat([control,control]),
       Buffer.from(control).fill(88,1,2),Buffer.from(control).fill(35,3,4),
       Buffer.from(control).fill(1,0,1),Buffer.alloc(65536)])
    assert.deepEqual(decode(bad,2),{status:'unsupported'});
  assert.equal(run(['roam-control','r488'],control).status,1);
  triggerReports();
  candidateLists();

  const {roam,iptv,replacement,reconcile}=require('../tools/lab-plans');
  const managed=['radio1_wlan1','radio1_wlan2'];
  const network={slot:managed[0],ssid:secret,vlan:0,security:1};
  const fixture={desired:[network],observed:[{...network,vlan:4},{...network,slot:'radio2_wlan1'}],
    managed,complete:true,completed:1};
  const simulated=JSON.parse(run(['reconcile-plan'],JSON.stringify(fixture)).stdout);
  assert.deepEqual(simulated.plan.steps,[{op:'delete',slot:managed[0]},{op:'set',slot:managed[0]}]);
  assert.deepEqual(simulated.plan.conflict,['radio2_wlan1']);
  assert.deepEqual(simulated.afterInterruption.steps,[{op:'set',slot:managed[0]}]);
  assert.deepEqual(reconcile({...fixture,completed:2}).afterInterruption.steps,[]);
  // Interrupt every step of a replacement, removal and creation together.
  const extra={...network,slot:'radio2_wlan2'};
  const mixed={...fixture,desired:[network,extra],observed:[...fixture.observed,{...network,slot:managed[1]}]};
  const steps=reconcile(mixed).plan.steps;
  assert.deepEqual(steps.map(s=>s.op),['delete','delete','set','set']);
  for(let completed=0;completed<=steps.length;completed++){
    const interrupted=reconcile({...mixed,completed});
    assert.deepEqual(interrupted.afterInterruption.steps,steps.slice(completed));
    assert.deepEqual(interrupted.afterInterruption.conflict,['radio2_wlan1']);
    const actual=new Map(mixed.observed.map(r=>[r.slot,r]));
    for(const {op,slot} of steps.slice(0,completed)){
      if(op==='delete')actual.delete(slot);
      else actual.set(slot,mixed.desired.find(r=>r.slot===slot));
    }
    const readback={complete:true,observed:[...actual.values()]};
    const retry=reconcile({...mixed,completed,readback}).retry;
    assert.deepEqual(retry,interrupted.afterInterruption);
    assert.deepEqual(reconcile({...mixed,completed,readback}).retry,retry);
  }
  const partial=reconcile({...fixture,observed:[],complete:false,completed:0});
  assert.deepEqual(partial.plan.unknown,managed);
  assert.deepEqual(partial.plan.steps,[]);
  const stale=reconcile({...fixture,completed:2,readback:{complete:true,observed:fixture.observed}});
  assert.deepEqual(stale.afterInterruption.steps,[]);
  assert.deepEqual(stale.retry,stale.plan);
  const missing=reconcile({...fixture,readback:{complete:false,observed:[]}});
  assert.deepEqual(missing.retry.steps,[]);
  assert.deepEqual(missing.retry.unknown,managed);
  assert.throws(()=>reconcile({...fixture,readback:{observed:[]}}));
  assert.throws(()=>reconcile({...fixture,completed:3}));
  assert.throws(()=>reconcile({...fixture,desired:[network,network]}));
  const from='02:00:00:00:00:11',to='02:00:00:00:00:22';
  const current={ap:from,ssid:secret,vlan:0,security:secret,rssi:-77,age:0,
    online:true,mapped:true,load:50};
  const candidate={...current,ap:to,rssi:-60,admitted:true};
  const trial={current,candidates:[candidate],dwellSeconds:60};
  const {balance}=require('../tools/lab-plans');
  const fleet={radios:[{ap:from,clients:10,limit:10,load:90},{ap:to,clients:5,limit:10,load:35}],
    clients:[1,2,3].map(i=>({...trial,client:'02:00:00:00:00:0'+i,sinceAction:121,singleLink:true}))};
  assert.deepEqual(JSON.parse(run(['balance-plan'],JSON.stringify(fleet)).stdout),{
    before:100,after:80,moves:[{client:1,candidate:1},{client:2,candidate:1}]});
  assert.equal(balance({...fleet,budget:1}).moves.length,1);
  const third='02:00:00:00:00:33',peer={...candidate,ap:third};
  const clients=fleet.clients.map(c=>({...c,candidates:[peer,candidate]})).reverse();
  const radios=[...fleet.radios,{...fleet.radios[1],ap:third}];
  assert.deepEqual(balance({radios,clients,budget:1}).moves,[{client:3,candidate:2}]);
  assert.equal(roam({...trial,candidates:[peer,candidate]}).candidate,2);
  for(const candidates of [[candidate,{...candidate,admitted:false}],[null],[candidate,candidate]]){
    assert.equal(roam({...trial,candidates}).decision,'stay');
    assert.deepEqual(balance({radios,clients:[{...clients[0],candidates}]}).moves,[]);
  }
  // Replay four observations after one tentative move. A noisy reverse
  // signal cannot move that client again during the cooldown.
  for(const [elapsed,rssi] of [[1,-62],[30,-60],[60,-63],[119,-61]]){
    const back={...clients[0],current:{...candidate,rssi:-62},sinceAction:elapsed,
      candidates:[{...current,rssi,admitted:true}]};
    const reverse=radios.slice(0,2).map((r,i)=>({...r,clients:i?10:5,load:i?90:35}));
    assert.deepEqual(balance({radios:reverse,clients:[back]}).moves,[]);
    assert.equal(balance({radios:reverse,clients:[{...back,sinceAction:120}]}).moves.length,1);
  }
  for (const change of [{singleLink:false},{sinceAction:30},{candidates:[{...candidate,vlan:1}]},
      {candidates:[{...candidate,age:17}]},{current:{...current,mapped:false}}])
    assert.equal(balance({...fleet,clients:[{...fleet.clients[0],...change}]}).moves.length,0);
  assert.throws(()=>balance({...fleet,clients:[fleet.clients[0],fleet.clients[0]]}));
  assert.throws(()=>balance({...fleet,radios:[fleet.radios[0],fleet.radios[0]]}));
  const decision=JSON.parse(run(['roam-plan'],JSON.stringify(trial)).stdout);
  assert.deepEqual(decision,{decision:'consider',candidate:1,gain:170});
  assert.equal(roam({...trial,dwellSeconds:59}).decision,'hold');
  assert.equal(roam({...trial,current:{...current,age:15}}).decision,'insufficient_evidence');
  assert.equal(roam({...trial,current:{...current,rssi:-68}}).decision,'healthy');
  for(const bad of [{vlan:10},{security:''},{ssid:'other'},{age:15},{online:false},
      {mapped:false},{ap:from},{rssi:-71},{admitted:false},{load:90}])
    assert.equal(roam({...trial,candidates:[{...candidate,...bad}]}).decision,'stay');
  assert.equal(roam({...trial,candidates:[candidate,{...candidate,ap:'02:00:00:00:00:33',load:25}]}).candidate,2);

  const ports={ports:5,uplink:1,management:1,protectedPorts:[2],receivers:[
    {port:3,vlan:12},{port:4,vlan:12},{port:5,vlan:14}]};
  assert.deepEqual(JSON.parse(run(['iptv-plan'],JSON.stringify(ports)).stdout),
    {receivers:3,groups:[2,1],unused:0});
  for(const bad of [{port:1},{port:2},{port:4},{port:6},{vlan:0},{vlan:4095}])
    assert.throws(()=>iptv({...ports,receivers:[{port:3,vlan:12,...bad},ports.receivers[1]]}));

  {
    const {simulate,encodePorts,decodePorts}=require('../tools/lab-sim');
    const encoded=encodePorts(0x80000001,[12,...Array(30).fill(0),4094]);
    assert.equal(encoded.subarray(0,12).toString('hex'),'80000001800000010020000c');
    assert.equal(decodePorts(encoded).values[31],4094);
    assert.throws(()=>decodePorts(encoded.subarray(0,73)));
    encoded[4]=0;
    assert.throws(()=>decodePorts(encoded));
    assert.throws(()=>encodePorts(1,[0,1]));
    const switchPlan={...ports,kind:'iptv',order:[5,3,4,2],previous:[0,12,1,9]};
    assert.deepEqual(simulate(switchPlan),{state:'simulated',bodyBytes:18,changed:2,restored:true});
    assert.equal(simulate({...switchPlan,previous:[14,12,12,9]}).state,'unchanged');
    assert.throws(()=>simulate({...switchPlan,order:[5,3,3,2]}));
    assert.throws(()=>simulate({...switchPlan,order:[5,3,1,2]}));

    const mesh={kind:'mesh',root:from,child:secret,parents:[]};
    const discover={at:0,op:'discover',node:secret,role:'enrollee'};
    const select={at:1,op:'select',attempt:1,node:secret,parent:from,consent:true};
    const meshRun=(...events)=>simulate({...mesh,events:[discover,select,...events]}).state;
    const accept={...select,at:2,op:'accept'},link={...accept,at:3,op:'link'};
    assert.equal(meshRun(accept),'await_link');
    assert.equal(meshRun(accept,{...link,parent:to}),'await_link');
    assert.equal(meshRun(accept,link),'linked');
    assert.equal(meshRun(accept,link,{...link,op:'wired'}),'wired');
    assert.equal(meshRun(accept,link,{...link,op:'unpair'}),'idle');
    assert.equal(meshRun({...accept,op:'reject'}),'rejected');
    assert.equal(meshRun({...accept,op:'cancel'},accept),'cancelled');
    assert.equal(meshRun(accept,{...link,at:60}),'expired');
    assert.equal(meshRun({...accept,op:'restart'},{...discover,at:2},{...select,at:3},{...accept,at:4}),'discovered');
    assert.throws(()=>simulate({...mesh,parents:[{node:from,parent:secret}]}));
    assert.equal(simulate({...mesh,events:[discover,{...select,consent:false},accept]}).state,'discovered');
    assert.throws(()=>meshRun(link,accept));

    const device={id:from,model:secret,revision:'v1',version:'1'};
    const image={...device,version:'2'};
    const fw={kind:'firmware',size:1025,device,image};
    const first={at:1,index:0,op:'ack'},second={...first,at:4,index:1};
    const rejoin={...image,at:5,op:'rejoin'};
    const transfer=(...events)=>simulate({...fw,events}).state;
    assert.equal(transfer(first,second),'rejoin');
    assert.equal(transfer(first,second,rejoin),'verified');
    assert.equal(transfer(first,second,{...rejoin,id:to}),'rejoin');
    assert.equal(transfer(first,second,{...rejoin,revision:'v3'}),'rejoin');
    assert.equal(transfer(first,second,{...rejoin,version:'1'}),'version_mismatch');
    assert.equal(transfer({...first,corrupt:true},second),'corrupt');
    assert.equal(transfer(second),'gap');
    assert.equal(transfer(...Array(4).fill({...first,op:'retry'})),'retry_limit');
    assert.equal(transfer(first,{op:'cancel',at:2}),'cancelled');
    assert.equal(transfer(first,{...second,at:31}),'timeout');
    assert.equal(transfer(first,{op:'interrupt',at:2},second),'interrupted');
    assert.equal(transfer(first,first,{op:'interrupt',at:2},{op:'resume',index:1,at:3},second,rejoin),'verified');
    assert.equal(simulate({...fw,image:{...image,revision:'v2'}}).state,'incompatible');
    assert.throws(()=>simulate({...fw,size:1e8}));
    const rehearsal={...fw,events:[first,second,rejoin]};
    assert.equal(JSON.parse(run(['simulate'],JSON.stringify(rehearsal)).stdout).state,'verified');
    assert.equal(run(['simulate'],JSON.stringify({kind:secret})).status,1);

    const owner={...current,slot:'radio1_wlan1',session:'one',generation:2,instance:'a',singleLink:true};
    const dest={...candidate,session:'two',slot:'radio1_wlan2'};
    const intent={...trial,current:owner,candidates:[dest],kind:'roam',sinceAction:120,consent:true};
    const ack={...owner,op:'ack',at:0},leave={...ack,op:'leave',at:1};
    const join={...dest,instance:'a',op:'join',at:2,generation:3};
    const act=(kind,...events)=>simulate({...intent,kind,events});
    assert.equal(act('roam',ack).state,'pending');
    assert.equal(act('roam',ack,leave).state,'await_join');
    assert.equal(act('roam',ack,leave,join).state,'moved');
    assert.equal(act('roam',{...join,session:'old'}).state,'superseded');
    assert.equal(act('roam',{...ack,instance:'b'}).state,'stale');
    assert.equal(act('roam',{...join,at:15}).state,'timeout');
    assert.equal(act('disconnect',ack,leave).state,'departed');
    assert.equal(act('disconnect',{...leave,session:'previous'}).state,'stale');
    assert.equal(act('disconnect',{op:'tick',at:10}).state,'pending');
    assert.throws(()=>act('disconnect',{...ack,op:'bad'}));
    assert.equal(act('disconnect',{...leave,generation:1}).state,'pending');
    assert.equal(act('disconnect',join, {...leave,at:3}).state,'superseded');
    assert.equal(simulate({...intent,sinceAction:119}).state,'cooldown');
    assert.throws(()=>simulate({...intent,current:{...owner,singleLink:false}}));
    const otherBand={...dest,session:'one',slot:'radio2_wlan1',ap:from};
    const band={...intent,kind:'band',candidates:[otherBand],events:[{...join,...otherBand}]};
    assert.equal(simulate(band).state,'moved');
    assert.equal(simulate({...band,candidates:[{...otherBand,vlan:17}]}).state,'stay');

    const toggle={kind:'radio',index:1,enabled:false,observed:true,management:false,backhaul:false,alternate:true};
    const report={op:'report',index:1,enabled:false,at:2};
    assert.equal(simulate({...toggle,events:[report]}).state,'matched');
    assert.equal(simulate({...toggle,events:[{...report,enabled:true}]}).state,'different');
    assert.equal(simulate({...toggle,events:[{op:'tick',at:30}]}).state,'timeout');
    assert.equal(simulate({...toggle,enabled:true,observed:false,events:[{...report,enabled:true}]}).state,'matched');
    assert.equal(simulate({...toggle,events:[{...report,op:'ack'}]}).state,'pending');
    assert.equal(simulate({...toggle,events:[{...report,index:2}]}).state,'pending');
    for (const change of [{management:true},{backhaul:true},{alternate:false}])
      assert.equal(simulate({...toggle,...change}).state,'protected');
    const flow={slot:owner.slot,up:8,down:16};
    const packet={at:0,op:'up',slot:owner.slot,bytes:1000};
    const qos={kind:'limits',wlans:[flow,{...flow,slot:dest.slot}],events:[
      packet,packet,{...packet,op:'down',bytes:2000},{...packet,slot:dest.slot},{...packet,at:500,bytes:500}]};
    assert.deepEqual(simulate(qos),{passed:4500,dropped:1000});
    assert.throws(()=>simulate({...qos,wlans:[flow,flow]}));
    assert.throws(()=>simulate({...qos,wlans:[flow]}));
  }

  const source={identity:from,base_mac:from,model:secret,hardware:'1.0',status:'adopted',connected:false};
  const target={...source,identity:to,base_mac:to,status:'pending'};
  const moveAP={from,to,status:{devices:[source,target]},
    config:[{type:'controller',interface:'lo'},{type:'wlan',aps:from,key:secret,deny_mac:[from]},
      {type:'radio',ap:from}],
    state:{version:2,devices:{[from]:{profiles:['default'],driver:'modern',info:source,managed_slots:['radio1_wlan1']}}}};
  assert.deepEqual(replacement(moveAP),{networks:1,radios:1,profiles:1,exported:false});
  assert.throws(()=>replacement({...moveAP,config:[...moveAP.config,{type:'radio',ap:to}]}));
  for (const bad of [{model:'other'},{hardware:'2.0'},{connected:true},{status:'adopted'}])
    assert.throws(()=>replacement({...moveAP,status:{devices:[source,{...target,...bad}]}}));
  const output=dir+'/new';
  moveAP.state.devices[from].ap_group='g1';
  assert.throws(()=>replacement(moveAP));
  moveAP.state.ap_groups={last:1,names:{g1:secret}};
  assert.equal(run(['replace-plan',output],JSON.stringify(moveAP)).status,0);
  assert.equal(run(['replace-plan',output],JSON.stringify(moveAP)).status,1);
  assert.equal(fs.statSync(output+'/config.json').mode&0o077,0);
  const staged=JSON.parse(fs.readFileSync(output+'/config.json'));
  assert.equal(staged[0].discovery_only,'1');
  assert.deepEqual(staged[1].aps,[to]);
  assert.deepEqual(staged[1].deny_mac,[from]);
  assert.equal(staged[2].ap,to);
  const rollback=JSON.parse(fs.readFileSync(output+'/rollback/config.json'));
  assert.equal(rollback[0].discovery_only,'1');
  assert.equal(rollback[1].aps,from);
  assert.deepEqual(JSON.parse(fs.readFileSync(output+'/rollback/native.json')),moveAP.state);
  assert.equal(fs.statSync(output+'/rollback/native.json').mode&0o077,0);
  assert.throws(()=>replacement({...moveAP,status:{devices:[source,target,{identity:'other',base_mac:to}]}}));
  const migrated=JSON.parse(fs.readFileSync(output+'/native.json')).devices;
  assert(!migrated[from]);
  assert.equal(migrated[to].driver,'probe');
  assert.equal(migrated[to].ap_group,'g1');
  assert.deepEqual(migrated[to].managed_slots,[]);
  const caps={source:'join',model_id:7,hardware:'2.0',mesh:true,trunk:false,
    cloud_upgrade:secret,radios:[{band_ghz:'5'},{band_ghz:'5'},{band_ghz:'2.4'}]};
  const legacyTrigger={element:88,radio:1,age:119,station_rows:1,with_neighbors:1,observations:2,
    rssi_min:-72,rssi_max:-72,noise_floor:-96,load_pct:0};
  const trigger={...legacyTrigger,source_match:0,source_elsewhere:1,source_unknown:0};
  const rrm={element:93,radio:1,age:0,neighbor_rows:1,with_samples:0,samples:0,
    rssi_min:null,rssi_max:null,neighbor_type:0};
  const joined={...state.devices[0],model:secret,hardware:'2.0',capabilities:caps,
    neighbor_reports:[{...trigger,station:secret,bssid:secret},{...rrm,rssi_min:secret,source_match:secret},
      null,{...trigger,age:120},{...rrm,radio:32},{...trigger,observations:13},
      {...rrm,samples:1},{...rrm,element:89},{...trigger,station_rows:secret}],
    vendor_elements:{2:3,3:0,87:2,88:0,89:secret,93:5,123:1,135:-1,136:2,155:1,156:7,999:secret}};
  const discovery={...joined,identity:'other',capabilities:{...caps,source:'discovery'}};
  const devices=[joined,discovery,{...joined,identity:'offline',connected:false}];
  const inv=JSON.parse(run(['snapshot'],JSON.stringify({...state,devices})).stdout);
  assert.deepEqual(inv.meshInventory,{reported:1,with2GHz:1,with5GHz:1});
  assert.deepEqual(inv.devices[0].indicators,{source:'join',mesh:true,trunk:false,
    cloud_upgrade:null,large_fw_upgrade:null});
  assert.deepEqual(inv.devices[0].stationElements,{2:3,3:0});
  for(const vendor_elements of [undefined,{2:-1,3:secret},{2:1.5,3:[]}]){
    const snap=observer()({...state,devices:[{...joined,vendor_elements}]});
    assert.deepEqual(snap.devices[0].stationElements,{2:null,3:null});
    assert(!JSON.stringify(snap).includes(secret));
  }
  assert.deepEqual(inv.devices[0].roamingElements,{
    87:2,88:0,89:null,92:null,93:5,123:1,124:null,135:null,136:2,155:1,156:7,157:null});
  assert.deepEqual(inv.devices[0].neighborReports,[trigger,rrm]);
  const samples=reports=>observer()({...state,devices:[{...joined,neighbor_reports:reports}]})
    .devices[0].neighborReports;
  const missingCounts={...legacyTrigger,source_match:null,source_elsewhere:null,source_unknown:null};
  for (const r of [legacyTrigger,{...trigger,source_unknown:undefined},{...trigger,source_match:secret},
    {...trigger,source_unknown:1},{...trigger,source_match:-1,source_unknown:1},
    {...trigger,source_match:0.5,source_elsewhere:0.5}])
    assert.deepEqual(samples([r]),[missingCounts]);
  const zero={...trigger,station_rows:0,with_neighbors:0,observations:0,
    source_elsewhere:0,rssi_min:null,rssi_max:null};
  assert.deepEqual(samples([zero]),[zero]);
  assert.equal(inv.devices[2].neighborReports,null);
  assert.equal(snapshotDevice.neighborReports,null);
  const excess={...joined,neighbor_reports:Array(17).fill(trigger)};
  assert.equal(observer()({...state,devices:[excess]}).devices[0].neighborReports,null);
  assert.equal(inv.devices[1].indicators.source,'discovery');
  assert.equal(snapshotDevice.indicators.mesh,null);
  const second={...joined,identity:'second'};
  assert.equal(observer()({...state,devices:[joined,second]}).meshInventory.with5GHz,2);

  // The output contains no paths, manufacturer strings, checksums or identifiers.
  const image=dir+'/image', reference=dir+'/reference';
  const ref={model:secret,hardware:'2.0',model_id:7,bytes:3,
    sha256:require('node:crypto').createHash('sha256').update('abc').digest('hex')};
  fs.writeFileSync(image,'abc');
  const compare=(list,overrides={})=>{
    fs.writeFileSync(reference,JSON.stringify({...ref,...overrides}));
    return run(['image-check',image,reference],JSON.stringify({devices:list}));
  };
  const match=compare(devices);
  assert.equal(match.status,0);
  assert.deepEqual(JSON.parse(match.stdout),{sizeMatch:true,digestMatch:true,matchingDevices:1});
  assert.equal(compare([joined,second]).status,2);
  assert.equal(compare([discovery]).status,2);
  assert.equal(compare([joined],{model_id:8}).status,2);
  assert.equal(compare([joined],{model:secret+' edition'}).status,2);
  assert.equal(compare([{...joined,hardware:'1.0'}]).status,2);
  assert.equal(compare([joined],{sha256:'bad'}).status,1);
  fs.writeFileSync(image,'abd');
  assert.equal(compare([joined]).status,2);
  fs.writeFileSync(image,'ab');
  assert.equal(JSON.parse(compare([joined]).stdout).digestMatch,null);

  const first={mac:secret,ap:'a',generation:10,joined_ms:0,slot:'radio1_wlan1',ssid:secret,vlan:0};
  const start={type:'snapshot',associations:[first]};
  const change=(a,ap,slot,joined_ms)=>({...first,type:'move',ap,slot,joined_ms,
    generation:a.generation+1,previous_generation:a.generation,previous_ap:a.ap,previous_slot:a.slot});
  const away=change(first,'b','radio2_wlan1',200);
  const refresh={...away,type:'refresh',generation:12,previous_generation:11,joined_ms:29000};
  const back=change(refresh,'a',first.slot,30200);
  const other={...change(back,'b',away.slot,31000),ssid:'guest'};
  const stream=events=>events.map((e,i)=>JSON.stringify({instance:secret,sequence:i,...e})).join('\n');
  const trialEvents=[start,away,refresh,back,other];
  const path=dir+'/moves';
  fs.writeFileSync(path,stream(trialEvents));
  assert.deepEqual(JSON.parse(run(['moves',path]).stdout),
    {apChanges:2,bandChanges:2,networkChanges:1,returnsWithin30s:1});
  assert.equal(movements(stream([start,away,refresh,{...back,joined_ms:30201}])).returnsWithin30s,0);
  const leave={...away,type:'leave'};
  assert.equal(movements(stream([start,away,leave,{...back,type:'join'}])).apChanges,1);
  assert.equal(movements(stream([start,{type:'heartbeat',sequence:0},{...away,sequence:1}])).apChanges,1);
  for (const invalid of [{sequence:3},{instance:'restart'},{previous_generation:2},
    {previous_slot:secret},{previous_ap:secret},{type:'refresh'},{joined_ms:-1}])
    assert.throws(()=>movements(stream([start,{...away,...invalid}])));
  fs.writeFileSync(path,stream([start,back]));
  assert.equal(run(['moves',path]).status,1);
  assert.equal(run(['snapshot'], secret).status, 1);
  assert.equal(run(['watch','-bad', '1']).status, 1);
  fs.writeFileSync(dir + '/ssh', '#!/bin/sh\necho private-fixture >&2\necho \'' + input + '\'\n', { mode: 0o700 });
  const watch = run(['watch', 'lab', '1']);
  assert.equal(watch.status, 0);
  assert.equal(JSON.parse(watch.stdout.trim().split('\n').pop()).samples, 1);
  fs.writeFileSync(dir + '/ssh', '#!/bin/sh\necho private-fixture >&2\nexit 1\n');
  const offline = run(['watch', 'lab', '1']);
  assert.equal(offline.status, 1);
  assert.match(offline.stdout, /unavailable/);
  const observe = observer();
  assert.equal(observe(state).controller, 1);
  state.instance = 'restarted';
  state.devices[0].stations[0].slot = 'radio1_wlan2';
  const moved = observe(state);
  assert.equal(moved.controller, 2);
  assert.equal(moved.devices[0].stations[0].client, 1);
  assert.equal(moved.devices[0].stations[0].slot, 'radio1_wlan2');
  state.devices[0].dtls.current = {state:secret,stage:secret,reason:secret,client_version:secret,alert:secret};
  state.devices[0].dtls.last_failure.reason = secret;
  state.devices[0].phase = state.devices[0].stations[0].slot = secret;
  assert(!JSON.stringify(observe(state)).includes(secret));

  const req = Buffer.from('00104300000000000000000101000300', 'hex');
  const reply = Buffer.from(req);
  reply[11] = 2;
  const wlanRequest=Buffer.from(req), wlanResponse=Buffer.from(reply);
  wlanRequest.writeUInt32BE(0x0033dd01,8);
  wlanResponse.writeUInt32BE(0x0033dd02,8);
  const dtls = Buffer.from('0100000016feff000000000000000000010017fefd0001000000000001000100','hex');
  for (const le of [true, false]) {
    const out = capture(le, [
      [frame(50000,5246,wlanRequest)], [frame(5246,50000,wlanResponse)],
      [frame(50000,5246,req)], [frame(5246,50000,reply)], [frame(5246,50000,dtls)],
      [frame(5246,50000,dtls.subarray(0,-1))], [frame(68,67,Buffer.from(secret))],
      [frame(67,68,Buffer.alloc(0))], [frame(50000,5247,req)], [req,5]
    ]);
    assert.equal(out.frames,10);
    assert.equal(out.toController.discovery,1);
    assert.equal(out.fromController.discovery,1);
    assert.equal(out.fromController.handshake,1);
    assert.equal(out.fromController.application,1);
    assert.equal(out.unparsed,3);
    assert.equal(out.truncated,1);
    assert.equal(out.dataPort,1);
    assert.equal(out.toDhcpServer,1);
    assert.equal(out.fromDhcpServer,1);
    assert.deepEqual(JSON.parse(run(['pcap',dir + '/test']).stdout),out);
  }
  // Strip or stack the tag on synthetic IPv4 packets.
  const tags=(f,n)=>Buffer.concat([f.subarray(0,12),Buffer.alloc(4*n),f.subarray(16)]);
  function groupFrame(tagsCount,kind,extra=0) {
    const f=tags(frame(1200,1300,Buffer.alloc(extra)),tagsCount);
    for (let i=0;i<tagsCount;i++) f.writeUInt16BE(i===0 && tagsCount>1?0x88a8:0x8100,12+4*i);
    const p=14+4*tagsCount;
    f[p+16]=239;
    if (kind) {
      f[p+9]=2;
      f.fill(0,p+20);
      f[p+20]=kind;
      if (kind===0x22) f.writeUInt16BE(1,p+26);
    }
    return f;
  }
  for (const le of [true,false]) {
    const out=capture(le,[[groupFrame(0,0x11)],[groupFrame(1,0x16)],[groupFrame(1,0x17)],
      [groupFrame(2,0x22,8)],[groupFrame(2,0)],[groupFrame(1,0x22)],[groupFrame(2,0x11,2)],
      [groupFrame(1,0),1],[frame(100,101,Buffer.alloc(0))]]);
    assert.equal(out.unparsed,2);
    assert.equal(out.truncated,1);
    assert.deepEqual(out.multicast,{
      untagged:{queries:1,reports:0,leaves:0,udp:0},tagged:{queries:0,reports:1,leaves:1,udp:0},
      stacked:{queries:0,reports:1,leaves:0,udp:1}});
  }
  // Compare Access-Accept and the first DHCP packet without exporting identifiers.
  function radius(code, attrs=Buffer.alloc(0)) {
    const b=Buffer.alloc(20);
    b[0]=code;b[1]=7;b.writeUInt16BE(20+attrs.length,2);
    return code===1?frame(40100,1812,Buffer.concat([b,attrs])):frame(1812,40100,b);
  }
  const mac=Buffer.from('02000000000a','hex');
  const idText=mac.toString('hex').match(/../g).join('-');
  const attrs=Buffer.concat([Buffer.from([31,19]),Buffer.from(idText),Buffer.from([30,2+secret.length]),Buffer.from(secret)]);
  const discover=Buffer.alloc(244);
  discover.set([1,1,6]);mac.copy(discover,28);discover.writeUInt32BE(0x63825363,236);
  discover.set([53,1,1,255],240);
  const dhcp=frame(68,67,discover), access=radius(1,attrs);
  for(const le of [true,false]){
    const trial=(code,delta)=>capture(le,[[access],[radius(code),0,20000],[dhcp,0,20000+delta]]).admission;
    const yes=trial(2,5000);
    assert.equal(yes.withStation,1);assert.equal(yes.withCalledStation,1);
    assert.equal(yes.afterAccept,1);assert.equal(yes.minGapMs,5);
    assert(!JSON.stringify(yes).includes(idText));
    assert.equal(run(['pcap',dir+'/test']).status,0);
    assert.equal(trial(2,-3000).maxGapMs,-3);
    assert.equal(capture(le,[[dhcp],[access,0,2000],[radius(2),0,6000]]).admission.beforeRequest,1);
    const request=Buffer.from(discover);request[242]=3;
    assert.equal(capture(le,[[access],[radius(2),0,100],[frame(68,67,request),0,200]]).admission.minGapMs,0.1);
    request[12]=1;
    assert.equal(capture(le,[[access],[radius(2)],[frame(68,67,request)]]).admission.dhcpStarts,0);
    assert.equal(trial(2,0).simultaneous,1);
    assert.equal(trial(3,5000).minGapMs,null);
    assert.equal(trial(11,5000).challenges,1);
    assert.equal(capture(le,[[access],[access],[radius(2)],[dhcp]]).admission.ambiguous,1);
    assert.equal(capture(le,[[radius(1,Buffer.from([31,40]))]]).admission.malformed,1);
  }
  function record(type, body, epoch = 0) {
    const h = Buffer.alloc(17);
    h[0]=1; h[4]=type; h.writeUInt16BE(0xfeff,5);
    h.writeUInt16BE(epoch,7); h.writeUInt16BE(body.length,15);
    return Buffer.concat([h,body]);
  }
  function hello(type, body, offset=0) {
    const h = Buffer.alloc(12);
    h[0]=type; h.writeUIntBE(body.length,1,3); h.writeUIntBE(offset,6,3);
    h.writeUIntBE(body.length,9,3);
    return record(22,Buffer.concat([h,body]));
  }
  const common=Buffer.alloc(35);
  common.writeUInt16BE(0xfefd);
  common.write(secret,2);
  const server=Buffer.concat([common,Buffer.from([0,53,0])]);
  const wire=capture(true,[
    [frame(50000,5246,hello(1,Buffer.concat([common,Buffer.from([0,0,2,0,53,1,0])])))],
    [frame(5246,50000,hello(3,Buffer.from([254,255,1,1])))],
    [frame(5246,50000,hello(2,server))], [frame(5246,50000,hello(2,server,1))],
    [frame(50000,5246,record(21,Buffer.from([2,48])))],
    [frame(50000,5246,record(21,Buffer.from([2,70]),1))]
  ]);
  assert.equal(wire.toController.lastClientVersion,'DTLSv1.2');
  assert.equal(wire.fromController.cookieChallenges,1);
  assert.equal(wire.fromController.serverHellos,1);
  assert.equal(wire.fromController.lastServerVersion,'DTLSv1.2');
  assert.equal(wire.fromController.lastCipherId,53);
  assert.equal(wire.toController.lastPlainAlert,48);
  assert(!JSON.stringify(wire).includes(secret));
  fs.truncateSync(dir + '/test',26);
  assert.throws(() => summarize(dir + '/test'));
  fs.writeFileSync(dir + '/test',secret);
  assert.equal(run(['pcap',dir + '/test']).status,1);
  console.log('Lab tools passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
