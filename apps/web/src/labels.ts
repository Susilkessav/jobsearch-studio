// The words shown for a job's classified fields (sponsorship, seniority, source, role family).
const labels:Record<string,string>={explicit_yes:'Sponsorship offered',conditional:'Conditional sponsorship',explicit_no:'No sponsorship',unknown:'Unknown',conflicting:'Conflicting evidence',entry_level:'Entry level',borderline:'Experience to review',out_of_scope:'Experienced role',us_compatible:'US compatible',unresolved:'Geography to verify',employer_verified:'Employer verified',platform_published:'Platform published',unverified:'Unverified source',not_listed:'Not currently listed',closed_confirmed:'Confirmed closed',data:'Data engineering',ai:'Applied AI / ML',backend:'Software / backend',analytics:'Analytics',other:'Other roles'};
export const label=(s:string)=>labels[s]||(s||'').replaceAll('_',' ');
export const sponsorshipLabel=(s:string)=>s==='unknown'?'Sponsorship unstated':label(s);

// Where a job came from (origin.ts on the server): one short name per source, so a list says what found each job.
export const ORIGINS:Record<string,string>={greenhouse:'Greenhouse board',ashby:'Ashby board',lever:'Lever board',workable:'Workable board',
  recruitee:'Recruitee board',smartrecruiters:'SmartRecruiters board',workday:'Workday','apify-jobs':'Apify ad',simplify:'Simplify list',
  speedyapply:'SpeedyApply list',vanshb03:'vanshb03 list',zapply:'Zapply list',alerts:'Job-alert email',resolver:'Found for an ad',
  'post-linkedin':'LinkedIn post','post-x':'X post','post-bluesky':'Bluesky post',extension:'You · extension',pasted:'You · pasted',
  ledger:'Old ledger',tsenta:'Tsenta'};
export const originLabel=(o?:string|null)=>o?ORIGINS[o]||o:'Unknown source';
