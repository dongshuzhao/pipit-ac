// SPDX-License-Identifier: GPL-3.0-only
// Shared input checks and channel mapping for offline wired XAP replays.
'use strict';

const flag=x=>typeof x==='boolean';
const byte=x=>Number.isInteger(x) && x>=0 && x<=255;
function fields(obj,schema) {
  return obj && typeof obj==='object' && !Array.isArray(obj) &&
    Object.keys(obj).every(k=>Object.hasOwn(schema,k) && (obj[k]===null || schema[k](obj[k])));
}

// The named Neighbor Report service and BTM use this byte mapping.
// Scan-backed reports use a separate Country and channel lookup.
// It does not validate a channel or establish a regulatory domain.
function operatingClass(channel) {
  if (channel==null) return null;
  if (channel>=1 && channel<=13) return 81;
  if (channel===14) return 82;
  if (channel===16) return 112;
  if (channel>=36 && channel<=48) return 115;
  if ([52,56,60,64].includes(channel)) return 118;
  if (channel>=100 && channel<=140 && channel%4===0) return 121;
  if (channel>=149 && channel<=169) return 125;
  return 255;
}

module.exports={byte,flag,fields,operatingClass};
