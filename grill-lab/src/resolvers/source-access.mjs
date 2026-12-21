import { createSourceRecord } from '../sources/source-record.mjs';

function failure(code, message, retryable = false) {
  return { ok: false, error: { code, message, retryable } };
}

function accessDenied() {
  return failure('ACCESS_DENIED', 'Jira issue access could not be confirmed.');
}

// #162: the user hasn't allowed Grill Lab to access Jira as them yet. Consent is per user,
// not per ticket, so this says nothing about whether a ticket exists.
function notConnected() {
  return failure('NOT_CONNECTED', 'Allow Grill Lab to access Jira to continue.');
}

function unavailable() {
  return failure('SOURCE_UNAVAILABLE', 'The Jira issue could not be read. Try again.', true);
}

// Jira descriptions are Atlassian Document Format. Read text and line breaks
// without dereferencing links or returning attributes, such as mention IDs.
function documentText(node) {
  if (node?.type === 'text' && typeof node.text === 'string') {
    return node.text;
  }
  if (node?.type === 'hardBreak') {
    return '\n';
  }
  const text = Array.isArray(node?.content) ? node.content.map(documentText).join('') : '';
  return ['paragraph', 'heading', 'listItem', 'codeBlock', 'tableRow'].includes(node?.type)
    ? text + '\n'
    : text;
}

function normalizeIssue({ id, fields }) {
  const issueStatus = fields?.status?.name;
  const description = fields?.description;
  if (typeof id !== 'string' || !/^\d+$/.test(id)
      || typeof fields?.summary !== 'string' || !fields.summary.trim()
      || typeof issueStatus !== 'string' || !issueStatus.trim()
      || (description !== null && (description?.type !== 'doc' || !Array.isArray(description.content)))) {
    throw new Error('Unexpected Jira response');
  }

  return {
    ...createSourceRecord({
      id: `jira-${id}`,
      type: 'jira_issue',
      status: 'verified',
      title: fields.summary,
      version: typeof fields.updated === 'string' && fields.updated.trim() ? fields.updated : undefined,
      content: documentText(description).trim(),
    }),
    issueStatus,
  };
}

// Accept only Forge resolver context. A fresh asUser read is the permission
// check on every call. Session-level edit and ownership rules belong to #64.
export function createJiraIssueReader(api, route) {
  return async function readJiraIssueSource(context) {
    const issueKey = context?.extension?.issue?.key;
    if (typeof context?.accountId !== 'string' || !context.accountId
        || typeof context.installContext !== 'string' || !context.installContext
        || typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) {
      return accessDenied();
    }

    try {
      const response = await api.asUser().requestJira(
        route`/rest/api/3/issue/${issueKey}?fields=summary,description,status,updated`,
      );
      if ([401, 403, 404].includes(response.status)) {
        return accessDenied();
      }
      if (!response.ok) {
        return unavailable();
      }
      return { ok: true, data: normalizeIssue(await response.json()) };
    } catch (error) {
      // Forge throws for a missing user grant (#162): Jira isn't connected for this user yet.
      return error?.name === 'NEEDS_AUTHENTICATION_ERR' ? notConnected() : unavailable();
    }
  };
}

export async function checkSources({ context, payload }, readJiraIssueSource) {
  if (payload !== undefined && (
    !payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length
  )) {
    return failure('INVALID_INPUT', 'This operation takes no input.');
  }

  const result = await readJiraIssueSource(context);
  return result.ok ? { ok: true, data: { sources: [result.data] } } : result;
}
