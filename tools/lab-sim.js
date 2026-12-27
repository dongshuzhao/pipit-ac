// SPDX-License-Identifier: GPL-3.0-only
// Synthetic rehearsals only. No sockets, filesystem, credentials or device IDs in output.
'use strict';
const {createHash}=require('node:crypto');
const {iptv,roam}=require('./lab-plans');
const check=value=>{ if (!value) throw Error('Invalid simulation'); };
const int=(v,min,max)=>Number.isSafeInteger(v) && v>=min && v<=max;
const label=v=>typeof v==='string' && v.trim().length>0 && v.length<=128;
const slot=v=>typeof v==='string' && /^radio[12]_wlan[1-7]$/.test(v);

// Vendor 80 body. Physical port order is independent of the user-facing numbers.
function encodePorts(bits,values) {
  check(Array.isArray(values) && int(values.length,1,32) && int(bits,1,2**values.length-1));
  const data=Buffer.alloc(10+2*values.length);
  let enabled=0;
  data.writeUInt32BE(bits);
  data.writeUInt16BE(values.length,8);
  for (let i=0;i<values.length;i++) {
    const vlan=values[i];
    check(int(vlan,0,4094) && (!vlan || (bits & 2**i)));
    if (vlan) enabled+=2**i;
    data.writeUInt16BE(vlan,10+2*i);
  }
  data.writeUInt32BE(enabled,4);
  return data;
}

function decodePorts(data) {
  check(Buffer.isBuffer(data) && data.length>=10);
  const n=data.readUInt16BE(8);
  check(n<=32 && data.length===10+2*n);
  const bits=data.readUInt32BE();
  const values=Array.from({length:n},(_,i)=>data.readUInt16BE(10+2*i));
  check(encodePorts(bits,values).equals(data));
  return {bits,values};
}

function ports(plan) {
  const {order,previous,receivers}=plan;
  iptv(plan);
  check(Array.isArray(order) && int(order.length,1,32) && new Set(order).size===order.length &&
    order.every(port=>int(port,1,plan.ports)) && Array.isArray(previous) && previous.length===order.length);
  const next=previous.slice();
  let bits=0;
  for (const {port,vlan} of receivers) {
    const i=order.indexOf(port);
    check(i>=0);
    if (next[i]!==vlan) bits+=2**i;
    next[i]=vlan;
  }
  check(previous.every(v=>int(v,0,4094)));
  if (!bits) return {state:'unchanged'};
  function apply(old,target) {
    const body=encodePorts(bits,target.map((v,i)=>bits & 2**i ? v : 0));
    const decoded=decodePorts(body);
    return old.map((v,i)=>decoded.bits & 2**i ? decoded.values[i] : v);
  }
  const after=apply(previous,next);
  check(after.every((v,i)=>v===next[i]));
  return {state:'simulated',bodyBytes:10+2*order.length,changed:next.filter((v,i)=>v!==previous[i]).length,
    restored:apply(after,previous).every((v,i)=>v===previous[i])};
}

// Only explicit pairing attempts may advance. A restart loses consent.
function mesh({root,child,parents,events}) {
  check(label(root) && label(child) && root!==child && Array.isArray(parents) && parents.length<=128);
  const graph=new Map();
  for (const {node,parent} of parents) {
    check(label(node) && label(parent) && !graph.has(node) && node!==child);
    graph.set(node,parent);
  }
  const visited=new Set([child]);
  for (let node=root;node;node=graph.get(node)) {
    check(!visited.has(node));
    visited.add(node);
  }
  let state='idle', attempt=0, deadline=0, ignored=0;
  for (const e of events) {
    if (deadline && e.at>=deadline) { state='expired'; deadline=0; }
    if (e.op==='restart') { state='idle'; deadline=0; continue; }
    if (e.op==='discover' && e.node===child && e.role==='enrollee' &&
        ['idle','rejected','cancelled','expired'].includes(state)) {
      state='discovered'; attempt++; deadline=e.at+60;
    } else if (e.attempt!==attempt || e.node!==child || e.parent!==root) ignored++;
    else if (e.op==='select' && state==='discovered' && e.consent===true) state='pending';
    else if (e.op==='cancel' && deadline) { state='cancelled'; deadline=0; }
    else if (e.op==='reject' && state==='pending') { state='rejected'; deadline=0; }
    else if (e.op==='accept' && state==='pending') state='await_link';
    else if (e.op==='link' && ['await_link','wired'].includes(state)) { state='linked'; deadline=0; }
    else if (e.op==='wired' && state==='linked') state='wired';
    else if (e.op==='unpair' && ['wired','linked'].includes(state) && e.consent===true) state='idle';
    else ignored++;
  }
  return {state,attempt,ignored};
}

