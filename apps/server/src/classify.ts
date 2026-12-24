import {createRequire} from 'node:module';
import {readFileSync} from 'node:fs';
import he from 'he';
import type {Role, Classification} from '../../../packages/contracts/src/index.ts';
import {me} from './person.ts';
// A title past entry level. Mgr, SVP/EVP/AVP, Chief, and Lead glued to a code too (Adobe's "Mgr, Software
// Development", Comcast's "SVP, …", Toyota's "Software Engineering Lead_AFT" passed as relevant). relevantJob reads it
// too, so a job classified before a word was added is still left out.
const requireCjs = createRequire(import.meta.url);
export const {seniorTitle, earlyCareer} = requireCjs('../../../resume/checks/early_career.js') as {
  seniorTitle: (title: string) => boolean;
  earlyCareer: (title: string, description?: string) => NonNullable<Classification['earlyCareer']>;
};
// The level stored with a job was judged on your years then: when those change, it is judged again.
const yours = () => { const {years, graduated} = me(); return `${years}/${graduated}`; };
const judged = new Map<string, ReturnType<typeof earlyCareer>>();
export function careerOf(job: Pick<Role, 'title' | 'description'> & Pick<Classification, 'earlyCareer'>) {
  const title = earlyCareer(job.title);
  if (title.status === 'out') return title;
  const now = yours();
  if (job.earlyCareer && (job.earlyCareer.you ?? now) === now) return job.earlyCareer;
  const key = `${now}\n${job.title}\n${job.description}`;
  if (!judged.has(key)) { if (judged.size > 20000) judged.clear(); judged.set(key, earlyCareer(job.title, job.description)); }
  return judged.get(key)!;
}

