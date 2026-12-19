/**
 * Backend entry points.
 *
 *   handler         - resolver shared by the issue panel and the Rights ledger page
 *   expiryHandler   - daily scheduled trigger (see expiry.js)
 *
 * Data never leaves Atlassian: the app has no egress. Job records live in
 * Forge KVS (see store.js); a flat copy is written to each work item as an
 * issue property for JQL and the workflow validator (see sync.js).
 *
 * Every resolver that reads or changes a job first fetches the work item as
 * the calling user, so people can only touch jobs they can see in Jira.
 */
import api, { route } from '@forge/api';
import Resolver from '@forge/resolver';
import { kvs } from '@forge/kvs';
import {
  DEFAULT_RATE_CARD,
  MEDIA,
  TERMS,
  TERRITORIES,
  AI_STAGES,
} from './frontend/main-ui-kit/lib/rights';
import {
  RATE_CARD_KEY,
  getRateCard,
  getJob,
  putJob,
  fetchIssueAsUser,
  isJiraAdmin,
  filterVisible,
  filterVisibleKeys,
  allJobs,
  cleanRequest,
  buildRecord,
  allPolicies,
  savePolicy,
  deletePolicy,
} from './store';
import { syncJobAndLinked, syncTalent, addNote, receiptLines, checksFor } from './sync';
import { getConnection, getConnectorStatus, pushLicence, pushLicences, readLicence } from './connector';
import { deliveryBlocker } from './frontend/main-ui-kit/lib/property';
import {
  RATE_CARD_PRESETS,
  addHistory,
  talentKey,
  renewalOffer,
  renewalLetter,
  takedownState,
  termChanges,
  withdrawnStages,
  withdrawalTargets,
  applyWithdrawal,
  licencePageTitle,
  licencePageBody,
  historyOf,
  cardFor,
} from './frontend/main-ui-kit/lib/extras';
import { daysUntil } from './frontend/main-ui-kit/lib/rights';
import { translator, money } from './text';
import { createSamples } from './samples';
import { run as runExpiry } from './expiry';

const resolver = new Resolver();
const SUPPORTED_LOCALES = ['en-US', 'ja-JP'];

// ---------------------------------------------------------------------------
// Issue panel
// ---------------------------------------------------------------------------

/**
 * Data for the panel of the work item it is shown on.
 *   job       - the stored record, or null
 *   rateCard  - prices in force
 *   assignee  - read live from Jira, so the workload line follows reassignments
 *   policies  - talents' standing AI policies
 *   grants    - recorded jobs the user can see, used to find exclusive
 *               licences held by other clients (the delivery check itself is
 *               computed on the backend over every record)
 *   checks    - this job's saved checks, as the workflow validator sees them
 */
resolver.define('getJob', async ({ context }) => {
  const issueId = context.extension.issue.id;
  const issue = await fetchIssueAsUser(issueId); // also the authorization check
  const [job, rateCard, policies, jobs] = await Promise.all([getJob(issueId), getRateCard(), allPolicies(), allJobs()]);
  const a = issue.fields.assignee;
  const assignee = a ? { accountId: a.accountId, displayName: a.displayName } : null;
  const grants = await filterVisible(jobs.filter((j) => j.status === 'granted'));
  const checks = job ? await checksFor(job, jobs) : null;
  return { job: job || null, rateCard, assignee, policies, grants, checks: checks && publicChecks(checks, grants) };
});

/**
 * Checks for the browser. A clash with a job the user cannot see is kept
 * (it still blocks delivery) but without that job's key or client.
 */
function publicChecks(checks, visibleGrants) {
  const visible = new Set(visibleGrants.map((g) => g.issueKey));
  return {
    check: checks.check,
    exCheck: checks.exCheck,
    clashes: checks.clashes.map((c) => (visible.has(c.issueKey) ? c : { ...c, issueKey: null, client: null })),
  };
}

