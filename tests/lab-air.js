// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {summarizeAir}=require('../tools/lab-air');
const {replayReply}=require('../tools/lab-reply');

const bytes=(...parts)=>Buffer.concat(parts.map(p=>Buffer.isBuffer(p)?p:Buffer.from(p)));
const mac=n=>Buffer.from([2,0,0,0,0,n]);
const ie=(id,b)=>bytes([id,b.length],b);
const a=1, b=2, c=3, sta=11, other=12;
function frame(type,ap,client,down,body,flags=0) {
  return bytes([type<<4,flags,0,0],mac(down?client:ap),mac(down?ap:client),mac(ap),[0,0],body);
}
const action=(ap,client,down,body,flags)=>frame(13,ap,client,down,body,flags);
const nr=ie(52,bytes(mac(b),[0,0,0,0,81,1,7]));
const ask=(ap=a,s=sta,t=1)=>action(ap,s,false,[5,4,t]);
const answer=(ap=a,s=sta,t=1)=>action(ap,s,true,bytes([5,5,t],nr));
const btm=action(a,sta,true,bytes([10,7,2,1,0,0,1],nr));
const accept=action(a,sta,false,bytes([10,8,2,0,0],mac(b)));
const noList={requests:0,refused:0,acceptedListed:0,acceptedUnlisted:0,reassociatedListed:0};
const noFields={entries:0,ordered:0,reversed:0,extra:0,matches:0,
  missingBandwidth:0,duplicateBandwidth:0,wrongBandwidthLength:0,unexpectedWidth:0,
  unknownPrimary:0,differentCenters:0,consistentCenters:0,full160:0,paired160:0,
  missingPreference:0,duplicatePreference:0,wrongPreferenceLength:0,
  zeroPreference:0,nonzeroPreference:0,allEntriesMatch:0,mixedReplies:0};
const bareRows=n=>({...noFields,entries:n,missingBandwidth:n,missingPreference:n});
function ft(domain=1,suite=4) {
  return bytes(ie(48,[1,0,0,15,172,4,1,0,0,15,172,4,1,0,0,15,172,suite]),
    ie(54,[domain,0,0]),ie(55,Buffer.alloc(82)));
}
const proof=ft();
const auth=(down,info=proof,status=0)=>frame(11,b,sta,down,
  bytes([2,0,down?2:1,0,status,0],info));
const ds=down=>action(a,sta,down,bytes([6,down?2:1],mac(sta),mac(b),down?[0,0]:[],proof));
const move=(ap=b,source=a,info=[],s=sta)=>frame(2,ap,s,false,bytes([0,0,1,0],mac(source),info));
const done=(ap=b,info=[],status=0,s=sta)=>frame(3,ap,s,true,bytes([0,0,status,0,1,192],info));
const retry=m=>{ const copy=Buffer.from(m); copy[1]|=8; return copy; };
const capabilities=bytes(ie(0,Buffer.from('private-fixture')),ie(70,[2,0,0,0,0]),ie(127,[0,0,8]),
  proof.subarray(0,-84));
const beacon=frame(8,a,sta,true,bytes(Buffer.alloc(12),capabilities));
const radio=m=>bytes([0,0,9,0,2,0,0,0,0],m);

// Flags followed by one pad byte, then little-endian Channel and flags.
const on=(m,mhz)=>bytes([0,0,14,0,10,0,0,0,0,0,mhz&255,mhz>>8,0,0],m);
const low=m=>on(m,2412), high=m=>on(m,5180);

function capture(frames,link=105,le=true,nano=false) {
  const put=(b,p,v)=>le?b.writeUInt32LE(v,p):b.writeUInt32BE(v,p);
  const h=Buffer.alloc(24);
  put(h,0,nano?0xa1b23c4d:0xa1b2c3d4);
  put(h,4,le?0x40002:0x20004);
  put(h,16,65535);
  put(h,20,link);
  const chunks=[h];
  frames.forEach((item,i)=>{
    const [m,second=1,lost=0]=Array.isArray(item)?item:[item];
    const r=Buffer.alloc(16);
    put(r,0,second);
    put(r,4,i);
    put(r,8,m.length);
    put(r,12,m.length+lost);
    chunks.push(r,m);
  });
  return Buffer.concat(chunks);
}

