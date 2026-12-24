// Fill on application sites beyond your jobs' (npm run fill-coverage -- --urls, 27 public postings on 15 sites).
// Each block is the live site's own markup, cut down: how the question is named, how options are grouped, how the
// form opens, and how a removed posting reads.
import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {chromium} from 'playwright';

const filler = readFileSync('extension/filler.js', 'utf8');
const scan = async (p: any, html: string) => { await p.setContent(html); await p.evaluate(filler); return await p.evaluate('studioScan()') as any; };
const contact = '<label for=fn>First name</label><input id=fn><label for=ln>Last name</label><input id=ln><label for=em>Email</label><input id=em type=email><input type=file id=resume>';

test('questions, groups and closed postings on Teamtailor, Personio, Pinpoint, Breezy, JazzHR, Recruitee', async () => {
  const b = await chromium.launch(), p = await b.newPage();
  try {
    // Teamtailor and Personio: "* Required" / "* (required)" is a marker, not part of the question, and marks it required.
    let s = await scan(p, `<form>${contact}<label for=li>Please provide a link to your LinkedIn profile.* Required</label><input id=li>
      <label for=sal>Expected salary* (required)</label><input id=sal>
      <fieldset><legend>Are you legally authorized to work in the United States?* Required</legend><label><input type=radio name=a value=Yes>Yes</label><label><input type=radio name=a value=No>No</label></fieldset></form>`);
    const by = (l: string) => s.fields.find((f: any) => f.label === l);
    assert.ok(by('Please provide a link to your LinkedIn profile.')?.required);
    assert.ok(by('Expected salary')?.required);
    assert.equal(by('Are you legally authorized to work in the United States?')?.required, true);

    // Pinpoint: a whole section is one fieldset ("3. Questions"); a label's "for" names no input; a label holds the
    // question and a help sentence. The question is the field's own label, never the section's legend.
    s = await scan(p, `<form>${contact}<fieldset id=q><legend><span>3.</span>Questions</legend>
      <div><label class="external-form__label" for="x_1_url"><span class="external-form__label--title">GitHub</span></label><div><input id="x[1][url]" type=text></div></div>
      <div><label class="external-form__label" for=ps><div>Personal Summary</div><span>This section is optional. Use it to tell us more.</span></label><textarea id=ps></textarea></div>
      <div><label class="external-form__label">Do you have experience working remotely?</label><label><input type=radio name=r value=yes>yes</label><label><input type=radio name=r value=no>no</label></div>
      <input id=t1><input id=t2></fieldset></form>`);
    const labels = s.fields.map((f: any) => f.label);
    assert.ok(labels.includes('GitHub') && labels.includes('Personal Summary'), labels.join(' | '));
    assert.ok(!labels.some((l: string) => /Questions/.test(l)), 'the section legend is no question');

    // Breezy (one name) and JazzHR (a name per option): a heading over short options, no fieldset, is one question.
    // A stack of long consent sentences is never grouped: each stays a lone checkbox (yours).
    s = await scan(p, `<form>${contact}<div class=multiplechoice><h3>Are you legally authorized to work in the United States for any employer?<span>*</span></h3>
      <ul><li><input type=checkbox name=q1 required><span>Yes</span></li><li><input type=checkbox name=q1 required><span>No</span></li></ul></div>
      <div class=form-group><label class=control-label>Which best describes your current security clearance?<i>*</i></label><input type=hidden>
      <label class=checkbox><input type=checkbox id=c1 name=c1 value="None">None</label><label class=checkbox><input type=checkbox id=c2 name=c2 value="Secret">Secret</label></div>
      <div><p>Consent</p><label><input type=checkbox name=k1>${'I agree that my personal details may be stored and processed for this application. '.repeat(2)}</label>
      <label><input type=checkbox name=k2>${'You may contact me by SMS about this application and future roles at the company. '.repeat(2)}</label></div></form>`);
    const breezy = s.fields.find((f: any) => /legally authorized/.test(f.label)), jazz = s.fields.find((f: any) => /security clearance/.test(f.label));
    assert.deepEqual([breezy?.type, breezy?.options, breezy?.required], ['multiselect', ['Yes', 'No'], true]);
    assert.deepEqual([jazz?.type, jazz?.options, jazz?.required], ['multiselect', ['None', 'Secret'], true]);
    assert.equal(s.fields.filter((f: any) => f.type === 'checkbox').length, 2, 'two lone consents, not a question');

    // Recruitee's Apply is a tab that opens on mouse down (Radix), not on a bare click.
    await p.setContent(`<h1>Software Engineer</h1><p>About the role</p><button type=button>Apply</button><form hidden>${contact}</form>`);
    await p.evaluate(() => document.querySelector('button')!.addEventListener('mousedown', () => { document.querySelector('form')!.hidden = false; }));
    await p.evaluate(filler);
    assert.deepEqual(await p.evaluate('studioOpenApplication(2000)'), {clicked: true});
    assert.equal((await p.evaluate('studioState()') as any).state, 'application_form');

    // Removed postings, as each site words it.
    for (const t of ['The job listing no longer exists.', 'This job doesn’t exist or was removed.', 'Hiring for this position has been put on hold at this time.',
      "Sorry, we don't currently have any open positions.", 'Oops! 404. There’s nothing here.', "We're sorry, that job does not exist or is not currently active."]) {
      await p.setContent(`<h1>Careers</h1><p>${t}</p>`); await p.evaluate(filler);
      assert.equal((await p.evaluate('studioState()') as any).state, 'closed', t);
    }
  } finally { await b.close(); }
});
