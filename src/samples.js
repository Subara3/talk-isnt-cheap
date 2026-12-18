/**
 * Sample jobs, so a new site (or a judge trying the app) can see every
 * feature without typing in a dozen jobs first.
 *
 * A Jira administrator picks a project on the Rights ledger page; the app
 * then creates eight work items in it, links the renewals to the original
 * jobs, adds client comments, and records the terms. Everything is ordinary
 * Jira data and can be deleted like any other work item.
 *
 * Work items, links and comments are created as the administrator (asUser),
 * so Jira's own permission checks apply.
 */
import api, { route } from '@forge/api';
import { getRateCard, putJob, buildRecord, cleanRequest } from './store';
import { syncJobAndLinked, addNote, receiptLines } from './sync';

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
];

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
 * @returns {Promise<string[]>} the created work item keys
 */
export async function createSamples(projectKey, accountId) {
  const typeId = await pickIssueType(projectKey);
  const rateCard = await getRateCard();
  const created = {}; // ref -> issue JSON

  for (const s of SAMPLES) {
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

    // Read the work item back (as the administrator) to build the record.
    const res = await api.asUser().requestJira(route`/rest/api/3/issue/${made.id}?fields=summary,assignee,project`);
    const issue = await res.json();
    const record = buildRecord(issue, cleanRequest(s.request), rateCard, { grant: s.grant, previous: null, accountId });
    await putJob(record);
    await syncJobAndLinked(record);
    if (s.grant) await addNote(record.issueId, receiptLines(record));
  }

  return Object.values(created).map((i) => i.key);
}
