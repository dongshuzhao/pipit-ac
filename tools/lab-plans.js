// SPDX-License-Identifier: GPL-3.0-only
// Offline plans. Only the explicit replacement export writes private files.
'use strict';
const fs=require('node:fs');
const path=require('node:path');

function check(value) {
  if (!value) throw Error('Invalid plan');
}
const integer=(n,min,max)=>Number.isSafeInteger(n) && n>=min && n<=max;
const mac=s=>typeof s==='string' && /^[\da-f][02468ace](:[\da-f]{2}){5}$/.test(s) && /[1-9a-f]/.test(s);

// Estimates compare simultaneous observations of the same client. Load is
// a modest penalty. The signal threshold and minimum gain are hard gates.
function roam({current,candidates,dwellSeconds}) {
  check(Array.isArray(candidates) && candidates.length<=512 && integer(dwellSeconds,0,1e9));
  const usable=r=>r?.online===true && r.mapped===true && mac(r.ap) &&
    integer(r.age,0,14) && integer(r.rssi,-110,-1) && integer(r.load,0,100) &&
    typeof r.ssid==='string' && r.ssid.length && integer(r.vlan,0,4094) &&
    typeof r.security==='string' && r.security.length;
  if (!usable(current)) return {decision:'insufficient_evidence'};
  if (dwellSeconds<60) return {decision:'hold'};
  if (current.rssi>=-70) return {decision:'healthy'};
  const score=r=>10*r.rssi-r.load;
  let best=null;
  candidates.forEach((r,i)=>{
    if (!usable(r) || r.ap===current.ap || r.ssid!==current.ssid ||
        r.security!==current.security || r.vlan!==current.vlan ||
        r.admitted!==true || r.load>=90 || r.rssi<-67 || r.rssi-current.rssi<8) return;
    const gain=score(r)-score(current);
    if (gain>=50 && (!best || gain>best.gain)) best={candidate:i+1,gain};
  });
  return best ? {decision:'consider',...best} : {decision:'stay'};
}

// One receiver VLAN per dedicated access port. No switch numbering is
// inferred from a catalog or a capability bit.
function iptv({ports,uplink,management,protectedPorts=[],receivers}) {
  check(integer(ports,2,64) && integer(uplink,1,ports) && integer(management,1,ports));
  const used=new Set([uplink,management]);
  check(Array.isArray(protectedPorts) && Array.isArray(receivers) && receivers.length>0);
  for (const port of protectedPorts) {
    check(integer(port,1,ports));
    used.add(port);
  }
  const vlans=new Map();
  for (const {port,vlan} of receivers) {
    check(integer(port,1,ports) && !used.has(port) && integer(vlan,1,4094));
    used.add(port);
    if (!vlans.has(vlan)) vlans.set(vlan,[]);
    vlans.get(vlan).push(port);
  }
  return {receivers:receivers.length, groups:[...vlans.values()].map(members=>members.length),
    unused:ports-used.size};
}

function replacement({from,to,config,state,status},destination) {
  check(mac(from) && mac(to) && from!==to && Array.isArray(config) && state.version===2);
  const devices=state.devices, old=devices[from];
  check(old && !devices[to] && old.info.identity===from && old.info.base_mac===from);
  const find=id=>{
    const matches=status.devices.filter(d=>d.identity===id);
    check(matches.length===1);
    return matches[0];
  };
  const source=find(from), target=find(to);
  check(source.status==='adopted' && source.connected===false && target.status==='pending' &&
    target.base_mac===to && target.connected===false && target.model && target.hardware);
  for (const key of ['model','hardware'])
    check(typeof target[key]==='string' && old.info[key]===source[key] && source[key]===target[key]);
  const src=source.capabilities, dst=target.capabilities;
  if (src?.model_id!=null && dst?.model_id!=null) check(src.model_id===dst.model_id);
  for (const caps of [src,dst]) if (caps?.hardware) check(caps.hardware===target.hardware);
  check(Array.isArray(old.profiles) && old.profiles.includes('default'));
  const rows=structuredClone(config), staged=structuredClone(state);
  let networks=0, radios=0, controllers=0;
  for (const row of rows) {
    const type=row['.type']??row.type;
    if (type==='controller') { controllers++; row.discovery_only='1'; }
    else if (type==='radio') {
      const ap=(row.ap||'').toLowerCase();
      check(ap!==to);
      if (ap===from) { row.ap=to; radios++; }
    } else if (type==='wlan') {
      if (row.aps==null) continue;
      const ids=(Array.isArray(row.aps)?row.aps:[row.aps]).map(s=>s.toLowerCase());
      check(!ids.includes(to));
      if (ids.includes(from)) {
        row.aps=ids.map(id=>id===from?to:id);
        networks++;
      }
    } else check(false);
  }
  check(controllers===1);
  delete staged.devices[from];
  staged.devices[to]={
    info:{identity:to,base_mac:to,model:target.model,hardware:target.hardware},
    driver:'probe',profiles:old.profiles,name:old.name,led:old.led,country:old.country,
    managed_slots:[],managed_wireless:false
  };
  if (destination) {
    fs.mkdirSync(destination,{mode:0o700});
    for (const [name,data] of [['config.json',rows],['native.json',staged]])
      fs.writeFileSync(path.join(destination,name),JSON.stringify(data)+'\n',{mode:0o600,flag:'wx'});
  }
  return {networks,radios,profiles:old.profiles.length,exported:!!destination};
}

// A hypothetical complete readback is supplied by the operator. Never
// treat the controller's own desired network list as AP self-reporting.
function reconcile({desired,observed,managed,complete=false,completed=0}) {
  const valid=s=>typeof s==='string' && /^radio[12]_wlan[1-7]$/.test(s);
  function index(rows) {
    check(Array.isArray(rows) && rows.length<=14);
    const entries=new Map();
    for (const r of rows) {
      check(valid(r.slot) && !entries.has(r.slot) && typeof r.ssid==='string' && r.ssid.length &&
        integer(r.vlan,0,4094) && [1,4].includes(r.security));
      entries.set(r.slot,r);
    }
    return entries;
  }
  const want=index(desired), seen=index(observed);
  check(Array.isArray(managed) && managed.every(valid) && typeof complete==='boolean');
  const owned=new Set(managed);
  function diff() {
    const remove=[],set=[],unknown=[],conflict=[];
    for (const [slot,actual] of seen) {
      if (!owned.has(slot)) {
        conflict.push(slot);
        continue;
      }
      const wanted=want.get(slot);
      if (!wanted || ['ssid','vlan','security'].some(k=>wanted[k]!==actual[k])) {
        remove.push(slot);
        if (wanted) set.push(slot);
      }
    }
    for (const slot of new Set([...want.keys(),...owned])) {
      if (seen.has(slot)) continue;
      if (!complete) unknown.push(slot);
      else if (want.has(slot)) set.push(slot);
    }
    return {steps:[...remove.sort().map(slot=>({op:'delete',slot})),
      ...set.sort().map(slot=>({op:'set',slot}))],unknown,conflict};
  }
  const plan=diff();
  check(integer(completed,0,plan.steps.length));
  for (const {op,slot} of plan.steps.slice(0,completed)) {
    if (op==='delete') seen.delete(slot);
    else { owned.add(slot); seen.set(slot,want.get(slot)); }
  }
  return {plan,afterInterruption:diff()};
}

module.exports={roam,iptv,replacement,reconcile};
