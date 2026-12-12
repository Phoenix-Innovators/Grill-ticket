import React, { useState } from 'react';
import {
  Box, Button, ErrorMessage, Heading, HelperMessage, Inline, Label, LoadingButton, Stack, Text,
  TextArea, Textfield,
} from '@forge/react';
import { Disclosure } from './Disclosure';

/**
 * One question with its answer box, Skip, Pause and the follow-up box.
 * Give it key={question.id} so every question starts with its own text.
 *
 * The text boxes use defaultValue, not value: typing stays smooth and text survives errors.
 */
export const QuestionCard = ({
  question, isRevisit, initialAnswer, reply, busy,
  onDraftChange, onAnswer, onSkip, onPause, onCancelRevisit, onAskFollowUp,
  showV2Controls = false,
}) => {
  const [answer, setAnswer] = useState(initialAnswer);
  const [answerMissing, setAnswerMissing] = useState(false);
  const [followUp, setFollowUp] = useState('');
  // Changing this number gives the follow-up box a new key, which empties it.
  const [followUpBox, setFollowUpBox] = useState(0);

  const action = busy && busy.action;
  const isBusy = Boolean(busy);

  const changeAnswer = (event) => {
    setAnswer(event.target.value);
    setAnswerMissing(false);
    onDraftChange(event.target.value);
  };

  const submit = () => {
    if (!answer.trim()) {
      setAnswerMissing(true);
      return;
    }
    onAnswer(answer);
  };

  const ask = async () => {
    if (!followUp.trim()) return;
    if (await onAskFollowUp(followUp)) {
      setFollowUp('');
      setFollowUpBox((number) => number + 1);
    }
  };

  return (
    <Box backgroundColor="color.background.neutral" padding="space.200" xcss={{ borderRadius: 'radius.large' }}>
      <Stack space="space.150">
        <Text size="small" color="color.text.subtle">{isRevisit ? 'Earlier question' : 'Question'}</Text>
        <Heading as="h3" size="small">{question.text}</Heading>
        {question.why && (
          <Disclosure label="Why I'm asking">
            <Text>{question.why}</Text>
          </Disclosure>
        )}

        <Stack space="space.050">
          <Label labelFor="grill-answer">Your answer</Label>
          <TextArea
            id="grill-answer"
            name="grill-answer"
            placeholder="Type your answer"
            minimumRows={4}
            defaultValue={initialAnswer}
            isInvalid={answerMissing}
            isDisabled={action === 'answer' || action === 'skip'}
            onChange={changeAnswer}
          />
          {answerMissing && <ErrorMessage>Type an answer first, or skip the question for now.</ErrorMessage>}
        </Stack>

        <LoadingButton
          appearance="primary"
          shouldFitContainer
          isLoading={action === 'answer'}
          isDisabled={isBusy}
          onClick={submit}
        >
          {isRevisit ? 'Save answer' : 'Send answer'}
        </LoadingButton>

        {isRevisit ? (
          <Button isDisabled={isBusy} onClick={onCancelRevisit}>Go back without changes</Button>
        ) : (
          <Stack space="space.050">
            <Inline space="space.100" shouldWrap>
              <LoadingButton isLoading={action === 'skip'} isDisabled={isBusy} onClick={onSkip}>
                Skip for now
              </LoadingButton>
              <LoadingButton isLoading={action === 'pause'} isDisabled={isBusy} onClick={onPause}>
                Pause
              </LoadingButton>
            </Inline>
            <HelperMessage>Skipping leaves the question open. It doesn't count as an answer.</HelperMessage>
          </Stack>
        )}

        {showV2Controls && (
          <Stack space="space.050">
            <Label labelFor="grill-follow-up">Ask about this question</Label>
            <Textfield
              key={followUpBox}
              id="grill-follow-up"
              name="grill-follow-up"
              placeholder="e.g. What do you mean by this?"
              isDisabled={action === 'followUp'}
              onChange={(event) => setFollowUp(event.target.value)}
            />
            <Inline>
              <LoadingButton
                isLoading={action === 'followUp'}
                isDisabled={isBusy || !followUp.trim()}
                onClick={ask}
              >
                Ask
              </LoadingButton>
            </Inline>
            {reply && (
              <Box role="status" paddingBlockStart="space.100">
                <Stack space="space.050">
                  <Text size="small" color="color.text.subtle">You asked: {reply.asked}</Text>
                  <Text>{reply.reply}</Text>
                </Stack>
              </Box>
            )}
          </Stack>
        )}
      </Stack>
    </Box>
  );
};
