// SPDX-License-Identifier: GPL-3.0-only
// Synthetic shared R5010 switch rehearsal. No transport or device access.
'use strict';
const {recipientEvidence,validSlot}=require('../luci-app-pipit/htdocs/luci-static/resources/pipit/roaming');
const {profiles}=require('./lab-profiles');

const limit=65536;
const stages=['baseline','current','change','changed','before_restore','restore','restored'];
const ordinal=x=>Number.isInteger(x) && x>=0 && x<=65535;
const isSetup=stage=>stage==='change' || stage==='restore';
const tuple=(row,n)=>Array.isArray(row) && row.length===n;
const sessionNumber=x=>ordinal(x) && x!==0;

function recipientIssue(build,bits) {
  if (!tuple(bits,3)) return 'incomplete_scope';
  const [ft18,control25,extra53]=bits;
  const evidence=recipientEvidence({ft18,control25,extra53},profiles().get(build));
  if (evidence.disagreements.length) return 'join_conflict';
  if (evidence.recipient!=='possible') return 'uncertain_recipient';
}

function phaseInputs(stage,batch,targets,allowRejoin=false) {
  const setup=isSetup(stage);
  const invalid=(reason,ap)=>({reason,ap});
  if (!Array.isArray(batch) || batch.length!==targets.length) return invalid('membership_changed');

  // Establish coverage before crediting *any* observations at this
  // checkpoint. Neither order nor a matching count proves membership.
  const inputs=new Map();
  for (const row of batch) {
    if (!tuple(row,setup?3:5)) return invalid('ambiguous_target');
    const [ap,session]=row;
    if (!Number.isInteger(ap) || ap<1 || ap>targets.length || inputs.has(ap))
      return invalid('membership_changed');
    const member=targets[ap-1];
    if (session!==member.session && !(allowRejoin && sessionNumber(session))) return invalid('session_changed',ap);
    const entries=row.at(-1);
    let values=null;
    if (entries!=null) {
      if (!Array.isArray(entries) || entries.length!==member.slots.length)
        return invalid('bss_scope_changed',ap);
      const bySlot=new Map();
      for (const entry of entries) {
        if (!tuple(entry,2) || !member.slots.includes(entry[0]) || bySlot.has(entry[0]))
          return invalid('bss_scope_changed',ap);
        bySlot.set(entry[0],entry[1]);
      }
      values=member.slots.map(slot=>bySlot.get(slot));
    }
    inputs.set(ap,setup?[stage,values]:[stage,session,row[2],row[3],values]);
  }
  return {inputs};
}

// The header assigns anonymous AP numbers in roster order. All later
// phases must explicitly cover these sessions and these exact BSS slots.
function shared(rows,makeTarget) {
  return replay(rows,makeTarget,[]);
}

function replay(rows,makeTarget,targets) {
  const result={status:'simulated',evidence:'synthetic_shared_record_only',targets:0,
    changeBytes:null,restoreBytes:null,matchedChange:[],matchedRestore:[],reconcile:[],
    delivery:null,applied:null,rolledBack:null,advertisement:null,action:null,outcome:null};
  const block=(stage,reason,target=null,reviewScope=false)=>
    ({...result,status:'blocked',stage,reason,target,reviewScope});
  const scope=rows[1];
  if (!tuple(scope,4) || scope[0]!=='scope' || !ordinal(scope[1]) ||
      scope[2]!=='complete' || !Array.isArray(scope[3]) || scope[3].length<2 || scope[3].length>8)
    return block('scope','incomplete_scope',null,true);
  const [,epoch,,roster]=scope;
  result.targets=roster.length;
  for (const [i,item] of roster.entries()) {
    const fail=reason=>block('scope',reason,i+1,true);
    if (!tuple(item,4)) return fail('incomplete_scope');
    const [build,session,bits,slots]=item;
    const target=makeTarget(build);
    if (!target) return fail('unreviewed_path');
    if (!sessionNumber(session)) return fail('incomplete_scope');
    const issue=recipientIssue(build,bits);
    if (issue) return fail(issue);
    if (!Array.isArray(slots) || !slots.length || slots.length>8 ||
        !slots.every(validSlot) || new Set(slots).size!==slots.length) return fail('incomplete_bss_scope');
    targets.push({target,session,slots});
  }

  let pos=2;
  for (const stage of stages) {
    const phase=rows[pos++];
    const drift=(reason,ap)=>block(stage,reason,ap,true);
    if (phase==null) return drift('missing_phase');
    if (!tuple(phase,4) || phase[0]!==stage) return drift('ambiguous_phase');
    if (phase[1]!==epoch || phase[2]!=='complete') return drift('scope_changed');
    const batch=phaseInputs(stage,phase[3],targets);
    if (batch.reason) return drift(batch.reason,batch.ap);

    // A later recipient can veto the entire shared edit. Finish every
    // setup check before even the first target changes its scratch record.
    if (isSetup(stage)) {
      for (const [i,{target}] of targets.entries()) {
        const error=target.checkSetup(stage,batch.inputs.get(i+1));
        if (error) return block(stage,error.reason || 'invalid_evidence',i+1);
      }
    }

    // One scratch candidate per direction, checked against each fresh read.
    let common, failure;
    for (const [i,{target}] of targets.entries()) {
      const ap=i+1;
      const error=isSetup(stage)?target.write(stage,common):target.check(stage,batch.inputs.get(ap));
      if (error) {
        const reason=error.reason || 'invalid_evidence';
        if (stage!=='changed' && stage!=='restored') return block(stage,reason,ap);
        // Finish independent observations in this batch only. A failed AP
        // must neither erase a sibling's result nor start another phase.
        failure ??= {reason,ap};
        continue;
      }
      if (!common) common=target.record;
      if (!common.equals(target.record)) return block(stage,'divergent_records',ap);
      if (stage==='changed') result.matchedChange.push(ap);
      if (stage==='restored') result.matchedRestore.push(ap);
    }
    if (stage==='restored')
      result.reconcile=result.reconcile.filter(ap=>!result.matchedRestore.includes(ap));
    if (failure) return block(stage,failure.reason,failure.ap);
    if (stage==='current' && targets.every(({target})=>target.unchanged)) {
      if (rows.length!==pos) return block(stage,'unexpected_phase');
      return {...result,stage:'unchanged',changeBytes:0,restoreBytes:0};
    }
    if (stage==='change') {
      result.changeBytes=1;
      result.reconcile=targets.map((_,i)=>i+1);
    }
    if (stage==='restore') result.restoreBytes=1;
  }
  return {...result,stage:'complete'};
}

