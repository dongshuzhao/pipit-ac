// SPDX-License-Identifier: GPL-3.0-only
// Host-only classic pcap reader. No addresses, identifiers or packet bytes
// leave this module. Keep it independent of the Ethernet lab counters.
'use strict';
const fs = require('node:fs');
const {crc32} = require('node:zlib');
const {domainId,ftSelector} = require('./lab-ft');
const {scanCentersMatch} = require('./lab-reply');

const maxBytes=16*1024*1024, maxFrames=100000, maxEntries=4096;
function check(ok) { if (!ok) throw Error(); }
function address(b,p) {
  check(p+6<=b.length);
  const id=b.readUIntBE(p,6);
  check(id && !(b[p]&1));
  return id;
}

// Radiotap v0, one standard presence word through VHT. Check field
// boundaries as well as it_len. Never guess a raw frame's FCS length.
const fields=[[8,8],[1,1],[1,1],[2,4],[2,2],[1,1],[1,1],[2,2],[2,2],
  [2,2],[1,1],[1,1],[1,1],[1,1],[2,2],[2,2],[1,1],[1,1],null,[1,3],[4,8],[2,12]];
function stripRadio(b) {
  check(b.length>=8);
  const end=b.readUInt16LE(2), mask=b.readUInt32LE(4);
  check(end>=8 && end<=b.length);
  if (b[0] || mask>>>fields.length || (mask&0x40000)) return null;
  let p=8, flags=0, frequency=null;
  for (let i=0;i<fields.length;i++) if (mask&(1<<i)) {
    const [align,size]=fields[i];
    p=Math.ceil(p/align)*align;
    check(p+size<=end);
    if (i===1) flags=b[p];
    if (i===3) frequency=b.readUInt16LE(p) || null;
    if (i===14) check(!(b.readUInt16LE(p)&2));
    p+=size;
  }
  check(!(flags&0x40));
  b=b.subarray(end);
  if (flags&16) {
    if (!crc32) return null;
    check(b.length>=4 && crc32(b.subarray(0,-4))===b.readUInt32LE(b.length-4));
    b=b.subarray(0,-4);
  }
  return {packet:b,frequency};
}

function tags(b,p,visit) {
  check(p<=b.length);
  while (p<b.length) {
    const end=p+2+b[p+1];
    check(end<=b.length);
    if (visit) visit(b[p],b.subarray(p+2,end));
    p=end;
  }
}

// Parse suite selectors only. Skip optional RSN data without retaining it.
function ftSuite(b) {
  check(b.readUInt16LE(0)===1);
  const pairwise=b.readUInt16LE(6);
  let p=8+4*pairwise;
  const n=b.readUInt16LE(p);
  p+=2;
  check(pairwise && n && p+4*n<=b.length);
  let ft=0;
  for (let i=0;i<n;i++,p+=4) ft=ftSelector(b,p) || ft;
  if (p<b.length) p+=2;
  if (p<b.length) p+=2+16*b.readUInt16LE(p);
  check(p===b.length || p+4===b.length);
  return {ft,single:n===1};
}

function elements(b,p) {
  const info={};
  tags(b,p,(id,d)=>{
    if (![48,54,55,70,127].includes(id)) return;
    check(!info[id]);
    info[id]=true;
    if (id===70) { check(d.length===5); info.k=!!(d[0]&2); }
    if (id===127) { check(d.length); info.v=d.length>=3 && !!(d[2]&8); }
    if (id===48) Object.assign(info,ftSuite(d));
    if (id===54) { check(d.length===3); info.domain=domainId(d); }
    if (id===55) info.ftie=d;
  });
  if (info[55]) {
    const min=[13,19].includes(info.ft) ? 90 : 82;
    tags(info.ftie,min); // Validate subelement lengths only.
    delete info.ftie;
  }
  return info;
}

