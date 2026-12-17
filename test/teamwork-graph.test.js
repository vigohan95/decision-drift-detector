/**
 * Unit tests for src/teamwork-graph.js — the Teamwork Graph lookup.
 * The api object is faked; run with Node's built-in test runner.
 * The timeout test is the regression test for the v3.1.0 blank panel:
 * the asUser() token exchange is known broken for this app, and if
 * requestTeamworkGraph hangs instead of throwing, the whole resolver
 * stalls until Forge's ~25s UI timeout kills it. The call must degrade
 * to ok:false (REST fallback) within the timeout.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { getLinkedPagesViaGraph, TWG_TIMEOUT_MS } = require('../src/teamwork-graph');

function fakeApi(requestTeamworkGraph) {
  return { asUser: () => ({ requestTeamworkGraph }) };
}

const EDGES = {
  data: {
    jiraIssue: {
      linkedConfluencePages: {
        edges: [
          { node: { id: '8552449', title: 'Decision: use SAML, not OAuth', url: 'https://x/wiki/pages/8552449', lastModified: '2026-12-01T00:00:00.000Z' } },
          { node: null },
        ],
      },
    },
  },
};

test('maps linked pages on success, dropping null nodes', async () => {
  const api = fakeApi(async () => EDGES);
  const result = await getLinkedPagesViaGraph(api, 'ari:cloud:jira:site:issue/1');
  assert.equal(result.ok, true);
  assert.equal(result.pages.length, 1);
  assert.equal(result.pages[0].id, '8552449');
  assert.equal(result.pages[0].title, 'Decision: use SAML, not OAuth');
});

test('GraphQL errors degrade to ok:false', async () => {
  const api = fakeApi(async () => ({ errors: [{ message: 'boom' }] }));
  const result = await getLinkedPagesViaGraph(api, 'ari:cloud:jira:site:issue/1');
  assert.equal(result.ok, false);
  assert.deepEqual(result.pages, []);
  assert.match(result.error, /boom/);
});

test('a throwing call degrades to ok:false with the error string', async () => {
  const api = fakeApi(async () => {
    throw new Error('User consent was required again after consenting');
  });
  const result = await getLinkedPagesViaGraph(api, 'ari:cloud:jira:site:issue/1');
  assert.equal(result.ok, false);
  assert.deepEqual(result.pages, []);
  assert.match(result.error, /User consent was required/);
});

test('a never-settling call degrades to ok:false within the timeout', async () => {
  const api = fakeApi(() => new Promise(() => {}));
  const started = Date.now();
  const result = await getLinkedPagesViaGraph(api, 'ari:cloud:jira:site:issue/1', {
    timeoutMs: 50,
  });
  const elapsed = Date.now() - started;
  assert.equal(result.ok, false);
  assert.deepEqual(result.pages, []);
  assert.match(result.error, /timed out after 50ms/);
  assert.ok(elapsed < 2000, `took ${elapsed}ms, expected well under 2000ms`);
});

test('a missing requestTeamworkGraph method degrades to ok:false', async () => {
  // Installed @forge/api 5.3.0 has no such method (verified 2026-12-02):
  // the call throws TypeError synchronously, which the catch turns into
  // ok:false — the production logs show exactly this string.
  const api = { asUser: () => ({}) };
  const result = await getLinkedPagesViaGraph(api, 'ari:cloud:jira:site:issue/1');
  assert.equal(result.ok, false);
  assert.deepEqual(result.pages, []);
  assert.match(result.error, /requestTeamworkGraph is not a function/);
});

test('default timeout is 5s, inside Forge UI invocation limits', () => {
  assert.equal(TWG_TIMEOUT_MS, 5000);
});
