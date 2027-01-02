// SPDX-License-Identifier: GPL-3.0-only
// Host-side only. Never echo a remote string, SSH diagnostic or packet body.
'use strict';
const fs = require('node:fs');
const { isIP } = require('node:net');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { summarize } = require('./lab-pcap');
const { preflight, sharedScope } = require('../luci-app-pipit/htdocs/luci-static/resources/pipit/roaming');

const pick = (v, choices) => choices.includes(v) ? v : null;
const number = n => Number.isSafeInteger(n) ? n : null;
const slot = v => typeof v === 'string' && /^radio[12]_wlan[1-7]$/.test(v) ? v : null;
const outcome = v => pick(v, ['waiting','pending','confirmed','observing','failed','timed_out','idle','sent']);

const version = v => pick(v, ['DTLSv1','DTLSv1.0','DTLSv1.2','DTLSv1.3']);

function attempt(h) {
  if (!h) return undefined;
  return {
    attempt: number(h.attempt),
    state: pick(h.state, ['pending','established','failed']),
    stage: pick(h.stage, ['client_hello','cookie','server_hello','certificate','key_exchange','finished']),
    client_version: version(h.client_version),
    elapsed_ms: number(h.elapsed_ms), retransmits: number(h.retransmits),
    reason: pick(h.reason, ['protocol_version','no_protocols','no_shared_cipher','signature',
      'certificate','cookie','peer_alert','transport','timeout','replaced','handshake']),
    alert: number(h.alert), alert_from: pick(h.alert_from, ['ap','controller'])
  };
}

function diagnostics(d) {
  if (!d) return undefined;
  return {
    attempts: number(d.attempts), failures: number(d.failures), timeouts: number(d.timeouts),
    current: attempt(d.current), last_failure: attempt(d.last_failure)
  };
}

// This only compares a local file and private inventory against a separately
// supplied reference. There is no image parser, transfer or install action.
async function imageCheck(path, manifest, status) {
  const { model, model_id, hardware, bytes, sha256 } = manifest;
  if (typeof model !== 'string' || !model.trim() || !number(model_id) || model_id<1 ||
      model_id>0xffffffff || typeof hardware!=='string' || !/^\d+\.\d+$/.test(hardware) ||
      !number(bytes) || bytes<1 || typeof sha256!=='string' || !/^[a-f0-9]{64}$/i.test(sha256) ||
      !Array.isArray(status.devices)) throw Error();
  const file = fs.statSync(path);
  if (!file.isFile()) throw Error();
  const sizeMatch = file.size === bytes;
  let digestMatch = null;
  if (sizeMatch) {
    const hash = require('node:crypto').createHash('sha256');
    for await (const chunk of fs.createReadStream(path)) hash.update(chunk);
    digestMatch = hash.digest('hex') === sha256.toLowerCase();
  }
  const matches = status.devices.filter(d => d.status==='adopted' && d.connected===true &&
    d.capabilities?.source==='join' && d.capabilities.model_id===model_id &&
    d.capabilities.hardware===hardware && d.model===model && d.hardware===hardware).length;
  return { sizeMatch, digestMatch, matchingDevices:matches };
}

// Replay one uninterrupted local watch stream. Do not infer transitions
// between snapshots, across a departure or across a sequence gap.
function movements(input) {
  const live = new Map();
  const out = { apChanges:0, bandChanges:0, networkChanges:0, returnsWithin30s:0 };
  let instance, seq;
  const valid = v => typeof v==='string' && v.length>0;
  function binding(b) {
    if (!valid(b.mac) || !valid(b.ap) || !slot(b.slot) || !valid(b.ssid) ||
        number(b.vlan)===null || !(number(b.generation)>0) ||
        number(b.joined_ms)===null || b.joined_ms<0) throw Error();
    return { ap:b.ap, slot:b.slot, ssid:b.ssid, vlan:b.vlan, generation:b.generation, time:b.joined_ms };
  }
  for (const line of input.trimEnd().split('\n')) {
    const e = JSON.parse(line);
    if (!valid(e.instance) || number(e.sequence)===null || e.sequence<0) throw Error();
    if (!instance) {
      if (e.type!=='snapshot' || !Array.isArray(e.associations)) throw Error();
      instance=e.instance;
      seq=e.sequence;
      for (const b of e.associations) {
        if (live.has(b.mac)) throw Error();
        live.set(b.mac,binding(b));
      }
      continue;
    }
    if (instance!==e.instance) throw Error();
    if (e.type==='heartbeat') {
      if (seq!==e.sequence) throw Error();
      continue;
    }
    if (e.sequence!==++seq) throw Error();
    const old=live.get(e.mac);
    if (e.type==='leave') {
      if (!old || old.generation!==e.generation || old.ap!==e.ap || old.slot!==e.slot) throw Error();
      live.delete(e.mac);
      continue;
    }
    const next=binding(e);
    if (e.type==='join') {
      if (old) throw Error();
    } else {
      if (!old || e.previous_generation!==old.generation || next.generation<=old.generation ||
          next.time<old.time) throw Error();
      const changed=old.ap!==next.ap || old.slot!==next.slot;
      if (e.type!==(changed?'move':'refresh')) throw Error();
      if (changed && (e.previous_ap!==old.ap || e.previous_slot!==old.slot)) throw Error();
      if (old.ssid!==next.ssid || old.vlan!==next.vlan) {
        out.networkChanges++;
      } else {
        if (old.slot[5]!==next.slot[5]) out.bandChanges++;
        if (old.ap!==next.ap) {
          out.apChanges++;
          if (old.from===next.ap && next.time-old.crossed<=30000) out.returnsWithin30s++;
          next.from=old.ap;
          next.crossed=next.time;
        } else {
          next.from=old.from;
          next.crossed=old.crossed;
        }
      }
    }
    live.set(e.mac,next);
  }
  return out;
}

// Count distinct online APs, never radios. A shared band alone is
// insufficient to establish a compatible backhaul or a physical edge.
function meshInventory(devices) {
  const online=new Set(), low=new Set(), high=new Set();
  for (const d of devices) {
    const caps=d.capabilities;
    if (d.connected!==true || d.status!=='adopted' || caps?.source!=='join' ||
        caps.mesh!==true) continue;
    online.add(d.identity);
    for (const radio of caps.radios || []) {
      if (radio.band_ghz==='2.4') low.add(d.identity);
      if (radio.band_ghz==='5') high.add(d.identity);
    }
  }
  return { reported:online.size, with2GHz:low.size, with5GHz:high.size };
}

function indicators(d) {
  const caps=d.capabilities;
  const source=pick(caps?.source,['join','discovery']);
  const flags={source};
  for (const key of ['mesh','trunk','cloud_upgrade','large_fw_upgrade'])
    flags[key]=source && typeof caps[key]==='boolean' ? caps[key] : null;
  return flags;
}

// Received vendor envelopes only. Retransmissions and rejected bodies
// can contribute here. Check active bindings and journal entries separately.
function receivedElements(d, types) {
  return Object.fromEntries(types.map(k=>{
    const count=number(d.vendor_elements?.[k]);
    return [k,count!==null && count>=0 ? count : null];
  }));
}

// Keep only the bounded numeric fields emitted by the two AP report readers.
// Zero rows is an observation. No fresh sample is unknown.
function neighborReports(d) {
  const reports=d.neighbor_reports;
  if (d.connected!==true || !Array.isArray(reports) || reports.length>16) return null;
  const uint=(v,max)=>Number.isInteger(v) && v>=0 && v<=max;
  const signed=v=>Number.isInteger(v) && v>=-128 && v<=127?v:null;
  const result=[];
  for (const r of reports) {
    const trigger=r?.element===88;
    if ((!trigger && r?.element!==93) || !uint(r.age,119) || !uint(r.radio,trigger?255:31)) continue;
    const rows=trigger?r.station_rows:r.neighbor_rows;
    const populated=trigger?r.with_neighbors:r.with_samples;
    const entries=trigger?r.observations:r.samples;
    if (!uint(rows,trigger?200:32) || !uint(populated,rows) ||
        !uint(entries,populated*(trigger?12:255)) || entries<populated) continue;
    const haveSignal=trigger?rows:entries;
    const sample={element:r.element,radio:r.radio,age:r.age,
      rssi_min:haveSignal?signed(r.rssi_min):null,rssi_max:haveSignal?signed(r.rssi_max):null};
    if (trigger) {
      // Old status and inconsistent counts cannot establish even a zero.
      const {source_match,source_elsewhere,source_unknown}=r;
      const valid=[source_match,source_elsewhere,source_unknown].every(v=>uint(v,rows)) &&
        source_match+source_elsewhere+source_unknown===rows;
      sample.source_match=valid?source_match:null;
      sample.source_elsewhere=valid?source_elsewhere:null;
      sample.source_unknown=valid?source_unknown:null;
    }
    result.push(trigger ? {...sample,load_pct:uint(r.load_pct,100)?r.load_pct:null,
      noise_floor:signed(r.noise_floor),station_rows:rows,with_neighbors:populated,observations:entries} :
      {...sample,neighbor_type:uint(r.neighbor_type,255)?r.neighbor_type:null,
       neighbor_rows:rows,with_samples:populated,samples:entries});
  }
  return result.length?result:null;
}