/**
 * Short summary for the sidebar (jira:issueContext): the delivery check and
 * the key terms, so the state of a job is visible without opening the panel.
 */
resolver.define('getSummary', async ({ context }) => {
  const issueId = context.extension.issue.id;
  await fetchIssueAsUser(issueId); // authorization check
  return summaryOf(issueId);
});

/**
 * Usage rights for the Confluence macro. The page names a work item by key;
 * it is fetched as the viewer, so a page never shows terms of a job the
 * viewer cannot open in Jira.
 */
resolver.define('getMacroJob', async ({ payload }) => {
  const key = String(payload?.issueKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) return { error: 'badKey' };
  let issue;
  try {
    issue = await fetchIssueAsUser(key); // authorization check
  } catch {
    return { error: 'noAccess', issueKey: key };
  }
  return { issueKey: issue.key, issueSummary: issue.fields.summary, ...(await summaryOf(issue.id)) };
});

async function summaryOf(issueId) {
  const job = await getJob(issueId);
  if (!job) return { job: null, blocker: 'noTerms', conflicts: [] };
  const checks = await checksFor(job);
  // Linked jobs are read as the app; hide the keys the user cannot see.
  const linkedKeys = checks.conflicts.filter((c) => c.issueKey).map((c) => c.issueKey);
  const visible = new Set((await filterVisibleKeys(linkedKeys)));
  return {
    job,
    conflicts: checks.conflicts.map((c) => (c.issueKey && !visible.has(c.issueKey) ? { ...c, issueKey: null } : c)),
    clashes: checks.clashes.length,
    blocker: deliveryBlocker(job, checks.check, checks.exCheck),
  };
}

/**
 * Save the usage request. `grant: true` records it in the ledger as agreed
 * terms; a grant is only accepted when every question has an answer.
 * Recording also posts a receipt on the work item, so the agreed terms are
 * part of the job's history in Jira.
 */
resolver.define('saveJob', async ({ payload, context }) => {
  const issueId = context.extension.issue.id;
  const issue = await fetchIssueAsUser(issueId);
  const previous = await getJob(issueId);
  const request = cleanRequest(payload.request);
  // The talent's own session fee and fee per line, when their policy sets them.
  const [card, policies] = await Promise.all([getRateCard(), allPolicies()]);
  const record = buildRecord(issue, request, cardFor(card, policies, request.talent), {
    grant: Boolean(payload.grant),
    previous,
    accountId: context.accountId,
  });
  await putJob(record);
  const checks = await syncJobAndLinked(record);
  if (payload.grant) await addNote(record.issueId, receiptLines(record));
  return { ...record, consentCheck: checks.check, exclusiveCheck: checks.exCheck };
});

/**
 * Reopen recorded terms for editing (e.g. a renegotiation or a renewal).
 * A renewal also clears what was recorded after the old licence ended, so
 * the reminders start again for the new end date.
 */
resolver.define('reopenJob', async ({ payload, context }) => {
  const issueId = context.extension.issue.id;
  await fetchIssueAsUser(issueId);
  const job = await getJob(issueId);
  if (!job) return null;
  const renewal = payload?.renewal === true;
  const record = {
    ...job,
    status: 'draft',
    ...(renewal ? { afterEnd: { state: 'renewed', at: new Date().toISOString(), by: context.accountId }, remindedFor: null } : {}),
    history: addHistory(job.history, { action: renewal ? 'renewed' : 'reopened', at: new Date().toISOString(), by: context.accountId }),
    updatedAt: new Date().toISOString(),
    updatedBy: context.accountId,
  };
  await putJob(record);
  await syncJobAndLinked(record);
  if (renewal) await addNote(issueId, ['The licence ended and is being renewed: the terms were reopened for a new agreement.']);
  return record;
});

/**
 * After a licence ended: confirm that the client took the recording down.
 * This closes the job in the rights ledger and is recorded on the work item.
 */
