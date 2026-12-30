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

const ap1200Gates={stationBtm:flag,vEnabled:flag,radioBtm:flag,bssInRange:flag};
function ap1200Branch(state,five) {
  const checks=[state.vEnabled,state.stationBtm,state.radioBtm];
  if (checks.includes(false)) return 'removal_check';
  if (checks.some(x=>x==null) || (five && state.bssInRange==null)) return 'unknown';
  if (five && !state.bssInRange) return 'bss_out_of_range';
  return 'builder';
}

const upTo=n=>x=>Number.isInteger(x) && x>=0 && x<=n;
const signed=x=>Number.isInteger(x) && x>=-128 && x<=127;
const rate=upTo(65535);
const triggerMask=upTo(3);
const bothBands=check=>({band24:check,band5:check});
const bandSettings={triggers:triggerMask,signalRemoval:flag,rateRemoval:flag};
const switches={kEnabled:flag,vEnabled:flag};
const radioSettings={...switches,...bandSettings};
const masks=x=>fields(x,bothBands(triggerMask));

// Successful R5010 settings paths. Empty membership (0), an omitted edit
// and an unknown input are different. The last two snapshots are independent
// of the prediction, and can also be compared without a settings history.
function validControl(c) {
  if (!fields(c,{
    path:x=>['startup','update','save_only'].includes(x),
    saved:masks,running:masks,edit:x=>fields(x,bothBands(v=>v==='omit' || triggerMask(v))),
    requested:x=>fields(x,{...switches,...bothBands(b=>fields(b,bandSettings))}),
    effective:x=>fields(x,bothBands(b=>fields(b,radioSettings)))
  })) return false;
  if (!c.path && c.saved!=null) return false;
  if (!c.path || c.path==='startup') return c.running==null && c.edit==null;
  return true;
}

function compareControl(c) {
  // A known contradiction is decisive. Agreement needs all five fields.
  const all=values=>values.includes(false)?false:values.includes(null)?null:true;
  const same=(a,b)=>a==null || b==null ? null : a===b;
  const compare=(a,b)=>all(Object.keys(radioSettings).map(key=>same(a?.[key],b?.[key])));
  const goal={kEnabled:true,vEnabled:true,triggers:0,signalRemoval:false,rateRemoval:false};
  const {kEnabled,vEnabled}=c.requested ?? {};
  const band=name=>{
    const edit=c.edit?.[name], prior=c.running?.[name];
    const savedAfter=(c.path==='startup' || edit==='omit' ? c.saved?.[name] : edit) ?? null;
    // A fresh process starts with zero masks. The setter ORs membership
    // from the merged section into a copy of the running configuration.
    let runningAfter=null;
    if (c.path==='startup') runningAfter=savedAfter;
    else if (c.path==='save_only') runningAfter=prior ?? null;
    else if (prior!=null && savedAfter!=null) runningAfter=prior|savedAfter;
    const requested={kEnabled,vEnabled,...c.requested?.[name]};
    const effective=c.effective?.[name];
    return {savedAfter,runningAfter,requestedMask:requested.triggers ?? null,
      effectiveMask:effective?.triggers ?? null,maskMatchesPrediction:same(runningAfter,requested.triggers),
      radioMatchesRequest:compare(effective,requested),radioMatchesGoal:compare(effective,goal)};
  };
  const band24=band('band24'),band5=band('band5');
  return {band24,band5,bothRadiosMatchGoal:all([band24.radioMatchesGoal,band5.radioMatchesGoal])};
}

const measureFields={
  event:x=>x==='measure',ready:flag,kickHold:upTo(7200),roamHold:upTo(1800),
  retained:flag,remaining:upTo(4),age:upTo(20),phase:byte,interval:byte,triggers:triggerMask,
  rssi:signed,threshold:signed,lowSignal:byte,required:byte,
  reference:rate,percent:byte,tx:rate,rx:rate,lowTx:upTo(3),lowRx:upTo(3),
  bssInRange:flag,kEnabled:flag,bssRrm:flag,stationRrm:flag,attempts:byte,
  room:flag,rssiUpload:flag
};
const measureSenders=['measure_submitted','measure_buffer_failed','dispatch_blocked'];

function validLocalMeasure({source,...e}) {
  const base={event:x=>x==='local_measure'};
  switch (source) {
    case 'signal':
    case 'inactivity': return fields(e,base);
    case 'receive': return fields(e,{...base,wasInactive:flag,activityEnabled:flag});
    case 'direct': return fields(e,{...base,dispatched:flag,
      record:x=>['zero','nonzero','failed'].includes(x),delivered:flag,radioStation:flag,buffer:flag});
    default: return false;
  }
}