// Compare the controller's last mapped change with the LuCI filters.
// Never expose the previous AP identifier or infer a move from two polls.
function lastMove(d,c) {
  const m=c.movement;
  if (d.connected!==true || d.status!=='adopted' || c.mapped!==true || c.evidence!=='join' ||
      !slot(c.slot) || !slot(m?.slot) || typeof m.ap!=='string' || !m.ap ||
      !Number.isSafeInteger(m.age) || m.age<0 || !Number.isSafeInteger(m.count) || m.count<1 ||
      (m.ap===d.identity && m.slot===c.slot)) return;
  return {scope:m.ap===d.identity ? 'within_ap' : 'between_aps', age:m.age};
}

// Never forward identifiers, cursors, free text or firmware result values.
function journalSummary(j) {
  if (!j || j.capacity!==1024 || number(j.newest)===null || j.newest<0 ||
      j.retained!==Math.min(j.newest,j.capacity) || j.evicted!==j.newest-j.retained ||
      j.oldest!==(j.retained?j.evicted+1:0)) return null;
  return {capacity:j.capacity,retained:j.retained,evicted:j.evicted};
}
// Only report state totals. Exclude identity, instance, absolute times
// and the time series itself from the shareable result.
const activityLimit=8192;
function activityPage(input) {
  const bad={status:'unsupported'};
  if (input.length>activityLimit) return bad;
  let p;
  try { p=JSON.parse(input); } catch { return bad; }
  const completed={connected:0,interrupted:0,offline:0,unknown:0};
  const state=s=>pick(s,Object.keys(completed));
  if (typeof p?.identity!=='string' || !p.identity || typeof p.instance!=='string' || !p.instance || p.error ||
      number(p.as_of)===null || p.as_of<1704067200 || p.as_of>=253402214400 ||
      p.start!==(Math.floor(p.as_of/3600)-336)*3600 ||
      !Array.isArray(p.hours) || p.hours.length!==336 || !p.hours.every(state) ||
      !state(p.current) || !state(p.now) || p.now==='interrupted' ||
      !(p.current==='unknown' || p.current===p.now || (p.current==='interrupted' && p.now!=='unknown'))) return bad;
  for (const key of p.hours) completed[key]++;
  return {status:'decoded',completed,partial:p.current,now:p.now};
}

const journalLimit=512+64*512;
function journalPage(input) {
  const bad={status:'unsupported'};
  if (input.length>journalLimit) return bad;
  let p;
  try { p=JSON.parse(input); } catch { return bad; }
  const summary=journalSummary(p);
  if (!summary || !Array.isArray(p.events) || p.events.length>64 ||
      number(p.snapshot)===null || p.snapshot<0 || p.snapshot>p.newest ||
      number(p.lost)===null || p.lost<0 || p.lost>p.capacity || p.gap!==(p.lost>0) ||
      typeof p.stale!=='boolean' || typeof p.next!=='string' ||
      (p.stale ? p.snapshot!==0 : !p.snapshot && p.newest)) return bad;
  const floor=Math.max(1,p.snapshot-p.capacity+1);
  const overwritten=Math.max(0,p.oldest-floor);
  if (p.events.length) {
    if (p.lost!==overwritten) return bad;
  } else if (p.next || p.lost>Math.min(overwritten,p.snapshot) || (p.snapshot && !p.lost)) {
    return bad;
  }
  const categories={controller:0,ap:0,wlan:0,client:0,signal:0,admission:0};
  const counts={joins:0,moves:0,departures:0,samples:0,signal_ends:0,signal_expiries:0,allowed:0,refused:0};
  const selected=new Map([['client.join','joins'],['client.move','moves'],
    ['client.departure','departures'],['client.sample','samples'],
    ['client.signal_end','signal_ends'],['client.signal_expired','signal_expiries'],
    ['admission.allowed','allowed'],['admission.refused','refused']]);
  let previous;
  for (const e of p.events) {
    if (number(e?.sequence)===null || e.sequence<1 || e.sequence<p.oldest ||
        e.sequence>p.snapshot || (previous && previous!==e.sequence+1) ||
        !pick(e.category,Object.keys(categories)) || typeof e.code!=='string' ||
        !e.code.startsWith(e.category+'.')) return bad;
    previous=e.sequence;
    categories[e.category]++;
    const name=selected.get(e.code);
    if (name) counts[name]++;
  }
  if (Boolean(p.next)!==(previous>p.oldest)) return bad;
  return {status:'decoded',...summary,returned:p.events.length,more:!!p.next,
    stale:p.stale,gap:p.gap,lost:p.lost,categories,counts};
}

// Rebuild from an allowlist. A missing or partial report is not three clear bits.
function joinFlags(d) {
  const r=d.roaming_join;
  if (d.connected!==true || d.status!=='adopted' ||
      ![r?.ft18,r?.control25,r?.extra53].every(v=>typeof v==='boolean')) return null;
  return {ft18:r.ft18,control25:r.control25,extra53:r.extra53};
}

// Recompute provenance from bounded observations. Never copy arbitrary status fields.
function ethernetPorts(d, status) {
  const ports=d.ethernet_ports;
  if (status.stale || status.error || d.awaiting_discovery===true ||
      !ports || typeof ports!=='object' || Array.isArray(ports)) return null;
  const read=v=>v==null ? null : v==='duplicate' || (Number.isInteger(v) && v>=0 && v<=255) ? v : 'invalid';
  const current=status.discovery_only===false && d.connected===true && d.status==='adopted';
  const join=current ? read(ports.join) : null;
  const mismatch=ports.profile_conflict===true;
  const discovery=read(ports.discovery), firmware=mismatch?null:read(ports.firmware);
  const evidence={join,discovery,firmware};
  const counts=Object.values(evidence).filter(Number.isInteger);
  const source=Object.keys(evidence).find(k=>Number.isInteger(evidence[k])) ?? null;
  return {...evidence,count:counts[0] ?? null,source,inferred:source!==null && source!=='join',
    conflict:new Set(counts).size>1,profile_conflict:mismatch,
    unsupported:counts.some(v=>v>4)};
}

// Local inventory only. Never include group names, IDs or AP identities.
function groupSummary(s) {
  if (!Array.isArray(s.ap_groups) || s.ap_groups.length>64) return null;
  const sizes=new Map();
  for (const row of s.ap_groups) {
    if (typeof row?.id!=='string' || !/^g[1-9]\d{0,9}$/.test(row.id) || sizes.has(row.id) ||
        typeof row.name!=='string' || !row.name.trim()) return null;
    sizes.set(row.id,0);
  }
  let unassigned=0;
  for (const ap of s.devices) {
    if (ap.status!=='adopted') continue;
    if (ap.ap_group==='default') unassigned++;
    else if (sizes.has(ap.ap_group)) sizes.set(ap.ap_group,sizes.get(ap.ap_group)+1);
    else return null;
  }
  return {unassigned,custom:[...sizes.values()].sort((a,b)=>b-a)};
}

// Current-session field observations are separate from command results.
// No settings, raw errors, AP/group names or free-form step labels.
function reloadWork(work) {
  if (!work || typeof work.current!=='boolean' || !Array.isArray(work.steps) || work.steps.length>64 ||
      !Array.isArray(work.channels??[]) || (work.channels?.length||0)>2) return null;
  return {
    current:work.current, previous:work.previous===true,
    reason:pick(work.reason,['passive','probe','offline','unchanged','checkpoint']),
    steps:work.steps.map(s=>({op:pick(s?.op,['set','delete','country','wireless','led']),
      slot:slot(s?.slot), state:pick(s?.state,['queued','sent','acknowledged','failed','skipped','unknown'])})),
    channels:work.current ? (work.channels||[]).map(c=>({
      radio:pick(c?.radio,[1,2]),match:typeof c?.match==='boolean'?c.match:null
    })) : []
  };
}

