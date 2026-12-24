// Who you are, for the server: where your own files are and what in profile.json decides which jobs fit
// (resume/kb/where.js, shared with the résumé scripts). Read again only when the file changes.
import {createRequire} from 'node:module';

export type Me = {years: number | null; graduated: number | null; needsSponsorship: boolean | null; usPerson: string | null; countries: string[]; families: string[] | null};
export const {KB, me, readJson, headerTex, whole, startEmpty} = createRequire(import.meta.url)('../../../resume/kb/where.js') as
  {KB: string; me: () => Me; readJson: (name: string, fallback?: unknown) => any; headerTex: () => string; whole: (p?: any) => any; startEmpty: (kb?: string) => boolean};
// "No sponsorship" rules a job out only for someone who said they need it.
export const needsVisa = () => me().needsSponsorship === true;
