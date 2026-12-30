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

// The header assigns anonymous AP numbers in roster order. All later
// phases must explicitly cover these sessions and these exact BSS slots.
function shared(rows,makeTarget) {
  const result={status:'simulated',evidence:'synthetic_shared_record_only',targets:0,
    changeBytes:null,restoreBytes:null,matchedChange:[],matchedRestore:[],reconcile:[],
    delivery:null,applied:null,rolledBack:null,advertisement:null,action:null,outcome:null};
  const block=(stage,reason,target=null,reviewScope=false)=>
    ({...result,status:'blocked',stage,reason,target,reviewScope});
  const scope=rows[1];
  if (!tuple(scope,4) || scope[0]!=='scope' || !ordinal(scope[1]) ||
      scope[2]!=='complete' || !Array.isArray(scope[3]) || scope[3].length<2 || scope[3].length>8)
    return block('scope','incomplete_scope',null,true);
  const [,epoch,,roster]=scope, targets=[];
  result.targets=roster.length;
  for (const [i,item] of roster.entries()) {
    const fail=reason=>block('scope',reason,i+1,true);
    if (!tuple(item,4)) return fail('incomplete_scope');
    const [build,session,bits,slots]=item;
    const target=makeTarget(build);
    if (!target) return fail('unreviewed_path');
    if (!ordinal(session) || !session || !tuple(bits,3)) return fail('incomplete_scope');
    const [ft18,control25,extra53]=bits;
    const evidence=recipientEvidence({ft18,control25,extra53},profiles().get(build));
    if (evidence.disagreements.length) return fail('join_conflict');
    if (evidence.recipient!=='possible') return fail('uncertain_recipient');
    if (!Array.isArray(slots) || !slots.length || slots.length>8 ||
        !slots.every(validSlot) || new Set(slots).size!==slots.length) return fail('incomplete_bss_scope');
    targets.push({target,session,slots});
  }

  let pos=2;
  for (const stage of stages) {
    const phase=rows[pos++];
    const setup=isSetup(stage);
    const drift=(reason,ap)=>block(stage,reason,ap,true);
    if (phase==null) return drift('missing_phase');
    if (!tuple(phase,4) || phase[0]!==stage) return drift('ambiguous_phase');
    if (phase[1]!==epoch || phase[2]!=='complete') return drift('scope_changed');
    const batch=phase[3];
    if (!Array.isArray(batch) || batch.length!==targets.length) return drift('membership_changed');

    // Establish coverage before crediting *any* observations at this
    // checkpoint. Neither order nor a matching count proves membership.
    const inputs=new Map();
    for (const row of batch) {
      if (!tuple(row,setup?3:5)) return drift('ambiguous_target');
      const [ap,session]=row;
      if (!Number.isInteger(ap) || ap<1 || ap>targets.length || inputs.has(ap))
        return drift('membership_changed');
      const member=targets[ap-1];
      if (session!==member.session) return drift('session_changed',ap);
      const entries=row.at(-1);
      let values=null;
      if (entries!=null) {
        if (!Array.isArray(entries) || entries.length!==member.slots.length)
          return drift('bss_scope_changed',ap);
        const bySlot=new Map();
        for (const entry of entries) {
          if (!tuple(entry,2) || !member.slots.includes(entry[0]) || bySlot.has(entry[0]))
            return drift('bss_scope_changed',ap);
          bySlot.set(entry[0],entry[1]);
        }
        values=member.slots.map(slot=>bySlot.get(slot));
      }
      inputs.set(ap,setup?[stage,values]:[stage,session,row[2],row[3],values]);
    }

    // One scratch candidate per direction. Each AP checks the same bytes
    // against its own fresh read and runs its own per-BSS setup guards.
    let common, failure;
    for (const [i,{target}] of targets.entries()) {
      const ap=i+1;
      const error=target.step(stage,inputs.get(ap),common);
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

module.exports={limit,stages,ordinal,isSetup,shared};