function observer() {
  const aps = new Map(), clients = new Map();
  let instance, epoch = 0;
  function alias(map, id) {
    if (typeof id !== 'string' || !id) throw Error();
    if (!map.has(id)) map.set(id, map.size + 1);
    return map.get(id);
  }
  return function snapshot(s) {
    if (typeof s.discovery_only !== 'boolean' || !Array.isArray(s.devices) ||
        !Number.isSafeInteger(s.counters.discovery_requests) ||
        !Number.isSafeInteger(s.counters.discovery_responses)) throw Error();
    if (!epoch || s.instance !== instance) {
      instance = s.instance;
      epoch++;
    }
    const counts = new Map();
    for (const {source_ip: ip} of s.devices)
      if (typeof ip === 'string' && isIP(ip)) counts.set(ip,(counts.get(ip)||0)+1);
    const check=preflight(s);
    const endpoint=row=>({ap:alias(aps,s.devices[row.device].identity),slot:slot(row.slot)});
    return {
      controller: epoch, ipv6:s.ipv6===true, history_error:s.history_error===true, passive: s.discovery_only,
      meshInventory: meshInventory(s.devices),
      apGroups: groupSummary(s),
      allowlist_active: s.allowlist_active === true,
      temporary_blocks: Array.isArray(s.temporary_blocks) ? s.temporary_blocks.length : 0,
      journal: journalSummary(s.journal),
      requests: s.counters.discovery_requests, replies: s.counters.discovery_responses,
      reload: pick(s.config_reload?.result, ['accepted','failed']),
      devices: s.devices.map(d => ({
        model_source: d.model_source == null ?
          (d.model ? 'reported' : d.discovery_model_hint ? 'inferred_discovery' : 'unknown') :
          pick(d.model_source,['reported','join_apdb','discovery_apdb','inferred_discovery','conflict']) || 'unknown',
        model_conflict: d.model_conflict === true,
        invalid_model_name: d.invalid_model_name === true,
        name_source: typeof d.name_automatic==='boolean' ? (d.name_automatic?'automatic':'manual') : 'unknown',
        recent_unsaved_deletes: (Array.isArray(s.events) ? s.events : [])
          .filter(e => e?.identity === d.identity && e?.title === 'WLAN deletion acknowledged but not saved')
          .map(e => slot(e.slot)).filter(Boolean),
        ap: alias(aps, d.identity), adopted: d.status === 'adopted',
        driver: pick(d.driver, ['probe','legacy','modern']),
        reload_work: reloadWork(d.reload_work),
        phase: pick(d.phase, ['dtls','join','configure','change_state','run']),
        connected: d.connected === true,
        session: d.connected === true ? number(d.session) : null,
        address_family: counts.has(d.source_ip) ? isIP(d.source_ip) : null,
        shared_address: counts.get(d.source_ip) > 1,
        awaiting_discovery: d.awaiting_discovery === true,
        indicators: indicators(d),
        neighborReports: neighborReports(d),
        roamingJoin: s.discovery_only ? null : joinFlags(d),
        stationElements: receivedElements(d,[2,3]),
        roamingElements: receivedElements(d,[87,88,89,92,93,123,124,135,136,155,156,157]),
        transport: version(d.transport?.version), cipher_id: number(d.transport?.cipher_id),
        dtls: diagnostics(d.dtls),
        apply: outcome(d.apply_status), provisioning: outcome(d.provision_status),
        scheduled_off: Array.isArray(d.scheduled_off) ? d.scheduled_off.map(slot) : [],
        schedule_deferred: d.schedule_deferred===true,
        recovery: d.recovery ? {ready:d.recovery.ready===true,
          set:d.recovery.set.map(slot),delete:d.recovery.delete.map(slot)} : null,
        declined_requests: number(d.declined_requests),
        provision_failure: d.provision_failure ? {
          step: pick(d.provision_failure.step,['set','delete','country','wireless','led','width_unverified']),
          slot: slot(d.provision_failure.slot), code: number(d.provision_failure.code),
          completed: number(d.provision_failure.completed), skipped: number(d.provision_failure.skipped)
        } : null,
        ethernet_ports: ethernetPorts(d,s),
        capability_source: pick(d.capabilities?.source,['join','discovery']),
        invalid_capabilities: number(d.invalid_capabilities),
        rate_samples: Array.isArray(d.rate_history) ? d.rate_history.length : 0,
        reconciliation: Array.isArray(d.reconciliation) ? d.reconciliation.map(r=>({
          slot:slot(r.slot),desired:r.desired===true,action:pick(r.action,['set','delete']),
          result:outcome(r.result),reported_clients:number(r.reported_clients)
        })) : [],
        power_levels: Array.isArray(d.radios) ? d.radios.map(r=>{
          const n=Number(r?.configured_power);
          return Number.isInteger(n) && n>=1 && n<=10 ? n : null;
        }) : [],
        channel_checks: Array.isArray(d.radios) ? d.radios.filter(r=>typeof r?.channel_match==='boolean')
          .map(r=>({radio: number(r.radio), match: r.channel_match})) : [],
        multi_link: Array.isArray(d.multi_link_requests) ? {
          requests: d.multi_link_requests.length,
          links: d.multi_link_requests.reduce((n,r)=>n+(Array.isArray(r?.links) ? r.links.length : 0),0)
        } : null,
        statistics: d.statistics ? {
          age: number(d.statistics.age),
          radios: number(d.statistics.radios?.length),
          wlans: number(d.statistics.wlans?.length)
        } : null,
        retries: number(d.retries), code: number(d.result_code),
        slots: Object.entries(d.apply_slots || {}).map(([name, result]) => ({
          slot: slot(name), op: pick(result.op, ['set','delete']),
          state: outcome(result.state), code: number(result.code)
        })),
        stations: d.stations.map(c => ({
          signal_age: number(c.signal_age), moves: number(c.movement?.count), previous_slot: slot(c.movement?.slot),
          ...(c.evidence==='join' && c.element===2 && c.mapped===true &&
              Number.isSafeInteger(c.radio_presence_age) && c.radio_presence_age>=0 ?
            {radio_presence_age:c.radio_presence_age,slot_report_age:number(c.age)} : {}),
          last_move: lastMove(d,c), alternative_slot: slot(c.alternative_slot),
          client: alias(clients, c.mac), slot: slot(c.slot), mapped: c.mapped === true,
          ...(c.element===51 && c.evidence==='sample' && c.mapped===false && !c.slot ?
            {reported_radio:pick(c.reported_radio,[1,2]),
             slot_hint:slot(c.slot_hint)?.[5]===String(pick(c.reported_radio,[1,2])) ? slot(c.slot_hint) : null} : {}),
          evidence: pick(c.evidence, ['join','sample','left'])
        }))
      })),
      // Resolve positions only against this sample, then use the same
      // anonymous aliases as devices. Never include the network or profile.
      roamingPreflight:check ? {
        state:check.state,
        groups:check.groups.map(group=>group.map(endpoint)),
        issues:check.issues.map(row=>({...endpoint(row),reason:row.reason}))
      } : null
    };
  };
}

async function watch(host, seconds) {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(host) ||
      !Number.isInteger(seconds) || seconds < 1 || seconds > 3600) throw Error();
  const snapshot = observer(), start = performance.now();
  let previous, state, samples = 0, errors = 0;
  const elapsed = () => Math.round((performance.now() - start) / 1000);
  do {
    const result = spawnSync('ssh', ['-T', '-oBatchMode=yes', '-oConnectTimeout=4',
      '-oStrictHostKeyChecking=yes', '-oClearAllForwardings=yes', 'root@' + host,
      'pipit-ctl status'], { timeout: 8000, killSignal: 'SIGKILL', maxBuffer: 4194304 });
    try {
      if (result.status !== 0) throw Error();
      state = snapshot(JSON.parse(result.stdout));
      samples++;
    } catch {
      state = { unavailable: true };
      errors++;
    }
    const key = JSON.stringify(state);
    if (key !== previous) console.log(JSON.stringify({ seconds: elapsed(), ...state }));
    previous = key;
    // A fractional timer can wake just before the deadline. Never start
    // another SSH request when the next poll falls outside the window.
    const remaining = seconds * 1000 - (performance.now() - start);
    if (remaining <= 5000) {
      if (remaining > 0) await delay(Math.ceil(remaining));
      break;
    }
    await delay(5000);
  } while (performance.now() - start < seconds * 1000);
  console.log(JSON.stringify({ seconds: elapsed(), samples, errors }));
  if (!samples || state.unavailable) process.exitCode = 1;
}

