import React, { useState } from 'react';
import ForgeReconciler, {
  Box, Button, Inline, SectionMessage, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { ContextLab } from './context-lab/ContextLab';
import { CriteriaResults } from './criteria-results/CriteriaResults';
import { GrillSession } from './grill-session/GrillSession';
import { createCall as createBackendCall } from './createCall';
import { useBackend } from './useBackend';

// The Grill session and its results use the Forge resolvers (#118). Change to true to run
// every screen on the browser mocks instead, for example to try the error states in the README.
// Don't commit that change.
const USE_MOCK = false;

// The resolvers still use fixed sample questions and criteria until the AI is connected.
// Change to true then, which removes the preview note.
const AI_CONNECTED = false;

// Hidden in v1 because its guidance is still sample data. Change to true for v2 (#61).
const SHOW_CONTEXT_LAB = false;
// v2 Grill controls (End session, Draft criteria now, Ask about this question,
// Revisit on answered questions). Off for v1 (#136). Set true to bring them back.
const SHOW_V2_GRILL_CONTROLS = false;

// Context Lab guidance has no resolvers yet, so it stays a browser mock (see createCall.js).
const createCall = (context) => createBackendCall(context, { useMock: USE_MOCK, invoke });

const getContext = () => view.getContext();

const App = () => {
  const { call, failed, retry } = useBackend(getContext, createCall);
  // Grill My Ticket shows either the Grill session or its results.
  const [showResults, setShowResults] = useState(false);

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

  // The Grill session stays on screen while results are open, so unsent answers are never lost.
  const grillMyTicket = (
    <Stack space="space.200">
      <GrillSession
        call={call}
        onDraftCriteria={() => setShowResults(true)}
        showV2Controls={SHOW_V2_GRILL_CONTROLS}
      />
      {showResults && <CriteriaResults call={call} onBack={() => setShowResults(false)} />}
    </Stack>
  );

  // With Context Lab on, there are two tabs, as in docs/ui-ux-user-flows.md. Both stay mounted, so
  // each keeps its place. With it off, one tab would be pointless, so Grill My Ticket shows alone.
  // The final panel layout is open gap G13 and FE-01 (#32), which may replace this.
  return (
    <Stack space="space.200">
      {!AI_CONNECTED && (
        <Text size="small" color="color.text.subtle">
          {USE_MOCK
            ? 'Preview: no AI is connected yet, so questions and results are sample data. Your session and results are saved only in this browser.'
            : 'Preview: no AI is connected yet, so questions and results are sample data. Your session and results are saved in Grill Lab.'}
        </Text>
      )}
      {SHOW_CONTEXT_LAB ? (
        <Tabs id="grill-lab-tabs">
          <TabList>
            <Tab>Grill My Ticket</Tab>
            <Tab>Context Lab</Tab>
          </TabList>
          <TabPanel>
            <Box paddingBlockStart="space.200">{grillMyTicket}</Box>
          </TabPanel>
          <TabPanel>
            <Box paddingBlockStart="space.200">
              <ContextLab call={call} />
            </Box>
          </TabPanel>
        </Tabs>
      ) : (
        grillMyTicket
      )}
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