function ap1200Event(e) {
  if (typeof e==='string') return ['submitted','buffer_failed','pass','held','gap',
    'row_copied','row_skipped','received88','received89','row_missed','no_report',
    ...measureSenders].includes(e);
  if (e?.event==='measure') return fields(e,measureFields);
  if (e?.event==='local_measure') return validLocalMeasure(e);
  if (e?.event==='action8') return fields(e,{event:x=>x==='action8',status:x=>byte(x) && x<=8});
  if (e?.event==='report') return fields(e,{event:x=>x==='report',
    fit:flag,apUpload:flag,retained:flag,...ap1200Gates});
  return e?.event==='policy' && fields(e,{event:x=>x==='policy',signalRemoval:flag,rateRemoval:flag});
}

// Both radios use the first signed signal sample. The threshold is adjusted
// and narrowed to a signed byte. The sample is floored at zero after adjustment.
function ap1200Trigger(e,five) {
  if (e.triggers==null) return null;
  const signal=e.rssi==null?null:Math.max(0,e.rssi+95);
  if (e.triggers&1) {
    if (signal==null || e.threshold==null) return null;
    if (signal<((e.threshold+95)<<24>>24)) {
      if (e.lowSignal==null || e.required==null) return null;
      if (e.lowSignal+1>=e.required) return 'signal';
    }
  }
  // The 2.4 GHz rate branch clears both streaks. On 5 GHz each direction
  // needs three consecutive low, nonzero samples in the converted rate units.
  if (!five || !(e.triggers&2)) return 'none';
  if (signal==null) return null;
  if (signal>=30) return 'none';
  const low=(sample,count)=>{
    if (sample===0 || (count!=null && count<2)) return false;
    if (sample==null || e.reference==null || e.percent==null) return null;
    if (sample>Math.floor(e.reference*e.percent/100)) return false;
    return count==null ? null : true;
  };
  const rates=[low(e.tx,e.lowTx),low(e.rx,e.lowRx)];
  return rates.includes(true)?'rate':rates.includes(null)?null:'none';
}

// One FIT worker visit, with no previously marked fresh report. Only the
// second holdoff is bypassed while a BTM countdown is nonzero.
function ap1200Decision(m,e,five) {
  if (e.ready===false) return 'not_ready';
  if (e.ready==null || e.kickHold==null) return null;
  if (e.kickHold) return 'kick_hold';
  if (!m.countdownBefore) {
    if (e.roamHold==null) return null;
    if (e.roamHold) return 'roam_hold';
  }
  if (e.phase==null || e.interval==null) return null;
  if (((e.phase+1)&255)<e.interval) return 'interval';
  const trigger=ap1200Trigger(e,five);
  if (trigger==='none') {
    m.trigger=trigger;
    return 'no_trigger';
  }
  if (e.age!=null && e.age+1<20) return 'spacing';
  if (e.age==null || !trigger) return null;
  m.trigger=trigger;
  if (e.bssInRange==null) return null;
  if (!e.bssInRange) return 'bss_out_of_range';
  const station=e.stationRrm || (e.attempts!=null && e.attempts<2);
  if (e.kEnabled===false || e.bssRrm===false || (e.stationRrm===false && e.attempts>=2)) {
    return e.rssiUpload?'report_only':'gated';
  }
  if (!station || !e.kEnabled || !e.bssRrm || e.room==null) return null;
  return e.room?'queued':'queue_full';
}

function ap1200Pass(out) {
  if (out.countdown>1) out.countdown--;
  else {
    out.stage='removal_check';
    out.policyCheck='countdown';
  }
}

function ap1200Wait(m) {
  if (m?.remaining>0 && --m.remaining===0) {
    m.collection='due';
    // A due row need not be visited by the collector.
    m.retainedBeforeCollection=m.retained;
    if (m.retained) m.retained=null;
  }
}

