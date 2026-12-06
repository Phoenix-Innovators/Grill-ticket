import React, { useEffect, useState } from 'react';
import ForgeReconciler, { Box, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { GrillSession } from './grill-session/GrillSession';
import { createBrowserStorage, createMockGrillBackend } from './mock/mockGrillBackend';

// Change to false when the session resolvers in docs/backend-interfaces.md are built.
const USE_MOCK = true;

const createCall = ({ accountId, extension }) => {
  if (!USE_MOCK) return (operation, payload) => invoke(operation, payload);
  // One saved mock session per person and ticket.
  const key = `grill-lab-mock:${accountId}:${extension.issue.id}`;
  return createMockGrillBackend({ storage: createBrowserStorage(key) });
};

const App = () => {
  // Kept in state so the same backend is used for as long as the panel is open.
  const [call, setCall] = useState(null);
  const [showDraftNote, setShowDraftNote] = useState(false);

  useEffect(() => {
    // The extra arrow stops React from running createCall's result as a state updater.
    view.getContext().then((context) => {
      const newCall = createCall(context);
      setCall(() => newCall);
    });
  }, []);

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
