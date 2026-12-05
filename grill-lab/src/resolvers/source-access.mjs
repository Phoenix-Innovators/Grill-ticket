// Keep denied and missing sources indistinguishable. Never read error bodies,
// which can include the requested source's title, URL, or identifier.
async function readSource(request, project) {
  try {
    const response = await request();
    if ([401, 403, 404].includes(response.status)) {
      return { status: 'unavailable' };
    }
    if (!response.ok) {
      return { status: 'unavailable' };
    }

    return { status: 'verified', data: project(await response.json()) };
  } catch {
    return { status: 'unavailable' };
  }
}

// Extract text only. Links, macros and media are never rendered or fetched.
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

function jiraFields({ fields }) {
  if (typeof fields?.summary !== 'string' || typeof fields.status?.name !== 'string'
      || typeof fields.updated !== 'string'
      || (fields.description !== null && fields.description?.type !== 'doc')) {
    throw new Error('Unexpected Jira response');
  }
  return {
    summary: fields.summary,
    description: documentText(fields.description).trim().slice(0, 12000),
    status: fields.status.name,
    updated: fields.updated,
  };
}

function confluenceFields(page) {
  const body = JSON.parse(page.body?.atlas_doc_format?.value);
  if (typeof page.title !== 'string' || body?.type !== 'doc') {
    throw new Error('Unexpected Confluence response');
  }
  return { title: page.title, body: documentText(body).trim().slice(0, 12000) };
}

function githubLinkCount(links) {
  // These are Jira remote links, which may have been added manually. Count
  // GitHub PR/commit links without exposing their titles or destination details.
  return links.filter((link) => {
    const url = link?.object?.url;
    return typeof url === 'string'
      && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(?:pull\/[1-9]\d*|commit\/[a-f\d]+)\/?(?:[?#].*)?$/i.test(url);
  }).length;
}

function failure(code, message) {
  return { ok: false, error: { code, message, retryable: false } };
}

export async function checkSources({ context, payload }, { readIssue, readLinks, readPage, pageId }) {
  if (payload !== undefined && (
    !payload || typeof payload !== 'object' || Array.isArray(payload) || Object.keys(payload).length
  )) {
    return failure('INVALID_INPUT', 'This operation takes no input.');
  }

  const issueKey = context?.extension?.issue?.key;
  if (!context?.accountId || !context.installContext
      || typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey)) {
    return failure('ACCESS_DENIED', 'Jira issue access could not be confirmed.');
  }

  // Verify issue access first. A denied or inconclusive issue read must
  // return no private sources and must not trigger reads of related sources.
  const jira = await readSource(() => readIssue(issueKey), jiraFields);
  if (jira.status !== 'verified') {
    return failure('ACCESS_DENIED', 'Jira issue access could not be confirmed.');
  }

  const [development, confluence] = await Promise.all([
    readSource(() => readLinks(issueKey), githubLinkCount),
    typeof pageId === 'string' && /^[1-9]\d*$/.test(pageId)
      ? readSource(() => readPage(pageId), confluenceFields)
      : { status: 'not_checked' },
  ]);
  return {
    ok: true,
    data: {
      sources: [
        { id: 'jira-1', type: 'jira_issue', ...jira },
        { id: 'confluence-1', type: 'confluence_page', ...confluence },
        { id: 'development-1', type: 'development_links', ...development },
        { id: 'code-1', type: 'repo_file', status: 'not_connected' },
      ],
    },
  };
}