// Original roster numbers only have meaning inside one rehearsal. Bind
// those numbers to stable invented keys before comparing another inventory.
// Never let a second row for a key win by arriving first or last.
const alias=x=>typeof x==='string' && /^a[1-9][0-9]{0,3}$/.test(x);
const bounded=rows=>Array.isArray(rows) && rows.length<=16;
// Allow one recovery checkpoint even if the old counter ended at 65535.
const newer=(value,previous)=>Number.isInteger(value) && value>previous && value<=65536;
function unique(rows,column,valid,problem) {
  const map=new Map();
  for (const row of rows) {
    const key=Array.isArray(row)?row[column]:null;
    if (!valid(key)) problem();
    else if (map.has(key)) {
      problem();
      map.set(key,null);
    } else map.set(key,row);
  }
  return map;
}

// A reused slot can contain a different WLAN. Check both the slot and
// its synthetic assignment number, including on the independent read.
function bssMap(rows,width) {
  if (!Array.isArray(rows) || rows.length>14) return null;
  const slots=new Map(), tags=new Set();
  for (const row of rows) {
    if (!tuple(row,width) || !validSlot(row[0]) || slots.has(row[0]) ||
        !ordinal(row[1]) || tags.has(row[1])) return null;
    slots.set(row[0],row);
    tags.add(row[1]);
  }
  return slots;
}

