/**
 * Decision Drift Detector — core drift-detection logic.
 *
 * Pure functions only: no Forge APIs, no network, no LLM, no paid APIs.
 * Deterministic: same inputs always produce the same outputs.
 * This file is unit-tested with Node's built-in test runner
 * (see test/drift.test.js) and imported by the Forge backend resolver.
 *
 * Model
 * -----
 * - A Jira issue is decided on a linked Confluence page. The app stores
 *   a *baseline snapshot* of the page's decision-relevant content the
 *   last time the issue was known to be in sync.
 * - When the page changes after the issue was last updated, the current
 *   decision content is diffed against the snapshot. If decision lines
 *   changed -> DRIFTED (the issue may now ship against a decision that
 *   no longer exists). If only non-decision content changed -> MINOR.
 * - If the page has not changed since the issue was last updated -> OK.
 * - If no baseline snapshot exists yet -> NEEDS_BASELINE.
 */

/**
 * Strip HTML/XML tags and normalise whitespace.
 * Confluence `body.view` / `body.storage` content arrives as markup;
 * the drift logic works on plain text lines.
 *
 * @param {string} text
 * @returns {string[]} non-empty, trimmed lines in original order
 */
function normalizeText(text) {
  if (!text || typeof text !== 'string') return [];
  const withoutTags = text
    .replace(/<(script|style)[^>]*>[\s\S]*?<\/\1>/gi, ' ')
    .replace(/<[^>]+>/g, '\n');
  const decoded = withoutTags
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'");
  return decoded
    .split('\n')
    .map((line) => line.replace(/[ \t]+/g, ' ').trim())
    .filter((line) => line.length > 0);
}

/**
 * A line is a heading when it looks like a Markdown heading (# ...),
 * a Confluence-style heading, or an all-caps short title.
 */
