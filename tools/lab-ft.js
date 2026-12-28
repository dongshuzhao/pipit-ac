// SPDX-License-Identifier: GPL-3.0-only
// Offline, one anonymous client BSS. No assumed order between AP callbacks.
'use strict';

const fields=(o,keys)=>o!==null && typeof o==='object' && !Array.isArray(o) &&
  Object.keys(o).every(k=>keys.includes(k));
const flag=x=>x==null || typeof x==='boolean';
const bit=x=>x===0 || x===1;
const mask=x=>x==null || (Number.isInteger(x) && x>=0 && x<=0x1ffffff);

function validReads(b,extra) {
  return fields(b,['akm','wpa','driverAkm','openAuth',...extra]) && flag(b.openAuth) &&
    (b.akm==='failed' || mask(b.akm)) && mask(b.driverAkm) &&
    (b.wpa==null || [0,1,2,3,'failed'].includes(b.wpa));
}

// Only for a known call to the checked setter. Both reads are required
// even on disable. Do not infer either from a successful base write.
function checkFt(request,b) {
  const result={r:null,ftSuites:null,mobilityDomain:null};
  if (b.akm==='failed') return {...result,r:'akm_read_failed'};
  if (b.akm==null) return result;
  if (b.wpa==='failed') return {...result,r:'wpa_read_failed'};
  if (b.wpa==null) return result;
  const incompatible=(b.akm&0x400)!==0 || b.wpa===1;
  // With both reads known, the guard can force off even if the supplied
  // request was unobserved. Only report an override of a known enable.
  if (request===0 || incompatible)
    return {r:request===1?'forced_disable':'disable',ftSuites:'clear_ft_bits',mobilityDomain:false};
  if (request==null) return result;
  // Independent driver read. An existing FT bit also prevents an exact match.
  return {r:'enable',ftSuites:b.driverAkm==null?null:b.driverAkm===1?'add_ft_8021x':
    b.driverAkm===2?'add_ft_psk':'no_addition',mobilityDomain:b.openAuth==null?null:!b.openAuth};
}

// Synthetic names for the local authentication handler's base writes,
// in call order. These are neither CAPWAP values nor supported-mode claims.
const modes=new Map([
  ['wpa_rsn_psk',[2,3]], ['wpa_psk',[2,1]], ['rsn_psk',[2,2]], ['rsn_psk_sae',[1026,2]],
  ['wpa_8021x',[1,1]], ['rsn_8021x',[1,2]], ['wpa_rsn_8021x',[1,3]]
]);
const skip=reason=>({step:'skip',reason});
const unknown=reason=>({step:'unknown',reason});
function call(source,request,b) {
  const {r,ftSuites,mobilityDomain}=checkFt(request,b);
  const ftFlag=r==='enable'?true:r==='disable' || r==='forced_disable'?false:null;
  return {step:'ft',source,request,r,ifDriverSucceeds:{ftSuites,ftFlag,mobilityDomain}};
}

function securitySteps(b,sharedR) {
  if (b?.mode==null)
    return fields(b,['mode']) ? [unknown('security_mode')] : null;
  const steps=[];
  function write(field,value,ok) {
    steps.push({step:field,value,ok:ok??null});
    return ok===true;
  }
  if (b.mode==='auth_only') {
    if (!validReads(b,['mode','authWrite']) || !flag(b.authWrite)) return null;
    if (!write('auth',1,b.authWrite)) return steps;
  } else {
    const pair=modes.get(b.mode);
    if (!pair || !validReads(b,['mode','akmWrite','wpaWrite']) ||
        !flag(b.akmWrite) || !flag(b.wpaWrite)) return null;
    const [akm,wpa]=pair;
    if (!write('akm',akm,b.akmWrite) || !write('wpa',wpa,b.wpaWrite)) return steps;
    // The authentication handler can request off before the setter
    // performs its own checks. Neither path changes the cached request.
    if ((akm&0x400) || wpa===1) return [...steps,call('security_off',0,b)];
  }
  return [...steps,call('shared',sharedR,b)];
}

