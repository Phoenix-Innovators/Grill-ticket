import { createSourceRecord } from './source-record.mjs';

const TYPE = 'jira_issue';

// The only function that knows #102's output shape.
// Update this one function when #102 merges.
// Statuses, redaction and the size limit come from the shared record (#110).
export function fromJiraRead(result) {
  if (!result) {
    return createSourceRecord({ type: TYPE, status: 'not_checked' });
  }

  if (!result.ok) {
    if (result.reason === 'not_connected') {
      return createSourceRecord({ type: TYPE, status: 'not_connected' });
    }
    // denied and not_found both become unavailable, so a restricted ticket's existence isn't revealed
    return createSourceRecord({ id: result.id, type: TYPE, status: 'unavailable' });
  }

  const { id, key, fields = {} } = result.issue;
  return createSourceRecord({
    id,
    type: TYPE,
    status: 'verified',
    title: fields.summary,
    url: `https://YOUR-SITE.atlassian.net/browse/${key}`, // PLACEHOLDER until #102 merges
    version: fields.updated,
    content: adfToText(fields.description),
  });
}

// Turn Jira's structured description (ADF) into plain text.
// Block nodes (paragraphs, lists, list items) go on separate lines; line breaks are kept.
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  if (node.type === 'hardBreak') return '\n';
  const children = node.content ?? [];
  const hasBlocks = children.some((child) => child.content);
  return children.map(adfToText).join(hasBlocks ? '\n' : '');
}

// PENDING #34 APPROVAL. Rules below are the proposed version.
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
