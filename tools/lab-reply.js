// SPDX-License-Identifier: GPL-3.0-only
// Host-only replay of wired XAP Neighbor Report requests. Input describes
// synthetic comparisons in traversal order, never identities, frames or TLVs.
'use strict';
const {byte,flag,fields,operatingClass}=require('./lab-xap');

// Review the driver separately for every build. A setup profile alone says
// nothing about the request path or the treatment of a zero-length IE list.
const emptyPath=new Map([
  ['xap1800gi-v1-20211202','empty_suppressed'],
  ['xap1807gc-v1-20211202','empty_suppressed'],
  ['xap3000gi-v1-20211209','empty_suppressed'],
  ['xap3000gi-v2-20230209','token_only_possible']
]);
const limit=8192;
const emptyReply=build=>emptyPath.get(build) ?? null;
const xap3000=new Set(['xap3000gi-v1-20211209','xap3000gi-v2-20230209']);
const ifaceType=x=>[0,1,2].includes(x);
const origin=x=>['receiver','same_ap','other_ap'].includes(x);
const nameBytes=x=>byte(x) && x<=32;

function phy(media) {
  if (media==null) return null;
  return ({0:2,1:4,2:4,3:7,4:7,5:9,24:11})[media] ?? 0;
}

function validBss(row) {
  return fields(row,{
    iface:x=>ifaceType(x) || x==='unbound',
    origin,
    sameSsid:flag,enabled:flag,channel:byte,media:byte
  });
}

const uint32=x=>Number.isInteger(x) && x>=0 && x<=0xffffffff;
// Upper bound of the two reviewed builds' millisecond setter.
const ageLimits={nowMs:uint32,limitMs:n=>uint32(n) && n<=200999};
const elapsed=(now,then)=>now==null || then==null ? null : (now-then)>>>0;
const positiveByte=x=>byte(x) && x>0;
const word=x=>Number.isInteger(x) && x>=0 && x<=65535;
const widths=[20,40,80,160,'80+80'];
const currentPeer={currentChannel:positiveByte,currentClass:positiveByte,
  currentPhy:positiveByte,currentInfo:uint32,currentWidth:x=>widths.includes(x),
  currentCenter1:byte,currentCenter2:byte};
const scanFields={
  countryPresent:flag,classResult:byte,
  description:d=>fields(d,{
    country:x=>['US','EU','JP','CN','other'].includes(x),countryThird:byte,
    channelMHz:x=>word(x) && x>0,channelMode:byte,center1:byte,center2:byte,
    phyMode:word,capabilities:word,
    ht:flag,vht:flag,extendedBit70:flag,he:flag,heOperationBit16:x=>flag(x) || x==='absent'
  })
};

function validScanFields(row) {
  const d=row.description;
  if (row.classResult!=null) return row.countryPresent===true && d==null;
  return row.countryPresent===true || (d?.country==null && d?.countryThird==null);
}

function validScanRow(row) {
  return fields(row,{origin,nameBytes,sameName:flag,channel:byte,...scanFields,...currentPeer}) &&
    validScanFields(row) && (row.description!=null ? row.origin==='other_ap' :
      Object.keys(currentPeer).every(k=>row[k]==null));
}

// Both XAP3000GI scan builders use the third Country octet first.
// The named service's operatingClass() never participates in this lookup.
const classTables=['US','EU','JP','global','CN'];
const secondaryAbove=[9,11,16,24,26];
const secondaryBelow=[10,12,17,25,27];
function classTable({country,countryThird}) {
  if (countryThird==null) return null;
  return classTables[countryThird-1] ?? (country==='other'?'global':country ?? null);
}