// A reviewed setup profile is not evidence of the station or trigger paths.
const wifi5Build='ap1200gi-v3-20200812';
const wiredXaps=new Set([
  'xap1800gi-v1-20211202','xap1807gc-v1-20211202',
  'xap3000gi-v1-20211209','xap3000gi-v2-20230209'
]);
const reviewedBuilds=new Set([wifi5Build,...wiredXaps]);
function setupFor(build) {
  const setup=require('./lab-profiles').profiles().get(build)?.setup;
  return setup?.k && setup.v && setup.r ? setup : null;
}

// Describe only the dependencies of the XAP station check if the
// settings actually reached it. Do not infer the local station mask
// or the active probe-upload flag from element 87.
function stationCheck({switchCodes:{k,v},band24,band5}) {
  const second=({removeRssiSwitchCode:rssi,removeRateSwitchCode:rate})=>{
    if (v===null || rssi===null || rate===null) return null;
    return rssi || rate ? 'switch_set' : v ? 'btm_required' : 'fails_check';
  };
  return {first:k===null?null:k?'rrm_or_probe_upload':'probe_upload_required',
    second24:second(band24),second5:second(band5)};
}

// R5010 private roaming control, one isolated inner TLV. Never scan an
// arbitrary capture for a matching byte sequence or export the opaque tail.
function roamingControl(input, target) {
  if (target!==undefined && !reviewedBuilds.has(target)) return {status:'unsupported'};
  if (!input.length) return {status:'missing'};
  if (input.length!==40 || input.readUInt16BE(0)!==87 || input.readUInt16BE(2)!==36)
    return {status:'unsupported'};
  const b=input.subarray(4);
  // Restrict output to the surveyed UI ranges. R5010 encodes the k/v/r
  // switches as off=0 and on=1. Actual AP state remains unknown.
  const range=(n,min,max)=>n>=min && n<=max ? n : null;
  const flag=i=>range(b[i],0,1);
  const rssi=i=>range(b.readInt8(i),-95,-60);
  const band=i=>({
    triggerRssiDbm:rssi(i+1), removeRssiSwitchCode:flag(i+2), removeRssiDbm:rssi(i+3),
    triggerRatePercent:range(b[i+4],1,40), removeRateSwitchCode:flag(i+5),
    removeRatePercent:range(b[i+6],1,20)
  });
  const summary={
    status:'decoded', evidence:'r5010_control_only',
    switchCodes:{k:flag(0),v:flag(1),r:flag(2)},
    band24:band(3), band5:band(10),
    checkSeconds:range(b[17],1,10), differenceDb:range(b[18],5,15),
    exclusionSeconds:range(b[19],0,10),
    advertisement:null, action:null, outcome:null
  };
  // Describe the branch only after a successful settings update and
  // station eligibility. This cannot establish either at run time.
  if (target!==undefined) {
    const xap=target!==wifi5Build;
    const strategyCode=xap?range(b[20],1,2):null;
    summary.target={build:target,layout:xap?'21_octets_and_tail':'20_octets_and_words',
      strategyCode,ifEligible:strategyCode===1?'ac_handoff':strategyCode===2?'check_bss_state':null,
      stationCheck:xap?stationCheck(summary):null,report:null};
    if (target===wifi5Build) {
      // Only the AP1200GI rehearsal consumes this subset. An isolated
      // request cannot supply the effective settings of either radio.
      const enabled=code=>code===null?null:code===1;
      const settings=(i,band)=>({triggers:range(b[i],0,3),
        signalRemoval:enabled(band.removeRssiSwitchCode),rateRemoval:enabled(band.removeRateSwitchCode)});
      summary.target.requested={kEnabled:enabled(summary.switchCodes.k),vEnabled:enabled(summary.switchCodes.v),
        band24:settings(3,summary.band24),band5:settings(10,summary.band5)};
    }
  }
  return summary;
}

// One isolated outer element from a Join Request. R5010 uses different
// flags for the 11r warning and for selecting control recipients.
function roamingJoin(input) {
  if (!input.length) return {status:'missing'};
  if (input.length!==20 || input.readUInt16BE(0)!==50 || input.readUInt16BE(2)!==16)
    return {status:'unsupported'};
  const flag=i=>!!(input.readUInt32BE(4+4*(i>>5)) & (1<<(i&31)));
  return {status:'decoded',evidence:'r5010_join_flags_only',
    ft18:flag(18),control25:flag(25),extra53:flag(53),
    eligibility:null,applied:null,advertisement:null,action:null,outcome:null};
}

// One local status sample, independent of the example or selected pair.
// Never copy AP names, inventory strings, SSIDs or session IDs to output.
const scopeLimit=4194304;
function roamingScope(input) {
  const bad={status:'unsupported'};
  if (input.length>scopeLimit) return bad;
  if (!input.length) return {status:'missing'};
  let data;
  try { data=JSON.parse(input); } catch { return bad; }
  const scope=sharedScope(data,require('./lab-profiles').registry());
  return scope ? {status:'decoded',evidence:'inventory_only',...scope} : bad;
}

// Changed-switch subscriber, single BSS FT replay and two-BSS comparison.
// Missing information stays unknown. Do not substitute a WLAN template,
// the Join flags or the first security read for a later driver read.
const setupLimit=4096;
function roamingSetup(input,build) {
  const unsupported={status:'unsupported'};
  const setup=setupFor(build);
  if (!setup || input.length>setupLimit) return unsupported;
  if (!input.length) return {status:'missing'};
  let plan;
  try { plan=JSON.parse(input); } catch { return unsupported; }
  if (plan?.pair!==undefined)
    return require('./lab-ft').compareFt(plan,build,setup,setupFor(plan.peer));
  if (plan?.events!==undefined) return require('./lab-ft').replayFt(plan,build,setup);
  return inspectSetup(plan,build,setup);
}

function inspectSetup(plan,build,setup) {
  const unsupported={status:'unsupported'};
  const fields=(obj,keys)=>obj!==null && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k=>keys.includes(k));
  const codes=obj=>fields(obj,['k','v','r']) && Object.values(obj).every(x=>[0,1,null].includes(x));
  if (!fields(plan,['previous','switchCodes','bsses']) || !codes(plan.switchCodes) ||
      (plan.previous!==undefined && !codes(plan.previous)) ||
      !Array.isArray(plan.bsses) || !plan.bsses.length || plan.bsses.length>16) return unsupported;
  const {previous={},switchCodes}=plan;
  const {validReads,checkFt}=require('./lab-ft');
  const valid=b=>validReads(b,['enabled','mainBss']) &&
    [b.enabled,b.mainBss].every(x=>x==null || typeof x==='boolean');
  if (!plan.bsses.every(valid)) return unsupported;

  const path=setup.r;
  function change(key,b) {
    if (previous[key]==null || switchCodes[key]==null) return null;
    if (previous[key]===switchCodes[key]) return 'unchanged';
    if (b.enabled==null) return null;
    if (!b.enabled) return 'bss_disabled';
    return switchCodes[key]?'enable':'disable';
  }
  function inspect(b) {
    const k=change('k',b), v=change('v',b);
    let r=change('r',b);
    // Conditional contribution of these specific driver paths, never
    // the contents of a transmitted frame or an active security mode.
    const builders={neighborBit:null,btmBit:null,ftSuites:null,mobilityDomain:null};
    if (setup.k==='neighbor_bit' && (k==='enable' || k==='disable')) builders.neighborBit=k==='enable';
    if (setup.v==='main_bss') {
      if (v==='disable') builders.btmBit=false;
      if (v==='enable' && b.mainBss!=null) builders.btmBit=b.mainBss;
    }
    if (r==='enable' || r==='disable') {
      if (path==='ft_checked') {
        const checked=checkFt(switchCodes.r,b);
        r=checked.r;
        builders.ftSuites=checked.ftSuites;
        builders.mobilityDomain=checked.mobilityDomain;
      } else r=path==='ft_stub'?'no_op':null;
    }
    return {k,v,r,ifDriverSucceeds:builders};
  }
  return {status:'simulated',evidence:'synthetic_switch_change_only',build,
    bsses:plan.bsses.map(inspect),eligibility:null,applied:null,advertisement:null,action:null,outcome:null};
}

