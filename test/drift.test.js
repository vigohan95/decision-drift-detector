/**
 * Unit tests for the drift-detection core (src/drift.js).
 * Pure logic — no Forge APIs, no network. Run: `npm test`
 * (node --test test/drift.test.js).
 */
const test = require('node:test');
const assert = require('node:assert/strict');
const {
  normalizeText,
  extractDecisionLines,
  diffLines,
  detectDrift,
  summarizeDiff,
} = require('../src/drift');

const PAGE_V1 = `
# Launch Plan
Ship the new checkout in Q3.

## Decision
Decision: Use Stripe for payments.
Decision: Roll out to 10% of users first.
Agreed: Support refunds within 30 days.
`;

const PAGE_V2_MINOR = `
# Launch Plan
Ship the new checkout in Q3.
Fixed a typo in the intro paragraph.

## Decision
Decision: Use Stripe for payments.
Decision: Roll out to 10% of users first.
Agreed: Support refunds within 30 days.
`;

const PAGE_V2_DRIFTED = `
# Launch Plan
Ship the new checkout in Q3.

## Decision
Decision: Use Adyen for payments.
Decision: Roll out to 50% of users first.
Agreed: Support refunds within 30 days.
Decision: Sunset the legacy checkout in Q4.
`;

test('normalizeText strips HTML and drops empty lines', () => {
  const lines = normalizeText('<h1>Title</h1><p>  Hello   world </p><p></p><p>Second</p>');
  assert.deepEqual(lines, ['Title', 'Hello world', 'Second']);
  assert.deepEqual(normalizeText(''), []);
  assert.deepEqual(normalizeText(null), []);
});

test('normalizeText decodes common entities', () => {
  assert.deepEqual(normalizeText('A &amp; B &nbsp; C'), ['A & B C']);
});

test('extractDecisionLines picks the Decision section only', () => {
  const { lines, fallback } = extractDecisionLines(PAGE_V1);
  assert.equal(fallback, false);
  assert.deepEqual(lines, [
    'Decision: Use Stripe for payments.',
    'Decision: Roll out to 10% of users first.',
    'Agreed: Support refunds within 30 days.',
  ]);
});

test('extractDecisionLines falls back to all lines when no decision section', () => {
  const { lines, fallback } = extractDecisionLines('Just some notes.\nNo decisions here.');
  assert.equal(fallback, true);
  assert.deepEqual(lines, ['Just some notes.', 'No decisions here.']);
});

test('extractDecisionLines handles HTML page bodies', () => {
  const html = '<h2>Decision</h2><p>Decision: Go live Monday.</p><h2>Notes</h2><p>Random note.</p>';
  const { lines, fallback } = extractDecisionLines(html);
  assert.equal(fallback, false);
  assert.deepEqual(lines, ['Decision: Go live Monday.']);
});

test('diffLines reports no change for identical input', () => {
  const d = diffLines(['a', 'b'], ['a', 'b']);
  assert.equal(d.changed, false);
  assert.deepEqual(d.added, []);
  assert.deepEqual(d.removed, []);
  assert.deepEqual(d.unchanged, ['a', 'b']);
});

test('diffLines reports added and removed lines', () => {
  const d = diffLines(['a', 'b', 'c'], ['a', 'x', 'c', 'd']);
  assert.equal(d.changed, true);
  assert.deepEqual(d.removed, ['b']);
  assert.deepEqual(d.added, ['x', 'd']);
  assert.deepEqual(d.unchanged, ['a', 'c']);
});

test('diffLines handles empty inputs', () => {
  assert.deepEqual(diffLines([], ['a']).added, ['a']);
  assert.deepEqual(diffLines(['a'], []).removed, ['a']);
  assert.equal(diffLines([], []).changed, false);
});

const ISSUE_UPDATED = '2026-11-20T10:00:00.000Z';

function snapshotOf(pageText, version = 3) {
  const { lines } = extractDecisionLines(pageText);
  return { decisionLines: lines, capturedAt: '2026-11-20T10:00:00.000Z', pageVersion: version };
}

function currentOf(pageText, version, updatedAt) {
  const { lines, fallback } = extractDecisionLines(pageText);
  return { decisionLines: lines, pageVersion: version, updatedAt, fallback };
}

test('detectDrift returns NEEDS_BASELINE without a snapshot', () => {
  const r = detectDrift({
    snapshot: null,
    current: currentOf(PAGE_V1, 3, '2026-11-20T10:00:00.000Z'),
    issueUpdatedAt: ISSUE_UPDATED,
  });
  assert.equal(r.status, 'NEEDS_BASELINE');
});

test('detectDrift returns OK when the page is unchanged', () => {
  const r = detectDrift({
    snapshot: snapshotOf(PAGE_V1, 3),
    current: currentOf(PAGE_V1, 3, '2026-11-19T09:00:00.000Z'),
    issueUpdatedAt: ISSUE_UPDATED,
  });
  assert.equal(r.status, 'OK');
  assert.equal(r.pageVersionChanged, false);
});

test('detectDrift returns MINOR when only non-decision content changed', () => {
  const r = detectDrift({
    snapshot: snapshotOf(PAGE_V1, 3),
    current: currentOf(PAGE_V2_MINOR, 4, '2026-11-25T09:00:00.000Z'),
    issueUpdatedAt: ISSUE_UPDATED,
  });
  assert.equal(r.status, 'MINOR');
  assert.equal(r.pageVersionChanged, true);
  assert.equal(r.pageChangedSinceIssueUpdate, true);
});

test('detectDrift returns DRIFTED with exact added/removed decision lines', () => {
  const r = detectDrift({
    snapshot: snapshotOf(PAGE_V1, 3),
    current: currentOf(PAGE_V2_DRIFTED, 5, '2026-11-25T09:00:00.000Z'),
    issueUpdatedAt: ISSUE_UPDATED,
  });
  assert.equal(r.status, 'DRIFTED');
  assert.deepEqual(r.removed, [
    'Decision: Use Stripe for payments.',
    'Decision: Roll out to 10% of users first.',
  ]);
  assert.deepEqual(r.added, [
    'Decision: Use Adyen for payments.',
    'Decision: Roll out to 50% of users first.',
    'Decision: Sunset the legacy checkout in Q4.',
  ]);
  assert.match(r.summary, /Decision drift detected/);
});

test('detectDrift is deterministic: same input, same output', () => {
  const args = {
    snapshot: snapshotOf(PAGE_V1, 3),
    current: currentOf(PAGE_V2_DRIFTED, 5, '2026-11-25T09:00:00.000Z'),
    issueUpdatedAt: ISSUE_UPDATED,
  };
  assert.deepEqual(detectDrift(args), detectDrift(args));
});

test('summarizeDiff describes changes in one line', () => {
  assert.equal(summarizeDiff(diffLines(['a'], ['a'])), 'No decision changes.');
  assert.equal(summarizeDiff(diffLines(['a', 'b'], ['a', 'c', 'd'])), 'Decision lines changed (-1 +2).');
});
