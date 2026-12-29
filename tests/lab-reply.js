// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const {replayReply,limit}=require('../tools/lab-reply');

const plainScan=(width=null,center1=null,center2=null)=>({length:21,subelements:[
  {id:6,length:3,width,center1,center2},{id:3,length:1,preference:0}
]});
const unknownWidth={width:null,center1:null,center2:null};

function scanCoverage(run,secret,build,replay) {
  const path={hook:'normal',rrmFilter:false,frameAllocated:true,radioMode:'direct',servingBytes:6};
  const plan=(coverage,patch={},request='omitted')=>({request,driverPath:{...path,coverage,...patch}});
  const check=(...args)=>replay(plan(...args),build);
  const home={source:'home',sameRadio:true,sameChannel:true,frame:'beacon',linked:true};
  const common={sameRadio:true,triggered:true,prepared:'includes',custom:'none',allowed:true,
    interfaces:[{state:3,substate:19}],apCac:false,submitted:true,visited:true,frame:'probe',linked:true};
  const startup={...common,source:'startup_acs',acsBusy:false,reused:false};
  const background={...startup,source:'background_acs',controlBits:4,stations:true};
  const report={...common,source:'acs_report',acsBusy:false};
  const cbs={...common,source:'cbs',acsBusy:false,resolved:true,radar:false};
  const measurement={...common,source:'beacon_measurement',recent:false,mode:0};
  const trace=c=>check(c).driverPath.coverage;
  const row={origin:'other_ap',channel:40,nameBytes:6,sameName:true};
  const entry={origin:'other_ap',channel:40,operatingClass:null,...plainScan()};
  const command=['roam-reply',build];
  for (const attempt of [home,startup,background,report,cbs,measurement,{...measurement,mode:1}]) {
    const out=check(attempt);
    assert.deepEqual(out.driverPath.coverage,{source:attempt.source,stage:'linked',eligible:true,
      completed:null,visited:attempt.visited ?? null,frame:attempt.frame,linked:true});
    // Even a confirmed link does not tell us what survived until the walk.
    assert.equal(out.stage,'unknown');
    assert.equal(out.entries,null);
    assert.equal(out.observedReply,null);
    assert.equal(out.usablePeer,null);
    for (const patch of [{sameRadio:null},{frame:null},{linked:null}])
      assert.equal(trace({...attempt,...patch}).stage,'unknown');
    for (const [patch,stage] of [[{sameRadio:false},'other_radio'],[{frame:'none'},'not_received'],
      [{linked:false},'not_linked']]) assert.equal(trace({...attempt,...patch}).stage,stage);
  }
  assert.equal(trace({...home,sameChannel:false}).stage,'off_channel');
  assert.equal(trace({...home,sameChannel:null}).eligible,null);
  assert.equal(trace({...startup,reused:true}).stage,'channel_reused');
  assert.equal(trace({...background,controlBits:0}).stage,'no_control');
  for (const controlBits of [1,2,3,5,6,7]) {
    const c={...background,controlBits};
    assert.equal(trace(c).stage,'stations_present');
    assert.equal(trace({...c,stations:false}).stage,'other_control');
    assert.equal(trace({...c,stations:false}).eligible,null);
    assert.equal(trace({...c,stations:null}).stage,'unknown');
  }
  assert.equal(trace({...background,stations:null}).stage,'linked');
  assert.equal(trace({...cbs,resolved:false}).stage,'unresolved');
  assert.equal(trace({...cbs,radar:true,custom:'includes'}).stage,'radar');
  assert.equal(trace({...measurement,recent:true}).stage,'recent_measurement');
  assert.equal(trace({...measurement,mode:2}).stage,'table_mode');
  for (const c of [startup,background,report,cbs]) {
    assert.equal(trace({...c,acsBusy:true}).stage,'acs_busy');
    assert.equal(trace({...c,prepared:'empty',custom:'includes'}).stage,'no_channels');
    assert.equal(trace({...c,prepared:null,custom:'includes'}).eligible,null);
  }

  for (const patch of [{triggered:null},{controlBits:null},{acsBusy:null},{reused:null},
    {prepared:null},{custom:null},{allowed:null},{interfaces:null},{interfaces:[{}]},
    {interfaces:[{state:3}]},{apCac:null}])
    assert.equal(trace({...background,...patch}).eligible,null);
  for (const [patch,stage] of [[{triggered:false},'not_triggered'],[{reused:true},'channel_reused'],
    [{prepared:'excludes'},'outside_list'],[{custom:'excludes'},'outside_list'],[{allowed:false},'filtered'],
    [{interfaces:[...common.interfaces,{state:4,substate:14}]},'interface_state'],
    [{interfaces:[{state:3,substate:18},{}]},'interface_state'],[{apCac:true},'cac_running']]) {
    const stopped=trace({...background,...patch});
    assert.equal(stopped.stage,stage);
    assert.equal(stopped.eligible,false);
    assert.equal(stopped.linked,null);
  }
  assert.equal(trace({...background,prepared:'excludes',custom:'includes'}).stage,'linked');
  assert.equal(trace({...cbs,interfaces:[{state:0},{state:5},...common.interfaces]}).stage,'linked');
  assert.equal(trace({...measurement,prepared:null,custom:'includes'}).stage,'linked');
  assert.equal(trace({...background,submitted:false}).stage,'not_submitted');
  assert.equal(trace({...background,submitted:null}).stage,'unknown');
  assert.equal(trace({...background,completed:true,visited:false}).stage,'not_visited');
  assert.equal(trace({...background,completed:false}).stage,'linked');
  const missing={...background,visited:null,completed:true};
  assert.deepEqual(trace(missing),{source:'background_acs',stage:'unknown',eligible:true,
    completed:true,visited:null,frame:null,linked:null});
  assert.equal(check(missing).entries,null);
  assert.deepEqual(check(missing,{scan:[]}).entries,[]);
  assert.equal(check(missing,{scan:'unavailable'}).stage,'scan_unavailable');

  const flush={event:'flush',sameRadio:true,outcome:'all'};
  const linked={event:'probe_linked',name:0,channel:40};
  const sample=events=>({scan:[{origin:'other_ap',nameLengths:[6],filterName:0,ageExempt:true,events}]});
  for (const scan of [startup,background,report,cbs,measurement]) {
    const returned={...scan,completed:true,homeEvent:true,backOnChannel:true};
    assert.equal(check(returned).entries,null);
    assert.equal(check(returned,sample([linked])).entries,null);
    assert.equal(check(returned,sample([flush,linked,'gap'])).entries,null);
    for (const form of ['omitted','empty']) {
      const retained=check(returned,sample([flush,linked]),form);
      const cleared=check(returned,sample([flush,linked,flush]),form);
      assert.deepEqual(retained.driverPath.coverage,cleared.driverPath.coverage);
      assert.deepEqual(retained.entries,[entry]);
      assert.deepEqual(cleared.entries,[]);
      assert.equal(cleared.stage,'scan_complete');
      assert.equal(cleared.observedReply,null);
      assert.equal(retained.usablePeer,null);
    }
    // A later failed start cannot tell us whether its pre-start flush ran.
    const failed={...scan,submitted:false,callbackReason:'cancelled'};
    const old=['absent',linked];
    assert.equal(trace(failed).callbackReason,'cancelled');
    assert.equal(trace(failed).completed,null);
    assert.equal(trace(failed).stage,'not_submitted');
    assert.deepEqual(check(failed,sample([...old,flush])).entries,[]);
    assert.deepEqual(check(failed,sample([...old,{...flush,outcome:'stopped'}])).entries,[entry]);
    assert.equal(check(failed,sample([...old,{...flush,outcome:null}])).entries,null);
  }
  const event=trace({...missing,homeEvent:true});
  assert.equal(event.homeEvent,true);
  assert.equal(event.backOnChannel,null);
  assert.equal(event.frame,null);
  const partial={source:'startup_acs',completed:true,callbackReason:'success',homeEvent:true};
  assert.deepEqual(trace(partial),{...partial,stage:'unknown',eligible:null,
    backOnChannel:null,visited:null,frame:null,linked:null});
  assert.equal(check(partial).entries,null);
  const back=trace({...background,backOnChannel:true});
  assert.equal(back.homeEvent,null);
  assert.equal(back.completed,null);
  assert.equal(back.backOnChannel,true);
  assert.equal(trace({...background,completed:true,homeEvent:true,backOnChannel:false}).backOnChannel,false);
  for (const callbackReason of ['success','cancelled','internal_failure','timed_out']) {
    const out=check({...background,callbackReason,visited:null});
    assert.equal(out.driverPath.coverage.callbackReason,callbackReason);
    assert.equal(out.driverPath.coverage.completed,null);
    assert.equal(out.entries,null);
  }

  // Compare the opportunity with independent evidence at selection time.
  for (const form of ['omitted','empty']) {
    const fixture=plan(background,sample(['absent',linked]),form);
    const found=replay(fixture,build);
    assert.deepEqual(found.entries,[entry]);
    assert.equal(found.driverPath.coverage.stage,'linked');
    assert.equal(found.observedReply,null);
    assert.equal(found.usablePeer,null);
    const cli=run(command,JSON.stringify(fixture));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),found);
    assert.deepEqual(check(home,{scan:[row]},form).entries,[entry]);
    assert.deepEqual(check({...cbs,triggered:false},{scan:[row]},form).entries,[entry]);
    assert.deepEqual(check(background,{scan:[{...row,sameName:false}]},form).entries,
      form==='empty'?[entry]:[]);
  }
  for (const out of [check(background,{},'listed'),check(background,{},'unlisted'),
    check(background,{rrmFilter:true}),check(background,{radioMode:'skip'})])
    assert.equal(out.driverPath.coverage,undefined);
  const bad={status:'unsupported'};
  for (const c of [[],{},false,{source:null},{source:'neighbor_request'},{source:'constructor'},
    {...home,completed:true},{...home,homeEvent:true},{...startup,backOnChannel:1},{...cbs,homeEvent:secret},
    {...home,callbackReason:'success'},{...background,callbackReason:secret},
    {...startup,stations:false},{...report,reused:false},{...cbs,radar:1},
    {...measurement,mode:3},{...background,controlBits:8},{...background,prepared:'all'},
    {...background,custom:'empty'},{...background,completed:1},{...home,frame:secret},
    {...startup,interfaces:[]},{...startup,interfaces:Array(17).fill({})},{...startup,apCac:1},
    {...startup,interfaces:[null]},{...startup,interfaces:[{state:256}]},
    {...startup,interfaces:[{state:3,substate:-1}]},{...startup,interfaces:[{id:secret}]}])
    assert.deepEqual(check(c),bad);
  const rejected=run(command,JSON.stringify(plan({...home,bssid:secret},{},'listed')));
  assert.equal(rejected.status,2);
  assert.deepEqual(JSON.parse(rejected.stdout),bad);
}

