/**
 * Sample jobs, so a new site (or a judge trying the app) can see every
 * feature without typing in a dozen jobs first.
 *
 * A Jira administrator picks a project on the Rights ledger page; the app
 * then creates ten work items in it, links the renewals to the original
 * jobs, adds client comments, records the terms, and saves three talents'
 * standing AI policies. Everything is ordinary Jira data and can be deleted
 * like any other work item.
 *
 * Running it again on the same project only adds the samples that are not
 * there yet (matched by summary), so it can be used to top up a demo site.
 *
 * Work items, links and comments are created as the administrator (asUser),
 * so Jira's own permission checks apply.
 */
import api, { route } from '@forge/api';
import { getRateCard, getJob, putJob, buildRecord, cleanRequest, savePolicy } from './store';
import { syncJobAndLinked, syncTalent, addNote, receiptLines } from './sync';

/** YYYY-MM-DD for today plus `days` (negative = in the past). */
function day(days) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

const deny = { training: 'deny', generation: 'deny', use: 'deny' };
const allow = { training: 'allow', generation: 'allow', use: 'allow' };
const unset = { training: 'unset', generation: 'unset', use: 'unset' };

/**
 * The sample jobs. Talent and client names are invented.
 * `ref` names are only used inside this file to describe links.
 * Start dates are relative to today so the "expiring soon" tab always has data.
 */
const SAMPLES = [
  {
    ref: 'game',
    summary: 'Skyline Tactics: NPC voices, 120 lines (Studio Kumo)',
    description: 'Voices for three non-player characters in a tactics game for PC and consoles.',
    grant: true,
    request: { talent: 'Aoi Mori', client: 'Studio Kumo', lines: 120, media: ['game'], termMonths: 12, startDate: day(-80), territory: 'world', exclusive: false, ai: deny },
  },
  {
    ref: 'trailer',
    summary: 'Skyline Tactics launch trailer narration (Studio Kumo)',
    description: 'Narration for the launch trailer, published on the studio channel and streaming platforms.',
    grant: true,
    request: { talent: 'Aoi Mori', client: 'Studio Kumo', lines: 12, media: ['web', 'streaming'], termMonths: 6, startDate: day(-140), territory: 'world', exclusive: false, ai: deny },
  },
  {
    ref: 'update',
    summary: 'Skyline Tactics update 2.0: 60 additional NPC lines (Studio Kumo)',
    description: 'Studio Kumo is back for the 2.0 update. Same character as the first session.',
    grant: false,
    linkTo: 'game',
    comments: [
      'Hi! Script for the 60 new lines is attached. Same character as last time.',
      'Also, our publisher wants to air the new trailer as a TV spot in January. Can we use these lines there too?',
      'One more thing: could you send about 20 minutes of clean dialogue? We are testing an AI voice model so we can add small lines ourselves in future updates.',
    ],
    request: { talent: 'Aoi Mori', client: 'Studio Kumo', lines: 60, media: ['game'], termMonths: 12, startDate: day(30), territory: 'world', exclusive: false, ai: unset },
  },
  {
    ref: 'drama',
    summary: 'Lantern Street audio drama, episode 1 (Moonlit Press)',
    description: 'Lead role in a serialized audio drama.',
    grant: true,
    request: { talent: 'Ken Hayashi', client: 'Moonlit Press', lines: 210, media: ['audiobook', 'streaming'], termMonths: 36, startDate: day(-200), territory: 'region', exclusive: false, ai: deny },
  },
  {
    ref: 'drama2',
    summary: 'Lantern Street audio drama, episodes 2-6 (Moonlit Press)',
    description: 'Remaining episodes of the series.',
    grant: false,
    linkTo: 'drama',
    comments: ['Great work on episode 1. To finish the series faster we would like to generate some of the narration with an AI voice based on your recordings.'],
    request: { talent: 'Ken Hayashi', client: 'Moonlit Press', lines: 900, media: ['audiobook', 'streaming'], termMonths: 36, startDate: day(20), territory: 'region', exclusive: false, ai: unset },
  },
  {
    ref: 'bank',
    summary: 'Harbor Bank TV spot, 30 seconds (Blue Gate Agency)',
    description: 'Voice-over for a regional TV commercial.',
    grant: true,
    request: { talent: 'Mika Sato', client: 'Blue Gate Agency', lines: 6, media: ['tv', 'ads'], termMonths: 6, startDate: day(-160), territory: 'local', exclusive: true, ai: deny },
  },
  {
    ref: 'app',
    summary: 'Pocket Garden app tutorial narration (Leafline)',
    description: 'Tutorial voice for a gardening app. The client asked for a full buyout including AI.',
    grant: true,
    request: { talent: 'Ken Hayashi', client: 'Leafline', lines: 40, media: ['web', 'internal'], termMonths: 0, startDate: day(-30), territory: 'world', exclusive: false, ai: allow },
  },
  {
    ref: 'podcast',
    summary: 'Night Train podcast intro (Owl Radio)',
    description: 'Opening and closing lines for a weekly podcast and its radio broadcast.',
    grant: true,
    request: { talent: 'Mika Sato', client: 'Owl Radio', lines: 4, media: ['radio', 'streaming'], termMonths: 12, startDate: day(-380), territory: 'region', exclusive: false, ai: { training: 'deny', generation: 'deny', use: 'allow' } },
  },
  {
    // Another client wants Mika Sato for a TV ad while Blue Gate Agency still
    // holds TV and advertising exclusivity for her voice.
    ref: 'seaside',
    summary: 'Seaside Mart winter sale TV ad (Seaside Mart)',
    description: 'Voice-over for a 15-second TV commercial and its online version.',
    grant: false,
    request: { talent: 'Mika Sato', client: 'Seaside Mart', lines: 3, media: ['tv', 'ads'], termMonths: 6, startDate: day(5), territory: 'local', exclusive: false, ai: deny },
  },
  {
    // "Just a little more": an internal video grows, comment by comment, into
    // public, paid, worldwide and AI use, while the number of lines stays 12.
    ref: 'onboarding',
    summary: 'Northwind Foods staff onboarding video narration (Northwind Foods)',
    description: 'Narration for an internal onboarding video shown to new staff in Japan.',
    grant: true,
    comments: [
      'The onboarding video went down really well with the team, thank you! Can we also put it on our YouTube channel?',
      'Marketing would like to boost the YouTube video as a paid ad for the recruiting season.',
      'Our overseas branches would like to use it too, and they asked for an English version. Could that be done with AI dubbing?',
      'Last thing: a few product names will change next year. Could we just fix those lines with an AI voice model instead of booking another session?',
    ],
    request: { talent: 'Aoi Mori', client: 'Northwind Foods', lines: 12, media: ['internal'], termMonths: 12, startDate: day(-20), territory: 'local', exclusive: false, ai: deny },
  },
];

