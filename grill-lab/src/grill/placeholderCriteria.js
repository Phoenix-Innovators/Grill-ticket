// BE-03a (#165), PR 1: fixed acceptance criteria used until the AI writes them (PR 2, #27 / #128).
// Skipped questions become open decisions, never criteria (docs/ai-response-contracts.md).

const PLACEHOLDER_CRITERIA = [
  'The user can request a model recommendation from the ticket.',
  'The app explains the recommendation using capability and cost information.',
  'When information is missing, the app names the gap instead of inventing a reason.',
];

const PLACEHOLDER_DECISIONS = ['Decide how to handle unavailable models.'];

/** Builds a draft from a session: fixed criteria, plus open decisions for every skipped question. */
export function buildPlaceholderDraft(session) {
  const criteria = PLACEHOLDER_CRITERIA.map((text, i) => ({ id: `c${i + 1}`, text, sourceIds: [] }));
  const skipped = session.questions
    .filter((q) => q.state === 'skipped')
    .map((q) => ({ id: `skip-${q.id}`, text: q.text, skipped: true }));
  const fixed = PLACEHOLDER_DECISIONS.map((text, i) => ({ id: `d${i + 1}`, text }));
  return { criteria, openDecisions: [...skipped, ...fixed] };
}
