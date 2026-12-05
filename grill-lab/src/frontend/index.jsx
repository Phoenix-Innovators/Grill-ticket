import React, { useState } from 'react';
import ForgeReconciler, { Button, Heading, Stack, Text, useProductContext } from '@forge/react';
import { invoke } from '@forge/bridge';

const sourceMessages = {
  unavailable: 'Unavailable with your current access.',
  not_checked: 'No Confluence fixture is configured.',
  not_connected: 'No authorized file connection has been verified.',
};

function SourceCheck() {
  const [checking, setChecking] = useState(false);
  const [result, setResult] = useState(null);

  async function runCheck() {
    setResult(null);
    setChecking(true);
    try {
      setResult(await invoke('sources.check'));
    } catch {
      setResult({ ok: false, error: { message: 'The source check failed. Try again.' } });
    } finally {
      setChecking(false);
    }
  }

  const [jira, confluence, development, repositoryFiles] = result?.data?.sources ?? [];

  return (
    <Stack space="space.150">
      <Button onClick={runCheck} isDisabled={checking}>
        {checking ? 'Checking sources…' : 'Check source access'}
      </Button>
      {result && !result.ok && <Text>{result.error.message}</Text>}
      {result?.ok && (
        <>
          <Heading size="small">Jira issue</Heading>
          <Text>{jira.data.summary}</Text>
          <Text>{jira.data.status} · Updated {jira.data.updated}</Text>
          <Text>{jira.data.description || 'No description text.'}</Text>
          <Heading size="small">Confluence page</Heading>
          {confluence.status === 'verified' ? (
            <>
              <Text>{confluence.data.title}</Text>
              <Text>{confluence.data.body || 'No page text.'}</Text>
            </>
          ) : <Text>{sourceMessages[confluence.status]}</Text>}
          <Heading size="small">Linked development metadata</Heading>
          <Text>
            {development.status === 'verified'
              ? `GitHub pull request or commit links found in Jira: ${development.data}`
              : sourceMessages[development.status]}
          </Text>
          <Heading size="small">Repository files</Heading>
          <Text>{sourceMessages[repositoryFiles.status]}</Text>
        </>
      )}
    </Stack>
  );
}

function App() {
  const context = useProductContext();
  if (!context) {
    return <Text>Loading Jira context…</Text>;
  }
  const issueKey = context.extension?.issue?.key;
  return issueKey
    ? <SourceCheck key={`${context.cloudId}:${context.accountId}:${issueKey}`} />
    : <Text>Jira issue context is unavailable.</Text>;
}

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>,
);
