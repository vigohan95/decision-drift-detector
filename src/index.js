/**
 * Forge backend resolver for Decision Drift Detector.
 *
 * Flow for one Jira issue (getDriftStatus):
 *   1. Load the issue (updated timestamp + remote links) — Jira asApp,
 *      works.
 *   2. Find linked Confluence pages — Teamwork Graph first; if the
 *      graph is unavailable (EAP/scopes), fall back to the issue's
 *      remote links. Either path yields the same data.
 *   3. For each page: read its latest SYNCED state from Forge storage
 *      (written by the Confluence page trigger / macro, see below) and
 *      diff it against the stored baseline snapshot.
 *   4. saveBaseline stores a fresh snapshot from the synced state.
 *
 * Storage-mediated design (2026-12-02, round 3) — the Jira panel NEVER
 * calls the Confluence API. A UI resolver invoked from Jira gets 401
 * "Unauthorized; scope does not match" on asApp Confluence calls even
 * though both production installs provably carry
 * read:confluence-content.all (verified via `forge install list
 * --verbose`). That is the known Forge gap FRGE-983: UI resolvers
 * cannot call another product's API as the app. Confluence content is
 * therefore read only in Confluence contexts and stored:
 *   - pageSync trigger (avi:confluence:created/updated:page): fetches
 *     the page as the app — the pattern Atlassian's own cross-product
 *     tutorial uses — and stores the current state. This is the main
 *     sensor: every published edit refreshes the stored state.
 *   - getMacroSummary: tries a live fetch on page view (sync-on-view);
 *     on failure it serves the trigger-synced record instead.
 * The panel shows "as of <syncedAt>" so the freshness of the data it
 * diffs is always visible. If a page has never been synced, the panel
 * reports NOT_SYNCED and tells the user to open or edit the page.
 *
 * No LLM calls, no third-party APIs, no data leaves the Atlassian
 * tenant. Storage keys are per issue+page; nothing identifies any
 * person — no identity is hard-coded anywhere in this app.
 */
import Resolver from '@forge/resolver';
import api from '@forge/api';
import { kvs } from '@forge/kvs';
import { extractDecisionLines, detectDrift } from './drift';
import { getLinkedPagesViaGraph } from './teamwork-graph';
import { getIssue, getPage, pageIdFromUrl } from './confluence';
import { currentKey, baselineKey, toCurrentRecord, withTimeout } from './sync';

// Round 4 diagnostic (2026-12-02): v3.0.0 panel goes blank and the
// macro shows "Error loading the extension!", yet `forge logs` for the
// whole 6h window contains exactly ONE entry (the old v2 401) — the
// resolvers appear never to be invoked at all (the macro's syncPage
// logs on every call, so its silence proves getMacroSummary never
// ran). These entry logs discriminate "function never invoked /
// module never loaded" from "resolver ran but the UI failed": if they
// appear after a browser load, the backend runs and the fault is
// downstream (render/data); if they never appear, the invoke never
// reaches the function (registration/routing/install). Remove them
// once the cause is found.
// Round 5 (2026-12-02): v3.1.0 logs then proved getDriftStatus IS
// invoked (twice, no error) while getMacroSummary never runs — so the
// panel fault is downstream of invocation. Prime suspect: the
// Teamwork Graph asUser() call hangs instead of throwing (its token
// exchange is known broken for this app), stalling getDriftStatus
// until Forge's ~25s UI timeout kills it and the panel blanks. The
// TWG call is now bounded by a 5s timeout race (see
// teamwork-graph.js) and getDriftStatus logs per-step timings so the
// next log check proves return-vs-hang. The macro's silence is a
// separate install-binding issue: its page instance is still the
// '(Development)' one from the uninstalled dev install (no dev
// installs remain — verified via `forge install list`), so it must be
// removed and the production macro re-inserted in the browser.

const resolver = new Resolver();

/** Resolve linked Confluence pages for an issue, TWG first, REST fallback. */
async function findLinkedPages(issue) {
  const issueAri = `ari:cloud:jira:${process.env.FORGE_CLOUD_ID || ''}:issue/${issue.id}`;
  const graph = await getLinkedPagesViaGraph(api, issueAri);
  if (graph.ok && graph.pages.length > 0) {
    return { pages: graph.pages.map((p) => ({ id: String(p.id), title: p.title })), twgUsed: true };
  }
  // REST fallback: Confluence page ids parsed from the issue's remote links.
  const pages = issue.remoteLinks
    .map((l) => ({ id: pageIdFromUrl(l.url), title: l.title }))
    .filter((p) => p.id);
  return { pages, twgUsed: false, twgError: graph.error || null };
}

/**
 * Fetch one page's current state and store it. Returns the record, or
 * null when the fetch fails (never throws — callers fall back to the
 * last stored record, or to NOT_SYNCED when there is none).
 */
