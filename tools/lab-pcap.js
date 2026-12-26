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

function packet(frame, out) {
  if (frame.length < 14) return false;
  let p = 14, type = frame.readUInt16BE(12);
  while (type === 0x8100 || type === 0x88a8) {
    if (p + 4 > frame.length) return false;
    type = frame.readUInt16BE(p + 2);
    p += 4;
  }
  if (type !== 0x0800) return true;
  if (p + 20 > frame.length || (frame[p] >> 4) !== 4) return false;
  if (frame[p + 9] !== 17) return true;
  const ihl = (frame[p] & 15) * 4, end = p + frame.readUInt16BE(p + 2);
  if (ihl < 20 || end > frame.length || (frame.readUInt16BE(p + 6) & 0x3fff)) return false;
  p += ihl;
  if (p + 8 > end || p + frame.readUInt16BE(p + 4) !== end) return false;
  const src = frame.readUInt16BE(p), dst = frame.readUInt16BE(p + 2);
  if (dst === 67 && src === 68) out.toDhcpServer++;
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
  const out = { frames: 0, truncated: 0, unparsed: 0, toDhcpServer: 0, fromDhcpServer: 0,
    toController: direction(), fromController: direction(), dataPort: 0 };
  for (let p = 24; p < data.length;) {
    const size = u32(p + 8), original = u32(p + 12);
    p += 16;
    if (p + size > data.length || size > original) throw Error();
    out.frames++;
    if (size < original) out.truncated++;
    else if (!packet(data.subarray(p, p + size), out)) out.unparsed++;
    p += size;
  }
  return out;
}
module.exports = { summarize };
