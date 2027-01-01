// SPDX-License-Identifier: GPL-3.0-only
// One wired FIT rehearsal. Times are logical seconds. Loads, signals,
// admission, capabilities and client decisions are all invented inputs.
'use strict';
const assert=require('node:assert/strict');
const {spawnSync}=require('node:child_process');
const {balance,roam}=require('../tools/lab-plans');
const {btmRefusal,replayBtm}=require('../tools/lab-btm');

const standard='xap3000gi-v1-20211209', yizhan='xap3000gi-v2-20230209';
const builds=[standard,yizhan,standard], channels=[1,6,11], limits=[4,4,5];
const sources=[1,1,1,2,2,3,3];
const first=[-77,-76,-64,-80,-56,-78,-58], fresh=[-80,-79,-63,-77,-56,-76,-60];
const reports=(type,signals)=>sources.map((ap,i)=>[type,ap,i+1,ap,signals[i]]);
// Each report is [station event, AP, client, WLAN index, RSSI]. This is
// the entire controller input. No planner or BTM outcome can add a join.
const timeline=[
  [0,reports(2,sources.map(()=>-58))],
  [120,reports(82,first)],
  [121,[]],
  [122,reports(82,fresh)],
  [123,[]],[124,[]],[125,[]],[126,[]],
  [127,[[2,2,6,7,-60]]],   // Failed target evidence, unassigned slot
  [128,[[138,3,1,3,-58]]],
  [129,[[138,1,4,1,-61]]],
  [130,[[3,1,1,1,0]]],     // Old owner, now also serving client 4
  [131,[[82,1,1,1,-95]]],
  [132,[[2,2,7,2,-57]]],   // Independent legacy client
  [133,[[3,2,4,2,0],[82,2,4,2,-96]]],
  [134,[[82,3,7,3,-90],[3,3,7,3,0]]]
];

const [command,...args]=process.argv.slice(2);
const native=spawnSync(command,[...args,'roaming'],{
  input:JSON.stringify({builds,reports:timeline.map(([,batch])=>batch)}),
  encoding:'utf8',timeout:30000,maxBuffer:65536
});
// Report a setup failure separately without forwarding arbitrary fixture output.
if (native.status!==0 && native.stderr?.trim()==='Recovery test failed: memory handshake')
  assert.fail('In-memory DTLS handshake failed before station simulation');
assert.equal(native.status,0,'In-memory station simulation failed');
const snapshots=JSON.parse(native.stdout);
assert.equal(snapshots.length,timeline.length);

// Independent expectations for the complete association set after each
// batch, including clients that should be unaffected. Each station carries
// owner, generation, signal, previous owner, move count and reassociation.
let generation=builds.length; // The three sessions precede the station joins.
const expected=sources.map(ap=>[ap,++generation,-58,0,0,false]);
const joined=new Map(), sampled=new Map(), requests=new Map();
let cursor=0, now, snapshot;
function check(at,counts,changes=[]) {
  assert.equal(timeline[cursor][0],at);
  now=at;
  snapshot=snapshots[cursor++];
  assert.deepEqual(snapshot,{stations:expected,counts,changes},'Station evidence at '+at);
  for (const [client] of snapshot.changes) {
    joined.set(client,now);
    sampled.set(client,now);
  }
}
const initial=[3,2,2];
check(0,initial,sources.map((ap,i)=>[i+1,0,ap]));
function observe(at,signals) {
  for (const [i,signal] of signals.entries()) {
    expected[i][2]=signal;
    sampled.set(i+1,at);
  }
  check(at,initial);
}

// Planner addresses exist only to satisfy the local input contract.
// Neighbor measurements are supplied separately from the serving RSSI.
const alias=n=>'02:00:00:00:00:'+n.toString(16).padStart(2,'0');
const neighbors=[[3,-57],[2,-58],[2,-64],[1,-60],null,[2,-61],null];
function planWindow(loads,observedAt) {
  const radios=snapshot.counts.map((clients,i)=>({ap:alias(i+1),clients,limit:limits[i],load:loads[i]}));
  const reading=(ap,rssi,time)=>({ap:alias(ap),online:true,mapped:true,age:now-time,rssi,
    load:loads[ap-1],ssid:'Common',vlan:19,security:'wpa2'});
  const clients=snapshot.stations.map(([owner,,rssi],i)=>{
    const client=i+1, neighbor=neighbors[i];
    return {client:alias(10+client),singleLink:true,dwellSeconds:now-joined.get(client),
      sinceAction:now-(requests.get(client)?.at??0),current:reading(owner,rssi,sampled.get(client)),
      candidates:neighbor && neighbor[0]!==owner ?
        [{...reading(...neighbor,observedAt),admitted:true}] : []};
  });
  return {load:balance({radios,clients,budget:2}),signal:clients.map(roam)};
}
const available=[46,25,32];
const quiet=peak=>({before:peak,after:peak,moves:[]});
const proposal=client=>({before:75,after:60,moves:[{client,candidate:1}]});
observe(120,first);
const busy=planWindow([46,25,91],120);
assert.deepEqual(busy.load,quiet(75));
assert.equal(busy.signal[0].decision,'stay');
check(121,initial);
const stale=planWindow(available,106);
assert.deepEqual(stale.load,quiet(75));
assert.equal(stale.signal[0].decision,'stay');
observe(122,fresh);
const plan=planWindow(available,122);
assert.deepEqual(plan.load,proposal(1));
assert.equal(plan.signal[0].decision,'consider');
assert.equal(plan.signal[2].decision,'healthy');