// Fixed-size totals for one response. A later structural error or failed
// dialog match discards all of them, including any complete earlier rows.
function subelementCounts() {
  return {entries:0,ordered:0,reversed:0,extra:0,matches:0,
    missingBandwidth:0,duplicateBandwidth:0,wrongBandwidthLength:0,unexpectedWidth:0,
    unknownPrimary:0,differentCenters:0,consistentCenters:0,full160:0,paired160:0,
    missingPreference:0,duplicatePreference:0,wrongPreferenceLength:0,
    zeroPreference:0,nonzeroPreference:0};
}

function inspectNeighbor(d,counts) {
  let widths=0,prefs=0,wide=null,preference=null;
  let badWidth=false,badPref=false,reversed=false,extra=false;
  tags(d,13,(id,value)=>{
    if (id===6) {
      widths++;
      if (prefs) reversed=true;
      if (value.length===3) wide=value;
      else badWidth=true;
    } else if (id===3) {
      prefs++;
      if (value.length===1) preference=value[0];
      else badPref=true;
    } else extra=true;
  });
  counts.entries++;
  if (extra) counts.extra++;
  if (badPref) counts.wrongPreferenceLength++;
  if (badWidth) counts.wrongBandwidthLength++;
  if (!prefs) counts.missingPreference++;
  else if (prefs>1) counts.duplicatePreference++;
  else if (!badPref) counts[preference===0?'zeroPreference':'nonzeroPreference']++;
  if (!widths) counts.missingBandwidth++;
  else if (widths>1) counts.duplicateBandwidth++;
  if (widths!==1 || badWidth) return;
  const pair=prefs===1 && !badPref;
  if (pair && reversed) counts.reversed++;
  const ordered=pair && !reversed && !extra && d.length===21;
  if (ordered) counts.ordered++;

  // The air frame supplies no resolved channel flags. Compare both 160
  // layouts by geometry alone, independently of the reported PHY byte.
  const primary=d[11], [width,center1,center2]=wide;
  if (width>4) { counts.unexpectedWidth++; return; }
  const centers=scanCentersMatch(primary,{width,center1,center2});
  if (centers==null) counts.unknownPrimary++;
  else if (!centers) counts.differentCenters++;
  else {
    counts.consistentCenters++;
    if (width===3) counts[center2===0?'full160':'paired160']++;
    if (ordered && preference===0) counts.matches++;
  }
}

function neighbors(b,p,{request=false,ap=null,ranked=false,subelements=null}={}) {
  let count=0, other=false, form='omitted';
  const entries=ranked ? [] : null;
  tags(b,p,(id,d)=>{
    if (request && id===0) {
      check(form==='omitted' && d.length<=32);
      form=d.length ? 'named' : 'emptySsid';
    }
    if (id!==52) return;
    check(!request);
    const bssid=address(d,0);
    if (subelements) inspectNeighbor(d,subelements);
    else {
      // Only BTM can retain a ranked list. Keep at most three BSSIDs
      // in the pending dialog, never in output.
      let preference;
      tags(d,13,ranked ? (sub,value)=>{
        if (sub===3) preference=preference===undefined && value.length===1 ? value[0] : null;
      } : null);
      if (ranked && count<3 && preference===255-count) entries.push(bssid);
    }
    if (ap!==null && bssid!==ap) other=true;
    count++;
  });
  return {count,other,form,shortList:count>0 && entries?.length===count ? entries : null};
}

