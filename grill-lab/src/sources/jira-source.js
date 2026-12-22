import { createSourceRecord, MAX_CONTENT_CHARS } from './source-record.mjs';

const TYPE = 'jira_issue';

// Turns the result of the Jira read (#102) into one shared source record.
// #102 builds the verified record itself, so it is passed through unchanged.
export function fromJiraRead(result) {
  if (!result) {
    return createSourceRecord({ type: TYPE, status: 'not_checked' });
  }
  if (result.ok === true) {
    const record = result.data;
    if (record?.type !== TYPE || record?.status !== 'verified') {
      throw new Error('Unexpected Jira source record');
    }
    return record;
  }
  // Jira isn't connected for this user yet (no Forge user grant, #162). This is per user,
  // not per ticket, so it reveals nothing about the ticket.
  if (result.error?.code === 'NOT_CONNECTED') {
    return createSourceRecord({ type: TYPE, status: 'not_connected' });
  }
  // Every other failure becomes unavailable, so a restricted ticket's existence isn't revealed.
  return createSourceRecord({ type: TYPE, status: 'unavailable' });
}

function nonempty(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

// Internal projection only. #64 supplies fresh authorization and a session
// loaded by site, ticket, owner and session ID. Never use a resolver payload.
export function filterForAI(record, access, session = null) {
  const reject = () => { throw new Error('AI input unavailable.'); };
  if (record?.type !== TYPE || record.status !== 'verified'
      || !nonempty(record.title) || !nonempty(record.issueStatus)
      || typeof record.content !== 'string'
      || access?.canEdit !== true || !nonempty(access.accountId)
      || !nonempty(access.siteId) || !nonempty(access.sourceId)
      || record.id !== access.sourceId) reject();

  const userAnswers = [];
  if (session !== null || access.sessionId != null) {
    if (!nonempty(access.sessionId) || session?.id !== access.sessionId
        || session.ownerAccountId !== access.accountId || session.siteId !== access.siteId
        || session.sourceId !== record.id || !Array.isArray(session.questions)) reject();

    for (const question of session.questions) {
      if (!question || question.sessionId !== session.id
          || question.ownerAccountId !== access.accountId) reject();
      const { state, text, answer } = question;
      if (state === 'unanswered') continue;
      if (!nonempty(text)) reject();
      if (state === 'skipped') userAnswers.push({ question: text, state });
      else if (state === 'answered' && nonempty(answer)) userAnswers.push({ question: text, state, answer });
      else reject();
    }
  }

  return {
    title: record.title,
    description: record.content.slice(0, MAX_CONTENT_CHARS),
    status: record.issueStatus,
    userAnswers,
  };
}
