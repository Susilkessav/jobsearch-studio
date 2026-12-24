export type Sponsorship = 'explicit_yes' | 'explicit_no' | 'conditional' | 'unknown' | 'conflicting';
export interface Role {
  title:string; company:string; location:string; description:string; url:string|null;
  family:'data'|'ai'|'backend'|'analytics'|'other'; arrangement:'remote'|'hybrid'|'onsite'|'unknown';
  publishedAt:number|null; updatedAt:number|null; provider?:{board:string;id:string;ats?:'ashby'|'lever'|'workable'|'recruitee'|'smartrecruiters'};
}
export interface Classification {
  sponsorship:Sponsorship; seniority:'entry_level'|'borderline'|'out_of_scope'|'unknown';
  geography:'us_compatible'|'explicit_conflict'|'unresolved'; authenticity:'employer_verified'|'platform_published'|'unverified'|'needs_review';
  availability:'open'|'not_listed'|'closed_confirmed'|'unknown';
  earlyCareer?: {status:'target'|'stretch'|'out'; evidence:string; requiredYears:number|null; you?:string};
  reasons:{field:string;state:string;excerpt:string}[]; requiredYears:number|null;
}
export interface Job extends Role, Classification {
  id:string; revision:number; firstSeenAt:number; origin?:string|null; yoursAt?:number|null; verifiedAt:number|null; sourceCount:number; fitVerdict?:string; stage?:string; appliedTwin?:{id:string; title:string; location:string; label:string; since:number|null};
  workflow?: {tab: string; label: string; next: {say: string; section: string}};
  userState:'unread'|'seen'|'saved'|'dismissed'; userRevision:number; stale:boolean;
}
export interface Source {id:string;connector:string;company:string;config:{board?:string;careersUrl?:string};access_state:string;last_success_at:number|null;next_due_at:number|null;error:string|null;runState:string|null;verified:boolean;count:number;interval?:number;}
export interface ApplicationPacket {
  jobVersion: {id: string; number: number};
  resumeSha256: string;
  coverPdfSha256: string | null;
  resumeFile?: string | null;
  coverFile?: string | null;
  attempt: string;
  reviewId?: string;
  approvedAt?: number;
  queuedAt?: number;
  answers: {id: string; label: string; value: string | null}[];
}