function scanHistories(run,secret,build,replay) {
  const old={event:'beacon_linked',name:0,atMs:1000,frequency:5180,channel:36,countryPresent:true,classResult:115};
  const next={event:'probe_linked',name:0,atMs:1800,frequency:5200,channel:40,countryPresent:false};
  const rename={...next,name:1};
  const base={origin:'other_ap',nameLengths:[6,6],filterName:0,ageExempt:false,
    currentName:1,currentChannel:40};
  const path={hook:'normal',rrmFilter:false,frameAllocated:true,radioMode:'direct',servingBytes:6,
    aging:{nowMs:1999,limitMs:1000}};
  const plan=(events,options={},driver={},request='omitted')=>({request,
    driverPath:{...path,scan:[{...base,events,...options}],...driver}});
  const check=(...args)=>replay(plan(...args),build);
  const history=out=>out.driverPath.histories[0];
  const first=out=>history(out).records[0];
  const before={origin:'other_ap',channel:36,operatingClass:115,...plainScan()};
  const after={origin:'other_ap',channel:40,operatingClass:0,...plainScan()};
  const linked=['absent',old,next];
  const changed=['absent',old,rename];
  const replaced=check(linked,{currentName:0});
  assert.deepEqual(replaced.entries,[after]);
  assert.deepEqual(history(replaced),{row:0,state:'present',records:[{
    change:'replaced',name:0,inheritedName:false,frequency:5200,channel:40,ageMs:199,nameAgeMs:199,
    aging:'retained',matchesCurrentName:true,matchesCurrentChannel:true
  }]});
  assert.equal(replaced.observedReply,null);
  assert.equal(replaced.usablePeer,null);
  for (const failure of ['rejected','allocation_failed']) {
    const missed=check(['absent',old,failure]);
    assert.deepEqual(missed.entries,[before]);
    assert.equal(first(missed).change,'retained');
    assert.equal(first(missed).matchesCurrentName,false);
    assert.equal(first(missed).matchesCurrentChannel,false);
    assert.equal(first(missed).ageMs,999);
  }
  // A visible rename keeps both rows in cache order. An earlier matching
  // name can survive even though the second AP now serves another WLAN.
  const both=check(changed,{}, {},'empty');
  assert.deepEqual(both.entries,[before,after]);
  assert.deepEqual(history(both).records.map(r=>[r.name,r.change,r.matchesCurrentName]),
    [[0,'retained',false],[1,'added',true]]);
  assert.deepEqual(check(changed).entries,[before]);
  assert.deepEqual(check(changed,{filterName:1}).entries,[after]);
  assert.deepEqual(check(changed,{filterName:'other'}).entries,[]);
  assert.deepEqual(check(changed,{}, {radioMode:'restore'},'empty').entries,[before]);
  const refreshed=check([...changed,{...next,channel:44}],{}, {},'empty');
  assert.deepEqual(refreshed.entries,[{...after,channel:44},after]);
  assert.deepEqual(history(refreshed).records.map(r=>r.name),[0,1]);
  const command=['roam-reply',build];
  const cli=run(command,JSON.stringify(plan(changed,{}, {},'empty')));
  assert.equal(cli.status,0);
  assert.deepEqual(JSON.parse(cli.stdout),both);

  // Hidden updates inherit the first matching name, even when its own
  // timestamp would be too old. The entry timestamp controls aging.
  const hidden={...next,event:'beacon_linked',name:'hidden',channelInfo:true};
  const boundary={aging:{nowMs:2000,limitMs:1000}};
  const inherited=check(['absent',old,hidden],{},boundary);
  assert.deepEqual(inherited.entries,[after]);
  assert.equal(first(inherited).inheritedName,true);
  assert.equal(first(inherited).matchesCurrentName,false);
  assert.equal(first(inherited).nameAgeMs,1000);
  assert.equal(first(inherited).ageMs,200);
  assert.deepEqual(check(['absent',hidden],{}, {},'empty').entries,[]);
  assert.deepEqual(check(['absent',hidden,next]).entries,[after]);
  const hiddenAfterRename=check([...changed,hidden]);
  assert.deepEqual(hiddenAfterRename.entries,[after]);
  assert.deepEqual(history(hiddenAfterRename).records.map(r=>r.inheritedName),[true,false]);
  // Weak beacons can restore the old scalar without rewriting the
  // channel object. Missing resolution cannot be filled from frequency.
  const weak={...next,event:'beacon_linked',rssi:-81,channelInfo:false};
  const corrected=check(['absent',old,weak]);
  assert.equal(first(corrected).frequency,5180);
  assert.deepEqual(corrected.entries,[after]);
  for (const patch of [{rssi:-80},{channelInfo:true},{event:'probe_linked'}])
    assert.equal(first(check(['absent',old,{...weak,...patch}])).frequency,5200);
  assert.equal(first(check(['absent',old,{...weak,rssi:null}])).frequency,null);
  assert.equal(check(['absent',old,{...weak,channel:null}]).entries[0].channel,null);

  const lost=check(['absent',old],{},boundary);
  assert.equal(history(lost).state,'aged_out');
  assert.equal(first(lost).aging,'aged_out');
  assert.deepEqual(lost.entries,[]);
  assert.equal(lost.stage,'scan_complete');
  assert.equal(lost.driver,'token_only_possible');
  assert.equal(lost.observedReply,null);
  assert.deepEqual(check(changed,{},boundary,'empty').entries,[after]);
  assert.deepEqual(check(changed,{},boundary).entries,[]);
  const exempt=check(['absent',old],{ageExempt:true},boundary);
  assert.equal(first(exempt).aging,'exempt');
  assert.deepEqual(exempt.entries,[before]);
  assert.deepEqual(check(['absent',old],{}, {aging:{nowMs:1000,limitMs:0}}).entries,[]);
  assert.deepEqual(check(['absent',old],{}, {aging:{limitMs:0}}).entries,[]);
  assert.deepEqual(check(['absent',old],{ageExempt:null}).entries,[before]);
  assert.deepEqual(check(['absent',old],{ageExempt:true},{aging:null}).entries,[before]);
  const wrap=check(['absent',{...old,atMs:0xfffffffe}],{}, {aging:{nowMs:2,limitMs:5}});
  assert.equal(first(wrap).ageMs,4);
  assert.deepEqual(wrap.entries,[before]);
  const cleared=check([...changed,'absent']);
  assert.deepEqual(history(cleared),{row:0,state:'absent',records:[]});
  assert.deepEqual(cleared.entries,[]);
  const flush={event:'flush',sameRadio:true,outcome:'all'};
  const pass={event:'age_pass',nowMs:1900,limitMs:900,ageExempt:false};
  const flushed=check([...changed,flush],{ageExempt:true});
  assert.deepEqual(history(flushed),{row:0,state:'absent',records:[],
    passes:[{position:3,event:'flush',result:'flushed',removed:2}]});
  for (const [patch,result] of [[{sameRadio:false},'other_radio'],[{outcome:'no_match'},'no_match'],
    [{outcome:'stopped'},'stopped']]) {
    const out=check([...changed,{...flush,...patch}],{}, {},'empty');
    assert.deepEqual(out.entries,[before,after]);
    assert.deepEqual(history(out).passes,[{position:3,event:'flush',result,removed:0}]);
  }
  // An earlier aging walk can remove the old name even when the later
  // walk exempts it. The independent exemption works in both directions.
  const early=check([...changed,pass],{ageExempt:true},{},'empty');
  assert.deepEqual(early.entries,[after]);
  assert.deepEqual(history(early).passes,[{position:3,event:'age_pass',result:'aged_out',removed:1}]);
  assert.deepEqual(check([...changed,pass],{ageExempt:true}).entries,[]);
  assert.deepEqual(check([...changed,{...pass,nowMs:1899}]).entries,[before]);
  const later=check([...changed,{...pass,ageExempt:true}],{},boundary);
  assert.equal(history(later).passes[0].result,'retained');
  assert.equal(first(later).aging,'aged_out');
  assert.deepEqual(later.entries,[]);
  assert.equal(history(check([flush,pass])).passes[1].result,'empty');
  // A late link can repopulate the radio after a full flush. No prior
  // visible name, age or frequency can be inherited across that flush.
  const delayed=['gap',flush,old,flush,next];
  for (const form of ['omitted','empty']) {
    const out=check(delayed,{}, {},form);
    assert.deepEqual(out.entries,[after]);
    assert.equal(first(out).change,'added');
    assert.deepEqual(history(out).passes.map(p=>p.removed),[null,1]);
    assert.deepEqual(check(['absent',old,flush,hidden],{}, {},form).entries,[]);
    assert.deepEqual(check([...delayed,flush,'allocation_failed'],{}, {},form).entries,[]);
    const cli=run(command,JSON.stringify(plan(delayed,{}, {},form)));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),out);
  }
  for (const event of [{...flush,sameRadio:null},{...flush,outcome:null},{event:'flush'},
    {...pass,ageExempt:null},{...pass,limitMs:null},{...pass,nowMs:null}]) {
    const out=check([...changed,event]);
    assert.equal(out.stage,'unknown');
    assert.equal(out.entries,null);
    assert.equal(history(out).passes[0].result,'unknown');
    assert.equal(history(out).passes[0].removed,null);
    assert.deepEqual(check([...changed,event,flush,next]).entries,[after]);
  }
  assert.equal(check(['absent',old,'gap',next]).entries,null);
  assert.equal(check(['gap',{...flush,sameRadio:false},next]).entries,null);
  assert.equal(check(['absent',old,flush,'gap']).entries,null);
  assert.deepEqual(check([flush,{event:'flush'}]).entries,[]);
  assert.equal(first(check(['absent',old,flush,weak])).frequency,5200);
  const removed={event:'removed',name:0};
  assert.deepEqual(check([...changed,removed],{}, {},'empty').entries,[after]);
  assert.deepEqual(check(['absent',old,removed,hidden]).entries,[]);
  assert.equal(history(check(['absent',old,removed,'allocation_failed'])).state,'absent');
  assert.deepEqual(check(['gap','absent',next]).entries,[after]);

  for (const uncertain of [check([]),check([old]),check(['absent',removed]),check([...linked,'gap',next]),
    check(['absent',old,{...next,name:null}]),check(['absent',{...old,atMs:null}]),
    check(linked,{}, {aging:null}),check(linked,{}, {aging:{nowMs:2000}}),
    check(changed,{ageExempt:null},boundary),check(linked,{filterName:null})]) {
    assert.equal(uncertain.stage,'unknown');
    assert.equal(uncertain.entries,null);
    assert.equal(uncertain.driver,null);
  }
  const missing=check(linked,{currentName:null,currentChannel:null});
  assert.equal(first(missing).matchesCurrentName,null);
  assert.equal(first(missing).matchesCurrentChannel,null);
  assert.equal(history(check(['gap'])).records,null);
  assert.equal(history(check(linked,{}, {aging:null})).state,'unknown');
  // Uncertain membership cannot affect a confirmed name mismatch.
  assert.deepEqual(check(changed,{filterName:1,ageExempt:null},boundary).entries,[after]);
  assert.deepEqual(check(linked,{nameLengths:[32],currentName:0},{aging:null},'empty').entries,[]);
  // Dispatch and truncation still belong to the original selector.
  for (const out of [check(changed,{}, {},'listed'),check(changed,{}, {},'unlisted'),
    check(changed,{}, {rrmFilter:true,eventHandler:true}),check(changed,{}, {radioMode:'skip'}),
    check(changed,{}, {scan:'unavailable'})]) assert.equal(out.driverPath.histories,undefined);
  const rows=[...Array(106).fill({nameBytes:1}),{...base,events:changed}];
  const prefix=check([],{}, {scan:rows},'empty');
  assert.equal(prefix.stage,'scan_limit');
  assert.equal(prefix.entries.length,107);
  assert.deepEqual(prefix.entries.at(-1),before);
  assert.equal(history(prefix).row,106);

  const bad={status:'unsupported'};
  for (const patch of [{origin:'same_ap'},{events:null},{nameLengths:[0]},{nameLengths:[6,33]},
    {nameLengths:Array(17).fill(1)},{currentChannel:0},{currentName:2},{filterName:secret},{ageExempt:1}])
    assert.deepEqual(check(linked,patch),bad);
  for (const event of [null,{},'scan','completed','home_channel',{event:'beacon'},{event:'removed'},
    {...removed,channel:36},{...flush,sameRadio:1},{...flush,outcome:'requested'},
    {...flush,ssid:secret},{...pass,ageExempt:1},{...pass,nowMs:-1},{...pass,limitMs:201000},
    {...old,atMs:-1},{...next,name:2},{...old,atMs:0x100000000},
    {...old,countryPresent:false},{...old,rssi:-129},{...old,frequency:65536},{...next,channelInfo:1}])
    assert.deepEqual(check(['absent',event]),bad);
  assert.deepEqual(check(Array(17).fill('gap')),bad);
  for (const aging of [{limitMs:201000},{limitMs:-1},{nowMs:0.5},{nowMs:0x100000000},{clock:secret}])
    assert.deepEqual(check(linked,{}, {aging}),bad);
  assert.deepEqual(check([],{}, {scan:[...Array(127).fill({}),{...base,events:changed}]}),bad);
  const invalid=plan([],{}, {scan:[...rows,{...base,events:['gap',{...old,ssid:secret}]}]});
  const ignored=run(command,JSON.stringify(plan([{...flush,identifier:secret}],{}, {},'listed')));
  assert.equal(ignored.status,2);
  assert.deepEqual(JSON.parse(ignored.stdout),bad);
  const refused=run(command,JSON.stringify(invalid));
  assert.equal(refused.status,2);
  assert.deepEqual(JSON.parse(refused.stdout),bad);
}

