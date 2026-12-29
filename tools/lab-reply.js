// SPDX-License-Identifier: GPL-3.0-only
// Host-only replay of the wired XAP Neighbor Report event. Input describes
// synthetic comparisons in AP table order, never identities, frames or TLVs.
'use strict';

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

// These are the builder's byte mappings, not a regulatory/channel validator.
function operatingClass(channel) {
  if (channel==null) return null;
  if (channel>=1 && channel<=13) return 81;
  if (channel===14) return 82;
  if (channel===16) return 112;
  if (channel>=36 && channel<=48) return 115;
  if ([52,56,60,64].includes(channel)) return 118;
  if (channel>=100 && channel<=140 && channel%4===0) return 121;
  if (channel>=149 && channel<=169) return 125;
  return 255;
}
function phy(media) {
  if (media==null) return null;
  return ({0:2,1:4,2:4,3:7,4:7,5:9,24:11})[media] ?? 0;
}

const flag=x=>typeof x==='boolean';
const byte=x=>Number.isInteger(x) && x>=0 && x<=255;
function fields(obj,schema) {
  return obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k=>Object.hasOwn(schema,k) && (obj[k]===null || schema[k](obj[k])));
}
function validBss(row) {
  return fields(row,{
    iface:x=>[0,1,2,'unbound'].includes(x),
    origin:x=>['receiver','same_ap','other_ap'].includes(x),
    sameSsid:flag,enabled:flag,channel:byte,media:byte
  });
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
    bsses:x=>Array.isArray(x) && x.length<=64 && x.every(validBss)
  })) return unsupported;

  const result=(stage,entries=null,driver=null)=>({
    status:'simulated',stage,entries,driver,observedReply:null,usablePeer:null
  });
  if (plan.request==null) return result('unknown');
  if (plan.request==='omitted' || plan.request==='empty') return result('outside_common_path');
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
  for (const row of plan.bsses) {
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

module.exports={replayReply,limit,emptyReply};
