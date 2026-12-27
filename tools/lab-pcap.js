// SPDX-License-Identifier: GPL-3.0-only
// Offline counters for one mirrored lab AP. No addresses or payloads in results.
'use strict';
const fs = require('node:fs');

// Inspect complete, unfragmented plaintext messages only. Record headers
// and encrypted epochs do not establish a negotiated protocol version.
function plaintext(body, kind, toController, counts) {
  if (kind === 'alert' && body.length === 2 && [1,2].includes(body[0]))
    counts.lastPlainAlert = body[1];
  if (kind !== 'handshake') return;
  for (let p = 0; p + 12 <= body.length;) {
    const type = body[p], length = body.readUIntBE(p + 1, 3);
    const offset = body.readUIntBE(p + 6, 3), size = body.readUIntBE(p + 9, 3);
    p += 12;
    if (p + size > body.length) break;
    const msg = body.subarray(p, p + size);
    p += size;
    if (offset || size !== length) continue;
    if (type === 3 && !toController && size >= 3 && msg[2] === size - 3)
      counts.cookieChallenges++;
    if (size < 38 || msg[34] > 32) continue;
    const version = {0xfeff:'DTLSv1',0xfefd:'DTLSv1.2'}[msg.readUInt16BE(0)];
    if (!version) continue;
    const next = 35 + msg[34];
    if (type === 1 && toController && next + 3 <= size) {
      const suites = next + 1 + msg[next];
      if (suites + 2 > size) continue;
      const bytes = msg.readUInt16BE(suites);
      if (bytes < 2 || bytes % 2 || suites + 2 + bytes >= size) continue;
      counts.clientHellos++;
      counts.lastClientVersion = version;
    } else if (type === 2 && !toController && next + 3 <= size) {
      counts.serverHellos++;
      counts.lastServerVersion = version;
      counts.lastCipherId = msg.readUInt16BE(next);
    }
  }
}

function control(data, toController, counts) {
  if (data.length < 8) return false;
  if (data.readUInt32BE(0) === 0x01000000) {
    let pos = 4;
    const records = [];
    while (pos < data.length) {
      if (pos + 13 > data.length || data[pos + 1] !== 0xfe) return false;
      const kind = ['changeCipherSpec','alert','handshake','application'][data[pos] - 20];
      if (!kind) return false;
      const end = pos + 13 + data.readUInt16BE(pos + 11);
      records.push({ kind, body: data.readUInt16BE(pos + 3) === 0 ? data.subarray(pos + 13, end) : null });
      pos = end;
    }
    if (pos !== data.length) return false;
    for (const { kind, body } of records) {
      counts[kind]++;
      if (body) plaintext(body, kind, toController, counts);
    }
    return true;
  }
  const header = (data[1] >> 3) * 4;
  if (data[0] !== 0 || header < 8 || header + 8 > data.length || (data[3] & 0x80))
    return false;
  if (data.readUInt32BE(header) !== (toController ? 1 : 2)) return false;
  const length = data.readUInt16BE(header + 5);
  if (length < 3 || header + 5 + length !== data.length) return false;
  counts.discovery++;
  return true;
}

