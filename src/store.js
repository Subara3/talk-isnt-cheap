/**
 * Storage and permission helpers shared by every backend entry point
 * (resolver and scheduled trigger).
 *
 * Storage layout (Forge Key-Value Storage):
 *   job:<issueId>        -> job record (see buildRecord)
 *   settings:ratecard    -> rate card object
 *   pref:<accountId>     -> { locale } chosen by that user
 *   talent:<name key>    -> the talent's standing AI policy (see extras.js)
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
import { POLICY_ANSWERS, talentKey, termChanges, addHistory } from './frontend/main-ui-kit/lib/extras';

export const JOB_PREFIX = 'job:';
export const RATE_CARD_KEY = 'settings:ratecard';

/** Read the rate card, falling back to the example card. */
export async function getRateCard() {
  const saved = await kvs.get(RATE_CARD_KEY);
  // Merge so that a card saved by an older version still has every field.
  return saved ? { ...DEFAULT_RATE_CARD, ...saved } : DEFAULT_RATE_CARD;
}

export const POLICY_PREFIX = 'talent:';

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

/** Keep only the work item keys the caller can see. */
export async function filterVisibleKeys(keys) {
  const unique = [...new Set(keys)].filter((k) => /^[A-Z][A-Z0-9_]*-\d+$/.test(k));
  const visible = [];
  for (let i = 0; i < unique.length; i += 100) {
    const chunk = unique.slice(i, i + 100);
    const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jql: `key in (${chunk.join(',')})`, fields: ['summary'], maxResults: 100 }),
    });
    if (!res.ok) continue; // treat failures as "not visible"
    const body = await res.json();
    for (const issue of body.issues || []) visible.push(issue.key);
  }
  return visible;
}

/** Keep only jobs whose work item the caller can see. */
export async function filterVisible(jobs) {
  const visible = await visibleIssueIds(jobs.map((j) => j.issueId));
  return jobs.filter((j) => visible.has(String(j.issueId)));
}

/** Load every job record (the ledger is small: one record per job). */
export const allJobs = () => allWithPrefix(JOB_PREFIX);

/** Load every record whose key starts with a prefix. */
async function allWithPrefix(prefix) {
  const out = [];
  let cursor;
  do {
    let q = kvs.query().where('key', WhereConditions.beginsWith(prefix)).limit(100);
    if (cursor) q = q.cursor(cursor);
    const page = await q.getMany();
    for (const r of page.results) out.push(r.value);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

/**
 * Talents' standing AI policies. They hold no Jira data (a name, three
 * answers and a note), so every user of the app may read them.
 */
export const allPolicies = () => allWithPrefix(POLICY_PREFIX);

/**
 * Storage key for a talent's policy. KVS keys allow only ASCII letters,
 * digits and a few symbols, so names in other scripts (for example Japanese)
 * are stored under a short hash of the name instead of the name itself.
 */
function policyStorageKey(name) {
  const key = talentKey(name);
  let h = 5381;
  for (const ch of key) h = ((h * 33) ^ ch.codePointAt(0)) >>> 0;
  const ascii = key.replace(/[^a-z0-9]/g, '').slice(0, 40);
  return `${POLICY_PREFIX}${ascii}-${h.toString(16)}`;
}

/** A talent's own session fee and fee per line; blank or invalid = the agency's rate. */
function cleanRates(raw) {
  const num = (v) => {
    if (v === null || v === undefined || v === '') return null;
    const n = Number(v);
    return Number.isFinite(n) && n >= 0 && n < 1e9 ? Math.round(n * 100) / 100 : null;
  };
  const rates = { sessionBase: num(raw?.sessionBase), perLine: num(raw?.perLine) };
  return rates.sessionBase === null && rates.perLine === null ? null : rates;
}

/** Validate a policy coming from the browser and store it. */
export async function savePolicy(raw, accountId) {
  const name = String(raw?.name || '').trim().slice(0, 200);
  const key = talentKey(name);
  if (!key) throw new Error('Enter the talent name.');
  const ai = {};
  for (const s of AI_STAGES) ai[s] = POLICY_ANSWERS.includes(raw?.ai?.[s]) ? raw.ai[s] : 'ask';
  const policy = {
    name,
    ai,
    note: String(raw?.note || '').slice(0, 500),
    rates: cleanRates(raw?.rates),
    updatedAt: new Date().toISOString(),
    updatedBy: accountId || null,
  };
  await kvs.set(policyStorageKey(name), policy);
  return policy;
}

/** Remove a talent's policy. */
export async function deletePolicy(name) {
  if (talentKey(name)) await kvs.delete(policyStorageKey(name));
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
    exclusiveCleared: raw.exclusiveCleared === true,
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
    // What happened after the licence ended (see takedownState in extras.js).
    afterEnd: previous?.afterEnd || null,
    // Who changed what, and when: saves that change nothing are not logged.
    history: logSave(previous, request, grant, now, accountId),
    updatedAt: now,
    updatedBy: accountId || null,
  };
}

function logSave(previous, request, grant, at, by) {
  const history = previous?.history || [];
  const changes = termChanges(previous?.request, request);
  const granting = grant && previous?.status !== 'granted';
  if (!changes.length && !granting) return history;
  return addHistory(history, { action: granting ? 'granted' : 'saved', at, by: by || null, changes });
}
