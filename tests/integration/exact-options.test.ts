// Universal applying 0.2: a demographic answer matched on part of a word or a looser category: "male" is inside
// "I am female", "Asian" opened "Asian Indian", "She/Her" opened "She/Her/They/Them", and a saved "I do not want to
// answer" became "No, I do not have a disability". For sensitive and demographic questions an option must be the same
// answer, whatever the order of the options, and an approved answer is checked again.
import {useAuthorization} from '../fixtures/answers/use-profile.ts';
import test from 'node:test';
import assert from 'node:assert/strict';
import {database} from '../../apps/server/src/db.ts';
import {Store} from '../../apps/server/src/store.ts';
import {pickOption, resolve, sameAnswer} from '../../apps/server/src/answers.ts';

// Both orders: what's picked never depends on which option comes first.
const both = (v: string, options: string[], slot: string, want: string | null) => {
  for (const o of [options, [...options].reverse()]) assert.equal(pickOption(v, o, slot), want, `${slot}: ${v} in ${o.join(' | ')}`);
};

test('gender, race and pronouns: the same answer or nothing, in either order', () => {
  both('Male', ['Female', 'Male', 'Non-binary'], 'gender', 'Male');
  both('Male', ['I am female', 'I am male'], 'gender', 'I am male');
  both('Male', ['Female (F)', 'Cisgender female'], 'gender', null);
  both('Male', ['Male to Female', 'Transgender male'], 'gender', null);
  both('Asian', ['South Asian', 'East Asian', 'Asian Indian'], 'race', null);
  both('Asian', ['Asian - Indian', 'Asian (Chinese)', 'Asian or Pacific Islander', 'White'], 'race', null);
  both('Asian Indian', ['Asian', 'White'], 'race', null);
  both('Asian', ['Asian (Not Hispanic or Latino)', 'White (Not Hispanic or Latino)', 'Hispanic or Latino'], 'race', 'Asian (Not Hispanic or Latino)');
  both('Asian', ['Asian (Not Hispanic or Latino): A person having origins in the Far East', 'Two or more races'], 'race', 'Asian (Not Hispanic or Latino): A person having origins in the Far East');
  both('White (Not Hispanic or Latino)', ['White', 'Asian'], 'race', 'White');
  both('They/Them', ['They/Them/Theirs', 'She/Her/Hers'], 'pronouns', 'They/Them/Theirs');
  both('She/Her', ['She/Her/They/Them', 'She/They', 'He/Him'], 'pronouns', null);
  for (const [a, v, slot, want] of [['Male', 'Female', 'gender', false], ['Male', 'Male to Female', 'gender', false], ['Asian', 'Asian Indian', 'race', false],
    ['Asian', 'Asian (Not Hispanic or Latino)', 'race', true], ['She/Her', 'She/Her/They/Them', 'pronouns', false], ['She/Her', 'she/her/hers', 'pronouns', true],
    ['Yes', 'Yes – I will need it', 'sponsorship', true], ['Yes', 'Somewhat', 'hispanic', false]] as const)
    assert.equal(sameAnswer(a, v, slot), want, `${slot}: ${a} ~ ${v}`);
});

test('veteran, disability and Hispanic sentences: the same meaning, never a decline for a No', () => {
  const vet = ["I don't wish to answer", 'I identify as one or more of the classifications of protected veteran', 'I am not a protected veteran'];
  for (const v of ['Not a veteran', 'I am not a veteran', 'I am not a protected veteran', 'No']) both(v, vet, 'veteran', 'I am not a protected veteran');
  both('Not a veteran', ['I am not a veteran', 'I am a veteran, but not a protected veteran', 'I am a protected veteran'], 'veteran', 'I am not a veteran');
  assert.equal(sameAnswer('Not a veteran', 'I am a veteran, but not a protected veteran', 'veteran'), false);
  const dis = ['Yes, I have a disability, or have had one in the past', 'No, I do not have a disability and have not had one in the past', 'I do not want to answer'];
  both('I do not want to answer', dis, 'disability', 'I do not want to answer');
  both("I don't wish to answer", dis, 'disability', 'I do not want to answer');
  both('No disability', dis, 'disability', dis[1]); both('No', dis, 'disability', dis[1]); both('Yes', dis, 'disability', dis[0]);
  both('No', ['Hispanic or Latino', 'Not Hispanic or Latino', 'I decline to answer'], 'hispanic', 'Not Hispanic or Latino');
  both('No', ['Hispanic or Latino', 'I do not wish to answer'], 'hispanic', null);
});

test('sensitive, not demographic: no part of a word, no choice between two Yes sentences; other questions match as before', () => {
  both('2 weeks', ['12 weeks', '6 weeks'], 'onsite', null);
  both('Any', ['Anywhere but the office', 'Company office'], 'remote_pref', null);
  both('Remote', ['Remote', 'Remote or hybrid'], 'remote_pref', 'Remote');
  both('Yes', ['Yes, for any employer', 'Yes, with sponsorship', 'No'], 'work_auth_now', null);
  both('Yes', ['Yes, I will require visa sponsorship', 'No, I do not require visa sponsorship'], 'sponsorship', 'Yes, I will require visa sponsorship');
  both('Secret', ['Top Secret', 'None'], 'immigration_history', null);
  both('Yes', ['F-1 student', 'Not applicable'], 'immigration_history', null);
  assert.equal(pickOption('Boston', ['Boston, MA', 'Denver'], 'work_location'), 'Boston, MA');
  assert.equal(pickOption('Software', ['Computer Software'], null), 'Computer Software', 'other questions still match inside a longer option');
});

test('transgender and orientation questions never get your gender answer, and no approval is broadened', () => {
  useAuthorization('Yes', 'Yes');
  const db = database(':memory:'), store = new Store(db), allow = db.prepare("INSERT INTO auto_answers (question_key,question_text,answer_text,approved_at) VALUES (?,?,?,1)");
  const one = (label: string, options?: string[]) => resolve(store, [{id: 'q', label, type: options ? 'select' : 'text', required: true, ...(options ? {options} : {})}])[0];
  try {
    allow.run('slot:gender', 'Gender', 'Male'); allow.run('slot:race', 'Race', 'Asian'); allow.run('slot:pronouns', 'Pronouns', 'They/Them');
    for (const l of ['Do you identify as transgender?', 'What is your sexual orientation?', 'Are you a member of the LGBTQ+ community?']) {
      const r = one(l); assert.deepEqual([r.status, r.value, r.eeo], ['ask', null, true], l);
    }
    assert.deepEqual([one('What are your gender pronouns?').value, one('Gender identity', ['Female', 'Male']).value], ['They/Them', 'Male']);
    assert.notEqual(one('Race', ['South Asian', 'East Asian', 'White']).status, 'fill');
    assert.equal(one('Race', ['Asian', 'South Asian']).value, 'Asian');
  } finally { db.close(); }
});
