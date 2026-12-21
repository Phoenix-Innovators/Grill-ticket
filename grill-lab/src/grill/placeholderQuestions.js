// BE-03a (#165), PR 1: fixed questions used until the AI writes them (PR 2, #26 / #128).
// They match the screen's sample questions, so the real backend can be tested end to end.

/** The "Clear / Needs attention" areas, in screen order. */
export const AREAS = ['goal', 'behavior', 'dependencies', 'constraints', 'definition_of_done'];

export const PLACEHOLDER_QUESTIONS = [
  {
    area: 'goal',
    text: 'Who is this change for, and what will they be able to do that they cannot do today?',
    why: 'The ticket describes a feature but does not name the person who needs it.',
  },
  {
    area: 'behavior',
    text: 'If the recommended model is unavailable, what should happen next?',
    why: 'The ticket only covers the case where everything works.',
  },
  {
    area: 'constraints',
    text: 'Is there a limit on cost or response time that this must stay under?',
    why: 'A limit would rule out some ways of building this.',
  },
  {
    area: 'definition_of_done',
    text: 'How will you check that this works before you call it done?',
    why: 'The ticket has no acceptance criteria yet.',
  },
];

/**
 * Builds a new session's questions. Question ids must be unique across all sessions
 * (the table's primary key), so each one gets a fresh id.
 */
export function buildPlaceholderQuestions(newId) {
  return PLACEHOLDER_QUESTIONS.map((q, ordinal) => ({
    id: newId(),
    ordinal,
    text: q.text,
    why: q.why,
    state: 'unanswered',
    answer: null,
  }));
}

/**
 * Which areas are clear. An area is clear once its question is answered.
 * No placeholder question covers dependencies, so it starts out clear (as in the screen's sample).
 */
export function clarityFor(session) {
  const cleared = new Set(
    session.questions
      .filter((q) => q.state === 'answered')
      .map((q) => PLACEHOLDER_QUESTIONS[q.ordinal]?.area)
      .filter(Boolean),
  );
  return AREAS.map((area) => ({
    area,
    state: area === 'dependencies' || cleared.has(area) ? 'clear' : 'needs_attention',
  }));
}