function isHeading(line) {
  if (/^#{1,6}\s+\S/.test(line)) return true;
  // ALL-CAPS short title, e.g. "DECISION LOG" (allow digits/spaces)
  if (/^[A-Z][A-Z0-9 '’\-&()]{2,60}$/.test(line) && /[A-Z]/.test(line)) return true;
  return false;
}

function headingText(line) {
  return line.replace(/^#{1,6}\s+/, '').trim();
}

/** Headings that mark a decision section (case-insensitive). */
const DECISION_HEADING = /decision|decided|resolution|agreed|outcome/i;
/** Inline markers that mark a single line as decision-relevant. */
const DECISION_LINE = /^\s*(decision|decided|resolution|agreed|approved)\s*[:\-–—]/i;

/**
 * Extract the decision-relevant lines from page text.
 *
 * Rules (in priority order):
 *  1. Lines inside a section whose heading matches DECISION_HEADING.
 *  2. Lines that carry an inline decision marker ("Decision: ...").
 *  3. If neither exists, fall back to ALL content lines, but report
 *     `fallback: true` so the UI can say the page has no explicit
 *     decision section (lower confidence, still useful).
 *
 * @param {string} text raw page content (HTML or plain text)
 * @returns {{ lines: string[], fallback: boolean }}
 */
function extractDecisionLines(text) {
  const lines = normalizeText(text);
  const decisionLines = [];
  let inDecisionSection = false;

  for (const line of lines) {
    if (isHeading(line)) {
      inDecisionSection = DECISION_HEADING.test(headingText(line));
      continue;
    }
    if (inDecisionSection || DECISION_LINE.test(line)) {
      decisionLines.push(line);
    }
  }

  if (decisionLines.length > 0) {
    return { lines: decisionLines, fallback: false };
  }
  return { lines, fallback: true };
}

/**
 * Line-level diff via longest-common-subsequence (dynamic programming).
 * Small docs only (Confluence decision sections are short); O(n*m) is fine.
 *
 * @param {string[]} oldLines
 * @param {string[]} newLines
 * @returns {{ added: string[], removed: string[], unchanged: string[], changed: boolean }}
 */
function diffLines(oldLines, newLines) {
  const a = oldLines || [];
  const b = newLines || [];
  const n = a.length;
  const m = b.length;

  // dp[i][j] = LCS length of a[i:] and b[j:]
  const dp = Array.from({ length: n + 1 }, () => new Array(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    for (let j = m - 1; j >= 0; j--) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1]);
    }
  }

  const added = [];
  const removed = [];
  const unchanged = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (a[i] === b[j]) {
      unchanged.push(a[i]);
      i++;
      j++;
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      removed.push(a[i]);
      i++;
    } else {
      added.push(b[j]);
      j++;
    }
  }
  while (i < n) removed.push(a[i++]);
  while (j < m) added.push(b[j++]);

  return {
    added,
    removed,
    unchanged,
    changed: added.length > 0 || removed.length > 0,
  };
}

/**
 * Detect drift for one linked Confluence page.
 *
 * @param {object} args
 * @param {object|null} args.snapshot baseline stored last time the issue
 *   was in sync: { decisionLines: string[], capturedAt: string (ISO),
 *   pageVersion: number } — null when no baseline exists yet.
 * @param {object} args.current current page state:
 *   { decisionLines: string[], pageVersion: number,
 *     updatedAt: string (ISO), fallback: boolean }
 * @param {string} args.issueUpdatedAt ISO timestamp of the Jira issue's
 *   last update.
 * @returns {{
 *   status: 'OK'|'DRIFTED'|'MINOR'|'NEEDS_BASELINE',
 *   added: string[], removed: string[],
 *   pageVersionChanged: boolean, pageChangedSinceIssueUpdate: boolean,
 *   summary: string
 * }}
 */
function detectDrift({ snapshot, current, issueUpdatedAt }) {
  if (!snapshot) {
    return {
      status: 'NEEDS_BASELINE',
      added: [],
      removed: [],
      pageVersionChanged: false,
      pageChangedSinceIssueUpdate: false,
      summary: 'No baseline snapshot yet. Save a baseline to start drift tracking.',
    };
  }

  const pageVersionChanged = current.pageVersion !== snapshot.pageVersion;
  const pageChangedSinceIssueUpdate =
    new Date(current.updatedAt).getTime() > new Date(issueUpdatedAt).getTime();

  const diff = diffLines(snapshot.decisionLines, current.decisionLines);

  if (!pageVersionChanged && !diff.changed) {
    return {
      status: 'OK',
      added: [],
      removed: [],
      pageVersionChanged,
      pageChangedSinceIssueUpdate,
      summary: 'Decision content unchanged since the last baseline.',
    };
  }

  if (!diff.changed) {
    return {
      status: 'MINOR',
      added: [],
      removed: [],
      pageVersionChanged,
      pageChangedSinceIssueUpdate,
      summary:
        'The linked page changed, but none of its decision lines changed. No action needed.',
    };
  }

  const parts = [];
  if (diff.removed.length > 0) parts.push(`${diff.removed.length} decision line(s) removed`);
  if (diff.added.length > 0) parts.push(`${diff.added.length} decision line(s) added`);
  return {
    status: 'DRIFTED',
    added: diff.added,
    removed: diff.removed,
    pageVersionChanged,
    pageChangedSinceIssueUpdate,
    summary: `Decision drift detected: ${parts.join(', ')} since the baseline. Review before shipping this issue.`,
  };
}

/**
 * One-line human summary of a diff, for the Confluence macro view.
 */
function summarizeDiff(diff) {
  if (!diff.changed) return 'No decision changes.';
  const bits = [];
  if (diff.removed.length) bits.push(`-${diff.removed.length}`);
  if (diff.added.length) bits.push(`+${diff.added.length}`);
  return `Decision lines changed (${bits.join(' ')}).`;
}

module.exports = {
  normalizeText,
  isHeading,
  extractDecisionLines,
  diffLines,
  detectDrift,
  summarizeDiff,
};