// Grouped first-match results for the reviewed 2.4/5 GHz lookups, in
// classTables order. Only the 20 MHz and directional 40 MHz results are
// listed here. Wider lookups use separate limits below.
const groups5=[
  {first:36,last:[48,48,48,48,48],narrow:[1,1,1,115,1],plus:[22,5,36,116,4],minus:[27,8,41,117,117]},
  {first:52,last:[64,64,64,64,64],narrow:[2,2,32,118,2],plus:[23,6,37,119,5],minus:[28,9,42,120,0]},
  {first:100,last:[144,140,140,144,0],narrow:[4,3,34,121,0],plus:[24,7,39,122,0],minus:[29,10,44,123,0]},
  {first:149,last:[165,169,0,177,165],narrow:[5,17,0,125,3],plus:[26,0,0,126,6],minus:[30,0,0,127,0]}
];
function scanClass(table,{channelMHz:freq,channelMode:mode}) {
  // Use the resolved channel's frequency and chan2mode result. The
  // parsed frequency, channel byte and cached PHY mode are separate.
  if (table==null || freq==null || !mode || mode>32 || [13,14,18,28,29].includes(mode)) return null;
  const i=classTables.indexOf(table);
  const width25=[2,3,8,23].includes(mode);
  const plus=secondaryAbove.includes(mode);
  const minus=secondaryBelow.includes(mode);
  if (freq>=2400 && freq<=2500) {
    if (freq===2484) return width25?[0,0,31,82,0][i]:0;
    const primary=(freq-2407)/5;
    const last=table==='US'?11:13;
    if (!Number.isInteger(primary) || primary<1 || primary>last) return 0;
    if (width25) return [12,4,30,81,7][i];
    if (plus && primary<=last-4) return [32,11,0,83,8][i];
    if (minus && primary>=5) return [33,12,0,84,9][i];
    return 0;
  }
  if (freq<4900 || freq>5900) return null;
  const primary=(freq-5000)/5;
  const group=groups5.find(g=>primary>=g.first && primary<=g.last[i]);
  if (!group || (primary-group.first)%4 || width25) return 0;
  if (plus) return (primary-group.first)%8===0 && primary+4<=group.last[i]?group.plus[i]:0;
  if (minus) return (primary-group.first)%8===4?group.minus[i]:0;
  if (mode===20 || mode===31) {
    if (group.first===100 && primary>128) return 0;
    if (group.first===149 && table!=='global') return 0;
    return 129;
  }
  if ([19,21,30,32].includes(mode)) {
    if (group.first===100 && primary>[144,128,128,144,0][i]) return 0;
    if (group.first===149 && primary>[161,0,0,177,161][i]) return 0;
    return mode===21 || mode===32?130:128;
  }
  return group.narrow[i];
}

function scanPhy(mode) {
  if (mode==null) return null;
  if (mode===0 || mode>32) return 0;
  if (mode<=6) return mode===2?2:mode===4?1:4;
  return mode<=14?7:mode<=21?9:14;
}

function scanInfo(d) {
  // The writer always asserts bits 0..2 and clears 3, 8..10 and 16..31.
  let known=0xffff070f, set=7;
  const bit=(n,value)=>{
    if (value==null) return;
    known|=1<<n;
    if (value) set|=1<<n;
  };
  if (d.capabilities!=null) {
    bit(4,d.capabilities & 0x0100);
    bit(5,d.capabilities & 0x0200);
    bit(6,d.capabilities & 0x0800);
    bit(7,d.capabilities & 0x1000);
  }
  bit(11,d.ht);
  bit(12,d.vht);
  bit(13,d.extendedBit70);
  bit(14,d.he);
  // Bit 15 needs both HE elements and a clear Operation parameter bit.
  if (d.he===false || d.heOperationBit16==='absent' || d.heOperationBit16===true) bit(15,false);
  else if (d.he && d.heOperationBit16===false) bit(15,true);
  return {known:known>>>0,set};
}

function matchesInfo({known,set},current) {
  if (current==null) return null;
  if ((current^set)&known) return false;
  return known===0xffffffff?true:null;
}

// Scan entries always start with these two subelements in this order.
// The shared preference starts at zero and the iterator never changes it.
const wide={id:6,length:3};
const preference={id:3,length:1,preference:0};
const scanLength=13+2+wide.length+2+preference.length;
const compare=(a,b)=>a==null || b==null?null:a===b;

// Ordinary resolved channel flags only. Width is independent of the PHY
// byte and of the 25 used by the regulatory lookup for some 2.4 GHz modes.
function widthCode(mode) {
  if ([1,2,3,4,5,6,7,8,15,22,23].includes(mode)) return 0;
  if (secondaryAbove.includes(mode) || secondaryBelow.includes(mode)) return 1;
  if (mode===19 || mode===30) return 2;
  if (mode===20 || mode===31) return 3;
  if (mode===21 || mode===32) return 4;
  return null;
}

function scanBandwidth(d) {
  const width=widthCode(d?.channelMode);
  if (width==null) return {...wide,width,center1:null,center2:null};
  // Only the VHT160 flag combination moves the full center to slot one.
  if (d.channelMode===20) return {...wide,width,center1:d.center2 ?? null,center2:0};
  return {...wide,width,center1:d.center1 ?? null,center2:d.center2 ?? null};
}

const bondedRanges5=[[36,64],[100,144],[149,177]];
const primaryRange5=channel=>bondedRanges5.find(([low,high])=>
  channel>=low && channel<=high && (channel-low)%4===0);

