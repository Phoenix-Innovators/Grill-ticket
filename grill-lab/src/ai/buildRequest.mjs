// #169: builds the request the prompts expect (docs/ai-clarification-prompt.md, "What the backend sends").
// `profile` is also set because checkReply compares the reply's profile with the request's.
//
// The ticket text is sent once, as a source, because the AI may cite only sources and the prompt says the
// ticket object is not a source. The ticket key is not sent (docs/sec-02-data-protection.md).

const SOURCE_ID = 'jira-1';

const stateOf = (session, state) => session.questions.filter((q) => q.state === state);

/**
 * @param {object} args
 * @param {'question'|'criteria_draft'} args.requestedType
 * @param {{title: string, description: string}} args.ticket Already filtered, never a client value
 * @param {object} args.session The session as saved (questions with state and answer)
 */
export function buildRequest({ requestedType, ticket, session }) {
  const text = `${ticket.title}\n\n${ticket.description}`;
  return {
    profile: 'clarification',
    requestedType,
    revisitQuestionId: null,
    ticket: { summary: ticket.title, description: ticket.description },
    sources: [{ id: SOURCE_ID, type: 'jira_issue', coverage: 'verified', shareable: true, text }],
    answered: stateOf(session, 'answered').map((q) => ({ id: q.id, question: q.text, answer: q.answer })),
    skipped: stateOf(session, 'skipped').map((q) => ({ id: q.id, question: q.text })),
    currentQuestion: null,
    followUpText: null,
  };
}
