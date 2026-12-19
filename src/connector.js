/**
 * connector.js — writes the voice licences INTO Teamwork Graph.
 *
 * The rest of the app reads the graph (where a recording went). This module
 * is the other direction: each recorded licence becomes an
 * `atlassian:document` object, associated with its Jira work item, so the
 * licence itself is part of the organisation's graph (Search, Rovo, and any
 * app that reads the graph).
 *
 * Who can see a licence object: only the person who recorded the terms and
 * the job's assignee (USER principals). Licences name clients and fees, so
 * they are never opened to the whole workspace.
 *
 * Nothing is sent until an administrator connects the connector
 * (Atlassian Administration > Apps > Connected apps > Talk Isn't Cheap >
 * Connections > Connect). Disconnecting deletes the objects (done by Atlassian).
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { graph } from '@forge/teamwork-graph';
import { MEDIA_EN, TERRITORY_EN } from './labels';

const CONNECTION_KEY = 'connector:twg';
const STATUS_KEY = 'connector:twg:status';
const OBJECT_TYPE = 'atlassian:document';
const BATCH = 100;

/** The saved connection, or null when no administrator has connected it. */
export const getConnection = () => kvs.get(CONNECTION_KEY);
/** Result of the last ingestion: { at, sent, accepted, rejected, error }. */
export const getConnectorStatus = () => kvs.get(STATUS_KEY);

let siteUrlCache = null;
async function siteUrl() {
  if (siteUrlCache) return siteUrlCache;
  const res = await api.asApp().requestJira(route`/rest/api/3/serverInfo`);
  siteUrlCache = res.ok ? (await res.json()).baseUrl : '';
  return siteUrlCache;
}

/** Short plain-text description of the terms (no fees: keep it to the rights). */
function describe(job) {
  const r = job.request || {};
  const media = (r.media || []).map((m) => MEDIA_EN[m] || m).join(', ') || '—';
  const term = r.termMonths === 0 ? `perpetual from ${r.startDate}` : `${r.startDate} to ${job.endDate || '—'}`;
  const ai = ['training', 'generation', 'use'].map((s) => `${s}: ${r.ai?.[s] === 'allow' ? 'allowed' : 'not allowed'}`).join(', ');
  return `Voice usage licence for ${r.talent || '—'} (client: ${r.client || '—'}). Media: ${media}. Territory: ${TERRITORY_EN[r.territory] || '—'}. Term: ${term}. Exclusive: ${r.exclusive ? 'yes' : 'no'}. AI use of the voice: ${ai}.`;
}

/** Who recorded the terms (first), who last changed them, and the job's assignee. */
function readersOf(job) {
  const granted = (job.history || []).find((h) => h.action === 'granted')?.by;
  return [...new Set([granted, job.updatedBy, job.talentId].filter(Boolean))];
}

/** One licence as a Teamwork Graph document object. */
export function licenceObject(job, base) {
  const r = job.request || {};
  const now = new Date().toISOString();
  const readers = readersOf(job);
  const text = describe(job);
  return {
    schemaVersion: '1.0',
    id: `licence-${job.issueId}`,
    // Last write wins: a later save always has a larger number.
    updateSequenceNumber: Date.now(),
    displayName: `Voice licence ${job.issueKey}: ${r.client || '—'} / ${r.talent || '—'}`.slice(0, 255),
    description: text.slice(0, 1000),
    url: job.licencePage?.url || `${base}/browse/${job.issueKey}`,
    createdAt: job.grantedAt || now,
    lastUpdatedAt: job.updatedAt || now,
    ...(readers[0] ? { createdBy: { accountId: readers[0], externalId: readers[0] } } : {}),
    permissions: {
      accessControls: [{ principals: readers.map((id) => ({ type: 'USER', atlassianAccountId: id })) }],
    },
    associations: {
      lastUpdatedAt: now,
      set: [{ associationType: 'issueIdOrKeys', values: [job.issueKey] }],
    },
    'atlassian:document': {
      type: { category: 'DOCUMENT', mimeType: 'text/plain' },
      content: { mimeType: 'text/plain', text },
      labels: ['voice-licence', `talent:${(r.talent || '').toLowerCase().replace(/\s+/g, '-')}`].slice(0, 2),
    },
  };
}

/** Only licences with recorded terms and someone who may read them go into the graph. */
const ingestible = (j) => j.status === 'granted' && j.issueKey && readersOf(j).length > 0;

/**
 * Send licences to Teamwork Graph. Jobs that are no longer granted are
 * removed. Never throws: the ledger keeps working if the graph is unavailable.
 * @returns {Promise<object|null>} the stored status, or null when not connected
 */
export async function pushLicences(jobs) {
  const conn = await getConnection();
  if (!conn?.connectionId) return null;
  const status = { at: new Date().toISOString(), sent: 0, accepted: 0, rejected: 0, removed: 0, error: null };
  try {
    const base = await siteUrl();
    const objects = jobs.filter(ingestible).map((j) => licenceObject(j, base));
    for (let i = 0; i < objects.length; i += BATCH) {
      const chunk = objects.slice(i, i + BATCH);
      const res = await graph.setObjects({ objects: chunk, connectionId: conn.connectionId });
      status.sent += chunk.length;
      if (!res.success) {
        status.error = String(res.error || 'setObjects failed').slice(0, 300);
        break;
      }
      status.accepted += res.results?.accepted?.length || 0;
      const rejected = res.results?.rejected || [];
      status.rejected += rejected.length;
      if (rejected.length) status.error = JSON.stringify(rejected[0]).slice(0, 300);
    }
    const gone = jobs.filter((j) => !ingestible(j)).map((j) => `licence-${j.issueId}`);
    if (gone.length) {
      const del = await graph.deleteObjectsByExternalId({ objectType: OBJECT_TYPE, externalIds: gone, connectionId: conn.connectionId });
      if (del.success) status.removed = gone.length;
    }
  } catch (e) {
    status.error = String(e?.message || e).slice(0, 300);
  }
  await kvs.set(STATUS_KEY, status);
  return status;
}

/** Push one job (after it was saved), keeping the totals of the last full sync. */
export async function pushLicence(job) {
  const conn = await getConnection();
  if (!conn?.connectionId) return;
  try {
    const base = await siteUrl();
    if (ingestible(job)) {
      await graph.setObjects({ objects: [licenceObject(job, base)], connectionId: conn.connectionId });
    } else {
      await graph.deleteObjectsByExternalId({ objectType: OBJECT_TYPE, externalIds: [`licence-${job.issueId}`], connectionId: conn.connectionId });
    }
  } catch (e) {
    console.warn(`Teamwork Graph connector: ${e?.message || e}`);
  }
}

/** Read one licence back from Teamwork Graph, to show that it is there. */
export async function readLicence(issueId) {
  const conn = await getConnection();
  if (!conn?.connectionId) return { connected: false };
  try {
    const res = await graph.getObjectByExternalId({ objectType: OBJECT_TYPE, externalId: `licence-${issueId}`, connectionId: conn.connectionId });
    return { connected: true, found: Boolean(res.success && res.object), name: res.object?.displayName || null, error: res.success ? null : res.error || null };
  } catch (e) {
    return { connected: true, found: false, error: String(e?.message || e) };
  }
}
