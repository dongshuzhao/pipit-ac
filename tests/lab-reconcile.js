// SPDX-License-Identifier: GPL-3.0-only
// Self-contained host examples. No status input, device I/O or raw output.
'use strict';
const assert=require('node:assert/strict');
const {roamingRestore}=require('../tools/lab');
const {sharedFixture,inventedRecord}=require('./lab-restore');

const encode=fixture=>Buffer.from(JSON.stringify(fixture));
const reconcile=fixture=>roamingRestore(encode(fixture),'reconcile');

// Keep the old run intact, including the missing final read on AP 2.
// Assign stable aliases in the original fixture. Reorder both new lists
// independently, with a new session on AP 2 and all new observations.
function recoveryFixture(feature='k',prior=0,roster) {
  const history=sharedFixture(feature,prior,1-prior,roster);
  const origin=[], inventory=[], observations=[];
  const keys=['a42','a17','a93','a38','a10','a71','a52','a8'];
  const codes=[1,0,0];
  codes['kvr'.indexOf(feature)]=prior;
  for (const [i,[build,session,bits,slots]] of history[1][3].entries()) {
    const key=keys[i], active=i===1?90:session;
    const tags=slots.map((slot,n)=>[slot,30+n]);
    origin.push([i+1,key,session,tags]);
    inventory.push([key,build,active,bits.slice(),structuredClone(tags).reverse()]);
    observations.push([key,active,500+i,inventedRecord(codes),
      tags.map(([slot,tag])=>[slot,tag,codes.slice()])]);
  }
  history[8][3][1][3]='ack';
  observations.push(observations.shift());
  return [history,['origin',7,origin],['inventory',8,'complete',inventory.reverse()],
    ['observed',8,observations]];
}

const member=(fixture,n)=>fixture[2][3].find(row=>row[0]===fixture[1][2][n-1][1]);
const read=(fixture,n)=>fixture[3][2].find(row=>row[0]===fixture[1][2][n-1][1]);
function supply(fixture,n,codes) {
  const row=read(fixture,n);
  row[3]=inventedRecord(codes);
  for (const entry of row[4]) entry[2]=codes.slice();
}

function mixed() {
  const fixture=recoveryFixture();
  supply(fixture,2,[1,0,0]);
  read(fixture,3)[3][39]^=1;
  return fixture;
}

function replacement() {
  const fixture=recoveryFixture();
  const row=read(fixture,3);
  member(fixture,3)[0]=row[0]='a91';
  return fixture;
}

