// SPDX-License-Identifier: GPL-3.0-only
// Feed independent invented observations to the offline C++ planner.
'use strict';
const {spawnSync}=require('node:child_process');
const assert=require('node:assert/strict');
const [exe,...opts]=process.argv.slice(2);
const secret='private-example';
function read(command,args,input) {
  const r=spawnSync(command,args,{input,encoding:'utf8',timeout:5000,maxBuffer:32768});
  if(r.error) throw r.error;
  assert.equal(r.status,0);
  assert.equal(r.stderr,'');
  assert(!r.stdout.includes(secret));
  return JSON.parse(r.stdout);
}
const example=(scenario,format='json')=>read(process.execPath,
  ['tools/lab.js','port-rehearsal',format,scenario]);
function run(trace) {
  const result=read(exe,[...opts,'--rehearse-ports'],typeof trace==='string'?trace:JSON.stringify(trace));
  assert.equal(result.synthetic,true);
  assert.equal(result.delivery,'none');
  assert.equal(result.device_verified,null);
  assert.equal(result.forwarding,null);
  assert(!/example-|"(?:target|session|slots|draft|vlan)":/.test(JSON.stringify(result)));
  if(['blocked','no_change'].includes(result.state)) assert.equal(result.change.simulated,false);
  if(!result.change.simulated || result.change.readback!=='requested')
    assert.equal(result.restore.simulated,false);
  return result;
}

const samples={};
for(const name of ['one','panel','blocked','rejoin','conflict']) {
  const t=samples[name]=example(name);
  const r=run(t);
  assert.deepEqual(run(example(name,'uci')),r);
  assert.equal(r.subtype,name==='one'?48:67);
  assert.deepEqual(r.changes,['one','blocked'].includes(name)?[1]:[2]);
  assert.deepEqual(r.preserved_slots,name==='one'?[]:[3,4]);
  if(name==='blocked') {
    assert.equal(r.state,'blocked');
    assert.equal(r.phase,'inverse');
    assert.equal(r.reason,'clear_unverified');
  } else if(name==='conflict') {
    assert.equal(r.state,'unresolved');
    assert.equal(r.change.readback,'conflict');
    assert.equal(r.reason,'map_conflict');
  } else {
    assert.equal(r.state,'restored');
    assert.deepEqual(r.change,{simulated:true,reply:name==='rejoin'?'lost':'accepted',
      rejoined:name==='rejoin',readback:'requested'});
    assert.deepEqual(r.restore,{simulated:true,reply:'accepted',rejoined:false,readback:'original'});
  }
}

function check(name,mutate,state,reason,phase) {
  const t=JSON.parse(JSON.stringify(samples[name]));
  mutate(t);
  const r=run(t);
  assert.equal(r.state,state);
  assert.equal(r.reason,reason);
  if(phase) assert.equal(r.phase,phase);
  return r;
}
const block=(mutate,reason)=>check('panel',mutate,'blocked',reason);
block(t=>t.synthetic=false,'example_required');
block(t=>t.target=secret,'example_required');
block(t=>t.before.verified=true,'invalid_field');
block(t=>t.before.target='example-one','target_changed');
block(t=>t.before.session=2,'baseline_changed');
block(t=>t.before.join=1,'check_inventory');
block(t=>t.before.now=33,'stale_baseline');
block(t=>t.before.slots[1]=1,'baseline_changed');
block(t=>t.before.slots.pop(),'incomplete_baseline');
block(t=>t.before.slots[2]='default','unknown_unused_slot');
block(t=>t.before.slots[0]=0,'incomplete_baseline');
block(t=>t.before.slots[0]=4095,'invalid_number');
block(t=>t.draft[0].jack=3,'unknown_jack');
block(t=>t.draft.push(t.draft[0]),'duplicate_jack');
// Even an otherwise good change and supplied results cannot bypass the inverse.
block(t=>t.draft.push(samples.blocked.draft[0]),'clear_unverified');
check('panel',t=>t.draft[0].vlan=20,'no_change');
check('one',t=>t.draft={values:{}},'no_change');
// Only the second synthetic jack here has explicit clear support.
function toDefault(t) {
  t.draft[0].mode='default';
  delete t.draft[0].vlan;
  t.change.readback.slots[0]='default';
}
check('panel',toDefault,'restored');
check('panel',t=>{ toDefault(t); t.change.readback.slots[0]=1; },'unresolved','map_conflict');
assert.equal(run('{"synthetic":true,"synthetic":true}').reason,'duplicate_key');
assert.equal(run(' '.repeat(16385)).reason,'invalid_draft');

// The existing four-jack example maps jacks 2 and 4 to slots 1 and 3.
function four(t) {
  t.target=t.before.target=t.change.readback.target=t.restore.readback.target='example-four';
  t.before.join=t.change.readback.join=t.restore.readback.join=4;
  t.draft=[{...t.draft[0],ap:t.target,jack:4,vlan:4094},{...t.draft[0],ap:t.target,jack:2,vlan:1}];
  t.before.slots=[20,'default',40,'default'];
  t.change.readback.slots=[1,'default',4094,'default'];
  t.restore.readback.slots=[20,'default',40,'default'];
}
assert.deepEqual(check('panel',four,'restored').changes,[2,4]);
block(t=>{ four(t); t.draft[0].jack=3; },'access_unverified');
check('panel',t=>{ four(t); t.change.readback.slots[2]=40; },'unresolved','map_conflict','change');
check('panel',t=>{ four(t); t.restore.readback.slots[1]=1; },'unresolved','map_conflict','restore');

// A reply alone never decides either phase. A changed or missing sample
// after a rejoin cannot be filled from an earlier session.
const unknown=check('one',t=>delete t.change.readback,'unresolved','missing_readback','change');
assert.equal(unknown.change.reply,'accepted');
assert.equal(unknown.change.readback,'unknown');
for(const reply of ['rejected','lost','accepted']) {
  const r=check('panel',t=>{
    t.change.reply=reply;
    t.change.readback.slots=t.before.slots;
  },'original');
  assert.equal(r.change.readback,'original');
}
check('panel',t=>t.change.readback.observed=2,'unresolved','old_observation');
check('panel',t=>t.change.readback.slots.pop(),'unresolved','incomplete_baseline');
check('panel',t=>t.change.readback.slots[2]=1,'unresolved','unknown_unused_slot');
check('panel',t=>t.change.readback.now=35,'unresolved','stale_baseline');
check('rejoin',t=>t.change.readback.session=1,'unresolved','baseline_changed');
check('rejoin',t=>t.change.readback.observed=3,'unresolved','old_observation');
check('rejoin',t=>t.change.readback.join=0,'unresolved','check_inventory');
check('rejoin',t=>t.change.readback.target=secret,'unresolved','target_changed');
check('rejoin',t=>t.restore.readback.session=1,'unresolved','baseline_changed','restore');
assert.equal(check('panel',t=>delete t.restore,'unresolved','missing_restore','restore').restore.simulated,false);
check('panel',t=>t.restore.readback=null,'unresolved','missing_readback','restore');
check('one',t=>t.restore.rejoin=5,'unresolved','baseline_changed','restore');
const recovered=check('one',t=>{
  t.restore.reply='lost';
  t.restore.rejoin=5;
  t.restore.readback.session=2;
},'restored');
assert(recovered.restore.rejoined && recovered.restore.reply==='lost');
const failed=check('panel',t=>{
  t.restore.reply='rejected';
  t.restore.readback.slots=t.change.readback.slots;
},'still_changed');
assert.equal(failed.restore.readback,'requested');
console.log('Offline Ethernet full-map recovery checks passed');