// The replay supplies the resolved mode. Without it, the air reader
// checks either 40 MHz direction and either 160 MHz center arrangement.
// Never fill missing values in the prediction.
function scanCentersMatch(primary,{width,center1,center2},mode=null) {
  const band=primaryRange5(primary);
  if (width==null || width>4 || (!band && !(primary>=1 && primary<=14))) return null;
  const midpoint=count=>{
    const [start,end]=band;
    const low=primary-(primary-start)%(4*count);
    return low+4*(count-1)<=end?low+2*(count-1):null;
  };
  let first=primary,second=0;
  if (width===1) {
    const above=mode===null?center1>primary:secondaryAbove.includes(mode);
    first=primary+(above?2:-2);
    if (band ? first!==midpoint(2) : first<3 || first>11) return false;
  }
  if (width>=2) {
    if (!band) return false;
    first=midpoint(4);
    if (width===3) {
      const full=midpoint(8);
      if (full==null) return false;
      if (mode===null ? center2===0 : mode===20) first=full;
      else second=full;
    }
  }
  if (center1!=null && center1!==first) return false;
  if (width===4) {
    // The second 80 MHz segment is a separate choice. The reviewed
    // 5 GHz list excludes centers within 80 MHz of the first one.
    if (center2!=null && (![42,58,106,122,138,155].includes(center2) ||
        Math.abs(first-center2)<=16)) return false;
  } else if (center2!=null && center2!==second) return false;
  return center1==null || center2==null?null:true;
}

function checkBandwidth({channel,operatingClass},d,table,bandwidth) {
  const band=primaryRange5(channel);
  let mhz=null;
  if (band) mhz=5000+5*channel;
  else if (channel===14) mhz=2484;
  else if (channel>=1 && channel<=13) mhz=2407+5*channel;
  const checks={primaryFrequency:compare(mhz,d.channelMHz),centers:null,operatingClass:null};
  const {width,center1}=bandwidth;
  if (mhz==null || width==null) return checks;
  checks.centers=scanCentersMatch(channel,bandwidth,d.channelMode);
  if (!operatingClass || (width===1 && center1==null)) return checks;
  // Reuse the regulatory lookup with the reported primary and width.
  // The representative modes select the matching width and behavior.
  if (width===1 && Math.abs(center1-channel)!==2) checks.operatingClass=false;
  else {
    const channelMode=[band?7:8,center1>channel?9:10,19,20,21][width];
    checks.operatingClass=compare(operatingClass,scanClass(table,{channelMHz:mhz,channelMode}));
  }
  return checks;
}

function reportEntry(row,layout) {
  const d=row.description;
  const bandwidth=scanBandwidth(d);
  const entry={origin:row.origin ?? null,channel:row.channel ?? null,
    operatingClass:row.countryPresent===false?0:row.classResult ?? null,
    length:layout.entryBytes==null?null:layout.entryBytes-2,
    subelements:[bandwidth,{...preference},...layout.reports]};
  if (!d) return entry;
  const table=classTable(d);
  if (row.countryPresent===true) entry.operatingClass=scanClass(table,d);
  const phy=scanPhy(d.phyMode);
  const bssidInfo=scanInfo(d);
  const matchesCurrent={
    channel:compare(entry.channel,row.currentChannel),
    operatingClass:compare(entry.operatingClass,row.currentClass),
    phy:compare(phy,row.currentPhy),
    bssidInfo:matchesInfo(bssidInfo,row.currentInfo),
    width:compare(widths[bandwidth.width],row.currentWidth),
    center1:compare(bandwidth.center1,row.currentCenter1),
    center2:compare(bandwidth.center2,row.currentCenter2)
  };
  const channelChecks=checkBandwidth(entry,d,table,bandwidth);
  return {...entry,classTable:table,phy,bssidInfo,channelChecks,matchesCurrent};
}

// One other AP's infrastructure BSSID on one radio. Indices denote
// distinct visible names, even when their lengths coincide.
function validScanHistory(row) {
  if (!Array.isArray(row?.nameLengths) || !Array.isArray(row.events) || row.origin!=='other_ap')
    return false;
  const slot=x=>byte(x) && x<row.nameLengths.length;
  const name=x=>x==='hidden' || slot(x);
  const comparison=x=>x==='other' || slot(x);
  const linked=x=>x==='beacon_linked' || x==='probe_linked';
  if (!fields(row,{origin:x=>x==='other_ap',ageExempt:flag,...currentPeer,
    currentName:comparison,filterName:comparison,
    nameLengths:x=>x.length<=16 && x.every(n=>nameBytes(n) && n>0),
    events:x=>x.length<=16})) return false;
  return row.events.every(e=>{
    if (['absent','gap','rejected','allocation_failed'].includes(e)) return true;
    if (e?.event==='removed') return name(e.name) && fields(e,{event:x=>x==='removed',name});
    if (e?.event==='flush') return fields(e,{event:x=>x==='flush',sameRadio:flag,
      outcome:x=>['all','no_match','stopped'].includes(x)});
    if (e?.event==='age_pass') return fields(e,{event:x=>x==='age_pass',...ageLimits,ageExempt:flag});
    return linked(e?.event) && fields(e,{event:linked,name,
      atMs:uint32,channel:positiveByte,...scanFields,
      frequency:x=>word(x) && x>0,
      channelInfo:flag,rssi:x=>Number.isInteger(x) && x>=-128 && x<=127}) &&
      validScanFields(e);
  });
}