function ap1200Measure(out,e,five) {
  const m={countdownBefore:out.countdown,trigger:null,decision:null,sender:null,
    remaining:e.remaining ?? null,retained:e.retained ?? null,
    collection:null,received88:null,received89:null};
  out.measurement=m;
  m.decision=ap1200Decision(m,e,five);
  if (['not_ready','kick_hold','roam_hold','bss_out_of_range'].includes(m.decision)) return;
  if (m.decision==='queued') m.remaining=4;
  if (m.decision==='report_only') m.remaining=1;
  // Scheduling precedes the old BTM test. Even a failed later dispatch
  // cannot turn this into a BTM pass. The same visit consumes one count.
  // A closed gate rules out this request even when we cannot determine
  // whether RSSI collection replaced the old counter.
  const missingFallback=m.decision==='gated' && e.rssiUpload==null;
  if (m.decision && !missingFallback && m.remaining!=null) {
    if (m.remaining) return ap1200Wait(m);
    if (!out.countdown || m.retained===false) return;
    if (m.retained) return ap1200Pass(out);
  }
  out.stage='unknown';
  out.countdown=null;
  m.remaining=null;
  if (m.retained) m.retained=null;
}

// One independent local path check in wired FIT mode. Neither the periodic
// queue nor a BTM response supplies an event or the local service's record.
function ap1200LocalMeasure(e,five) {
  const result={source:e.source,producer:null,dispatched:null,eligible:null,stateWritten:null,
    sender:null,observedRequest:null,matchedReport:null};
  if (e.source==='signal' || e.source==='inactivity')
    return {...result,producer:'fit_skipped',eligible:false};
  if (e.source==='receive') {
    if (five) return result; // No corresponding receive call established.
    if (e.wasInactive===false) result.producer='unchanged';
    else if (e.wasInactive) {
      if (e.activityEnabled===false) result.producer='disabled';
      else if (e.activityEnabled) result.producer='active_only';
    }
    // Even a delivered active transition returns before the request test.
    result.eligible=false;
    return result;
  }
  // No verified FIT producer for the direct case. Start at an independently
  // supplied dispatch. The state write on helper return ignores its result.
  result.dispatched=e.dispatched ?? null;
  if (e.dispatched===false) result.eligible=false;
  if (!e.dispatched || !e.record) return result;
  result.eligible=e.record==='zero';
  if (!result.eligible) return result;
  result.stateWritten=4;
  if (e.delivered===false) result.sender='handoff_failed';
  else if (e.delivered && e.radioStation===false) result.sender='no_station';
  else if (e.delivered && e.radioStation && e.buffer!=null)
    result.sender=e.buffer?'submitted':'buffer_failed';
  return result;
}

// The worker has reached a fresh report after its earlier pending-work
// test. Neither Join nor controller intent supplies the effective flags.
function ap1200Report(out,e,five) {
  const report={route:null,countdownBefore:out.countdown,localSender:null,
    collection:null,selectionCountAfterCollection:null,received88:null,received89:null};
  out.report=report;
  if (e.fit && e.apUpload) {
    report.route='upload';
    out.stage='upload_path';
  } else if (e.fit===false || e.apUpload===false) {
    report.route='local';
    // Beacon observations and the stored selection are different lists.
    if (e.retained==null) out.stage='unknown';
    else if (!e.retained) out.stage='no_candidates';
    else out.stage=ap1200Branch(e,five);
    if (out.stage==='builder') out.stage='local_builder';
    if (out.stage==='removal_check') out.policyCheck='report';
  } else out.stage='unknown';
  if (out.stage==='unknown') out.countdown=null;
}

