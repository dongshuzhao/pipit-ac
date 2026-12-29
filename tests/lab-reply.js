// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {replayReply,limit}=require('../tools/lab-reply');

module.exports=function tests(run,secret,builds) {
  const request={request:'listed',ignored:false,stationFound:true,receivingBssFound:true,running:true};
  const peer={iface:0,origin:'other_ap',sameSsid:true,enabled:true,channel:36,media:5};
  const local={...peer,iface:1,origin:'same_ap',channel:1,media:3};
  const excluded=[{...peer,origin:'receiver'},{...peer,iface:'unbound'},
    {...peer,iface:2},{...peer,sameSsid:false}];
  const fixture={...request,bsses:[...excluded,local,peer]};
  const encode=plan=>Buffer.from(JSON.stringify(plan));
  const replay=(patch,build=builds[0])=>replayReply(encode({...fixture,...patch}),build);
  const bad={status:'unsupported'};
  const selected=[
    {sameAp:true,enabledMarker:true,operatingClass:81,phy:7},
    {sameAp:false,enabledMarker:true,operatingClass:115,phy:9}
  ];
  for (const build of builds) {
    const result=replay({},build);
    assert.deepEqual(result,{status:'simulated',stage:'driver',entries:selected,
      driver:'entries_possible',observedReply:null,usablePeer:null});
    const args=['roam-reply',build];
    const cli=run(args,encode(fixture));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),result);
    for (const bsses of [[],excluded]) {
      const empty=replay({bsses},build);
      assert.deepEqual(empty.entries,[]);
      assert.equal(empty.driver,build==='xap3000gi-v2-20230209'?'token_only_possible':'empty_suppressed');
      assert.equal(empty.observedReply,null);
    }
    for (const [patch,stage] of [[{request:'omitted'},'outside_common_path'],
      [{request:'empty'},'outside_common_path'],[{ignored:true},'ignored'],
      [{stationFound:false},'no_station'],[{receivingBssFound:false},'no_receiving_bss'],
      [{running:false},'stopped'],[{request:'unlisted'},'unlisted']]) {
      const stopped=replay(patch,build);
      assert.equal(stopped.stage,stage);
      assert.equal(stopped.driver,null);
      assert.equal(stopped.entries,null);
    }
    // Local name membership does not make a different stored SSID eligible.
    // Earlier eligible radios can crowd out all other units, regardless of band.
    const first=Array(5).fill(local);
    assert.deepEqual(replay({bsses:[...excluded,...first,peer]},build).entries,Array(5).fill(selected[0]));
    assert.deepEqual(replay({bsses:[peer,...first]},build).entries,[selected[1],...Array(4).fill(selected[0])]);
    // Clearing the marker in place leaves a bound record eligible. Only
    // losing its binding or leaving the table frees this position here.
    const off={...local,enabled:false};
    const crowded=[off,...first.slice(1),peer];
    const retained=replay({bsses:crowded},build).entries;
    assert.deepEqual(retained[0],{...selected[0],enabledMarker:false});
    assert.equal(retained.some(row=>!row.sameAp),false);
    assert.deepEqual(replay({bsses:[{...off,iface:'unbound'},...crowded.slice(1)]},build).entries,
      replay({bsses:crowded.slice(1)},build).entries);
    assert.deepEqual(replay({bsses:crowded.slice(1)},build).entries.at(-1),selected[1]);
  }
  for (const key of Object.keys(fixture)) for (const absent of [null,undefined])
    assert.equal(replay({[key]:absent}).stage,'unknown');
  for (const field of ['iface','origin','sameSsid']) {
    const uncertain={...peer,[field]:null};
    assert.equal(replay({bsses:[uncertain,...Array(5).fill(peer)]}).entries,null);
    assert.equal(replay({bsses:[...Array(5).fill(peer),uncertain]}).entries.length,5);
  }
  assert.deepEqual(replay({bsses:[{origin:'receiver'},{iface:2},{...peer,enabled:null,channel:null,media:null}]}).entries,
    [{sameAp:false,enabledMarker:null,operatingClass:null,phy:null}]);
  const project=fields=>replay({bsses:[{...peer,...fields}]}).entries[0];
  for (const [channel,cls] of [[0,255],[1,81],[13,81],[14,82],[15,255],[16,112],[35,255],[36,115],
    [37,115],[48,115],[49,255],[52,118],[56,118],[57,255],[60,118],[64,118],[100,121],[101,255],
    [124,121],[128,121],[140,121],[144,255],[149,125],[150,125],[169,125],[170,255],[255,255]])
    assert.equal(project({channel}).operatingClass,cls);
  for (const [media,code] of [[0,2],[1,4],[2,4],[3,7],[4,7],[5,9],[6,0],[24,11],[255,0]])
    assert.equal(project({media}).phy,code);

  const args=['roam-reply',builds[0]];
  const exact=JSON.stringify({...request,bsses:Array(64).fill(peer)}).padEnd(limit);
  assert.equal(run(args,exact).status,0);
  for (const input of [exact+' ',secret,'null','[]',JSON.stringify({ssid:secret}),
    JSON.stringify({...fixture,bsses:[...Array(5).fill(peer),{bssid:secret}]})]) {
    const r=run(args,input);
    assert.equal(r.status,2);
    assert.deepEqual(JSON.parse(r.stdout),bad);
  }
  assert.deepEqual(JSON.parse(run(args,'').stdout),{status:'missing'});
  for (const patch of [{request:secret},{running:1},{bsses:{}},{bsses:Array(65).fill(peer)},
    {bsses:[null]},{bsses:[{channel:-1}]},{bsses:[{media:256}]},{bsses:[{origin:secret}]},
    {bsses:[{iface:3}]},{bsses:[{sameSsid:'yes'}]},{bsses:[{enabled:0}]},{bsses:[{rcpi:80}]},{constructor:0}])
    assert.deepEqual(replay(patch),bad);
  for (const build of ['ap1200gi-v3-20200812','xap1800gi-v1-20220704','r5010','unknown']) {
    assert.deepEqual(replayReply(encode(fixture),build),bad);
    assert.equal(run(['roam-reply',build],encode(fixture)).status,1);
  }
  assert.equal(run([...args,secret],encode(fixture)).status,1);
};