function replayFt(plan,build,setup) {
  const bad={status:'unsupported'};
  // Other builds may have a similar switch handler but different reload paths.
  if (!['xap3000gi-v1-20211209','xap3000gi-v2-20230209'].includes(build) ||
      setup.r!=='ft_checked' || !fields(plan,['cachedR','sharedR','acMarker','events']) ||
      ![plan.cachedR,plan.sharedR].every(x=>x==null || bit(x)) || !flag(plan.acMarker) ||
      !Array.isArray(plan.events) || !plan.events.length || plan.events.length>16) return bad;
  let {cachedR=null,sharedR=null,acMarker=null}=plan;
  const events=[];
  for (const e of plan.events) {
    const steps=[];
    switch (e?.event) {
      case 'control': {
        if (e.r==='failed') {
          if (!fields(e,['event','r'])) return bad;
          steps.push(skip('control_read_failed'));
          break;
        }
        if (!validReads(e,['event','r','enabled']) || !bit(e.r) || !flag(e.enabled)) return bad;
        const old=cachedR;
        cachedR=e.r;
        acMarker=true;
        if (old==null) {
          // The shared switch is written only on a change. If both
          // possible histories agree, its value is still known.
          if (sharedR!==cachedR) sharedR=null;
          steps.push(unknown('previous_control'));
        } else if (old===cachedR) steps.push(skip('unchanged'));
        else {
          sharedR=cachedR;
          steps.push(e.enabled==null?unknown('bss_enabled'):e.enabled?
            call('control',cachedR,e):skip('bss_disabled'));
        }
        break;
      }
      // These two traversals set different steering flags. Both then
      // consult the same roaming record for k, v and r.
      case 'steeringStart':
      case 'steeringStop': {
        if (!validReads(e,['event','steerable','enabled']) ||
            !flag(e.steerable) || !flag(e.enabled)) return bad;
        const guards=[e.steerable,e.enabled,acMarker];
        steps.push(guards.includes(false)?skip('bss_guard'):guards.some(x=>x==null)?
          unknown('bss_guard'):call('record',cachedR,e));
        break;
      }
      case 'radioChange':
        // Reached the changed-radio branch. The later radio profile
        // read is separate and cannot be inferred from this assignment.
        if (!fields(e,['event','r']) || !bit(e.r)) return bad;
        sharedR=e.r;
        break;
      case 'reload': {
        if (!fields(e,['event','security','radio']) ||
            (e.security===undefined && e.radio===undefined)) return bad;
        // Only groups actually reached on this pass. The slot loop
        // continues to the radio group even after an earlier failure.
        if (e.security!==undefined) {
          const base=securitySteps(e.security,sharedR);
          if (!base) return bad;
          steps.push(...base);
        }
        if (e.radio!==undefined) {
          if (!validReads(e.radio,['r']) || (e.radio.r!=null && !bit(e.radio.r))) return bad;
          steps.push(call('radio',e.radio.r??null,e.radio));
        }
        break;
      }
      case 'toggle': {
        // Isolated service toggle. The enable flag alone does not
        // run authentication. A changed name queues both groups,
        // even when the off branch supplied an empty name.
        if (!fields(e,['event','enabled','nameChanged','security']) ||
            typeof e.enabled!=='boolean' || !flag(e.nameChanged)) return bad;
        if (e.nameChanged!==true) {
          if (e.security!==undefined) return bad;
          steps.push(e.nameChanged===false?skip('no_direct_ft'):unknown('name_change'));
          break;
        }
        const base=securitySteps(e.security===undefined?{}:e.security,sharedR);
        if (!base) return bad;
        steps.push({step:'name',request:e.enabled?'set':'clear'},...base);
        break;
      }
      case 'allocate':
        if (!fields(e,['event'])) return bad;
        steps.push(skip('no_direct_ft'));
        break;
      default: return bad;
    }
    events.push({event:e.event,cachedR,sharedR,acMarker,steps});
  }
  return {status:'simulated',evidence:'synthetic_ft_setup_only',build,events,
    eligibility:null,applied:null,effective:null,advertisement:null,action:null,outcome:null};
}

module.exports={validReads,checkFt,replayFt};