function scanDescriptions(run,secret,build,replay) {
  const path={hook:'normal',rrmFilter:false,frameAllocated:true,radioMode:'direct',servingBytes:6};
  const description={country:'CN',countryThird:32,channelMHz:5180,channelMode:15,
    phyMode:15,capabilities:0x1900,ht:true,vht:true,extendedBit70:false,he:false};
  const current={currentChannel:36,currentClass:1,currentPhy:9,currentInfo:0x18d7};
  const peer={origin:'other_ap',nameBytes:6,sameName:true,channel:36,countryPresent:true,
    description,...current};
  const plan=(row,request='omitted')=>({request,driverPath:{...path,scan:[row]}});
  const check=(row,request)=>replay(plan(row,request),build);
  const project=(d,row={})=>check({...peer,description:{...description,...d},...row}).entries[0];
  const matched={channel:true,operatingClass:true,phy:true,bssidInfo:true,...unknownWidth};
  const unknown={channel:null,operatingClass:null,phy:null,bssidInfo:null,...unknownWidth};
  const checks={primaryFrequency:true,centers:null,operatingClass:true};
  const expected={origin:'other_ap',channel:36,operatingClass:1,classTable:'CN',phy:9,
    ...plainScan(0),channelChecks:checks,
    bssidInfo:{known:0xffffffff,set:0x18d7},matchesCurrent:matched};
  for (const request of ['omitted','empty']) {
    const good=check(peer,request);
    assert.equal(good.stage,'scan_complete');
    assert.deepEqual(good.entries,[expected]);
    assert.equal(good.observedReply,null);
    assert.equal(good.usablePeer,null);
    const cli=run(['roam-reply',build],JSON.stringify(plan(peer,request)));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),good);
    // A different primary can have the very same class and PHY.
    const stale=check({...peer,currentChannel:40},request);
    assert.deepEqual(stale.entries,[{...expected,matchesCurrent:{...matched,channel:false}}]);
    assert.equal(stale.observedReply,null);
    assert.equal(stale.usablePeer,null);
    const partial=check({...peer,description:{},channel:null},request);
    assert.deepEqual(partial.entries,[{origin:'other_ap',channel:null,classTable:null,
      ...plainScan(),channelChecks:{primaryFrequency:null,centers:null,operatingClass:null},
      operatingClass:null,phy:null,bssidInfo:{known:0xffff070f,set:7},matchesCurrent:unknown}]);
  }

  // Named service and scan builders can disagree for the same channel.
  const named=check(peer,'listed');
  assert.equal(named.driverPath.source,'service');
  assert.equal(named.entries[1].operatingClass,115);
  assert.equal(project({}, {currentClass:115}).matchesCurrent.operatingClass,false);
  assert.deepEqual(project({},{currentChannel:null,currentClass:null,currentPhy:null,currentInfo:null}),
    {...expected,matchesCurrent:unknown});
  const absent=project({country:null,countryThird:null},{countryPresent:false});
  assert.deepEqual(absent,{...expected,classTable:null,operatingClass:0,
    channelChecks:{...checks,operatingClass:null},
    matchesCurrent:{...matched,operatingClass:false}});
  for (const d of [{country:null},{countryThird:null},{channelMHz:null},{channelMode:null},
    {channelMode:18},{channelMode:255},{channelMHz:5955}]) {
    assert.equal(project(d).operatingClass,null);
    assert.equal(project(d).matchesCurrent.operatingClass,null);
  }
  const miss=project({channelMHz:5500});
  assert.equal(miss.classTable,'CN');
  assert.equal(miss.operatingClass,0);
  assert.equal(miss.channel,36);
  assert.equal(miss.matchesCurrent.operatingClass,false);
  assert.equal(project({channelMHz:5260}).operatingClass,2);
  assert.equal(project({},{channel:null}).operatingClass,1);
  assert.equal(project({},{channel:null}).matchesCurrent.channel,null);

  // The third octet can override even a recognized pair. The value 25
  // is the lookup width used for these 2.4 GHz modes on both builds.
  for (const [third,country,table,cls] of [[1,'US','US',12],[2,'EU','EU',4],[3,'JP','JP',30],
    [4,'other','global',81],[5,'CN','CN',7]]) {
    for (const key of [{country},{country:country==='CN'?'other':'CN',countryThird:third},
      {country:null,countryThird:third}]) {
      const row=project({...key,channelMHz:2412,channelMode:23},{channel:1});
      assert.equal(row.classTable,table);
      assert.equal(row.operatingClass,cls);
    }
  }
  for (const [freq,mode,cn,global] of [
    [2412,8,7,81],[2412,7,0,0],[2412,11,8,83],[2432,12,9,84],[2484,2,0,82],
    [5180,1,1,115],[5181,15,0,0],[5180,16,4,116],[5180,17,0,0],[5200,17,117,117],
    [5260,9,5,119],[5280,10,0,120],[5500,22,0,121],[5745,24,6,126],[5765,25,0,127],
    [5825,15,3,125],[5825,19,0,128],[5180,19,128,128],[5180,30,128,128],
    [5180,20,129,129],[5180,31,129,129],[5180,21,130,130],[5180,32,130,130]
  ]) {
    const d={channelMHz:freq,channelMode:mode};
    assert.equal(project(d).operatingClass,cn);
    assert.equal(project({...d,countryThird:4}).operatingClass,global);
  }
  for (const [phyMode,phy] of [[0,0],[1,4],[2,2],[3,4],[4,1],[5,4],[6,4],[7,7],[14,7],
    [15,9],[21,9],[22,14],[32,14],[33,0],[65535,0],[null,null]]) {
    const entry=project({phyMode});
    assert.equal(entry.phy,phy);
    assert.equal(entry.matchesCurrent.phy,phy==null?null:phy===9);
    assert.equal(entry.operatingClass,1);
  }

  // Only the four selected Capability Information bits affect the first
  // byte. Incomplete evidence can disprove a match, never certify one.
  const plain={capabilities:0,ht:false,vht:false};
  const info=d=>project({...plain,...d}).bssidInfo;
  for (const [d,bits] of [[{},0],[{capabilities:0xe4ff},0],[{capabilities:0x100},16],
    [{capabilities:0x200},32],[{capabilities:0x800},64],[{capabilities:0x1000},128],
    [{ht:true},0x800],[{vht:true},0x1000],[{extendedBit70:true},0x2000],
    [{heOperationBit16:false},0],[{he:true,heOperationBit16:'absent'},0x4000],
    [{he:true,heOperationBit16:true},0x4000],[{he:true,heOperationBit16:false},0xc000]])
    assert.deepEqual(info(d),{known:0xffffffff,set:bits|7});
  assert.deepEqual(info({he:true}),{known:0xffff7fff,set:0x4007});
  assert.deepEqual(info({extendedBit70:null}),{known:0xffffdfff,set:7});
  assert.equal(project({vht:null}).matchesCurrent.bssidInfo,null);
  assert.equal(project({vht:null},{currentInfo:0}).matchesCurrent.bssidInfo,false);
  assert.equal(project({},{currentInfo:0x800018d7}).matchesCurrent.bssidInfo,false);

  const linked={event:'beacon_linked',name:0,channel:36,frequency:5180,countryPresent:true,description};
  const update={...linked,channel:52,frequency:5260,channelInfo:false,rssi:-90,
    description:{...description,channelMHz:5260,phyMode:22,channelMode:22,he:true,heOperationBit16:true}};
  const history=last=>({origin:'other_ap',nameLengths:[6],filterName:0,ageExempt:true,
    currentChannel:52,currentClass:2,currentPhy:14,currentInfo:0x58d7,events:['absent',linked,last]});
  for (const form of ['omitted','empty']) {
    const missed=check(history('rejected'),form);
    assert.deepEqual(missed.entries[0].matchesCurrent,
      {channel:false,operatingClass:false,phy:false,bssidInfo:false,...unknownWidth});
    const refreshed=check(history(update),form);
    assert.equal(refreshed.driverPath.histories[0].records[0].frequency,5180);
    assert.deepEqual(refreshed.entries,[{...expected,channel:52,operatingClass:2,phy:14,
      bssidInfo:{known:0xffffffff,set:0x58d7}}]);
    const missing=check(history({...update,description:{}}),form);
    assert.deepEqual(missing.entries[0].matchesCurrent,{...unknown,channel:true});
    assert.equal(check(history('gap'),form).entries,null);
  }
  const bad={status:'unsupported'};
  for (const d of [{country:secret},{countryThird:256},{channelMHz:0},{channelMode:-1},{phyMode:65536},
    {capabilities:-1},{ht:1},{vht:0},{extendedBit70:secret},{he:1},{heOperationBit16:2},{bssid:secret}]) {
    assert.deepEqual(check({...peer,description:d}),bad);
    assert.deepEqual(check(history({...update,description:d})),bad);
  }
  for (const patch of [{classResult:1},{countryPresent:false},{countryPresent:null},{currentInfo:2**32},
    {currentChannel:0},{currentClass:256},{currentPhy:0},{origin:'same_ap'},{description:null}])
    assert.deepEqual(check({...peer,...patch}),bad);
  const invalid=run(['roam-reply',build],JSON.stringify(plan({...peer,description:{ssid:secret}})));
  assert.equal(invalid.status,2);
  assert.deepEqual(JSON.parse(invalid.stdout),bad);
  assert.ok(!invalid.stderr.includes(secret));
}

