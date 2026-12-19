// Unit tests for src/frontend/main-ui-kit/lib/jira-fallback.js, run against a fake Jira.
// The module imports @forge/bridge, which only works inside Atlassian, so it is mocked.
import test, { mock } from 'node:test';
import assert from 'node:assert/strict';

mock.module('@forge/bridge', {
  namedExports: { requestJira: async () => ({ ok: false, status: 500 }), requestTeamworkGraph: async () => ({}) },
});
const { jiraTrail, jiraComments, jiraHandlers, jiraSpaceItems, setRequestForTests } = await import(
  '../src/frontend/main-ui-kit/lib/jira-fallback.js'
);

const CLOUD = 'cloud-1';
const SITE = 'https://example.atlassian.net';
const doc = (text) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text }] }] });

// Job 1 (VA-1) links to 2 (NWM-1); 2 links to 3 (NWM-2) and back to 1; 4 (NWM-3) links to 1.
const ISSUES = {
  1: { key: 'VA-1', links: [2, 4] },
  2: { key: 'NWM-1', links: [1, 3], summary: 'Boost the video as a paid ad', status: 'Open' },
  3: { key: 'NWM-2', links: [2], summary: 'AI dubbing for overseas branches', status: 'Open' },
  4: { key: 'NWM-3', links: [1], summary: 'Careers page', status: 'Done', resolved: '2026-12-01T00:00:00.000Z' },
};
const linkObj = (id) => ({ outwardIssue: { id: String(id), key: ISSUES[id].key } });
const searchIssue = (id) => ({
  id: String(id),
  key: ISSUES[id].key,
  fields: {
    summary: ISSUES[id].summary,
    description: doc(ISSUES[id].summary || ''),
    status: { name: ISSUES[id].status },
    resolutiondate: ISSUES[id].resolved || null,
    issuelinks: ISSUES[id].links.map(linkObj),
  },
});

function fakeJira(path, init) {
  const json = (body) => ({ ok: true, status: 200, json: async () => body });
  let m;
  if ((m = path.match(/^\/rest\/api\/3\/issue\/(\d+)\?fields=issuelinks$/))) {
    return json({ fields: { issuelinks: ISSUES[m[1]].links.map(linkObj) } });
  }
  if (path === '/rest/api/3/search/jql') {
    const { jql } = JSON.parse(init.body);
    if ((m = jql.match(/^id in \(([\d,]+)\)$/))) return json({ issues: m[1].split(',').map(searchIssue) });
    if (/^project = 10001 /.test(jql)) return json({ issues: [searchIssue(2), searchIssue(3)] });
  }
  if ((m = path.match(/^\/rest\/api\/3\/issue\/(\d+)\/comment/))) {
    return json({ comments: [{ id: '77', body: doc('Can we also run it as a TV spot?'), created: '2026-12-02T00:00:00.000Z' }] });
  }
  if ((m = path.match(/^\/rest\/api\/3\/issue\/(\d+)\?fields=reporter,comment$/))) {
    return json({
      fields: {
        reporter: { accountId: 'agent-1', displayName: 'Agent' },
        comment: { comments: [{ author: { accountId: 'mkt-1', displayName: 'Marketing' } }, { author: { accountId: 'app-1', accountType: 'app' } }] },
      },
    });
  }
  if ((m = path.match(/^\/rest\/api\/3\/issue\/(\d+)\/changelog/))) {
    return json({ values: m[1] === '3' ? [{ author: { accountId: 'loc-1', displayName: 'Localisation' } }] : [] });
  }
  return { ok: false, status: 404, json: async () => ({}) };
}

test('trail: direct links and work one link further, without the job itself', async () => {
  setRequestForTests(fakeJira);
  const trail = await jiraTrail(CLOUD, '1', SITE);
  assert.deepEqual(
    trail.map((t) => [t.node.key, t.hops, t.via?.key || null]),
    [
      ['NWM-1', 1, null],
      ['NWM-3', 1, null],
      ['NWM-2', 2, 'NWM-1'],
    ]
  );
  const dub = trail.find((t) => t.node.key === 'NWM-2').node;
  assert.equal(dub.webUrl, `${SITE}/browse/NWM-2`);
  assert.equal(dub.id, `ari:cloud:jira:${CLOUD}:issue/3`);
  assert.match(dub.description, /AI dubbing/);
  assert.equal(trail.find((t) => t.node.key === 'NWM-3').node.resolvedAt, '2026-12-01T00:00:00.000Z');
});

