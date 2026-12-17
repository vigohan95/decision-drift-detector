/**
 * Confluence macro (UI Kit 2) — Decision Drift summary for the page
 * the macro sits on. Shows the page's current decision lines so a
 * reader can see at a glance what was decided here.
 */
import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Text, Stack, Strong, Heading } from '@forge/react';
import { invoke } from '@forge/bridge';

function DriftMacro() {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);

  useEffect(() => {
    invoke('getMacroSummary')
      .then(setData)
      .catch((e) => setError(String((e && e.message) || e)));
  }, []);

  if (error) return <Text>Could not load decision summary: {error}</Text>;
  if (!data) return <Text>Loading decision summary…</Text>;
  if (data.notSynced) {
    return (
      <Stack space="space.200">
        <Heading size="small">Decisions on this page</Heading>
        <Text>Not synced yet — edit and publish this page to sync it, then refresh.</Text>
      </Stack>
    );
  }

  return (
    <Stack space="space.200">
      <Heading size="small">Decisions on this page</Heading>
      <Text>
        <Strong>{data.pageTitle}</Strong> (v{data.pageVersion})
      </Text>
      {!data.live && data.syncedAt && <Text>As of {data.syncedAt}.</Text>}
      {data.decisionLines.length === 0 && <Text>No decision lines found on this page.</Text>}
      {data.decisionLines.map((line) => (
        <Text key={line}>• {line}</Text>
      ))}
      {data.fallback && <Text>No explicit Decision section — showing all content lines.</Text>}
    </Stack>
  );
}

ForgeReconciler.render(<DriftMacro />);