module.exports=(run,secret)=>{
  const restored='restored',changed='still_changed',unknown='unknown',conflict='conflicting';
  const all=[restored,restored,restored], allUnknown=all.map(()=>unknown);
  const failure={stage:'restored',reason:'missing_readback',target:2,matchedChange:[1,2,3],
    matchedRestore:[1,3],reconcile:[2],reviewScope:false};
  const complete={status:'simulated',stage:'reconcile',evidence:'synthetic_reconciliation_only',failure,
    assessments:all.map((state,i)=>({target:i+1,rejoined:i===1,state})),reconcile:[],
    reviewScope:false,scopeIssues:[],delivery:null,applied:null,rolledBack:null,
    advertisement:null,action:null,outcome:null};
  const edit=(fn,fixture=recoveryFixture())=>{fn(fixture);return fixture;};
  function check(fixture,states,issues=[]) {
    const out=reconcile(fixture);
    const pending=states.flatMap((state,i)=>state===restored?[]:[i+1]);
    assert.equal(out.status,pending.length || issues.length?'blocked':'simulated');
    assert.deepEqual(out.assessments.map(a=>a.target),states.map((_,i)=>i+1));
    assert.deepEqual(out.assessments.map(a=>a.state),states);
    assert.deepEqual(out.reconcile,pending);
    assert.equal(out.reviewScope,!!issues.length);
    assert.deepEqual(out.scopeIssues.slice().sort(),issues.slice().sort());
    for(const key of ['delivery','applied','rolledBack','advertisement','action','outcome'])
      assert.equal(out[key],null);
    assert(!/a42|a17|a93|radio[12]_wlan|xap|private-fixture/.test(JSON.stringify(out)));
    return out;
  }
  assert.deepEqual(reconcile(recoveryFixture()),complete);
  assert.deepEqual(check(mixed(),[restored,changed,conflict]).failure,failure);
  check(replacement(),[restored,restored,unknown],['missing_recipient','added_recipient']);
  const reordered=recoveryFixture();
  for(const phase of reordered[0].slice(2)) phase[3].reverse();
  for(const row of reordered[3][2]) row[4].reverse();
  for(const rows of [reordered[1][2],reordered[2][3],reordered[3][2]]) rows.reverse();
  assert.deepEqual(reconcile(reordered),complete);

  // Only the stable keys distinguish these APs. The build, old and new
  // session numbers, slots and assignment tags all coincide.
  const identical=Array.from({length:3},()=>['xap3000gi-v2-20230209',7,[true,true,true],['radio1_wlan2']]);
  const overlap=recoveryFixture('v',1,identical);
  for(const row of overlap[2][3]) row[2]=90;
  for(const row of overlap[3][2]) row[1]=90;
  supply(overlap,2,[1,0,0]);
  read(overlap,1)[3][30]^=1;
  const keyed=check(overlap,[conflict,changed,restored]);
  overlap[2][3].reverse();
  overlap[3][2].reverse();
  assert.deepEqual(reconcile(overlap),keyed);

  // Recompute the stop and both comparison records. No assumed switch
  // direction, edited success report or later setup can resolve it.
  const pair=recoveryFixture()[0][1][3].slice(0,2);
  for(const feature of ['k','v','r']) for(const prior of [0,1]) {
    const f=recoveryFixture(feature,prior,pair);
    check(f,[restored,restored]);
    const codes=[1,0,0];
    codes['kvr'.indexOf(feature)]=1-prior;
    supply(f,2,codes);
    check(f,[restored,changed]);
  }
  const partial=edit(f=>f[0][5][3][1][3]='retry');
  supply(partial,1,[1,0,0]);
  supply(partial,2,[1,0,0]);
  const stopped=check(partial,[changed,changed,restored]);
  assert.deepEqual(stopped.failure,{stage:'changed',reason:'missing_readback',target:2,
    matchedChange:[1,3],matchedRestore:[],reconcile:[1,2,3],reviewScope:false});
  partial[0].length=6;
  assert.deepEqual(reconcile(partial),stopped);
  const denied=edit(f=>f[0][7][3][0][2][0][1].enabled=false);
  supply(denied,3,[1,0,0]);
  assert.equal(check(denied,[restored,restored,changed]).failure.stage,'restore');
  const missing=edit(f=>f[0].length=5);
  assert.equal(check(missing,all).failure.reason,'missing_phase');
  const prechange={status:'blocked',stage:'reconcile',reason:'no_failed_change'};
  // Even a later missing final read cannot create an outstanding change
  // when the original setup could not restore FT on the second AP.
  const veto=recoveryFixture('r',1,pair);
  veto[0][4][3][1][2][0][1].wpa=1;
  assert.deepEqual(reconcile(veto),prechange);
  for(const history of [sharedFixture(),sharedFixture('k',0,0),sharedFixture('r'),
    edit(f=>f[0][2][3][2][3][39]^=1)[0],edit(f=>f[0][0]=['k',0])[0]])
    assert.deepEqual(reconcile(edit(f=>f[0]=history)),prechange);
  const unsupported={status:'unsupported'};
  for(const fake of [complete,failure,{...failure,reconcile:[]},[failure],null])
    assert.deepEqual(reconcile(edit(f=>f[0]=fake)),unsupported);

  // All original recipients, even those previously matched, need an
  // independent post-stop sample for the current session and assignment.
  for(const n of [1,2,3]) {
    const states=all.slice();
    states[n-1]=unknown;
    const noRead=fn=>check(edit(f=>fn(read(f,n))),states).assessments[n-1];
    for(const marker of [null,'ack','model','retry'])
      assert.equal(noRead(row=>row[3]=marker).reason,'missing_readback');
    for(const state of [null,'failed',[0,null,0]])
      noRead(row=>row[4][0][2]=state);
    for(const sample of [0,50*(n-1)+4,null,65537])
      assert.equal(noRead(row=>row[2]=sample).reason,'stale_readback');
    noRead(row=>row[3].pop());
    noRead(row=>row[3][1]++);
    noRead(row=>row[3][37]=256);
    noRead(row=>row[4]=null);
    check(edit(f=>f[3][2]=f[3][2].filter(row=>row!==read(f,n))),states);
  }
  for(let byte=4;byte<40;byte++)
    check(edit(f=>read(f,1)[3][byte]^=1),[conflict,restored,restored]);
  const distinct=recoveryFixture();
  for(const i of [2,3,5,6,8]) for (const row of distinct[0][i][3])
    if (Array.isArray(row[3])) row[3][39]^=1;
  check(distinct,[conflict,conflict,conflict]);
  for(const row of distinct[3][2]) row[3][39]^=1;
  check(distinct,all);
  for(const code of [0,1,2])
    check(edit(f=>read(f,1)[4][1][2][code]^=1),[conflict,restored,restored]);
  check(edit(f=>{
    read(f,1)[4][0][2][1]=1;
    read(f,1)[4][1][2]=null;
  }),[unknown,restored,restored]);
  check(edit(f=>read(f,2)[1]=13),[restored,unknown,restored]);
  const rejoined=edit(f=>f[0][8][3][1][1]=90);
  assert.equal(check(rejoined,all).failure.reason,'session_changed');
  // A later row can still hide scope drift behind the first rejoin.
  for (const mutate of [row=>row[4].pop(),row=>row[1]=null]) {
    const drift=structuredClone(rejoined);
    mutate(drift[0][8][3][2]);
    check(drift,all,['prior_scope_changed']);
  }
  const duplicate=structuredClone(rejoined);
  duplicate[0][8][3][2][0]=1;
  for (let i=0;i<2;i++) {
    check(duplicate,[unknown,restored,restored],['prior_scope_changed','session_unknown']);
    duplicate[0][8][3].reverse();
  }
  member(rejoined,2)[2]=read(rejoined,2)[1]=13;
  check(rejoined,[restored,unknown,restored],['session_unknown']);
  assert(check(edit(f=>f[3][1]++),allUnknown).assessments.every(a=>a.reason==='stale_readback'));
  check(edit(f=>f[3]=null),allUnknown);
  check(edit(f=>f[3][2]=Array(17).fill(read(f,1))),allUnknown,['ambiguous_readback']);
  check(edit(f=>f[2][1]=f[3][1]=7),allUnknown,['incomplete_inventory','stale_inventory']);
  const last=recoveryFixture();
  for(const phase of last[0].slice(1)) phase[1]=65535;
  for(const i of [2,3,5,6,8]) last[0][i][3][0][2]+=65531;
  last[1][1]=65535;
  last[2][1]=last[3][1]=read(last,1)[2]=65536;
  check(last,all);
  read(last,1)[2]=0;
  check(last,[unknown,restored,restored]);

  // A complete set of individually restored originals cannot clear a
  // coverage gap. A replacement has no baseline, even on the same build.
  check(edit(f=>f[2][2]=null),all,['incomplete_inventory']);
  check(edit(f=>f[2][3].push(['a19',...member(f,1).slice(1)])),all,['added_recipient']);
  check(edit(f=>f[3][2].push(['a19',...read(f,1).slice(1)])),all,['unbound_readback']);
  check(edit(f=>f[0][8][3].pop()),all,['prior_scope_changed']);
  const narrow=edit(f=>{
    f[2][3]=f[2][3].filter(row=>row!==member(f,3));
    f[3][2]=f[3][2].filter(row=>row!==read(f,3));
  });
  check(narrow,[restored,restored,unknown],['missing_recipient']);
  const scope=(fn,reason)=>check(edit(f=>fn(f,member(f,1),read(f,1))),
    [unknown,restored,restored],[reason]);
  scope(f=>f[1][2][0][2]++,'ambiguous_origin');
  scope(f=>f[1][2][0][3].pop(),'invalid_bss_origin');
  scope(f=>f[1][2].push(f[1][2][0]),'ambiguous_origin');
  scope((f,row)=>f[2][3].push(row),'ambiguous_recipient');
  scope((f,row,observation)=>f[3][2].push(observation),'ambiguous_readback');
  scope((f,row)=>row[2]=0,'session_unknown');
  scope((f,row)=>row[1]='xap3000gi-v2-20230209','build_changed');
  for(const build of [null,secret]) scope((f,row)=>row[1]=build,'unknown_build');
  // Same revision, different build with transport evidence only.
  check(edit(f=>member(f,3)[1]='xap1800gi-v1-20220704'),[restored,restored,unknown],['build_changed']);
  for(const bit of [0,1,2]) {
    scope((f,row)=>row[3][bit]=false,'join_conflict');
    scope((f,row)=>row[3][bit]=null,'uncertain_recipient');
  }
  for(const fromRead of [false,true]) {
    const slots=(fn,reason)=>scope((f,row,observation)=>fn((fromRead?observation:row)[4]),reason);
    slots(rows=>rows.pop(),'missing_bss');
    slots(rows=>rows.push(['radio2_wlan6',90,...(fromRead?[[0,0,0]]:[])]),'added_bss');
    slots(rows=>rows.push(rows[0]),'ambiguous_bss');
    slots(rows=>rows[1][1]=rows[0][1],'ambiguous_bss');
    slots(rows=>rows[0][1]+=5,'assignment_changed');
    slots(rows=>rows[0][0]=secret,'ambiguous_bss');
  }
  const sameSlot=edit(f=>{
    member(f,1)[4][0][1]=91;
    read(f,1)[4][1][1]=91;
  });
  check(sameSlot,[unknown,restored,restored],['assignment_changed']);
  member(sameSlot,1)[3][1]=false;
  member(sameSlot,1)[4][1][0]='radio1_wlan5';
  check(sameSlot,[unknown,restored,restored],['added_bss','missing_bss','assignment_changed','join_conflict']);
  const ambiguous=edit(f=>f[1][2][0][1]=f[1][2][1][1]);
  check(ambiguous,[unknown,unknown,restored],['ambiguous_origin','added_recipient']);

  // Exercise the actual bounded reader and exact anonymous output.
  const args=['roam-restore','r5010','reconcile'];
  function cli(input,code,expected) {
    const result=run(args,input);
    assert.equal(result.status,code);
    assert.equal(result.stderr,'');
    assert.deepEqual(JSON.parse(result.stdout),expected);
  }
  const padded=JSON.stringify(recoveryFixture()).padEnd(65536);
  cli(padded,0,complete);
  cli(encode(partial),2,stopped);
  cli(encode(mixed()),2,reconcile(mixed()));
  cli(encode(replacement()),2,reconcile(replacement()));
  cli(encode(edit(f=>f[0]=failure)),2,unsupported);
  cli(encode(edit(f=>f[0]=sharedFixture())),2,prechange);
  const untrusted=edit(f=>read(f,2)[3]=secret);
  cli(encode(untrusted),2,check(untrusted,[restored,unknown,restored]));
  for(const bad of [padded+' ',secret,'{',encode(recoveryFixture().concat(['restore'])),encode(complete)])
    cli(bad,2,unsupported);
  cli('',2,{status:'missing'});
  assert.equal(run(['roam-restore','r488','reconcile'],padded).status,1);
  const max=Array.from({length:8},(_,i)=>[pair[i%2][0],i+1,[true,true,true],
    Array.from({length:8},(_,n)=>'radio'+(1+Math.floor(n/4))+'_wlan'+(1+n%4))]);
  const full=recoveryFixture('r',0,max);
  cli(encode(full),0,check(full,Array(8).fill(restored)));
  check(edit(f=>f[2][3]=Array(17).fill(member(f,1))),allUnknown,['incomplete_inventory','invalid_inventory']);
};

if (require.main===module) {
  for (const fixture of [recoveryFixture(),mixed(),replacement()])
    console.log(JSON.stringify(reconcile(fixture)));
}
