// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { spawnSync } = require('node:child_process');
const { observer } = require('../tools/lab');
const { summarize } = require('../tools/lab-pcap');

const dir = fs.mkdtempSync('/tmp/pipit-lab-');
const secret = 'private-fixture';
const state = {
  allowlist_active:true, temporary_blocks:[{mac:secret,seconds:40}],
  instance: secret, discovery_only: false, counters: { discovery_requests: 3, discovery_responses: 1 },
  devices: [{ identity: secret, driver: 'legacy', phase: 'run', connected: true,
    transport: { version: 'DTLSv1.2' }, status: 'adopted', provision_status: 'confirmed',
    declined_requests: 2, provision_failure: {step:'wireless',slot:secret,completed:2,skipped:1,code:3},
    radios:[{radio:1,channel_match:false,channel:secret},{radio:2,channel_match:secret}],
    apply_slots: { radio1_wlan1: { ssid: secret, op: 'set', code: 0, state: 'confirmed' },
      radio2_wlan3: { ssid: secret, op: 'set', code: 0, state: 'confirmed' } },
    multi_link_requests: [{ mld: secret, station: secret, links: [{peer:secret},{peer:secret}] }],
    statistics: { age: 3, radios: [{ channel: secret }], wlans: [{ name: secret }] },
    stations: [{ movement:{ap:secret,count:2,slot:'radio2_wlan1'},alternative_slot:secret,mac: secret, name: secret, slot: 'radio1_wlan1', mapped: true, evidence: 'join' }] }]
};
function run(args, input) {
  fs.writeFileSync(dir + '/stdin', input || '');
  const fd = fs.openSync(dir + '/stdin', 'r');
  const r = spawnSync(process.execPath, ['tools/lab.js', ...args], {
    encoding: 'utf8', timeout: 15000, stdio: [fd, 'pipe', 'pipe'],
    env: { ...process.env, PATH: dir + ':' + process.env.PATH }
  });
  fs.closeSync(fd);
  if (r.error) throw r.error;
  assert(!(r.stdout + r.stderr).includes(secret));
  return r;
}
function frame(src, dst, data) {
  const b = Buffer.alloc(46);
  b.writeUInt16BE(0x8100, 12);
  b.writeUInt16BE(0x0800, 16);
  b[18] = 0x45;
  b[27] = 17;
  b.writeUInt16BE(28 + data.length, 20);
  b.writeUInt16BE(src, 38);
  b.writeUInt16BE(dst, 40);
  b.writeUInt16BE(8 + data.length, 42);
  return Buffer.concat([b, data]);
}
function capture(le, frames) {
  const header = Buffer.alloc(24);
  const write = le ? 'writeUInt32LE' : 'writeUInt32BE';
  header[write](0xa1b2c3d4, 0);
  header[write](1, 20);
  const records = frames.map(([b, extra = 0, micros=0]) => {
    const h = Buffer.alloc(16);
    h[write](micros,4);
    h[write](b.length, 8);
    h[write](b.length + extra, 12);
    return Buffer.concat([h, b]);
  });
  fs.writeFileSync(dir + '/test', Buffer.concat([header, ...records]));
  return summarize(dir + '/test');
}
try {
  state.devices[0].dtls = {attempts: 2, failures: 1, timeouts: 0,
    current: {state:'established',stage:'finished',client_version:'DTLSv1.2',elapsed_ms:30},
    last_failure: {attempt:1,state:'failed',stage:'certificate',reason:'certificate',
      alert_from:'ap',alert:48,retransmits:2,debug:secret}};
  const input = JSON.stringify(state);
  const snapshot = JSON.parse(run(["snapshot"], input).stdout);
  assert.equal(snapshot.allowlist_active,true);
  assert.equal(snapshot.temporary_blocks,1);
  const snapshotDevice = snapshot.devices[0];
  assert.deepEqual(snapshotDevice.channel_checks,[{radio:1,match:false}]);
  assert.equal(snapshotDevice.declined_requests,2);
  assert.deepEqual(snapshotDevice.provision_failure,{step:'wireless',slot:null,completed:2,skipped:1,code:3});
  assert.equal(snapshotDevice.stations[0].moves,2);
  assert.equal(snapshotDevice.stations[0].previous_slot,'radio2_wlan1');
  assert.equal(snapshotDevice.stations[0].alternative_slot,null);
  const diag = snapshotDevice.dtls;
  assert.equal(diag.last_failure.reason,'certificate');
  assert.equal(diag.last_failure.alert,48);
  assert.equal(diag.current.client_version,'DTLSv1.2');
  assert.equal(diag.current.elapsed_ms,30);
  assert.equal(diag.timeouts,0);
  assert.equal(snapshotDevice.slots[0].code, 0);
  assert.deepEqual(snapshotDevice.slots.map(s=>s.slot), ['radio1_wlan1','radio2_wlan3']);
  assert.deepEqual(snapshotDevice.multi_link, { requests: 1, links: 2 });
  assert.deepEqual(snapshotDevice.statistics,
    { age: 3, radios: 1, wlans: 1 });
  assert.equal(run(['snapshot'], secret).status, 1);
  assert.equal(run(['watch','-bad', '1']).status, 1);
  fs.writeFileSync(dir + '/ssh', '#!/bin/sh\necho private-fixture >&2\necho \'' + input + '\'\n', { mode: 0o700 });
  const watch = run(['watch', 'lab', '1']);
  assert.equal(watch.status, 0);
  assert.equal(JSON.parse(watch.stdout.trim().split('\n').pop()).samples, 1);
  fs.writeFileSync(dir + '/ssh', '#!/bin/sh\necho private-fixture >&2\nexit 1\n');
  const offline = run(['watch', 'lab', '1']);
  assert.equal(offline.status, 1);
  assert.match(offline.stdout, /unavailable/);
  const observe = observer();
  assert.equal(observe(state).controller, 1);
  state.instance = 'restarted';
  state.devices[0].stations[0].slot = 'radio1_wlan2';
  const moved = observe(state);
  assert.equal(moved.controller, 2);
  assert.equal(moved.devices[0].stations[0].client, 1);
  assert.equal(moved.devices[0].stations[0].slot, 'radio1_wlan2');
  state.devices[0].dtls.current = {state:secret,stage:secret,reason:secret,client_version:secret,alert:secret};
  state.devices[0].dtls.last_failure.reason = secret;
  state.devices[0].phase = state.devices[0].stations[0].slot = secret;
  assert(!JSON.stringify(observe(state)).includes(secret));

  const req = Buffer.from('00104300000000000000000101000300', 'hex');
  const reply = Buffer.from(req);
  reply[11] = 2;
  const dtls = Buffer.from('0100000016feff000000000000000000010017fefd0001000000000001000100','hex');
  for (const le of [true, false]) {
    const out = capture(le, [
      [frame(50000,5246,req)], [frame(5246,50000,reply)], [frame(5246,50000,dtls)],
      [frame(5246,50000,dtls.subarray(0,-1))], [frame(68,67,Buffer.from(secret))],
      [frame(67,68,Buffer.alloc(0))], [frame(50000,5247,req)], [req,5]
    ]);
    assert.equal(out.frames,8);
    assert.equal(out.toController.discovery,1);
    assert.equal(out.fromController.discovery,1);
    assert.equal(out.fromController.handshake,1);
    assert.equal(out.fromController.application,1);
    assert.equal(out.unparsed,1);
    assert.equal(out.truncated,1);
    assert.equal(out.dataPort,1);
    assert.equal(out.toDhcpServer,1);
    assert.equal(out.fromDhcpServer,1);
    assert.deepEqual(JSON.parse(run(['pcap',dir + '/test']).stdout),out);
  }
  // Compare Access-Accept and the first DHCP packet without exporting identifiers.
  function radius(code, attrs=Buffer.alloc(0)) {
    const b=Buffer.alloc(20);
    b[0]=code;b[1]=7;b.writeUInt16BE(20+attrs.length,2);
    return code===1?frame(40100,1812,Buffer.concat([b,attrs])):frame(1812,40100,b);
  }
  const mac=Buffer.from('02000000000a','hex');
  const idText=mac.toString('hex').match(/../g).join('-');
  const attrs=Buffer.concat([Buffer.from([31,19]),Buffer.from(idText),Buffer.from([30,2+secret.length]),Buffer.from(secret)]);
  const discover=Buffer.alloc(244);
  discover.set([1,1,6]);mac.copy(discover,28);discover.writeUInt32BE(0x63825363,236);
  discover.set([53,1,1,255],240);
  const dhcp=frame(68,67,discover), access=radius(1,attrs);
  for(const le of [true,false]){
    const trial=(code,delta)=>capture(le,[[access],[radius(code),0,20000],[dhcp,0,20000+delta]]).admission;
    const yes=trial(2,5000);
    assert.equal(yes.withStation,1);assert.equal(yes.withCalledStation,1);
    assert.equal(yes.afterAccept,1);assert.equal(yes.minGapMs,5);
    assert(!JSON.stringify(yes).includes(idText));
    assert.equal(run(['pcap',dir+'/test']).status,0);
    assert.equal(trial(2,-3000).maxGapMs,-3);
    assert.equal(capture(le,[[dhcp],[access,0,2000],[radius(2),0,6000]]).admission.beforeRequest,1);
    const request=Buffer.from(discover);request[242]=3;
    assert.equal(capture(le,[[access],[radius(2),0,100],[frame(68,67,request),0,200]]).admission.minGapMs,0.1);
    request[12]=1;
    assert.equal(capture(le,[[access],[radius(2)],[frame(68,67,request)]]).admission.dhcpStarts,0);
    assert.equal(trial(2,0).simultaneous,1);
    assert.equal(trial(3,5000).minGapMs,null);
    assert.equal(trial(11,5000).challenges,1);
    assert.equal(capture(le,[[access],[access],[radius(2)],[dhcp]]).admission.ambiguous,1);
    assert.equal(capture(le,[[radius(1,Buffer.from([31,40]))]]).admission.malformed,1);
  }
  function record(type, body, epoch = 0) {
    const h = Buffer.alloc(17);
    h[0]=1; h[4]=type; h.writeUInt16BE(0xfeff,5);
    h.writeUInt16BE(epoch,7); h.writeUInt16BE(body.length,15);
    return Buffer.concat([h,body]);
  }
  function hello(type, body, offset=0) {
    const h = Buffer.alloc(12);
    h[0]=type; h.writeUIntBE(body.length,1,3); h.writeUIntBE(offset,6,3);
    h.writeUIntBE(body.length,9,3);
    return record(22,Buffer.concat([h,body]));
  }
  const common=Buffer.alloc(35);
  common.writeUInt16BE(0xfefd);
  common.write(secret,2);
  const server=Buffer.concat([common,Buffer.from([0,53,0])]);
  const wire=capture(true,[
    [frame(50000,5246,hello(1,Buffer.concat([common,Buffer.from([0,0,2,0,53,1,0])])))],
    [frame(5246,50000,hello(3,Buffer.from([254,255,1,1])))],
    [frame(5246,50000,hello(2,server))], [frame(5246,50000,hello(2,server,1))],
    [frame(50000,5246,record(21,Buffer.from([2,48])))],
    [frame(50000,5246,record(21,Buffer.from([2,70]),1))]
  ]);
  assert.equal(wire.toController.lastClientVersion,'DTLSv1.2');
  assert.equal(wire.fromController.cookieChallenges,1);
  assert.equal(wire.fromController.serverHellos,1);
  assert.equal(wire.fromController.lastServerVersion,'DTLSv1.2');
  assert.equal(wire.fromController.lastCipherId,53);
  assert.equal(wire.toController.lastPlainAlert,48);
  assert(!JSON.stringify(wire).includes(secret));
  fs.truncateSync(dir + '/test',26);
  assert.throws(() => summarize(dir + '/test'));
  fs.writeFileSync(dir + '/test',secret);
  assert.equal(run(['pcap',dir + '/test']).status,1);
  console.log('Lab tools passed');
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
