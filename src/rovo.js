/**
 * Rovo actions used by the "Voice rights assistant" agent.
 *
 * Each action returns a short JSON summary of recorded jobs. The agent turns
 * it into an answer such as "Aoi Mori's voice is licensed to Studio Kumo for a
 * video game, worldwide, until 2027-10-01; all AI use was refused."
 *
 * Every result is filtered with filterVisible(), which asks Jira (as the
 * person talking to the agent) which work items they can see. If that check
 * cannot run, nothing is returned.
 */
import { allJobs, filterVisible, getJob } from './store';
import { daysUntil } from './frontend/main-ui-kit/lib/rights';

/** The fields an answer needs, without internal ids. */
function summary(job) {
  const r = job.request || {};
  return {
    workItem: job.issueKey,
    title: job.summary,
    status: job.status === 'granted' ? 'terms recorded' : 'draft (terms not agreed yet)',
    talent: r.talent || null,
    client: r.client || null,
    media: r.media || [],
    territory: r.territory,
    term: r.termMonths === 0 ? 'perpetual' : r.termMonths ? `${r.termMonths} months` : null,
    startDate: r.startDate || null,
    endDate: job.endDate || null,
    exclusive: r.exclusive,
    aiConsent: r.ai, // training / generation / use: deny | allow | unset
    newConsentConfirmed: r.reconsent === true,
    total: job.quote ? `${job.quote.total.toFixed(2)} ${job.quote.currency}` : null,
  };
}

const norm = (s) => String(s || '').trim().toLowerCase();

/** Where is this talent's voice used, and with which AI consent? */
export async function usageByTalent(payload) {
  const name = norm(payload.talentName);
  if (!name) return { error: 'Give the name of the talent.' };
  const jobs = (await allJobs()).filter((j) => norm(j.request?.talent).includes(name));
  const visible = await filterVisible(jobs);
  return { talent: payload.talentName, jobs: visible.map(summary) };
}

/** The recorded terms of one job (the work item being viewed, or a given key). */
export async function jobTerms(payload) {
  const key = String(payload.issueKey || payload.context?.jira?.issueKey || '').trim();
  const id = payload.context?.jira?.issueId;
  let job = null;
  if (id && (!payload.issueKey || payload.issueKey === payload.context?.jira?.issueKey)) {
    job = await getJob(String(id));
  }
  if (!job && key) {
    job = (await allJobs()).find((j) => norm(j.issueKey) === norm(key)) || null;
  }
  if (!job) return { error: `No usage terms are stored for ${key || 'this work item'}.` };
  const [visible] = await filterVisible([job]);
  if (!visible) return { error: `No usage terms are stored for ${key || 'this work item'}.` };
  return summary(visible);
}

/** Licences that end within the next N days (or have already ended). */
export async function expiring(payload) {
  const days = Number.isFinite(Number(payload.days)) && Number(payload.days) > 0 ? Number(payload.days) : 60;
  const today = new Date().toISOString().slice(0, 10);
  const jobs = (await allJobs()).filter(
    (j) => j.status === 'granted' && j.endDate && daysUntil(j.endDate, today) <= days
  );
  const visible = await filterVisible(jobs);
  return {
    today,
    withinDays: days,
    jobs: visible
      .map((j) => ({ ...summary(j), daysLeft: daysUntil(j.endDate, today) }))
      .sort((a, b) => a.daysLeft - b.daysLeft),
  };
}
