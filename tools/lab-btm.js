// SPDX-License-Identifier: GPL-3.0-only
// One anonymous R5010 selection and one wired AP steering context. Local
// callbacks are supplied by the fixture. Nothing here emits or reads frames.
'use strict';
const {byte,flag,fields,operatingClass}=require('./lab-xap');

const limit=4096;
// Exact firmware traces only. A setup setter or a related build is not
// evidence for selection, response handling or a timeout lookup failure.
const ac={path:'ac_first_three',refusal:'pending_can_retry'};
const ac1800={...ac,timeoutLookupTraced:true};
const ap1200={path:'radio_countdown',refusal:'wnm_default_return'};
const profiles=new Map([
  ['ap1200gi-v3-20200812',ap1200],
  ['xap1800gi-v1-20211202',ac1800],
  ['xap1807gc-v1-20211202',ac1800],
  ['xap3000gi-v1-20211209',ac],
  ['xap3000gi-v2-20230209',ac]
]);
const btmPath=build=>profiles.get(build)?.path ?? null;
const btmRefusal=build=>profiles.get(build)?.refusal ?? null;
const timeoutMiss=e=>e==='timeout_no_state' || e==='timeout_no_work';
const rowFields={
  localAp:flag,radio:x=>byte(x) && x>0,maxRadios:x=>byte(x) && x>0,
  channels:x=>Array.isArray(x) && x.length<=6 && x.every(byte),
  context:x=>['fresh_ac','other','overlap'].includes(x)
};

// Both AP1200GI radios use these comparisons on the selected channel byte.
// An unmapped field stays zero. This is not a regulatory check.
function ap1200Candidate(channel) {
  const operatingClass=channel<15 ? 81 : channel>=36 && channel<=48 ? 115 :
    channel>=149 && channel<=165 ? 125 : 0;
  const phy=channel<15 ? 7 : channel>=36 && channel<=165 ? 9 : 0;
  return {operatingClass,phy,preference:128};
}

function ap1200Event(e) {
  if (typeof e==='string') return ['submitted','buffer_failed','pass','held','gap'].includes(e);
  if (e?.event==='action8') return fields(e,{event:x=>x==='action8',status:x=>byte(x) && x<=8});
  return e?.event==='policy' && fields(e,{event:x=>x==='policy',signalRemoval:flag,rateRemoval:flag});
}

// One fresh local row. The station counter belongs to the radio's periodic
// checks. It is independent of the XAP service's submission/timer sequence.
function replayAp1200(p,bad) {
  if (!fields(p,{...rowFields,rowDelivered:flag,stationReady:flag,configReady:flag,
    stationBtm:flag,vEnabled:flag,radioBtm:flag,bssInRange:flag,exclusionEnabled:flag,
    events:x=>Array.isArray(x) && x.length<=16 && x.every(ap1200Event)
  })) return bad;
  const out={status:'simulated',stage:'unknown',storedCandidates:null,projectedRequest:null,
    exclusionOnReturn:null,sender:null,countdown:null,action8:null,policyCheck:null,
    responseMarker:null,finishWouldMarkSuccess:null,observedRequest:null,matchedResponse:null,
    targetReassociation:null,serviceContinuity:null};
  const stop=stage=>({...out,stage});
  if (!p.channels) return out;
  if (!p.channels.length) return stop('no_selection');
  if (p.localAp==null) return out;
  if (!p.localAp) return stop('other_ap');
  if (p.radio==null || p.maxRadios==null) return out;
  if (p.radio>p.maxRadios) return stop('radio_out_of_range');
  if (p.radio>2 || !p.context || p.context==='overlap') return out;
  if (p.context!=='fresh_ac') return stop('outside_ac_path');
  // This predicts a separate list operation on return, including after a
  // failed delivery. It says nothing about installation or disconnection.
  out.exclusionOnReturn=p.exclusionEnabled ?? null;
  if (p.rowDelivered==null) return out;
  if (!p.rowDelivered) return stop('handoff_failed');
  if (p.stationReady==null) return out;
  if (!p.stationReady) return stop('no_station');
  out.storedCandidates=p.channels.length;
  if (p.configReady==null) return out;
  if (!p.configReady) return stop('no_config');
  const five=p.radio===2;
  const gates=[p.vEnabled,p.stationBtm,p.radioBtm];
  if (gates.includes(false)) {
    out.stage='removal_check';
    out.policyCheck='immediate';
  } else {
    if (gates.some(x=>x==null) || (five && p.bssInRange==null)) return out;
    if (five && !p.bssInRange) return stop('bss_out_of_range');
    const candidates=p.channels.slice(0,3).map(ap1200Candidate);
    out.projectedRequest={mode:2|(candidates.length&1),disassociationTimer:0,validityInterval:255,candidates};
    out.stage='builder';
  }
  for (const e of p.events ?? []) {
    if (e==='gap') return {...out,stage:'unknown',countdown:null};
    if (out.stage==='builder' && (e==='submitted' || e==='buffer_failed')) {
      // The caller writes three on return even if buffer allocation failed.
      out.sender=e;
      out.countdown=3;
      out.stage='pending';
    } else if (out.stage==='pending' && e.event==='action8') {
      // The ordinary action dispatcher returns without reading status.
      out.action8='default_return';
    } else if (out.stage==='pending' && e==='held') {
      continue;
    } else if (out.stage==='pending' && e==='pass') {
      if (out.countdown>1) out.countdown--;
      else {
        out.stage='removal_check';
        out.policyCheck='countdown';
      }
    } else if (out.stage==='removal_check' && e.event==='policy') {
      // Only the 5 GHz helper also tests the rate removal switch.
      const off=e.signalRemoval===false && (!five || e.rateRemoval===false);
      out.stage=off?'removal_disabled':'later_policy';
      out.countdown=off && out.policyCheck==='countdown' ? 0 : null;
    } else return bad;
  }
  return out;
}