/**
 * Work of the client's other teams that reuses a recording: not voice jobs,
 * only ordinary work items that link to one. The panel finds them through
 * Teamwork Graph ("Where this recording went"), even two links away.
 * They are created in the "other team" space when one is chosen.
 */
const TEAM_WORK = [
  {
    ref: 'mkt-boost',
    summary: 'Spring recruiting campaign: boost the onboarding narration as a paid social ad',
    description:
      'Reuse the narration from the staff onboarding video (voice: Aoi Mori) in a paid social campaign on YouTube and Instagram for the spring recruiting season.',
    linkTo: 'onboarding',
  },
  {
    ref: 'loc-dub',
    summary: 'English and Spanish versions of the recruiting ad with AI dubbing',
    description:
      'Make English and Spanish versions of the recruiting ad for the overseas branches by AI dubbing the Japanese narration.',
    linkTo: 'mkt-boost',
  },
  {
    ref: 'careers-page',
    summary: 'Careers website: embed the onboarding video',
    description: 'Embed the onboarding video, with its narration, on the public careers website.',
    linkTo: 'onboarding',
  },
];

/** Standing AI policies of the sample talents. */
const POLICIES = [
  {
    name: 'Aoi Mori',
    ai: { training: 'deny', generation: 'deny', use: 'ask' },
    note: 'Never trains or clones her voice. Ask her about each other AI use.',
  },
  { name: 'Ken Hayashi', ai: { training: 'ask', generation: 'ask', use: 'ask' }, note: 'Decides per project.' },
  { name: 'Mika Sato', ai: { training: 'deny', generation: 'ask', use: 'ask' }, note: '' },
];

/** Record a sample's terms on its work item, as the administrator. */
async function saveSampleRecord(s, issueId, rateCard, accountId) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/${issueId}?fields=summary,assignee,project`);
  const issue = await res.json();
  const record = buildRecord(issue, cleanRequest(s.request), rateCard, { grant: s.grant, previous: null, accountId });
  await putJob(record);
  await syncJobAndLinked(record);
  if (s.grant) await addNote(record.issueId, receiptLines(record));
}

/** Time spent in one call before handing back to the browser (the limit is 25 s). */
const BUDGET_MS = 12000;

/** Work items already in the project, by summary, so samples are not duplicated. */
async function existingSummaries(projectKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/search/jql`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({ jql: `project = "${projectKey}"`, fields: ['summary'], maxResults: 200 }),
  });
  if (!res.ok) return {};
  const body = await res.json();
  return Object.fromEntries((body.issues || []).map((i) => [i.fields.summary, { id: i.id, key: i.key }]));
}