async function syncPage(pageId) {
  try {
    // Bound the fetch: a hung product call must fall back to the
    // stored record, not hang the resolver until Forge kills it.
    const page = await withTimeout(getPage(pageId), 10000, `Confluence page fetch ${pageId}`);
    const record = toCurrentRecord(page);
    await kvs.set(currentKey(pageId), record);
    console.log(
      `Synced page ${pageId} (v${record.pageVersion}, ${record.decisionLines.length} decision lines)`
    );
    return record;
  } catch (err) {
    console.log(`Page sync failed for ${pageId}: ${String((err && err.message) || err)}`);
    return null;
  }
}

resolver.define('getDriftStatus', async ({ context }) => {
  const issueKey = context.extension.issue.key;
  const issue = await getIssue(issueKey);
  const { pages, twgUsed, twgError } = await findLinkedPages(issue);

  const results = [];
  for (const page of pages) {
    // Live-refresh first: Forge KVS is partitioned per installation,
    // so the Confluence macro/trigger writes are invisible here.
    // syncPage fetches as the viewing user (UI context) and stores
    // the record in this partition; fall back to the last stored
    // record when the live fetch fails.
    let current = await syncPage(page.id);
    if (!current) current = await kvs.get(currentKey(page.id));
    if (!current) {
      results.push({
        pageId: page.id,
        pageTitle: page.title || 'Untitled page',
        pageVersion: null,
        decisionLines: [],
        fallback: false,
        syncedAt: null,
        status: 'NOT_SYNCED',
        summary:
          'Not synced yet — open the linked Confluence page or edit it, then refresh this panel.',
        added: [],
        removed: [],
      });
      continue;
    }
    const snapshot = await kvs.get(baselineKey(issueKey, page.id));
    const drift = detectDrift({
      snapshot: snapshot || null,
      current: {
        decisionLines: current.decisionLines,
        pageVersion: current.pageVersion,
        updatedAt: current.updatedAt,
        fallback: current.fallback,
      },
      issueUpdatedAt: issue.updatedAt,
    });
    results.push({
      pageId: page.id,
      pageTitle: current.pageTitle || page.title,
      pageVersion: current.pageVersion,
      decisionLines: current.decisionLines,
      fallback: current.fallback,
      syncedAt: current.syncedAt,
      ...drift,
    });
  }

  return {
    issueKey,
    issueSummary: issue.summary,
    issueUpdatedAt: issue.updatedAt,
    twgUsed,
    twgError: twgUsed ? null : twgError,
    pages: results,
  };
});

resolver.define('saveBaseline', async ({ payload, context }) => {
  const issueKey = context.extension.issue.key;
  const { pageId } = payload;
  // Baseline from the last synced state — never a live Confluence fetch
  // (the Jira-panel context cannot call Confluence as the app, FRGE-983).
  const current = await kvs.get(currentKey(pageId));
  if (!current) {
    throw new Error(
      'Page not synced yet — open the linked Confluence page or edit it, then try again.'
    );
  }
  const snapshot = {
    decisionLines: current.decisionLines,
    capturedAt: new Date().toISOString(),
    pageVersion: current.pageVersion,
  };
  await kvs.set(baselineKey(issueKey, pageId), snapshot);
  return {
    ok: true,
    pageId,
    lines: current.decisionLines.length,
    pageVersion: current.pageVersion,
    syncedAt: current.syncedAt,
  };
});

resolver.define('getMacroSummary', async ({ context }) => {
  // Confluence macro context: contentId is the page the macro sits on.
  const pageId = context.extension.content.id;
  // Try a live fetch first (sync-on-view); fall back to the
  // trigger-synced record when the live fetch fails.
  const live = await syncPage(pageId);
  if (live) {
    return { ...live, live: true, notSynced: false };
  }
  const stored = await kvs.get(currentKey(pageId));
  if (stored) {
    return { ...stored, live: false, notSynced: false };
  }
  return {
    pageId: String(pageId),
    pageTitle: '',
    pageVersion: null,
    decisionLines: [],
    fallback: false,
    live: false,
    syncedAt: null,
    notSynced: true,
  };
});

/**
 * Confluence page created/updated trigger: sync the page's current
 * state into this installation's storage partition so the macro can
 * fall back to it. The Jira panel live-fetches on open (storage is
 * partitioned per installation), so the trigger is a freshness
 * bonus, not a dependency.
 */
export async function pageSync(event, context) {
  const pageId =
    (event && event.content && event.content.id) ||
    (event && event.page && event.page.id) ||
    (event && event.contentId) ||
    null;
  if (!pageId) {
    console.log(
      `pageSync: no page id in event (keys: ${Object.keys(event || {}).join(',')})`
    );
    return;
  }
  await syncPage(String(pageId));
}

export const handler = resolver.getDefinitions();