// One request per run. Reconciliation replays the same shared checks up
// to the first stop, then compares fresh reads without running more setup.
const restore=require('./lab-restore');
const restoreLimit=4096;
function roamingRestore(input,build) {
  const unsupported={status:'unsupported'};
  const recovering=build==='reconcile', shared=recovering || build==='shared';
  if (!shared && !wiredXaps.has(build)) return unsupported;
  if (input.length>(shared?restore.limit:restoreLimit)) return unsupported;
  if (!input.length) return {status:'missing'};
  let fixture;
  try { fixture=JSON.parse(input); } catch { return unsupported; }
  const rows=recovering?fixture?.[0]:fixture;
  if (!Array.isArray(rows) || rows.length>(shared?9:8) || !Array.isArray(rows[0]) || rows[0].length!==2)
    return unsupported;
  const [feature,value]=rows[0], index=['k','v','r'].indexOf(feature);
  if (index<0 || ![0,1].includes(value)) return unsupported;
  const makeTarget=id=>restoreTarget(id,feature,index,value,shared);
  if (recovering) return restore.reconcile(fixture,makeTarget);
  if (shared) return restore.shared(rows,makeTarget);
  const target=makeTarget(build);
  if (!target) return unsupported;
  let pos=1;
  for (const stage of restore.stages) {
    const row=rows[pos++];
    const error=restore.isSetup(stage) ?
      target.checkSetup(stage,row) || target.write(stage) : target.check(stage,row);
    if (error) return error;
    if (stage==='current' && target.unchanged)
      return pos===rows.length ? {...target.result,stage:'unchanged',changeBytes:0,restoreBytes:0} : unsupported;
  }
  return pos===rows.length ? {...target.result,stage:'complete'} : unsupported;
}

// One private checkpoint per AP. The expected scratch record is always
// compared with a separate read and never returned in a public report.
function restoreTarget(build,feature,index,value,shared) {
  if (!wiredXaps.has(build)) return null;
  const profile=setupFor(build);
  if (!profile) return null;
  const unsupported={status:'unsupported'};
  const result={status:'simulated',evidence:'synthetic_record_only',build,
    changeBytes:null,restoreBytes:null,applied:null,rolledBack:null,
    advertisement:null,action:null,outcome:null};
  const block=(stage,reason)=>({...result,status:'blocked',stage,reason});
  const {ordinal}=restore;
  let scope, sequence, count, original, observed, intended, expected;

  function readRecord(bytes) {
    if (bytes==null || bytes==='ack' || bytes==='model' || (shared && bytes==='retry'))
      return {reason:'missing_readback'};
    if (!Array.isArray(bytes) || bytes.length!==40 || !bytes.every(x=>ordinal(x) && x<=255))
      return {reason:'invalid_evidence'};
    const record=Buffer.from(bytes);
    const decoded=roamingControl(record,build);
    return decoded.status==='decoded'?{record,decoded}:{reason:'invalid_evidence'};
  }

  function bssIssue(state,record) {
    if (state==='failed') return 'bss_failed';
    if (state==null) return 'incomplete_bss';
    if (!Array.isArray(state) || state.length!==3 || !state.every(x=>[0,1,null].includes(x)))
      return 'invalid_evidence';
    if (state.includes(null)) return 'incomplete_bss';
    if (state.some((x,i)=>x!==record[4+i])) return 'bss_mismatch';
  }

  // Ordered rows reject duplicate baselines. Scope and consecutive sample
  // numbers are fixture guards, never packet fields or a real freshness test.
  function check(stage,row) {
    if (row==null) return block(stage,'missing_readback');
    if (!Array.isArray(row) || row.length!==5 || row[0]!==stage) return block(stage,'ambiguous_readback');
    const [,epoch,sample,bytes,states]=row;
    if (!ordinal(epoch) || !ordinal(sample) ||
        (scope!==undefined && (epoch!==scope || sample!==sequence+1))) return block(stage,'stale_readback');
    scope=epoch;
    sequence=sample;
    const {record,decoded,reason}=readRecord(bytes);
    if (reason) return reason==='invalid_evidence'?unsupported:block(stage,reason);
    observed=record;
    if (expected && !observed.equals(expected)) return block(stage,'record_mismatch');
    if (!expected) {
      // The decoder intentionally omits selector masks and opaque bytes.
      // Do not normalize, guess an unknown code or silently clear a removal
      // switch when its criterion is inactive on the stock settings page.
      if ([...Object.values(decoded.switchCodes),...Object.values(decoded.band24),
          ...Object.values(decoded.band5),decoded.checkSeconds,decoded.differenceDb,
          decoded.exclusionSeconds,decoded.target.strategyCode].includes(null))
        return block(stage,'unknown_baseline');
      for (const offset of [4+3,4+10]) {
        const mask=observed[offset];
        if (mask<1 || mask>3) return block(stage,'unknown_baseline');
        if ((!(mask&1) && observed[offset+2]) || (!(mask&2) && observed[offset+5]))
          return block(stage,'inactive_removal');
        // Keep removal off even for active criteria. This guard cannot
        // establish voluntary BTM behavior or cancellation on refusal.
        if (shared && (observed[offset+2] || observed[offset+5])) return block(stage,'removal_enabled');
      }
    }
    if (states==null) return block(stage,'missing_readback');
    if (!Array.isArray(states) || states.length>8) return unsupported;
    if (!states.length || (count!==undefined && states.length!==count)) return block(stage,'incomplete_bss');
    count=states.length;
    for (const state of states) {
      const issue=bssIssue(state,observed);
      if (issue) return issue==='invalid_evidence'?unsupported:block(stage,issue);
    }
    if (stage==='baseline') original=observed;
    expected=observed;
  }

  const request=stage=>stage==='change'?value:original[4+index];
  function setupIssue(previous,switchCodes,bsses) {
    const requested=switchCodes[feature];
    const setup=inspectSetup({previous,switchCodes,bsses},build,profile);
    if (setup.status!=='simulated') return 'invalid_evidence';
    if (!setup.bsses.every(b=>b[feature]===(requested?'enable':'disable')))
      return 'setup_blocked';
    // Conservative lab guard for conditional XAP3000GI paths. A setter
    // can run even when its builder adds nothing. Do not infer operation.
    if (requested && setup.bsses.some(({ifDriverSucceeds:b})=>{
      if (feature==='v' && profile.v==='main_bss') return b.btmBit!==true;
      if (feature==='r' && profile.r==='ft_checked')
        return !['add_ft_psk','add_ft_8021x'].includes(b.ftSuites) || b.mobilityDomain!==true;
      return false;
    })) return 'builder_unconfirmed';
  }

  function checkSetup(stage,row) {
    if (!Array.isArray(row) || row.length!==2 || row[0]!==stage ||
        !Array.isArray(row[1]) || row[1].length!==count) return block(stage,'missing_setup');
    const previous=roamingControl(observed).switchCodes;
    const next={...previous,[feature]:request(stage)};
    const issue=setupIssue(previous,next,row[1]);
    if (issue) return issue==='invalid_evidence'?unsupported:block(stage,issue);
    if (shared && stage==='change') {
      // The current read already matches the entire original. Test the
      // return path with these same BSS inputs, never a future restore row.
      const reverse=setupIssue(next,previous,row[1]);
      if (reverse) return block(stage,'restore_'+reverse);
    }
  }

  // Restore from a fresh observation of the changed state. Never reconstruct
  // a body from a summary or emit a candidate TLV.
  function write(stage,common) {
    const requested=request(stage);
    const candidate=common || Buffer.from(observed);
    if (!common) candidate[4+index]=requested;
    if (candidate[4+index]!==requested) return block(stage,'unexpected_delta');
    const delta=candidate.reduce((n,b,i)=>n+(b!==observed[i]),0);
    if (delta!==1 || (stage==='restore' && !candidate.equals(original)))
      return block(stage,'unexpected_delta');
    result[stage+'Bytes']=delta;
    if (stage==='change') intended=candidate;
    expected=candidate;
  }

  // Only compare against the two records retained by the original run.
  // A mismatch needs complete evidence, including every other BSS.
  function assess(bytes,states) {
    const {record,reason}=readRecord(bytes);
    if (reason) return {state:'unknown',reason};
    if (!states || states.length!==count) return {state:'unknown',reason:'incomplete_bss'};
    const issues=states.map(state=>bssIssue(state,record));
    const missing=issues.find(issue=>issue && issue!=='bss_mismatch');
    if (missing) return {state:'unknown',reason:missing};
    if (issues.includes('bss_mismatch')) return {state:'conflicting',reason:'bss_mismatch'};
    if (record.equals(original)) return {state:'restored'};
    if (record.equals(intended)) return {state:'still_changed'};
    return {state:'conflicting',reason:'record_mismatch'};
  }

  return {result,get record(){return expected;},get unchanged(){return original[4+index]===value;},
    assess,check,checkSetup,write};
}

