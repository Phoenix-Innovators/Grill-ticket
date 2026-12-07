import React, { useState } from 'react';
import ForgeReconciler, {
  Box, Button, Inline, SectionMessage, Spinner, Stack, Tab, TabList, TabPanel, Tabs, Text,
} from '@forge/react';
import { invoke, view } from '@forge/bridge';
import { ContextLab } from './context-lab/ContextLab';
import { GrillSession } from './grill-session/GrillSession';
import { createBrowserStorage, createMockGrillBackend } from './mock/mockGrillBackend';
import { createMockGuidanceBackend } from './mock/mockGuidanceBackend';
import { useBackend } from './useBackend';

// Change to false when the resolvers in docs/backend-interfaces.md are built.
const USE_MOCK = true;

const createCall = ({ accountId, extension }) => {
  if (!USE_MOCK) return (operation, payload) => invoke(operation, payload);
  // One saved mock session and one saved guidance per person and ticket.
  const key = `grill-lab-mock:${accountId}:${extension.issue.id}`;
  const grill = createMockGrillBackend({ storage: createBrowserStorage(key) });
  return createMockGuidanceBackend({ base: grill, storage: createBrowserStorage(`${key}:guidance`) });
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

  // Two tabs, as in docs/ui-ux-user-flows.md. Both stay mounted, so each keeps its place.
  // The final panel layout is open gap G13 and FE-01 (#32), which may replace this.
  return (
    <Stack space="space.200">
      {USE_MOCK && (
        <Text size="small" color="color.text.subtle">
          Preview with sample data. No AI is connected, and progress is saved only in this browser.
        </Text>
      )}
      <Tabs id="grill-lab-tabs">
        <TabList>
          <Tab>Grill My Ticket</Tab>
          <Tab>Context Lab</Tab>
        </TabList>
        <TabPanel>
          <Box paddingBlockStart="space.200">
            <Stack space="space.200">
              <GrillSession call={call} onDraftCriteria={() => setShowDraftNote(true)} />
              {showDraftNote && (
                <Box role="status">
                  <SectionMessage title="Criteria drafting isn't built yet">
                    <Text>It will open here. Your Grill session is still saved.</Text>
                  </SectionMessage>
                </Box>
              )}
            </Stack>
          </Box>
        </TabPanel>
        <TabPanel>
          <Box paddingBlockStart="space.200">
            <ContextLab call={call} />
          </Box>
        </TabPanel>
      </Tabs>
    </Stack>
  );
};

ForgeReconciler.render(
  <React.StrictMode>
    <App />
  </React.StrictMode>
);