// The late weak-beacon correction writes the scalar frequency only.
// The reply uses the separately resolved channel object.
function storedFrequency(frame,old) {
  const next=frame.frequency ?? null;
  if (!old || frame.event!=='beacon_linked' || frame.channelInfo===true ||
      (frame.rssi!=null && frame.rssi>=-80) || old.frequency===next) return next;
  if (frame.channelInfo===false && frame.rssi!=null) return old.frequency;
  return null;
}

function ageScanRow(ageMs,limitMs,exempt) {
  if (exempt===true) return 'exempt';
  // The unsigned age cannot be below a confirmed zero threshold.
  if (limitMs===0 && exempt===false) return 'aged_out';
  if (ageMs==null || limitMs==null) return 'unknown';
  if (ageMs<limitMs) return 'retained';
  return exempt===false?'aged_out':'unknown';
}

// Ordered operations on the radio's database, independent of scan events.
// A full flush can establish an empty baseline even after a gap.
function cachePass(cache,step) {
  if (step.event==='flush') {
    if (step.sameRadio===false) return {cache,result:'other_radio'};
    if (step.outcome==='stopped' || step.outcome==='no_match') return {cache,result:step.outcome};
    if (step.sameRadio && step.outcome==='all') return {cache:[],result:'flushed'};
    // An uncertain deletion can only affect a nonempty cache.
    return {cache:cache?.length===0?cache:null,result:'unknown'};
  }
  if (!cache) return {cache:null,result:'unknown'};
  if (!cache.length) return {cache,result:'empty'};
  const kept=[];
  for (const record of cache) {
    const age=ageScanRow(elapsed(step.nowMs,record.atMs),step.limitMs,step.ageExempt);
    if (age==='unknown') return {cache:null,result:'unknown'};
    if (age!=='aged_out') kept.push(record);
  }
  return {cache:kept,result:kept.length===cache.length?'retained':'aged_out'};
}

function scanHistory(row,index,aging) {
  // A confirmed absence starts a complete interval. A gap can hide
  // additional names for this BSSID, even after another successful link.
  const passes=[];
  const result=(state,records,rows)=>({
    summary:{row:index,state,records,...(passes.length?{passes}:{})},rows
  });
  let cache=null;
  for (const [position,frame] of row.events.entries()) {
    if (frame==='absent') { cache=[]; continue; }
    if (frame==='gap') { cache=null; continue; }
    for (const record of cache ?? []) record.change='retained';
    if (frame.event==='flush' || frame.event==='age_pass') {
      const pass=cachePass(cache,frame);
      passes.push({position,event:frame.event,result:pass.result,
        removed:cache && pass.cache?cache.length-pass.cache.length:null});
      cache=pass.cache;
      continue;
    }
    if (!cache) continue;
    if (frame==='rejected' || frame==='allocation_failed') continue;
    if (frame.event==='removed') {
      const i=cache.findIndex(r=>r.name===frame.name);
      if (i<0) cache=null;
      else cache.splice(i,1);
      continue;
    }
    if (frame.name==null) { cache=null; continue; }
    const hidden=frame.name==='hidden';
    const slot=cache.findIndex(r=>hidden || r.name==='hidden' || r.name===frame.name);
    const old=cache[slot];
    const record={
      change:old?'replaced':'added',name:hidden && old?old.name:frame.name,
      inheritedName:hidden && !!old && old.name!=='hidden',
      atMs:frame.atMs,nameAtMs:hidden?old?.nameAtMs:frame.atMs,
      frequency:storedFrequency(frame,old),channel:frame.channel ?? null,
      countryPresent:frame.countryPresent,classResult:frame.classResult,description:frame.description
    };
    if (old) cache[slot]=record;
    else cache.push(record);
  }
  if (!cache) return result('unknown',null,[{}]);
  const rows=[];
  const records=cache.map(r=>{
    const ageMs=elapsed(aging?.nowMs,r.atMs);
    const status=ageScanRow(ageMs,aging?.limitMs,row.ageExempt);
    const hidden=r.name==='hidden';
    if (status!=='aged_out') rows.push({
      origin:'other_ap',nameBytes:hidden?0:row.nameLengths[r.name],
      sameName:row.filterName==null?null:r.name===row.filterName,
      channel:r.channel,countryPresent:r.countryPresent,classResult:r.classResult,
      description:r.description,currentChannel:row.currentChannel,currentClass:row.currentClass,
      currentPhy:row.currentPhy,currentInfo:row.currentInfo,
      currentWidth:row.currentWidth,currentCenter1:row.currentCenter1,currentCenter2:row.currentCenter2,
      uncertain:status==='unknown'
    });
    return {change:r.change,name:r.name,inheritedName:r.inheritedName,
      frequency:r.frequency,channel:r.channel,ageMs,nameAgeMs:elapsed(aging?.nowMs,r.nameAtMs),
      aging:status,matchesCurrentName:hidden || row.currentName==null?null:r.name===row.currentName,
      matchesCurrentChannel:r.channel==null || row.currentChannel==null?null:r.channel===row.currentChannel};
  });
  const state=!records.length?'absent':!rows.length?'aged_out':
    rows.some(r=>r.uncertain)?'unknown':'present';
  return result(state,records,rows);
}

