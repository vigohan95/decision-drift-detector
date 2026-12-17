# Decision Drift Detector

A Jira issue ships against a decision that no longer exists — this app
catches it.

Decisions live in Confluence pages; work lives in Jira issues. When a
decision page changes after the issue was planned, nobody tells the
issue owner. Decision Drift Detector watches every Confluence decision
page linked to a Jira issue, snapshots its decision lines as a
baseline, and diffs the page on every view:

- **OK** — decision lines unchanged since the baseline.
- **MINOR** — the page changed, but no decision line did.
- **DRIFTED** — decision lines were added or removed; the Jira panel
  lists the exact −/+ lines so the owner can review before shipping.

The owner saves a new baseline from the panel once a change is
reviewed. A Confluence macro shows the same summary on the page side.

## How it works

- Atlassian Forge app (runtime `nodejs22.x`, UI Kit frontends):
  a Jira issue panel, a Confluence macro, a resolver, and a
  page created/updated trigger.
- Linked pages are resolved from the issue's Jira links. The app
  attempts a Teamwork Graph lookup first and falls back to Jira +
  Confluence REST (v2 page reads through a four-path fallback chain).
- Page reads run as the viewing user, so Confluence permissions are
  always respected — the app never sees a page the viewer cannot.
- Baselines and last-seen records persist in Forge storage
  (`storage:app`), keyed per issue+page.
- Pure rules/diff logic: no LLM calls, no paid APIs, $0 running cost,
  no data leaves the Atlassian tenant. See [PRIVACY.md](PRIVACY.md).

## Scopes

`read:jira-work`, `read:page:confluence`,
`read:confluence-content.summary`, `search:confluence`,
`storage:app`, `read:graph:issue:jira`, `read:graph:page:confluence`.

## Try it in 3 minutes (judge testing instructions)

You need an Atlassian Cloud site with **both Jira and Confluence**,
and site-admin rights to install the app.

1. Install the app from the installation link in the Devpost entry
   (install it for Jira and Confluence if the console offers both).
2. In Confluence, create a page (any space you can edit) with these
   two lines in the body:
   - `Decision: use SAML, not OAuth`
   - `Note: rollout planned for Q3`
3. In Jira, create an issue (any type), then add a **Web Link** on
   the issue pointing to that Confluence page's URL (the URL must
   contain `/pages/<page-id>/`).
4. Open the issue. The **Decision Drift** panel shows
   `NEEDS_BASELINE`. Click **Save baseline** — the panel now shows
   **OK**.
5. Edit the Confluence page: change the decision line to
   `Decision: use OAuth, not SAML`. Reopen (or refresh) the issue —
   the panel now shows **DRIFTED**, listing the exact lines:
   `− Decision: use SAML, not OAuth` /
   `+ Decision: use OAuth, not SAML`.
6. Click **Save baseline** again — back to **OK**. Then edit only
   the note line (`Q3` → `Q2`) and refresh the issue: the panel
   shows **MINOR**, because no decision line changed.
7. Optional: on the Confluence page, insert the
   **Decision Drift Summary** macro to see the same verdict on the
   page side.

Notes: page reads run as the viewing user, so the viewer must have
access to the linked page (the app never shows a page the viewer
cannot open). A line counts as a decision line when it starts with
`Decision:` (or sits under a heading containing "Decision"). No
configuration, API keys, or external services are needed.

## Development

```bash
npm test          # 38 unit tests (drift diff, sync, graph fallback, page reads)
forge deploy -e production
forge install -e production
```

## Codegeist 2026

Built for Atlassian Codegeist 2026, **Apps for Software Teams**
category. Demo video and installation link are in the Devpost entry.

MIT licensed. Built by Han Vigo.