// One wired XAP and anonymous synthetic events. The station timestamp
// advances independently of capability copies. No timer or radio I/O.
const stationLimit=4096;
function replayStations(input,build) {
  const unsupported={status:'unsupported'};
  if (!wiredXaps.has(build) || input.length>stationLimit) return unsupported;
  if (!input.length) return {status:'missing'};
  let plan;
  try { plan=JSON.parse(input); } catch { return unsupported; }
  const seconds=n=>Number.isInteger(n) && n>=0 && n<=86400;
  if (!Array.isArray(plan?.events) || plan.events.length>128 ||
      Object.keys(plan).some(k=>k!=='events' && k!=='inactiveLimit') ||
      (plan.inactiveLimit!==undefined && !seconds(plan.inactiveLimit))) return unsupported;

  // undefined: no history. null: record positively deleted. A live
  // record with unknown flags is distinct from a zeroed allocation.
  const records=Array(8);
  const checks={total:0,absent:0,detached:0,unknown:0,initialized:0,written:0,retained:0,
    rrmSet:0,btmSet:0,mboSet:0,retainedRrmSet:0,retainedBtmSet:0};
  const repeats={compared:0,rrmChanged:0,btmChanged:0};
  const maintenanceIfRun={refresh:0,remove:0,skip:0,unknown:0};
  function inspect(record,now) {
    checks.total++;
    if (record==null) {
      checks[record===null?'absent':'unknown']++;
      maintenanceIfRun[record===null?'skip':'unknown']++;
      return;
    }
    const age=now-record.updated;
    if (!record.bound) {
      checks.detached++;
      if (plan.inactiveLimit===undefined) maintenanceIfRun.unknown++;
      else maintenanceIfRun[age>plan.inactiveLimit?'remove':'skip']++;
      return;
    }
    maintenanceIfRun[age>300?'refresh':'skip']++;
    if (record.bits==null) {
      checks.unknown++;
      return;
    }
    checks[record.source]++;
    if (record.bits&1) checks.rrmSet++;
    if (record.bits&2) checks.btmSet++;
    if (record.bits&4) checks.mboSet++;
    if (record.source==='retained') {
      if (record.bits&1) checks.retainedRrmSet++;
      if (record.bits&2) checks.retainedBtmSet++;
    }
  }

  let previous=0;
  for (const event of plan.events) {
    if (!Array.isArray(event)) return unsupported;
    const [now,index,kind,bits]=event;
    if (!seconds(now) || now<previous) return unsupported;
    previous=now;
    if (event.length===2 && index==='gap') {
      records.fill(undefined);
      continue;
    }
    const sample=kind==='associate' || kind==='refresh' || kind==='repeat';
    if (!Number.isInteger(index) || index<0 || index>=records.length ||
        event.length!==(sample?4:3) || (sample && (!Number.isInteger(bits) || bits<0 || bits>7)))
      return unsupported;
    const record=records[index];
    if (kind==='check') {
      inspect(record,now);
      continue;
    }
    // If this event leaves a known mask in place, it was carried
    // through the event. A copy or a new allocation sets its own source.
    if (record?.source==='written') record.source='retained';
    const unavailable=record===null || record?.bound===false;
    switch (kind) {
      case 'allocate': // Explicit fresh probe record, including storage reuse.
        records[index]={bound:false,bits:0,source:'initialized',updated:now};
        break;
      case 'refresh':
      case 'associate':
        if (kind==='refresh' && unavailable) return unsupported;
        records[index]={bound:true,bits,source:'written',updated:now};
        break;
      case 'repeat': // Successful read, same-BSS path bypasses the copy.
        if (unavailable) return unsupported;
        if (record?.bits!=null) {
          repeats.compared++;
          const difference=record.bits^bits;
          if (difference&1) repeats.rrmChanged++;
          if (difference&2) repeats.btmChanged++;
        }
        break;
      case 'readFailed': // Temporary association read failed before dispatch.
        break;
      case 'probe': // Existing record. This updates age, not the low bits.
        if (record===null) return unsupported;
        if (record) record.updated=now;
        break;
      case 'refreshFailed': // The guarded timeout outcome is missing.
        if (unavailable) return unsupported;
        records[index]=undefined;
        break;
      case 'refreshDetached': // Failed read followed by confirmed detachment.
      case 'depart':
        if (unavailable) return unsupported;
        records[index]={...record,bound:false,updated:now};
        break;
      case 'listBind': // No prior BSS, so the pre-bind refresh cannot sample.
        if (record?.bound) return unsupported;
        records[index]=record===null ? {bound:true,bits:0,source:'initialized',updated:now}
          : {...record,bound:true,updated:now};
        break;
      case 'delete': records[index]=null; break;
      case 'gap': records[index]=undefined; break;
      default: return unsupported;
    }
  }
  if (!checks.total) return {status:'missing'};
  return {status:'simulated',evidence:'synthetic_station_checks_only',build,
    checks,repeats,maintenanceIfRun,timerActive:null,eligibility:null,report:null,
    advertisement:null,action:null,outcome:null};
}

const signedCode=code=>code<128?code:code-256;

// AP checks skip zero and remember only decisive codes. A conflict
// stops immediately, even if a decisive observation follows. AC checks
// use the wire order, include zero and never share state between rows.
function rcpiMethod(samples, cache) {
  let method='empty';
  for (const {rcpi,rsni} of samples) {
    if (cache && rcpi===0) continue;
    if (rcpi<128 || rcpi>=220) {
      const result=rcpi<128?'halfStep':'signedByte';
      if (cache) cache.method=result;
      return result;
    }
    const vote=rcpi%2===0 && rsni>60 ? 'halfStep' : 'signedByte';
    if (method!=='empty' && vote!==method) return cache?cache.method:'unknown';
    method=vote;
  }
  return cache && method==='empty'?cache.method:method;
}

// One AP-to-AC inner TLV. Model the arithmetic on reported bytes only.
// No station or BSSID lookup, band inference, admission or candidate ranking.
const triggerLimit=4+7+200*(10+12*9);
function roamingTrigger(input, model) {
  const unsupported={status:'unsupported'};
  if (!input.length) return {status:'missing'};
  if (!['r488','r5010'].includes(model) || input.length<11 || input.length>triggerLimit ||
      input.readUInt16BE(0)!==88 || input.readUInt16BE(2)!==input.length-4) return unsupported;
  const stationRows=input.readUInt32BE(7);
  if (stationRows>200) return unsupported;

  const rowMethods={empty:0,unknown:0,halfStep:0,signedByte:0};
  const raw={rcpi0:0,rcpi1To127:0,rcpi128To219:0,rcpi220To254:0,rcpi255:0,rsni255:0};
  const unpenalizedVsServing=model==='r5010'?{below:0,equal:0,above:0}:null;
  function extend(range,n) {
    if (!range) return {min:n,max:n};
    range.min=Math.min(range.min,n);
    range.max=Math.max(range.max,n);
    return range;
  }
  let servingRssi=null, converted=null, adjusted=null;
  let pos=11, observations=0, unresolved=0;
  for (let i=0;i<stationRows;i++) {
    if (pos+10>input.length) return unsupported;
    const serving=input.readInt8(pos+7), count=input[pos+9];
    pos+=10;
    const end=pos+count*9;
    if (count>12 || end>input.length) return unsupported;
    servingRssi=extend(servingRssi,serving);
    const samples=[];
    for (;pos<end;pos+=9) samples.push({rcpi:input[pos+6],rsni:input[pos+7]});
    const method=rcpiMethod(samples);
    rowMethods[method]++;
    observations+=count;
    // Even bytes after an early stop use the same method. Count edge
    // codes separately since arithmetic cannot establish RF validity.
    for (const {rcpi,rsni} of samples) {
      if (rcpi===0) raw.rcpi0++;
      else if (rcpi<128) raw.rcpi1To127++;
      else if (rcpi<220) raw.rcpi128To219++;
      else if (rcpi<255) raw.rcpi220To254++;
      else raw.rcpi255++;
      if (rsni===255) raw.rsni255++;
      if (method==='unknown') {
        unresolved++;
        continue;
      }
      const value=method==='halfStep' ? Math.floor(rcpi/2)-110 : signedCode(rcpi);
      const signal=Math.max(-95,value-10);
      converted=extend(converted,value);
      adjusted=extend(adjusted,signal);
      if (unpenalizedVsServing) {
        if (signal<serving) unpenalizedVsServing.below++;
        else if (signal===serving) unpenalizedVsServing.equal++;
        else unpenalizedVsServing.above++;
      }
    }
  }
  if (pos!==input.length) return unsupported;
  return {status:'decoded',evidence:model+'_trigger_arithmetic_only',stationRows,rowMethods,
    observations,unresolved,raw,servingRssi,
    arithmetic:converted?{converted,adjusted,unpenalizedVsServing}:null,
    margin:null,selection:null,advertisement:null,action:null,outcome:null};
}