function scanSubelements(run,secret,build,replay) {
  const path={hook:'normal',rrmFilter:false,frameAllocated:true,radioMode:'direct',servingBytes:6};
  const description={country:'CN',countryThird:32,channelMHz:5180,channelMode:19,center1:42,center2:0};
  const current={currentChannel:36,currentClass:128,currentWidth:80,currentCenter1:42,currentCenter2:0};
  const peer={origin:'other_ap',nameBytes:6,sameName:true,channel:36,countryPresent:true,
    description,...current};
  const plan=(scan,request='omitted')=>({request,driverPath:{...path,scan}});
  const check=(...args)=>replay(plan(...args),build);
  const project=(patch={},row={})=>check([{...peer,description:{...description,...patch},...row}]).entries[0];
  const consistent={primaryFrequency:true,centers:true,operatingClass:true};
  const match={channel:true,operatingClass:true,phy:null,bssidInfo:null,
    width:true,center1:true,center2:true};
  const old={event:'beacon_linked',name:0,channel:36,countryPresent:true,description};
  const update={...old,event:'probe_linked',description:{...description,channelMode:16,center1:38}};
  const history=last=>({origin:'other_ap',ageExempt:true,nameLengths:[6],filterName:0,
    ...current,currentWidth:40,currentCenter1:38,currentClass:4,events:['absent',old,last]});
  for (const form of ['omitted','empty']) {
    const good=check([peer],form);
    assert.equal(good.entries[0].length,21);
    assert.deepEqual(good.entries[0].subelements,plainScan(2,42,0).subelements);
    assert.deepEqual(good.entries[0].channelChecks,consistent);
    assert.deepEqual(good.entries[0].matchesCurrent,match);
    assert.equal(good.observedReply,null);
    assert.equal(good.usablePeer,null);
    const cli=run(['roam-reply',build],JSON.stringify(plan([peer],form)));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),good);

    // The peer changes width on the same primary. The old description
    // still agrees internally, even when it no longer describes the peer.
    const stale=check([history('rejected')],form);
    assert.equal(stale.driverPath.histories[0].records[0].matchesCurrentChannel,true);
    assert.deepEqual(stale.entries[0].channelChecks,consistent);
    assert.deepEqual(stale.entries[0].matchesCurrent,{...match,operatingClass:false,width:false,center1:false});
    const refreshed=check([history(update)],form);
    assert.deepEqual(refreshed.entries[0].subelements,plainScan(1,38,0).subelements);
    assert.deepEqual(refreshed.entries[0].matchesCurrent,match);
    const missing=check([history({...update,description:{channelMode:16}})],form);
    assert.deepEqual(missing.entries[0].subelements,plainScan(1).subelements);
    assert.deepEqual(missing.entries[0].matchesCurrent,{...match,operatingClass:null,center1:null,center2:null});
    assert.equal(check([history('gap')],form).entries,null);

    const rows=[peer,{nameBytes:0},...Array(105).fill({nameBytes:6,sameName:true}),history(update)];
    const full=check(rows,form);
    assert.equal(full.stage,'scan_complete');
    assert.equal(full.entries.length,107);
    assert.equal(full.entries.reduce((n,e)=>n+2+e.length,0),2461);
    assert.deepEqual(full.entries.at(-1).subelements,plainScan(1,38,0).subelements);
    for (const e of full.entries) {
      assert.deepEqual(e.subelements.map(s=>[s.id,s.length]),[[6,3],[3,1]]);
      assert.equal(e.subelements[1].preference,0);
      assert.equal(e.length,13+e.subelements.reduce((n,s)=>n+2+s.length,0));
    }
    const limited=check([...rows,peer],form);
    assert.equal(limited.stage,'scan_limit');
    assert.deepEqual(limited.entries,full.entries);
    assert.equal(limited.observedReply,null);
    assert.equal(limited.usablePeer,null);
  }

  // The stored centers for contiguous 160 are the primary 80 and the
  // whole 160. Only VHT160 rewrites the reported pair.
  for (const [mode,channel,freq,a,b,code,cls] of [
    [8,1,2412,1,0,0,7],[26,1,2412,3,0,1,8],[27,5,2432,3,0,1,9],
    [15,36,5180,36,0,0,1],[9,36,5180,38,0,1,4],[17,40,5200,38,0,1,117],
    [30,52,5260,58,0,2,128],[19,149,5745,155,0,2,128],
    [20,36,5180,42,50,3,129],[31,36,5180,42,50,3,129],[31,64,5320,58,50,3,129],
    [21,36,5180,42,106,4,130],[32,149,5745,155,42,4,130]
  ]) {
    const center1=mode===20?b:a,center2=mode===20?0:b;
    const entry=project({channelMode:mode,channelMHz:freq,center1:a,center2:b},
      {channel,currentChannel:channel,currentClass:cls,currentWidth:[20,40,80,160,'80+80'][code],
        currentCenter1:center1,currentCenter2:center2});
    assert.deepEqual(entry.subelements,plainScan(code,center1,center2).subelements);
    assert.deepEqual(entry.channelChecks,consistent);
    assert.deepEqual(entry.matchesCurrent,match);
  }
  assert.deepEqual(project({channelMode:20,center1:null,center2:50}).subelements,plainScan(3,50,0).subelements);
  assert.deepEqual(project({channelMode:20,center2:null}).subelements,plainScan(3,null,0).subelements);
  assert.deepEqual(project({channelMode:31,center1:50,center2:0}).channelChecks,{...consistent,centers:false});
  for (const center2 of [0,42,58,171]) assert.equal(project({channelMode:21,center2}).channelChecks.centers,false);
  assert.equal(project({channelMode:32,center2:null}).channelChecks.centers,null);
  // At primary 132 the 80 MHz group is complete. The next contiguous
  // 160 MHz group would run past 144. Centers 138 and 155 are 85 MHz apart.
  const high={countryThird:4,channelMHz:5660,center1:138};
  assert.deepEqual(project({...high,channelMode:32,center2:155},{channel:132}).channelChecks,consistent);
  assert.deepEqual(project({...high,channelMode:31,center2:146},{channel:132}).channelChecks,
    {primaryFrequency:true,centers:false,operatingClass:null});
  assert.equal(project({channelMHz:2412,center1:1},{channel:1}).channelChecks.centers,false);
  assert.equal(project({channelMHz:5200,channelMode:16,center1:42},{channel:40}).channelChecks.centers,false);
  assert.equal(project({channelMode:16,center1:null}).channelChecks.operatingClass,null);
  assert.equal(project({channelMode:16,center1:42}).channelChecks.operatingClass,false);
  assert.equal(project({center1:58}).channelChecks.centers,false);
  assert.equal(project({center1:null,center2:50}).channelChecks.centers,false);
  assert.equal(project({center1:null}).channelChecks.centers,null);
  assert.equal(project({channelMode:16,center1:34}).channelChecks.operatingClass,false);
  assert.deepEqual(project({channelMHz:5260}).channelChecks,{...consistent,primaryFrequency:false});
  assert.deepEqual(project({channelMode:15,channelMHz:5260,center1:36}).channelChecks,
    {...consistent,primaryFrequency:false,operatingClass:false});
  assert.deepEqual(project({country:null,countryThird:null},{countryPresent:false}).channelChecks,
    {...consistent,operatingClass:null});
  assert.deepEqual(project({}, {channel:null}).channelChecks,
    {primaryFrequency:null,centers:null,operatingClass:null});
  for (const channelMode of [null,0,18,255]) {
    const unknown=project({channelMode,phyMode:19});
    assert.deepEqual(unknown.subelements,plainScan().subelements);
    assert.deepEqual(unknown.matchesCurrent,{...match,operatingClass:null,...unknownWidth});
  }
  assert.equal(project({}, {currentCenter2:null}).matchesCurrent.center2,null);
  assert.equal(project({}, {currentCenter2:106}).matchesCurrent.center2,false);
  assert.equal(check([peer],'listed').entries.some(e=>e.subelements),false);
  const bad={status:'unsupported'};
  for (const patch of [{center1:-1},{center2:256},{width:2},{preference:255},{center1:secret}]) {
    assert.deepEqual(check([{...peer,description:patch}]),bad);
    assert.deepEqual(check([history({...update,description:patch})]),bad);
  }
  for (const invalid of [{currentWidth:2},{currentWidth:'80'},{currentCenter1:256},{currentCenter2:-1}])
    assert.deepEqual(check([{...peer,...invalid}]),bad);
  const invalid=run(['roam-reply',build],JSON.stringify(plan([{...peer,currentWidth:secret}])));
  assert.equal(invalid.status,2);
  assert.deepEqual(JSON.parse(invalid.stdout),bad);
}

