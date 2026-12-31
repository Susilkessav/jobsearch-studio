// Your own numbers as one file, to study outside Studio: who you are, what you did, what came of it. It only reads.
// You may hand this file to anyone or any tool, so it never has your phone, email, street, work authorization, salary or
// EEO answers, and names no one you wrote to. Free text is left out too: a rule's examples and a run's stop reasons can
// quote an answer you gave.
import type {FastifyInstance} from 'fastify';
import {pipelineRows, studioCounts} from './counts.ts';
import {funnel, weekly, weeklyReview} from './insights.ts';
import {buildProfile} from './profile.ts';
import {ruleCost} from './rules.ts';
import type {Store} from './store.ts';
import {kbJson} from './studio.ts';
import {submissionAttempts} from './submission-history.ts';
import {howSure} from './sure.ts';
import {sourceYield} from './yield.ts';

export const LEFT_OUT = ['phone', 'email', 'street address', 'work authorization', 'salary', 'EEO answers', 'saved form answers',
  'messages and emails', 'names of people you contacted', 'model prompts'];

// Named one by one, so a new field in profile.json stays private until it is added here.
function sharedProfile() {
  const p = kbJson('profile.json'), l = p.location || {}, r = p.preferences || {};
  return {name: p.name?.preferred || p.name?.first, location: {city: l.city, state: l.state, country: l.country}, links: p.links, education: p.education, experience: p.experience,
    preferences: {willingToRelocate: r.willingToRelocate, startDate: r.startDate, remotePreference: r.remotePreference, howHeard: r.howHeard, locationPreference: r.locationPreference}};
}

export function researchExport(store: Store, now = Date.now()) {
  const db = store.db, facts = kbJson('facts.json'), iso = (at: number | null | undefined) => at ? new Date(at).toISOString() : null;
  const sent = new Map<string, number[]>();
  for (const s of submissionAttempts(store, now)) sent.set(s.job_id, [...(sent.get(s.job_id) || []), s.at]);
  const {pilot: {handoffs, ...pilot}, ...results} = funnel(store, now), rules = ruleCost(store, now);
  return {
    schemaVersion: 1, exportedAt: iso(now), leftOut: LEFT_OUT,
    profile: {
      ...sharedProfile(),
      work: buildProfile(store).work.map(({key, locationChoice, ...w}) => ({role: key, ...w})),
      facts: facts.facts.map((f: any) => ({id: f.id, role: f.role, volunteer: !!facts.roles[f.role]?.volunteer, how: f.how, why: f.why ?? null, numbers: f.numbers || [], skills: f.skills || []})),
      otherSkills: facts.skills_only?.terms || [],
    },
    usage: {
      now: studioCounts(store, now),
      // Everything Studio recorded, by day (your time zone) and kind: what you did and what it did for you.
      activity: db.prepare(`SELECT date(created_at/1000,'unixepoch','localtime') day, kind, count(*) events, count(DISTINCT job_id) jobs
        FROM job_events WHERE created_at<=? GROUP BY 1, 2 ORDER BY 1, 2`).all(now),
      messages: db.prepare(`SELECT date(coalesce(sent_at,created_at)/1000,'unixepoch','localtime') day, channel, direction, count(*) messages
        FROM messages WHERE direction='in' OR state='sent' GROUP BY 1, 2, 3 ORDER BY 1, 2, 3`).all(),
      models: db.prepare(`SELECT task, provider, model, count(*) calls, sum(tokens_in) tokensIn, sum(tokens_out) tokensOut, sum(cost_usd) costUsd
        FROM model_calls GROUP BY 1, 2, 3 ORDER BY calls DESC`).all(),
      applications: pipelineRows(store).map(r => ({company: r.company, title: r.title, location: r.location, url: r.url ?? null,
        stage: r.stageLabel, sentAt: (sent.get(r.id) || []).map(iso), lastActivityAt: iso(r.activityAt)})),
    },
    insights: {
      results: {...results, pilot}, weekly: weekly(store, now), thisWeek: weeklyReview(store, now).week, sources: sourceYield(store),
      howSure: howSure(store),
      rulesThatStopped: {days: rules.days, rules: rules.rules.map(({examples, ...r}) => r)},
    },
  };
}

export function researchExportRoutes(app: FastifyInstance, store: Store) {
  app.get('/api/v1/export/research', async (_req, reply) => {
    const d = new Date(), day = [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-');
    reply.header('Content-Disposition', `attachment; filename="studio-research-${day}.json"`);
    return researchExport(store);
  });
}
