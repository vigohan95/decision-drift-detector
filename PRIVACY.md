# Privacy Policy — Decision Drift Detector

Last updated: 13 December 2026
Contact: hanwg666@gmail.com

Decision Drift Detector is an Atlassian Forge app for Jira and
Confluence. It detects when a Confluence decision page linked to a Jira
issue has changed since the issue owner saved a baseline.

## What data the app accesses

- **Jira issues**: the issue key, summary fields needed to render the
  panel, and the issue's links, used to find linked Confluence decision
  pages. (Scope: `read:jira-work`.)
- **Confluence pages**: the title and body of decision pages linked
  from an issue, used to extract decision lines and compare them with
  the saved baseline. Page reads run as the viewing user wherever
  possible, so Confluence space and page permissions are always
  respected: the app never displays a page the viewer cannot open.
  (Scopes: `read:page:confluence`, `read:confluence-content.summary`,
  `search:confluence`.)
- **Teamwork Graph**: the app attempts a graph lookup of pages linked
  to the issue and falls back to REST when the graph is unavailable.
  (Scopes: `read:graph:issue:jira`, `read:graph:page:confluence`.)

## What data the app stores

Stored only in Forge app storage (`storage:app`), inside your
Atlassian tenant:

- **Baselines**: for each issue+page pair a user has baselined, the
  decision lines extracted from the page at baseline time, the page
  version, and a timestamp.
- **Last-seen page records**: the most recent decision lines and page
  version the app observed for a linked page, used to compute the
  OK / MINOR / DRIFTED verdict.

No other personal data is stored. The app does not store user profiles,
email addresses, or issue comments.

## What the app does not do

- No data leaves the Atlassian tenant. The app makes no calls to
  third-party services, analytics, or tracking endpoints.
- No LLM or external AI service is used; drift detection is pure
  rules/diff logic running in Forge functions.
- The app never writes to Jira issues or Confluence pages. Its only
  writes are to its own Forge storage.
- No data is sold, shared, or used for advertising.

## Retention and deletion

Baselines and last-seen records persist in Forge storage while the app
is installed. Uninstalling the app removes its Forge storage with the
installation. To request deletion of stored baselines for a specific
issue, contact hanwg666@gmail.com.

## Changes

Material changes to this policy will be reflected in this document
with a new "Last updated" date.