// Stop-and-wait transfer model. Generate each block locally and never open an image.
function firmware({device,image,size,events}) {
  check(label(device.id) && int(size,1,4*1024*1024));
  for (const k of ['model','revision','version']) check(label(device[k]) && label(image[k]));
  if (device.model!==image.model || device.revision!==image.revision) return {state:'incompatible'};
  if (device.version===image.version) return {state:'unchanged'};
  const expected=createHash('sha256'), received=createHash('sha256');
  const block=i=>Buffer.alloc(Math.min(1024,size-i*1024),i%251);
  const total=Math.ceil(size/1024);
  for (let i=0;i<total;i++) expected.update(block(i));
  let state='transfer', next=0, retries=0, consecutive=0, ignored=0, last=0;
  for (const e of events) {
    if (e.at-last>=(state==='rejoin'?300:30)) { state='timeout'; break; }
    if (e.op==='cancel') { state='cancelled'; break; }
    if (state==='rejoin') {
      if (e.op!=='rejoin' || e.id!==device.id || e.model!==device.model || e.revision!==device.revision) { ignored++; continue; }
      state=e.version===image.version?'verified':'version_mismatch';
      break;
    }
    if (e.op==='interrupt' && state==='transfer') state='interrupted';
    else if (e.op==='resume' && state==='interrupted' && e.index===next) state='transfer';
    else if (e.op==='ack' && state==='transfer' && int(e.index,0,total-1)) {
      if (e.index<next) { ignored++; continue; }
      if (e.index>next) { state='gap'; break; }
      const bytes=block(next++);
      if (e.corrupt===true) bytes[0]^=1;
      received.update(bytes);
      last=e.at;
      consecutive=0;
      if (next===total) {
        if (!received.digest().equals(expected.digest())) { state='corrupt'; break; }
        state='rejoin';
      }
    } else if (e.op==='retry' && state==='transfer' && e.index===next) {
      if (++consecutive>3) { state='retry_limit'; break; }
      retries++;
    } else ignored++;
  }
  return {state,blocks:next,total,retries,ignored};
}

// One client per trace. Acknowledgement is not evidence of changed association.
function client(plan) {
  const {kind,current,candidates,dwellSeconds,events}=plan;
  const guard=r=>label(r.instance) && label(r.ap) && int(r.generation,1,1e9) && label(r.session) &&
    slot(r.slot) && r.online===true && r.mapped===true && int(r.age,0,14) && r.singleLink===true;
  check(guard(current) && plan.consent===true && int(plan.sinceAction,0,1e9));
  if (plan.sinceAction<120) return {state:'cooldown'};
  let target;
  if (kind==='roam') {
    const decision=roam(plan);
    if (decision.decision!=='consider') return {state:decision.decision};
    target=candidates[decision.candidate-1];
    check(slot(target.slot) && label(target.session));
  } else if (kind==='band') {
    check(Array.isArray(candidates) && candidates.length===1 && int(dwellSeconds,0,1e9));
    target=candidates[0];
    if (dwellSeconds<60 || current.slot[5]!=='1' || !slot(target.slot) || target.slot[5]!=='2' ||
        target.session!==current.session || target.ap!==current.ap || !label(current.ssid) ||
        !label(current.security) || !int(current.vlan,0,4094) || target.ssid!==current.ssid ||
        target.security!==current.security || target.vlan!==current.vlan || target.online!==true ||
        target.mapped!==true || target.admitted!==true || !int(target.age,0,14) ||
        !int(target.rssi,-65,-1) || !int(target.load,0,79)) return {state:'stay'};
  }
  let state='pending', ignored=0, ack=false;
  for (const e of events) {
    if (e.at>=15) { state='timeout'; break; }
    if (e.op==='tick') continue;
    if (e.op==='restart' || e.instance!==current.instance) { state='stale'; break; }
    if (e.op==='join' && int(e.generation,current.generation+1,1e9)) {
      state=target && e.ap===target.ap && e.slot===target.slot && e.session===target.session &&
        e.mapped===true ? 'moved':'superseded';
      break;
    }
    if (e.ap===current.ap && e.session!==current.session) { state='stale'; break; }
    if (e.generation!==current.generation || e.ap!==current.ap ||
        e.session!==current.session || e.slot!==current.slot) { ignored++; continue; }
    if (e.op==='reject') { state='rejected'; break; }
    if (e.op==='ack') ack=true;
    else if (e.op==='leave') {
      if (!target) { state='departed'; break; }
      state='await_join';
    } else ignored++;
  }
  return {state,ack,ignored};
}