resolver.define('confirmTakedown', async ({ context }) => {
  const issueId = context.extension.issue.id;
  await fetchIssueAsUser(issueId);
  const job = await getJob(issueId);
  if (!job || job.status !== 'granted') throw new Error('Only recorded terms can be closed.');
  const record = {
    ...job,
    afterEnd: { state: 'removed', at: new Date().toISOString(), by: context.accountId },
    history: addHistory(job.history, { action: 'takedown', at: new Date().toISOString(), by: context.accountId }),
    updatedAt: new Date().toISOString(),
    updatedBy: context.accountId,
  };
  await putJob(record);
  await syncJobAndLinked(record);
  await addNote(issueId, [
    `The licence ended on ${job.endDate}. The client confirmed that the recording was taken down.`,
  ]);
  return record;
});

/**
 * After a licence ended: ask the people who handled the recording (found
 * through Teamwork Graph) to delete their copies. The comment is posted as
 * the current user, not as the app, so it can only mention people the way the
 * user could by hand, and Jira notifies them as usual.
 */
resolver.define('askHandlers', async ({ payload, context }) => {
  const issueId = context.extension.issue.id;
  await fetchIssueAsUser(issueId);
  const ids = [...new Set((payload?.accountIds || []).map(String))]
    .filter((id) => /^[A-Za-z0-9:_-]{6,128}$/.test(id))
    .slice(0, 25);
  if (!ids.length) throw new Error('Nobody to ask.');
  const text = String(payload?.text || '').slice(0, 1000);
  const mentions = ids.flatMap((id, i) => [
    ...(i ? [{ type: 'text', text: ' ' }] : []),
    { type: 'mention', attrs: { id } },
  ]);
  const body = {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [...mentions, { type: 'text', text: ` ${text}` }] }],
  };
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}/comment`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ body }),
  });
  if (!res.ok) throw new Error(`Could not post the comment (HTTP ${res.status}).`);
  return { asked: ids.length };
});

/**
 * Jobs for a list of work item ids (found through Teamwork Graph), limited
 * to the ones the caller can see.
 */
resolver.define('getJobsByIssueIds', async ({ payload }) => {
  const ids = [...new Set((payload.issueIds || []).map(String))].slice(0, 200);
  if (!ids.length) return [];
  const jobs = (await Promise.all(ids.map(getJob))).filter(Boolean);
  return filterVisible(jobs);
});

/**
 * Confluence macro "client licences": every recorded licence for one client
 * (matched by name, case and spacing ignored), limited to the jobs the
 * viewer can open in Jira.
 */
resolver.define('getClientJobs', async ({ payload }) => {
  const client = String(payload?.client || '').trim().slice(0, 200);
  if (!client) return { jobs: [] };
  const key = talentKey(client);
  const jobs = (await allJobs()).filter((j) => j.status === 'granted' && talentKey(j.request?.client || '') === key);
  return { jobs: await filterVisible(jobs) };
});

// ---------------------------------------------------------------------------
// Rights ledger page
// ---------------------------------------------------------------------------

resolver.define('listJobs', async () => {
  const [jobs, rateCard, admin, policies] = await Promise.all([allJobs(), getRateCard(), isJiraAdmin(), allPolicies()]);
  return { jobs: await filterVisible(jobs), rateCard, isAdmin: admin, policies };
});

resolver.define('saveRateCard', async ({ payload }) => {
  // Only Jira administrators may change prices for everyone.
  if (!(await isJiraAdmin())) throw new Error('Only Jira administrators can change the rate card.');
  const c = payload.rateCard || {};
  const num = (v, fallback) => (Number.isFinite(Number(v)) && Number(v) >= 0 ? Number(v) : fallback);
  const d = DEFAULT_RATE_CARD;
  const card = {
    currency: Object.keys(RATE_CARD_PRESETS).includes(c.currency) ? c.currency : d.currency,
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

/** Talents' standing AI policies, for the ledger page. */
resolver.define('listPolicies', async () => ({ policies: await allPolicies(), isAdmin: await isJiraAdmin() }));

/**
 * Save a talent's standing AI policy, then re-check every job of that talent
 * (a new refusal can block delivery of a job that allows that stage).
 */
resolver.define('savePolicy', async ({ payload, context }) => {
  const key = talentKey(payload?.policy?.name);
  const previous = (await allPolicies()).find((p) => talentKey(p.name) === key) || null;
  // Prices are for administrators: anyone else keeps the talent's rates as they were.
  const admin = await isJiraAdmin();
  const policy = await savePolicy({ ...payload.policy, rates: admin ? payload.policy?.rates : previous?.rates }, context.accountId);
  const withdrawn = await recordWithdrawal(previous, policy, context.accountId);
  await syncTalent(policy.name);
  // Only report the jobs the user can open; the notes are on every affected job.
  const visible = await filterVisible(withdrawn.map((w) => w.job));
  const shown = new Set(visible.map((j) => j.issueId));
  return {
    policy,
    withdrawal: {
      stages: withdrawnStages(previous, policy),
      jobs: withdrawn.filter((w) => shown.has(w.job.issueId)).map((w) => ({ ...w.job, withdrawal: w.withdrawal })),
      hidden: withdrawn.length - shown.size,
    },
  };
});

const STAGE_NOTE = { training: 'AI training', generation: 'synthetic voice generation', use: 'AI use in the work' };

/**
 * A talent's new policy refuses an AI stage it did not refuse before: every
 * recorded job of that talent that still allows the stage gets an open
 * withdrawal, a history entry and a note. Delivery stays blocked (the job now
 * conflicts with the policy) until the client confirms in the panel that the
 * use stopped, which changes the terms to "refused".
 */
async function recordWithdrawal(previous, policy, accountId) {
  const stages = withdrawnStages(previous, policy);
  if (!stages.length) return [];
  const now = new Date().toISOString();
  const targets = withdrawalTargets(await allJobs(), policy.name, stages, now.slice(0, 10));
  const out = [];
  for (const { job, stages: st } of targets) {
    const withdrawal = { stages: st, at: now, by: accountId || null, state: 'open' };
    const record = {
      ...job,
      withdrawal,
      history: addHistory(job.history, {
        action: 'withdrawn',
        at: now,
        by: accountId || null,
        changes: st.map((x) => ({ field: `ai.${x}`, from: 'allow', to: 'withdrawn' })),
      }),
      updatedAt: now,
    };
    await putJob(record);
    await addNote(job.issueId, [
      `${policy.name} withdrew consent to ${st.map((x) => STAGE_NOTE[x]).join(' and ')}. These terms still allow it.`,
      'Ask the client and every team using this recording to stop that use, then confirm it in the panel. Until then the job cannot be delivered.',
    ]);
    out.push({ job: record, withdrawal });
  }
  return out;
}

/**
 * What the setup checklist on the ledger can check from the server:
 * Confluence reachable as this user, sample or real jobs, talent policies,
 * and whether the rate card was saved. Teamwork Graph is checked in the
 * browser, where its queries run.
 */
resolver.define('setupStatus', async () => {
  let confluence = false;
  try {
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?limit=1`);
    confluence = res.ok;
  } catch (e) {
    confluence = false;
  }
  const [jobs, policies, savedCard, admin] = await Promise.all([allJobs(), allPolicies(), kvs.get(RATE_CARD_KEY), isJiraAdmin()]);
  const [connection, connector] = await Promise.all([getConnection(), getConnectorStatus()]);
  const sample = jobs.find((j) => j.status === 'granted');
  const readBack = connection && sample ? await readLicence(sample.issueId) : null;
  return {
    confluence,
    connector: {
      connected: Boolean(connection?.connectionId),
      name: connection?.name || null,
      last: connector || null,
      readBack: readBack && { ...readBack, issueKey: sample.issueKey },
    },
    jobs: jobs.length,
    granted: jobs.filter((j) => j.status === 'granted').length,
    policies: policies.length,
    rateCard: Boolean(savedCard),
    isAdmin: admin,
  };
});

