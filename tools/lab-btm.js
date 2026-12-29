// SPDX-License-Identifier: GPL-3.0-only
// One anonymous R5010 selection and one wired AP steering context. Local
// callbacks are supplied by the fixture. Nothing here emits or reads frames.
'use strict';
const {byte,flag,fields,operatingClass}=require('./lab-xap');

const limit=4096;
const paths=new Map([
  ['xap3000gi-v1-20211209','ac_first_three'],
  ['xap3000gi-v2-20230209','ac_first_three']
]);
const btmPath=build=>paths.get(build) ?? null;

function validEvent(e) {
  if (typeof e==='string') return ['submitted','failed','timeout','finish','gap'].includes(e);
  return fields(e,{
    source:x=>['current','other_station','other_bss','unassociated'].includes(x),
    handlerReady:flag,status:x=>byte(x) && x<=8
  });
}

function replayBtm(input,build) {
  const bad={status:'unsupported'};
  if (!btmPath(build) || input.length>limit) return bad;
  if (!input.length) return {status:'missing'};
  let p;
  try { p=JSON.parse(input); } catch { return bad; }
  if (!fields(p,{
    localAp:flag,radio:x=>byte(x) && x>0,maxRadios:x=>byte(x) && x>0,
    channels:x=>Array.isArray(x) && x.length<=6 && x.every(byte),
    stationFound:flag,stationMask:x=>byte(x) && x<=7,vEnabled:flag,servingBss:flag,
    context:x=>['fresh_ac','other','overlap'].includes(x),
    events:x=>Array.isArray(x) && x.length<=16 && x.every(validEvent)
  })) return bad;

  const result=stage=>({status:'simulated',stage,projectedRequest:null,submissions:stage==='unknown'?null:0,
    responseMarker:null,finishWouldMarkSuccess:null,observedRequest:null,matchedResponse:null,
    targetReassociation:null,serviceContinuity:null});
  if (!p.channels) return result('unknown');
  if (!p.channels.length) return result('no_selection');
  if (p.localAp==null) return result('unknown');
  if (!p.localAp) return result('other_ap');
  if (p.radio==null || p.maxRadios==null) return result('unknown');
  if (p.radio>p.maxRadios) return result('radio_out_of_range');
  if (p.stationFound==null) return result('unknown');
  if (!p.stationFound) return result('no_station');
  // The callback appends to the current list. Do not assume a delayed
  // selection starts an empty transaction or that the AP detects reuse.
  if (!p.context || p.context==='overlap') return result('unknown');
  if (p.context!=='fresh_ac') return result('outside_ac_path');
  if (p.stationMask==null) return result('unknown');
  if (!(p.stationMask&2)) return result('no_stored_btm');
  if (p.vEnabled==null) return result('unknown');
  if (!p.vEnabled) return result('v_disabled');
  if (p.servingBss==null) return result('unknown');
  if (!p.servingBss) return result('no_serving_bss');

  const out=result('builder');
  out.projectedRequest={mode:3,disassociationTimer:0,validityInterval:255,
    candidates:p.channels.slice(0,3).map((c,i)=>({operatingClass:operatingClass(c),preference:255-i}))};
  out.responseMarker='unset';
  for (const e of p.events ?? []) {
    if (e==='gap') return result('unknown');
    if (out.stage==='builder' || out.stage==='retry_branch') {
      // The local wrapper can return success even if the driver did not send.
      if (e==='failed') out.stage='handoff_failed';
      else if (e==='submitted') { out.submissions++; out.stage='waiting'; }
      else return bad;
    } else if (out.stage!=='waiting') return bad;
    else if (e==='timeout') {
      // Only an explicit callback in the same BTM stage reaches this test.
      // Neither a refusal nor an acceptance is a guard on this branch.
      out.stage=out.submissions<=2 ? 'retry_branch' : 'later_policy';
    } else if (e==='finish') {
      out.finishWouldMarkSuccess=out.responseMarker===null ? null : out.responseMarker==='accepted';
      out.stage='finish_check';
    } else if (typeof e==='object') {
      if (e.handlerReady===false || (e.source!=null && e.source!=='current')) continue;
      // This is the AP's mutable marker, never a token-matched air outcome.
      out.responseMarker=e.handlerReady==null || !e.source || e.status==null ? null :
        e.status===0 ? 'accepted' : 'refused';
    } else return bad;
  }
  return out;
}

module.exports={btmPath,replayBtm,limit};
