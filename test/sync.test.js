/**
 * Unit tests for src/sync.js — the storage-mediated sync helpers.
 * Pure functions only; run with Node's built-in test runner.
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const { currentKey, baselineKey, toCurrentRecord, withTimeout } = require('../src/sync');

// The real test page layout: decision line + Note line in one H1 block.
const PAGE_BODY =
  '<h1>Decision<br/>Decision: use SAML, not OAuth<br/>Note: rollout planned for Q1.</h1>';

test('storage keys are namespaced per page / issue+page', () => {
  assert.equal(currentKey('8552449'), 'current:8552449');
  assert.equal(baselineKey('KAN-4', '8552449'), 'baseline:KAN-4:8552449');
  assert.notEqual(currentKey('8552449'), currentKey('8552450'));
});

test('toCurrentRecord extracts the decision line and keeps metadata', () => {
  const record = toCurrentRecord(
    {
      id: 8552449,
      title: 'Decision: use SAML, not OAuth',
      version: 3,
      updatedAt: '2026-12-01T10:00:00.000Z',
      body: PAGE_BODY,
    },
    '2026-12-02T07:40:00.000Z'
  );
  assert.equal(record.pageId, '8552449');
  assert.equal(record.pageTitle, 'Decision: use SAML, not OAuth');
  assert.equal(record.pageVersion, 3);
  assert.equal(record.updatedAt, '2026-12-01T10:00:00.000Z');
  assert.deepEqual(record.decisionLines, ['Decision: use SAML, not OAuth']);
  assert.equal(record.fallback, false);
  assert.equal(record.syncedAt, '2026-12-02T07:40:00.000Z');
});

test('toCurrentRecord defaults syncedAt to now', () => {
  const before = new Date().toISOString();
  const record = toCurrentRecord({ id: 1, title: 'T', version: 1, updatedAt: before, body: 'Decision: x' });
  assert.ok(record.syncedAt >= before);
  assert.ok(record.syncedAt <= new Date().toISOString());
});

test('toCurrentRecord falls back to all lines when no decision marker', () => {
  const record = toCurrentRecord(
    { id: 9, title: 'Notes', version: 1, updatedAt: '2026-12-01T00:00:00.000Z', body: '<p>hello world</p>' },
    '2026-12-02T00:00:00.000Z'
  );
  assert.deepEqual(record.decisionLines, ['hello world']);
  assert.equal(record.fallback, true);
});

test('withTimeout resolves with the value when the promise settles fast', async () => {
  const value = await withTimeout(Promise.resolve('ok'), 50, 'test');
  assert.equal(value, 'ok');
});

test('withTimeout rejects with a timeout error when the promise never settles', async () => {
  await assert.rejects(
    withTimeout(new Promise(() => {}), 20, 'test call'),
    /test call timed out after 20ms/
  );
});

test('withTimeout passes through a rejection that arrives first', async () => {
  await assert.rejects(
    withTimeout(Promise.reject(new Error('boom')), 1000, 'test call'),
    /boom/
  );
});
