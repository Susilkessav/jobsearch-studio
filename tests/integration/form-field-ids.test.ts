import '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import Fastify from 'fastify';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {Worker} from '../../apps/server/src/worker.ts';
import {extension} from '../../apps/server/src/extension.ts';
import {forms} from '../../apps/server/src/forms.ts';
import {autoRoutes} from '../../apps/server/src/auto.ts';
import {learn} from '../../apps/server/src/learn.ts';
import {FIELD_ID_MAX} from '../../apps/server/src/answers.ts';

test('long page field IDs survive resolve and saving, and reach every field API without truncation', async () => {
  const db = database(':memory:'), store = new Store(db), app = Fastify();
  extension(app, store); forms(app, store); autoRoutes(app, store); learn(app, store);
  try {
    store.enqueue('import', 'manual', 'long-ids', {company:'Acme', title:'Software Engineer',
      location:'Boston, MA', url:'https://careers.acme.example/jobs/42', text:'Python and SQL.'});
    await new Worker(store).run(store.claim('test')!);
    const jobId = store.jobs()[0].id;
    // Page names may contain a whole question; two names can share more than 200 characters.
    const prefix = 'application-question-'.repeat(20);
    const fields = ['one', 'two'].map(suffix => ({id:prefix + suffix, label:`Portfolio ${suffix}`, type:'text'}));
    const resolved = await app.inject({method:'POST', url:'/api/v1/extension/resolve', payload:{fields}});
    assert.equal(resolved.statusCode, 200, resolved.body);
    assert.deepEqual(resolved.json().fields.map((f: any) => f.id), fields.map(f => f.id));
    const answers = fields.map((f, i) => ({...f, value:`https://example.com/${i}`}));
    const saved = await app.inject({method:'PUT', url:`/api/v1/jobs/${jobId}/answers`, payload:{answers}});
    assert.equal(saved.statusCode, 200, saved.body);
    assert.deepEqual(db.prepare('SELECT field_id, value FROM job_answers WHERE job_id=? ORDER BY field_id').all(jobId),
      answers.map(a => ({field_id:a.id, value:a.value})));

    const requests = (id: string) => [
      {method:'POST' as const, url:'/api/v1/extension/resolve', payload:{fields:[{id, label:'Email', type:'text'}]}, status:200},
      {method:'PUT' as const, url:`/api/v1/jobs/${jobId}/answers`, payload:{answers:[{id, label:'Portfolio', value:'https://example.com'}]}, status:200},
      {method:'POST' as const, url:'/api/v1/jobs/missing/application/draft', payload:{id, label:'Why this team?', type:'textarea'}, status:404},
      {method:'POST' as const, url:'/api/v1/auto/missing/ready', headers:{origin:'chrome-extension://test'},
        payload:{url:'https://careers.acme.example/jobs/42', attempt:'fixture', formKey:'a'.repeat(64),
          requiredOpen:0, needsYou:0, failed:0, captcha:false, uploadsVerified:true, fields:[{id, label:'Email', value:'test@example.com'}]}, status:404},
      {method:'POST' as const, url:'/api/v1/learn-edits', payload:{edits:[{id, kind:'answer', label:'Portfolio', value:'https://example.com'}]}, status:409},
    ];
    // Even at the limit, the normal job/learning guards still run. Oversized input stays bounded.
    for (const length of [FIELD_ID_MAX, FIELD_ID_MAX + 1]) {
      for (const {status, ...request} of requests('x'.repeat(length))) {
        const response = await app.inject(request);
        assert.equal(response.statusCode, length > FIELD_ID_MAX ? 400 : status, `${request.url}: ${response.body}`);
        if (length > FIELD_ID_MAX) assert.match(response.json().message, /must NOT have more than 4000 characters/);
      }
    }
  } finally { await app.close(); db.close(); }
});

test('A long sponsorship question travels intact without blocking unrelated fields or bypassing approval', async () => {
  const db=database(':memory:'), store=new Store(db), app=Fastify();
  extension(app,store);
  try {
    const label = 'Will you now or in the future require immigration support or visa sponsorship from Hinge Health? '
      + 'Review the employment authorization instructions before choosing your answer. '.repeat(10);
    assert.ok(label.length>600);
    const fields = [
      {id:'email',label:'Email',type:'email',required:true},
      {id:'sponsorship',label,type:'radio',options:['Yes','No'],required:true},
    ];
    for (const auto of [false,true]) {
      const result=await app.inject({method:'POST',url:'/api/v1/extension/resolve',payload:{fields,auto}});
      assert.equal(result.statusCode,200,result.body);
      const [email,sponsor]=result.json().fields;
      assert.equal(email.status,'fill');
      assert.ok(email.value);
      assert.equal(sponsor.label,label);
      assert.ok(sponsor.sensitive);
      assert.ok(['ask','confirm'].includes(sponsor.status));
    }
  } finally {await app.close();db.close();}
});
