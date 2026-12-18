/**
 * Backend resolver shared by the issue panel and the Rights ledger page.
 *
 * Responsibilities:
 *   - Store and read job records in Forge Key-Value Storage (data never leaves
 *     Atlassian: the app has no egress).
 *   - Check, as the calling user, that they may see a work item before we
 *     reveal or change anything stored about it. KVS is accessed "as the app",
 *     so these checks are what keeps the ledger permission-aware.
 *   - Recompute the quote on the server, so a stored price always matches the
 *     stored terms and the current rate card.
 *
 * Storage layout (KVS keys):
 *   job:<issueId>        -> job record (see saveJob)
 *   settings:ratecard    -> rate card object
 *   pref:<accountId>     -> { locale } chosen by that user
 */
import Resolver from '@forge/resolver';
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

const resolver = new Resolver();

const JOB_PREFIX = 'job:';
const RATE_CARD_KEY = 'settings:ratecard';
const SUPPORTED_LOCALES = ['en-US', 'ja-JP'];

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Read the rate card, falling back to the example card. */
async function getRateCard() {
  const saved = await kvs.get(RATE_CARD_KEY);
  // Merge so that a card saved by an older version still has every field.
  return saved ? { ...DEFAULT_RATE_CARD, ...saved } : DEFAULT_RATE_CARD;
}

/**
 * Fetch a work item as the calling user. Throws if the user cannot see it,
 * which is exactly the authorization check we want.
 */
async function fetchIssueAsUser(issueIdOrKey) {
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/issue/${issueIdOrKey}?fields=summary,assignee,project`);
  if (!res.ok) {
    throw new Error(`You do not have access to work item ${issueIdOrKey} (HTTP ${res.status}).`);
  }
  return res.json();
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

/** Load every job record (the ledger is small: one record per job). */
async function allJobs() {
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

/** Keep only jobs whose work item the caller can see. */
async function filterVisible(jobs) {
  const visible = await visibleIssueIds(jobs.map((j) => j.issueId));
  return jobs.filter((j) => visible.has(String(j.issueId)));
}

/**
 * Validate and normalise a usage request coming from the browser.
 * Unknown values are dropped instead of being stored.
 */
function cleanRequest(raw = {}) {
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
    ai,
  };
}

// ---------------------------------------------------------------------------
// Issue panel
// ---------------------------------------------------------------------------

/** Data for the panel of the work item it is shown on. */
resolver.define('getJob', async ({ context }) => {
  const issueId = context.extension.issue.id;
  await fetchIssueAsUser(issueId); // authorization check
  const [job, rateCard] = await Promise.all([kvs.get(`${JOB_PREFIX}${issueId}`), getRateCard()]);
  return { job: job || null, rateCard };
});

/**
 * Save the usage request. `grant: true` records it in the ledger as agreed
 * terms; a grant is only accepted when every question has an answer.
 */
resolver.define('saveJob', async ({ payload, context }) => {
  const issueId = context.extension.issue.id;
  const issue = await fetchIssueAsUser(issueId);
  const request = cleanRequest(payload.request);
  const rateCard = await getRateCard();
  const q = quote(request, rateCard);

  if (payload.grant && !q.complete) {
    throw new Error('Every question must be answered before the terms can be recorded.');
  }

  const key = `${JOB_PREFIX}${issueId}`;
  const previous = await kvs.get(key);
  const now = new Date().toISOString();
  const record = {
    issueId: String(issueId),
    issueKey: issue.key,
    summary: issue.fields.summary,
    projectId: issue.fields.project?.id,
    // The talent is named on the form; the assignee (if any) is who handles
    // the job in Jira and is used for the workload count.
    talentId: issue.fields.assignee?.accountId || null,
    talentName: request.talent || issue.fields.assignee?.displayName || null,
    assigneeName: issue.fields.assignee?.displayName || null,
    request: { ...request, talentId: issue.fields.assignee?.accountId || null },
    quote: q,
    endDate: endDate(request.startDate, request.termMonths),
    status: payload.grant ? 'granted' : previous?.status === 'granted' ? 'granted' : 'draft',
    grantedAt: payload.grant ? now : previous?.grantedAt || null,
    updatedAt: now,
    updatedBy: context.accountId,
  };
  await kvs.set(key, record);
  return record;
});

/** Reopen recorded terms for editing (e.g. a renegotiation). */
resolver.define('reopenJob', async ({ context }) => {
  const issueId = context.extension.issue.id;
  await fetchIssueAsUser(issueId);
  const key = `${JOB_PREFIX}${issueId}`;
  const job = await kvs.get(key);
  if (!job) return null;
  const record = { ...job, status: 'draft', updatedAt: new Date().toISOString(), updatedBy: context.accountId };
  await kvs.set(key, record);
  return record;
});

/**
 * Jobs for a list of work item ids (found through Teamwork Graph), limited
 * to the ones the caller can see.
 */
resolver.define('getJobsByIssueIds', async ({ payload }) => {
  const ids = (payload.issueIds || []).map(String).slice(0, 200);
  if (!ids.length) return [];
  const jobs = (await Promise.all(ids.map((id) => kvs.get(`${JOB_PREFIX}${id}`)))).filter(Boolean);
  return filterVisible(jobs);
});

// ---------------------------------------------------------------------------
// Rights ledger page
// ---------------------------------------------------------------------------

resolver.define('listJobs', async () => {
  const [jobs, rateCard] = await Promise.all([allJobs(), getRateCard()]);
  return { jobs: await filterVisible(jobs), rateCard };
});

resolver.define('saveRateCard', async ({ payload }) => {
  // Only Jira administrators may change prices for everyone.
  const res = await api
    .asUser()
    .requestJira(route`/rest/api/3/mypermissions?permissions=ADMINISTER`);
  const perms = res.ok ? await res.json() : null;
  if (!perms?.permissions?.ADMINISTER?.havePermission) {
    throw new Error('Only Jira administrators can change the rate card.');
  }
  const c = payload.rateCard || {};
  const num = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
  const d = DEFAULT_RATE_CARD;
  const card = {
    currency: ['USD', 'JPY', 'EUR', 'GBP'].includes(c.currency) ? c.currency : d.currency,
    sessionBase: num(c.sessionBase, d.sessionBase),
    perLine: num(c.perLine, d.perLine),
    mediaWeight: Object.fromEntries(MEDIA.map((m) => [m, num(c.mediaWeight?.[m], d.mediaWeight[m])])),
    termFactor: Object.fromEntries(TERMS.map((t) => [t, num(c.termFactor?.[t], d.termFactor[t])])),
    territoryFactor: Object.fromEntries(TERRITORIES.map((t) => [t, num(c.territoryFactor?.[t], d.territoryFactor[t])])),
    exclusivityFactor: num(c.exclusivityFactor, d.exclusivityFactor),
    aiWeight: Object.fromEntries(AI_STAGES.map((s) => [s, num(c.aiWeight?.[s], d.aiWeight[s])])),
  };
  await kvs.set(RATE_CARD_KEY, card);
  return card;
});

// ---------------------------------------------------------------------------
// Language preference (English / Japanese toggle)
// ---------------------------------------------------------------------------

resolver.define('getLocale', async ({ context }) => {
  const pref = await kvs.get(`pref:${context.accountId}`);
  return pref?.locale || null;
});

resolver.define('setLocale', async ({ payload, context }) => {
  const locale = SUPPORTED_LOCALES.includes(payload.locale) ? payload.locale : 'en-US';
  await kvs.set(`pref:${context.accountId}`, { locale });
  return locale;
});

export const handler = resolver.getDefinitions();
