// SPDX-License-Identifier: GPL-3.0-only
// Offline, anonymous client BSSes. No assumed order between AP callbacks.
'use strict';

// Literal MDID at the reviewed driver writers. Never fill in a missing
// advertisement from this table or infer one from an FT switch.
const writers=new Map([
  ['xap3000gi-v1-20211209',0x0041],
  ['xap3000gi-v2-20230209',0x0041]
]);
const domainWriter=build=>writers.get(build)??null;

// Host-only evidence for the generated RSN element. A matching domain
// writer or a related firmware build cannot select this path.
const rsnWriters=new Map([
  ['xap3000gi-v1-20211209','xap3000gi_generated'],
  ['xap3000gi-v2-20230209','xap3000gi_generated']
]);
const rsnWriter=build=>rsnWriters.get(build)??null;

// Shared with roam-air. The third MDIE octet is a separate policy byte.
const domainId=b=>b.readUInt16LE(0);
const ftSelector=(b,p=0)=>b.readUIntBE(p,3)===0x000fac &&
  [3,4,9,13,16,17,19].includes(b[p+3]) ? b[p+3] : 0;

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

function replayFt(plan,build,setup,observations) {
  const bad={status:'unsupported'};
  // Other builds may have a similar switch handler but different reload paths.
  if (domainWriter(build)===null || setup?.r!=='ft_checked' ||
      !fields(plan,['cachedR','sharedR','acMarker','events']) ||
      ![plan.cachedR,plan.sharedR].every(x=>x==null || bit(x)) || !flag(plan.acMarker) ||
      !Array.isArray(plan.events) || !plan.events.length || plan.events.length>16) return bad;
  let {cachedR=null,sharedR=null,acMarker=null}=plan;
  const events=[];
  for (const e of plan.events) {
    const steps=[];
    switch (e?.event) {
      case 'beacon':
      case 'probeResponse':
        if (!observations || !observations.sample(e)) return bad;
        break;
      case 'rsnInput':
        // A new, independent sample at the builder. Never substitute
        // a prior read for a missing final mask.
        if (!observations || !fields(e,['event','finalAkm','refresh']) || !mask(e.finalAkm) ||
            (e.refresh!==undefined && !validRefresh(e.refresh))) return bad;
        break;
      case 'gap':
      case 'rejoin':
        if (!observations || !fields(e,['event'])) return bad;
        // Loss of evidence. Neither a reset nor cache survival is proven.
        cachedR=sharedR=acMarker=null;
        break;
      case 'vdevCreate':
        if (!observations || !fields(e,['event'])) return bad;
        // Explicit driver object creation only. A slot allocation, reload
        // or CAPWAP rejoin alone cannot establish this event.
        steps.push({step:'initial_ft_flag',value:false});
        break;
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
    if (observations && e.event!=='beacon' && e.event!=='probeResponse')
      observations.invalidate(e,steps);
    events.push({event:e.event,cachedR,sharedR,acMarker,steps});
  }
  return {status:'simulated',evidence:'synthetic_ft_setup_only',build,events,
    eligibility:null,applied:null,effective:null,advertisement:null,action:null,outcome:null};
}

const octets=(a,n)=>Array.isArray(a) && a.length===n &&
  a.every(x=>Number.isInteger(x) && x>=0 && x<=255);

// Public four-octet selectors in emission order. The priority branch
// bypasses this list. Leave untraced bits and oversized lists unresolved.
const selectorLimit=16;
const selectors=[
  [0x01,'000fac01'],[0x02,'000fac02'],[0x20,'000fac03'],[0x40,'000fac04'],
  [0x80,'000fac05'],[0x100,'000fac06'],[0x400,'000fac08'],[0x800,'000fac09'],
  [0x10000,'000fac0b'],[0x20000,'000fac0c'],[0x40000,'000fac0e'],[0x80000,'000fac0f'],
  [0x100000,'000fac10'],[0x200000,'000fac11'],[0x400000,'000fac12'],
  [0x800000,'506f9a02'],[0x8000,'506f9a01'],[0x1000000,'000fac0d']
];
const knownMask=selectors.reduce((bits,[flag])=>bits|flag,0x4000);
function generatedList(build,akm) {
  if (rsnWriter(build)!=='xap3000gi_generated' || !akm || (akm & ~knownMask)) return null;
  if (akm & 0x4000) return ['00409600'];
  const list=selectors.filter(([bit])=>akm & bit).map(([,selector])=>selector);
  return list.length<=selectorLimit?list:null;
}

// Conditional on the last reached setter succeeding, a stable mask
// through the write and no intervening replacement. Earlier groups never
// supply the driver's read to a later radio or security invocation.
function setterMask(e,steps) {
  const last=steps[steps.length-1];
  if (last?.step!=='ft') return null;
  const reads=last.source==='radio'?e.radio:e.security??e;
  const before=reads?.driverAkm;
  if (before==null || ![2,3].includes(reads.wpa)) return null;
  switch (last.ifDriverSucceeds.ftSuites) {
    case 'add_ft_8021x': return before | 0x20;
    case 'add_ft_psk': return before | 0x40;
    case 'clear_ft_bits': return before & ~0x860;
    case 'no_addition': return before;
    default: return null;
  }
}

function compareList(expected,actual) {
  if (!expected || !actual) return null;
  if (expected.join()===actual.join()) return 'match';
  // Preserve duplicates. A different order alone is a separate finding.
  return [...expected].sort().join()===[...actual].sort().join()?'order_differs':'mismatch';
}

// Independent evidence after the final group, never derived from setter
// success. A failed list write does not prove the old entry disappeared.
function validRefresh(r) {
  const lookup=x=>[undefined,'accepted','miss','failed','unknown'].includes(x);
  return fields(r,['beacon','probeTemplate','application','optional']) &&
    [undefined,'rebuilt','requested','failed','unknown'].includes(r.beacon) &&
    [undefined,'replaced','incremental','retained','failed','unknown'].includes(r.probeTemplate) &&
    lookup(r.application) && lookup(r.optional);
}

function refreshEvidence(r) {
  const {beacon='unknown',probeTemplate='unknown',application='unknown',optional='unknown'}=r;
  // Both builders use application list 1, then the optional buffer.
  const ifLookup=application==='accepted'?'application':application!=='miss'?null:
    optional==='accepted'?'optional':optional==='miss'?'no_override':null;
  return {beacon,probeTemplate,application,optional,ifLookup};
}

// Keep the latest observation for each frame kind, separately from the
// two-BSS comparison of the FT subset. Never echo supplied selectors.
function frameCheck() {
  let state='missing', path=null, comparison=null, seen=null, source=null;
  function invalidate() {
    if (state!=='missing') state='stale';
    path=comparison=seen=source=null;
  }
  function sample(e,expected,refresh) {
    const actual=e.akms?.map(s=>Buffer.from(s).toString('hex'))??null;
    const signature=actual?.join()??null;
    if (state==='inconsistent' || (signature!=null && seen!=null && signature!==seen)) {
      state='inconsistent';
      path=comparison=source=null;
      return;
    }
    seen=signature??seen;
    state='current';
    path=e.rsnPath??null;
    source=null;
    if (refresh) {
      const delivery=e.event==='beacon'?'beacon':e.delivery??'unknown';
      const fresh=delivery==='direct' || (delivery==='beacon' && refresh.beacon==='rebuilt') ||
        (delivery==='template' && refresh.probeTemplate==='replaced');
      const age=fresh?'post_edit':delivery==='template' && refresh.probeTemplate==='retained'?
        'pre_edit':'unknown';
      const lookup=refresh.ifLookup;
      const consistent=fresh && lookup && ['generated','supplied'].includes(path)?
        (path==='generated')===(lookup==='no_override'):null;
      source={delivery,age,consistent};
    }
    comparison=path==='generated' && (!source || source.age==='post_edit')?
      compareList(expected,actual):null;
  }
  return {sample,invalidate,latest:()=>({state,path,comparison,...(source && {source})})};
}

// Only a synthetic MDIE body and complete RSN AKM selectors from ONE
// advertisement. Never accept an RSN payload or combine partial frames.
// Prior samples in this window can veto conflicting data, never fill gaps.
function observationsForBss(build) {
  let state='missing', domain=null, suites=null, seenDomain=null, seenSuites=null;
  let basis=null, ifGenerated=null, refresh=null;
  const beacon=frameCheck(), probeResponse=frameCheck();
  function invalidate(e,steps) {
    if (state!=='missing') state='stale';
    domain=suites=seenDomain=seenSuites=null;
    beacon.invalidate();
    probeResponse.invalidate();
    const final=e.event==='rsnInput';
    refresh=final && e.refresh?refreshEvidence(e.refresh):null;
    const akm=final?e.finalAkm:setterMask(e,steps);
    basis=akm==null?null:final?'final_mask':'if_driver_succeeds';
    ifGenerated=generatedList(build,akm);
  }
  function sample(e) {
    const {mdie,akms}=e;
    if (!fields(e,['event','mdie','akms','rsnPath','delivery']) ||
        (e.delivery!==undefined && (!refresh || e.event!=='probeResponse' ||
          !['direct','template'].includes(e.delivery))) ||
        (e.rsnPath!=null && !['generated','supplied','bypassed'].includes(e.rsnPath)) ||
        (mdie!=null && !octets(mdie,3) && !octets(mdie,0)) ||
        (akms!=null && (!Array.isArray(akms) || akms.length>selectorLimit ||
          !akms.every(s=>octets(s,4))))) return false;
    (e.event==='beacon'?beacon:probeResponse).sample(e,ifGenerated,refresh);
    domain=mdie==null?null:mdie.length?domainId(Buffer.from(mdie)):'absent';
    suites=akms==null?null:0;
    for (const selector of akms??[]) {
      const type=ftSelector(Buffer.from(selector));
      if (type) suites|=1<<type;
    }
    if (state==='inconsistent' || (domain!=null && seenDomain!=null && domain!==seenDomain) ||
        (suites!=null && seenSuites!=null && suites!==seenSuites)) {
      state='inconsistent';
      domain=suites=null;
    } else {
      state='current';
      seenDomain=domain??seenDomain;
      seenSuites=suites??seenSuites;
    }
    return true;
  }
  return {sample,invalidate,latest:()=>({state,domain,suites,
    rsn:{basis,ifGenerated,...(refresh && {refresh}),beacon:beacon.latest(),probeResponse:probeResponse.latest()}})};
}

// Only FT-802.1X and FT-PSK additions are traced on these builds.
// A different FT suite recognized by roam-air stays outside this check.
const reviewed=(1<<3)|(1<<4);
function suiteEvidence(suites) {
  if (suites==null) return 'unknown';
  if (!suites) return 'missing';
  switch (suites & reviewed) {
    case 1<<3: return 'ft_8021x';
    case 1<<4: return 'ft_psk';
    case reviewed: return 'both';
    default: return 'unreviewed';
  }
}

function compareSuites(a,b) {
  if (a===0 || b===0) return 'missing';
  if (a==null || b==null) return 'unknown';
  const shared=a & b;
  if (shared & reviewed) return 'shared';
  if (shared || !(a & reviewed) || !(b & reviewed)) return 'unreviewed';
  return 'disjoint';
}

function compareFt(plan,build,setup,peerSetup) {
  const bad={status:'unsupported'};
  if (!fields(plan,['peer','pair']) || !Array.isArray(plan.pair) || plan.pair.length!==2)
    return bad;
  const sides=[], samples=[];
  for (const [i,side] of plan.pair.entries()) {
    const target=i===0?build:plan.peer;
    const observations=observationsForBss(target);
    const result=replayFt(side,target,i===0?setup:peerSetup,observations);
    if (result.status!=='simulated') return bad;
    const sample=observations.latest();
    samples.push(sample);
    const mdid=sample.domain==null?'unknown':sample.domain==='absent'?'absent':
      sample.domain===domainWriter(result.build)?'matches_writer':'differs_from_writer';
    sides.push({build:result.build,events:result.events,state:sample.state,
      mdid,suite:suiteEvidence(sample.suites),rsn:sample.rsn});
  }
  const [a,b]=samples;
  const domain=a.domain==='absent' || b.domain==='absent'?'absent':
    a.domain==null || b.domain==null?'unknown':a.domain===b.domain?'match':'different';
  const suite=compareSuites(a.suites,b.suites);
  return {status:'simulated',evidence:'synthetic_ft_pair_only',sides,domain,suite,
    eligibility:null,applied:null,effective:null,advertisement:null,negotiated:null,action:null,outcome:null};
}

module.exports={validReads,checkFt,replayFt,compareFt,domainWriter,rsnWriter,domainId,ftSelector};
