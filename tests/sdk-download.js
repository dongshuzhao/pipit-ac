'use strict';

// Exercise the actual CI download helper with a short loopback response.
// No SDK, feeds, package installation or network access beyond loopback.
const assert = require('node:assert/strict');
const cp = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const os = require('node:os');
const path = require('node:path');
const helper = path.resolve('tools/sdk-download.sh');
const sample = 'synthetic archive example';
const digest = cp.execFileSync('sha256sum', {input:sample,encoding:'utf8'}).split(' ')[0];

async function check(mode, requests, success) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(),'pipit-sdk-'));
  const seen = [];
  const server = http.createServer((req,res)=>{
    seen.push(req.headers.range || 'full');
    res.setHeader('Connection','close');
    if (mode==='complete') return res.end(sample);
    if (mode==='unavailable') return res.writeHead(503).end();
    if (mode==='corrupt') return res.end('different content');
    if (['repeated','stalled','capped'].includes(mode)) {
      const start=Number(req.headers.range?.match(/^bytes=(\d+)-$/)?.[1] || 0);
      if (start) res.setHeader('Content-Range','bytes '+start+'-'+(sample.length-1)+'/'+sample.length);
      res.writeHead(start ? 206 : 200,{'Content-Length':sample.length-start});
      const chunk=mode==='capped' ? 1 : 5;
      return res.end(mode==='stalled' && start ? '' : sample.slice(start,start+chunk));
    }
    if (seen.length===1) {
      res.writeHead(200,{'Content-Length':sample.length});
      return res.end(sample.slice(0,5));
    }
    if (mode==='resume' && req.headers.range==='bytes=5-') {
      res.writeHead(206,{'Content-Range':'bytes 5-'+(sample.length-1)+'/'+sample.length});
      return res.end(sample.slice(5));
    }
    res.end(sample);
  });
  try {
    await new Promise((resolve,reject)=>server.on('error',reject).listen(0,'127.0.0.1',resolve));
    const url = 'http://127.0.0.1:'+server.address().port+'/sdk';
    const code = await new Promise((resolve,reject)=>{
      const p = cp.spawn('bash',[helper,url,digest],{cwd:dir,stdio:'ignore',timeout:mode==='capped'?35000:15000,
        env:{PATH:process.env.PATH,no_proxy:'*'}});
      p.on('error',reject);
      p.on('close',resolve);
    });
    assert.notEqual(code,null);
    assert.deepEqual(seen,requests);
    assert.equal(code===0,success);
    if (success) assert.equal(fs.readFileSync(path.join(dir,'sdk.tar.zst'),'utf8'),sample);
  } finally {
    server.close();
    fs.rmSync(dir,{recursive:true,force:true});
  }
}

(async()=>{
  await check('complete',['full'],true);
  await check('resume',['full','bytes=5-'],true);
  await check('repeated',['full','bytes=5-','bytes=10-','bytes=15-','bytes=20-'],true);
  await check('stalled',['full',...Array(4).fill('bytes=5-')],false);
  await check('capped',['full',...Array.from({length:23},(_,i)=>'bytes='+(i+1)+'-')],false);
  await check('no-range',['full','bytes=5-','full'],true);
  await check('corrupt',['full'],false);
  await check('unavailable',Array(4).fill('full'),false);
  console.log('OpenWrt SDK transfer and checksum guards passed');
})().catch(e=>{ console.error(e); process.exitCode=1; });