function validScan(scan) {
  if (scan==='unavailable') return true;
  if (!Array.isArray(scan) || scan.length>128) return false;
  // Count the maximum expansion before aging. A hidden name can
  // occupy a row of its own only when no visible name matched.
  let bound=0;
  for (const row of scan) {
    if (validScanRow(row)) bound++;
    else if (validScanHistory(row)) bound+=Math.max(1,row.nameLengths.length);
    else return false;
  }
  return bound<=128;
}

// One earlier opportunity to hear a peer. The serving radio's cache is a
// separate observation, even if this attempt reached the link step.
const includesPeer=x=>['includes','excludes'].includes(x);
const coverageSources={
  home:{sameChannel:flag},
  startup_acs:{acsBusy:flag,reused:flag},
  background_acs:{controlBits:x=>byte(x) && x<=7,stations:flag,acsBusy:flag,reused:flag},
  acs_report:{acsBusy:flag},
  cbs:{acsBusy:flag,resolved:flag,radar:flag},
  beacon_measurement:{recent:flag,mode:x=>[0,1,2].includes(x)}
};

function validCoverage(c) {
  if (typeof c?.source!=='string' || !Object.hasOwn(coverageSources,c.source)) return false;
  const scan=c.source==='home'?{}:{
    triggered:flag,prepared:x=>includesPeer(x) || x==='empty',
    custom:x=>includesPeer(x) || x==='none',allowed:flag,
    interfaces:x=>Array.isArray(x) && x.length>0 && x.length<=16 &&
      x.every(v=>fields(v,{state:byte,substate:byte})),
    apCac:flag,submitted:flag,completed:flag,homeEvent:flag,backOnChannel:flag,visited:flag,
    callbackReason:x=>['success','cancelled','internal_failure','timed_out'].includes(x)
  };
  return fields(c,{source:x=>x===c.source,sameRadio:flag,...coverageSources[c.source],...scan,
    frame:x=>['beacon','probe','none'].includes(x),linked:flag});
}

// Ordinary scan serialization checks all virtual interfaces on the radio.
// The driver's separate "is up" predicate also accepts (4,14).
function interfaceAllowsScan({state,substate}) {
  if (state==null || (state===3 && substate==null)) return null;
  return state===0 || state===5 || (state===3 && substate===19);
}