function scanMeasurements(run,secret,build,replay) {
  const path={hook:'normal',rrmFilter:false,frameAllocated:true,radioMode:'direct',servingBytes:6};
  const plan=(measurements,scan,request='omitted',patch={})=>
    ({request,driverPath:{...path,measurements,scan,...patch}});
  const check=(...args)=>replay(plan(...args),build);
  const lci={length:4,type:8},civic={length:6,type:11},other={length:16,type:5};
  const short={length:3,type:8};
  const enabled={rttResponder:true,lciEnabled:true};
  const absent={civicPresent:false},present={civicPresent:true,civicLength:9};
  const report=(type,length)=>({id:39,type,length});
  const a=report(8,32),b=report(11,9),c=report(11,19);
  const peer={nameBytes:6,sameName:true,origin:'other_ap',channel:36};
  const rows=Array.from({length:108},(_,i)=>({...peer,channel:i%2?40:36}));
  const args=['roam-reply',build];
  for (const form of ['omitted','empty']) {
    const plain=check(undefined,rows,form);
    assert.equal(plain.entries.length,107);
    assert.equal(plain.stage,'scan_limit');
    assert.equal(plain.driverPath.measurements,undefined);

    // Independent constants for the same ordered 108 eligible rows.
    // Include repeated types, the two-slot cutoff and a short first IE.
    for (const [elements,data,requiredBytes,entryBytes,count,remainingBytes,reports] of [
      [[],{},24,23,107,11,[]],
      [[short],{},24,23,107,11,[]],
      [[lci],{},58,57,43,21,[a]],
      [[civic],absent,35,34,72,24,[b]],
      [[civic],present,96,44,55,52,[c]],
      [[civic],{civicPresent:true,civicLength:0},96,35,68,92,[report(11,10)]],
      [[civic],{civicPresent:true,civicLength:60},96,95,26,2,[report(11,70)]],
      [[other],{},29,28,88,8,[report(5,3)]],
      [[lci,civic],absent,69,68,36,24,[a,b]],
      [[short,civic,lci,other],present,130,78,31,54,[c,a]],
      [[lci,lci,civic],{},92,91,27,15,[a,a]],
      [[civic,civic],present,168,65,36,132,[c,c]]
    ]) {
      const m={elements,...data,...enabled};
      const out=check(m,rows,form);
      assert.equal(out.stage,'scan_limit');
      assert.equal(out.driver,'entries_possible');
      assert.equal(out.observedReply,null);
      assert.equal(out.usablePeer,null);
      assert.equal(out.entries.length,count);
      const subelements=[...plainScan().subelements,...reports];
      for (const [i,e] of out.entries.entries()) {
        assert.equal(e.channel,rows[i].channel);
        assert.equal(e.length,entryBytes-2);
        assert.deepEqual(e.subelements,subelements);
      }
      const appendServing=reports.length>0;
      const servingEntry=appendServing?{origin:'receiver',channel:null,operatingClass:null,
        length:entryBytes-2,subelements}:null;
      assert.deepEqual(out.driverPath.measurements,{types:reports.map(r=>r.type),requiredBytes,
        entryBytes,remainingBytes,appendServing,servingEntry});
      assert(remainingBytes<requiredBytes && remainingBytes+entryBytes>=requiredBytes);
      // The last row fits at equality in the 44-byte case. A skipped
      // row never consumes room or stops the walk.
      const prefix=[...rows.slice(0,count),{nameBytes:32}];
      const exact=check(m,prefix,form);
      assert.equal(exact.stage,'scan_complete');
      assert.deepEqual(exact.entries,out.entries);
      const next=check(m,[...prefix,rows[count],{}],form);
      assert.equal(next.stage,'scan_limit');
      assert.deepEqual(next.entries,out.entries);
      const disabled=check({...m,rttResponder:false},rows,form);
      assert.deepEqual(disabled.entries,out.entries);
      assert.equal(disabled.driverPath.measurements.appendServing,false);
    }
  }

  // A serving append is a separate final write. The matching cache
  // entry, another local BSS and the peer all keep their positions.
  const m={elements:[lci],...enabled};
  const origins=['receiver','same_ap','other_ap'];
  const list=origins.map(origin=>({...peer,origin,channel:origin==='same_ap'?1:36}));
  const all=check(m,list);
  assert.deepEqual(all.entries.map(e=>e.origin),origins);
  const serving=all.driverPath.measurements.servingEntry;
  assert.equal(serving.origin,'receiver');
  assert.equal(serving.channel,null);
  assert.equal(all.entries[0].channel,36);
  assert.equal(all.entries[1].channel,1);
  const cli=run(args,JSON.stringify(plan(m,list)));
  assert.equal(cli.status,0);
  assert.deepEqual(JSON.parse(cli.stdout),all);
  const different=[{...peer,sameName:false}];
  assert.deepEqual(check(m,different).entries,[]);
  assert.equal(check(m,different,'empty').entries.length,1);
  assert.deepEqual(check(m,different,'empty',{radioMode:'restore'}).entries,[]);

  // The gate needs either location flag, independent of retained type.
  for (const [patch,append] of [
    [{rttResponder:true,lcrEnabled:true},true],
    [{rttResponder:true,lciEnabled:true},true],
    [{rttResponder:true,lcrEnabled:false,lciEnabled:false},false],
    [{lciEnabled:false,lcrEnabled:false},false],[{rttResponder:false},false],
    [{rttResponder:true,lciEnabled:false},null],[{lcrEnabled:true},null],[{},null]
  ]) {
    const options={elements:[lci],...patch};
    for (const [scan,radioMode,stage] of [[[],'direct','scan_complete'],
      ['unavailable','direct','scan_unavailable'],[list,'skip','scan_skipped']]) {
      const out=check(options,scan,'omitted',{radioMode});
      assert.equal(out.stage,stage);
      assert.deepEqual(out.entries,stage==='scan_complete'?[]:null);
      assert.equal(out.driver,append==null?null:append?'entries_possible':'token_only_possible');
      assert.equal(out.driverPath.measurements.appendServing,append);
      assert.deepEqual(out.driverPath.measurements.servingEntry,append?serving:null);
      assert.equal(out.driverPath.measurements.remainingBytes,2472);
    }
  }
  const uncertain=check({elements:[lci]},[peer]);
  assert.equal(uncertain.entries.length,1);
  assert.equal(uncertain.driver,'entries_possible');
  assert.equal(uncertain.driverPath.measurements.appendServing,null);
  const missing=check({...m,elements:[civic],civicPresent:true},[peer]);
  assert.equal(missing.driverPath.measurements.requiredBytes,96);
  assert.equal(missing.driverPath.measurements.entryBytes,null);
  // A confirmed empty walk needs no size calculation. The flags can
  // still establish the append without establishing its length.
  const partial=check({...m,elements:[civic]},[]);
  assert.deepEqual(partial.entries,[]);
  assert.equal(partial.driverPath.measurements.requiredBytes,null);
  assert.equal(partial.driverPath.measurements.appendServing,true);
  assert.equal(partial.driverPath.measurements.servingEntry.length,null);
  assert.deepEqual(partial.driverPath.measurements.servingEntry.subelements.at(-1),report(11,null));
  for (const incomplete of [null,{}, {elements:null},{elements:[{}]},{elements:[{length:4}]},
    {elements:[civic]},{elements:[civic],civicPresent:true}]) {
    const out=check(incomplete,[peer]);
    assert.equal(out.stage,'unknown');
    assert.equal(out.entries,null);
    assert.equal(out.driver,null);
  }
  for (const patch of [{hook:null},{rrmFilter:null},{frameAllocated:null},{radioMode:null},
    {scan:null},{scan:[{}]}]) {
    const out=check(m,list,'empty',patch);
    assert.equal(out.stage,'unknown');
    assert.equal(out.driverPath.measurements?.appendServing ?? null,null);
    assert.equal(out.driver,null);
  }
  for (const [patch,stage] of [[{hook:'inactive'},'inactive'],[{hook:'action_blocked'},'action_blocked'],
    [{frameAllocated:false},'no_frame'],[{rrmFilter:true,eventHandler:true},'wireless_event'],
    [{rrmFilter:true,eventHandler:false},'no_listener']]) {
    const stopped=check(m,list,'empty',patch);
    assert.equal(stopped.stage,stage);
    assert.equal(stopped.driverPath.measurements,undefined);
    assert.equal(stopped.driver,null);
  }
  for (const form of ['listed','unlisted']) {
    assert.deepEqual(check(m,list,form),check(undefined,list,form));
    for (const hook of ['other_bss','no_peer']) {
      const bypass=check(m,list,form,{hook,requestedBytes:6});
      assert.equal(bypass.driverPath.source,'scan');
      assert.deepEqual(bypass.entries,all.entries);
      assert.deepEqual(bypass.driverPath.measurements.servingEntry,serving);
    }
  }

  // No standalone measurement action, opaque content or location data.
  const bad={status:'unsupported'};
  assert.deepEqual(check(m,list,'beacon'),bad);
  assert.deepEqual(check({...m,elements:[{length:0},{length:2},lci]},list),all);
  assert.deepEqual(check({...m,elements:Array(8).fill(lci)},list),
    check({...m,elements:[lci,lci]},list));
  for (const patch of [{elements:Array(9).fill(lci)},{elements:'beacon'},{elements:[null]},
    {elements:[{length:2,type:5}]},{elements:[{length:256}]},{elements:[{length:4,type:-1}]},
    {elements:[{length:4,type:256}]},{elements:[{length:4,type:secret}]},
    {rttResponder:1},{lciEnabled:'yes'},{lcrEnabled:1},{civicPresent:'yes'},
    {civicLength:0},{...absent,civicLength:1},{...present,civicLength:61},
    {...present,civicLength:-1},{...present,civicLength:0.5},{location:secret}])
    assert.deepEqual(check({...m,...patch},list),bad);
  const invalid={...m,elements:[lci,lci,{...other,token:secret}]};
  const failed=run(args,JSON.stringify(plan(invalid,list)));
  assert.equal(failed.status,2);
  assert.deepEqual(JSON.parse(failed.stdout),bad);
}