// Model an individual radio with a verified alternate management path.
function radio({index,enabled,observed,management,backhaul,alternate,events}) {
  check(int(index,1,2) && typeof enabled==='boolean' && typeof observed==='boolean');
  if (enabled===observed) return {state:'unchanged'};
  if (!enabled && (management!==false || backhaul!==false || alternate!==true)) return {state:'protected'};
  let state='pending',ack=false;
  for (const e of events) {
    if (e.at>=30) { state='timeout'; break; }
    if (e.op==='restart') { state='stale'; break; }
    if (e.index!==index) continue;
    if (e.op==='ack') ack=true;
    if (e.op==='reject') { state='rejected'; break; }
    if (e.op==='report' && typeof e.enabled==='boolean') {
      state=e.enabled===enabled?'matched':'different';
      break;
    }
  }
  return {state,ack};
}

// Independent per-slot and per-direction token buckets. Time in ms,
// decimal kbit/s == bits/ms. One second of burst capacity.
function limits({wlans,events}) {
  check(Array.isArray(wlans) && int(wlans.length,1,14));
  const buckets=new Map();
  for (const row of wlans) {
    check(slot(row.slot) && !buckets.has(row.slot));
    const pair={};
    for (const dir of ['up','down']) {
      const rate=row[dir];
      check(int(rate,1,10000000));
      pair[dir]={rate,at:0,bits:rate*1000};
    }
    buckets.set(row.slot,pair);
  }
  let passed=0,dropped=0;
  for (const e of events) {
    check(buckets.has(e.slot) && ['up','down'].includes(e.op) && int(e.bytes,1,65535));
    const b=buckets.get(e.slot)[e.op];
    b.bits=Math.min(b.rate*1000,b.bits+b.rate*Math.min(1000,e.at-b.at));
    b.at=e.at;
    if (e.bytes*8>b.bits) dropped+=e.bytes;
    else { passed+=e.bytes; b.bits-=e.bytes*8; }
  }
  return {passed,dropped};
}

function simulate(plan) {
  const {kind,events=[]}=plan;
  check(Array.isArray(events) && events.length<=16384);
  const actions={
    firmware:['ack','resume','interrupt','retry','rejoin','cancel'],
    mesh:['discover','select','accept','reject','cancel','link','wired','unpair','restart'],
    radio:['ack','reject','report','restart'],
    limits:['up','down'],iptv:[]
  };
  const clientOps=['ack','leave','join','reject','restart'];
  const allowed=['roam','band','disconnect'].includes(kind)?clientOps:actions[kind];
  check(Array.isArray(allowed));
  let last=0;
  for (const e of events) {
    check(int(e.at,last,1e9) && (allowed.includes(e.op) || (e.op==='tick' && !['limits','iptv'].includes(kind))));
    last=e.at;
  }
  const cases={mesh,firmware,iptv:ports,roam:client,band:client,disconnect:client,radio,limits};
  check(typeof kind==='string' && Object.hasOwn(cases,kind));
  return cases[kind]({...plan,events});
}

module.exports={simulate,encodePorts,decodePorts};
