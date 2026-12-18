/**
 * Keeps Jira in step with the job records stored in Forge KVS.
 *
 *   - syncJob() writes the "talkIsntCheap" issue property, which Jira indexes
 *     for JQL and which the workflow validator reads.
 *   - The consent check needs the jobs linked to this one, so after a job
 *     changes, the jobs linked to it are synced too (a refusal recorded on an
 *     old job must reach the renewal that links to it).
 *   - addNote() posts the app's own comments (record receipts and expiry
 *     reminders). They start with APP_MARK so the panel does not read them
 *     back as client requests.
 *
 * These calls run "as the app": they only write data the app owns (its issue
 * property and its notes), and callers have already checked that the user
 * can see the work item.
 */
import api, { route } from '@forge/api';
import { getJob } from './store';
import { consentConflicts, AI_STAGES } from './frontend/main-ui-kit/lib/rights';
import { PROPERTY_KEY, APP_MARK, consentCheck, toProperty } from './frontend/main-ui-kit/lib/property';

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

/** Consent conflicts between a job and the recorded jobs linked to it. */
export async function conflictsFor(record) {
  const ids = await linkedIssueIds(record.issueId);
  const linked = (await Promise.all(ids.map(getJob))).filter((j) => j && j.status === 'granted');
  return consentConflicts({ ...record.request, talentId: record.talentId }, linked);
}

/** Write the issue property for one job. Returns the consent check value. */
export async function syncJob(record) {
  const check = consentCheck(record.request, await conflictsFor(record));
  const res = await api
    .asApp()
    .requestJira(route`/rest/api/3/issue/${record.issueId}/properties/${PROPERTY_KEY}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(toProperty(record, check)),
    });
  if (!res.ok) console.warn(`Could not write the issue property on ${record.issueKey}: HTTP ${res.status}`);
  return check;
}

/** Sync a job and every recorded job linked to it. Returns this job's check. */
export async function syncJobAndLinked(record) {
  const check = await syncJob(record);
  const ids = await linkedIssueIds(record.issueId);
  for (const id of ids) {
    const other = await getJob(id);
    if (other) await syncJob(other);
  }
  return check;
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
