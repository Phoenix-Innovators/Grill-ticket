import React, { useState } from 'react';
import ForgeReconciler, { Box, Button, Inline, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { GrillSession } from './grill-session/GrillSession';
import { createBrowserStorage, createMockGrillBackend } from './mock/mockGrillBackend';
import { useBackend } from './useBackend';

// Change to false when the session resolvers in docs/backend-interfaces.md are built.
const USE_MOCK = true;

const createCall = ({ accountId, extension }) => {
  if (!USE_MOCK) return (operation, payload) => invoke(operation, payload);
  // One saved mock session per person and ticket.
  const key = `grill-lab-mock:${accountId}:${extension.issue.id}`;
  return createMockGrillBackend({ storage: createBrowserStorage(key) });
};

const getContext = () => view.getContext();

const App = () => {
  const { call, failed, retry } = useBackend(getContext, createCall);
  const [showDraftNote, setShowDraftNote] = useState(false);

  if (failed) {
    return (
      <Box role="alert">
        <Stack space="space.100">
          <SectionMessage appearance="error" title="Grill Lab couldn't load">
            <Text>We couldn't read this ticket's details. Your saved work is safe.</Text>
          </SectionMessage>
          <Inline><Button onClick={retry}>Try again</Button></Inline>
        </Stack>
      </Box>
    );
  }

  if (!call) return <Spinner label="Loading Grill Lab" />;

  return (
    <Stack space="space.200">
      {USE_MOCK && (
        <Text size="small" color="color.text.subtle">
          Preview with sample questions. No AI is connected, and progress is saved only in this browser.
        </Text>
      )}
      <GrillSession call={call} onDraftCriteria={() => setShowDraftNote(true)} />
      {showDraftNote && (
        <Box role="status">
          <SectionMessage title="Criteria drafting isn't built yet">
            <Text>It will open here. Your Grill session is still saved.</Text>
          </SectionMessage>
        </Box>
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
