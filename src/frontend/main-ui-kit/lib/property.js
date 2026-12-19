/**
 * Jira issue property written for every job the app knows about.
 *
 * Forge Key-Value Storage stays the source of truth, but Jira itself cannot
 * read KVS. Copying a flat summary of each job onto the work item as an
 * issue property lets Jira:
 *   - index it for JQL (see the jira:entityProperty module in manifest.yml),
 *     so people can search "voiceAiTraining = allow" in the normal issue search;
 *   - evaluate it in the workflow validator, which blocks delivery until the
 *     terms are recorded and refused AI consent has been re-confirmed.
 *
 * This file is plain JavaScript with no Forge imports so it can be unit tested
 * and shared by the backend and the UI.
 */
import { AI_STAGES } from './rights.js';

/** Issue property key. Also referenced by manifest.yml. */
export const PROPERTY_KEY = 'talkIsntCheap';

/** Comments written by the app start with this, so the app can skip its own comments. */
export const APP_MARK = "[Talk Isn't Cheap]";

/**
 * Decide what the consent check says for a job.
 *   ok          - nothing refused before conflicts with this job
 *   conflict    - the talent refused an AI stage on a linked job, and this job
 *                 allows it or has not asked; new written consent is needed
 *   reconfirmed - there was a conflict, and the user recorded that new
 *                 written consent was obtained for this job
 */
export function consentCheck(request, conflicts) {
  if (!conflicts || conflicts.length === 0) return 'ok';
  return request && request.reconsent === true ? 'reconfirmed' : 'conflict';
}

/**
 * Whether the job may be delivered (the same rule as the workflow validator).
 * `exCheck` is the exclusivity check from extras.js.
 * Returns null when it may, or a reason key when it may not.
 */
export function deliveryBlocker(record, check, exCheck = 'ok') {
  if (!record) return 'noTerms';
  if (record.status !== 'granted') return 'notRecorded';
  if (check === 'conflict') return 'consent';
  if (exCheck === 'clash') return 'exclusive';
  return null;
}

/**
 * Build the flat property value from a stored job record.
 * Only strings, numbers and dates, so every field can be indexed for JQL.
 */
export function toProperty(record, check, exCheck = 'ok') {
  const r = record.request || {};
  const ai = r.ai || {};
  const value = {
    status: record.status, // 'draft' | 'granted'
    talent: r.talent || '',
    client: r.client || '',
    media: Array.isArray(r.media) ? r.media : [],
    territory: r.territory || '',
    term: r.termMonths === 0 ? 'perpetual' : r.termMonths ? `${r.termMonths}m` : '',
    exclusive: r.exclusive === true ? 'yes' : r.exclusive === false ? 'no' : '',
    aiTraining: ai.training || 'unset',
    aiGeneration: ai.generation || 'unset',
    aiUse: ai.use || 'unset',
    aiAllowed: AI_STAGES.some((s) => ai[s] === 'allow') ? 'yes' : 'no',
    total: record.quote ? Number(record.quote.total) || 0 : 0,
    currency: record.quote?.currency || '',
    consentCheck: check || 'ok',
    // 'ok' | 'clash' | 'cleared': another client holds exclusivity (see extras.js)
    exclusiveCheck: exCheck || 'ok',
    // 'none' until someone records what happened after the licence ended:
    // 'removed' (taken down) or 'renewed'. A past end date with 'none' is an
    // ended licence nobody has closed (see the JQL search on the ledger page).
    afterEnd: record.afterEnd?.state || 'none',
    // 'none' | 'open' (the talent withdrew an AI consent these terms allow) | 'done'
    withdrawal: record.withdrawal?.state || 'none',
  };
  // Dates must be YYYY-MM-DD to be indexed; leave them out when unknown
  // (perpetual licences have no end date).
  if (record.endDate) value.ends = record.endDate;
  if (r.startDate) value.starts = r.startDate;
  return value;
}