export function plain(value:string) {
  return unglue(he.decode(he.decode(value)).replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi,'').replace(/<style\b[^>]*>[\s\S]*?<\/style>/gi,'').replace(/<\/(?:p|li|div|h\d)>|<br\s*\/?>/gi,'\n').replace(/<[^>]*>/g,' ').replace(/[ \t]+/g,' ').replace(/\n\s*\n/g,'\n').trim());
}
// Some sources hand over a posting with its line breaks stripped ("…a time.Position SummaryThis Data Engineer…": 443 of
// 446 LinkedIn ads), or its bullets run together ("…production codeProficiency in Python…"). Lines that long
// are dropped by every reader, so half of drafted jobs showed no asks. A run-on line (over 300 characters) gets its
// breaks back at the headings postings use, at sentences run together and at bullets that start like an ask.
const HEADING=new RegExp(String.raw`(?:(?:Basic|Minimum|Required|Preferred|Desired|Additional|Key|Bonus|Technical|Soft) (?:Qualifications|Skills|Requirements)(?:,? (?:Capabilities,? )?(?:and|And|&) (?:Skills|Qualifications))?|Position Requirements|Job Responsibilities|Key Responsibilities|Responsibilities|Qualifications|Requirements|REQUIREMENTS|QUALIFICATIONS|RESPONSIBILITIES|What [Yy]ou(?:'|’)?(?:ll| [Ww]ill) (?:[Bb]e [Dd]oing|[Dd]o|[Bb]ring|[Nn]eed|[Gg]et)|What [Yy]ou [Bb]ring|(?:What|Who) [Ww]e(?:'|’)re [Ll]ooking [Ff]or|We(?:'|’)re [Ll]ooking [Ff]or(?: [Ss]omeone [Ww]ho [Hh]as)?|Who [Yy]ou [Aa]re|About (?:You|Us|The Role|the Role|The Team|the Team|The Opportunity|the Opportunity)|Nice [Tt]o [Hh]ave|Even Better If You Have|You Have|Background|Compensation [Aa]nd Benefits|Benefits(?: (?:&|and|And) Perks)?|Position Summary|Job Description|Your Role|The Role)`);
const GLUED=new RegExp(String.raw`(?<=[a-z.!?:)\]])(${HEADING.source})(?=:|[A-Z0-9]|\s+[A-Z0-9]|\.\.\.)`,'g');
const ASK=/(?<=[a-z0-9)])(?=(?:Experience|Proficien\w*|Familiar\w*|Understanding|Knowledge|Ability|Strong|Solid|Excellent|Demonstrated|Proven|Hands-on|Exposure|Bachelor|Master(?:'|’)s|BS\/|MS |Ph\.?D|At least|\d+\+ years)\b)/g;
export function unglue(text:string) {
  return text.split('\n').map(line=>line.length<=300?line:line
    .replace(GLUED,(h,_g,at,all)=>`\n${h}${all[at+h.length]===':'?'':'\n'}`).replace(/(?<=\n[^\n]{1,80}):\s*(?=\S)/g,':\n')
    .replace(/(?<=[a-z]{2}[.!?])(?=[A-Z][a-z])/g,'\n').replace(ASK,'\n').replace(/[ \t]*\n[ \t]*/g,'\n')).join('\n');
}
// Your lanes come from resume/kb/role_profiles.json, the same list the resume generator routes by, so the Inbox
// and the resume can't disagree about what a title is.
const RP=JSON.parse(readFileSync(new URL('../../../resume/kb/role_profiles.json',import.meta.url),'utf8')) as {exclude:string;order:string[];profiles:Record<string,{family:Role['family'];match:string}>};
const EXCLUDE=new RegExp(RP.exclude,'i'), LANES=RP.order.map(k=>({re:new RegExp(RP.profiles[k].match,'i'),family:RP.profiles[k].family}));
export function family(title:string):Role['family'] {
  if(EXCLUDE.test(title))return 'other';
  return LANES.find(l=>l.re.test(title))?.family??'other';
}
export function classify(role:Role, verified=false, open=false):Classification {
  const reasons:Classification['reasons']=[];
  const lines=role.description.split(/\n|(?<=[.!?])\s+/).map(s=>s.trim()).filter(Boolean);
  const evidence=lines.filter(s=>/sponsor|\bvisa\b|\bOPT\b|\bCPT\b/i.test(s));
  let yes=false,no=false,conditional=false;
  for(const s of evidence){
    // Questions, advertising and historical filing counts are not policy statements.
    if(/\?|sponsored (?:ad|post)|historical|previously|past (?:filings|petitions)/i.test(s))continue;
    if(/(?:cannot|can't|unable|will not|do not|does not|no|without|not available|not offer).{0,45}sponsor|sponsor.{0,45}(?:not available|not provided|unavailable)|not.{0,20}(?:eligible|available).{0,25}sponsor/i.test(s))no=true;
    else if(/(?:offer|provide|available|support|will sponsor|can sponsor|eligible).{0,50}(?:sponsor|visa)|(?:sponsor|visa).{0,50}(?:available|provided|offered|supported)/i.test(s)) {
      if(/depending|case.by.case|subject to|only|may |might |eligible|certain|limited|if /i.test(s))conditional=true; else yes=true;
    }
  }
  const sponsorship=no&&(yes||conditional)?'conflicting':no?'explicit_no':conditional?'conditional':yes?'explicit_yes':'unknown';
  reasons.push({field:'sponsorship',state:sponsorship,excerpt:evidence.join('\n')||'No current sponsorship statement found.'});
  const career=earlyCareer(role.title, role.description), years=career.requiredYears;
  const junior=/junior|entry.level|new.grad|associate|early.career|engineer i\b|analyst i\b|graduate/i.test(role.title);
  const seniority=career.status==='out'?'out_of_scope':career.status==='stretch'?'borderline'
    :years!==null&&years<=3||junior?'entry_level':'unknown';
  if (years!==null) reasons.push({field:'experience',state:'required_or_unqualified',excerpt:career.evidence});
  reasons.push({field:'seniority',state:seniority,excerpt:career.evidence||role.title});
  const loc=role.location;
  const us=/\bUS\b|U\.S\.|USA|United States|New York|San Francisco|Chicago|Seattle|Boston|Austin|Denver|Los Angeles|Washington,? DC|\b(?:CA|NY|IL|TX|WA|MA|CO|VA|FL|GA|NC|NJ|PA|OH|AZ|UT|OR|MN|MI)\b/.test(loc);
  const foreign=/Canada|Toronto|Vancouver|United Kingdom|London|India|Bangalore|Bengaluru|Germany|Berlin|France|Paris|Australia|Sydney|Singapore|Europe|EMEA|China|Beijing|Shanghai|Shenzhen|Hong Kong|Taiwan|Taipei|Japan|Tokyo|Korea|Seoul|Brazil|São Paulo|Mexico|Mexico City|Poland|Warsaw|Netherlands|Amsterdam|Ireland|Dublin|Israel|Tel Aviv|Spain|Madrid|Portugal|Lisbon/i.test(loc);
  const geography=us?'us_compatible':foreign?'explicit_conflict':'unresolved';
  reasons.push({field:'geography',state:geography,excerpt:loc||'Hiring geography unstated; remote alone does not establish US eligibility.'});
  return {sponsorship,seniority,geography,authenticity:verified?'employer_verified':role.provider?'platform_published':'unverified',availability:open?'open':'unknown',reasons,requiredYears:years,earlyCareer:{...career,you:yours()}};
}