// One fresh local row. The station counter belongs to the radio's periodic
// checks. It is independent of the XAP service's submission/timer sequence.
function replayAp1200(p,bad) {
  if (!fields(p,{...rowFields,rowDelivered:flag,stationReady:flag,configReady:flag,
    ...ap1200Gates,exclusionEnabled:flag,control:validControl,
    events:x=>Array.isArray(x) && x.length<=16 && x.every(ap1200Event)
  })) return bad;
  const out={status:'simulated',stage:'unknown',storedCandidates:null,projectedRequest:null,
    exclusionOnReturn:null,sender:null,countdown:null,action8:null,policyCheck:null,
    responseMarker:null,finishWouldMarkSuccess:null,observedRequest:null,matchedResponse:null,
    targetReassociation:null,serviceContinuity:null};
  if (p.control) {
    if (p.events?.some(e=>e.event==='measure' && (e.triggers!=null || e.kEnabled!=null))) return bad;
    out.control=compareControl(p.control);
  }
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
  out.stage=ap1200Branch(p,five);
  if (out.stage==='removal_check') {
    out.policyCheck='immediate';
  } else if (out.stage==='builder') {
    const candidates=p.channels.slice(0,3).map(ap1200Candidate);
    out.projectedRequest={mode:2|(candidates.length&1),disassociationTimer:0,validityInterval:255,candidates};
  } else return out;
  for (const [i,e] of (p.events ?? []).entries()) {
    if (e==='gap') return {...out,stage:'unknown',countdown:null};
    // Upload takes over collection. The local branch can reload BTM while
    // the measurement counter keeps running toward its original collection.
    const m=out.measurement;
    const available=out.stage==='pending' ||
      (out.stage==='removal_disabled' && out.policyCheck==='countdown');
    const tracking=available || out.stage==='no_candidates' ||
      (out.stage==='removal_disabled' && out.policyCheck==='report');
    if (e.event==='local_measure' && available && !out.localMeasurement && !out.report) {
      out.localMeasurement=ap1200LocalMeasure(e,five);
    } else if (e.event==='measure' && available && !m && !out.report) {
      // Only a snapshot at this visit can supply these two inputs. The
      // earlier 89 and later report and policy checks keep their own gates.
      const radio=p.control?.effective?.[five?'band5':'band24'];
      ap1200Measure(out,p.control?{...e,triggers:radio?.triggers,kEnabled:radio?.kEnabled}:e,five);
    } else if (measureSenders.includes(e) && m?.decision==='queued' &&
        p.events[i-1]?.event==='measure') {
      m.sender=e;
    } else if (e==='no_report' && m?.remaining>0 && tracking) {
      ap1200Wait(m);
    } else if (m?.collection==='due' && !m.received88 && tracking &&
        ['row_copied','row_skipped','row_missed'].includes(e)) {
      m.collection=e;
      m.retained=e==='row_missed'?m.retainedBeforeCollection:false;
    } else if (e==='received88' && tracking && !m?.received88 &&
        (m?.collection==='row_copied' || m?.collection==='due')) {
      m.received88=true;
    } else if (e.event==='report' && !out.report && available) {
      if (m?.retained===false && e.retained===true) return bad;
      // With neither a holdoff nor a measurement to block a known pending
      // list, this visit must have passed the BTM test before the marker.
      if (m?.remaining===0 && out.countdown && (e.retained ?? m.retained) &&
          p.events[i-1]!=='pass') return bad;
      ap1200Report(out,e,five);
      if (m) {
        if (e.retained!=null) m.retained=e.retained;
        if (out.stage==='unknown' || out.stage==='upload_path') {
          m.remaining=out.stage==='unknown'?null:0;
          if (m.retained) m.retained=null;
        } else if (out.stage==='no_candidates') ap1200Wait(m);
      }
    } else if (e==='received89' && (out.report || m) && out.stage!=='new_selection') {
      // Independent delivery ends this history. Rehearse the new selection
      // with its own prerequisites. No causal link to an upload is assumed.
      (out.report || m).received89=true;
      out.stage='new_selection';
      out.countdown=null;
    } else if (out.stage==='upload_path' && (e==='row_copied' || e==='row_skipped')) {
      // The empty-row filter and the completed copy both clear the list
      // count. Neither clears the pending BTM counter.
      out.report.collection=e;
      out.report.selectionCountAfterCollection=0;
      if (m) m.retained=false;
      out.stage=e;
    } else if (e==='received88' && (out.stage==='upload_path' || out.stage==='row_copied' ||
        (out.stage==='unknown' && out.report?.route===null))) {
      // An independently received trigger cannot fill missing radio settings.
      out.report.received88=true;
      out.stage='received88';
    } else if ((out.stage==='builder' || out.stage==='local_builder') &&
        (e==='submitted' || e==='buffer_failed')) {
      // The caller writes three on return even if buffer allocation failed.
      if (out.stage==='local_builder') {
        out.report.localSender=e;
        ap1200Wait(m);
      } else out.sender=e;
      out.countdown=3;
      out.stage='pending';
    } else if (out.stage==='pending' && e.event==='action8') {
      // The ordinary action dispatcher returns without reading status.
      out.action8='default_return';
    } else if (out.stage==='pending' && e==='held') {
      continue;
    } else if (out.stage==='pending' && e==='pass') {
      if (m && (m.remaining || m.retained===false || m.collection==='due')) return bad;
      ap1200Pass(out);
    } else if (out.stage==='removal_check' && e.event==='policy') {
      // Only the 5 GHz helper also tests the rate removal switch.
      const off=e.signalRemoval===false && (!five || e.rateRemoval===false);
      out.stage=off?'removal_disabled':'later_policy';
      if (!off) out.countdown=null;
      else if (out.policyCheck==='countdown') out.countdown=0;
      else if (out.policyCheck==='report') ap1200Wait(m);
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