function reconcile(fixture,makeTarget) {
  if (!tuple(fixture,4)) return {status:'unsupported'};
  const [history,origin,inventory,observations]=fixture;
  const targets=[];
  const stop=replay(history,makeTarget,targets);
  // A summary, clean completion, no-op or pre-change failure has no
  // outstanding shared change. Only the replay can supply both records.
  if (stop.status!=='blocked' || stop.changeBytes!==1)
    return {status:'blocked',stage:'reconcile',reason:'no_failed_change'};
  const {stage,reason,target,matchedChange,matchedRestore,reconcile:pending,reviewScope}=stop;
  const failure={stage,reason,target,matchedChange,matchedRestore,reconcile:pending,reviewScope};
  const [,epoch,,roster]=history[1];
  const issues=new Set();
  const flag=reason=>{issues.add(reason);return {state:'unknown',reason};};
  const at=2+stages.indexOf(stage);
  // A rejoin can be the first error in a batch that also lost an AP or
  // BSS. Validate the full batch allowing only the session to change.
  if (reviewScope && reason!=='missing_phase' &&
      (reason!=='session_changed' || phaseInputs(stage,history[at][3],targets,true).reason))
    issues.add('prior_scope_changed');

  // Include the failed observation in the freshness boundary. Ignore
  // every later row of the stopped run, even a purported full restore.
  const samples=new Map(), rejoined=new Set();
  let boundary=epoch;
  for (const phase of history.slice(2,at+1)) {
    if (!tuple(phase,4)) continue;
    if (ordinal(phase[1])) boundary=Math.max(boundary,phase[1]);
    if (!bounded(phase[3])) continue;
    for (const row of phase[3]) {
      if (!Array.isArray(row)) continue;
      const [ap,session,sample]=row;
      if (!Number.isInteger(ap) || ap<1 || ap>roster.length) continue;
      if (sessionNumber(session) && session!==roster[ap-1][1]) rejoined.add(ap);
      if (tuple(row,5) && Number.isInteger(sample))
        samples.set(ap,Math.max(samples.get(ap)??0,sample));
    }
  }

  const bound=tuple(origin,3) && origin[0]==='origin' && origin[1]===epoch && bounded(origin[2]);
  const bindings=bound?origin[2]:[];
  const invalid=()=>issues.add('ambiguous_origin');
  const byNumber=unique(bindings,0,n=>Number.isInteger(n) && n>=1 && n<=roster.length,invalid);
  const byKey=unique(bindings,1,alias,invalid);
  const valid=tuple(inventory,4) && inventory[0]==='inventory' && bounded(inventory[3]);
  const fresh=valid && newer(inventory[1],boundary);
  if (!fresh || inventory[2]!=='complete') issues.add('incomplete_inventory');
  const current=unique(fresh?inventory[3]:[],0,alias,()=>issues.add('ambiguous_recipient'));
  const batch=tuple(observations,3) && observations[0]==='observed' && bounded(observations[2]);
  if (observations!=null && !batch) issues.add('ambiguous_readback');
  const recent=fresh && batch && observations[1]===inventory[1];
  const reads=unique(recent?observations[2]:[],0,alias,()=>issues.add('ambiguous_readback'));
  for (const key of current.keys()) if (!byKey.has(key)) issues.add('added_recipient');
  for (const key of reads.keys()) if (!current.has(key)) issues.add('unbound_readback');

  function checkSlots(before,after) {
    if (!after) return flag('ambiguous_bss');
    const added=[...after.keys()].some(slot=>!before.has(slot));
    let missing=false, replaced=false;
    for (const [slot,[,tag]] of before) {
      if (!after.has(slot)) missing=true;
      else if (after.get(slot)[1]!==tag) replaced=true;
    }
    if (added) issues.add('added_bss');
    if (replaced) issues.add('assignment_changed');
    if (missing) return flag('missing_bss');
    if (replaced || added) return {state:'unknown',reason:replaced?'assignment_changed':'added_bss'};
  }

  function checkRead(ap,key,active,assigned) {
    if (batch && !recent) return {state:'unknown',reason:'stale_readback'};
    if (!reads.has(key)) return {state:'unknown',reason:'missing_readback'};
    const read=reads.get(key);
    if (!tuple(read,5)) return flag('ambiguous_readback');
    const [,source,sample,bytes,states]=read;
    if (source!==active || !newer(sample,samples.get(ap)))
      return {state:'unknown',reason:'stale_readback'};
    if (states==null) return {state:'unknown',reason:'incomplete_bss'};
    const observed=bssMap(states,3);
    const drift=checkSlots(assigned,observed);
    if (drift) return drift;
    const member=targets[ap-1];
    return member.target.assess(bytes,member.slots.map(slot=>observed.get(slot)[2]));
  }

  function assess(ap) {
    const [build,session,,slots]=roster[ap-1];
    const binding=byNumber.get(ap);
    if (!tuple(binding,4) || byKey.get(binding[1])!==binding || binding[2]!==session)
      return flag('ambiguous_origin');
    const key=binding[1], assigned=bssMap(binding[3],2);
    if (!assigned || assigned.size!==slots.length || slots.some(slot=>!assigned.has(slot)))
      return flag('invalid_bss_origin');
    if (!fresh) return flag(valid?'stale_inventory':'invalid_inventory');
    if (!current.has(key)) return flag('missing_recipient');
    const row=current.get(key);
    if (!tuple(row,5)) return flag('ambiguous_recipient');
    const [,now,active,bits,wlan]=row;
    if (!profiles().has(now)) return flag('unknown_build');
    if (now!==build) return flag('build_changed');
    if (!sessionNumber(active) || (rejoined.has(ap) && active===session))
      return flag('session_unknown');
    const change=checkSlots(assigned,bssMap(wlan,2));
    const issue=recipientIssue(build,bits);
    const finding=issue?flag(issue):change || checkRead(ap,key,active,assigned);
    return {rejoined:active!==session,...finding};
  }

  const assessments=roster.map((_,i)=>({target:i+1,rejoined:null,...assess(i+1)}));
  const remaining=assessments.filter(a=>a.state!=='restored').map(a=>a.target);
  return {status:issues.size || remaining.length?'blocked':'simulated',
    stage:'reconcile',evidence:'synthetic_reconciliation_only',failure,assessments,
    reconcile:remaining,reviewScope:!!issues.size,scopeIssues:[...issues].sort(),
    delivery:null,applied:null,rolledBack:null,advertisement:null,action:null,outcome:null};
}

module.exports={limit,stages,ordinal,isSetup,shared,reconcile};
