// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {roamingSetup}=require('../tools/lab');

module.exports=(run,secret,builds)=>{
  const [small,panel,standard,edition]=builds;
  const replay=(plan,build=standard)=>roamingSetup(Buffer.from(JSON.stringify(plan)),build);
  const bad={status:'unsupported'};
  const on={cachedR:1,sharedR:1,acMarker:true};
  const reads={akm:2,wpa:2,driverAkm:2,openAuth:false};
  const psk={mode:'rsn_psk',akmWrite:true,wpaWrite:true,...reads};
  const sae={...psk,mode:'rsn_psk_sae',akm:1026,driverAkm:1026};
  const control={event:'control',r:1,enabled:true,...reads};
  const start={event:'steeringStart',steerable:true,enabled:true,...reads};
  const stop={...start,event:'steeringStop'};
  const toggle=(enabled,nameChanged,security)=>({event:'toggle',enabled,nameChanged,security});
  const reload=(security,radio)=>({event:'reload',radio,security});
  const write=(step,value,ok=true)=>({step,value,ok});
  const ft=(source,request,r,ftSuites=null,ftFlag=null,mobilityDomain=null)=>
    ({step:'ft',source,request,r,ifDriverSucceeds:{ftSuites,ftFlag,mobilityDomain}});
  const add=source=>ft(source,1,'enable','add_ft_psk',true,true);
  const clear=source=>ft(source,0,'disable','clear_ft_bits',false,false);
  const skip=reason=>({step:'skip',reason});
  const unknown=reason=>({step:'unknown',reason});
  const base=[write('akm',2),write('wpa',2)];
  const example={...on,events:[{event:'allocate'},start,control,reload(sae),control,
    toggle(true,false),reload(psk)]};

  for (const build of [standard,edition]) {
    // One cached request across a round trip. Neither an identical 87
    // nor the enable-only pass restores suites lost to a security edit.
    const row=(event,...steps)=>({event,...on,steps});
    assert.deepEqual(replay(example,build),{
      status:'simulated',evidence:'synthetic_ft_setup_only',build,events:[
        row('allocate',skip('no_direct_ft')),row('steeringStart',add('record')),
        row('control',skip('unchanged')),
        row('reload',write('akm',1026),write('wpa',2),clear('security_off')),
        row('control',skip('unchanged')),row('toggle',skip('no_direct_ft')),
        row('reload',...base,add('shared'))
      ],eligibility:null,applied:null,effective:null,advertisement:null,action:null,outcome:null
    });

    const sequence=(events,initial=on)=>replay({...initial,events},build).events;
    const steps=(events,initial)=>sequence(events,initial).map(e=>e.steps);
    // Control can latch before an active BSS exists. A changed radio
    // profile can later diverge from that cache. An equal control does
    // not synchronize them again. Startup reads the record directly.
    const divergent=sequence([{...control,enabled:false},toggle(true,false),
      {event:'radioChange',r:0},control,reload(psk),start,
      {event:'control',r:'failed'},start],{cachedR:0,sharedR:0,acMarker:false});
    assert.deepEqual(divergent.map(e=>[e.cachedR,e.sharedR,e.acMarker]),[
      [1,1,true],[1,1,true],...Array(6).fill([1,0,true])]);
    assert.deepEqual(divergent.map(e=>e.steps),[
      [skip('bss_disabled')],[skip('no_direct_ft')],[],[skip('unchanged')],
      [...base,clear('shared')],[add('record')],[skip('control_read_failed')],[add('record')]
    ]);

    // A service toggle can also clear or restore a name. That change
    // queues authentication even though the profile security is the same.
    assert.deepEqual(steps([toggle(false,true,psk),toggle(true,true,psk),toggle(true,false),
      toggle(true,null),toggle(true,true),stop,{...stop,enabled:false},start]),[
      [{step:'name',request:'clear'},...base,add('shared')],
      [{step:'name',request:'set'},...base,add('shared')],
      [skip('no_direct_ft')],[unknown('name_change')],
      [{step:'name',request:'set'},unknown('security_mode')],
      [add('record')],[skip('bss_guard')],[add('record')]
    ]);
    // JSON key order deliberately puts the separate radio group first.
    // Each invocation needs fresh reads, even after partial failure.
    const radio={r:1,...reads,driverAkm:66};
    const again=ft('radio',1,'enable','no_addition',true,true);
    assert.deepEqual(steps([
      reload(psk,{...radio,r:0}),reload(psk,radio),
      reload({...psk,akmWrite:false},radio),reload({...psk,wpaWrite:false},radio),
      reload({...psk,akmWrite:null}),reload({...psk,wpaWrite:undefined}),
      reload({...psk,akm:'failed'},radio),control,
      reload({...sae,wpa:'failed'},{r:0,akm:'failed'}),
      reload({...psk,akm:null}),reload({...psk,wpa:null}),reload(undefined,{r:0})
    ]),[
      [...base,add('shared'),clear('radio')],[...base,add('shared'),again],
      [write('akm',2,false),again],[write('akm',2),write('wpa',2,false),again],
      [write('akm',2,null)],[write('akm',2),write('wpa',2,null)],
      [...base,ft('shared',1,'akm_read_failed'),again],[skip('unchanged')],
      [write('akm',1026),write('wpa',2),ft('security_off',0,'wpa_read_failed'),
        ft('radio',0,'akm_read_failed')],
      [...base,ft('shared',1,null)],[...base,ft('shared',1,null)],[ft('radio',0,null)]
    ]);

    // Distinguish explicit off from a later security check suppressing
    // an enable. Neither writes the shared switch. The second mask is
    // an independent sample and cannot be seeded from the base write.
    const suppressed=ft('shared',1,'forced_disable','clear_ft_bits',false,false);
    assert.deepEqual(steps([
      reload({...psk,mode:'wpa_psk'}),reload({...psk,mode:'wpa_8021x'}),
      reload({...psk,mode:'wpa_rsn_psk',wpa:3}),reload({...psk,mode:'rsn_8021x',akm:1,driverAkm:1}),
      reload({...psk,mode:'wpa_rsn_8021x',wpa:3,driverAkm:null,openAuth:null}),
      reload({...psk,akm:1026}),reload({...psk,wpa:1}),
      reload({mode:'auth_only',authWrite:true,akm:0,wpa:0,driverAkm:0,openAuth:true}),
      reload({mode:'auth_only',authWrite:false})
    ]),[
      [write('akm',2),write('wpa',1),clear('security_off')],
      [write('akm',1),write('wpa',1),clear('security_off')],
      [write('akm',2),write('wpa',3),add('shared')],
      [write('akm',1),write('wpa',2),ft('shared',1,'enable','add_ft_8021x',true,true)],
      [write('akm',1),write('wpa',3),ft('shared',1,'enable',null,true,null)],
      [...base,suppressed],[...base,suppressed],
      [write('auth',1),ft('shared',1,'enable','no_addition',true,false)],
      [write('auth',1,false)]
    ]);

    assert.deepEqual(steps([control,{...control,r:0}],{cachedR:0}),[
      [add('control')],[clear('control')]]);
    assert.deepEqual(steps([{...start,enabled:false},{...start,steerable:false},start,
      reload(psk),reload({mode:null}),reload(undefined,reads),control,start],{}),[
      [skip('bss_guard')],[skip('bss_guard')],[unknown('bss_guard')],
      [...base,ft('shared',null,null)],[unknown('security_mode')],[ft('radio',null,null)],
      [unknown('previous_control')],[add('record')]
    ]);
    assert.deepEqual(steps([start],{...on,acMarker:false}),[[skip('bss_guard')]]);
    // The record alone cannot supply the authentication or radio request.
    // A known incompatible read still forces off in the entered setter.
    assert.deepEqual(steps([reload(psk,{...reads,akm:1026}),start],{cachedR:1,acMarker:true}),[
      [...base,ft('shared',null,null),ft('radio',null,'disable','clear_ft_bits',false,false)],
      [add('record')]
    ]);
    assert.deepEqual(steps([{...control,akm:'failed'},control,reload(psk)],{cachedR:0}),[
      [ft('control',1,'akm_read_failed')],[skip('unchanged')],[...base,add('shared')]
    ]);
    for (const old of [0,1]) {
      const [,after]=sequence([control,reload(psk)],{sharedR:old});
      assert.equal(after.sharedR,old?1:null);
    }
  }

  const args=['roam-setup','r5010',edition];
  const input=JSON.stringify(example).padEnd(4096);
  const result=run(args,input);
  assert.equal(result.status,0);
  assert.deepEqual(JSON.parse(result.stdout),replay(example,edition));
  assert.deepEqual(roamingSetup(Buffer.from(input+' '),edition),bad);
  for (const build of [small,panel,'xap3000gi-v1-20211210']) assert.deepEqual(replay(example,build),bad);
  const worst=Array(16).fill(reload(psk,{r:1,...reads}));
  assert.equal(replay({...on,events:worst}).events.length,16);
  assert.deepEqual(replay({events:Array(17).fill(control)}),bad);
  for (const plan of [{events:[]},{events:{}},{...example,acMarker:1},{...example,cachedR:2},
    {...example,sharedR:true},{...example,bsses:[{}]},
    ...[null,{},[],{event:secret},toggle(true,false,psk),toggle(1,true),toggle(false,true,{name:secret}),{event:'control',r:null},
      {...control,enabled:1},{...start,steerable:1},{event:'radioChange',r:null},
      reload(),reload(null),reload({mode:secret}),reload({...psk,akmWrite:1}),
      reload({...psk,authWrite:true}),reload({...psk,akm:-1}),reload({...psk,driverAkm:0x2000000}),
      reload(psk,{wpa:4}),reload(psk,{r:'1'}),reload(psk,{r:0,ssid:secret})]
      .map(e=>({events:[control,e]}))]) assert.deepEqual(replay(plan),bad);
  const invalid=run(args,JSON.stringify({events:[control,reload({...psk,mode:secret})]}));
  assert.equal(invalid.status,2);
  assert.deepEqual(JSON.parse(invalid.stdout),bad);
  assert.equal(invalid.stderr,'');

  // Two anonymous BSS histories. Only the MDIE body and complete RSN
  // AKM selectors from a single synthetic frame enter each observation.
  const rsn=type=>[0,15,172,type];
  const beacon={event:'beacon',mdie:[65,0,0],akms:[rsn(2),rsn(4)]};
  const probe={...beacon,event:'probeResponse'};
  const other={...probe,mdie:[0,65,0]};
  const enterprise={...probe,akms:[rsn(3)]};
  const join={event:'rejoin'},gap={event:'gap'},create={event:'vdevCreate'};
  const pair=(a,b,peer=edition)=>({peer,pair:[{...on,events:a},{events:b}]});
  const compare=(a,b=[probe])=>replay(pair(a,b));
  const summary=(a,b)=>{
    const {domain,suite}=compare(a,b);
    return [domain,suite];
  };
  const shared=['match','shared'],unknownPair=['unknown','unknown'];
  for (const left of [standard,edition]) for (const right of [standard,edition]) {
    const fixture=pair([control,reload(psk),beacon],[probe],right);
    const result=replay(fixture,left);
    assert.deepEqual(result,{
      status:'simulated',evidence:'synthetic_ft_pair_only',sides:[
        {build:left,state:'current',mdid:'matches_writer',suite:'ft_psk',events:[
          {event:'control',...on,steps:[skip('unchanged')]},
          {event:'reload',...on,steps:[...base,add('shared')]},
          {event:'beacon',...on,steps:[]}]},
        {build:right,state:'current',mdid:'matches_writer',suite:'ft_psk',
          events:[{event:'probeResponse',cachedR:null,sharedR:null,acMarker:null,steps:[]}]}
      ],domain:'match',suite:'shared',eligibility:null,applied:null,effective:null,advertisement:null,
      negotiated:null,action:null,outcome:null
    });
  }
  // Compare both octets, independently of policy. Equality can also
  // contradict BOTH static profiles. Never output the supplied ID.
  assert.deepEqual(summary([beacon],[other]),['different','shared']);
  assert.deepEqual(summary([beacon],[{...probe,mdie:[65,1,0]}]),['different','shared']);
  assert.deepEqual(summary([beacon],[{...probe,mdie:[65,0,1]}]),shared);
  const foreign={...beacon,mdie:[199,187,0]};
  const different=compare([foreign],[foreign]);
  assert.equal(different.domain,'match');
  assert.deepEqual(different.sides.map(s=>s.mdid),['differs_from_writer','differs_from_writer']);
  assert.doesNotMatch(JSON.stringify(different),/199|187|48071|172/);
  assert.deepEqual(summary([{...beacon,mdie:[]}]),['absent','shared']);
  assert.deepEqual(summary([{...beacon,mdie:null}]),['unknown','shared']);
  for (const akms of [[],[rsn(1),rsn(2)],[[1,15,172,4]]])
    assert.deepEqual(summary([{...beacon,akms}]),['match','missing']);
  assert.deepEqual(summary([{...beacon,akms:null}]),['match','unknown']);
  assert.deepEqual(summary([beacon],[enterprise]),['match','disjoint']);
  const both={...beacon,akms:[rsn(3),rsn(4),rsn(2)]};
  assert.deepEqual(summary([both],[enterprise]),shared);
  assert.deepEqual(summary([both],[probe]),shared);
  assert.deepEqual(summary([both,{...both,akms:[rsn(4),rsn(3)]}]),shared);
  const ftSae={...beacon,akms:[rsn(9)]};
  assert.deepEqual(summary([ftSae],[ftSae]),['match','unreviewed']);
  assert.deepEqual(summary([{...beacon,akms:[rsn(4),rsn(9)]}],
    [{...probe,akms:[rsn(3),rsn(9)]}]),['match','unreviewed']);

  // An FT setup attempt cannot supply missing evidence. Partial samples
  // never complete one another, and a conflict sticks until a boundary.
  const domainOnly={event:'beacon',mdie:beacon.mdie};
  const suiteOnly={event:'probeResponse',akms:probe.akms};
  assert.equal(compare([start,reload(psk)]).sides[0].state,'missing');
  assert.deepEqual(summary([start,reload(psk)]),unknownPair);
  assert.deepEqual(summary([domainOnly,suiteOnly]),['unknown','shared']);
  assert.deepEqual(summary([suiteOnly,domainOnly]),['match','unknown']);
  for (const conflict of [other,enterprise]) {
    const ambiguous=[beacon,{event:'beacon'},conflict,probe];
    assert.equal(compare(ambiguous).sides[0].state,'inconsistent');
    assert.deepEqual(summary(ambiguous),unknownPair);
    assert.deepEqual(summary([...ambiguous,gap,probe]),shared);
  }
  for (const change of [create,join,gap,{event:'allocate'},start,stop,control,{event:'control',r:'failed'},
    {event:'radioChange',r:0},reload(sae),reload({...psk,akm:'failed'}),toggle(false,false)]) {
    const stale=[beacon,change];
    assert.deepEqual(summary(stale),unknownPair);
    assert.deepEqual(summary([beacon],stale),unknownPair);
    assert.deepEqual(compare(stale).sides.map(s=>s.state),['stale','current']);
    assert.deepEqual(summary([...stale,probe]),shared);
  }
  const rebuild=compare([beacon,create,reload(sae),reload(psk)]);
  assert.deepEqual(rebuild.sides[0].events.map(e=>e.steps),[[],[{step:'initial_ft_flag',value:false}],
    [write('akm',1026),write('wpa',2),clear('security_off')],[...base,add('shared')]]);
  assert.equal(rebuild.sides[0].state,'stale');
  for (const boundary of [join,gap]) {
    const after=compare([beacon,boundary,control,reload(psk)]);
    assert.deepEqual(after.sides[0].events.slice(1).map(e=>e.steps),[
      [],[unknown('previous_control')],[...base,ft('shared',null,null)]]);
    assert.equal(after.domain,'unknown');
  }

  const good=pair([beacon],[probe],standard);
  const exact=JSON.stringify(good).padEnd(4096);
  const cli=run(args,exact);
  assert.equal(cli.status,0);
  assert.deepEqual(JSON.parse(cli.stdout),replay(good,edition));
  assert.deepEqual(roamingSetup(Buffer.from(exact+' '),edition),bad);
  assert.deepEqual(summary(Array(16).fill(beacon),Array(16).fill(probe)),shared);
  assert.deepEqual(summary([{...beacon,akms:Array(16).fill(rsn(4))}]),shared);
  for (const peer of [small,panel,'xap3000gi-v2-20230210',null,undefined]) {
    assert.deepEqual(replay({...good,peer}),bad);
    if (peer) assert.deepEqual(replay(good,peer),bad);
  }
  for (const plan of [{pair:[]}, {...good,pair:[good.pair[0]]},{...good,pair:[...good.pair,good.pair[1]]},
    {...good,events:[]},pair([beacon],Array(17).fill(probe)),{events:[beacon]},{events:[join]},
    ...[null,{...create,enabled:true},{...join,r:1},{...beacon,ssid:secret},
      ...[[65,0],[65,0,0,0],[-1,0,0],[0,256,0],['65',0,0],secret].map(mdie=>({...beacon,mdie})),
      ...[secret,Array(17).fill(rsn(4)),[4],[[0,15,172]],[[0,15,172,4.5]]].map(akms=>({...probe,akms}))]
      .map(e=>pair([beacon],[e]))]) assert.deepEqual(replay(plan),bad);
  const privateField=run(args,JSON.stringify(pair([beacon],[{...probe,raw:secret}])));
  assert.equal(privateField.status,2);
  assert.deepEqual(JSON.parse(privateField.stdout),bad);
  assert.equal(privateField.stderr,'');
};
