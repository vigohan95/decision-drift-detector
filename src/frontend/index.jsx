/**
 * Jira issue panel (UI Kit 2) — Decision Drift Detector.
 * Calls the backend resolver; renders drift status per linked page.
 *
 * NOTE 2026-12-02 (round 6): do NOT use `Section` here. There is no
 * `Section` component in @forge/react 11.x — only `FormSection`,
 * `SectionMessage` and `SectionMessageAction` exist (verified against
 * the installed package: no `exports.Section`, no `declare const
 * Section`). Importing it resolves to `undefined`, and rendering
 * `<Section>` throws "Element type is invalid", which unmounts the
 * whole panel — that was the v3.0.0–v3.2.0 blank panel: the loading
 * state and the error state (no Section) rendered fine, the success
 * render (with Section) crashed. Layout uses Stack/Box/Text only.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, {
  Text,
  Button,
  Strong,
  Stack,
  Box,
  Heading,
} from '@forge/react';
import { invoke } from '@forge/bridge';

const STATUS_LABEL = {
  OK: 'No drift — decision content unchanged.',
  DRIFTED: 'Decision drift detected — review before shipping.',
  MINOR: 'Page changed, but no decision lines changed.',
  NEEDS_BASELINE: 'No baseline yet — save one to start tracking.',
  NOT_SYNCED: 'Page not synced yet — open the linked page or edit it, then refresh.',
};

function DriftPanel() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [saving, setSaving] = useState(null);

  const load = async () => {
    try {
      setData(await invoke('getDriftStatus'));
    } catch (e) {
      setError(String((e && e.message) || e));
    }
  };

  useEffect(() => {
    load();
  }, []);

  const saveBaseline = async (pageId) => {
    setSaving(pageId);
    try {
      await invoke('saveBaseline', { pageId });
      await load();
    } catch (e) {
      setError(String((e && e.message) || e));
    } finally {
      setSaving(null);
    }
  };

  if (error) return <Text>Could not load drift status: {error}</Text>;
  if (!data) return <Text>Checking linked decisions…</Text>;

  return (
    <Stack space="space.200">
      <Heading size="small">Decision Drift Detector</Heading>
      <Text>
        Issue {data.issueKey} — last updated {new Date(data.issueUpdatedAt).toLocaleString()}.
        {data.twgUsed
          ? ' Linked pages found via Teamwork Graph.'
          : ' Linked decision pages are checked live on every view.'}
      </Text>
      {data.pages.length === 0 && (
        <Text>No linked Confluence pages found. Link a decision page to this issue to start tracking.</Text>
      )}
      {data.pages.map((p) => (
        <Box key={p.pageId} backgroundColor="color.background.neutral" padding="space.200">
          <Stack space="space.100">
            <Text>
              <Strong>{p.pageTitle}</Strong> (v{p.pageVersion}) — {p.status}
            </Text>
            <Text>{p.summary}</Text>
            {p.syncedAt && <Text>Page data as of {p.syncedAt}.</Text>}
            {p.status === 'NOT_SYNCED' && (
              <Text>Open the linked Confluence page (or edit and publish it) to sync it, then refresh this panel.</Text>
            )}
            {p.status === 'DRIFTED' && (
              <Stack space="space.100">
                {p.removed.map((line) => (
                  <Text key={`r-${line}`}>− {line}</Text>
                ))}
                {p.added.map((line) => (
                  <Text key={`a-${line}`}>+ {line}</Text>
                ))}
              </Stack>
            )}
            {p.fallback && <Text>This page has no explicit Decision section; all content lines are tracked.</Text>}
            {p.status !== 'NOT_SYNCED' && (
              <Button
                appearance="primary"
                isDisabled={saving === p.pageId}
                onClick={() => saveBaseline(p.pageId)}
              >
                {saving === p.pageId ? 'Saving…' : 'Save baseline'}
              </Button>
            )}
          </Stack>
        </Box>
      ))}
      <Text>{STATUS_LABEL[data.pages[0]?.status] || ''}</Text>
    </Stack>
  );
}

ForgeReconciler.render(<DriftPanel />);