test('trail: a job with no links has an empty trail', async () => {
  setRequestForTests((path, init) =>
    path.includes('?fields=issuelinks') ? { ok: true, json: async () => ({ fields: { issuelinks: [] } }) } : fakeJira(path, init)
  );
  assert.deepEqual(await jiraTrail(CLOUD, '9', SITE), []);
});

test('comments: plain text and a link to each comment', async () => {
  setRequestForTests(fakeJira);
  const [c] = await jiraComments('1', SITE, 'VA-1');
  assert.equal(c.content, 'Can we also run it as a TV spot?');
  assert.equal(c.webUrl, `${SITE}/browse/VA-1?focusedCommentId=77`);
});

test('handlers: reporters, commenters and editors, without apps', async () => {
  setRequestForTests(fakeJira);
  const people = await jiraHandlers([
    { id: '1', key: 'VA-1' },
    { id: '3', key: 'NWM-2' },
  ]);
  const byId = Object.fromEntries(people.map((p) => [p.accountId, p.keys.sort()]));
  assert.deepEqual(byId, { 'agent-1': ['NWM-2', 'VA-1'], 'mkt-1': ['NWM-2', 'VA-1'], 'loc-1': ['NWM-2'] });
});

test('space items: same node shape as the graph', async () => {
  setRequestForTests(fakeJira);
  const items = await jiraSpaceItems(CLOUD, SITE, '10001');
  assert.deepEqual(items.map((n) => [n.key, n.issueId, n.status.name]), [
    ['NWM-1', '2', 'Open'],
    ['NWM-2', '3', 'Open'],
  ]);
});

test('errors from Jira are thrown, so the panel can report them', async () => {
  setRequestForTests(async () => ({ ok: false, status: 403, json: async () => ({}) }));
  await assert.rejects(() => jiraComments('1', SITE, 'VA-1'), /HTTP 403/);
});

test('jiraRemoteLinks reads the links of every work item and keeps the key', async () => {
  const { jiraRemoteLinks } = await import('../src/frontend/main-ui-kit/lib/jira-fallback.js');
  const LINKS = {
    1: [{ object: { title: 'Narration script', url: 'https://example.atlassian.net/wiki/spaces/VA/pages/1' } }],
    2: [{ object: { title: 'Campaign brief', url: 'https://example.atlassian.net/wiki/spaces/MK/pages/2' } }],
  };
  setRequestForTests(async (path) => {
    const m = /\/issue\/(\d+)\/remotelink$/.exec(path);
    if (!m) return { ok: false, status: 404 };
    return { ok: true, json: async () => LINKS[m[1]] || [] };
  });
  const links = await jiraRemoteLinks([{ id: 1, key: 'VA-1' }, { id: 2, key: 'NWM-1' }, { id: 3, key: 'NWM-2' }]);
  setRequestForTests(null);
  assert.deepEqual(links, [
    { key: 'VA-1', title: 'Narration script', url: 'https://example.atlassian.net/wiki/spaces/VA/pages/1' },
    { key: 'NWM-1', title: 'Campaign brief', url: 'https://example.atlassian.net/wiki/spaces/MK/pages/2' },
  ]);
});

test('groupDocuments merges links to the same page and puts Confluence pages first', async () => {
  const { groupDocuments } = await import('../src/frontend/main-ui-kit/lib/twg.js');
  const docs = groupDocuments([
    { key: 'NWM-2', title: 'Agency site', url: 'https://agency.example/rates' },
    { key: 'NWM-2', title: 'Page', url: 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=2' },
    { key: 'NWM-1', title: 'Campaign brief', url: 'https://example.atlassian.net/wiki/spaces/MK/pages/2' },
    { key: 'NWM-2', title: 'Campaign brief', url: 'https://example.atlassian.net/wiki/spaces/MK/pages/2' },
    { key: 'NWM-3', title: 'No url', url: '' },
    { key: 'NWM-1', title: 'Page', url: 'https://example.atlassian.net/wiki/pages/viewpage.action?pageId=2' },
  ]);
  assert.deepEqual(docs, [
    { title: 'Campaign brief', url: 'https://example.atlassian.net/wiki/spaces/MK/pages/2', confluence: true, keys: ['NWM-2', 'NWM-1'] },
    { title: 'Agency site', url: 'https://agency.example/rates', confluence: false, keys: ['NWM-2'] },
  ]);
});
