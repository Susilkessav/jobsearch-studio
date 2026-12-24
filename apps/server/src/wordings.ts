// The plain wordings of each question whose answer may carry to another wording: a standing approval, a saved answer,
// or a profile value (safety review). It is an allow list. The COMPLETE question must match, so one word that
// isn't here ("denied", "assistance", "opposed") makes it a different question, which asks. Add a wording only when
// the same answer is true for it as for every other wording of that meaning. Never add a wildcard.

// Jersey and Georgia are also countries, so neither alone is a US place ("Georgia" asks; Atlanta still counts). The rest
// below are the US and its territories.
const AZ = [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'], regionNames = new Intl.DisplayNames(['en'], {type: 'region', fallback: 'none'});
const words = (s: string) => s.toLowerCase().replace(/[’‘']/g, ' ').replace(/[^a-z0-9 ]+/g, ' ').replace(/ +/g, ' ').trim();
const COUNTRY = '(?<!\\bnew )\\b(?:' + [...AZ.flatMap(a => AZ.map(b => a + b)).filter(c => !['US', 'UM', 'PR', 'GU', 'VI', 'AS', 'MP', 'GE', 'JE'].includes(c))
  .map(c => words(regionNames.of(c) || '')).filter(n => n.length > 3), 'uk', 'u k', 'uae', 'eu', 'england', 'scotland', 'wales', 'holland', 'turkey', 'korea', 'myanmar', 'hong kong',
  'czech republic', 'europe', 'emea', 'apac', 'latam', 'north america', 'south america', 'latin america'].join('|') + ')\\b';
const country = new RegExp(COUNTRY), countries = new RegExp(`(?:the )?${COUNTRY}`, 'g');
export const namesOtherCountry = (t: string) => country.test(words(t));

const STATES = 'alabama|alaska|arizona|arkansas|california|colorado|connecticut|delaware|florida|hawaii|idaho|illinois|indiana|iowa|kansas|kentucky|louisiana|maine|maryland|massachusetts|michigan|minnesota|mississippi|missouri|montana|nebraska|nevada|new hampshire|new jersey|new mexico|new york|north carolina|north dakota|ohio|oklahoma|oregon|pennsylvania|rhode island|south carolina|south dakota|tennessee|texas|utah|vermont|virginia|west virginia|washington|wisconsin|wyoming';
// Cities whose name alone means the US one. Not London, Dublin, Cambridge, Birmingham, Springfield or the like.
const CITIES = 'san francisco|new york city|new york|nyc|boston|seattle|chicago|austin|denver|los angeles|san jose|palo alto|mountain view|menlo park|sunnyvale|bay area|san diego|atlanta|miami|dallas|houston|philadelphia|pittsburgh|salt lake city|nashville|minneapolis|washington dc|washington d c|raleigh|charlotte|phoenix|detroit|bellevue|redmond|brooklyn|manhattan';
const CODES = 'al|ak|az|ar|ca|co|ct|de|fl|ga|hi|id|il|ia|ks|ky|la|md|ma|mi|mn|ms|mo|mt|ne|nv|nh|nj|nm|ny|nc|nd|oh|pa|ri|sc|sd|tn|tx|ut|vt|va|wa|wv|wi|wy|dc';
// Employers whose own forms these wordings were read on; any other is known only as the job's own company.
const EMPLOYERS = 'amazon|affirm|plaid|figma|stripe|twitch|flexport|str|esri|aurora';

// Anything these punctuation marks and plain letters don't cover (€, <, ≠, 中) makes a question unknown, never ignored.
const READABLE = /^[A-Za-z0-9\s.,?:;()[\]'"’‘“”/&*–—-]*$/;
// read depends only on its text: Needs you read the same wordings for every field of ~240 jobs on each rebuild
// (about a fifth of its 16 s), so each result is kept; the oldest go past 5,000.
const readMemo = new Map<string, string | null>();
function read(label: string, company = ''): string | null {
  const key = company + '\u0001' + label;
  if (readMemo.has(key)) return readMemo.get(key)!;
  const out = readOnce(label, company);
  if (readMemo.size >= 5000) readMemo.delete(readMemo.keys().next().value!);
  readMemo.set(key, out); return out;
}
function readOnce(label: string, company = ''): string | null {
  const s = label.replace(/ /g, ' ').replace(/\$/g, ' usd ').replace(/\b(\d+)\+/g, '$1 plus').trim();
  if (!READABLE.test(s)) return null;
  let t = ` ${words(s.replace(/\bU\.?\s?S\.?(\s?A\.?)?(?![A-Za-z])|\bin (the )?u\.?s\.?(?![a-z])/g, m => `${/^in/i.test(m) ? 'in ' : ''}usa `).replace(/&/g, ' and '))} `;
  t = t.replace(/\b(the )?united states( of america)?( usa)?\b|\bthe usa\b/g, 'usa').replace(/\bauthoris/g, 'authoriz');
  // The employer's own name, also as a possessive ("require Tenex's sponsorship": three Tenex forms asked).
  const co = words(company); if (co.length > 1 && !namesOtherCountry(co)) t = t.replaceAll(` ${co} s `, ' employer_ ').replaceAll(` ${co} `, ' employer_ ');
  t = t.replace(new RegExp(`(?<= )(${EMPLOYERS})(?= )`, 'g'), 'employer_');
  t = t.replace(new RegExp(`(?<= )(${CITIES})( (${CODES})(?= )| (${STATES}))?( usa)?(?= )`, 'g'), 'uscity_').replace(new RegExp(`(?<= )(${STATES})(?= )`, 'g'), 'uscity_');
  // The nationality a visa is for isn't where the work is ("TN for Canada or Mexico").
  t = t.replace(new RegExp(`\\b(tn|e 3|h 1b1|h1b1)( visas?)? for ${COUNTRY}( (?:or |and )?${COUNTRY})*`, 'g'), '$1').replace(countries, 'abroad_');
  return t.replace(/ +/g, ' ').trim()
    .replace(/^((please (select|indicate|answer|confirm|share|state)|your response is mandatory|for this (role|position|job)|if (hired|offered (a|the|this) (position|role|job)|you are hired)) )+/, '')
    .replace(/( (required|optional|yes no|yes or no|select one|please select( one)?|for this (role|position|job|opportunity)|if hired))+$/, '');
}
const whole = (re: string) => new RegExp(`^(?:${re})$`);

// ---- Work authorization and sponsorship
const WHO = '(?:us|our company|the company|an employer|employer_)'; // not "your employer", which can be today's
const PLACE = '(?:(?:(?:with)?in|from) (?:usa|uscity_|abroad_|(?:the|this|that) (?:country|location)(?: (?:in which|where) (?:this|the) (?:job|role|position) is located| of (?:this|the) (?:job|role|position))?))';
// Visas an employer sponsors, with H-1B among them (a second review). Not OPT, CPT, STEM OPT or F-1, which a
// student can need help with today; not a list without H-1B, which someone who needs sponsorship may truly answer No;
// not "etc."; and not starting work apart from continuing it.
const H1B = '(?:h ?1 ?b(?: visas?(?: status)?)?)', OTHER_VISA = '(?:(?:h ?1 ?b1|tn|o 1|e 3|l 1)(?: visas?(?: status)?)?)';
const LIST = `(?:(?:${OTHER_VISA} (?:and |or )?){0,6}${H1B}(?: (?:and |or )?${OTHER_VISA}){0,6})`;
const TO_WORK = '(?:(?:in order )?to (?:(?:continue|continue to|begin) )?(?:(?:legally|lawfully) )?(?:work|working|be employed)(?: (?:legally|lawfully))?)';
const FOR_VISA = '(?:for (?:(?:an|a|your) )?(?:(?:employment based|employment|work|immigration) )?(?:visas?(?: status)?|employment|work authorization)|for employment visa status)';
const SUCH = `(?:(?:e g|eg|such as|for example|including|including but not limited to) ${LIST})`;
const TAIL = `(?: (?:(?:from|by|for|at) ${WHO}|${TO_WORK}|${FOR_VISA}|${SUCH}|${LIST}|${PLACE}))*`;
const SPONSOR = `(?:(?:an |any |a )?(?:(?:company|employer|immigration|employment based|employment|work|visa|h 1b|${WHO}) ){0,3}sponsorship|${WHO} to sponsor you(?: for)?)`;
const NEED = '(?:require|need)', EVER = '(?:now or (?:(?:at any (?:point|time) )?in the future|at any (?:point|time) in the future)|currently or in the future)', LATER = '(?:(?:at any (?:point|time) )?in the future)';
const AUTHED = '(?:authorized|eligible|permitted|allowed|entitled)', LAW = '(?:(?:legally|lawfully|currently) )*';
const WORK = `(?:to ${LAW}(?:work|be employed)(?: (?:legally|lawfully))?|for employment)(?: for employer_)?`;
const WORK_ONLY = WORK.replace('(?: for employer_)?', ''); // "permitted to work for Acme" can be about a non-compete
const FREE = `(?:without (?:the need for |requiring |needing )?(?:(?:a|any|company|employer|visa|work) ){0,2}(?:sponsorship|restrictions?)|for any employer)`;
export type When = 'now' | 'future' | 'any' | 'unsaid';
type Kind = 'need' | 'notNeed' | 'auth' | 'notAuth' | 'free' | 'freeLater';
// need and auth are plain. The rest are only understood well enough to compare an answer with the profile.
const FORMS: {kind: Kind; when: When; re: RegExp}[] = ([
  ['need', 'any', `(?:will|do) you (?:either )?${EVER} ${NEED} ${SPONSOR}${TAIL}|(?:will|do) you ${NEED} ${SPONSOR}${TAIL} ${EVER}${TAIL}`],
  ['need', 'any', `(?:do|will) you (?:now|currently)(?: ${NEED})? or will you ${LATER} ${NEED} ${SPONSOR}${TAIL}|do you (?:now )?(?:${NEED} )?or will you(?: ${LATER})? ${NEED}(?: ${LATER})? ${SPONSOR}${TAIL}|(?:do|will) you now or will you ${NEED} ${SPONSOR}${TAIL} ${LATER}`],
  ['need', 'any', `(?:will|do) you now or ${LATER} ${NEED} ${SPONSOR}${TAIL}`],
  // Greenhouse employers' legal wording (Flexport), word for word.
  ['need', 'any', `will you now or in the future require ${WHO} to commence sponsor an immigration case in order to employ you for example h 1b or other employment based immigration case this is sometimes called sponsorship for an employment based visa status`],
  ['need', 'future', `will you ${LATER} ${NEED} ${SPONSOR}${TAIL}|will you ${NEED} ${SPONSOR}${TAIL} ${LATER}${TAIL}`],
  ['need', 'now', `do you (?:currently|now|presently) ${NEED} ${SPONSOR}${TAIL}`],
  ['need', 'unsaid', `(?:do|will|would) you ${NEED} ${SPONSOR}${TAIL}`],
  ['notNeed', 'unsaid', `do you not ${NEED} ${SPONSOR}${TAIL}|you don t ${NEED} ${SPONSOR}${TAIL} (?:${EVER} )?correct`],
  ['auth', 'now', `are you ${LAW}authorized ${WORK}(?: (?:${PLACE}))?(?: for employer_)?|(?:are you ${LAW}|i am )(?:legally|lawfully) ${LAW}(?:authorized|eligible|permitted|allowed|entitled) ${WORK_ONLY}(?: (?:${PLACE}))?|are you ${LAW}${AUTHED} ${WORK_ONLY} (?:${PLACE})|work authorization are you (?:legally )?authorized to work ${PLACE}|can you (?:legally|lawfully) work(?: (?:${PLACE}))?|do you (?:currently )?have (?:the )?(?:legal |work )?(?:right|authorization) ${WORK_ONLY}(?: (?:${PLACE}))?`],
  ['notAuth', 'now', `are you not ${LAW}${AUTHED} ${WORK}(?: (?:${PLACE}))?`],
  ['freeLater', 'any', `are you ${LAW}${AUTHED} ${WORK}(?: (?:${PLACE}))?(?: for employer_)? ${FREE} ${EVER}`],
  ['free', 'unsaid', `(?:are you ${LAW}${AUTHED} ${WORK}|can you ${LAW}work)(?: (?:${PLACE}))?(?: for employer_)? ${FREE}|do you (?:currently )?have unrestricted (?:work authorization|authorization to work)(?: (?:${PLACE}))?|are you ${LAW}${AUTHED} ${WORK} ${FREE} (?:${PLACE})`],
] as [Kind, When, string][]).map(([kind, when, re]) => ({kind, when, re: whole(re)}));
// The owner's approval (docs/WHAT-FAILED.md, fix 2), from the wordings that kept asking on real forms.
// A: needing sponsorship now OR later, in more words for when, what for and which visas ("etc." too). Yes is true for
//    all of them once you will need it at any time, so only wordings that name both times are here, never "now" alone.
// B: authorized today, for the job's own country named another way (US-only jobs, as before) or "for our company".
// Not here, so they ask: F-1 or OPT as an example, a long note after the question, any employer, unrestricted, without sponsorship, a status, OPT or CPT as the thing asked.
const BOTH = '(?:(?:either )?(?:now|currently)(?: and)? or (?:(?:at any (?:point|time)|sometime|anytime|at some point) )?in the future|now or anytime in the future|now or ever)';
const JOBS = '(?:(?:this|the) (?:job|role|position)(?: you (?:re|are) applying for)?)';
const APPLIED = `(?:(?:the )?country (?:(?:(?:in which|where) )?${JOBS} is (?:located|based)|(?:in which|where|for which|to which) you (?:re|are) applying(?: to)?|you (?:re|are) applying (?:to|for)|(?:listed|stated) in the (?:above )?job description)|the location where ${JOBS} is based)`;
const ANY_VISA = '(?:(?:h ?1 ?b1?|h1 b|tn|o ?1|e ?3|l ?1|tier 2)(?: visas?)?(?: status)?|(?:other )?(?:work visa|employment based immigration)(?: case)?)';
const EXAMPLES = `(?:(?:e g|eg|i e|such as|for example) )?(?:h ?1 ?b|h1 b)(?: visas?)?(?: status)?(?: (?:(?:and|or) )?${ANY_VISA}){0,6}(?: etc)?`;
const PURPOSE = `(?:for (?:an? |your )?(?:(?:usa |employment based |employment |work ){0,2}(?:visa(?: status)?|permit)|employment(?: (?:authorization|status|work authorization))?|(?:continued )?work authorization)`
  + `|to (?:(?:obtain|maintain|extend|continue) (?:or (?:maintain|extend) )?)(?:your (?:current )?|usa )?(?:(?:work|employment) authorization(?: status)?|authorization to work|work eligibility)`
  + `|(?:in order )?to (?:(?:begin or )?continue employment|commence or continue to work|employ you|(?:live and )?(?:legally )?work(?: legally)?|be authorized to work|continue working)|in order for you to work|(?:from|by|with|for|at) ${WHO}|on your behalf|of any kind|of an h ?1 ?b visa`
  + `|in usa|(?:in|for) ${APPLIED}|${EXAMPLES})`;
const HELP = `(?:(?:any |an? )?(?:(?:usa|visa|work|employer|company|immigration|employment|employment based|immigration related|${WHO}) ){0,3}(?:sponsorship(?: or support)?|support or sponsorship)|${WHO} to (?:commence )?(?:or )?sponsor (?:or extend )?(?:you|an immigration case|an? (?:work|employment) visa(?: or (?:immigration case|employment authorization))?))`;
const AGREED: typeof FORMS = ([
  ['need', 'any', `(?:when applying for a usa based position )?(?:sponsorship |employer_ may agree to sponsor individuals to obtain work authorization such as h 1b tn or o 1 visa status )?`
    + `(?:(?:do|will) you ${BOTH} ${NEED} ${HELP}(?: ${PURPOSE})*|(?:do|will) you ${NEED} ${HELP}(?: ${PURPOSE})* ${BOTH}(?: ${PURPOSE})*`
    + `|do you now or will you (?:in the future|ever) ${NEED} ${HELP}(?: ${PURPOSE})*|do you ${NEED} or will you ${NEED} in the future ${HELP}(?: ${PURPOSE})*`
    + `|do you ${NEED} ${HELP} or will you ${NEED} ${HELP} in the future(?: ${PURPOSE})*)`],
  ['auth', 'now', `are you ${LAW}(?:work )?${AUTHED} to work (?:in ${APPLIED}|in usa(?: for ${WHO})?)|are you eligible and legally able to work in (?:usa|${APPLIED})|do you have (?:the )?(?:legal )?(?:right|authorization) to work in ${APPLIED}`],
] as [Kind, When, string][]).map(([kind, when, re]) => ({kind, when, re: whole(re)}));
export type Legal = {kind: Kind; when: When; place: 'us' | 'abroad' | 'job' | 'none'; shared: boolean};
// A plain "do you (now or later) need sponsorship" in a wording FORMS doesn't list (about 20 wordings, "Do you or
// will you require sponsorship for a US employment visa?", "...to be eligible to work in the United States?", kept asking
// although your standing OK covered their meaning). Never one that asks for words (explain, specify, which, what kind),
// says not or without, asks about authorization instead, or names the job's own location (the place check below).
// Only these words: any other (a city, OPT, "support", a word no one checked) makes the question ask, as every legal
// wording does (the property test: a word added anywhere to a plain wording makes it ask).
// No other visa names or "etc.": a list without H-1B can truly be answered No by someone who needs H-1B (second review).
const NEED_WORDS = new Set(('do will would you now or in the at any point time future either currently require need needs an a any '
  + 'employment based immigration visa status sponsorship sponsor to for work working be eligible legally lawfully authorization '
  + 'employer_ usa us our company h 1b e g eg i such as including example on your behalf employ order').split(' '));
function looseNeed(t: string): {kind: Kind; when: When} | null {
  if (!t.split(' ').every(w => NEED_WORDS.has(w))) return null;
  if (!/^(do|will|would) you\b/.test(t) || !/\b(require|need)s?\b.{0,80}\bsponsor|\bsponsor(ship)?\b.{0,20}\b(require|need)/.test(t)) return null;
  if (/\b(not|without|explain|specify|describe|which|what|kind|type|status of|if (yes|so)|transfer)\b/.test(t) || /\bauthoriz/.test(t) && !/sponsor\w* for (\w+ ){0,2}work authoriz/.test(t)) return null;
  if (/\blocations?\b(?! in usa)|\bcountry\b/.test(t)) return null; // "for the location you are applying to" is the job's own: per job
  const when: When = /^do you (now )?or will you\b|\b(now|currently|current) (or|and)\b|\beither now\b|\bnow\b.{0,60}\bfuture\b|\bfuture\b.{0,60}\bnow\b/.test(t) ? 'any'
    : /\b(future|later|continue|extend|maintain)\b/.test(t) ? 'future' : /\b(currently|now|presently)\b/.test(t) ? 'now' : 'unsaid';
  return {kind: 'need', when};
}
// What a work authorization or sponsorship question asks, or null when its wording isn't one of these. Two places
// ("the US and Canada") never match, so they ask.
export function legalForm(label: string, company = ''): Legal | null {
  const t = read(label, company); if (!t) return null;
  const agreed = AGREED.find(x => x.re.test(t));
  if (agreed) return {kind: agreed.kind, when: agreed.when, shared: true, place: /\bcountry\b|\bthe location\b/.test(t) ? 'job' : / usa\b/.test(t) ? 'us' : 'none'};
  const f = FORMS.find(x => x.re.test(t)) || looseNeed(t), places = t.match(/\b(?:(?:with)?in|from) (usa|uscity_|abroad_|(the|this|that) (country|location))/g) || [];
  if (!f || places.length > 1) return null;
  const p = places[0];
  // Starting or continuing work is understood, so an answer is checked, but it's never shared with another wording.
  return {kind: f.kind, when: f.when, shared: !/\b(continue|begin)\b/.test(t), place: !p ? 'none' : /usa|uscity_/.test(p) ? 'us' : /abroad_/.test(p) ? 'abroad' : 'job'};
}

// ---- The other questions that share one answer
const ROLE = '(?: for (?:this|the) (?:role|position|job|opportunity))?';
const YOUR = '(?:(?:select|indicate|identify|share|state|what (?:is|are)|please share|please select|please identify) )?(?:your )?';
const DAYS = '(?:(?:at least )?[1-5] days?(?: (?:a|per) week| weekly))';
const OFFICE = '(?:on ?site|in person(?: (?:in|at|from) our (?:uscity_ )?office)?|in (?:the|our|an) (?:(?:uscity_|employer_) )?office|in our (?:uscity_ )?office|from (?:the|our) (?:(?:uscity_|employer_) )?office|in office)';
const ABLE = '(?:(?:are|will) you (?:be )?(?:able|willing|available|comfortable)|would you be (?:able|willing|comfortable))';
const OK_WITH = '(?: with or without (?:a )?reasonable accommodations?)?';
const START = '(?:start|begin|join)(?: (?:work|working|employment|(?:a|this|the) (?:new )?(?:role|job|position)))?(?: (?:with|at) (?:us|employer_))?';
const PLAIN: [string, RegExp][] = ([
  ['age_18', '(?:are you|i am) (?:at least 18|18(?: years(?: of age| old)?)? or (?:older|over)|over 18|18 plus)(?: years)?(?: (?:of age|old))?(?: or (?:older|over))?'],
  ['relocate', `are you (?:willing|able|open|prepared) to (?:relocate|relocating|relocation)(?: to (?:uscity_|usa|the uscity_(?: area)?))?(?: if needed)?${ROLE}`],
  ['relocate', `would you (?:be (?:willing|able|open) to (?:relocate|relocating|relocation)|relocate)(?: to (?:uscity_|the uscity_(?: area)?))?${ROLE}|willing to relocate|willingness to relocate`],
  ['relocate', 'are you located in or near the city if not are you willing to relocate at your own expense'],
  ['onsite', `(?:${ABLE} (?:to (?:work|be|come)|working)|can you (?:work|be)) (?:${OFFICE}(?: (?:for )?${DAYS})?|${DAYS} ${OFFICE})${ROLE}${OK_WITH}`],
  ['onsite', `(?:${ABLE} to work|can you work) on ?site in a hybrid model${ROLE}|${ABLE} to work ${DAYS} ${OFFICE}`],
  ['onsite', `this role is in office \\d days (?:a|per) week are you able to meet this requirement`],
  ['onsite', 'this role requires (?:\\d days per week (?:tues through thursday )?on ?site|in office work|\\d days (?:a|per) week in (?:the|our) office) (?:are you able to|can you) meet this requirement'],
  ['onsite', `working from the office ${DAYS} is a requirement for this role will you be able to work from the office`],
  ['onsite', `${ABLE} to work from the uscity_ office ${DAYS}|please acknowledge this is an in office position based in uscity_|acknowledge this is an in office position based in uscity_|can you work in office in our uscity_ hub`],
  ['start:date', `(?:(?:what is )?(?:your )?(?:earliest|desired|available|preferred|expected)(?: (?:available|possible))? )?start date${ROLE}|date available(?: to start)?|available start date`],
  ['start:date', `(?:when|how soon) (?:can|could|would|are) you (?:be )?(?:(?:able|available) to )?${START}`],
  ['start:date', `(?:what is )?(?:your )?notice period(?: and| or)? (?:earliest )?(?:start|joining) date|available to start|what (?:is|s) the earliest date you can ${START}`],
  ['start:notice', '(?:what is )?(?:your )?(?:current )?notice period'],
  ['remote_pref', '(?:what is )?(?:your )?(?:preferred work (?:arrangement|model|setting)|(?:remote(?: or hybrid)?(?: work)?|work (?:arrangement|model|setting)) preference)'],
  ['slot:gender', `${YOUR}gender(?: identity)?|what gender do you identify as|i identify my gender as|how do you (?:identify|describe) your gender(?: identity)?`],
  ['slot:race', `${YOUR}(?:race(?: (?:and |or )?ethnicity)?|ethnicity (?:and |or )?race|racial ethnic background)|i identify my race as|what race do you identify as`],
  ['slot:hispanic', '(?:(?:are you|do you identify as|i identify as) )?hispanic(?: (?:or |and )?latin(?:o|a|x|e)(?: a)?)?(?: ethnicity)?'],
  ['slot:veteran', `${YOUR}(?:protected )?veteran status`],
  ['slot:disability', `${YOUR}disability(?: status)?|do you have a disability|voluntary self identification of disability`],
  ['slot:pronouns', `${YOUR}(?:preferred )?(?:gender )?pronouns`],
  ['pay', `(?:what (?:is|are) )?(?:your )?(?:(?:desired|expected|target) (?:(?:annual|yearly) )?(?:salary|compensation|pay)(?: range)?|(?:(?:annual|yearly) )?(?:(?:base|total) )?(?:salary|compensation|pay) (?:expectations?|requirements?))(?: (?:for|in) (?:this|the) (?:usa )?(?:role|position|job))?(?: (?:in )?usd)?(?: (?:per year|annually))?`],
  ['pay', `what are your (?:base )?salary expectations (?:for this role base pay and or total compensation)|ideal compensation usd year`],
  ['start_within', 'are you (?:able|available) to (?:start|begin|join)(?: working| work)? within \\d+(?: \\d+)? days(?: of (?:applying|an offer|receiving an offer))?(?: if you are close to completing your degree and can start within \\d+ days we can accommodate)?'],
] as [string, string][]).map(([key, re]) => [key, whole(re)]);

// The meaning of a plain wording, or null: ask. `now` keeps sponsorship's times apart (standing approvals); a saved
// answer is only a suggestion for your OK, so "now" and no time given are one there.
// `location` is the job's: "that country" on a job only in the US is the US (usOnly), else it is answered per job.
export function plainWording(label: string, company = '', forever = false, location = ''): string | null {
  const legal = legalForm(label, company);
  if (legal) return !legal.shared || legal.place === 'abroad' || legal.place === 'job' && !usOnly(location) ? null : legal.kind === 'auth' ? 'work_auth_now'
    : legal.kind === 'need' ? `sponsorship:${legal.when === 'unsaid' && !forever ? 'now' : legal.when}` : null;
  const t = read(label, company);
  return t ? PLAIN.find(([, re]) => re.test(t))?.[0] ?? null : null;
}
// A job's location that names only US places ("San Francisco (Remote)", "Remote - USA", "Austin, TX; New York"): every
// part names a US city, state or the US. "Remote" alone, Toronto, or any part abroad is not (13 job questions
// about "that country" waited on US-only jobs while your sponsorship and authorization OKs covered them).
export const usOnly = (location = '') => { const parts = location.split(/[;|/]|\bor\b/i).map(x => read(x.replace(/[()]/g, ' ')) || '').filter(Boolean);
  return parts.length > 0 && parts.every(x => /\b(usa|uscity_)\b/.test(x) && !/abroad_/.test(x)); };
// Signs that change what a question asks and that plain words drop: a currency, or letters other than English ones.
export const signs = (s: string) => (String(s || '').normalize('NFKC').match(/\p{Sc}|(?![A-Za-z])\p{L}/gu) || []).join('');
// A label that doesn't say what is asked: an answer to it means nothing on another form.
export const asksNothing = (label: string) => /^((please|kindly) )?((select|choose|pick|specify|answer|confirm|respond|complete|enter)( (one|an|any|all|the|your))*( (option|options|answer|value|that apply|of the following|below|following))*( below)?|choice|other|yes( or)? no|yes|no|n a|option|options|answer|response|value|details?|comments?|explain|explanation|question( \d+)?|type|status|field( \d+)?|untitled|required|optional|which (option )?applies( to you)?)?( (required|optional))*$/.test(words(label));