// Model one optional request per selected client using its source build.
// The pending local callback may still retry on hardware. There is no
// timeout execution, matched air exchange or steering sender here.
function marker(request) {
  const {source,target,events}=request;
  const input={localAp:true,radio:1,maxRadios:2,channels:[channels[target-1]],context:'fresh_ac',
    stationFound:true,stationMask:2,vEnabled:true,servingBss:true,events};
  const build=builds[source-1];
  assert.equal(btmRefusal(build),'pending_can_retry');
  const out=replayBtm(Buffer.from(JSON.stringify(input)),build);
  assert.equal(out.status,'simulated');
  assert.equal(out.stage,'waiting');
  assert.equal(out.timer,'queued');
  assert.equal(out.submissions,1);
  assert.equal(out.projectedRequest.mode,3);
  assert.equal(out.projectedRequest.disassociationTimer,0);
  for (const key of ['observedRequest','matchedResponse','targetReassociation','serviceContinuity'])
    assert.equal(out[key],null);
  return out.responseMarker;
}
function select(client,candidate) {
  assert.equal(candidate,1);
  assert(!requests.has(client));
  const [source,generation]=snapshot.stations[client-1], [target]=neighbors[client-1];
  assert.notEqual(source,target);
  const request={source,generation,target,at:now,events:['submitted','queued']};
  assert.equal(marker(request),'unset');
  requests.set(client,request);
}
for (const move of plan.load.moves) select(move.client,move.candidate);
for (const client of [2,4,6]) {
  const choice=plan.signal[client-1];
  assert.equal(choice.decision,'consider');
  select(client,choice.candidate);
}
function answer(at,client,status) {
  check(at,initial);
  const r=requests.get(client);
  assert.deepEqual(snapshot.stations[client-1].slice(0,2),[r.source,r.generation]);
  assert.equal(marker(r),'unset');
  r.events.push({source:'current',handlerReady:true,status});
  assert.equal(marker(r),status===0?'accepted':'refused');
}
answer(123,4,0);
answer(124,2,1);
requests.get(1).events.push({source:'other_station',handlerReady:true,status:1});
answer(125,6,0);
answer(126,1,0);
check(127,initial);
assert.equal(marker(requests.get(6)),'accepted');
assert.equal(marker(requests.get(2)),'refused');

// Hold the offered load and candidate samples fixed through the moves.
// Only confirmed occupancy changes can make the third client a balancing
// candidate and then remove that proposal. Never use the projected counts.
const replan=()=>planWindow(available,122).load;
assert.deepEqual(replan(),quiet(75));
expected[0]=[3,++generation,-58,1,1,true];
check(128,[2,2,3],[[1,1,3]]);
assert.deepEqual(replan(),quiet(60));
expected[3]=[1,++generation,-61,2,1,true];
check(129,[3,1,3],[[4,2,1]]);
for (const client of [1,4]) {
  const r=requests.get(client);
  assert.equal(marker(r),'accepted');
  assert.equal(snapshot.stations[client-1][0],r.target);
}
assert.deepEqual(replan(),proposal(3));
for (const at of [130,131]) {
  check(at,[3,1,3]);
  assert.deepEqual(replan(),proposal(3));
}
assert(!requests.has(3) && !requests.has(7));
expected[6]=[2,++generation,-57,3,1,false];
check(132,initial,[[7,3,2]]);
assert.deepEqual(replan(),quiet(75));
for (const at of [133,134]) {
  check(at,initial);
  assert.deepEqual(replan(),quiet(75));
}
assert.equal(cursor,snapshots.length);
console.log('Synthetic wired roaming passed. 3 APs, 7 clients, 3 confirmed moves.');
console.log('2 accepted and joined, 1 refused and stayed, 1 accepted and stayed, 1 legacy client moved independently.');
console.log('AP counts 3/2/2 -> 2/2/3 -> 3/1/3 -> 3/2/2. No live steering or hardware evidence.');