function neighborSubelements(read,run,file) {
  const report=(...rows)=>action(a,sta,true,bytes([5,5,1],...rows));
  const row=(...sub)=>ie(52,bytes(mac(b),[7,24,0,0,128,36,9],...sub));
  const wide=ie(6,[2,42,0]),zero=ie(3,[0]),highPref=ie(3,[255]);
  // Manually encoded element 52 fixtures. No replay output supplies the
  // capture bytes or the expected counters for either 160 MHz layout.
  const full=bytes([52,21],mac(b),[7,24,0,0,129,36,9,6,3,3,50,0,3,1,0]);
  const paired=bytes([52,21],mac(c),[7,88,0,0,129,36,14,6,3,3,42,50,3,1,0]);
  const matches=n=>({...noFields,entries:n,ordered:n,matches:n,zeroPreference:n,
    consistentCenters:n,allEntriesMatch:1});
  const fields=(...rows)=>read([ask(),report(...rows)]).neighborReport.byRequest.omitted.subelements;
  const named=bytes(ask(),ie(0,Buffer.from('private-fixture')));
  const empty=bytes(ask(),ie(0,[]));
  for (const [request,form,frame] of [['omitted','omitted',ask()],['empty','emptySsid',empty]]) {
    for (const [element,mode,field] of [[full,20,'full160'],[paired,31,'paired160']]) {
      const out=read([high(frame),high(report(element))],127,false,true);
      assert.equal(out.neighborReport.matched,1);
      assert.deepEqual(out.neighborReport.byRequest[form].subelements,{...matches(1),[field]:1});
      assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),out);
      for (const build of ['xap3000gi-v1-20211209','xap3000gi-v2-20230209']) {
        const scan=[{origin:'other_ap',nameBytes:6,sameName:true,channel:36,countryPresent:true,
          description:{country:'CN',countryThird:32,channelMHz:5180,channelMode:mode,phyMode:mode,
            center1:42,center2:50}}];
        const input={request,driverPath:{hook:'normal',rrmFilter:false,frameAllocated:true,
          radioMode:'direct',servingBytes:6,scan}};
        const predicted=replayReply(Buffer.from(JSON.stringify(input)),build);
        const entry=predicted.entries[0];
        const [w,p]=entry.subelements;
        assert.equal(entry.length,element[1]);
        assert.deepEqual([entry.operatingClass,entry.channel,entry.phy,w.id,w.length,w.width,
          w.center1,w.center2,p.id,p.length,p.preference],[...element.subarray(12)]);
        assert.equal(predicted.observedReply,null);
        assert.equal(predicted.usablePeer,null);
      }
    }
  }

  // Simultaneous clients share a token. A named reply can have this
  // shape too. Keep distinct entry and reply counts in the original form.
  const split=read([named,bytes(ask(a,other),ie(0,[])),report(full,paired,nr),
    action(a,other,true,bytes([5,5,1],paired)),ask(b,sta,2),
    action(b,sta,true,bytes([5,5,2],full)),retry(report(full)),report(paired)]);
  const {byRequest}=split.neighborReport;
  assert.equal(split.neighborReport.matched,3);
  assert.deepEqual(byRequest.named.subelements,{...matches(2),entries:3,full160:1,paired160:1,
    missingPreference:1,missingBandwidth:1,allEntriesMatch:0,mixedReplies:1});
  assert.deepEqual(byRequest.omitted.subelements,{...matches(1),full160:1});
  assert.deepEqual(byRequest.emptySsid.subelements,{...matches(1),paired160:1});
  assert.equal(byRequest.omitted.withOtherBssid,0);
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),split);

  // A bounded field of the wrong length is still structurally readable.
  // A duplicate cannot contribute a singleton, even if its values agree.
  const one={...noFields,entries:1};
  const widthOnly={...one,consistentCenters:1};
  const prefOnly={...one,zeroPreference:1};
  const extra=ie(221,Buffer.from('private-fixture'));
  for (const [sub,expected] of [
    [[wide],{...widthOnly,missingPreference:1}],
    [[zero],{...prefOnly,missingBandwidth:1}],
    [[wide,highPref],{...widthOnly,ordered:1,nonzeroPreference:1}],
    [[wide,zero,zero],{...widthOnly,duplicatePreference:1}],
    [[wide,highPref,zero],{...widthOnly,duplicatePreference:1}],
    [[wide,zero,ie(3,[])],{...widthOnly,duplicatePreference:1,wrongPreferenceLength:1}],
    [[wide,ie(3,[0,1])],{...widthOnly,wrongPreferenceLength:1}],
    [[wide,ie(3,[])],{...widthOnly,wrongPreferenceLength:1}],
    [[wide,wide,zero],{...prefOnly,duplicateBandwidth:1}],
    [[ie(6,[2]),wide,zero],{...prefOnly,duplicateBandwidth:1,wrongBandwidthLength:1}],
    [[ie(6,[2,42]),zero],{...prefOnly,wrongBandwidthLength:1}],
    [[ie(6,[2,42,0,1]),zero],{...prefOnly,wrongBandwidthLength:1}],
    [[ie(6,[2,42]),ie(3,[0,0])],{...one,wrongBandwidthLength:1,wrongPreferenceLength:1}],
    [[zero,wide],{...widthOnly,zeroPreference:1,reversed:1}],
    [[zero,wide,extra],{...widthOnly,zeroPreference:1,reversed:1,extra:1}],
    [[wide,extra,zero],{...widthOnly,zeroPreference:1,extra:1}],
    [[extra,extra],{...bareRows(1),extra:1}]
  ]) {
    const out=read([ask(),report(row(...sub))]);
    assert.equal(out.malformed,0);
    assert.equal(out.neighborReport.matched,1);
    assert.deepEqual(out.neighborReport.byRequest.omitted.subelements,expected);
  }
  // Never join evidence across two different entries in one reply.
  assert.deepEqual(fields(row(wide),row(zero)),{...noFields,entries:2,
    missingBandwidth:1,missingPreference:1,consistentCenters:1,zeroPreference:1});
  const mixed={...noFields,entries:4,ordered:2,matches:1,mixedReplies:1,consistentCenters:4,
    zeroPreference:2,nonzeroPreference:1,duplicatePreference:1,extra:1};
  assert.deepEqual(fields(row(wide,zero),row(wide,highPref),row(wide,zero,zero),row(wide,extra,zero)),mixed);
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout).neighborReport.byRequest.omitted.subelements,
    mixed);

  // Changing identities, SSID, token, channel and opaque subelement
  // contents while preserving the comparisons must leave no trace.
  const remap=(ap,client,peer,token,primary,label)=>read([
    action(ap,client,false,bytes([5,4,token],ie(0,Buffer.from(label)))),
    action(ap,client,true,bytes([5,5,token],ie(52,bytes(mac(peer),[0,0,0,0,81,primary,7],
      ie(6,[0,primary,0]),zero,ie(221,Buffer.from(label))))))
  ]);
  const anonymous=remap(a,sta,b,1,1,'private-fixture');
  assert.deepEqual(anonymous.neighborReport.byRequest.named.subelements,
    {...widthOnly,zeroPreference:1,extra:1});
  assert.deepEqual(remap(b,other,c,99,11,'other'),anonymous);

  // The reported primary is independent of the capture frequency, class
  // and PHY. The two 160 shapes are observable without guessing a mode.
  const entry=(primary,w,x,y)=>ie(52,bytes(mac(b),[0,0,0,0,0,primary,0],ie(6,[w,x,y]),zero));
  assert.deepEqual(fields(entry(1,0,1,0),entry(1,1,3,0),entry(40,1,38,0),entry(149,2,155,0),
    entry(64,3,50,0),entry(64,3,58,50),entry(36,4,42,106)),{...matches(7),full160:1,paired160:1});
  const ordered={...prefOnly,ordered:1};
  for (const inconsistent of [entry(1,0,0,0),entry(40,1,42,0),entry(36,2,58,0),
    entry(36,2,42,50),entry(36,3,42,0),entry(36,3,50,42),entry(36,4,42,58)])
    assert.deepEqual(fields(inconsistent),{...ordered,differentCenters:1});
  for (const width of [5,255])
    assert.deepEqual(fields(entry(36,width,42,0)),{...ordered,unexpectedWidth:1});
  for (const primary of [0,37,255])
    assert.deepEqual(fields(entry(primary,2,42,0)),{...ordered,unknownPrimary:1});

  // Response order and the original SSID form survive aggregation.
  const first=report(full),second=action(a,sta,true,bytes([5,5,2],paired));
  const both=read([ask(),first,retry(first),ask(a,sta,2),second,second]);
  assert.deepEqual(both.neighborReport.byRequest.omitted.subelements,
    {...matches(2),allEntriesMatch:2,full160:1,paired160:1});
  const none=out=>{
    for (const group of Object.values(out.neighborReport.byRequest))
      assert.deepEqual(group.subelements,noFields);
  };
  // An overrun or truncated header still invalidates the entire frame
  // and breaks the pending match. Never retain a valid earlier prefix.
  for (const broken of [row([6]),row([6,3,2,42]),row(wide,[3,1]),row(wide,zero,[9]),
    ie(52,bytes(mac(b),Buffer.alloc(6))),paired.subarray(0,-1)]) {
    const invalid=read([ask(),report(full,broken),first]);
    assert.equal(invalid.malformed,1);
    assert.equal(invalid.neighborReport.responses,1);
    assert.equal(invalid.neighborReport.matched,0);
    assert.equal(invalid.neighborReport.unresolved,1);
    none(invalid);
  }
  const prior=read([ask(),first,ask(a,sta,2),bytes(second,[52])]);
  assert.equal(prior.malformed,1);
  assert.equal(prior.neighborReport.matched,1);
  assert.deepEqual(prior.neighborReport.byRequest.omitted.subelements,{...matches(1),full160:1});
  for (const trial of [[first],[first,ask(),first],[ask(),retry(first)],[retry(ask()),first],
    [ask(),ask(),first],[ask(),second],[ask(),[first,5]],[[ask(),2],first],
    [ask(),action(c,sta,true,bytes([5,5,1],full))],[ask(),action(a,other,true,bytes([5,5,1],full))],
    [ask(),action(a,sta,false,bytes([5,5,1],full))],[ask(),[first,1,3],first],
    [ask(),action(a,sta,true,bytes([5,5,1],paired),64),first],
    [ask(),action(a,sta,true,[5,5,1])]])
    none(read(trial));
  none(read([low(ask()),high(first),low(first)],127));
  const offer=action(a,sta,true,bytes([10,7,1,3,0,0,255],row(wide,highPref)));
  const decision=action(a,sta,false,bytes([10,8,1,1,0],full));
  const query=action(a,sta,false,bytes([10,6,1,0],paired));
  const onlyBtm=read([ask(),query,offer,decision]);
  none(onlyBtm);
  assert.equal(onlyBtm.btm.shortList.refused,1);
  assert.deepEqual(read([ask(),query,offer,decision,first]).neighborReport.byRequest.omitted.subelements,
    {...matches(1),full160:1});

  // The reader checks complete frames through 8192 bytes, independently
  // of the reviewed writer's own 107-entry limit.
  const largest=report(...Array(355).fill(full));
  assert.equal(largest.length,8192);
  assert.deepEqual(read([ask(),largest]).neighborReport.byRequest.omitted.subelements,
    {...matches(355),full160:355});
  const overflow=read([ask(),bytes(largest,[0]),first]);
  assert.equal(overflow.unsupported,1);
  none(overflow);
}

