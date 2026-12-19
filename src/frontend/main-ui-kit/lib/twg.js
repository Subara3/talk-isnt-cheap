/**
 * twg.js — Teamwork Graph queries used by the issue panel.
 *
 * All queries are Teamwork Graph *curated queries* (no Cypher needed) and run
 * from the browser through @forge/bridge, so they always execute as the
 * current user and only return what that user may already see.
 *
 * What we ask the graph, and why:
 *   - jiraWorkItemHierarchy          : jobs linked to this one (renewals,
 *                                      re-use requests, earlier sessions). Their
 *                                      recorded AI consent must be respected.
 *   - jiraWorkItemComments           : what the client wrote on the job, scanned
 *                                      for uses that are not licensed.
 *   - jiraSpaceWorkItems             : other jobs in the same space, used as
 *                                      pricing evidence from the agency's history.
 *   - atlassianUserAssignedJiraWorkItems : how many open jobs the talent has.
 */
import { requestTeamworkGraph, requestJira } from '@forge/bridge';

/** ARI helpers. See https://developer.atlassian.com/platform/teamwork-graph/understanding-aris/ */
export const issueAri = (cloudId, issueId) => `ari:cloud:jira:${cloudId}:issue/${issueId}`;
export const projectAri = (cloudId, projectId) => `ari:cloud:jira:${cloudId}:project/${projectId}`;
export const userAri = (accountId) => `ari:cloud:identity::user/${accountId}`;

/** Fields we read from every Jira work item node. */
const WORK_ITEM_FIELDS = `
  ... on JiraWorkItem {
    id
    issueId
    key
    summary
    webUrl
    resolvedAt
    status { name }
  }`;

/**
 * Run one GraphQL request and return the connection's nodes.
 * Throws with the first GraphQL error message so the UI can show it.
 */
async function nodesOf(query, variables, field) {
  const { data, errors } = await requestTeamworkGraph(query, variables);
  if (errors && errors.length) throw new Error(errors[0].message || 'Teamwork Graph error');
  const conn = data?.[field];
  return {
    nodes: (conn?.edges || []).map((e) => e.node).filter(Boolean),
    pageInfo: conn?.pageInfo || {},
  };
}

/** Work items linked to, parent of, or children of this job. */
export async function linkedWorkItems(cloudId, issueId) {
  const query = `
    query talkIsntCheap_linked($id: ID!) {
      jiraWorkItemHierarchy(id: $id, kinds: [LINKED, PARENT, CHILD], first: 25) {
        edges { node { ${WORK_ITEM_FIELDS} } }
      }
    }`;
  const { nodes } = await nodesOf(query, { id: issueAri(cloudId, issueId) }, 'jiraWorkItemHierarchy');
  return nodes;
}

/** Comments on this job from the last year. */
export async function jobComments(cloudId, issueId) {
  const query = `
    query talkIsntCheap_comments($id: ID!) {
      jiraWorkItemComments(id: $id, since: "P365D", first: 25) {
        edges { node { ... on JiraWorkItemComment { id content createdAt webUrl deleted } } }
      }
    }`;
  const { nodes } = await nodesOf(query, { id: issueAri(cloudId, issueId) }, 'jiraWorkItemComments');
  return nodes.filter((c) => !c.deleted);
}

/** Up to 100 recent work items in the job's space (4 pages of 25). */
export async function spaceWorkItems(cloudId, projectId) {
  const query = `
    query talkIsntCheap_space($spaceAri: ID!, $after: String) {
      jiraSpaceWorkItems(spaceAri: $spaceAri, first: 25, after: $after) {
        edges { node { ${WORK_ITEM_FIELDS} } }
        pageInfo { hasNextPage endCursor }
      }
    }`;
  const all = [];
  let after = null;
  for (let page = 0; page < 4; page += 1) {
    const { nodes, pageInfo } = await nodesOf(
      query,
      { spaceAri: projectAri(cloudId, projectId), after },
      'jiraSpaceWorkItems'
    );
    all.push(...nodes);
    if (!pageInfo.hasNextPage) break;
    after = pageInfo.endCursor;
  }
  return all;
}

/** Work items assigned to the talent (the job's assignee). */
export async function talentWorkItems(accountId) {
  const query = `
    query talkIsntCheap_talent($userId: ID!) {
      atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25) {
        edges { node { ${WORK_ITEM_FIELDS} } }
      }
    }`;
  const { nodes } = await nodesOf(query, { userId: userAri(accountId) }, 'atlassianUserAssignedJiraWorkItems');
  return nodes;
}

/**
 * Turn a Jira numeric id out of a work item node. `issueId` is documented,
 * but we fall back to the ARI so the app keeps working if it is missing.
 */
export function numericIssueId(node) {
  if (node?.issueId) return String(node.issueId);
  const m = /issue\/(\d+)$/.exec(node?.id || '');
  return m ? m[1] : null;
}

