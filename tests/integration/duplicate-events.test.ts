import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {chromium} from 'playwright';

test('extension events survive split UTF-8 chunks, CRLF frames, and malformed events',()=>{
  const ctx=vm.createContext({}), events:any[]=[];
  vm.runInContext(readFileSync('extension/event-stream.js','utf8'),ctx);
  const push=ctx.studioEventFrames((e:any)=>events.push(JSON.parse(JSON.stringify(e))));
  const bytes=Buffer.from('retry: 3000\r\n\r\ndata: {"kind":"resume_linked","jobId":"café"}\r\n\r\ndata: broken\n\ndata: {"kind":"duplicates"}\n\n');
  const decoder=new TextDecoder();
  for(const byte of bytes)push(decoder.decode(Uint8Array.of(byte),{stream:true}));
  assert.deepEqual(events,[{kind:'resume_linked',jobId:'café'},{kind:'duplicates'}]);
});

test('extension refreshes approval on events and reconnect without clearing the form report',async()=>{
  const browser=await chromium.launch();let approved=false;
  try{
    const page=await browser.newPage();
    const errors:string[]=[];page.on('pageerror',e=>errors.push(e.message));
    await page.route('http://panel.test/**',r=>{
      const file=new URL(r.request().url()).pathname.slice(1);
      return r.fulfill({contentType:file.endsWith('.js')?'text/javascript':file.endsWith('.json')?'application/json':'text/html',body:readFileSync(`extension/${file}`,'utf8')});
    });
    await page.route('http://127.0.0.1:4328/api/v1/**',r=>{
      const path=new URL(r.request().url()).pathname;
      const data=path.endsWith('/extension/match') ? {match:{id:'job',company:'Example',title:'Engineer',matchedBy:'verified posting',artifactSha:approved?'approved-pdf':null,duplicates:approved?[]:[{approvedResumes:1}]},ready:[]}
        : path.endsWith('/outreach/for')?{matched:[],others:[]}:{};
      return r.fulfill({json:data});
    });
    await page.addInitScript(`(()=>{
      const w=window,none={addListener(){}};
      w.chrome={storage:{local:{get:async()=>({token:'test'})},session:{get:async()=>({})}},
        tabs:{query:async()=>[{id:1,url:'https://careers.example.com/jobs/engineer',title:'Engineer'}],onActivated:none,onUpdated:none},permissions:{contains:async()=>true}};
      const original=window.fetch;
      window.fetch=(url,opts)=>String(url).endsWith('/events') ? Promise.resolve(new Response(new ReadableStream({start(c){w.events=c;}}),{headers:{'content-type':'text/event-stream'}})) : original(url,opts);
    })();`);
    await page.goto('http://panel.test/sidepanel.html');
    await page.getByText('An approved resume is saved on a possible duplicate of this job.').waitFor({timeout:5000}).catch(async()=>{
      throw new Error(JSON.stringify({body:await page.locator('body').innerText(),errors}));
    });
    await page.evaluate(()=>{document.getElementById('report')!.textContent='Keep my fill report';});
    approved=true;
    await page.evaluate(()=>{const c=(window as any).events;c.enqueue(new TextEncoder().encode('data: {"kind":"resume_'));c.enqueue(new TextEncoder().encode('linked","jobId":"job"}\n\n'));});
    await page.getByText('Approved resume ✓',{exact:true}).waitFor();
    assert.equal(await page.locator('#report').textContent(),'Keep my fill report');
    await page.evaluate(()=>(window as any).events.close());
    await page.getByText(/Approval status may be out of date/).waitFor();
    await page.waitForFunction(()=>!document.body.textContent?.includes('Approval status may be out of date'),null,{timeout:9000});
    assert.equal(await page.locator('#report').textContent(),'Keep my fill report');
  }finally{await browser.close();}
});