module.exports=function tests(dir,run) {
  const file=dir+'/air';
  const read=(frames,...opts)=>{
    fs.writeFileSync(file,capture(frames,...opts));
    return summarizeAir(file);
  };
  const frames=[beacon,ask(),retry(ask()),answer(),action(a,sta,false,[10,6,2,0]),
    btm,accept,auth(false),auth(true),move(b,a,proof),done(b,proof)];
  const expected=read(frames);
  assert.deepEqual(expected,{channelEvidence:{withFrequency:0,withoutFrequency:11,
    consistentPairs:0,unknownPairs:4,conflictingPairs:0,continuousVisibility:null},
    frames:11,truncated:0,malformed:0,protected:0,unsupported:0,
    retries:1,timeReversals:0,ambiguous:0,unmatchedResponses:0,trackingLimited:false,
    reassociations:1,serviceContinuity:null,
    neighborReport:{advertisements:1,requests:1,responses:1,matched:1,empty:0,withCandidates:1,
      aboveFive:0,byRequest:{
        named:{requests:0,empty:0,withCandidates:0,withOtherBssid:0,subelements:noFields},
        emptySsid:{requests:0,empty:0,withCandidates:0,withOtherBssid:0,subelements:noFields},
        omitted:{requests:1,empty:0,withCandidates:1,withOtherBssid:1,subelements:bareRows(1)}
      },unresolved:0},
    btm:{advertisements:1,queries:1,requests:1,responses:1,observedAccepts:1,observedRejects:0,matched:1,accepted:1,rejected:0,
      requestsAfterRefusal:0,targetReassociations:1,unresolved:0,acceptedWithoutObservedMove:0,shortList:noList},
    ft:{advertisements:1,mobilityDomains:1,ftSuites:1,authenticationRequests:1,
      authenticationResponses:1,overDsRequests:0,overDsResponses:0,matched:1,exchangeAccepted:1,
      exchangeRejected:0,reassociationRequests:1,reassociationResponses:1,successful:1,
      rejected:0,unresolved:0,acceptedWithoutObservedOutcome:0}});
  for (const le of [true,false]) for (const nano of [true,false])
    assert.deepEqual(read(frames.map(radio),127,le,nano),expected);
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),expected);

  // The channel offset changes when only the TSFT field precedes it.
  const timed=bytes([0,0,20,0,9,0,0,0],Buffer.alloc(8),[108,9,0,0],answer());
  const aligned=read([low(ask()),high(retry(ask())),timed],127);
  assert.equal(aligned.channelEvidence.consistentPairs,1);
  assert.equal(aligned.neighborReport.matched,1);
  assert.equal(read([low(ask()),on(answer(),2437)],127).channelEvidence.conflictingPairs,1);
  const conflict=read([low(ask()),high(answer())],127);
  assert.equal(conflict.neighborReport.matched,0,'contradictory frequencies matched');
  assert.equal(conflict.neighborReport.unresolved,1);
  assert.equal(conflict.ambiguous,1);
  assert.equal(conflict.channelEvidence.conflictingPairs,1);
  assert.equal(read([low(ask()),high(answer()),low(answer())],127).neighborReport.matched,0);
  for (const trial of [[low(ask()),radio(answer())],[radio(ask()),high(answer())],
      [on(ask(),0),low(answer())]]) {
    const partial=read(trial,127);
    assert.equal(partial.neighborReport.matched,1);
    assert.deepEqual(partial.channelEvidence,{withFrequency:1,withoutFrequency:1,
      consistentPairs:0,unknownPairs:1,conflictingPairs:0,continuousVisibility:null});
  }
  // Only pairs are local to a channel. BTM and FT over DS run on A,
  // reassociation on B. Return via BTM on B and FT authentication on A.
  const outward=[low(btm),low(accept),low(ds(false)),low(ds(true)),
    high(move(b,a,proof)),high(done(b,proof))];
  const back=[high(action(b,sta,true,[10,7,2,0,0,0,1])),
    high(action(b,sta,false,bytes([10,8,2,0,0],mac(a)))),
    ...[false,true].map(down=>low(frame(11,a,sta,down,bytes([2,0,down?2:1,0,0,0],proof)))),
    low(move(a,b,proof)),low(done(a,proof))];
  const roundTrip=read([...outward,...back],127,false,true);
  assert.equal(roundTrip.btm.targetReassociations,2);
  assert.equal(roundTrip.ft.successful,2);
  assert.equal(roundTrip.reassociations,2);
  assert.equal(roundTrip.ambiguous,0);
  assert.deepEqual(roundTrip.channelEvidence,{withFrequency:12,withoutFrequency:0,
    consistentPairs:6,unknownPairs:0,conflictingPairs:0,continuousVisibility:null});
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),roundTrip);
  const repeated=read([...outward,...back,...outward,...back],127);
  assert.equal(repeated.ft.successful,2);
  assert.equal(repeated.btm.targetReassociations,2);
  assert(repeated.ambiguous>0);
  const incomplete=read([...outward,...back.slice(0,-1)],127);
  assert.equal(incomplete.ft.acceptedWithoutObservedOutcome,1);
  assert.equal(incomplete.btm.acceptedWithoutObservedMove,1);
  assert.equal(incomplete.channelEvidence.conflictingPairs,0);
  const generic=frame(5,a,sta,true,bytes(Buffer.alloc(12),ie(70,[1,0,0,0,0]),
    ie(127,[0,0,4]),ie(54,[1,0,0])));
  const ads=read([generic]);
  assert.equal(ads.neighborReport.advertisements+ads.btm.advertisements+ads.ft.advertisements,0);
  assert.equal(ads.ft.mobilityDomains,1);
  assert.equal(read([ask(),action(a,sta,true,[5,5,1])]).neighborReport.empty,1);
  assert.equal(read([ask(),ask(b,other),answer(b,other),answer()]).neighborReport.matched,2);
  for (const trial of [[ask(),answer(b)],[ask(),answer(a,other)],[ask(),answer(a,sta,3)],
      [ask(),ask(),answer()],[answer(),ask(),answer()],[ask(),[answer(),6]],
      [[ask(),2],answer()],[ask(),retry(answer())]])
    assert.equal(read(trial).neighborReport.matched,0);
  assert.equal(read([ask(),answer(),ask(),answer()]).neighborReport.matched,1);
  assert.equal(read([ask(),answer(),answer()]).unmatchedResponses,1);

  // Request form is retained only for the matched client, AP and token.
  // Measurement Reports and BTM lists must never add Neighbor Report evidence.
  const named=bytes(ask(),ie(0,Buffer.from('private-fixture')));
  const emptyName=bytes(ask(a,other),ie(0,[]));
  const tokenOnly=action(a,other,true,[5,5,1]);
  const measurement=action(a,sta,false,bytes([5,1,1],ie(39,Buffer.alloc(29))));
  const serving=ie(52,bytes(mac(a),[0,0,0,0,81,1,7]));
  const report=(...ies)=>action(a,sta,true,bytes([5,5,1],...ies));
  const mixed=read([named,emptyName,measurement,btm,tokenOnly,retry(tokenOnly),
    report(serving,nr,nr),ask(b,sta,2),answer(b,sta,2),answer()]).neighborReport;
  assert.deepEqual(mixed.byRequest,{
    named:{requests:1,empty:0,withCandidates:1,withOtherBssid:1,subelements:bareRows(3)},
    emptySsid:{requests:1,empty:1,withCandidates:0,withOtherBssid:0,subelements:noFields},
    omitted:{requests:1,empty:0,withCandidates:1,withOtherBssid:0,subelements:bareRows(1)}
  });
  assert.equal(mixed.matched,3);
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout).neighborReport,mixed);
  for (const n of [5,6]) {
    const list=read([named,report(...Array(n).fill(nr))]).neighborReport;
    assert.equal(list.aboveFive,n===6?1:0);
    assert.equal(list.byRequest.named.withOtherBssid,1);
  }
  for (const trial of [[named,measurement,btm],[named,answer(b)],[named,answer(a,other)],
    [named,retry(answer())],[named,answer(a,sta,3)],[named,report(nr,ie(52,mac(b)))]]) {
    const result=read(trial).neighborReport;
    assert.equal(result.byRequest.named.requests,1);
    assert.equal(result.byRequest.named.withOtherBssid,0);
    assert.equal(result.unresolved,1);
  }
  for (const invalid of [bytes(named,ie(0,[])),bytes(ask(),ie(0,Buffer.alloc(33))),
    bytes(ask(),[0,7,1]),bytes(ask(),nr)]) {
    const result=read([invalid,answer()]);
    assert.equal(result.malformed,1);
    assert.equal(result.neighborReport.requests,0);
    assert.equal(result.neighborReport.matched,0);
  }
  assert.equal(read([low(named),high(answer())],127).neighborReport.byRequest.named.withCandidates,0);
  neighborSubelements(read,run,file);

  const orphan=read([accept]);
  assert.equal(orphan.btm.observedAccepts,1);
  assert.equal(orphan.btm.accepted,0);
  const reject=action(a,sta,false,[10,8,2,1,0]);
  // Independently constructed radio evidence for the wired XAP request
  // shape. A candidate, a matched decision and a move are separate facts.
  const ranked=(id,pref)=>ie(52,bytes(mac(id),[0,0,0,0,115,36,7],ie(3,[pref])));
  const offer=(rows,mode=3,timer=0,validity=255,token=2)=>
    action(a,sta,true,bytes([10,7,token,mode,timer,0,validity],...rows));
  const entries=[ranked(c,255),ranked(b,254),ranked(4,253)];
  const request=offer(entries);
  const pending={...noList,requests:1};
  const silent=read([request]);
  assert.deepEqual(silent.btm.shortList,pending);
  assert.equal(silent.btm.unresolved,1);
  assert.equal(silent.neighborReport.responses,0);
  const refusal=read([request,retry(request),reject,retry(reject),move(),done()]);
  assert.deepEqual(refusal.btm.shortList,{...pending,refused:1});
  assert.equal(refusal.btm.rejected,1);
  assert.equal(refusal.btm.targetReassociations,0);
  assert.equal(refusal.reassociations,1);
  const stayed=read([request,accept]);
  assert.deepEqual(stayed.btm.shortList,{...pending,acceptedListed:1});
  assert.equal(stayed.btm.acceptedWithoutObservedMove,1);
  const moved=read([low(request),low(accept),high(move()),high(done())],127);
  assert.deepEqual(moved.btm.shortList,{...pending,acceptedListed:1,reassociatedListed:1});
  assert.equal(moved.serviceContinuity,null);
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),moved);
  const unlisted=read([offer(entries.slice(0,1)),accept,move(),done()]);
  assert.deepEqual(unlisted.btm.shortList,{...pending,acceptedUnlisted:1});
  assert.equal(unlisted.btm.targetReassociations,1); // The client moved to its own named target.
  for (const response of [action(a,sta,false,[10,8,3,1,0]),action(c,sta,false,[10,8,2,1,0]),
    action(a,other,false,[10,8,2,1,0]),[reject,5],[accept,5]]) {
    const uncertain=read([request,response]);
    assert.deepEqual(uncertain.btm.shortList,pending);
    assert.equal(uncertain.btm.unresolved,1);
    assert.equal(uncertain.unmatchedResponses,1);
  }
  // No reassignment to a later dialog, including an AP's fresh submission.
  const second=offer([ranked(c,255)],3,0,255,3);
  // Count an observed new dialog separately from a link-layer retry or
  // a local timer. A matched refusal alone says nothing about traffic.
  const followed=read([request,reject,retry(reject),second,retry(second)]);
  assert.equal(followed.btm.requestsAfterRefusal,1);
  assert.equal(followed.btm.rejected,1);
  assert.equal(followed.btm.unresolved,1);
  assert.equal(followed.btm.targetReassociations,0);
  assert.equal(followed.serviceContinuity,null);
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),followed);
  const unrelated=(ap,client)=>action(ap,client,true,[10,7,3,0,0,0,1]);
  assert.equal(read([btm,reject,second]).btm.requestsAfterRefusal,1);
  assert.equal(read([request,reject,unrelated(a,other),second]).btm.requestsAfterRefusal,1);
  const nextRefusal=action(a,sta,false,[10,8,3,1,0]);
  const two=read([request,reject,second,nextRefusal,offer(entries,3,0,255,4)]);
  assert.equal(two.btm.requestsAfterRefusal,2);
  assert.equal(two.btm.rejected,2);
  assert.equal(read([low(request),low(reject),low(second)],127).btm.requestsAfterRefusal,1);
  for (const trial of [[request,reject,request],[request,reject,retry(second)],
    [request,accept,second],[request,second,reject],[reject,second],[request,[reject,5],[second,6]],
    [request,reject,[second,5]],[request,reject,unrelated(c,sta),second],
    [request,reject,action(a,sta,false,[10,6,3,0]),second],
    [request,reject,unrelated(a,other)],[request,reject,move(),second],
    [request,reject,frame(10,a,sta,true,[0,0]),second],[request,reject,[second,0]],
    [request,reject,Buffer.alloc(1),second],[request,reject,reject,second]])
    assert.equal(read(trial).btm.requestsAfterRefusal,0);
  for (const trial of [[low(request),low(reject),high(second)],
    [low(request),radio(reject),high(second)],[low(request),high(reject),low(second)]])
    assert.equal(read(trial,127).btm.requestsAfterRefusal,0);
  assert.deepEqual(read([request,second,accept,move(),done()]).btm.shortList,{...pending,requests:2});
  assert.deepEqual(read([request,request,reject]).btm.shortList,{...pending,requests:2});
  assert.deepEqual(read([low(request),high(reject)],127).btm.shortList,pending);
  for (const trial of [[request,accept,move(c),done(c)],[request,accept,move(),done(b,[],1)],
    [request,accept,[move(),7],[done(),7]],[request,accept,second,move(),done()]])
    assert.equal(read(trial).btm.shortList.reassociatedListed,0);
  // Other valid BTM dialogs retain their generic counters.
  const duplicate=ie(52,bytes(mac(b),[0,0,0,0,115,36,7],ie(3,[255]),ie(3,[255])));
  for (const different of [offer(entries,7),offer(entries,3,1),offer(entries,3,0,1),
    offer([...entries,ranked(5,252)]),offer([nr]),offer([duplicate]),offer(entries.slice(1)),
    offer([ranked(b,128)])]) {
    const generic=read([different,reject]);
    assert.deepEqual(generic.btm.shortList,noList);
    assert.equal(generic.btm.rejected,1);
  }
  assert.equal(read([request.subarray(0,-1),reject]).btm.matched,0);
  for (const response of [accept,reject]) {
    const bad=read([low(btm),high(response),high(move()),high(done())],127);
    assert.equal(bad.btm.unresolved,1);
    assert.equal(bad.btm.accepted+bad.btm.rejected+bad.btm.targetReassociations,0);
    assert.equal(bad.channelEvidence.conflictingPairs,1);
    assert.equal(bad.reassociations,1);
  }
  const dsFailure=action(a,sta,true,bytes([6,2],mac(sta),mac(b),[1,0]));
  for (const [request,response] of [[ds(false),ds(true)],[ds(false),dsFailure],
      [auth(false),auth(true)],[auth(false),auth(true,[],1)]]) {
    const bad=read([low(request),high(response),high(move(b,a,proof)),high(done(b,proof))],127);
    assert.equal(bad.ft.exchangeAccepted+bad.ft.exchangeRejected+bad.ft.successful,0);
    assert.equal(bad.ft.unresolved,1);
    assert.equal(bad.channelEvidence.conflictingPairs,1);
  }
  for (const response of [done(b,proof),done(b,[],1)]) {
    const bad=read([...outward.slice(0,-1),low(response)],127);
    assert.equal(bad.ft.acceptedWithoutObservedOutcome,1);
    assert.equal(bad.ft.successful+bad.ft.rejected+bad.reassociations,0);
    assert.equal(bad.btm.acceptedWithoutObservedMove,1);
    assert.equal(bad.channelEvidence.conflictingPairs,1);
  }
  assert.equal(read([btm,reject]).btm.rejected,1);
  assert.equal(read([btm,accept]).btm.acceptedWithoutObservedMove,1);
  for (const trial of [[btm,reject,move(),done()],[btm,accept,move(c),done(c)],
      [btm,accept,move(b,c),done()],[btm,accept,move(),done(b,[],1)],
      [btm,accept,move(),done(b,[],0,other)],[btm,accept,[move(),9],[done(),9]],
      [btm,btm,accept,move(),done()],[btm,accept,move(),done(c)]])
    assert.equal(read(trial).btm.targetReassociations,0);

  assert.equal(read([ds(false),ds(true),move(b,a,proof),done(b,proof)]).ft.successful,1);
  assert.equal(read([auth(false),auth(true,[],1)]).ft.exchangeRejected,1);
  assert.equal(read([auth(false),auth(true),move(b,a,proof),done(b,[],1)]).ft.rejected,1);
  for (const trial of [[move(),done()],[move(b,a,proof),done(b,proof)],
      [auth(false),auth(true),move(),done()],[auth(false),auth(true,ft(2)),move(b,a,proof),done(b,proof)],
      [auth(false),auth(true),move(b,a,proof),done(b,ft(1,3))],
      [auth(false),auth(true),move(b,a,proof),done(b,[],1)],
      [auth(false),auth(true),[move(b,a,proof),9],[done(b,proof),9]],
      [ds(false),ds(true),move(b,c,proof),done(b,proof)]])
    assert.equal(read(trial).ft.successful,0);
  assert.equal(read([auth(false),auth(true)]).ft.acceptedWithoutObservedOutcome,1);

  const interrupted=read([auth(false),auth(true),move(b,a,proof),
    frame(10,a,sta,true,[1,0]),done(b,proof)]);
  assert.equal(interrupted.ft.successful,0);
  const gaps=read([ask(),action(a,sta,true,[5,5,1],64),answer(),[beacon,1,4],
    beacon.subarray(0,-1),action(a,sta,true,[5,5,2,52,1,0]),action(a,sta,false,[10,8,2,0,0]),
    action(a,sta,true,[10,7,1,16,0,0,1]),action(a,sta,true,[5,5,1],4)]);
  assert.equal(gaps.protected,1);
  assert.equal(gaps.truncated,1);
  assert.equal(gaps.unsupported,1);
  assert.equal(gaps.malformed,4);
  assert.equal(gaps.neighborReport.matched,0);
  assert.equal(read([Buffer.alloc(1),Buffer.from([0,0,8,0,2,0,0,0]),
    Buffer.from([0,0,9,0,2,0,0,0,64]),Buffer.from([0,0,8,0,0,0,0,128])],127).malformed,3);
  assert.equal(read([],105).frames,0);
  const pressure=read([request,...Array.from({length:4200},(_,i)=>ask(1+Math.floor(i/200),100,1+i%200)),
    ask(),answer(),accept,move(),done()]);
  assert(pressure.trackingLimited);
  assert.equal(pressure.neighborReport.unresolved,4201);
  assert.equal(pressure.neighborReport.matched,0);
  assert.deepEqual(pressure.neighborReport.byRequest.omitted.subelements,noFields);
  assert.deepEqual(pressure.btm.shortList,pending);
  const tsft=bytes([0,0,17,0,3,0,0,0],Buffer.alloc(8),[0],beacon);
  assert.equal(read([tsft],127).ft.advertisements,1);
  const {crc32}=require('node:zlib');
  if (crc32) {
    const fcs=Buffer.alloc(4);
    fcs.writeUInt32LE(crc32(beacon));
    const packet=bytes([0,0,9,0,2,0,0,0,16],beacon,fcs);
    assert.equal(read([packet],127).btm.advertisements,1);
    packet[packet.length-1]^=1;
    assert.equal(read([packet],127).malformed,1);
  }
  const many=Buffer.alloc(24+16*100001);
  capture([]).copy(many);
  fs.writeFileSync(file,many);
  assert.throws(()=>summarizeAir(file));
  for (const data of [capture([beacon],1),capture([beacon]).subarray(0,-1),
    Buffer.from('private-fixture'),Buffer.from([10,13,13,10])]) {
    fs.writeFileSync(file,data);
    assert.throws(()=>summarizeAir(file));
  }
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),{status:'unreadable_or_unsupported'});
  fs.truncateSync(file,16*1024*1024+1);
  assert.throws(()=>summarizeAir(file));
};