/**
 * Jira issue links in both directions.
 *
 * In our tests the Teamwork Graph LINKED relationship is directional: a job
 * sees the work items it links to, but not the ones that link to it. Jira's
 * own issue links list both directions, so we merge them with the graph
 * result to make sure a renewal sees the original job and vice versa.
 * Returned nodes use the same shape as the Teamwork Graph nodes.
 */
export async function jiraIssueLinks(cloudId, issueId, siteUrl) {
  const res = await requestJira(`/rest/api/3/issue/${issueId}?fields=issuelinks`);
  if (!res.ok) throw new Error(`Jira issue links: HTTP ${res.status}`);
  const body = await res.json();
  return (body.fields?.issuelinks || [])
    .map((l) => l.inwardIssue || l.outwardIssue)
    .filter(Boolean)
    .map((i) => ({
      id: issueAri(cloudId, i.id),
      issueId: String(i.id),
      key: i.key,
      summary: i.fields?.summary,
      webUrl: `${siteUrl || ''}/browse/${i.key}`,
    }));
}

/** Merge work item node lists, keeping the first occurrence of each issue. */
export function mergeNodes(...lists) {
  const seen = new Set();
  const out = [];
  for (const n of lists.flat()) {
    const id = numericIssueId(n);
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push(n);
  }
  return out;
}

// ---------------------------------------------------------------------------
// Persisted Cypher queries: where the recording went
// ---------------------------------------------------------------------------

/**
 * Keys of the Cypher queries registered for this app with Teamwork Graph
 * (see docs/teamwork-graph-queries.md for the Cypher text). A persisted query
 * is used where no curated query covers the traversal:
 *
 *   trail    - work items that reach this job through issue links, up to two
 *              hops, in every space. Teamwork Graph does not accept
 *              bidirectional patterns, so the query is a UNION of the inbound
 *              and the outbound direction.
 *   handlers - people who viewed or updated a set of work items (activity
 *              relationships), to ask them to delete copies after a licence ends.
 *   remoteLinks - pages linked from the job and from every work item on its
 *              trail (Confluence pages and web links), so the panel can show
 *              the briefs and plans that reuse the recording.
 */
export const QUERY_KEYS = {
  trail: 'dde77a7e-bc5d-41e8-aea4-20c5ecd50c65',
  handlers: '2a74506a-cf88-4731-acac-fdbe11ed58ad',
  spaceTeams: 'beeb82c1-6951-4fdd-95df-1ed013f0b206',
  remoteLinks: '991b7ee7-0da5-44c2-8fec-46e8410e66e2',
};

const CYPHER_NODE = `
  ... on CypherQueryResultNode {
    id
    data {
      __typename
      ... on JiraWorkItem { id issueId key summary description webUrl resolvedAt status { name } }
      ... on AtlassianUser { accountId name }
      ... on AtlassianTeam { id displayName profileUrl }
      ... on JiraWorkItemRemoteLink { id title webUrl relationship }
    }
  }`;

/** Run a persisted query and return its rows as { column: data }. */
async function customRows(queryKey, queryParams) {
  const query = `
    query talkIsntCheap_custom($queryKey: String!, $queryParams: CypherRequestParams) {
      customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
        edges { node { columns { key value { __typename ${CYPHER_NODE} ... on CypherQueryResultStringObject { value } } } } }
      }
    }`;
  const { data, errors } = await requestTeamworkGraph(query, { queryKey, queryParams });
  if (errors && errors.length) throw new Error(errors[0].message || 'Teamwork Graph error');
  return (data?.customQuery?.edges || []).map((e) =>
    Object.fromEntries((e.node?.columns || []).map((c) => [c.key, c.value?.data ?? c.value?.value ?? null]))
  );
}

/** Run a persisted query and return the ids (ARIs) of one node column, without loading the objects. */
async function customNodeIds(queryKey, queryParams, column) {
  const query = `
    query talkIsntCheap_customIds($queryKey: String!, $queryParams: CypherRequestParams) {
      customQuery(queryKey: $queryKey, queryParams: $queryParams, first: 25) {
        edges { node { columns { key value { __typename ... on CypherQueryResultNode { id } } } } }
      }
    }`;
  const { data, errors } = await requestTeamworkGraph(query, { queryKey, queryParams });
  if (errors && errors.length) throw new Error(errors[0].message || 'Teamwork Graph error');
  return (data?.customQuery?.edges || [])
    .flatMap((e) => e.node?.columns || [])
    .filter((c) => c.key === column && c.value?.id)
    .map((c) => c.value.id);
}

/**
 * Work items that use this recording, in any space the user can see:
 * linked to the job directly (hops 1) or through one other work item (hops 2).
 * Returns [{ node, via, hops }], nearest first, without the job itself.
 */
export async function voiceTrail(cloudId, issueId) {
  const rows = await customRows(QUERY_KEYS.trail, { jobAri: issueAri(cloudId, issueId) });
  const out = new Map();
  const add = (node, via, hops) => {
    const id = numericIssueId(node);
    if (!id || id === String(issueId)) return;
    const seen = out.get(id);
    if (!seen || seen.hops > hops) out.set(id, { node, via, hops });
  };
  for (const r of rows) {
    if (r.a) add(r.a, null, 1);
    if (r.a && r.b) add(r.b, r.a, 2);
  }
  return [...out.values()].sort((x, y) => x.hops - y.hops || String(x.node.key).localeCompare(String(y.node.key)));
}

