/**
 * jira-fallback.js — the same facts as twg.js, read from the Jira REST API.
 *
 * Used only when a Teamwork Graph query fails on a site, so the panel still
 * shows comments, the voice trail, people and pricing evidence instead of an
 * error. Every call runs as the current user through @forge/bridge.
 * Returned nodes use the same shape as the Teamwork Graph nodes.
 */
import { requestJira } from '@forge/bridge';

const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;

// The request function; tests replace it with a fake Jira.
let request = requestJira;
export function setRequestForTests(fn) {
  request = fn || requestJira;
}

async function getJson(path, init) {
  const res = await request(path, init);
  if (!res.ok) throw new Error(`Jira: HTTP ${res.status}`);
  return res.json();
}

async function search(jql, fields, maxResults = 100) {
  const body = await getJson('/rest/api/3/search/jql', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jql, fields, maxResults }),
  });
  return body.issues || [];
}

/** A Jira search result as a work item node. */
export function toNode(cloudId, siteUrl, issue) {
  const f = issue.fields || {};
  return {
    id: issueAri(cloudId, issue.id),
    issueId: String(issue.id),
    key: issue.key,
    summary: f.summary,
    description: f.description ? JSON.stringify(f.description) : '',
    webUrl: `${siteUrl || ''}/browse/${issue.key}`,
    resolvedAt: f.resolutiondate || null,
    status: f.status ? { name: f.status.name } : null,
  };
}

/** Text of an Atlassian Document Format body. */
function adfText(doc) {
  const out = [];
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (typeof n.text === 'string') out.push(n.text);
    (n.content || []).forEach(walk);
  };
  walk(doc);
  return out.join(' ');
}

/** Comments on the job (same shape as jobComments). */
export async function jiraComments(issueId, siteUrl, issueKey) {
  const body = await getJson(`/rest/api/3/issue/${issueId}/comment?maxResults=50&orderBy=-created`);
  return (body.comments || []).map((c) => ({
    id: c.id,
    content: adfText(c.body),
    createdAt: c.created,
    webUrl: `${siteUrl || ''}/browse/${issueKey}?focusedCommentId=${c.id}`,
  }));
}

const linkedOf = (issue) =>
  (issue.fields?.issuelinks || []).map((l) => l.inwardIssue || l.outwardIssue).filter(Boolean);

const quoted = (ids) => ids.map((id) => String(id).replace(/\D/g, '')).filter(Boolean).join(',');

/** Work items linked to the job, directly or through one other work item (same shape as voiceTrail). */
export async function jiraTrail(cloudId, issueId, siteUrl) {
  const FIELDS = ['summary', 'description', 'status', 'resolutiondate', 'issuelinks'];
  const job = await getJson(`/rest/api/3/issue/${issueId}?fields=issuelinks`);
  const firstIds = linkedOf(job).map((i) => i.id);
  if (!firstIds.length) return [];
  const first = await search(`id in (${quoted(firstIds)})`, FIELDS, 50);
  const out = new Map();
  const add = (issue, via, hops) => {
    if (String(issue.id) === String(issueId) || out.has(String(issue.id))) return;
    out.set(String(issue.id), { node: toNode(cloudId, siteUrl, issue), via, hops });
  };
  first.forEach((i) => add(i, null, 1));
  const secondIds = [];
  const viaOf = {};
  for (const i of first) {
    for (const n of linkedOf(i)) {
      if (String(n.id) === String(issueId) || out.has(String(n.id))) continue;
      secondIds.push(n.id);
      viaOf[n.id] = viaOf[n.id] || out.get(String(i.id)).node;
    }
  }
  if (secondIds.length) {
    const second = await search(`id in (${quoted([...new Set(secondIds)])})`, FIELDS, 50);
    second.forEach((i) => add(i, viaOf[i.id], 2));
  }
  return [...out.values()].sort((x, y) => x.hops - y.hops || String(x.node.key).localeCompare(String(y.node.key)));
}

/** People who created, commented on or changed the given work items (same shape as handlersOf). */
export async function jiraHandlers(issues) {
  const people = new Map();
  const note = (user, key) => {
    if (!user?.accountId || user.accountType === 'app') return;
    const p = people.get(user.accountId) || { accountId: user.accountId, name: user.displayName, keys: [] };
    if (key && !p.keys.includes(key)) p.keys.push(key);
    people.set(user.accountId, p);
  };
  await Promise.all(
    issues.slice(0, 10).map(async ({ id, key }) => {
      const [issue, changes] = await Promise.all([
        getJson(`/rest/api/3/issue/${id}?fields=reporter,comment`),
        getJson(`/rest/api/3/issue/${id}/changelog?maxResults=50`).catch(() => ({ values: [] })),
      ]);
      note(issue.fields?.reporter, key);
      (issue.fields?.comment?.comments || []).forEach((c) => note(c.author, key));
      (changes.values || []).forEach((h) => note(h.author, key));
    })
  );
  return [...people.values()];
}

/** Pages linked from the given work items (same raw shape as documentsOf, before grouping). */
export async function jiraRemoteLinks(issues) {
  const lists = await Promise.all(
    issues.slice(0, 10).map(async ({ id, key }) => {
      const links = await getJson(`/rest/api/3/issue/${id}/remotelink`).catch(() => []);
      return (links || []).map((l) => ({ key, title: l.object?.title, url: l.object?.url }));
    })
  );
  return lists.flat();
}

/** Recent work items in the job's space (same shape as spaceWorkItems). */
export async function jiraSpaceItems(cloudId, siteUrl, projectId) {
  const issues = await search(
    `project = ${String(projectId).replace(/\D/g, '')} ORDER BY created DESC`,
    ['summary', 'status', 'resolutiondate'],
    100
  );
  return issues.map((i) => toNode(cloudId, siteUrl, i));
}
