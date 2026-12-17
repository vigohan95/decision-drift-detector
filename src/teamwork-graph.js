/**
 * Teamwork Graph access for Decision Drift Detector.
 *
 * Primary path: Forge Teamwork Graph GraphQL API via
 * `api.asUser().requestTeamworkGraph(...)` (@forge/api). TWG is a
 * preview/EAP capability: the app must declare granular graph scopes
 * in manifest.yml, and the installing site must have Teamwork Graph
 * access. Any failure here is NON-FATAL — the caller falls back to
 * plain Jira + Confluence REST (see confluence.js), which keeps the
 * app fully eligible for its category prize. The TWG bonus is only
 * claimed when the graph path actually works.
 *
 * NOTE 2026-12-02 (round 6 verdict): `requestTeamworkGraph` does not
 * exist on asUser() in the pinned @forge/api 5.3.0 (verified against
 * the installed package; it appears in 8.5.1), so this call fails fast
 * with "requestTeamworkGraph is not a function" and the REST fallback
 * always serves the panel. The TWG bonus is therefore NOT claimed in
 * the submission — see BUILD-LOG round 6. Upgrading @forge/api three
 * majors was judged not worth the risk for a bonus whose token
 * exchange is broken anyway.
 *
 * NOTE on identity: requestTeamworkGraph exists ONLY on asUser() in
 * @forge/api — Forge docs state apps can't call the Teamwork Graph API
 * as the app. So this one call stays asUser() even though the REST
 * calls in confluence.js moved to asApp(). If the asUser() token is
 * unavailable, the call throws and we return ok:false; the REST
 * fallback then serves the panel/macro.
 *
 * NOTE on error handling: the catch below deliberately swallows
 * NEEDS_AUTHENTICATION_ERR instead of re-throwing it. The usual
 * "re-throw so Forge shows the consent prompt" advice does NOT apply
 * here — this module's whole contract is "graph unavailable, use the
 * REST fallback", and re-throwing would break the panel for every
 * user whose token is unavailable. The consent prompt is no longer
 * needed at all once the REST path runs asApp().
 *
 * Reference: https://developer.atlassian.com/platform/forge/call-the-teamwork-graph-api/
 */

const { withTimeout } = require('./sync');

/** Bound for the Teamwork Graph call: a hang must degrade to the REST
 *  fallback long before Forge's ~25s UI invocation timeout kills the
 *  whole resolver and the panel goes blank. */
const TWG_TIMEOUT_MS = 5000;

const LINKED_PAGES_QUERY = `
  query linkedPagesForIssue($issueAri: ID!) {
    jiraIssue(id: $issueAri) {
      id
      key
      summary
      linkedConfluencePages(first: 10) {
        edges {
          node {
            id
            title
            url
            lastModified
          }
        }
      }
    }
  }
`;

/**
 * Ask Teamwork Graph which Confluence pages are linked to a Jira issue.
 *
 * @param {object} api the @forge/api default export (injected so this
 *   module stays testable without Forge).
 * @param {string} issueAri the issue's ARI, e.g.
 *   `ari:cloud:jira:<cloudId>:issue/<issueId>`
 * @returns {Promise<{ ok: boolean, pages: Array<{id,title,url,lastModified}>,
 *   error?: string }>} ok=false means "graph unavailable — use REST fallback".
 */
async function getLinkedPagesViaGraph(api, issueAri, options = {}) {
  const started = Date.now();
  const timeoutMs = options.timeoutMs || TWG_TIMEOUT_MS;
  try {
    const response = await withTimeout(
      api.asUser().requestTeamworkGraph(LINKED_PAGES_QUERY, { issueAri }),
      timeoutMs,
      'Teamwork Graph request'
    );
    if (response.errors && response.errors.length > 0) {
      return {
        ok: false,
        pages: [],
        error: `Teamwork Graph returned errors: ${JSON.stringify(response.errors).slice(0, 300)}`,
      };
    }
    const edges = response?.data?.jiraIssue?.linkedConfluencePages?.edges || [];
    return {
      ok: true,
      pages: edges.map((e) => e.node).filter(Boolean),
    };
  } catch (err) {
    // EAP not enrolled, scopes not granted, graph unreachable, or the
    // asUser() call hung past the timeout: never fatal — the REST
    // fallback covers the same data.
    const elapsed = Date.now() - started;
    const message = String((err && err.message) || err);
    console.log(`Teamwork Graph unavailable after ${elapsed}ms: ${message}`);
    return { ok: false, pages: [], error: message };
  }
}

module.exports = { getLinkedPagesViaGraph, LINKED_PAGES_QUERY, TWG_TIMEOUT_MS };
