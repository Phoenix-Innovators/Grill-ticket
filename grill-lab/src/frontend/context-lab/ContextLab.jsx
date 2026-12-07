import React, { useState } from 'react';
import {
  Box, Button, Heading, Inline, Label, LoadingButton, Lozenge, SectionMessage, Spinner, Stack, Text,
  Textfield,
} from '@forge/react';
import { GuidanceResult } from './GuidanceResult';
import { FRESHNESS, sourceSummary } from './guidanceView';
import { useContextLab } from './useContextLab';

// What to tell the user for errors where the backend's own message isn't enough.
const ERROR_HELP = {
  AI_FAILED: 'Any earlier guidance is unchanged. You can try again.',
  AI_UNCONFIRMED: "Any earlier guidance is unchanged. We won't try again on our own. You can check whether the result arrived.",
  AI_LIMIT_REACHED: 'Try again later. Any earlier guidance is unchanged.',
};

const ErrorPanel = ({ error, lab, isBusy }) => (
  <Box role="alert">
    <Stack space="space.100">
      <SectionMessage appearance={error.code === 'AI_LIMIT_REACHED' ? 'warning' : 'error'} title={error.message}>
        {ERROR_HELP[error.code] && <Text>{ERROR_HELP[error.code]}</Text>}
        {/* A request was accepted, but checking on it failed, so its outcome is unknown. */}
        {!ERROR_HELP[error.code] && lab.unconfirmedJob && (
          <Text>Your request was received. Check again to see whether the result arrived.</Text>
        )}
      </SectionMessage>
      {lab.unconfirmedJob && (
        <Inline><Button isDisabled={isBusy} onClick={lab.checkAgain}>Check again</Button></Inline>
      )}
    </Stack>
  </Box>
);

/** Explains Outdated and Freshness unknown. Current needs no message, only the label. */
const FreshnessNotice = ({ freshness, isBusy, onRequestFresh }) => {
  if (freshness !== 'outdated' && freshness !== 'unknown') return null;
  const isOutdated = freshness === 'outdated';
  return (
    <SectionMessage
      appearance={isOutdated ? 'warning' : 'information'}
      title={isOutdated ? 'Guidance is outdated' : 'Freshness unknown'}
    >
      <Stack space="space.100">
        <Text>
          {isOutdated
            ? 'The criteria or a source changed after this guidance was written.'
            : "Your access was confirmed, but we couldn't check whether a source has changed."}
        </Text>
        <Inline><Button isDisabled={isBusy} onClick={onRequestFresh}>Request fresh review</Button></Inline>
      </Stack>
    </SectionMessage>
  );
};

/**
 * The box under the guidance for asking more. Keeps the text if the request fails, and keeps
 * anything newer the user typed while waiting: the box is cleared only if it still holds the
 * question that was sent.
 */
const FollowUp = ({ lab, isBusy }) => {
  const [question, setQuestion] = useState('');
  const ask = async () => {
    const sent = question;
    if (!sent.trim()) return;
    if (await lab.request(sent.trim())) setQuestion((current) => (current === sent ? '' : current));
  };
  return (
    <Stack space="space.075">
      <Label labelFor="context-lab-follow-up">Follow up or ask for more detail</Label>
      <Inline space="space.100" alignBlock="center">
        <Box xcss={{ flexGrow: 1 }}>
          <Textfield
            id="context-lab-follow-up"
            placeholder="For example: show the fallback in more detail"
            value={question}
            onChange={(event) => setQuestion(event.target.value)}
          />
        </Box>
        <LoadingButton
          isLoading={Boolean(lab.busy) && lab.busy.action === 'followUp'}
          isDisabled={isBusy || !question.trim()}
          onClick={ask}
        >
          Ask
        </LoadingButton>
      </Inline>
    </Stack>
  );
};

/**
 * Context Lab: implementation guidance for the ticket, with or without approved criteria.
 *
 * @param {Function} call Sends one backend operation (mock or real)
 */
export const ContextLab = ({ call }) => {
  const lab = useContextLab(call);
  const { phase, guidance, busy, error, notice } = lab;
  const isBusy = Boolean(busy);
  const requestFresh = () => lab.request();

  if (phase === 'loading') {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Loading" />
        <Text>Checking your access and saved guidance</Text>
      </Inline>
    );
  }

  // Access couldn't be confirmed. Only this state removes saved content.
  if (phase === 'hidden') {
    return (
      <Box role="alert">
        <Stack space="space.150">
          <SectionMessage appearance="error" title="Saved guidance is hidden">
            <Text>We couldn't confirm your access to this ticket, so nothing saved is shown.</Text>
          </SectionMessage>
          <Inline><Button isDisabled={isBusy} onClick={lab.open}>Try again</Button></Inline>
        </Stack>
      </Box>
    );
  }

  const freshness = guidance && (FRESHNESS[guidance.freshness] || FRESHNESS.unknown);
  const summary = guidance && sourceSummary(guidance.sources);

  return (
    <Stack space="space.200">
      <Stack space="space.050">
        <Inline spread="space-between" alignBlock="center" space="space.100">
          <Heading as="h2" size="medium">Figure out how to build it</Heading>
          {freshness && <Lozenge appearance={freshness.appearance}>{freshness.text}</Lozenge>}
        </Inline>
        {summary && summary.total > 0 && (
          <Text color="color.text.subtle">{`Sources: ${summary.verified} of ${summary.total} verified`}</Text>
        )}
      </Stack>

      {/* Always on the page, so screen readers announce each change without moving focus. */}
      <Box role="status">
        {busy ? (
          <Inline space="space.100" alignBlock="center">
            <Spinner size="small" />
            <Text>{busy.message}</Text>
          </Inline>
        ) : (
          notice && <Text>{notice}</Text>
        )}
      </Box>

      {error && <ErrorPanel error={error} lab={lab} isBusy={isBusy} />}

      {guidance ? (
        <Stack space="space.250">
          <FreshnessNotice freshness={guidance.freshness} isBusy={isBusy} onRequestFresh={requestFresh} />
          <GuidanceResult guidance={guidance} isBusy={isBusy} onRequestFresh={requestFresh} />
          <FollowUp lab={lab} isBusy={isBusy} />
          <Inline>
            <LoadingButton
              isLoading={Boolean(busy) && busy.action === 'request'}
              isDisabled={isBusy}
              onClick={requestFresh}
            >
              Request fresh review
            </LoadingButton>
          </Inline>
        </Stack>
      ) : (
        <Stack space="space.150">
          <Text>
            Get suggested steps, examples and ways to verify, with links to the sources they rely on.
            It works before or after criteria are approved. Nothing runs until you ask.
          </Text>
          <LoadingButton
            appearance="primary"
            shouldFitContainer
            isLoading={Boolean(busy) && busy.action === 'request'}
            isDisabled={isBusy}
            onClick={requestFresh}
          >
            Get guidance
          </LoadingButton>
        </Stack>
      )}
    </Stack>
  );
};
