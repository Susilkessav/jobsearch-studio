// Questions the fill replay (ops/fill-replay.ts) found open on many forms: answered from your profile where it
// says, otherwise asked once and reused on the next form by meaning. A saved answer to "where do you intend to work"
// never fills a Location question; a graduation that has passed picks "Already graduated".
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {resolve, norm} from '../../apps/server/src/answers.ts';
import {kindOf} from '../../ops/fill-replay.ts';

const q = (label: string, options?: string[]) => ({id: 'q', label, type: options ? 'select' : 'text', required: true, ...(options ? {options} : {})});

test('Answered from your profile: current employee of this company, how you connected, graduation options', () => {
  const db = database(':memory:'), store = new Store(db), one = (label: string, options?: string[]) => resolve(store, [q(label, options)], {company: 'Twitch'})[0];
  try {
    assert.deepEqual([one('Are you currently a Twitch employee?', ['Yes', 'No']).value, one('Are you a current employee with Amazon or any Amazon subsidiary outside of Twitch?', ['Yes', 'No']).value], ['No', 'No']);
    assert.equal(one('Do you know any current employees at Twitch?').slot, 'referral', 'knowing someone is still a referral question');
    assert.equal(one('How did you connect with us?', ['LinkedIn', 'Indeed']).value, 'LinkedIn');
    assert.equal(one('When do you graduate?', ['Sept - Dec 2026', 'Jan - April 2027', 'Already Graduated', 'Other']).value, 'Already Graduated');
    assert.equal(one('What is your expected graduation year (or year of graduation)?', ['2024', '2025', '2026']).value, '2025');
    assert.equal(one('When do you graduate?', ['Sept - Dec 2027', 'Jan - April 2028', 'Other']).status, 'ask', 'a list of future terms asks you');
    assert.equal(one('If offered employment by Amazon, would you be legally eligible to begin employment immediately?', ['Yes', 'No']).slot, 'work_auth_now');
    assert.equal(one('How soon are you able to start a new role?').slot, 'start_date');
  } finally { db.close(); }
});

test('Asked once, reused by meaning: non-competes, ranked preferences; a work-location choice stays its own', () => {
  const db = database(':memory:'), store = new Store(db);
  const save = (label: string, answer: string) => db.prepare("INSERT INTO profile_answers (id,question_key,question_text,answer_text,source,confirmed,updated_at) VALUES (?,?,?,?,'user',1,1)").run(label, norm(label), label, answer);
  const one = (label: string, options?: string[]) => resolve(store, [q(label, options)], {company: 'Acme'})[0];
  try {
    assert.equal(one('Are you subject to a non-competition agreement?').status, 'ask', 'nothing to go on: asked');
    save('Are you subject to any noncompete, nondisclosure or confidentiality agreement?', 'No');
    assert.deepEqual([one('Are you subject to a non-competition agreement or other agreement that would prevent you from working?', ['Yes', 'No']).value], ['No'], 'another wording reuses it');
    save('What is your first location preference?', 'Seattle, WA, United States');
    assert.equal(one('Location Preference', ['Seattle', 'New York']).value, 'Seattle', 'the same rank on another list');
    assert.equal(one('Second location preference', ['Seattle', 'New York']).status, 'ask', 'another rank is its own question');
    save('From where do you intend to work?', 'Open to Either');
    assert.equal(one('Location').value, 'Columbus, OH', 'a work-location choice never fills your address');
    // open on 39 one employer forms though you had answered "What is your current company?" with N/A, which
    // is a real answer there. Only for a question asking just that, and "Other" still never carries over.
    save('What is your current company?', 'N/A');
    assert.deepEqual(['Current Company', 'Current company name'].map(l => one(l).value), ['N/A', 'N/A']);
    assert.deepEqual(['Why do you want to leave your current company?', 'May we contact your current employer?'].map(l => one(l).value), [null, null]);
    assert.deepEqual([one('First and last name').slot, one('First & Last Name').slot], ['full_name', 'full_name']);
    assert.equal(one('First and last name of your manager').slot, null, 'someone else\'s name is asked');
    // Your standing OK fills a demographic question your facts say nothing about (it only did when they did),
    // as that exact answer; an option that isn't it still asks you.
    assert.equal(one('Please share your pronouns.').status, 'ask', 'no standing OK yet');
    db.prepare("INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES ('slot:pronouns','Pronouns','They/Them',1)").run();
    assert.deepEqual([one('Please share your pronouns.'), one('What are your Pronouns?', ['She/Her', 'They/Them'])].map(r => [r.status, r.value]), [['fill', 'They/Them'], ['fill', 'They/Them']]);
    assert.equal(one('Pronouns', ['She/Her', 'He/Him']).status, 'ask');
    assert.equal(one('Name pronounciation').value, null);
    assert.equal(one('Name pronounciation').slot, null, 'how to say your name (misspelled on Sierra\'s form) is not your pronouns');
    assert.deepEqual(['Privacy Statement', 'Pronouns', 'Why do you want to join Figma?'].map(l => kindOf(one(l))), ['tick', 'once', 'form']);
  } finally { db.close(); }
});