/** Administrators: send every recorded licence to Teamwork Graph now. */
resolver.define('pushLicencesNow', async () => {
  if (!(await isJiraAdmin())) throw new Error('Only Jira administrators can send the licences.');
  const status = await pushLicences(await allJobs());
  if (!status) throw new Error('The Teamwork Graph connector is not connected yet.');
  return status;
});

/** The history without the run of `action` rows at its end. */
function dropTrailing(list, action) {
  let n = list.length;
  while (n > 0 && list[n - 1].action === action) n -= 1;
  return list.slice(0, n);
}

/**
 * Confluence spaces the user can see, for publishing the licence page.
 * Only team (global) spaces: personal spaces carry a person's name.
 * Returns { available:false } when Confluence is not on the site.
 */
resolver.define('listLicenceSpaces', async ({ context }) => {
  await fetchIssueAsUser(context.extension.issue.id);
  let res;
  try {
    res = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?type=global&status=current&limit=100`);
  } catch (e) {
    return { available: false };
  }
  if (!res.ok) return { available: false };
  const body = await res.json();
  return {
    available: true,
    spaces: (body.results || []).map((sp) => ({ key: sp.key, name: sp.name })),
  };
});

/**
 * Publish (or update) the licence as a Confluence page in a space the user
 * picks, then link it from the work item, so the page shows on the trail
 * ("Pages about this work") and anyone on the client side can read the terms.
 * Runs as the user: they need permission to add pages in that space.
 */
resolver.define('publishLicencePage', async ({ payload, context }) => {
  const issueId = context.extension.issue.id;
  const issue = await fetchIssueAsUser(issueId);
  const job = await getJob(issueId);
  if (!job || job.status !== 'granted') throw new Error('Record the terms before publishing the licence.');
  const spaceKey = String(payload?.spaceKey || '');
  if (!/^[A-Za-z0-9]{1,255}$/.test(spaceKey)) throw new Error('Choose a Confluence space.');

  const sp = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces?keys=${spaceKey}`);
  const space = sp.ok ? (await sp.json()).results?.[0] : null;
  if (!space) throw new Error(`You cannot see the Confluence space ${spaceKey}.`);

  const site = context.siteUrl || '';
  const issueUrl = `${site}/browse/${issue.key}`;
  const title = licencePageTitle({ ...job, issueKey: issue.key });
  const value = licencePageBody({ ...job, issueKey: issue.key, summary: issue.fields.summary }, money, issueUrl);

  const prev = job.licencePage;
  const updatePage = async (id) => {
    const cur = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}`);
    if (!cur.ok) return null;
    const c = await cur.json();
    const up = await api.asUser().requestConfluence(route`/wiki/api/v2/pages/${id}`, {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        id,
        status: 'current',
        title,
        body: { representation: 'storage', value },
        version: { number: (c.version?.number || 1) + 1, message: 'Terms updated from Jira' },
      }),
    });
    if (!up.ok) throw new Error(`Confluence did not update the page (HTTP ${up.status}).`);
    return up.json();
  };

  let page = null;
  let updated = false;
  if (prev?.id && prev.spaceKey === spaceKey) {
    page = await updatePage(prev.id);
    updated = !!page;
  }
  if (!page) {
    const res = await api.asUser().requestConfluence(route`/wiki/api/v2/pages`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ spaceId: space.id, status: 'current', title, body: { representation: 'storage', value } }),
    });
    if (res.ok) {
      page = await res.json();
    } else if (res.status === 400) {
      // A page with this title is already in the space (published for this
      // job before): update that page instead of making a second one.
      const found = await api.asUser().requestConfluence(route`/wiki/api/v2/spaces/${space.id}/pages?title=${title}&limit=1`);
      const existing = found.ok ? (await found.json()).results?.[0] : null;
      if (existing) {
        page = await updatePage(existing.id);
        updated = !!page;
      }
    }
    if (!page) throw new Error(`Confluence did not create the page (HTTP ${res.status}). You may not be allowed to add pages in ${spaceKey}.`);
  }

  const url = `${page._links?.base || `${site}/wiki`}${page._links?.webui || ''}`;
  // Link the page from the work item (same globalId = update, not a duplicate).
  await api.asUser().requestJira(route`/rest/api/3/issue/${issue.key}/remotelink`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      globalId: `talk-isnt-cheap-licence-${page.id}`,
      relationship: 'Voice licence',
      object: { url, title: page.title },
    }),
  });

  const { accountId } = context;
  const fresh = await getJob(issueId);
  const at = new Date().toISOString();
  await putJob({
    ...fresh,
    issueId,
    licencePage: { id: page.id, spaceKey, url, title: page.title, at },
    // Publishing again with nothing changed in between replaces the last
    // "published" row instead of adding another one.
    history: addHistory(dropTrailing(historyOf(fresh), 'licencePublished'), { action: 'licencePublished', at, by: accountId }),
  });
  await pushLicence(await getJob(issueId)); // the graph object now points at the page
  return { url, title: page.title, updated };
});

/** The client confirmed that the withdrawn AI uses stopped: the terms now refuse them. */
resolver.define('confirmWithdrawal', async ({ context }) => {
  const issueId = context.extension.issue.id;
  await fetchIssueAsUser(issueId);
  const job = await getJob(issueId);
  if (!job || job.withdrawal?.state !== 'open') throw new Error('There is no open consent withdrawal on this job.');
  const now = new Date().toISOString();
  const request = applyWithdrawal(job.request, job.withdrawal.stages);
  const record = {
    ...job,
    request,
    withdrawal: { ...job.withdrawal, state: 'done', doneAt: now, doneBy: context.accountId },
    history: addHistory(job.history, {
      action: 'withdrawalDone',
      at: now,
      by: context.accountId,
      changes: termChanges(job.request, request),
    }),
    updatedAt: now,
    updatedBy: context.accountId,
  };
  await putJob(record);
  await syncJobAndLinked(record);
  await addNote(issueId, [
    `The client confirmed that ${job.withdrawal.stages.map((x) => STAGE_NOTE[x]).join(' and ')} stopped. The terms now refuse it.`,
  ]);
  return record;
});

resolver.define('deletePolicy', async ({ payload }) => {
  // Removing a talent's refusal can unblock deliveries, so only administrators may do it.
  if (!(await isJiraAdmin())) throw new Error('Only Jira administrators can delete a talent policy.');
  await deletePolicy(String(payload?.name || ''));
  await syncTalent(payload.name);
  return true;
});

/** Create the sample jobs in a project (administrators only). */
resolver.define('createSamples', async ({ payload, context }) => {
  if (!(await isJiraAdmin())) throw new Error('Only Jira administrators can add sample jobs.');
  const key = String(payload.projectKey || '').trim();
  if (!/^[A-Z][A-Z0-9_]{1,9}$/.test(key)) throw new Error('Choose a project.');
  const team = String(payload.teamProjectKey || '').trim();
  if (team && !/^[A-Z][A-Z0-9_]{1,9}$/.test(team)) throw new Error('Choose another project for the other team, or none.');
  return createSamples(key, context.accountId, team && team !== key ? team : null);
});

/** Post expiry reminders now instead of waiting for the daily run (administrators only). */
resolver.define('runExpiryCheck', async () => {
  if (!(await isJiraAdmin())) throw new Error('Only Jira administrators can post reminders.');
  return runExpiry();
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

// ---------------------------------------------------------------------------
// Scheduled trigger
// ---------------------------------------------------------------------------

export const expiryHandler = () => runExpiry();

/**
 * Jira Automation action "Check voice usage rights".
 * Input: a work item key (usually the smart value {{issue.key}}).
 * Outputs, for the next steps of the rule: whether the job may be delivered,
 * why not, the licence end date, days left, and the renewal fee when a
 * renewal is due. Runs with the permissions of the rule's connection user.
 */
/** Open the job behind a work item key with the rule's connection user, or explain why not. */
async function jobForAction(payload) {
  const key = String(payload?.issueKey || '').trim().toUpperCase();
  if (!/^[A-Z][A-Z0-9_]*-\d+$/.test(key)) {
    return { error: `Talk Isn't Cheap: "${payload?.issueKey ?? ''}" is not a work item key.` };
  }
  try {
    const issue = await fetchIssueAsUser(key);
    return { issue, key };
  } catch (e) {
    return { error: `Talk Isn't Cheap: cannot open ${key} with this rule's connection.` };
  }
}

