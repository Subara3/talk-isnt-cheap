/**
 * Storage and permission helpers shared by every backend entry point
 * (resolver, scheduled trigger, Rovo actions).
 *
 * Storage layout (Forge Key-Value Storage):
 *   job:<issueId>        -> job record (see buildRecord)
 *   settings:ratecard    -> rate card object
 *   pref:<accountId>     -> { locale } chosen by that user
 *
 * KVS is read and written "as the app", so any function that returns job
 * data to a person must filter it with filterVisible() first.
 */
import api, { route } from '@forge/api';
import { kvs, WhereConditions } from '@forge/kvs';
import {
  DEFAULT_RATE_CARD,
  MEDIA,
  TERMS,
  TERRITORIES,
  AI_STAGES,
  AI_ANSWERS,
  quote,
  endDate,
} from './frontend/main-ui-kit/lib/rights';

export const JOB_PREFIX = 'job:';
export const RATE_CARD_KEY = 'settings:ratecard';

/** Read the rate card, falling back to the example card. */
export async function getRateCard() {
  const saved = await kvs.get(RATE_CARD_KEY);
  // Merge so that a card saved by an older version still has every field.
  return saved ? { ...DEFAULT_RATE_CARD, ...saved } : DEFAULT_RATE_CARD;
}

export const getJob = (issueId) => kvs.get(`${JOB_PREFIX}${issueId}`);
export const putJob = (record) => kvs.set(`${JOB_PREFIX}${record.issueId}`, record);

/**
 * Fetch a work item as the calling user. Throws if the user cannot see it,
 * which is exactly the authorization check we want.
 */
export async function fetchIssueAsUser(issueIdOrKey) {
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueIdOrKey}?fields=summary,assignee,project`);
  if (!res.ok) {
    throw new Error(`You do not have access to work item ${issueIdOrKey} (HTTP ${res.status}).`);
  }
  return res.json();
}

/** True when the calling user is a Jira administrator. */
export async function isJiraAdmin() {
  const res = await api.asUser().requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  const perms = res.ok ? await res.json() : null;
  return Boolean(perms?.permissions?.ADMINISTER?.havePermission);
}

/**
 * Return the subset of issue ids the calling user can browse.
 * Uses one JQL search per 100 ids; JQL results are permission-filtered.
 */
async function visibleIssueIds(ids) {
  const visible = new Set();
  const unique = [...new Set(ids.map(String))].filter((id) => /^\d+$/.test(id));
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jql: `id in (${chunk.join(',')})`, fields: ['summary'], maxResults: 100 }),
    });
    if (!res.ok) continue; // treat failures as "not visible": never over-share
    const body = await res.json();
    for (const issue of body.issues || []) visible.add(String(issue.id));
  }
  return visible;
}

/** Keep only jobs whose work item the caller can see. */
export async function filterVisible(jobs) {
  const visible = await visibleIssueIds(jobs.map((j) => j.issueId));
  return jobs.filter((j) => visible.has(String(j.issueId)));
}

/** Load every job record (the ledger is small: one record per job). */
export async function allJobs() {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(JOB_PREFIX)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results) out.push(r.value);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/**
 * Validate and normalise a usage request coming from the browser.
 * Unknown values are dropped instead of being stored.
 */
export function cleanRequest(raw = {}) {
  const ai = {};
  for (const s of AI_STAGES) ai[s] = AI_ANSWERS.includes(raw.ai?.[s]) ? raw.ai[s] : 'unset';
  const term = Number(raw.termMonths);
  return {
    talent: String(raw.talent || '').slice(0, 200),
    client: String(raw.client || '').slice(0, 200),
    lines: Math.max(0, Math.min(100000, parseInt(raw.lines, 10) || 0)),
    media: Array.isArray(raw.media) ? raw.media.filter((m) => MEDIA.includes(m)) : [],
    termMonths: raw.termMonths === null || raw.termMonths === undefined || !TERMS.includes(term) ? null : term,
    startDate: /^\d{4}-\d{2}-\d{2}$/.test(raw.startDate || '') ? raw.startDate : '',
    territory: TERRITORIES.includes(raw.territory) ? raw.territory : null,
    exclusive: typeof raw.exclusive === 'boolean' ? raw.exclusive : null,
    reconsent: raw.reconsent === true,
    ai,
  };
}

/**
 * Build the stored record for a job from its Jira work item and request.
 * The quote is always recomputed here, so a stored price matches the stored
 * terms and the rate card in force when it was saved.
 *
 * @param {object} issue Jira issue JSON with summary, assignee, project
 * @param {object} request cleaned request
 * @param {object} rateCard
 * @param {object} opts { grant, previous, accountId }
 */
export function buildRecord(issue, request, rateCard, { grant, previous, accountId }) {
  const q = quote(request, rateCard);
  if (grant && !q.complete) {
    throw new Error('Every question must be answered before the terms can be recorded.');
  }
  const now = new Date().toISOString();
  const assignee = issue.fields.assignee;
  return {
    issueId: String(issue.id),
    issueKey: issue.key,
    summary: issue.fields.summary,
    projectId: issue.fields.project?.id,
    // The talent is named on the form; the assignee (if any) is who handles
    // the job in Jira and is used for the workload count.
    talentId: assignee?.accountId || null,
    talentName: request.talent || assignee?.displayName || null,
    assigneeName: assignee?.displayName || null,
    request: { ...request, talentId: assignee?.accountId || null },
    quote: q,
    endDate: endDate(request.startDate, request.termMonths),
    status: grant ? 'granted' : previous?.status === 'granted' ? 'granted' : 'draft',
    grantedAt: grant ? now : previous?.grantedAt || null,
    // Kept so the expiry reminder is not repeated for the same end date.
    remindedFor: previous?.remindedFor || null,
    updatedAt: now,
    updatedBy: accountId || null,
  };
}
