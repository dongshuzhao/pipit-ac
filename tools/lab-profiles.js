// SPDX-License-Identifier: GPL-3.0-only
// Compare reviewed metadata only. No scanning, vendor files or raw status.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { isDeepStrictEqual } = require('node:util');
const resources='../luci-app-pipit/htdocs/luci-static/resources/pipit/';
const { createIndex } = require(resources+'roaming.js');

let index;
function registry() {
  if (!index) {
    const file=path.join(__dirname,resources,'roaming-profiles.json');
    const info=fs.lstatSync(file);
    if (!info.isFile() || info.size>65536) throw Error();
    index=createIndex(JSON.parse(fs.readFileSync(file,'utf8')));
    if (!index) throw Error();
  }
  return index;
}

const profiles=()=>registry().byId;

function describe(left,right) {
  const all=profiles();
  if (left===undefined) return {schema:1,controller:'r5010',profiles:[...all.values()]};
  const a=all.get(left);
  if (!a) throw Error();
  if (right===undefined) return a;
  const b=all.get(right);
  if (!b) throw Error();
  const differences={};
  // Additional host evidence belongs to the exact build. Keep single
  // records and the packaged LuCI registry unchanged.
  const {emptyReply}=require('./lab-reply');
  const empty=[emptyReply(left),emptyReply(right)];
  if (empty[0]!==empty[1]) differences['neighborReply.empty']=empty;
  const {btmPath,btmRefusal}=require('./lab-btm');
  const btm=[btmPath(left),btmPath(right)];
  if (btm[0]!==btm[1]) differences['btm.path']=btm;
  const refusal=[btmRefusal(left),btmRefusal(right)];
  if (refusal[0]!==refusal[1]) differences['btm.refusal']=refusal;
  const {domainWriter,rsnWriter}=require('./lab-ft');
  const writers=[domainWriter(left),domainWriter(right)];
  if (writers[0]!==writers[1]) differences['ft.domainWriter']=writers;
  const rsn=[rsnWriter(left),rsnWriter(right)];
  if (rsn[0]!==rsn[1]) differences['ft.rsnWriter']=rsn;
  for (const key of ['source','join.ft18','join.control25','join.extra53',
    'setup.k','setup.v','setup.r','hardware.k','hardware.v','hardware.r']) {
    const value=p=>key.split('.').reduce((obj,k)=>obj?.[k]??null,p);
    const before=value(a), after=value(b);
    if (!isDeepStrictEqual(before,after)) differences[key]=[before,after];
  }
  return {controller:'r5010',left,right,sameProductAndRevision:a.product===b.product && a.revision===b.revision,
    differences};
}

module.exports = { profiles, registry, describe };
