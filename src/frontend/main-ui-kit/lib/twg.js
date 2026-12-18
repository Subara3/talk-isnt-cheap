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