function scanCoverage(c) {
  // Matched observations can be available even with gaps in the start
  // path. A local failure callback can precede target submission. None
  // of these establishes dwell, reception or the order of cache work.
  const out={source:c.source,stage:'unknown',eligible:null,completed:c.completed ?? null,
    visited:null,frame:null,linked:null};
  if (Object.hasOwn(c,'callbackReason')) out.callbackReason=c.callbackReason;
  if (Object.hasOwn(c,'homeEvent') || Object.hasOwn(c,'backOnChannel')) {
    out.homeEvent=c.homeEvent ?? null;
    out.backOnChannel=c.backOnChannel ?? null;
  }
  const blocked=stage=>({...out,stage,eligible:false});
  if (c.sameRadio==null) return out;
  if (!c.sameRadio) return blocked('other_radio');
  if (c.source==='home') {
    if (c.sameChannel==null) return out;
    if (!c.sameChannel) return blocked('off_channel');
    out.eligible=true;
  } else {
    if (c.triggered==null) return out;
    if (!c.triggered) return blocked('not_triggered');
    if (c.source==='background_acs') {
      if (c.controlBits==null) return out;
      // The station walk precedes dispatch, including mixed bit sets.
      if (c.controlBits & 3) {
        if (c.stations==null) return out;
        return c.stations?blocked('stations_present'):{...out,stage:'other_control'};
      }
      if (!(c.controlBits & 4)) return blocked('no_control');
    }
    if (c.source==='beacon_measurement') {
      if (c.recent==null) return out;
      if (c.recent) return blocked('recent_measurement');
      if (c.mode==null) return out;
      if (c.mode===2) return blocked('table_mode');
    } else {
      if (c.acsBusy==null) return out;
      if (c.acsBusy) return blocked('acs_busy');
      if (c.source==='startup_acs' || c.source==='background_acs') {
        if (c.reused==null) return out;
        if (c.reused) return blocked('channel_reused');
      }
      if (c.source==='cbs') {
        if (c.resolved==null) return out;
        if (!c.resolved) return blocked('unresolved');
        if (c.radar==null) return out;
        if (c.radar) return blocked('radar');
      }
    }
    // A custom list replaces the prepared list. It cannot revive an
    // attempt that stopped before reaching the common scanner.
    if (c.source!=='beacon_measurement') {
      if (!c.prepared) return out;
      if (c.prepared==='empty') return blocked('no_channels');
    }
    if (!c.custom) return out;
    // The measurement path can use the common radio list if no custom
    // list was installed. It has no AP-side single-channel prerequisite.
    const list=c.custom==='none'?c.prepared:c.custom;
    if (!list) return out;
    if (list==='empty') return blocked('no_channels');
    if (list==='excludes') return blocked('outside_list');
    if (c.allowed==null) return out;
    if (!c.allowed) return blocked('filtered');
    const checks=c.interfaces?.map(interfaceAllowsScan);
    if (checks?.includes(false)) return blocked('interface_state');
    if (c.apCac===true) return blocked('cac_running');
    if (!checks || checks.includes(null) || c.apCac==null) return out;
    out.eligible=true;
    if (c.submitted==null) return out;
    if (!c.submitted) return {...out,stage:'not_submitted'};
    if (c.visited==null) return out;
    out.visited=c.visited;
    if (!c.visited) return {...out,stage:'not_visited'};
  }
  if (!c.frame) return out;
  out.frame=c.frame;
  if (c.frame==='none') return {...out,stage:'not_received'};
  if (c.linked==null) return out;
  out.linked=c.linked;
  return {...out,stage:c.linked?'linked':'not_linked'};
}

// Only length and type of complete element 38 bodies inside a Neighbor
// Request. Validate even the elements the second parser will skip.
function validMeasurements(m) {
  return fields(m,{
    elements:x=>Array.isArray(x) && x.length<=8 && x.every(e=>
      fields(e,{length:byte,type:byte}) && (e.length==null || e.length>=3 || e.type==null)),
    rttResponder:flag,lciEnabled:flag,lcrEnabled:flag,
    civicPresent:flag,civicLength:n=>byte(n) && n<=60
  }) && (m.civicLength==null || m.civicPresent===true);
}

// Additional bytes checked and written, including the report header.
// These two writers start with no co-located list in the LCI report.
function reportSizes(type,m) {
  if (type==null) return [null,null];
  if (type===8) return [34,34];
  if (type!==11) return [5,5];
  if (m.civicPresent==null) return [null,null];
  if (!m.civicPresent) return [11,11];
  return [72,m.civicLength==null?null:12+m.civicLength];
}

// The scan callback checks room for one row, then subtracts the actual
// emitted size. It makes no advance reservation for the serving BSS.
function measurementLayout(m={elements:[]}) {
  if (!m?.elements) return null;
  const reports=[];
  let requiredBytes=24,entryBytes=2+scanLength;
  for (const {length,type} of m.elements) {
    if (reports.length===2) break;
    if (length==null) return null;
    if (length<4) continue;
    const [check,used]=reportSizes(type,m);
    requiredBytes=requiredBytes==null || check==null?null:requiredBytes+check;
    entryBytes=entryBytes==null || used==null?null:entryBytes+used;
    reports.push({id:39,type:type ?? null,length:used==null?null:used-2});
  }
  return {reports,requiredBytes,entryBytes};
}

function servingAppend(m,reports) {
  if (!reports.length || m.rttResponder===false ||
      (m.lciEnabled===false && m.lcrEnabled===false)) return false;
  if (m.rttResponder && (m.lciEnabled || m.lcrEnabled)) return true;
  return null;
}

