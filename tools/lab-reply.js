// SPDX-License-Identifier: GPL-3.0-only
// Host-only replay of the wired XAP Neighbor Report event. Input describes
// synthetic comparisons in AP table order, never identities, frames or TLVs.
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
const peerBuilds=new Set(['xap3000gi-v1-20211209','xap3000gi-v2-20230209']);
const ifaceType=x=>[0,1,2].includes(x);

function phy(media) {
  if (media==null) return null;
  return ({0:2,1:4,2:4,3:7,4:7,5:9,24:11})[media] ?? 0;
}

function validBss(row) {
  return fields(row,{
    iface:x=>ifaceType(x) || x==='unbound',
    origin:x=>['receiver','same_ap','other_ap'].includes(x),
    sameSsid:flag,enabled:flag,channel:byte,media:byte
  });
}

// One anonymous BSSID on one other device. These are completed local
// operations or independent observations. Nothing here discovers a peer.
function peerHistory(row,index) {
  if (!fields(row,{origin:x=>x==='other_ap',events:x=>Array.isArray(x) && x.length<=16,
    currentChannel:x=>byte(x) && x>0}) || !row.origin || !row.events) return null;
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
    bsses:x=>Array.isArray(x) && x.length<=64
  })) return unsupported;

  // Validate every row, even those beyond the five-entry limit. Preserve
  // the caller's traversal order when mixing histories with snapshots.
  const rows=[],histories=[];
  for (const [index,row] of (plan.bsses ?? []).entries()) {
    if (validBss(row)) rows.push(row);
    else {
      if (!peerBuilds.has(build)) return unsupported;
      const history=peerHistory(row,index);
      if (!history) return unsupported;
      histories.push(history);
      if (history.state==='unlinked' || history.state==='device_deleted') continue;
      rows.push({...history,origin:'other_ap',iface:history.state==='unbound'?'unbound':history.iface});
    }
  }
  const result=(stage,entries=null,driver=null)=>({
    status:'simulated',stage,entries,driver,observedReply:null,usablePeer:null,
    ...(histories.length?{histories}:{})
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

module.exports={replayReply,limit,emptyReply};