// Offline timing evidence only. Never output addresses, attributes or packet bytes.
// Match only a single unambiguous request/response per client in a short trial.
function admission() {
  const requests = new Map(), clients = new Map();
  const summary = {requests:0, accepts:0, rejects:0, challenges:0, malformed:0,
    withStation:0, withCalledStation:0, dhcpStarts:0, ambiguous:0, overflow:false,
    beforeRequest:0, beforeAccept:0, afterAccept:0, simultaneous:0, minGapMs:null, maxGapMs:null};
  function client(mac) {
    if (!clients.has(mac)) {
      if (clients.size >= 4096) { summary.overflow=true; return {}; }
      clients.set(mac,{});
    }
    return clients.get(mac);
  }
  function dhcp(b,time) {
    if (b.length < 244 || b[0]!==1 || b[1]!==1 || b[2]!==6 || b.readUInt32BE(236)!==0x63825363) return;
    let type=0;
    for (let i=240;i<b.length;) {
      const key=b[i++];
      if (key===255) break;
      if (!key) continue;
      if (i>=b.length) return;
      const size=b[i++];
      if (i+size>b.length) return;
      if (key===53) {
        if (type || size!==1) return;
        type=b[i];
      }
      i+=size;
    }
    if (b.readUInt32BE(12)!==0 || (type!==1 && type!==3)) return;
    const mac=b.toString('hex',28,34);
    if ((b[28]&1) || mac==='000000000000') return;
    summary.dhcpStarts++;
    const row=client(mac);
    if (row.first==null || time<row.first) row.first=time;
  }
  function radius(b,time,tuple,request) {
    if (b.length<20 || b.readUInt16BE(2)!==b.length || b.length>4096) return summary.malformed++;
    const code=b[0], key=tuple+'/'+b[1];
    let mac, called=false;
    for (let i=20;i<b.length;) {
      const n=b[i+1];
      if (!n || n<2 || i+n>b.length) return summary.malformed++;
      if (request && b[i]===31) {
        if (mac!==undefined) return summary.malformed++;
        const text=b.toString('latin1',i+2,i+n);
        mac=/^(?:[a-f0-9]{2}([:-])(?:[a-f0-9]{2}\1){4}[a-f0-9]{2}|[a-f0-9]{12})$/i.test(text)
          ? text.toLowerCase().replace(/[:-]/g,'') : '';
      }
      if (b[i]===30 && n>2) called=true;
      i+=n;
    }
    if (request) {
      if (code!==1) return;
      summary.requests++;
      if (called) summary.withCalledStation++;
      if (requests.size>=4096) { summary.overflow=true; return; }
      const prior=requests.get(key);
      if (prior) prior.ambiguous=true;
      let row={};
      if (mac && mac!=='000000000000' && !(parseInt(mac.slice(0,2),16)&1)) {
        summary.withStation++;
        row=client(mac);
        if (prior || row.sent!=null) row.ambiguous=true;
        row.sent=time;
      }
      requests.set(key,row);
    } else if ([2,3,11].includes(code)) {
      summary[code===2?'accepts':code===3?'rejects':'challenges']++;
      const row=requests.get(key);
      if (!row) return;
      if (row.reply!=null || code!==2 || time<row.sent) row.ambiguous=true;
      row.reply=time;
    }
  }
  function finish() {
    for (const row of clients.values()) {
      if (row.ambiguous) { summary.ambiguous++; continue; }
      if (summary.overflow || row.reply==null || row.first==null ||
          Math.max(row.first,row.reply)-Math.min(row.sent,row.first)>30000000) continue;
      if (row.first<row.sent) summary.beforeRequest++;
      const gap=(row.first-row.reply)/1000;
      summary[gap<0?'beforeAccept':gap>0?'afterAccept':'simultaneous']++;
      summary.minGapMs=Math.min(summary.minGapMs??gap,gap);
      summary.maxGapMs=Math.max(summary.maxGapMs??gap,gap);
    }
    return summary;
  }
  return {radius,dhcp,finish};
}

