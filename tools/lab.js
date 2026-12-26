// SPDX-License-Identifier: GPL-3.0-only
// Host-side only. Never echo a remote string, SSH diagnostic or packet body.
'use strict';
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { setTimeout: delay } = require('node:timers/promises');
const { summarize } = require('./lab-pcap');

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
    return {
      controller: epoch, passive: s.discovery_only,
      allowlist_active: s.allowlist_active === true,
      temporary_blocks: Array.isArray(s.temporary_blocks) ? s.temporary_blocks.length : 0,
      requests: s.counters.discovery_requests, replies: s.counters.discovery_responses,
      reload: pick(s.config_reload?.result, ['accepted','failed']),
      devices: s.devices.map(d => ({
        ap: alias(aps, d.identity), adopted: d.status === 'adopted',
        driver: pick(d.driver, ['probe','legacy','modern']),
        phase: pick(d.phase, ['dtls','join','configure','change_state','run']),
        connected: d.connected === true,
        transport: version(d.transport?.version), cipher_id: number(d.transport?.cipher_id),
        dtls: diagnostics(d.dtls),
        apply: outcome(d.apply_status), provisioning: outcome(d.provision_status),
        declined_requests: number(d.declined_requests),
        provision_failure: d.provision_failure ? {
          step: pick(d.provision_failure.step,['set','delete','country','wireless','led','width_unverified']),
          slot: slot(d.provision_failure.slot), code: number(d.provision_failure.code),
          completed: number(d.provision_failure.completed), skipped: number(d.provision_failure.skipped)
        } : null,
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
          moves: number(c.movement?.count), previous_slot: slot(c.movement?.slot),
          alternative_slot: slot(c.alternative_slot),
          client: alias(clients, c.mac), slot: slot(c.slot), mapped: c.mapped === true,
          evidence: pick(c.evidence, ['join','sample','left'])
        }))
      }))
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

async function main([cmd, arg, duration, ...extra]) {
  if (extra.length) throw Error();
  if (cmd === 'watch' && arg) return watch(arg, Number(duration ?? 300));
  if (cmd === 'snapshot' && !arg)
    return console.log(JSON.stringify(observer()(JSON.parse(fs.readFileSync(0)))));
  if (cmd === 'pcap' && arg && !duration)
    return console.log(JSON.stringify(summarize(arg), null, 2));
  throw Error();
}
if (require.main === module) main(process.argv.slice(2)).catch(() => {
  console.error('Usage: node tools/lab.js snapshot < status.json | watch HOST [1-3600] | pcap FILE');
  console.error('Check arguments, Pipit status format or complete Ethernet classic pcap (up to 64 MiB).');
  process.exitCode = 1;
});
module.exports = { observer };
