export const MAX_CHARS = 12000;

// The only function that knows #102's output shape.
// Update this one function when #102 merges.
export function fromJiraRead(result) {
  if (!result) return { type: 'jira', status: 'not_checked' };

  if (!result.ok) {
    if (result.reason === 'not_connected') return { type: 'jira', status: 'not_connected' };
    // denied and not_found return the same record, so existence isn't leaked
    return { type: 'jira', id: result.id, status: 'unavailable' };
  }

  const { id, key, fields } = result.issue;
  const text = adfToText(fields.description);
  const truncated = text.length > MAX_CHARS;

  return {
    type: 'jira',
    id,
    title: fields.summary,
    url: `https://YOUR-SITE.atlassian.net/browse/${key}`, // PLACEHOLDER until #102 merges
    version: fields.updated,
    status: 'verified',
    content: truncated ? text.slice(0, MAX_CHARS) : text,
    truncated,
  };
}

// Turn Jira's structured description (ADF) into plain text
export function adfToText(node) {
  if (!node) return '';
  if (typeof node === 'string') return node;
  if (node.type === 'text') return node.text ?? '';
  const parts = (node.content ?? []).map(adfToText);
  return node.type === 'doc' ? parts.join('\n') : parts.join('');
}

// PENDING #34 APPROVAL. Rules below are the proposed version.
export function filterForAI(record, userAnswers = []) {
  if (record.status !== 'verified') return { status: record.status, userAnswers };
  return {
    title: record.title,
    description: record.content,
    status: record.status,
    truncated: record.truncated,
    userAnswers,
  };
}