function analyzer() {
  const formCounters=()=>({requests:0,empty:0,withCandidates:0,withOtherBssid:0,
    subelements:{...subelementCounts(),allEntriesMatch:0,mixedReplies:0}});
  const k={advertisements:0,requests:0,responses:0,matched:0,empty:0,withCandidates:0,
    aboveFive:0,byRequest:{named:formCounters(),emptySsid:formCounters(),omitted:formCounters()}};
  const v={advertisements:0,queries:0,requests:0,responses:0,
    observedAccepts:0,observedRejects:0,matched:0,accepted:0,
    rejected:0,requestsAfterRefusal:0,targetReassociations:0,
    shortList:{requests:0,refused:0,acceptedListed:0,acceptedUnlisted:0,reassociatedListed:0}};
  const r={advertisements:0,mobilityDomains:0,ftSuites:0,authenticationRequests:0,
    authenticationResponses:0,overDsRequests:0,overDsResponses:0,matched:0,
    exchangeAccepted:0,exchangeRejected:0,reassociationRequests:0,reassociationResponses:0,
    successful:0,rejected:0};
  const channelEvidence={withFrequency:0,withoutFrequency:0,consistentPairs:0,
    unknownPairs:0,conflictingPairs:0,continuousVisibility:null};
  const out={channelEvidence,frames:0,truncated:0,malformed:0,protected:0,unsupported:0,retries:0,
    timeReversals:0,ambiguous:0,unmatchedResponses:0,trackingLimited:false,
    reassociations:0,neighborReport:k,btm:v,ft:r,serviceContinuity:null};

  // Use a single bounded ledger. Never evict an earlier transaction and
  // then accidentally match its delayed response to a reused dialog.
  const ledger=new Map();
  let epoch=0, now=0, frequency=null;
  function put(key,data) {
    if (out.trackingLimited) return;
    if (!ledger.has(key) && ledger.size>=maxEntries) {
      ledger.clear();
      out.trackingLimited=true;
      return;
    }
    ledger.set(key,{...data,epoch,time:now});
  }
  function take(key,window=3000000) {
    const row=ledger.get(key);
    ledger.delete(key);
    if (row && row.epoch===epoch && now-row.time<=window) return row;
  }
  function exchange(kind,sta,ap,token,request,data={}) {
    const slot=kind+':'+sta, key=slot+':'+ap+':'+token;
    const seen=ledger.has(key);
    if (request) {
      ledger.delete(slot);
      if (seen) { out.ambiguous++; return; }
      put(key,{});
      put(slot,{key,frequency,...data});
    } else {
      if (!seen) put(key,{});
      const row=ledger.get(slot)?.key===key && take(slot);
      if (!row) { out.unmatchedResponses++; return; }
      // Compare only the two halves of this same-BSSID transaction.
      // A later reassociation to a different AP may legitimately change band.
      if (row.frequency===null || frequency===null) channelEvidence.unknownPairs++;
      else if (row.frequency===frequency) channelEvidence.consistentPairs++;
      else {
        channelEvidence.conflictingPairs++;
        out.ambiguous++;
        return;
      }
      return row;
    }
  }
  function ftEvidence(e) {
    return e.single && e.ft && e[54] && e[55] ? e.domain*256+e.ft : null;
  }
  function transition(request,sta,ap,target,ds,status,e) {
    const proof=ftEvidence(e);
    const path=ds?'overDs':'authentication';
    r[path+(request?'Requests':'Responses')]++;
    if (request) {
      ledger.delete('ready:'+sta);
      ledger.delete((ds?'authentication:':'overDs:')+sta);
    }
    const row=exchange(path,sta,ap,target,request,{proof});
    if (!row) return;
    if (status) { r.matched++; r.exchangeRejected++; return; }
    if (proof===null || proof!==row.proof) return;
    r.matched++;
    r.exchangeAccepted++;
    put('ready:'+sta,{proof,target,source:ds ? ap : null});
  }
  function frame(b) {
    check(b.length>=2);
    const fc=b.readUInt16LE();
    if (fc&3) return 'unsupported';
    if ((fc&12)===12) return 'unsupported';
    if (fc&12) return; // data and control
    check(b.length>=24);
    if (fc&0x4000) return 'protected';
    if (fc&0x8700 || b[22]&15) return 'unsupported';
    if (fc&0x0800) return 'retries';
    const type=(fc>>4)&15;
    if (![0,1,2,3,5,8,10,11,12,13].includes(type)) return;
    const ap=address(b,16), from=address(b,10), d=b.subarray(24);
    if (type===5 || type===8) {
      check(from===ap);
      const e=elements(d,12);
      if (e.k) k.advertisements++;
      if (e.v) v.advertisements++;
      if (e[54]) r.mobilityDomains++;
      if (e.ft) r.ftSuites++;
      if (e[54] && e.ft) r.advertisements++;
      return;
    }
    const to=address(b,4), down=from===ap;
    check(from!==to && (down || to===ap));
    const sta=down ? to : from;
    if ([0,1,10,12].includes(type)) {
      for (const slot of ['ready','move','assoc','btm','refusal','authentication','overDs','neighbor'])
        ledger.delete(slot+':'+sta);
      return;
    }
    if (type===2 || type===3) {
      const request=type===2;
      check(request!==down);
      const e=elements(d,request?10:6), proof=ftEvidence(e);
      if (request) {
        const source=address(d,4);
        // A new association attempt ends outstanding action dialogs.
        for (const slot of ['btm','refusal','authentication','overDs','neighbor'])
          ledger.delete(slot+':'+sta);
        const move=take('move:'+sta,5000000), ready=take('ready:'+sta);
        const ft=proof!==null && ready && ready.proof===proof && ready.target===ap &&
          (!ready.source || ready.source===source) && source!==ap;
        if (proof!==null) r.reassociationRequests++;
        const moved=move && move.target===ap && move.source===source;
        exchange('assoc',sta,ap,0,true,{proof,ft,move:moved,listed:moved && move.listed});
      } else {
        const status=d.readUInt16LE(2);
        if (proof!==null) r.reassociationResponses++;
        const row=exchange('assoc',sta,ap,0,false);
        if (!row) return;
        if (status) { if (row.ft) r.rejected++; return; }
        out.reassociations++;
        if (row.move) v.targetReassociations++;
        if (row.listed) v.shortList.reassociatedListed++;
        if (row.ft && row.proof===proof) r.successful++;
      }
      return;
    }
    if (type===11) {
      if (d.readUInt16LE()!==2) {
        ledger.delete('ready:'+sta);
        ledger.delete('authentication:'+sta);
        return;
      }
      const seq=d.readUInt16LE(2), status=d.readUInt16LE(4);
      check(seq===(down?2:1) && (down || !status));
      transition(!down,sta,ap,ap,false,status,elements(d,6));
      return;
    }
    check(d.length>=2);
    const category=d[0], action=d[1];
    if (category===5 && (action===4 || action===5)) {
      const request=action===4;
      check(request!==down && d.length>=3 && d[2]);
      const subelements=request?null:subelementCounts();
      const {count,other,form}=neighbors(d,3,{request,ap,subelements});
      if (request) {
        k.requests++;
        k.byRequest[form].requests++;
        exchange('neighbor',sta,ap,d[2],true,{form});
        return;
      }
      if (!count && d.length>3) return 'unsupported';
      k.responses++;
      const row=exchange('neighbor',sta,ap,d[2],false);
      if (row) {
        k.matched++;
        const counter=count ? 'withCandidates' : 'empty';
        k[counter]++;
        const group=k.byRequest[row.form];
        group[counter]++;
        if (other) group.withOtherBssid++;
        if (count>5) k.aboveFive++;
        if (count) {
          const totals=group.subelements;
          for (const key of Object.keys(subelements)) totals[key]+=subelements[key];
          if (subelements.matches===count) totals.allEntriesMatch++;
          else if (subelements.matches) totals.mixedReplies++;
        }
      }
    } else if (category===10 && [6,7,8].includes(action)) {
      check(d.length>=4 && down===(action===7) && d[2]);
      if (action===6) {
        neighbors(d,4);
        v.queries++;
        ledger.delete('refusal:'+sta);
        return;
      }
      if (down) {
        check(d.length>=7);
        let p=7;
        if (d[3]&8) { check(d[p]===4 && d[p+1]===10); p+=12; }
        if (d[3]&16) p+=1+d[p];
        // A visible request shape, independent of AP build or controller.
        const ranked=d[3]===3 && d.readUInt16LE(4)===0 && d[6]===255;
        const {shortList}=neighbors(d,p,{ranked});
        v.requests++;
        if (shortList) v.shortList.requests++;
        ledger.delete('move:'+sta);
        // Only the next unambiguous, new dialog for this client. Use
        // the ordinary three-second window, independent of AP timers.
        const refusal=take('refusal:'+sta);
        exchange('btm',sta,ap,d[2],true,{shortList});
        if (refusal?.ap===ap && ledger.has('btm:'+sta) &&
            (refusal.frequency===null || frequency===null || refusal.frequency===frequency))
          v.requestsAfterRefusal++;
      } else {
        check(d.length>=5 && d[3]<=8);
        const target=d[3] ? null : address(d,5);
        neighbors(d,target ? 11 : 5);
        v.responses++;
        if (target) v.observedAccepts++; else v.observedRejects++;
        ledger.delete('refusal:'+sta);
        const dialog=exchange('btm',sta,ap,d[2],false);
        if (!dialog) return;
        v.matched++;
        const listed=dialog.shortList?.includes(target);
        if (dialog.shortList) {
          if (!target) v.shortList.refused++;
          else if (listed) v.shortList.acceptedListed++;
          else v.shortList.acceptedUnlisted++;
        }
        if (target) {
          v.accepted++;
          if (target!==ap) put('move:'+sta,{source:ap,target,listed});
        } else {
          v.rejected++;
          put('refusal:'+sta,{ap,frequency:frequency??dialog.frequency});
        }
      }
    } else if (category===6 && (action===1 || action===2)) {
      check(down===(action===2) && address(d,2)===sta);
      const target=address(d,8);
      check(target!==ap);
      transition(!down,sta,ap,target,true,down?d.readUInt16LE(14):0,elements(d,down?16:14));
    }
  }
  function record(b,time,radio,truncated) {
    out.frames++;
    if (time<now) { epoch++; out.timeReversals++; }
    now=time;
    let reason;
    try {
      if (truncated) reason='truncated';
      else {
        const decoded=radio ? stripRadio(b) : {packet:b,frequency:null};
        if (!decoded || decoded.packet.length>8192) reason='unsupported';
        else {
          frequency=decoded.frequency;
          if (frequency===null) channelEvidence.withoutFrequency++;
          else channelEvidence.withFrequency++;
          reason=frame(decoded.packet);
        }
      }
    } catch { reason='malformed'; }
    if (reason) {
      out[reason]++;
      if (reason!=='retries') epoch++;
    }
  }
  function finish() {
    k.unresolved=k.requests-k.matched;
    v.unresolved=v.requests-v.matched;
    v.acceptedWithoutObservedMove=v.accepted-v.targetReassociations;
    r.unresolved=r.authenticationRequests+r.overDsRequests-r.matched;
    r.acceptedWithoutObservedOutcome=r.exchangeAccepted-r.successful-r.rejected;
    return out;
  }
  return {record,finish};
}

