import React from 'react';
import {
  Box, Button, Heading, Inline, LoadingButton, Lozenge, SectionMessage, Spinner, Stack, Text,
} from '@forge/react';
import { QuestionCard } from './QuestionCard';
import { SessionReview } from './SessionReview';
import { useGrillSession } from './useGrillSession';

// "Open" is a question that was asked and has no answer or skip yet, so the three counts never overlap.
const progressText = (session) =>
  [
    `${session.answered.length} answered`,
    `${session.skipped.length} skipped`,
    `${session.question ? 1 : 0} open`,
  ].join(' · ');

const STATUS = {
  active: { text: 'In progress', appearance: 'inprogress' },
  paused: { text: 'Paused', appearance: 'default' },
  complete: { text: 'Complete', appearance: 'success' },
};

// What to tell the user for errors where the backend's own message isn't enough.
const ERROR_HELP = {
  CONFLICT: 'This Grill session changed somewhere else, for example in another tab. Nothing from this change was saved. Load the latest, then check the question before you send again.',
  SAVE_FAILED: 'Nothing was saved. Your text is still here, so you can try again.',
  AI_FAILED: 'Your saved work is safe. You can try again.',
  AI_UNCONFIRMED: "Your saved work is safe. We won't try again on our own. You can check whether the result arrived.",
};

const ErrorPanel = ({ error, isBusy, grill }) => {
  // When a reload is needed, the main area shows its own Load latest button instead.
  const canRefresh =
    grill.session && !grill.needsReload && ['CONFLICT', 'AI_UNCONFIRMED'].includes(error.code);
  return (
    <Box role="alert">
      <Stack space="space.100">
        <SectionMessage
          appearance={error.code === 'CONFLICT' || error.code === 'AI_LIMIT_REACHED' ? 'warning' : 'error'}
          title={error.message}
        >
          {ERROR_HELP[error.code] && <Text>{ERROR_HELP[error.code]}</Text>}
        </SectionMessage>
        {canRefresh && (
          <Inline>
            <Button isDisabled={isBusy} onClick={grill.refresh}>
              {error.code === 'CONFLICT' ? 'Load latest' : 'Check again'}
            </Button>
          </Inline>
        )}
      </Stack>
    </Box>
  );
};

// The note above the session while questions are sample data. With the AI on (aiMode) there is no note.
const previewNote = (aiMode, isMock) => {
  if (aiMode) return null;
  return isMock
    ? 'Preview: no AI is connected yet, so questions and results are sample data. Your session and results are saved only in this browser.'
    : 'Preview: no AI is connected yet, so questions and results are sample data. Your session and results are saved in Grill Lab.';
};

/**
 * The whole Grill session: start, continue, question and complete states.
 *
 * @param {Function} call Sends one backend operation (mock or real)
 * @param {Function} onDraftCriteria Opens criteria review, which is a separate screen
 * @param {boolean} showV2Controls When true, shows End session, Draft criteria now,
 *   Ask about this question, and Revisit on answered questions (#136)
 * @param {boolean} isMock True when the screens run on the browser mocks (changes the preview note)
 * @param {Function} [onStartNew] Runs before a new session starts after a finished one (closes the old results)
 */
