# Teamwork Graph queries

Talk Isn't Cheap reads Teamwork Graph from the browser, as the signed-in user, so every result is
already filtered by that user's permissions. It uses curated queries where one fits, and four
persisted Cypher queries, registered for this app, where none does.

## Curated queries

| Query | What the app does with it |
| --- | --- |
| `jiraWorkItemHierarchy` (LINKED, PARENT, CHILD) | Linked jobs and the AI consent recorded on them |
| `jiraWorkItemComments` | Client comments, scanned for uses outside the terms |
| `jiraSpaceWorkItems` | Past jobs in the space, as pricing evidence |
| `atlassianUserAssignedJiraWorkItems` | The assignee's open jobs |
| `atlassianTeamsBySpace` | Teams linked to the spaces that reuse a recording |

## Persisted Cypher queries

### Voice trail: where the recording went

Work items in any space that reach the job through issue links, one or two hops away. Teamwork
Graph rejects bidirectional patterns ("Bidirectional relationships are not supported"), so the
query is a UNION of the inbound and the outbound direction.

```cypher
MATCH (job:JiraWorkItem {ari: $jobAri})<-[:jira_work_item_links_jira_work_item]-(a:JiraWorkItem)
OPTIONAL MATCH (a)<-[:jira_work_item_links_jira_work_item]-(b:JiraWorkItem)
RETURN a, b
UNION
MATCH (job:JiraWorkItem {ari: $jobAri})-[:jira_work_item_links_jira_work_item]->(a:JiraWorkItem)
OPTIONAL MATCH (a)-[:jira_work_item_links_jira_work_item]->(b:JiraWorkItem)
RETURN a, b
```

Parameters: `jobAri` (ARI). Key: `dde77a7e-bc5d-41e8-aea4-20c5ecd50c65`.

### Handlers: who opened or updated the work

Activity relationships, from people to the job and to every work item on its trail. Used after a
licence ends, to ask them to delete their copies.

```cypher
MATCH (u:AtlassianUser)-[:atlassian_user_viewed_jira_work_item|atlassian_user_updated_jira_work_item]->(w:JiraWorkItem)
WHERE w.ari IN $aris
RETURN DISTINCT u, w
```

Parameters: `aris` (JSON list of work item ARIs). Key: `2a74506a-cf88-4731-acac-fdbe11ed58ad`.

### Teams linked to a space

The same relationship as the curated `atlassianTeamsBySpace`. The app falls back to it when the
curated query fails, and asks only for the node ids when the graph cannot load the team objects
(on our test site the teams service answered 403 there, although the team scope was granted).

```cypher
MATCH (t:AtlassianTeam)-[:atlassian_team_links_space_entity]->(s:JiraSpace {ari: $spaceAri})
RETURN t
```

Parameters: `spaceAri` (ARI). Key: `beeb82c1-6951-4fdd-95df-1ed013f0b206`.

### Pages about the work: Confluence briefs and plans

Remote links on the job and on every work item of its trail. This is how the panel shows the
Confluence page where a client's marketing team planned the ad, or the rollout plan for an AI-dubbed
version: pages in another product, found from the Jira job without the agency knowing those pages exist.
Links that point to Confluence (`/wiki/`) are listed first.

```cypher
MATCH (w:JiraWorkItem)-[:jira_work_item_links_jira_work_item_remote_link]->(l:JiraWorkItemRemoteLink)
WHERE w.ari IN $aris
RETURN DISTINCT w, l
```

Parameters: `aris` (JSON list of work item ARIs). Key: `991b7ee7-0da5-44c2-8fec-46e8410e66e2`.

## Registering the queries

Persisted queries belong to the app, so they are registered once by an app contributor and work
on every site where the app is installed. Submitting the same Cypher again returns the existing
key, so registration is safe to repeat. Use [TWG Labs](https://teamwork-graph.atlassian.com/query-builder)
or `POST https://<site>.atlassian.net/gateway/api/twg/cypher-queries` with
`{ appId, name, cypher, paramsSchema }`. The keys are in `src/frontend/main-ui-kit/lib/twg.js`.

## Scopes

`read:graph:issue:jira`, `read:graph:issue-comment:jira`, `read:graph:issue-status:jira`,
`read:graph:project:jira`, `read:graph:user:atlassian`, `read:graph:team:atlassian`,
`read:graph:issue-remote-link:jira`.