function validDriverPath(path) {
  return fields(path,{
    hook:x=>['normal','action_blocked','inactive','no_peer','other_bss'].includes(x),
    rrmFilter:flag,eventHandler:flag,frameAllocated:flag,
    radioMode:x=>['direct','restore','skip'].includes(x),
    servingBytes:nameBytes,requestedBytes:x=>nameBytes(x) && x>0,
    aging:x=>fields(x,ageLimits),
    measurements:validMeasurements,coverage:validCoverage,scan:validScan
  });
}

// The scan callback reads the filter's first byte.
// For ordinary nonempty names the fixture supplies length and byte equality.
function driverReply(path,trace,result) {
  if (!path.hook) return result('unknown');
  if (path.hook==='action_blocked' || path.hook==='inactive') return result(path.hook);
  const named=trace.form==='named';
  trace.parsedName=named?'requested':trace.form==='empty'?'empty':'serving';
  if (named && path.hook==='normal') {
    trace.source='service';
    return null; // The named event is consumed even if the service rejects it.
  }
  if (path.rrmFilter==null) return result('unknown');
  if (path.rrmFilter) {
    trace.source='callback';
    if (path.eventHandler==null) return result('unknown');
    return result(path.eventHandler?'wireless_event':'no_listener');
  }
  if (path.frameAllocated==null) return result('unknown');
  if (!path.frameAllocated) return result('no_frame');
  if (!path.radioMode) return result('unknown');
  const layout=measurementLayout(path.measurements);
  if (!layout) return result('unknown');
  let remaining=2472;
  if (path.measurements) trace.measurements={
    types:layout.reports.map(r=>r.type),requiredBytes:layout.requiredBytes,
    entryBytes:layout.entryBytes,remainingBytes:null,appendServing:null,servingEntry:null
  };
  // The final local writer runs after the walk, including early returns.
  // Keep its entry separate from a cached row with the same origin.
  function finishScan(stage,entries=null) {
    const append=servingAppend(path.measurements,layout.reports);
    if (trace.measurements) {
      trace.measurements.remainingBytes=remaining;
      trace.measurements.appendServing=append;
      if (append) trace.measurements.servingEntry=reportEntry({origin:'receiver'},layout);
    }
    const driver=entries?.length || append?'entries_possible':
      append===false?'token_only_possible':null;
    return result(stage,entries,driver);
  }
  // The action header and dialog token already exist. Neither skipping
  // the iterator nor failing to start it is a completed empty selection.
  if (path.radioMode==='skip') return finishScan('scan_skipped');
  trace.source='scan';
  if (path.coverage) trace.coverage=scanCoverage(path.coverage);
  const unfiltered=trace.form==='empty' && path.radioMode==='direct';
  const length=unfiltered?0:named?path.requestedBytes:path.servingBytes;
  if (length!=null) trace.nameFilter=length===0?'none':named?'requested':'serving';
  if (path.scan==='unavailable') return finishScan('scan_unavailable');
  if (!path.scan) return result('unknown');
  const entries=[],histories=[];
  const rows=path.scan.flatMap((row,index)=>{
    if (!row.events) return [row];
    const history=scanHistory(row,index,path.aging);
    histories.push(history.summary);
    return history.rows;
  });
  if (histories.length) trace.histories=histories;
  for (const row of rows) {
    if (row.nameBytes===0 || row.nameBytes===32 || length===32) continue;
    if (length>0 && row.sameName===false) continue;
    if (row.nameBytes==null || length==null) return result('unknown');
    if (length>0) {
      if (length!==row.nameBytes) continue;
      if (row.sameName==null) return result('unknown');
    }
    if (row.uncertain) return result('unknown');
    if (layout.requiredBytes==null || layout.entryBytes==null) return result('unknown');
    if (remaining<layout.requiredBytes) return finishScan('scan_limit',entries);
    entries.push(reportEntry(row,layout));
    remaining-=layout.entryBytes;
  }
  return finishScan('scan_complete',entries);
}

