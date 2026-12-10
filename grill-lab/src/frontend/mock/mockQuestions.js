/**
 * Made-up questions for building and testing the Grill session screen without a live AI.
 *
 * `area` is the part of the "Clear / Needs attention" list that an answer clears up.
 * `followUpReply` is what the pretend AI says when someone uses "Ask about this question".
 */
export const MOCK_QUESTIONS = [
  {
    id: 'q1',
    area: 'goal',
    text: 'Who is this change for, and what will they be able to do that they cannot do today?',
    why: 'The ticket describes a feature but does not name the person who needs it.',
    followUpReply: 'A role is enough, such as "support agents". You do not need to name a person.',
  },
  {
    id: 'q2',
    area: 'behavior',
    text: 'If the recommended model is unavailable, what should happen next?',
    why: 'The ticket only covers the case where everything works.',
    followUpReply: 'By "unavailable" I mean the request fails or takes too long to answer.',
    revisedText: 'If the recommended model fails or takes too long, what should happen next?',
  },
  {
    id: 'q3',
    area: 'constraints',
    text: 'Is there a limit on cost or response time that this must stay under?',
    why: 'A limit would rule out some ways of building this.',
    followUpReply: 'A rough range is fine, such as "a few seconds". You can make it exact later.',
  },
  {
    id: 'q4',
    area: 'definition_of_done',
    text: 'How will you check that this works before you call it done?',
    why: 'The ticket has no acceptance criteria yet.',
    followUpReply: 'Think of one thing you would try yourself, and what you would expect to see.',
  },
];
