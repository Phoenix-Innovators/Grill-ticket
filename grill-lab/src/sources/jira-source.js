import { createSourceRecord } from './source-record.mjs';

const TYPE = 'jira_issue';

// Turns the result of the Jira read (#102) into one shared source record.
// #102 builds the verified record itself, so it is passed through unchanged.
export function fromJiraRead(result) {
  if (!result) {
    return createSourceRecord({ type: TYPE, status: 'not_checked' });
  }
  if (result.ok) {
    const record = result.data;
    if (record?.type !== TYPE || record?.status !== 'verified') {
      throw new Error('Unexpected Jira source record');
    }
    return record;
  }
  // Every failure becomes unavailable, so a restricted ticket's existence isn't revealed.
  return createSourceRecord({ type: TYPE, status: 'unavailable' });
}

// PENDING #34 APPROVAL. Rules below are the proposed version.
// Not sent: id, url, version, issueStatus.
export function filterForAI(record, userAnswers = []) {
  if (record.status !== 'verified') return { status: record.status, userAnswers };
  return {
    title: record.title,
    description: record.content,
    status: record.status,
    truncated: record.truncated === true,
    userAnswers,
  };
}