// Synthetic invocations of the AP's method check, not inferred station
// movement. Only an explicit new allocation initializes fallback state.
function methodCache(checks) {
  if (!Array.isArray(checks) || checks.length>8) return null;
  const cache={method:null};
  for (const check of checks) {
    if (check==='allocate') cache.method='fallback';
    else {
      if (!Array.isArray(check) || check.length>32 || !check.every(o=>tuple(o,2))) return null;
      rcpiMethod(check.map(([rcpi,rsni])=>({rcpi,rsni})),cache);
    }
  }
  return cache;
}

const tuple=(v,n)=>Array.isArray(v) && v.length===n &&
  v.every(b=>Number.isInteger(b) && b>=0 && b<=255);

// Inputs are accepted observations with a resolved channel. Label 0
// stands for a nonzero serving BSSID. Labels are never emitted.
const preparationLimit=2048;
function prepareTrigger(input, target) {
  const unsupported={status:'unsupported'};
  if (target!==undefined && !reviewedBuilds.has(target)) return unsupported;
  if (!input.length) return {status:'missing'};
  if (input.length>preparationLimit) return unsupported;
  let plan;
  try { plan=JSON.parse(input); } catch { return unsupported; }
  const wifi5=target===wifi5Build;
  const keys=wifi5?['observations']:['observations','servingRead','priorChecks'];
  if (!Array.isArray(plan?.observations) || plan.observations.length>32 ||
      Object.keys(plan).some(k=>!keys.includes(k))) return unsupported;
  const {observations,servingRead,priorChecks=[]}=plan;
  if (servingRead!==undefined && !tuple(servingRead,2)) return unsupported;
  const list=[];
  for (const item of observations) {
    if (!tuple(item,4) || item[0]>32) return unsupported;
    const [label,channel,rcpi,rsni]=item;
    // AP1200 checks all nine bytes. A labeled BSSID is already nonzero.
    if (wifi5 || rcpi || rsni) list.push({label,channel,rcpi,rsni});
  }

  const cache=methodCache(priorChecks);
  if (!cache) return unsupported;
  const apMethod=wifi5?null:rcpiMethod(list,cache);
  const present=list.some(o=>o.label===0);
  const summary={status:'simulated',evidence:'synthetic_trigger_row_only',
    received:observations.length,skippedZeroPairs:observations.length-list.length,
    apMethod,serving:present?'reported':null,row:null,selection:null,action:null,outcome:null};
  if (target) summary.build=target;
  if (plan.priorChecks!==undefined) summary.cachedMethod=cache.method;
  if (present && servingRead) return unsupported;
  if (!present && !wifi5) {
    if (!servingRead || !apMethod)
      return {...summary,status:'unresolved',reason:!servingRead?'missing_read':'unknown_cache'};
    const [channel,sample]=servingRead;
    const rcpi=(apMethod==='halfStep'?2*(sample+110):sample-85)&255;
    const rsni=apMethod==='fallback'?255:rcpi===0?0:
      apMethod==='signedByte' && rcpi>=128 && rcpi<220 && rcpi%2===0?30:255;
    list.push({label:0,channel,rcpi,rsni});
    summary.serving='generated';
  }

  const high=o=>o.channel>14;
  const row=[];
  let updates=0, replacements=0, skippedFull=0;
  for (const o of list) {
    const same=row.findIndex(e=>e.label===o.label);
    if (same>=0) {
      // AP1200 maintains separate admission counts. Stay within a
      // single group per label rather than inferring cross-band counts.
      if (wifi5 && high(row[same])!==high(o)) return unsupported;
      row[same]=o;
      updates++;
      continue;
    }
    const group=row.filter(e=>high(e)===high(o));
    if (group.length<6) {
      if (row.length===12) return unsupported;
      row.push(o);
      continue;
    }
    // First unsigned minimum excluding the serving BSSID. Only XAP
    // loads the incoming code as a signed byte for this comparison.
    let weakest;
    for (const e of group)
      if (e.label!==0 && (!weakest || e.rcpi<weakest.rcpi)) weakest=e;
    if (o.label===0 || (wifi5?o.rcpi:signedCode(o.rcpi))>weakest.rcpi) {
      row[row.indexOf(weakest)]=o;
      replacements++;
    } else skippedFull++;
  }

  const acBeforeOrder=rcpiMethod(row);
  const current=row.findIndex(e=>e.label===0);
  if (current>=0) [row[0],row[current]]=[row[current],row[0]];
  // Pairwise swaps matter. Equal codes never swap directly, but the
  // serving swap or a later higher priority entry can reverse ties.
  for (let i=current>=0?1:0;i<row.length;i++) {
    for (let j=i+1;j<row.length;j++) {
      const a=row[i], b=row[j];
      if (high(a)===high(b)?b.rcpi>a.rcpi:high(b)) [row[i],row[j]]=[b,a];
    }
  }
  // Both AP1200 collectors leave the station in the report but copy
  // no neighbors if the leading serving entry has RCPI zero.
  if (wifi5 && row[0]?.label===0 && row[0].rcpi===0) {
    summary.serving='suppressed';
    row.length=0;
  }
  summary.row={observations:row.length,updates,replacements,skippedFull,
    rcpi0:row.filter(o=>o.rcpi===0).length,rcpi255:row.filter(o=>o.rcpi===255).length,
    rsni255:row.filter(o=>o.rsni===255).length,zeroPairs:row.filter(o=>!o.rcpi && !o.rsni).length,
    acBeforeOrder,acWireOrder:rcpiMethod(row)};
  return summary;
}

// One R488 or R5010 outbound inner TLV. The bitmap can include the current AP
// and unselected neighbors. Only the explicit radio list counts as selected.
const resultLimit=4+10+128*6+128*(23+6*10);
function roamingResult(input, model) {
  const unsupported={status:'unsupported'};
  if (!input.length) return {status:'missing'};
  if (!['r488','r5010'].includes(model)) return unsupported;
  if (input.length<14 || input.length>resultLimit || input.readUInt16BE(0)!==89 ||
      input.readUInt16BE(2)!==input.length-4) return unsupported;
  const current=input[4], stationRows=input.readUInt32BE(6), unionSize=input.readUInt32BE(10);
  // The reviewed builder inserts the current AP first and omits empty lists.
  if (current!==0 || !stationRows || stationRows>128 || !unionSize || unionSize>128 ||
      14+6*unionSize+23*stationRows>input.length) return unsupported;
  const unicast=i=>!(input[i]&1) && input.readUIntBE(i,6)!==0;
  const aps=new Set();
  let pos=14;
  for (let i=0;i<unionSize;i++,pos+=6) {
    if (!unicast(pos)) return unsupported;
    aps.add(input.readUIntBE(pos,6));
  }
  if (aps.size!==unionSize) return unsupported;
  let selectedRadios=0, otherApRadios=0, rowsWithOtherAp=0, rowsWithMultipleAps=0;
  for (let i=0;i<stationRows;i++) {
    if (pos+23>input.length || !unicast(pos)) return unsupported;
    const bitmap=pos+6, includes=index=>input[bitmap+(index>>3)] & (1<<(index&7));
    const count=input[pos+22];
    pos+=23;
    if (!count || count>6 || pos+10*count>input.length || !includes(current)) return unsupported;
    for (let j=unionSize;j<128;j++) if (includes(j)) return unsupported;
    const selected=new Set();
    for (let j=0;j<count;j++,pos+=10) {
      const index=input[pos];
      if (index>=unionSize || !includes(index) || !unicast(pos+3)) return unsupported;
      selected.add(index);
      if (index!==current) otherApRadios++;
    }
    selectedRadios+=count;
    if (selected.size>1) rowsWithMultipleAps++;
    if (selected.size>1 || !selected.has(current)) rowsWithOtherAp++;
  }
  if (pos!==input.length) return unsupported;
  return {status:'decoded',evidence:model+'_candidate_list_only',unionSize,stationRows,
    selectedRadios,otherApRadios,rowsWithOtherAp,rowsWithMultipleAps,
    advertisement:null,action:null,outcome:null};
}