function validEvent(e,profile) {
  if (timeoutMiss(e)) return profile.timeoutLookupTraced===true;
  if (typeof e==='string') return ['submitted','failed','queued','timeout','finish','association',
    'disassociation','aps_abort','cleanup','gap'].includes(e);
  if (e?.event==='timeout')
    return fields(e,{event:x=>x==='timeout',signalRemoval:flag,rateRemoval:flag});
  if (e?.event==='reset')
    return fields(e,{event:x=>x==='reset',post:x=>['disabled','ineligible','eligible'].includes(x)});
  return fields(e,{
    source:x=>['current','other_station','other_bss','unassociated'].includes(x),
    handlerReady:flag,status:x=>byte(x) && x<=8
  });
}

// Reaching the comparison is separate from completing the common reset.
// Keep the marker used for accounting even after the live byte is cleared.
function checkFinish(out,cause) {
  out.stage='finish_check';
  out.finishCause=cause;
  out.markerAtFinish=out.responseMarker;
  out.finishWouldMarkSuccess=out.responseMarker===null ? null : out.responseMarker==='accepted';
}

function reset(out,event) {
  // The old one-shot may already have run. A reset then clears state,
  // but cannot cancel that dispatch retroactively.
  if (out.timer==='queued') out.timer='removed';
  else if (out.timer==='requested') out.timer='cleared';
  out.responseMarker='unset';
  if (event==='cleanup') {
    out.stage='cleaned_up';
    return;
  }
  out.stage='finished';
  if (out.finishWouldMarkSuccess===true || ['disabled','ineligible'].includes(event.post))
    out.followUp='none';
  else if (out.finishWouldMarkSuccess===false && event.post==='eligible')
    out.followUp='post_check';
}

function replayBtm(input,build) {
  const bad={status:'unsupported'};
  const profile=profiles.get(build);
  if (!profile || input.length>limit) return bad;
  if (!input.length) return {status:'missing'};
  let p;
  try { p=JSON.parse(input); } catch { return bad; }
  if (profile===ap1200) return replayAp1200(p,bad);
  if (!fields(p,{
    ...rowFields,
    stationFound:flag,stationMask:x=>byte(x) && x<=7,vEnabled:flag,servingBss:flag,
    events:x=>Array.isArray(x) && x.length<=16 && x.every(e=>validEvent(e,profile))
  })) return bad;

  const result=stage=>({status:'simulated',stage,projectedRequest:null,submissions:stage==='unknown'?null:0,
    timer:null,responseMarker:null,finishCause:null,markerAtFinish:null,finishWouldMarkSuccess:null,
    followUp:null,observedRequest:null,matchedResponse:null,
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
      else if (e==='submitted') {
        out.submissions++;
        out.stage='waiting';
        out.timer='requested';
      } else return bad;
      continue;
    }
    if (out.stage==='finish_check' && e.event==='reset') {
      reset(out,e);
      continue;
    }
    if (out.stage==='finished' || out.stage==='cleaned_up') {
      // With no new work the handler's active-state gate drops late
      // responses. Never assign a possible next context to this one.
      if (typeof e!=='object' || e.event) return bad;
      if (out.stage==='finished' && out.followUp!=='none' && e.handlerReady!==false &&
          (e.source==null || e.source==='current')) return result('unknown');
      continue;
    }
    if (out.stage!=='waiting') return bad;
    if (e==='cleanup') reset(out,e);
    else if (e==='queued' && out.timer==='requested') out.timer='queued';
    else if (timeoutMiss(e)) {
      // The one-shot ran but the callback returned before the stage
      // switch. No current marker, finish or completed reset is known.
      out.timer='consumed';
      out.stage=e;
      out.responseMarker=null;
    } else if (e==='timeout' || e.event==='timeout') {
      // An explicit same-stage dispatch consumes the one-shot. Neither
      // the response marker nor the removal gates guard the two retries.
      out.timer='consumed';
      if (out.submissions<=2) out.stage='retry_branch';
      else if (e.signalRemoval===false && e.rateRemoval===false) checkFinish(out,'timeout');
      else out.stage='later_policy';
    } else if (['finish','association','disassociation'].includes(e)) {
      checkFinish(out,e==='finish'?null:e);
    } else if (e==='aps_abort') {
      // The separate APS abort handler admits types 7 and 9, not AC type 8.
      continue;
    } else if (typeof e==='object' && !e.event) {
      if (e.handlerReady===false || (e.source!=null && e.source!=='current')) continue;
      // This is the AP's mutable marker, never a token-matched air outcome.
      out.responseMarker=e.handlerReady==null || !e.source || e.status==null ? null :
        e.status===0 ? 'accepted' : 'refused';
    } else return bad;
  }
  return out;
}

module.exports={btmPath,btmRefusal,replayBtm,limit};
