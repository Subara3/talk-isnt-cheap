/**
 * Keeps Jira in step with the job records stored in Forge KVS.
 *
 *   - syncJob() writes the "talkIsntCheap" issue property, which Jira indexes
 *     for JQL and which the workflow validator reads.
 *   - The consent check needs the jobs linked to this one, so after a job
 *     changes, the jobs linked to it are synced too (a refusal recorded on an
 *     old job must reach the renewal that links to it).
 *   - A new exclusive licence can block another client's job for the same
 *     talent, so the talent's other jobs are synced too.
 *   - addNote() posts the app's own comments (record receipts and expiry
 *     reminders). They start with APP_MARK so the panel does not read them
 *     back as client requests.
 *
 * These calls run "as the app": they only write data the app owns (its issue
 * property and its notes), and callers have already checked that the user
 * can see the work item.
 */
import api, { route } from '@forge/api';
import { getJob, allJobs, allPolicies } from './store';
import { consentConflicts, AI_STAGES } from './frontend/main-ui-kit/lib/rights';
import { PROPERTY_KEY, APP_MARK, consentCheck, toProperty } from './frontend/main-ui-kit/lib/property';
import {
  policyFor,
  policyConflicts,
  exclusivityClashes,
  exclusiveCheck,
  talentKey,
} from './frontend/main-ui-kit/lib/extras';

/** Ids of the work items linked to this one (both directions). */
export async function linkedIssueIds(issueId) {
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueId}?fields=issuelinks`);
  if (!res.ok) return [];
  const body = await res.json();
  return (body.fields?.issuelinks || [])
    .map((l) => l.inwardIssue || l.outwardIssue)
    .filter(Boolean)
    .map((i) => String(i.id));
}

/**
 * Consent conflicts of a job:
 *   - with recorded jobs linked to it (the talent refused a stage there), and
 *   - with the talent's standing AI policy.
 */
export async function conflictsFor(record) {
  const ids = await linkedIssueIds(record.issueId);
  const linked = (await Promise.all(ids.map(getJob))).filter((j) => j && j.status === 'granted');
  const policy = policyFor(record.request, await allPolicies());
  return [
    ...consentConflicts({ ...record.request, talentId: record.talentId }, linked),
    ...policyConflicts(record.request, policy),
  ];
}

/**
 * Exclusive licences of another client that this job would break.
 * Runs as the app over every record, so a clash is found even when the
 * person editing this job cannot see the other client's work item.
 */
export async function clashesFor(record, jobs) {
  return exclusivityClashes(record.request, jobs || (await allJobs()), record.issueKey);
}

/** Every check of one job, as written to its issue property. */
export async function checksFor(record, jobs) {
  const [conflicts, clashes] = await Promise.all([conflictsFor(record), clashesFor(record, jobs)]);
  return {
    conflicts,
    clashes,
    check: consentCheck(record.request, conflicts),
    exCheck: exclusiveCheck(record.request, clashes),
  };
}

/** Write the issue property for one job. Returns its checks. */
export async function syncJob(record, jobs) {
  const checks = await checksFor(record, jobs);
  const res = await api
    .asApp()
    .requestJira(route`/rest/api/3/issue/${record.issueId}/properties/${PROPERTY_KEY}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(toProperty(record, checks.check, checks.exCheck)),
    });
  if (!res.ok) console.warn(`Could not write the issue property on ${record.issueKey}: HTTP ${res.status}`);
  return checks;
}

/**
 * Sync a job, the recorded jobs linked to it, and the other jobs of the same
 * talent (a new exclusive licence can block another client's job). Returns
 * this job's checks.
 */
export async function syncJobAndLinked(record) {
  const jobs = await allJobs();
  const checks = await syncJob(record, jobs);
  const done = new Set([String(record.issueId)]);
  const ids = await linkedIssueIds(record.issueId);
  const name = talentKey(record.request?.talent);
  const sameTalent = name ? jobs.filter((j) => talentKey(j.request?.talent) === name).map((j) => String(j.issueId)) : [];
  for (const id of [...ids, ...sameTalent]) {
    if (done.has(id)) continue;
    done.add(id);
    const other = await getJob(id);
    if (other) await syncJob(other, jobs);
  }
  return checks;
}

/** Re-sync every job of one talent (after their policy changed). */
export async function syncTalent(name) {
  const key = talentKey(name);
  const jobs = await allJobs();
  for (const j of jobs) if (talentKey(j.request?.talent) === key) await syncJob(j, jobs);
}

/** Post a plain-text note from the app on a work item. */
export async function addNote(issueId, lines) {
  const body = {
    type: 'doc',
    version: 1,
    content: [APP_MARK, ...lines].map((text) => ({
      type: 'paragraph',
      content: [{ type: 'text', text }],
    })),
  };
  const res = await api.asApp().requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) console.warn(`Could not add a note to ${issueId}: HTTP ${res.status}`);
}

/** Human-readable label tables for notes (notes are written in English). */
const MEDIA_EN = {
  internal: 'internal use',
  game: 'video game',
  web: 'web / social',
  streaming: 'streaming',
  audiobook: 'audiobook / audio drama',
  radio: 'radio',
  tv: 'TV',
  ads: 'advertising',
};
const TERRITORY_EN = { local: 'one country', region: 'one region', world: 'worldwide' };
const AI_EN = { deny: 'refused', allow: 'allowed (licensed)', unset: 'not asked' };
const STAGE_EN = { training: 'training', generation: 'synthetic voice', use: 'use in work' };

/** Lines of the receipt posted when terms are recorded. */
export function receiptLines(record) {
  const r = record.request;
  const term = r.termMonths === 0 ? 'perpetual' : `${r.termMonths} months from ${r.startDate}`;
  return [
    `Usage terms recorded for ${r.talent || 'the talent'} (client: ${r.client || '-'}).`,
    `Media: ${r.media.map((m) => MEDIA_EN[m] || m).join(', ')}. Territory: ${TERRITORY_EN[r.territory] || '-'}. Term: ${term}${record.endDate ? ` (ends ${record.endDate})` : ''}. Exclusive: ${r.exclusive ? 'yes' : 'no'}.`,
    `AI consent: ${AI_STAGES.map((s) => `${STAGE_EN[s]} ${AI_EN[r.ai[s]]}`).join('; ')}.${r.reconsent ? ' New written consent was confirmed for this job.' : ''}`,
    `Agreed total: ${record.quote.total.toFixed(2)} ${record.quote.currency}.`,
  ];
}