function portDraft(format,ap,jack) {
  const type='ethernet_port', mode='access';
  if (format==='json') return [{type,ap,jack,mode,vlan:100}];
  if (format==='uci') return {values:{first:{'.type':type,ap,jack:String(jack),mode,vlan:'100'}}};
  throw Error();
}

// Explicit invented full-slot observations. The C++ runner alone decides
// eligibility and compares them. No predicted value fills a readback.
function portRehearsal(format,scenario) {
  if (!['one','panel','blocked','rejoin','conflict'].includes(scenario)) throw Error();
  const one=scenario==='one', rejoin=scenario==='rejoin';
  const target=one?'example-one':'example-panel', join=one?1:2;
  const draft=portDraft(format,target,one || scenario==='blocked'?1:2);
  const read=(time,session,slots)=>({target,session,join,observed:time,now:time,slots});
  const trace={synthetic:true,target,draft,
    before:read(2,1,one?[10]:[20,'default','unused','unused'])};
  if (scenario==='blocked') return trace;
  const session=rejoin?2:1;
  trace.change={reply:rejoin?'lost':'accepted',...(rejoin?{rejoin:3}:{}),
    readback:read(4,session,one?[100]:[100,scenario==='conflict'?77:'default','unused','unused'])};
  trace.restore={reply:'accepted',readback:read(6,session,one?[10]:[20,'default','unused','unused'])};
  return trace;
}

async function main([cmd, arg, option, ...extra]) {
  if (extra.length) throw Error();
  if (cmd==='port-example' && !option)
    return console.log(JSON.stringify(portDraft(arg,'example-panel',1)));
  if (cmd==='port-rehearsal')
    return console.log(JSON.stringify(portRehearsal(arg,option)));
  if (cmd==='roam-profiles')
    return console.log(JSON.stringify(require('./lab-profiles').describe(arg,option),null,2));
  const knownController=['r488','r5010'].includes(arg);
  const optionalBuild=name=>name===undefined || reviewedBuilds.has(name);
  const reply=cmd==='roam-reply' && require('./lab-reply');
  const btm=cmd==='roam-btm' && require('./lab-btm');
  const reader=cmd==='journal' && arg===undefined ? [journalPage,journalLimit] :
    cmd==='activity' && arg===undefined ? [activityPage,activityLimit] :
    cmd==='roam-control' && arg==='r5010' && optionalBuild(option) ?
    [roamingControl,40,option] :
    cmd==='roam-join' && arg==='r5010' ? [roamingJoin,20] :
    cmd==='roam-scope' && arg==='r5010' ? [roamingScope,scopeLimit] :
    cmd==='roam-setup' && arg==='r5010' && setupFor(option) ? [roamingSetup,setupLimit,option] :
    cmd==='roam-restore' && arg==='r5010' && ['shared','reconcile'].includes(option) ?
    [roamingRestore,restore.limit,option] :
    cmd==='roam-restore' && arg==='r5010' && wiredXaps.has(option) ? [roamingRestore,restoreLimit,option] :
    cmd==='roam-station' && wiredXaps.has(arg) ? [replayStations,stationLimit,arg] :
    reply && reply.emptyReply(arg) ? [reply.replayReply,reply.limit,arg] :
    btm && arg==='r5010' && btm.btmPath(option) ? [btm.replayBtm,btm.limit,option] :
    cmd==='roam-prepare' && optionalBuild(arg) ? [prepareTrigger,preparationLimit,arg] :
    cmd==='roam-trigger' && knownController ? [roamingTrigger,triggerLimit,arg] :
    cmd==='roam-result' && knownController ? [roamingResult,resultLimit,arg] : null;
  if (reader && (option===undefined || ['roam-control','roam-setup','roam-restore','roam-btm'].includes(cmd))) {
    const [decode,limit,model]=reader;
    // One extra byte distinguishes an exact record from a long input.
    const input=Buffer.alloc(limit+1);
    let size=0;
    while (size<input.length) {
      const n=fs.readSync(0,input,size,input.length-size,null);
      if (!n) break;
      size+=n;
    }
    const summary=decode(input.subarray(0,size),model);
    if (!['decoded','simulated'].includes(summary.status)) process.exitCode=2;
    return console.log(JSON.stringify(summary));
  }
  const duration=option;
  if (cmd==='simulate' && !arg && !duration) {
    const {simulate}=require('./lab-sim');
    return console.log(JSON.stringify(simulate(JSON.parse(fs.readFileSync(0)))));
  }
  if (['balance-plan','roam-plan','iptv-plan','replace-plan','reconcile-plan'].includes(cmd)) {
    if (duration || (arg && cmd!=='replace-plan')) throw Error();
    const plans=require('./lab-plans');
    const plan=JSON.parse(fs.readFileSync(0));
    const summary=cmd==='replace-plan'?plans.replacement(plan,arg):
      cmd==='reconcile-plan'?plans.reconcile(plan):
      cmd==='balance-plan'?plans.balance(plan):
      cmd==='roam-plan'?plans.roam(plan):plans.iptv(plan);
    return console.log(JSON.stringify(summary));
  }
  if (cmd === 'watch' && arg) return watch(arg, Number(duration ?? 300));
  if (cmd==='image-check' && arg && duration) {
    const result=await imageCheck(arg,JSON.parse(fs.readFileSync(duration)),JSON.parse(fs.readFileSync(0)));
    console.log(JSON.stringify(result));
    if (!result.digestMatch || result.matchingDevices!==1) process.exitCode=2;
    return;
  }
  if (cmd==='moves' && arg && !duration) {
    const stat=fs.statSync(arg);
    if (!stat.isFile() || stat.size>16*1024*1024) throw Error();
    return console.log(JSON.stringify(movements(fs.readFileSync(arg,'utf8'))));
  }
  if (cmd === 'snapshot' && !arg && !duration)
    return console.log(JSON.stringify(observer()(JSON.parse(fs.readFileSync(0)))));
  if (cmd==='roam-air' && arg && duration===undefined) {
    try {
      return console.log(JSON.stringify(require('./lab-air').summarizeAir(arg),null,2));
    } catch {
      process.exitCode=2;
      return console.log(JSON.stringify({status:'unreadable_or_unsupported'}));
    }
  }
  if (cmd === 'pcap' && arg && !duration)
    return console.log(JSON.stringify(summarize(arg), null, 2));
  throw Error();
}
if (require.main === module) main(process.argv.slice(2)).catch(() => {
  console.error('Usage: node tools/lab.js activity < activity.json | journal < events.json | snapshot < status.json | watch HOST [1-3600] | pcap FILE | roam-air FILE | moves FILE | simulate | reconcile-plan | balance-plan | roam-plan | roam-control r5010 [BUILD] < inner.tlv | roam-join r5010 < outer.tlv | roam-scope r5010 < status.json | roam-profiles [BUILD [OTHER]] | roam-setup r5010 XAP_BUILD < synthetic.json | roam-restore r5010 (XAP_BUILD, shared or reconcile) < synthetic.json | roam-reply XAP_BUILD < synthetic.json | roam-btm r5010 BUILD < synthetic.json | roam-station XAP_BUILD < synthetic.json | roam-prepare [BUILD] < synthetic.json | roam-trigger MODEL < inner.tlv (r488 or r5010) | roam-result MODEL < inner.tlv (r488 or r5010) | port-example (json or uci) | port-rehearsal (json or uci) (one, panel, blocked, rejoin or conflict) | iptv-plan | replace-plan [NEW_DIR] | image-check IMAGE REFERENCE < status.json');
  console.error('Check arguments, status, reference, uninterrupted event file (16 MiB) or Ethernet classic pcap (64 MiB).');
  process.exitCode = 1;
});
module.exports = { observer, activityPage, journalPage, movements, prepareTrigger, replayStations, roamingControl, roamingJoin, roamingScope, roamingSetup, roamingRestore, roamingTrigger, roamingResult };