function driverRequests(run,secret,build,replay) {
  const peer={origin:'other_ap',channel:36,nameBytes:6,sameName:true};
  const different={...peer,channel:40,sameName:false};
  const self={...peer,origin:'receiver',channel:1};
  const local={...peer,origin:'same_ap',nameBytes:31};
  const scan=[{nameBytes:0},self,different,local,{nameBytes:32},peer];
  const path={hook:'normal',rrmFilter:false,frameAllocated:true,radioMode:'direct',servingBytes:6,scan};
  const input=(request,patch)=>({request,driverPath:{...path,...patch}});
  const check=(request,patch,plan)=>replay({...input(request,patch),...plan},build);
  const projected=rows=>rows.map(({origin,channel})=>({origin,channel,operatingClass:null,...plainScan()}));
  const args=['roam-reply',build];
  for (const form of ['omitted','empty']) {
    // No service or inventory prerequisite applies to a driver walk.
    const out=check(form,{}, {running:false,bsses:[{}]});
    assert.equal(out.stage,'scan_complete');
    assert.deepEqual(out.driverPath,{form,source:'scan',parsedName:form==='empty'?'empty':'serving',
      nameFilter:form==='empty'?'none':'serving'});
    assert.deepEqual(out.entries,projected(form==='empty'?[self,different,local,peer]:[self,peer]));
    assert.equal(out.observedReply,null);
    assert.equal(out.usablePeer,null);
    const cli=run(args,JSON.stringify(input(form)));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),out);
    assert.deepEqual(check(form,{radioMode:'restore'}).entries,projected([self,peer]));
    assert.deepEqual(check(form,{servingBytes:0}).entries,projected([self,different,local,peer]));
    // Identical channels alone cannot predict this regulatory lookup.
    const classes=check(form,{scan:[{...peer,countryPresent:false},{...peer,countryPresent:true},
      {...peer,countryPresent:true,classResult:115},{...peer,countryPresent:true,classResult:0}]});
    assert.deepEqual(classes.entries.map(row=>row.operatingClass),[0,null,115,0]);
    for (const [patch,stage] of [[{radioMode:'skip'},'scan_skipped'],[{scan:'unavailable'},'scan_unavailable']]) {
      const stopped=check(form,patch);
      assert.equal(stopped.stage,stage);
      assert.equal(stopped.entries,null);
      assert.equal(stopped.driver,'token_only_possible');
    }
    for (const rows of [[],[{nameBytes:0},{nameBytes:32}]]) {
      const empty=check(form,{scan:rows});
      assert.deepEqual(empty.entries,[]);
      assert.equal(empty.stage,'scan_complete');
      assert.equal(empty.driver,'token_only_possible');
    }
    const callback=check(form,{rrmFilter:true,eventHandler:true,frameAllocated:false});
    assert.equal(callback.driverPath.source,'callback');
    assert.equal(callback.driverPath.parsedName,out.driverPath.parsedName);
    assert.equal(callback.driverPath.nameFilter,null);
    assert.equal(callback.stage,'wireless_event');
    assert.equal(check(form,{rrmFilter:true,eventHandler:false}).stage,'no_listener');
    assert.equal(check(form,{frameAllocated:false}).stage,'no_frame');
    for (const patch of [{hook:null},{rrmFilter:null},{rrmFilter:true},{frameAllocated:null},
      {radioMode:null},{scan:null},{scan:[{}]}]) {
      const unknown=check(form,patch);
      assert.equal(unknown.stage,'unknown');
      assert.equal(unknown.entries,null);
      assert.equal(unknown.driver,null);
    }
    // 2472 bytes, a 24-byte room check and a 23-byte plain element.
    const full=Array(107).fill(peer);
    const exact=check(form,{scan:[...full,{nameBytes:32}]});
    assert.equal(exact.stage,'scan_complete');
    assert.equal(exact.entries.length,107);
    const limited=check(form,{scan:[...full,peer,{}]});
    assert.equal(limited.stage,'scan_limit');
    assert.deepEqual(limited.entries,exact.entries);
  }
  assert.equal(check('omitted',{servingBytes:null}).stage,'unknown');
  assert.deepEqual(check('omitted',{servingBytes:31}).entries,projected([local]));
  assert.deepEqual(check('omitted',{servingBytes:32}).entries,[]);
  const incomplete={scan:[{nameBytes:6}]};
  assert.equal(check('omitted',incomplete).stage,'unknown');
  assert.deepEqual(check('empty',incomplete).entries,[{origin:null,channel:null,operatingClass:null,...plainScan()}]);
  assert.deepEqual(check('omitted',{scan:[{}],servingBytes:32}).entries,[]);

  // A driver bypass precedes event delivery. A later rejection cannot
  // fall through to this scan or to the separate wireless callback.
  for (const hook of ['no_peer','other_bss']) {
    const bypass=check('unlisted',{hook,requestedBytes:31});
    assert.equal(bypass.driverPath.nameFilter,'requested');
    assert.deepEqual(bypass.entries,projected([local]));
    assert.equal(check('listed',{hook}).stage,'unknown');
  }
  const named=check('listed',{rrmFilter:true,eventHandler:true});
  assert.equal(named.driverPath.source,'service');
  assert.deepEqual(named.entries,replay({},build).entries);
  assert.equal(check('unlisted').stage,'unlisted');
  assert.equal(check('listed',{}, {ignored:true}).stage,'ignored');
  for (const form of ['listed','omitted','empty']) for (const hook of ['inactive','action_blocked']) {
    const stopped=check(form,{hook});
    assert.equal(stopped.stage,hook);
    assert.equal(stopped.entries,null);
    assert.equal(stopped.driver,null);
  }
  const bad={status:'unsupported'};
  assert.equal(check('empty',{scan:Array(128).fill({nameBytes:1})}).stage,'scan_limit');
  for (const patch of [{hook:'disabled'},{rrmFilter:1},{frameAllocated:1},{radioMode:'wildcard'},
    {eventHandler:0},{servingBytes:33},{requestedBytes:1},{scan:'unknown'},{scan:[null]},
    {scan:[{channel:256}]},{scan:[{nameBytes:-1}]},{scan:[{nameBytes:33}]},{scan:[{sameName:1}]},
    {scan:[{countryPresent:false,classResult:115}]},{scan:[{classResult:115}]},
    {scan:[{countryPresent:true,classResult:256}]},{scan:[{origin:secret}]},
    {scan:Array(129).fill({})},{measurement:true}])
    assert.deepEqual(check('empty',patch),bad);
  const invalid=input('empty',{scan:[...Array(108).fill(peer),{ssid:secret}]});
  const cli=run(args,JSON.stringify(invalid));
  assert.equal(cli.status,2);
  assert.deepEqual(JSON.parse(cli.stdout),bad);
}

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

  const iface={event:'interface',iface:0,channel:36,media:5};
  const refresh={event:'refresh',lookup:'match',sameSsid:true};
  const miss={...refresh,lookup:'miss'};
  const bound=[iface,'allocated',refresh];
  const change={...iface,iface:1,channel:40,media:24};
  const history=(events,currentChannel)=>({origin:'other_ap',events,currentChannel});
  for (const build of ['xap3000gi-v1-20211209','xap3000gi-v2-20230209']) {
    driverRequests(run,secret,build,replay);
    scanDescriptions(run,secret,build,replay);
    scanSubelements(run,secret,build,replay);
    scanMeasurements(run,secret,build,replay);
    scanHistories(run,secret,build,replay);
    scanCoverage(run,secret,build,replay);
    const trace=(events,current)=>replay({bsses:[history(events,current)]},build);
    // Allocation, a matching interface sample and a completed lookup
    // are independent. A late interface does not bind an old BSS.
    for (const events of [['allocated'],['allocated',miss],['allocated',miss,iface]]) {
      const unbound=trace(events);
      assert.equal(unbound.histories[0].state,'unbound');
      assert.deepEqual(unbound.entries,[]);
      assert.equal(unbound.driver,replay({bsses:[]},build).driver);
    }
    assert.deepEqual(trace(['allocated',miss,iface,refresh]).entries,[selected[1]]);
    assert.deepEqual(trace(bound).entries,[selected[1]]);
    assert.equal(trace(bound).histories[0].matchesCurrentChannel,null);
    // Recopying an unchanged interface sample does not make it current.
    assert.equal(trace([...bound,refresh],40).histories[0].matchesCurrentChannel,false);
    assert.deepEqual(trace([...bound,{...miss,sameSsid:false}]).entries,[]);
    assert.deepEqual(trace([...bound,{...change,iface:2}]).entries,[]);
    // Interface type and PHY change immediately. The copied channel can
    // be wrong even within one operating class and after a lookup miss.
    const stale=[...bound,change,'aged'];
    const mixed={...request,bsses:[local,history(stale,40)]};
    const aged=replay(mixed,build);
    assert.deepEqual(aged.histories,[{row:1,state:'bound',iface:1,media:24,sameSsid:true,
      enabled:false,channel:36,interfaceChannel:40,matchesCurrentChannel:false}]);
    assert.deepEqual(aged.entries,[selected[0],{...selected[1],enabledMarker:false,phy:11}]);
    const cli=run(['roam-reply',build],encode(mixed));
    assert.equal(cli.status,0);
    assert.deepEqual(JSON.parse(cli.stdout),aged);
    const retained=trace([...stale,miss],40);
    assert.equal(retained.entries[0].enabledMarker,true);
    assert.equal(retained.histories[0].matchesCurrentChannel,false);
    const updated=trace([...stale,refresh],40);
    assert.equal(updated.histories[0].matchesCurrentChannel,true);
    assert.equal(updated.observedReply,null);
    assert.equal(updated.usablePeer,null);
    assert.equal(trace([...bound,{...change,channel:52},refresh]).entries[0].operatingClass,118);

    const crowded=events=>replay({bsses:[history(events),...Array(4).fill(local),peer]},build);
    assert.deepEqual(crowded(stale).entries,[aged.entries[1],...Array(4).fill(selected[0])]);
    for (const end of ['unbound','unlinked','device_deleted']) {
      const removed=crowded([...stale,end]);
      assert.equal(removed.histories[0].state,end);
      assert.deepEqual(removed.entries,[...Array(4).fill(selected[0]),selected[1]]);
      assert.deepEqual(trace([...bound,end,'allocated',miss]).entries,[]);
    }
    // Reuse after owner deletion cannot inherit an interface sample.
    assert.equal(trace([...bound,'device_deleted','allocated',refresh]).stage,'unknown');
    assert.deepEqual(trace([...bound,'device_deleted',...bound]).entries,[selected[1]]);
    for (const events of [[],[iface],[miss],[refresh],[...bound,'gap',miss],
      [...bound,{...refresh,lookup:null}],[...bound,{...refresh,sameSsid:null}]])
      assert.equal(trace(events).stage,'unknown');
    assert.deepEqual(trace([...bound,'gap',iface,refresh]).entries,[selected[1]]);
    assert.deepEqual(trace([...bound,'unbound',iface,miss]).entries,[]);
    assert.deepEqual(trace([...bound,'unbound',iface,refresh]).entries,[selected[1]]);
    const late=trace([refresh,iface],36);
    assert.equal(late.histories[0].matchesCurrentChannel,null);
    assert.equal(late.entries[0].operatingClass,null);
    assert.equal(crowded(['gap']).entries,null);
    assert.equal(replay({bsses:[...Array(5).fill(local),history(['gap'])]},build).entries.length,5);
    assert.equal(replay({...mixed,running:false},build).stage,'stopped');
    assert.equal(trace(Array(16).fill('gap')).stage,'unknown');
    for (const events of [null,{},[null],[{}],['learn'],['device_deleted',refresh],['unlinked','aged'],
      [{...iface,iface:3}],[{...iface,channel:256}],[{...iface,media:-1}],[{...refresh,lookup:true}],
      [{...refresh,sameSsid:1}],Array(17).fill('gap')]) assert.deepEqual(trace(events),bad);
    for (const patch of [{origin:null},{origin:'same_ap'},{enabled:true},{iface:0},{channel:36},
      {currentChannel:0},{currentChannel:256}])
      assert.deepEqual(replay({bsses:[{...history(bound),...patch}]},build),bad);
    const invalid=history([...bound,{...iface,bssid:secret}]);
    const failed=run(['roam-reply',build],encode({...request,bsses:[...Array(5).fill(peer),invalid]}));
    assert.equal(failed.status,2);
    assert.deepEqual(JSON.parse(failed.stdout),bad);
  }
  for (const build of ['xap1800gi-v1-20211202','xap1807gc-v1-20211202']) {
    assert.deepEqual(replay({bsses:[history(bound)]},build),bad);
    assert.deepEqual(replay({request:'empty',driverPath:{hook:'normal'}},build),bad);
  }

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