function packet(frame, out, timing, time) {
  if (frame.length < 14) return false;
  let p = 14, type = frame.readUInt16BE(12);
  while (type === 0x8100 || type === 0x88a8) {
    if (p + 4 > frame.length) return false;
    type = frame.readUInt16BE(p + 2);
    p += 4;
  }
  if (type !== 0x0800) return true;
  if (p + 20 > frame.length || (frame[p] >> 4) !== 4) return false;
  const protocol=frame[p+9];
  if (protocol!==17 && protocol!==2) return true;
  const counts=out.multicast[p===14?'untagged':p===18?'tagged':'stacked'];
  const ihl = (frame[p] & 15) * 4, end = p + frame.readUInt16BE(p + 2);
  if (ihl < 20 || end > frame.length || (frame.readUInt16BE(p + 6) & 0x3fff)) return false;
  const from=frame.readUInt32BE(p+12), to=frame.readUInt32BE(p+16);
  p += ihl;
  if (p+8>end) return false;
  if (protocol===2) {
    const kind=frame[p];
    if (kind===0x11) {
      if (end-p!==8 && (end-p<12 || end-p!==12+4*frame.readUInt16BE(p+10))) return false;
      counts.queries++;
    } else if (kind===0x22) {
      let start=p+8;
      for (let n=frame.readUInt16BE(p+6); n>0; n--) {
        if (start+8>end) return false;
        start+=8+4*(frame[start+1]+frame.readUInt16BE(start+2));
      }
      if (start!==end) return false;
      counts.reports++;
    } else if ([0x12,0x16,0x17].includes(kind)) {
      if (p+8!==end) return false;
      counts[kind===0x17?'leaves':'reports']++;
    }
    return true;
  }
  if (p + frame.readUInt16BE(p + 4) !== end) return false;
  if ((to>>>28)===14) counts.udp++;
  const src = frame.readUInt16BE(p), dst = frame.readUInt16BE(p + 2);
  if (dst === 67 && src === 68) {
    out.toDhcpServer++;
    timing.dhcp(frame.subarray(p+8,end),time);
  } else if (dst===1812 || src===1812) {
    const request=dst===1812 && (src!==1812 || frame[p+8]===1);
    const tuple=request?[from,src,to,dst]:[to,dst,from,src];
    timing.radius(frame.subarray(p+8,end),time,tuple.join('/'),request);
  }
  else if (dst === 68 && src === 67) out.fromDhcpServer++;
  else if (dst === 5246 || src === 5246) {
    if (dst === src) return false;
    const counts = dst === 5246 ? out.toController : out.fromController;
    counts.datagrams++;
    return control(frame.subarray(p + 8, end), dst === 5246, counts);
  } else if (dst === 5247 || src === 5247) out.dataPort++;
  return true;
}

function summarize(path) {
  const stat = fs.statSync(path);
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw Error();
  const data = fs.readFileSync(path);
  const magic = data.toString('hex', 0, 4);
  if (!['d4c3b2a1','a1b2c3d4','4d3cb2a1','a1b23c4d'].includes(magic)) throw Error();
  const le = magic.endsWith('b2a1');
  const u32 = i => le ? data.readUInt32LE(i) : data.readUInt32BE(i);
  if (u32(20) !== 1) throw Error();
  const direction = () => ({ datagrams: 0, discovery: 0, changeCipherSpec: 0,
    handshake: 0, alert: 0, application: 0, clientHellos: 0, serverHellos: 0, cookieChallenges: 0 });
  const bucket=()=>({queries:0,reports:0,leaves:0,udp:0});
  const multicast={untagged:bucket(),tagged:bucket(),stacked:bucket()};
  const out = { multicast, frames: 0, truncated: 0, unparsed: 0, toDhcpServer: 0, fromDhcpServer: 0,
    toController: direction(), fromController: direction(), dataPort: 0 };
  const timing=admission(), nano=['4d3cb2a1','a1b23c4d'].includes(magic);
  for (let p = 24; p < data.length;) {
    const time=u32(p)*1000000+Math.floor(u32(p+4)/(nano?1000:1));
    const size = u32(p + 8), original = u32(p + 12);
    p += 16;
    if (p + size > data.length || size > original) throw Error();
    out.frames++;
    if (size < original) out.truncated++;
    else if (!packet(data.subarray(p, p + size), out, timing, time)) out.unparsed++;
    p += size;
  }
  out.admission=timing.finish();
  return out;
}
module.exports = { summarize };