function summarizeAir(file) {
  const fd=fs.openSync(file,fs.constants.O_RDONLY|fs.constants.O_NONBLOCK);
  let b;
  try {
    const stat=fs.fstatSync(fd);
    check(stat.isFile() && stat.size>=24 && stat.size<=maxBytes);
    b=Buffer.alloc(stat.size);
    let p=0;
    while (p<b.length) {
      const n=fs.readSync(fd,b,p,b.length-p,null);
      check(n);
      p+=n;
    }
  } finally { fs.closeSync(fd); }
  const magic=b.toString('hex',0,4);
  check(['d4c3b2a1','a1b2c3d4','4d3cb2a1','a1b23c4d'].includes(magic));
  const le=magic.endsWith('b2a1'), nano=magic.startsWith('4d') || magic.endsWith('3c4d');
  const u16=i=>le?b.readUInt16LE(i):b.readUInt16BE(i);
  const u32=i=>le?b.readUInt32LE(i):b.readUInt32BE(i);
  const link=u32(20), snap=u32(16);
  check(u16(4)===2 && u16(6)===4 && snap && [105,127].includes(link));
  const a=analyzer();
  for (let p=24,n=0;p<b.length;n++) {
    check(n<maxFrames && p+16<=b.length);
    const fraction=u32(p+4), size=u32(p+8), original=u32(p+12);
    check(fraction<(nano?1e9:1e6) && size<=snap && size<=original && p+16+size<=b.length);
    const time=u32(p)*1e6+Math.floor(fraction/(nano?1000:1));
    p+=16;
    a.record(b.subarray(p,p+size),time,link===127,size<original);
    p+=size;
  }
  return a.finish();
}
module.exports={summarizeAir};
