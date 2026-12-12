import React from 'react';
import { Button, Heading, Icon, Inline, Lozenge, Stack, Text } from '@forge/react';
import { Disclosure } from './Disclosure';

const AREA_NAMES = {
  goal: 'Goal',
  behavior: 'Behavior',
  dependencies: 'Dependencies',
  constraints: 'Constraints',
  definition_of_done: 'Definition of done',
};

// Shows the answer exactly as typed. Each line gets its own Text because Text ignores line breaks.
const AnswerText = ({ answer }) => (
  <Stack>
    {answer.split('\n').map((line, index) => (
      <Text key={index}>{line || ' '}</Text>
    ))}
  </Stack>
);

const RevisitButton = ({ isDisabled, onRevisit, questionId }) =>
  onRevisit ? (
    <Inline>
      <Button appearance="link" spacing="none" isDisabled={isDisabled} onClick={() => onRevisit(questionId)}>
        Revisit
      </Button>
    </Inline>
  ) : null;

/**
 * Read-only answers, skipped questions, and the Clear / Needs attention list.
 * Leave out onRevisitAnswered / onRevisitSkipped to hide those Revisit buttons.
 * v1 keeps Revisit on skipped only; answered Revisit is a v2 control (#136).
 */
export const SessionReview = ({ session, isBusy, onRevisitAnswered, onRevisitSkipped }) => (
  <Stack space="space.200">
    <Stack space="space.100">
      <Heading as="h3" size="xsmall">Your Grill session</Heading>
      <Disclosure label={`Answered (${session.answered.length})`}>
        <Stack space="space.200">
          {session.answered.length === 0 && <Text>No answers yet.</Text>}
          {session.answered.map((item) => (
            <Stack key={item.id} space="space.050">
              {item.text && <Text weight="bold">{item.text}</Text>}
              <AnswerText answer={item.answer} />
              <RevisitButton isDisabled={isBusy} onRevisit={onRevisitAnswered} questionId={item.id} />
            </Stack>
          ))}
        </Stack>
      </Disclosure>
      <Disclosure label={`Skipped (${session.skipped.length})`} startsOpen>
        <Stack space="space.200">
          {session.skipped.length === 0 && <Text>No skipped questions.</Text>}
          {session.skipped.map((item) => (
            <Stack key={item.id} space="space.050">
              <Inline><Lozenge appearance="moved">Unresolved</Lozenge></Inline>
              <Text weight="bold">{item.text}</Text>
              <RevisitButton isDisabled={isBusy} onRevisit={onRevisitSkipped} questionId={item.id} />
            </Stack>
          ))}
        </Stack>
      </Disclosure>
    </Stack>

    <Stack space="space.100">
      <Heading as="h3" size="xsmall">Clear / Needs attention</Heading>
      {session.clarity.map(({ area, state }) => {
        const isClear = state === 'clear';
        return (
          <Inline key={area} spread="space-between" alignBlock="center" space="space.100">
            <Text>{AREA_NAMES[area] || area}</Text>
            <Inline space="space.050" alignBlock="center">
              <Icon
                glyph={isClear ? 'check-circle' : 'warning'}
                size="small"
                label=""
                color={isClear ? 'color.icon.success' : 'color.icon.warning'}
              />
              <Text>{isClear ? 'Clear' : 'Needs attention'}</Text>
            </Inline>
          </Inline>
        );
      })}
    </Stack>
  </Stack>
);