// One anonymous BSSID on one other device. These are completed local
// operations or independent observations. Nothing here discovers a peer.
function peerHistory(row,index) {
  if (!fields(row,{origin:x=>x==='other_ap',events:x=>Array.isArray(x) && x.length<=16,
    currentChannel:positiveByte}) || !row.origin || !row.events) return null;
  let state='unknown',iface=null,media=null,interfaceChannel=null;
  let enabled=null,sameSsid=null,channel=null;
  for (const event of row.events) {
    if (event==='gap' || event==='unlinked' || event==='device_deleted') {
      state=event==='gap'?'unknown':event;
      enabled=sameSsid=channel=null;
      if (event!=='unlinked') iface=media=interfaceChannel=null;
      continue;
    }
    if (event?.event==='interface') {
      if (!fields(event,{event:x=>x==='interface',iface:ifaceType,media:byte,channel:byte})) return null;
      // The selector reads type and media through a live pointer, but
      // the BSS channel is a copy. This write alone cannot create a binding.
      iface=event.iface ?? null;
      media=event.media ?? null;
      interfaceChannel=event.channel ?? null;
      continue;
    }
    if (event==='allocated') {
      state='unbound';
      enabled=false;
      sameSsid=channel=null;
      continue;
    }
    if (state==='unlinked' || state==='device_deleted') return null;
    if (event==='unbound') state='unbound';
    else if (event==='aged') enabled=false;
    else if (event?.event==='refresh') {
      if (!fields(event,{event:x=>x==='refresh',sameSsid:flag,lookup:x=>['match','miss'].includes(x)}))
        return null;
      enabled=true;
      sameSsid=event.sameSsid ?? null;
      // A miss on an existing BSS does not clear its pointer or channel.
      // Missing evidence of the lookup is different from a confirmed miss.
      if (event.lookup==='match') {
        state='bound';
        channel=interfaceChannel;
      } else if (event.lookup==null) {
        state='unknown';
        channel=null;
      }
    } else return null;
  }
  return {row:index,state,iface:state==='bound'?iface:null,media:state==='bound'?media:null,
    sameSsid,enabled,channel,interfaceChannel,matchesCurrentChannel:
      channel==null || row.currentChannel==null ? null : channel===row.currentChannel};
}

function replayReply(input,build) {
  const unsupported={status:'unsupported'};
  const empty=emptyReply(build);
  if (!empty || input.length>limit) return unsupported;
  if (!input.length) return {status:'missing'};
  let plan;
  try { plan=JSON.parse(input); } catch { return unsupported; }
  if (!fields(plan,{
    request:x=>['omitted','empty','listed','unlisted'].includes(x),
    ignored:flag,stationFound:flag,receivingBssFound:flag,running:flag,
    bsses:x=>Array.isArray(x) && x.length<=64,
    driverPath:x=>xap3000.has(build) && validDriverPath(x)
  })) return unsupported;

  // Validate every row, even those beyond the five-entry limit. Preserve
  // the caller's traversal order when mixing histories with snapshots.
  const rows=[],histories=[];
  for (const [index,row] of (plan.bsses ?? []).entries()) {
    if (validBss(row)) rows.push(row);
    else {
      if (!xap3000.has(build)) return unsupported;
      const history=peerHistory(row,index);
      if (!history) return unsupported;
      histories.push(history);
      if (history.state==='unlinked' || history.state==='device_deleted') continue;
      rows.push({...history,origin:'other_ap',iface:history.state==='unbound'?'unbound':history.iface});
    }
  }
  const named=plan.request==='listed' || plan.request==='unlisted';
  if (!named && plan.driverPath?.requestedBytes!=null) return unsupported;
  const trace=plan.driverPath?{form:named?'named':plan.request ?? null,
    source:null,parsedName:null,nameFilter:null}:null;
  const result=(stage,entries=null,driver=null)=>({
    status:'simulated',stage,entries,driver,observedReply:null,usablePeer:null,
    ...(trace?{driverPath:trace}:{}),
    ...(histories.length && (!trace || trace.source==='service')?{histories}:{})
  });
  if (plan.request==null) return result('unknown');
  if (trace) {
    const handled=driverReply(plan.driverPath,trace,result);
    if (handled) return handled;
  } else if (!named) return result('outside_common_path');
  for (const [key,pass,stop] of [['ignored',false,'ignored'],['stationFound',true,'no_station'],
    ['receivingBssFound',true,'no_receiving_bss'],['running',true,'stopped']]) {
    if (plan[key]==null) return result('unknown');
    if (plan[key]!==pass) return result(stop);
  }
  if (plan.request==='unlisted') return result('unlisted');
  if (!plan.bsses) return result('unknown');

  // Membership of the requested name was checked above. The reference for
  // BOTH comparisons below is the receiving BSS, even for another listed name.
  const entries=[];
  for (const row of rows) {
    if (row.iface==='unbound' || row.iface===2 || row.origin==='receiver' || row.sameSsid===false)
      continue;
    // An uncertain earlier row can change which later rows fit.
    if (row.iface==null || row.origin==null || row.sameSsid==null) return result('unknown');
    // The inventory refresh can clear the enabled marker in place. Report
    // it for comparison, but the iterator and selector do not test it.
    entries.push({sameAp:row.origin==='same_ap',enabledMarker:row.enabled ?? null,
      operatingClass:operatingClass(row.channel),phy:phy(row.media)});
    if (entries.length===5) break;
  }
  return result('driver',entries,entries.length ? 'entries_possible' : empty);
}

module.exports={replayReply,limit,emptyReply,scanCentersMatch};
