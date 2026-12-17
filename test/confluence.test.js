/**
 * Unit tests for src/confluence.js — getPage (Confluence REST v2) and
 * getIssue, with a fake @forge/api client. Run with node --test.
 *
 * The v2-shape test is the regression test for the round-6 410: the v1
 * `/wiki/rest/api/content/{id}` endpoint was removed by Atlassian
 * ("This deprecated endpoint has been removed"), so getPage must call
 * `/wiki/api/v2/pages/{id}?body-format=storage` and parse the v2 response
 * (numeric id, version.number, version.createdAt, body.storage.value).
 * The exact-path assertion below is the regression test for the
 * round-7 404: the request path is pinned character-for-character so
 * a wrong path or body-format can never pass tests again (round 6's
 * `body-format=view` passed mocked tests and 404'd live — the mocks
 * never checked what was actually requested).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { getPage, getIssue, pageIdFromUrl } = require('../src/confluence');
const { toCurrentRecord } = require('../src/sync');

// The real test page, as the Confluence v2 API returns it with
// body-format=storage: decision line + Note line in one H1 block,
// storage XHTML in body.storage.value. (Live page Note is Q3 as of
// the v4.0.0 verification; decision line unchanged.)
const V2_PAGE = {
  id: 8552449,
  status: 'current',
  title: 'Decision: use SAML, not OAuth',
  spaceId: '12345',
  createdAt: '2026-12-01T09:00:00.000Z',
  version: {
    number: 3,
    createdAt: '2026-12-01T10:00:00.000Z',
    message: '',
    minorEdit: false,
    authorId: 'x',
  },
  body: {
    storage: {
      value: '<h1>Decision<br/>Decision: use SAML, not OAuth<br/>Note: rollout planned for Q3.</h1>',
      representation: 'storage',
    },
  },
};

function fakeClient({ issue, links, page, pageStatus = 200, pageBody = '', confluenceHandler, asUserHandler } = {}) {
  const seen = [];
  // `route` from @forge/api returns a ReadonlyRoute object whose path
  // lives in `.value_` (String() gives "[object Object]").
  const pathOf = (url) => (url && typeof url === 'object' && 'value_' in url ? url.value_ : String(url));
  const okRes = (json) => ({
    ok: true,
    status: 200,
    json: async () => json,
    text: async () => JSON.stringify(json),
  });
  const errRes = (status, body) => ({
    ok: false,
    status,
    json: async () => ({}),
    text: async () => body,
  });
  const client = {
    seen,
    okRes,
    errRes,
    asApp: () => ({
      requestJira: async (url) => {
        seen.push(pathOf(url));
        if (pathOf(url).includes('/remotelink')) return okRes(links || []);
        return okRes(issue);
      },
      requestConfluence: async (url) => {
        seen.push(pathOf(url));
        if (confluenceHandler) return confluenceHandler(pathOf(url), { okRes, errRes });
        if (pageStatus !== 200) return errRes(pageStatus, pageBody);
        return okRes(page);
      },
    }),
  };
  if (asUserHandler) {
    client.asUser = () => ({
      requestConfluence: async (url) => {
        seen.push(`asUser:${pathOf(url)}`);
        return asUserHandler(pathOf(url), { okRes, errRes });
      },
    });
  }
  return client;
}

test('getPage calls the v2 endpoint and parses the v2 response shape', async () => {
  const client = fakeClient({ page: V2_PAGE });
  const page = await getPage('8552449', client);
  assert.equal(page.id, 8552449);
  assert.equal(page.title, 'Decision: use SAML, not OAuth');
  assert.equal(page.version, 3);
  assert.equal(page.updatedAt, '2026-12-01T10:00:00.000Z');
  assert.match(page.body, /Decision: use SAML, not OAuth/);
  // Exact request path, character for character — the round-7 404
  // came from a request the mocked tests never pinned down
  // (`body-format=view` passed them and 404'd live).
  assert.deepEqual(client.seen, ['/wiki/api/v2/pages/8552449?body-format=storage']);
  assert.ok(
    !client.seen.some((u) => u.includes('/rest/api/content/')),
    'must not call the removed v1 content endpoint'
  );
});

test('getPage falls back to body.view.value when storage is absent', async () => {
  const viewOnly = {
    id: 8552449,
    title: 'Decision: use SAML, not OAuth',
    version: { number: 2, createdAt: '2026-12-01T09:00:00.000Z' },
    body: {
      view: {
        value: '<h1>Decision<br/>Decision: use SAML, not OAuth<br/>Note: rollout planned for Q1.</h1>',
        representation: 'view',
      },
    },
  };
  const client = fakeClient({ page: viewOnly });
  const page = await getPage('8552449', client);
  assert.match(page.body, /Decision: use SAML, not OAuth/);
  assert.deepEqual(client.seen, ['/wiki/api/v2/pages/8552449?body-format=storage']);
});

test('getPage result feeds toCurrentRecord and extracts the decision line', async () => {
  const client = fakeClient({ page: V2_PAGE });
  const page = await getPage(8552449, client);
  const record = toCurrentRecord(page, '2026-12-02T08:00:00.000Z');
  assert.equal(record.pageId, '8552449');
  assert.equal(record.pageVersion, 3);
  assert.deepEqual(record.decisionLines, ['Decision: use SAML, not OAuth']);
  assert.equal(record.fallback, false);
});

test('getPage throws with status + upstream detail on a 410 Gone', async () => {
  const client = fakeClient({
    pageStatus: 410,
    pageBody:
      '{"statusCode":410,"message":"com.atlassian.confluence.api.service.exceptions.pagesmodes.GoneException: This deprecated endpoint has been removed."}',
  });
  await assert.rejects(getPage('8552449', client), /Confluence page fetch failed: 410/);
  await assert.rejects(getPage('8552449', client), /deprecated endpoint has been removed/);
});

test('getPage falls back to the v2 list endpoint when by-id 404s', async () => {
  const client = fakeClient({
    confluenceHandler: (path, { okRes, errRes }) => {
      if (path.startsWith('/wiki/api/v2/pages/8552449')) return errRes(404, '{"code":"NOT_FOUND"}');
      if (path.startsWith('/wiki/api/v2/pages?id=')) return okRes({ results: [V2_PAGE] });
      return errRes(500, 'unexpected path');
    },
  });
  const page = await getPage('8552449', client);
  assert.equal(page.id, 8552449);
  assert.equal(page.version, 3);
  assert.match(page.body, /Decision: use SAML, not OAuth/);
  assert.deepEqual(client.seen, [
    '/wiki/api/v2/pages/8552449?body-format=storage',
    '/wiki/api/v2/pages?id=8552449&body-format=storage',
  ]);
});

test('getPage falls back to v1 CQL search when both v2 routes 404', async () => {
  const client = fakeClient({
    confluenceHandler: (path, { okRes, errRes }) => {
      if (path.startsWith('/wiki/rest/api/search')) {
        return okRes({
          results: [
            {
              content: {
                id: '8552449',
                title: 'Decision: use SAML, not OAuth',
                version: { number: 3, when: '2026-12-01T10:00:00.000Z' },
                body: {
                  storage: {
                    value: '<h1>Decision<br/>Decision: use SAML, not OAuth<br/>Note: rollout planned for Q3.</h1>',
                  },
                },
              },
            },
          ],
        });
      }
      return errRes(404, '{"code":"NOT_FOUND"}');
    },
  });
  const page = await getPage('8552449', client);
  assert.equal(String(page.id), '8552449');
  assert.equal(page.version, 3);
  assert.equal(page.updatedAt, '2026-12-01T10:00:00.000Z');
  assert.match(page.body, /Decision: use SAML, not OAuth/);
  assert.equal(client.seen.length, 3);
  assert.match(client.seen[2], /^\/wiki\/rest\/api\/search\?cql=id%3D8552449&expand=/);
});

test('getPage falls back to asUser when every asApp route fails', async () => {
  const client = fakeClient({
    confluenceHandler: (path, { errRes }) => errRes(404, '{"code":"NOT_FOUND"}'),
    asUserHandler: (path, { okRes }) => okRes(V2_PAGE),
  });
  const page = await getPage('8552449', client);
  assert.equal(page.id, 8552449);
  assert.equal(client.seen[client.seen.length - 1], 'asUser:/wiki/api/v2/pages/8552449?body-format=storage');
});

test('getPage error names every failed read path', async () => {
  const client = fakeClient({
    confluenceHandler: (path, { errRes }) => errRes(404, '{"code":"NOT_FOUND"}'),
  });
  await assert.rejects(getPage('8552449', client), /Confluence page fetch failed: 404/);
  await assert.rejects(getPage('8552449', client), /asApp-v2-by-id=404/);
  await assert.rejects(getPage('8552449', client), /asApp-v2-list=404/);
  await assert.rejects(getPage('8552449', client), /asApp-v1-cql=404/);
});

test('getPage tolerates a missing body.view (empty body, not a crash)', async () => {
  const client = fakeClient({ page: { id: 1, title: 'T', version: { number: 1, createdAt: '2026-12-01T00:00:00.000Z' }, body: {} } });
  const page = await getPage('1', client);
  assert.equal(page.body, '');
});

test('getIssue returns issue fields and remote links', async () => {
  const client = fakeClient({
    issue: {
      key: 'KAN-4',
      id: '10001',
      fields: { updated: '2026-12-01T10:00:00.000Z', summary: 'Ship SSO login' },
    },
    links: [
      {
        object: {
          url: 'https://one-atlas-mivk.atlassian.net/wiki/spaces/EO/pages/8552449/Decision+use+SAML+not+OAuth',
          title: 'Decision: use SAML, not OAuth',
        },
      },
    ],
  });
  const issue = await getIssue('KAN-4', client);
  assert.equal(issue.key, 'KAN-4');
  assert.equal(issue.id, '10001');
  assert.equal(issue.updatedAt, '2026-12-01T10:00:00.000Z');
  assert.equal(issue.summary, 'Ship SSO login');
  assert.equal(issue.remoteLinks.length, 1);
  assert.equal(
    issue.remoteLinks[0].url,
    'https://one-atlas-mivk.atlassian.net/wiki/spaces/EO/pages/8552449/Decision+use+SAML+not+OAuth'
  );
});

test('pageIdFromUrl extracts ids from page URLs and query strings', () => {
  assert.equal(
    pageIdFromUrl('https://one-atlas-mivk.atlassian.net/wiki/spaces/EO/pages/8552449/Decision+use+SAML+not+OAuth'),
    '8552449'
  );
  assert.equal(pageIdFromUrl('https://x.atlassian.net/wiki/pages/viewpage.action?pageId=123'), '123');
  assert.equal(pageIdFromUrl('https://example.com/other'), null);
  assert.equal(pageIdFromUrl(null), null);
  assert.equal(pageIdFromUrl(undefined), null);
});