/** Choose a standard (non sub-task) work type for the project. */
async function pickIssueType(projectKey) {
  const res = await api.asUser().requestJira(route`/rest/api/3/issue/createmeta/${projectKey}/issuetypes`);
  if (!res.ok) throw new Error(`Cannot create work items in ${projectKey} (HTTP ${res.status}).`);
  const body = await res.json();
  const types = (body.issueTypes || body.values || []).filter((t) => !t.subtask);
  // Prefer a plain task over epics and other special types.
  const plain = types.find((t) => t.hierarchyLevel === 0) || types[0];
  if (!plain) throw new Error(`No work type is available in ${projectKey}.`);
  return plain.id;
}

/** Plain text as an Atlassian Document Format document. */
const adf = (text) => ({
  type: 'doc',
  version: 1,
  content: [{ type: 'paragraph', content: [{ type: 'text', text }] }],
});

async function jira(path, body) {
  const res = await api.asUser().requestJira(path, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`Jira rejected the request (HTTP ${res.status}): ${(await res.text()).slice(0, 200)}`);
  return res.status === 204 ? null : res.json().catch(() => null);
}

/**
 * Create the sample jobs in a project.
 * @param {string} projectKey
 * @param {string} accountId the administrator, assigned to every sample job
 * @returns {Promise<{added: string[], done: boolean}>} the keys created in this call, and
 *   whether every sample now exists (if not, call again)
 */
export async function createSamples(projectKey, accountId, teamProjectKey) {
  // A resolver call must finish within 25 seconds, and creating every sample
  // takes longer on a new site. Stop after BUDGET_MS and let the caller run
  // again: samples that already exist are skipped, so it continues where it
  // stopped.
  const started = Date.now();
  const outOfTime = () => Date.now() - started > BUDGET_MS;
  const typeId = await pickIssueType(projectKey);
  const rateCard = await getRateCard();
  const existing = await existingSummaries(projectKey);
  const created = {}; // ref -> issue JSON
  const added = [];

  // Policies first, so the jobs below are checked against them.
  for (const p of POLICIES) await savePolicy(p, accountId);

  for (const s of SAMPLES) {
    if (existing[s.summary]) {
      created[s.ref] = existing[s.summary]; // already there: keep it for links
      // An earlier call may have stopped after creating the work item but
      // before saving its terms: save them now.
      if (!(await getJob(existing[s.summary].id))) {
        if (outOfTime()) return { added, done: false };
        await saveSampleRecord(s, existing[s.summary].id, rateCard, accountId);
      }
      continue;
    }
    if (outOfTime()) return { added, done: false };
    const fields = {
      project: { key: projectKey },
      issuetype: { id: typeId },
      summary: s.summary,
      description: adf(s.description),
    };
    let made;
    try {
      made = await jira(route`/rest/api/3/issue`, { fields: { ...fields, assignee: { accountId } } });
    } catch {
      // Some projects do not allow setting the assignee on create.
      made = await jira(route`/rest/api/3/issue`, { fields });
    }
    created[s.ref] = made;
    added.push(made.key);

    if (s.linkTo && created[s.linkTo]) {
      await jira(route`/rest/api/3/issueLink`, {
        type: { name: 'Relates' },
        inwardIssue: { key: made.key },
        outwardIssue: { key: created[s.linkTo].key },
      });
    }
    for (const c of s.comments || []) {
      await jira(route`/rest/api/3/issue/${made.key}/comment`, { body: adf(c) });
    }

    await saveSampleRecord(s, made.id, rateCard, accountId);
  }

  // The client's other teams reusing the onboarding narration.
  const teamKey = teamProjectKey || projectKey;
  const teamType = teamKey === projectKey ? typeId : await pickIssueType(teamKey);
  const teamExisting = teamKey === projectKey ? existing : await existingSummaries(teamKey);
  for (const w of TEAM_WORK) {
    if (teamExisting[w.summary]) {
      created[w.ref] = teamExisting[w.summary];
      continue;
    }
    if (!created[w.linkTo]) continue;
    if (outOfTime()) return { added, done: false };
    const made = await jira(route`/rest/api/3/issue`, {
      fields: { project: { key: teamKey }, issuetype: { id: teamType }, summary: w.summary, description: adf(w.description) },
    });
    created[w.ref] = made;
    added.push(made.key);
    await jira(route`/rest/api/3/issueLink`, {
      type: { name: 'Relates' },
      inwardIssue: { key: made.key },
      outwardIssue: { key: created[w.linkTo].key },
    });
  }

  // Re-check every job of the sample talents, so jobs saved before a policy
  // existed are checked against it too.
  for (const p of POLICIES) await syncTalent(p.name);

  return { added, done: true };
}