export async function checkRightsAction(payload) {
  const found = await jobForAction(payload);
  if (found.error) return { errors: [{ message: found.error }] };
  const { job, blocker } = await summaryOf(found.issue.id);
  const today = new Date().toISOString().slice(0, 10);
  const [card, policies] = await Promise.all([getRateCard(), allPolicies()]);
  const offer = job ? renewalOffer(job, cardFor(card, policies, job.request?.talent), today) : null;
  const state = job ? takedownState(job, today) : 'none';
  return {
    readyToDeliver: !blocker && state !== 'open',
    status: !job ? 'noTerms' : state === 'open' ? 'endedNotClosed' : blocker || 'ready',
    endDate: job?.endDate || '',
    daysLeft: job?.endDate ? daysUntil(job.endDate, today) : null,
    renewalFee: offer ? offer.fee : null,
  };
}

/**
 * Jira Automation action "Draft voice licence renewal": the renewal offer on
 * the same terms, as a message ready for a "Send email" or "Comment" step.
 * `due` is false when no renewal is due (more than 60 days left, no end date,
 * or the recording was taken down or renewed).
 */
export async function draftRenewalAction(payload) {
  const found = await jobForAction(payload);
  if (found.error) return { errors: [{ message: found.error }] };
  const job = await getJob(found.issue.id);
  const today = new Date().toISOString().slice(0, 10);
  const [card, policies] = await Promise.all([getRateCard(), allPolicies()]);
  const offer = job ? renewalOffer(job, cardFor(card, policies, job.request?.talent), today) : null;
  const lang = String(payload?.language || '').toLowerCase().startsWith('ja') ? 'ja' : 'en';
  return {
    due: Boolean(offer),
    client: job?.request?.client || '',
    fee: offer ? offer.fee : null,
    currency: offer ? offer.currency : '',
    startDate: offer ? offer.startDate : '',
    endDate: offer?.endDate || '',
    message: offer ? renewalLetter(job, offer, translator(lang), (a) => money(a, offer.currency, lang)) : '',
  };
}

/**
 * graph:connector: an administrator connected or disconnected the connector.
 * On connect, every recorded licence is sent; on disconnect Atlassian deletes
 * the objects and we forget the connection.
 */
export async function onConnectionChange(request) {
  try {
    if (request.action === 'DELETED') {
      await kvs.delete('connector:twg');
      await kvs.delete('connector:twg:status');
    } else {
      await kvs.set('connector:twg', { connectionId: request.connectionId, name: request.name || null, at: new Date().toISOString() });
      await pushLicences(await allJobs());
    }
    return { success: true };
  } catch (e) {
    console.error(`onConnectionChange: ${e?.message || e}`);
    return { success: false, message: 'Could not save the connection.' };
  }
}
