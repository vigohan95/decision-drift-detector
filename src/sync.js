/**
 * Storage-mediated sync helpers for Decision Drift Detector.
 *
 * Pure functions only (no Forge APIs) — unit-tested in test/sync.test.js.
 * CommonJS (like drift.js) so plain `node --test` can require it; the
 * Forge bundler handles the CJS/ESM mix the same way it does drift.js.
 *
 * Why this exists (2026-12-02, round 3): a Jira-panel resolver calling
 * Confluence via api.asApp() gets 401 "Unauthorized; scope does not
 * match" even though BOTH production installations provably carry all
 * five manifest scopes including read:confluence-content.all (verified
 * via `forge install list --verbose`, GraphQL permissions on both the
 * Jira and the Confluence install). So the failure is NOT the manifest,
 * NOT the route, and NOT the install grant — it is the known Forge gap
 * FRGE-983: a UI resolver invoked from Jira cannot call another
 * product's API as the app, even when installed in both products
 * (Atlassian staff answer, Sep 2024). Reading as the viewing USER
 * is not blocked, though — and on this site the app user cannot
 * see the space content at all (asApp by-id 404s, list/CQL return
 * empty), while asUser reads fine. Forge KVS is also partitioned
 * per installation, so Confluence-side writes are invisible to
 * the Jira panel. Net architecture: every UI surface live-fetches
 * the page as the viewing user (respecting Confluence permissions)
 * and caches the record + baseline in its own storage partition;
 * the page trigger keeps the Confluence partition fresh as a bonus.
 */
const { extractDecisionLines } = require('./drift');

/** Storage key for the latest synced state of one Confluence page. */
function currentKey(pageId) {
  return `current:${pageId}`;
}

/** Storage key for the baseline snapshot of one issue+page pair. */
function baselineKey(issueKey, pageId) {
  return `baseline:${issueKey}:${pageId}`;
}

/**
 * Shape a stored "current page state" record from a fetched page.
 *
 * @param {object} page { id, title, version, updatedAt, body } as
 *   returned by getPage() in confluence.js.
 * @param {string} [syncedAt] ISO timestamp (defaults to now).
 * @returns {{ pageId, pageTitle, pageVersion, updatedAt,
 *   decisionLines, fallback, syncedAt }}
 */
function toCurrentRecord(page, syncedAt = new Date().toISOString()) {
  const { lines, fallback } = extractDecisionLines(page.body);
  return {
    pageId: String(page.id),
    pageTitle: page.title,
    pageVersion: page.version,
    updatedAt: page.updatedAt,
    decisionLines: lines,
    fallback,
    syncedAt,
  };
}

/**
 * Race a promise against a timer. Resolves/rejects with whichever
 * settles first; the timer is always cleared on settle. Used to bound
 * calls that can hang silently instead of throwing — notably the
 * Teamwork Graph asUser() call, whose token exchange is known broken
 * for this app (v2 consent loop) and may never settle at all, which
 * would hang the whole resolver until Forge's UI invocation timeout
 * (~25s) kills it and the panel goes blank. A timeout degrades to
 * the REST fallback / stored record instead.
 *
 * @param {Promise} promise
 * @param {number} ms
 * @param {string} label for the timeout error
 * @returns {Promise}
 */
function withTimeout(promise, ms, label) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

module.exports = { currentKey, baselineKey, toCurrentRecord, withTimeout };
