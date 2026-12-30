// SPDX-License-Identifier: GPL-3.0-only
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const root='../luci-app-pipit/htdocs/luci-static/resources/pipit/';
const data=require(root+'roaming-profiles.json');
const {createIndex,compare,joinProduct,networks,security}=require(root+'roaming.js');
const {describe}=require('../tools/lab-profiles');

module.exports = (run,secret)=>{
  const index=createIndex(data);
  const matrix=fs.readFileSync('docs/compatibility.md','utf8');
  const all=run(['roam-profiles']);
  assert.equal(all.status,0);
  assert.deepEqual(JSON.parse(all.stdout),data);
  for (const p of data.profiles) {
    assert(matrix.includes('| '+p.model+' | '+p.product+' | '+p.revision+' |'));
    assert(matrix.includes(p.source==='firmware' ?
      '| '+p.model+' | V'+p.revision+' | '+p.firmware+' |' : p.firmware));
    for(const test of Object.values(p.hardware)) if(test)
      assert(fs.existsSync('docs/reports/'+test.report.split('#')[0]+'.md'));
  }
  // Fail closed on schema drift, ambiguous identities and unreviewed input.
  const first=data.profiles.find(p=>p.setup);
  const invalid=change=>{
    const copy=structuredClone(data);
    change(copy,copy.profiles.find(p=>p.setup));
    assert.equal(createIndex(copy),null);
  };
  invalid(d=>d.controller='r488');
  invalid(d=>d.profiles=Array(129).fill(first));
  invalid((d,p)=>d.profiles.push({...p,id:'duplicate-build'}));
  invalid((d,p)=>d.profiles.push({...p,product:1,id:'other-product'}));
  invalid((d,p)=>d.profiles.push({...p,id:'other-name',model:'TL-XAP9876-PoE'}));
  invalid((d,p)=>p.id=d.profiles[0].id);
  invalid((d,p)=>p.source='transport_only');
  invalid(d=>d.profiles.find(p=>p.source==='transport_only').hardware.k={test:'E41',result:'passed',report:'example#trial'});
  invalid((d,p)=>p.firmware='1.0.9 Build 20210229 Rel.1');
  invalid((d,p)=>p.join.ft18=1);
  invalid((d,p)=>p.setup.k='supported');
  invalid((d,p)=>p.hardware.r=true);
  invalid((d,p)=>p.hardware.v={test:'E43',result:'passed',report:'example#trial'});
  invalid((d,p)=>p.private=secret);

  const stub='xap1800gi-v1-20211202',other='xap1800gi-v1-20220704';
  const panel='xap1807gc-v1-20211202',standard='xap3000gi-v1-20211209',edition='xap3000gi-v2-20230209';
  const cli=(...args)=>JSON.parse(run(['roam-profiles',...args]).stdout);
  assert.deepEqual(cli(stub),index.byId.get(stub));
  assert.deepEqual(cli(stub,standard).differences,{
    'ft.domainWriter':[null,0x0041],
    'ft.rsnWriter':[null,'xap3000gi_generated'],
    'join.ft18':[false,true],'setup.k':['rrm','neighbor_bit'],
    'setup.v':['interface_btm','main_bss'],'setup.r':['ft_stub','ft_checked']});
  assert.deepEqual(cli(standard,edition).differences,{
    'neighborReply.empty':['empty_suppressed','token_only_possible']});
  assert.deepEqual(describe(edition,standard).differences['neighborReply.empty'],
    ['token_only_possible','empty_suppressed']);
  for (const build of [stub,panel,standard,edition]) {
    const {differences}=describe(build,other);
    assert.deepEqual(differences['btm.path'],['ac_first_three',null]);
    assert.deepEqual(differences['btm.refusal'],['pending_can_retry',null]);
    assert.equal(differences['hardware.v'],undefined);
  }
  assert.deepEqual(cli(other,stub).differences['btm.refusal'],[null,'pending_can_retry']);
  const wifi5='ap1200gi-v3-20200812';
  assert.deepEqual(cli(wifi5),index.byId.get(wifi5));
  assert.equal(describe(wifi5).setup,null);
  assert.equal(describe(wifi5).join,null);
  assert.equal(describe(wifi5).hardware.v,null);
  const btm=cli(wifi5,standard).differences;
  assert.deepEqual(btm['btm.path'],['radio_countdown','ac_first_three']);
  assert.deepEqual(btm['btm.refusal'],['wnm_default_return','pending_can_retry']);
  assert.deepEqual(describe(other,wifi5).differences['btm.refusal'],[null,'wnm_default_return']);
  assert.deepEqual(describe(edition,other).differences['ft.domainWriter'],[0x0041,null]);
  assert.deepEqual(describe(edition,other).differences['ft.rsnWriter'],['xap3000gi_generated',null]);
  assert.equal(describe(standard,edition).sameProductAndRevision,false);
  assert.equal(describe(stub,other).sameProductAndRevision,true);
  assert.deepEqual(describe(stub,other).differences['join.ft18'],[false,null]);
  assert.deepEqual(describe(stub,other).differences['neighborReply.empty'],['empty_suppressed',null]);
  assert.equal(run(['roam-profiles',stub,secret]).status,1);
  assert.equal(run(['roam-setup','r5010',other],'{}').status,1);

  const device=id=>{
    const p=index.byId.get(id);
    return {model:p.model,hardware:p.revision,firmware:p.firmware,status:'adopted',
      connected:true,driver:'modern',roaming_join:p.join,
      capabilities:{source:'join',hardware:p.revision,model_id:p.product}};
  };
  const review=(id,overrides={})=>compare(index,{...device(id),...overrides});
  for(const id of [stub,panel,standard,edition]){
    const ap=device(id);
    assert.deepEqual(joinProduct(ap),{product:ap.capabilities.model_id,revision:ap.hardware});
    assert.equal(joinProduct({...ap,connected:false}),null);
    assert.equal(joinProduct({...ap,capabilities:{...ap.capabilities,source:'discovery'}}),null);
    assert.equal(review(id).profile.id,id);
    assert.equal(review(id).refusal,'pending_can_retry');
    assert.deepEqual(review(id).differences,[]);
    assert.equal(review(id,{capabilities:{...ap.capabilities,source:'discovery'}}).kind,'missing');
    assert.equal(review(id,{hardware:'8.0'}).kind,'conflict');
    assert.equal(review(id,{capabilities:{...ap.capabilities,hardware:'8.0'}}).kind,'conflict');
    assert.equal(review(id,{hardware:'8.0',capabilities:{...ap.capabilities,hardware:'8.0'}}).kind,'unknown');
    assert.equal(review(id,{capabilities:{...ap.capabilities,model_id:0}}).kind,'missing');
    assert.equal(review(id,{firmware:'1.0.9'}).kind,'incomplete');
    assert.equal(review(id,{roaming_join:{ft18:true}}).flags,null);
    assert.equal(review(id,{connected:false}).flags,null);
    assert.equal(review(id,{status:'pending'}).profile,undefined);
    const newer=review(id,{firmware:'1.0.37 Build 20260517 Rel.1'});
    assert.equal(newer.hint.id,id);
    assert.equal(newer.profile,undefined);
    assert.equal(newer.refusal,undefined);
    for(const key of ['ft18','control25','extra53']){
      const flags={...ap.roaming_join,[key]:!ap.roaming_join[key]};
      assert.deepEqual(review(id,{roaming_join:flags}).differences,[key]);
    }
  }
  assert.equal(review(panel,{model:'xap1807gc-PoEDC V1.0'}).profile.id,panel);
  assert.equal(review(edition,{model:device(standard).model}).profile.id,edition);
  assert.equal(review(standard,{model:device(edition).model}).kind,'conflict');
  assert.equal(review(standard,{model:device(panel).model}).kind,'conflict');
  assert.equal(review(standard,{model:device(standard).model+' Plus'}).kind,'conflict');
  assert.equal(review(other).kind,'related');
  assert.equal(review(other).refusal,undefined);
  assert.equal(review(wifi5).refusal,'wnm_default_return');
  assert.equal(review('ap306i-v3-20200813').refusal,null);
  assert.equal(review(other).hint.id,stub);
  assert.equal(review(other).profile,undefined);
  for (const id of ['ap306i-v3-20200813','ap1200gi-v3-20200812','7ap5100hi-v1-20250305']) {
    assert.equal(review(id).profile.setup,null);
    assert.equal(review(id).profile.join,null);
  }
  const hypothetical=structuredClone(data);
  hypothetical.profiles.find(p=>p.id===stub).hardware.r={test:'E43',result:'passed',report:'example#trial'};
  const mixed=compare(createIndex(hypothetical),device(stub));
  assert.equal(mixed.reviewFT,true);
  assert.equal(mixed.profile.setup.r,'ft_stub');
  assert.equal(mixed.profile.hardware.r.result,'passed');
  assert.equal(compare(createIndex(hypothetical),device(other)).profile,undefined);
  const more=structuredClone(data);
  more.profiles.push({...first,id:'second-review',firmware:'1.0.12 Build 20220704 Rel.1'});
  assert.equal(compare(createIndex(more),device(other)).kind,'unknown');

  const w={ssid:'Lab',slot:'radio1_wlan1',security:1,auth:1};
  const ap={...device(standard),configured:true,provision_status:'confirmed',networks:[w]};
  assert.deepEqual(networks(ap),[w]);
  for(const change of [{configured:false},{connected:false},{status:'pending'},{driver:'probe'},
    {provision_status:'pending'},{provision_status:'failed'},{schedule_deferred:true},
    {scheduled_off:[w.slot]},{reconciliation:[{slot:w.slot,desired:false}]},
    {networks:[w,w]},{networks:Array(15).fill(w)},{networks:[{...w,slot:secret}]}])
    assert.deepEqual(networks({...ap,...change}),[]);
  assert.deepEqual([1,2,3,null,0,'1'].map(auth=>security({...w,auth})),['wpa','wpa2','auto',null,null,null]);
  assert.equal(security({...w,security:4,auth:3}),'sae-mixed');
  assert.equal(security({...w,security:4}),null);
  assert.equal(security({...w,security:0}),null);
};