/**
 * People who viewed or updated any of the given work items.
 * Returns [{ accountId, name, keys: [work item keys] }].
 */
export async function handlersOf(cloudId, issueIds) {
  const aris = [...new Set(issueIds.map(String))].map((id) => issueAri(cloudId, id));
  if (!aris.length) return [];
  const rows = await customRows(QUERY_KEYS.handlers, { aris });
  const people = new Map();
  for (const r of rows) {
    if (!r.u?.accountId) continue;
    const p = people.get(r.u.accountId) || { accountId: r.u.accountId, name: r.u.name, keys: [] };
    if (r.w?.key && !p.keys.includes(r.w.key)) p.keys.push(r.w.key);
    people.set(r.u.accountId, p);
  }
  return [...people.values()];
}

/**
 * Pages linked from the given work items: Confluence pages and web links.
 * Returns [{ title, url, confluence, keys: [work item keys] }], Confluence first.
 */
export async function documentsOf(cloudId, issueIds) {
  const aris = [...new Set(issueIds.map(String))].map((id) => issueAri(cloudId, id));
  if (!aris.length) return [];
  const rows = await customRows(QUERY_KEYS.remoteLinks, { aris });
  return groupDocuments(rows.map((r) => ({ key: r.w?.key, title: r.l?.title, url: r.l?.webUrl })));
}

/**
 * Group links by page and keep the work item keys each one is linked from.
 * A Confluence page that mentions a work item gets a "mentioned in" link from
 * Confluence itself, often next to a link someone added by hand, with a
 * different URL for the same page. Both are merged by the page id, keeping
 * the more descriptive title (the graph names mention links just "Page").
 */
export function groupDocuments(links) {
  const docs = new Map();
  for (const l of links) {
    if (!l.url) continue;
    const id = confluencePageId(l.url);
    const key = id ? `confluence:${id}` : l.url;
    const d = docs.get(key) || { title: '', url: l.url, confluence: Boolean(id) || isConfluenceUrl(l.url), keys: [] };
    if (betterTitle(l.title, d.title)) {
      d.title = l.title;
      d.url = l.url;
    }
    if (l.key && !d.keys.includes(l.key)) d.keys.push(l.key);
    docs.set(key, d);
  }
  return [...docs.values()]
    .map((d) => ({ ...d, title: d.title || d.url }))
    .sort((a, b) => Number(b.confluence) - Number(a.confluence) || a.title.localeCompare(b.title));
}

const GENERIC_TITLES = new Set(['', 'page', 'confluence page']);
const betterTitle = (candidate, current) =>
  Boolean(candidate) &&
  (!current || (GENERIC_TITLES.has(String(current).toLowerCase()) && !GENERIC_TITLES.has(String(candidate).toLowerCase())));

/** The Confluence page id in a page URL (/wiki/spaces/X/pages/123/... or viewpage.action?pageId=123). */
export function confluencePageId(url) {
  const s = String(url || '');
  if (!/\/wiki\//.test(s)) return null;
  const m = /\/pages\/(\d+)/.exec(s) || /[?&]pageId=(\d+)/.exec(s);
  return m ? m[1] : null;
}

export const isConfluenceUrl = (url) => /\/wiki\//.test(String(url || ''));

/**
 * Atlassian teams linked to a Jira space. Tries the curated query first and
 * falls back to our persisted query over the same relationship
 * (atlassian_team_links_space_entity) when the curated one fails.
 */
export async function teamsOfSpace(cloudId, projectId) {
  try {
    return await curatedTeamsOfSpace(cloudId, projectId);
  } catch {
    try {
      const rows = await customRows(QUERY_KEYS.spaceTeams, { spaceAri: projectAri(cloudId, projectId) });
      return rows.map((r) => r.t).filter(Boolean);
    } catch {
      // Last resort: ask for the node ids only, so the graph does not need
      // to load the team objects. The panel links to each team's profile.
      const ids = await customNodeIds(QUERY_KEYS.spaceTeams, { spaceAri: projectAri(cloudId, projectId) }, 't');
      return ids.map((ari) => ({ id: ari, displayName: null, teamId: String(ari).split('/').pop() }));
    }
  }
}

async function curatedTeamsOfSpace(cloudId, projectId) {
  const query = `
    query talkIsntCheap_teams($spaceAri: ID!) {
      atlassianTeamsBySpace(spaceAri: $spaceAri, first: 25) {
        edges { node { ... on AtlassianTeam { id displayName profileUrl } } }
      }
    }`;
  const { nodes } = await nodesOf(query, { spaceAri: projectAri(cloudId, projectId) }, 'atlassianTeamsBySpace');
  return nodes;
}

/** The space (project) key of a work item key, e.g. "MKT" for "MKT-12". */
export const spaceKeyOf = (key) => String(key || '').replace(/-\d+$/, '');