export const GrillSession = ({ call, onDraftCriteria, showV2Controls = false, isMock = false, onStartNew }) => {
  const grill = useGrillSession(call);
  const { phase, session, busy, error, notice, revisiting, activeQuestion } = grill;
  const isBusy = Boolean(busy);

  if (phase === 'loading') {
    return (
      <Inline space="space.100" alignBlock="center">
        <Spinner size="small" label="Loading" />
        <Text>Checking your access and saved work</Text>
      </Inline>
    );
  }

  if (phase === 'blocked') {
    return (
      <Stack space="space.150">
        {error && <ErrorPanel error={error} isBusy={isBusy} grill={grill} />}
        <Inline><Button onClick={grill.open}>Try again</Button></Inline>
      </Stack>
    );
  }

  if (!grill.canEdit) {
    return (
      <SectionMessage title="You need edit access">
        <Text>Only people who can edit this ticket can start or continue a Grill session.</Text>
      </SectionMessage>
    );
  }

  const isComplete = session && session.status === 'complete';
  const isContinue = session && !isComplete && !grill.entered;
  const status = session && (isContinue ? STATUS.paused : STATUS[session.status]);

  const draftButton = (appearance) =>
    showV2Controls ? (
      <Button appearance={appearance} isDisabled={isBusy} onClick={onDraftCriteria}>Draft criteria now</Button>
    ) : null;
  const endButton = showV2Controls ? (
    <LoadingButton
      appearance="subtle"
      isLoading={Boolean(busy) && busy.action === 'end'}
      isDisabled={isBusy}
      onClick={grill.end}
    >
      End session
    </LoadingButton>
  ) : null;
  const v2Actions = (appearance) =>
    showV2Controls ? (
      <Inline space="space.100" shouldWrap>{draftButton(appearance)}{endButton}</Inline>
    ) : null;
  const finishButton = (
    <LoadingButton
      appearance="primary"
      shouldFitContainer
      isLoading={Boolean(busy) && busy.action === 'finish'}
      isDisabled={isBusy}
      onClick={() => grill.finish(onDraftCriteria)}
    >
      Finish
    </LoadingButton>
  );
  const startButton = (label) => (
    <LoadingButton
      appearance="primary"
      shouldFitContainer
      isLoading={Boolean(busy) && busy.action === 'start'}
      isDisabled={isBusy}
      onClick={grill.start}
    >
      {label}
    </LoadingButton>
  );

  const renderMain = () => {
    if (!session) {
      return (
        <Stack space="space.150">
          <Text>
            Find gaps, question assumptions and draft clear acceptance criteria. Nothing runs until you start.
          </Text>
          {grill.aiMode && grill.aiRealTickets && (
            <Text>
              The AI asks clarifying questions about this ticket's title and description, then drafts acceptance
              criteria from your answers and skips.
            </Text>
          )}
          {grill.aiMode && !grill.aiRealTickets && (
            <Text>
              The AI asks about a built-in sample ticket (CSV export for a project report), not this ticket, then
              drafts acceptance criteria from your answers and skips.
            </Text>
          )}
          {!grill.aiMode && (
            <Text>
              AI uses the ticket title, description, status and your answers and skips.
              External AI testing uses made-up examples only. This preview sends nothing to AI.
            </Text>
          )}
          {startButton('Start Grill session')}
        </Stack>
      );
    }

    // A change was saved, so the question on screen is out of date and can't be used.
    // While the next question is prepared, the status line above says what is happening.
    if (grill.reloadState === 'waiting') {
      return <Text>Your change was saved. The next question will appear here.</Text>;
    }

    // The next question couldn't be loaded. Nothing can be done until the latest version loads.
    if (grill.reloadState === 'failed') {
      return (
        <Stack space="space.150">
          <Text>Your change was saved, but we couldn't load what comes next. Load the latest to continue.</Text>
          <LoadingButton
            appearance="primary"
            shouldFitContainer
            isLoading={Boolean(busy) && busy.action === 'refresh'}
            isDisabled={isBusy}
            onClick={grill.refresh}
          >
            Load latest
          </LoadingButton>
        </Stack>
      );
    }

    if (activeQuestion && (revisiting || !isContinue)) {
      const { id } = activeQuestion;
      const savedAnswer = (revisiting && revisiting.previousAnswer) || '';
      return (
        <Stack space="space.150">
          <QuestionCard
            key={id}
            question={activeQuestion}
            isRevisit={Boolean(revisiting)}
            initialAnswer={grill.drafts[id] === undefined ? savedAnswer : grill.drafts[id]}
            reply={grill.replies[id]}
            busy={busy}
            onDraftChange={(text) => grill.setDraft(id, text)}
            onAnswer={grill.answer}
            onSkip={grill.skip}
            onPause={grill.pause}
            onCancelRevisit={grill.cancelRevisit}
            onAskFollowUp={grill.askFollowUp}
            showV2Controls={showV2Controls}
          />
          {finishButton}
          {v2Actions('default')}
        </Stack>
      );
    }

    if (isComplete) {
      const skippedCount = session.skipped.length;
      return (
        <Stack space="space.150">
          <SectionMessage appearance="success" title="Grill session complete">
            <Text>
              {skippedCount === 0
                ? 'This Grill session is done. Your results are ready.'
                : `This Grill session is done. ${skippedCount} skipped ${skippedCount === 1 ? 'question is' : 'questions are'} still unresolved.`}
            </Text>
          </SectionMessage>
          <Button appearance="primary" isDisabled={isBusy} onClick={onDraftCriteria}>View results</Button>
          {v2Actions('primary')}
          {/* Only a finished session offers this. The backend starts a new session only when none is active
              or paused, and this one stays saved. */}
          <Text>Start over with new questions.</Text>
          <LoadingButton
            isLoading={Boolean(busy) && busy.action === 'start'}
            isDisabled={isBusy}
            onClick={() => {
              if (onStartNew) onStartNew();
              grill.start();
            }}
          >
            Start a new session
          </LoadingButton>
        </Stack>
      );
    }

    if (isContinue) {
      return (
        <Stack space="space.150">
          <Text>Your progress is saved. Continue where you left off.</Text>
          {startButton('Continue Grill session')}
          {finishButton}
          {showV2Controls && <Inline>{draftButton('default')}</Inline>}
        </Stack>
      );
    }

    // The AI said it knows enough (offer_draft), so it asked nothing new. Only Finish ends the session.
    if (grill.readyToDraft) {
      return (
        <Stack space="space.150">
          <SectionMessage appearance="success" title="Ready to draft acceptance criteria">
            <Text>
              The AI has enough to draft acceptance criteria. Select Finish to see them. Skipped questions stay
              as open questions.
            </Text>
          </SectionMessage>
          {finishButton}
          {v2Actions('default')}
        </Stack>
      );
    }

    // Started, but there is no question to show, for example because the AI failed.
    return (
      <Stack space="space.150">
        <Text>There is no question to show yet. Your earlier answers are saved.</Text>
        {!(error && error.code === 'AI_UNCONFIRMED') && startButton('Get the next question')}
        {finishButton}
        {v2Actions('default')}
      </Stack>
    );
  };

  return (
    <Stack space="space.200">
      {previewNote(grill.aiMode, isMock) && (
        <Text size="small" color="color.text.subtle">{previewNote(grill.aiMode, isMock)}</Text>
      )}
      <Stack space="space.050">
        <Inline spread="space-between" alignBlock="center" space="space.100">
          <Heading as="h2" size="medium">Clarify the work</Heading>
          {status && <Lozenge appearance={status.appearance}>{status.text}</Lozenge>}
        </Inline>
        {session && <Text color="color.text.subtle">{progressText(session)}</Text>}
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

      {error && <ErrorPanel error={error} isBusy={isBusy} grill={grill} />}

      {/* Side by side when the panel is wide, stacked when it is narrow. */}
      <Inline space="space.300" rowSpace="space.300" shouldWrap>
        <Box xcss={{ width: '400px', maxWidth: '100%', flexGrow: 2 }}>{renderMain()}</Box>
        {session && (
          <Box xcss={{ width: '220px', maxWidth: '100%', flexGrow: 1 }}>
            {/* A paused session has to be continued before a question can be revisited. */}
            <SessionReview
              session={session}
              isBusy={isBusy}
              onRevisitAnswered={
                showV2Controls && !isContinue && !grill.needsReload ? grill.revisit : undefined
              }
              onRevisitSkipped={isContinue || grill.needsReload ? undefined : grill.revisit}
            />
          </Box>
        )}
      </Inline>
    </Stack>
  );
};
