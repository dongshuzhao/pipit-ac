// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert=require('node:assert/strict');
const fs=require('node:fs');
const {summarizeAir}=require('../tools/lab-air');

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

module.exports=function tests(dir,run) {
  const file=dir+'/air';
  const read=(frames,...opts)=>{
    fs.writeFileSync(file,capture(frames,...opts));
    return summarizeAir(file);
  };
  const frames=[beacon,ask(),retry(ask()),answer(),action(a,sta,false,[10,6,2,0]),
    btm,accept,auth(false),auth(true),move(b,a,proof),done(b,proof)];
  const expected=read(frames);
  assert.deepEqual(expected,{frames:11,truncated:0,malformed:0,protected:0,unsupported:0,
    retries:1,timeReversals:0,ambiguous:0,unmatchedResponses:0,trackingLimited:false,
    reassociations:1,serviceContinuity:null,
    neighborReport:{advertisements:1,requests:1,responses:1,matched:1,empty:0,withCandidates:1,unresolved:0},
    btm:{advertisements:1,queries:1,requests:1,responses:1,observedAccepts:1,observedRejects:0,matched:1,accepted:1,rejected:0,
      targetReassociations:1,unresolved:0,acceptedWithoutObservedMove:0},
    ft:{advertisements:1,mobilityDomains:1,ftSuites:1,authenticationRequests:1,
      authenticationResponses:1,overDsRequests:0,overDsResponses:0,matched:1,exchangeAccepted:1,
      exchangeRejected:0,reassociationRequests:1,reassociationResponses:1,successful:1,
      rejected:0,unresolved:0,acceptedWithoutObservedOutcome:0}});
  for (const le of [true,false]) for (const nano of [true,false])
    assert.deepEqual(read(frames.map(radio),127,le,nano),expected);
  assert.deepEqual(JSON.parse(run(['roam-air',file]).stdout),expected);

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

  const orphan=read([accept]);
  assert.equal(orphan.btm.observedAccepts,1);
  assert.equal(orphan.btm.accepted,0);
  const reject=action(a,sta,false,[10,8,2,1,0]);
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
  const pressure=read([...Array.from({length:4200},(_,i)=>ask(1+Math.floor(i/200),100,1+i%200)),
    ask(),answer()]);
  assert(pressure.trackingLimited);
  assert.equal(pressure.neighborReport.unresolved,4201);
  assert.equal(pressure.neighborReport.matched,0);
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
