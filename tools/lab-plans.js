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

// One observation per destination in a window. Repeated reports are
// ambiguous even when only one of them passes the freshness checks.
function repeatedAPs(rows) {
  const seen=new Set(), repeated=new Set();
  for (const r of rows) {
    if (seen.has(r?.ap)) repeated.add(r?.ap);
    seen.add(r?.ap);
  }
  return repeated;
}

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
  const repeated=repeatedAPs(candidates);
  let best=null;
  candidates.forEach((r,i)=>{
    if (!usable(r) || repeated.has(r.ap) || r.ap===current.ap || r.ssid!==current.ssid ||
        r.security!==current.security || r.vlan!==current.vlan ||
        r.admitted!==true || r.load>=90 || r.rssi<-67 || r.rssi-current.rssi<8) return;
    const gain=score(r)-score(current);
    if (gain>=50 && (!best || gain>best.gain ||
        (gain===best.gain && r.ap<candidates[best.candidate-1].ap))) best={candidate:i+1,gain};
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

// One snapshot, one service across APs. Reserve capacity after each
// tentative move. Never estimate a neighbor signal from a local RSSI.
function balance({radios,clients,budget=3}) {
  check(Array.isArray(radios) && integer(radios.length,2,128) &&
    Array.isArray(clients) && clients.length<=1024 && integer(budget,1,32));
  const inventory=new Map(), seen=new Set(), counts=new Map();
  for (const r of radios) {
    check(mac(r.ap) && !inventory.has(r.ap) && integer(r.limit,1,4096) &&
      integer(r.clients,0,r.limit) && integer(r.load,0,100));
    inventory.set(r.ap,{...r});
  }
  const pressure=r=>Math.ceil(100*r.clients/r.limit);
  const peak=()=>Math.max(...[...inventory.values()].map(pressure));
  const before=peak(), options=[];
  for (const [i,c] of clients.entries()) {
    const src=inventory.get(c.current.ap);
    check(src && mac(c.client) && !seen.has(c.client) && integer(c.sinceAction,0,1e9) &&
      integer(c.dwellSeconds,0,1e9) && Array.isArray(c.candidates) && c.candidates.length<=128);
    seen.add(c.client);
    counts.set(src.ap,(counts.get(src.ap)||0)+1);
    check(counts.get(src.ap)<=src.clients);
    if (c.singleLink!==true || c.sinceAction<120 || c.dwellSeconds<60 || c.current.online!==true ||
        c.current.mapped!==true || !integer(c.current.age,0,14) || !integer(c.current.rssi,-110,-1) ||
        !integer(c.current.vlan,0,4094) || !['ssid','security'].every(k=>
          typeof c.current[k]==='string' && c.current[k].length)) continue;
    const repeated=repeatedAPs(c.candidates);
    for (const [j,r] of c.candidates.entries()) {
      if (!r || repeated.has(r.ap)) continue;
      const dst=inventory.get(r.ap);
      if (!dst || src===dst || dst.load>=80 || !integer(r.rssi,-67,-1) || r.rssi<c.current.rssi-3 ||
          r.online!==true || r.mapped!==true || r.admitted!==true || !integer(r.age,0,14) ||
          ['ssid','security','vlan'].some(k=>r[k]!==c.current[k])) continue;
      options.push({src,dst,i,j,rssi:r.rssi,key:c.client+dst.ap});
    }
  }
  const used=new Set(), moves=[];
  while (moves.length<budget) {
    let best=null,score=0;
    for (const o of options) {
      const {src,dst,i,rssi}=o;
      if (used.has(i) || pressure(src)<75 || dst.clients>=dst.limit) continue;
      const gap=pressure(src)-pressure(dst);
      const after=Math.ceil(100*(dst.clients+1)/dst.limit);
      if (gap<20 || after>=pressure(src) || after>80) continue;
      const gain=gap*100+rssi-dst.load;
      if (gain>score || (best && gain===score && o.key<best.key)) { best=o; score=gain; }
    }
    if (!best) break;
    best.src.clients--;
    best.dst.clients++;
    used.add(best.i);
    moves.push({client:best.i+1,candidate:best.j+1});
  }
  return {before,after:peak(),moves};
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
  // Prevent a second identity claiming either physical device.
  for (const row of status.devices)
    if (row!==source && row!==target) check(![from,to].includes(row.base_mac));
  check(!source.base_mac || source.base_mac===from);
  check(!state.devices[to] && !Object.values(devices).some(row=>row.info.base_mac===to));
  const src=source.capabilities, dst=target.capabilities;
  if (src?.model_id!=null && dst?.model_id!=null) check(src.model_id===dst.model_id);
  for (const caps of [src,dst]) if (caps?.hardware) check(caps.hardware===target.hardware);
  check(Array.isArray(old.profiles) && old.profiles.includes('default'));
  if (old.ap_group!==undefined)
    check(typeof old.ap_group==='string' && /^g[1-9]\d{0,9}$/.test(old.ap_group) &&
      typeof state.ap_groups?.names?.[old.ap_group]==='string');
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
      check(ids.every(mac) && new Set(ids).size===ids.length && !ids.includes(to));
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
    ...(old.ap_group!==undefined ? {ap_group:old.ap_group} : {}),
    managed_slots:[],managed_wireless:false
  };
  if (destination) {
    const original=structuredClone(config);
    for (const row of original)
      if ((row['.type']??row.type)==='controller') row.discovery_only='1';
    fs.mkdirSync(destination,{mode:0o700});
    fs.mkdirSync(path.join(destination,'rollback'),{mode:0o700});
    for (const [name,data] of [['rollback/config.json',original],['rollback/native.json',state],
      ['config.json',rows],['native.json',staged]])
      fs.writeFileSync(path.join(destination,name),JSON.stringify(data)+'\n',{mode:0o600,flag:'wx'});
  }
  return {networks,radios,profiles:old.profiles.length,exported:!!destination};
}

// A hypothetical complete readback is supplied by the operator. Never
// treat the controller's own desired network list as AP self-reporting.
function reconcile({desired,observed,managed,complete=false,completed=0,readback}) {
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
  const result={plan,afterInterruption:diff()};
  // Independent post-restart observations supersede simulated ACKs.
  // Never transfer ownership from a report alone.
  if (readback!==undefined) {
    check(typeof readback.complete==='boolean');
    const rows=index(readback.observed);
    seen.clear();
    for (const [key,row] of rows) seen.set(key,row);
    complete=readback.complete;
    result.retry=diff();
  }
  return result;
}

module.exports={balance,roam,iptv,replacement,reconcile};
