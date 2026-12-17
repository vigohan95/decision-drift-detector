/**
 * Jira + Confluence REST access (the fallback path, and the baseline
 * data source). Uses only the standard Forge product APIs — no
 * third-party services, no paid APIs.
 *
 * Identity: these calls run as the APP (api.asApp()), not as the user.
 * The app only reads an issue and the Confluence pages linked from it —
 * content the viewing user is already looking at — so no per-user
 * consent flow is needed. This matters: asUser() token exchange fails
 * on this app (both Jira + Confluence scopes; consent recorded yet
 * every asUser() call still throws "User consent was required again
 * after consenting" — see BUILD-LOG 2026-12-01). asApp() is authorized
 * by the install-time admin grant instead, so the panel/macro load
 * with no consent prompt at all.
 *
 * 2026-12-02 (round 3): root cause nailed — NOT the manifest, route,
 * or install grant. `forge install list --verbose` shows BOTH production
 * installs carrying all five manifest scopes including
 * `read:confluence-content.all`, yet a Jira-panel resolver still gets
 * 401 "Unauthorized; scope does not match" on the asApp Confluence
 * call. That is the known Forge gap FRGE-983: UI resolvers cannot call
 * another product's API as the app, even when installed in both
 * products (Atlassian staff, Sep 2024). The working pattern per
 * Atlassian's own cross-product tutorial is product TRIGGERS calling
 * product APIs as the app — so Confluence reads now happen only in
 * Confluence contexts (page trigger, macro live fetch) and the results
 * are stored; the Jira panel reads storage and never calls Confluence
 * (see index.js / sync.js). getPage itself is unchanged.
 *
 * 2026-12-02 (round 6): Confluence reads moved from REST v1 to v2.
 * The v1 endpoint `/wiki/rest/api/content/{id}` was REMOVED by
 * Atlassian — every call failed 410 Gone ("This deprecated endpoint
 * has been removed", `forge logs` 2026-12-02 08:27–08:33 UTC), which
 * broke both the macro live fetch and the page trigger sync (auth was
 * fine: the 410 body says authorized:true). v2 is
 * `GET /wiki/api/v2/pages/{id}` (the pattern Forge's own docs use);
 * response shape differs: `version.createdAt` (not `version.when`),
 * `id` is numeric. Deploy-time lint proved the v2 endpoint needs the
 * granular scope `read:page:confluence` (manifest then had 7 scopes,
 * classic + granular).
 *
 * 2026-12-02 (round 11): the 7-scope mix itself became the suspect
 * (ECO-1292: classic + granular Confluence scopes -> Stargate/grant
 * consistency issue; the 2023 thread's scope list was identical to
 * ours). Deploy lint BLOCKS both pure directions — classic-only fails
 * with `GET /pages/{id} requires "read:page:confluence" scope`, and
 * granular-only fails with `Trigger event 'avi:confluence:created:page'
 * requires 'read:confluence-content.summary' scope` — so the manifest
 * now drops ONLY `read:confluence-content.all` (6 scopes:
 * read:jira-work, read:confluence-content.summary,
 * read:page:confluence, storage:app, read:graph:issue:jira,
 * read:graph:page:confluence). The trigger keeps its required
 * .summary; the v2 endpoint keeps its granular scope.
 *
 * 2026-12-02 (round 7): the v2 path was verified CORRECT against
 * Atlassian's official docs (Forge sample:
 * `requestConfluence('/wiki/api/v2/pages/{id}')`; `route` produces
 * exactly that string, checked locally against the installed
 * @forge/api) — the "missing /rest" suspect was wrong; v2 lives at
 * `/wiki/api/v2`, not `/wiki/rest/api/v2`. What changed is the body
 * format: round 6 used `body-format=view`, but `view` is NOT among
 * the documented values for Get page by id — the spec-derived
 * references list only `storage` / `atlas_doc_format` — and every
 * live fetch 404'd (`forge logs` 2026-12-02 08:57–09:02 UTC, 7
 * invocations). Now `body-format=storage` (universally documented)
 * and the parser reads `body.storage.value`, falling back to
 * `body.view.value` if present. If storage still 404s, the cause is
 * NOT the request — it is the install binding: a 2023 community case
 * ("REST V2 API stops working after uninstall/install cycle of my
 * app") shows asApp v2 page reads 404ing + page triggers dead after
 * reinstall cycles, with correct scopes and an existing page,
 * resolving only after further reinstall activity. The test suite
 * pins the exact request path so this class of bug is caught by
 * tests, not by logs.
 *
 * - Jira issue: fields updated + remote links (linked Confluence pages).
 * - Confluence page: body.view content + version number + last-modified.
 */
import api, { route } from '@forge/api';

/** Read a failed product-API response body (best effort) for the error. */
async function errorDetail(res) {
  try {
    const text = await res.text();
    return text ? ` — ${text.slice(0, 300)}` : '';
  } catch {
    return '';
  }
}

/** Fetch a Jira issue's updated timestamp and its remote links. */
export async function getIssue(issueKey, client = api) {
  const res = await client.asApp().requestJira(route`/rest/api/3/issue/${issueKey}`);
  if (!res.ok) throw new Error(`Jira issue fetch failed: ${res.status}${await errorDetail(res)}`);
  const issue = await res.json();
  const linksRes = await client
    .asApp()
    .requestJira(route`/rest/api/3/issue/${issueKey}/remotelink`);
  const links = linksRes.ok ? await linksRes.json() : [];
  return {
    key: issue.key,
    id: issue.id,
    updatedAt: issue.fields.updated,
    summary: issue.fields.summary,
    remoteLinks: links.map((l) => ({
      url: l.object && l.object.url,
      title: l.object && l.object.title,
    })),
  };
}

/**
 * Extract a Confluence page id from a remote-link URL
 * (…/pages/<id>/… or ?pageId=<id>), or null when it is not a page link.
 */
export function pageIdFromUrl(url) {
  if (!url) return null;
  const m = url.match(/\/pages\/(\d+)/) || url.match(/[?&]pageId=(\d+)/);
  return m ? m[1] : null;
}

/** Normalize a v2 page object (by-id or list result) to getPage's shape. */
function fromV2Page(page) {
  // storage is the documented read format; view is kept as a fallback
  // in case a future change requests it (both are markup that
  // normalizeText in drift.js strips to lines).
  const body =
    (page.body && page.body.storage && page.body.storage.value) ||
    (page.body && page.body.view && page.body.view.value) ||
    '';
  return {
    id: page.id,
    title: page.title,
    version: page.version && page.version.number,
    updatedAt: page.version && page.version.createdAt,
    body,
  };
}

/** Normalize a v1 CQL-search content object to getPage's shape. */
function fromCqlContent(content) {
  const body =
    (content.body && content.body.storage && content.body.storage.value) ||
    (content.body && content.body.view && content.body.view.value) ||
    '';
  return {
    id: content.id,
    title: content.title,
    version: content.version && content.version.number,
    updatedAt: content.version && content.version.when,
    body,
  };
}

/**
 * Fetch one Confluence page's body, version and last-modified time.
 *
 * 2026-12-12 (round 12, diagnostic fallback chain): asApp v2 by-id
 * reads still 404'd at the Dec 3 settling retest (~40h after the
 * v3.1.0 reinstall), and every earlier explanation — consent, stale
 * scopes, FRGE-983 cross-product calls, v1 removal, path/body-format,
 * reinstall, fresh app registration, ECO-1292 scope mix — has been
 * falsified one by one. getPage walks four read paths in order and
 * logs every attempt's status.
 *
 * Round 13 live result (2026-12-13): asApp by-id 404; asApp list and
 * asApp CQL both 200 but with the page absent from results (the app
 * user cannot see the content); asUser by-id 200 with the page —
 * the first successful sync in the project's history. So the app
 * user lacks read access to the space content and by-id masks that
 * as 404. asUser (UI contexts: macro, panel) is the working path
 * and now runs second; the asApp paths stay as fallbacks for
 * trigger context, where asUser throws and is caught.
 *   1. asApp  GET /wiki/api/v2/pages/{id}?body-format=storage
 *   2. asUser GET /wiki/api/v2/pages/{id}?body-format=storage
 *   3. asApp  GET /wiki/api/v2/pages?id={id}&body-format=storage
 *   4. asApp  GET /wiki/rest/api/search?cql=id={id}
 *      &expand=content.body.storage,content.version
 *
 * @param {string|number} pageId
 * @param {object} [client=api] injectable @forge/api (tests pass a fake).
 */
export async function getPage(pageId, client = api) {
  const attempts = [
    {
      name: 'asApp-v2-by-id',
      run: async () => {
        const res = await client
          .asApp()
          .requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
        if (!res.ok) return { status: res.status, detail: await errorDetail(res) };
        return { status: res.status, page: fromV2Page(await res.json()) };
      },
    },
    {
      name: 'asUser-v2-by-id',
      run: async () => {
        if (typeof client.asUser !== 'function') {
          return { status: 'skipped', detail: ' — client has no asUser' };
        }
        const res = await client
          .asUser()
          .requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=storage`);
        if (!res.ok) return { status: res.status, detail: await errorDetail(res) };
        return { status: res.status, page: fromV2Page(await res.json()) };
      },
    },
    {
      name: 'asApp-v2-list',
      run: async () => {
        const res = await client
          .asApp()
          .requestConfluence(route`/wiki/api/v2/pages?id=${pageId}&body-format=storage`);
        if (!res.ok) return { status: res.status, detail: await errorDetail(res) };
        const data = await res.json();
        const hit = (data.results || []).find((p) => String(p.id) === String(pageId));
        if (!hit) return { status: res.status, detail: ' — page id absent from list results' };
        return { status: res.status, page: fromV2Page(hit) };
      },
    },
    {
      name: 'asApp-v1-cql',
      run: async () => {
        const cql = `id=${pageId}`;
        const expand = 'content.body.storage,content.version';
        const res = await client
          .asApp()
          .requestConfluence(route`/wiki/rest/api/search?cql=${cql}&expand=${expand}`);
        if (!res.ok) return { status: res.status, detail: await errorDetail(res) };
        const data = await res.json();
        const hit = (data.results || [])
          .map((r) => r.content)
          .find((c) => c && String(c.id) === String(pageId));
        if (!hit) return { status: res.status, detail: ' — page id absent from search results' };
        return { status: res.status, page: fromCqlContent(hit) };
      },
    },
  ];

  const failures = [];
  for (const attempt of attempts) {
    try {
      const outcome = await attempt.run();
      if (outcome.page) return outcome.page;
      failures.push(`${attempt.name}=${outcome.status}${outcome.detail || ''}`);
    } catch (err) {
      const message = String((err && err.message) || err);
      console.log(`Confluence read attempt ${attempt.name} failed: ${message}`);
      failures.push(`${attempt.name}=threw: ${message}`);
    }
  }
  // Keep the historic error prefix (and the first attempt's upstream
  // detail) so existing log greps and tests still match.
  const firstStatus = failures[0] ? failures[0].split('=')[1].split(' ')[0] : 'unknown';
  throw new Error(
    `Confluence page fetch failed: ${firstStatus} — all read paths failed [${failures.join('; ')}]`
  );
}
