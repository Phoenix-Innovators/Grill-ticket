// The kinds of sources Grill Lab can read.
// Names follow docs/backend-interfaces.md and BE-08 (#8), plus forge_doc for official Forge docs.
export const SOURCE_TYPES = [
  'jira_issue',
  'confluence_page',
  'development_links',
  'repo_file',
  'forge_doc',
];

// What happened when Grill Lab tried to read a source.
// Names follow docs/backend-interfaces.md and BE-08 (#8).
export const SOURCE_STATUSES = [
  'verified',      // read successfully
  'unavailable',   // missing or no access; kept as one so a restricted source's existence isn't revealed
  'not_checked',   // not looked at this time
  'not_connected', // no connection set up yet, like repository files
];

// Builds one source record in the shared format used for every type in SOURCE_TYPES.
// Throws an error if the type or status isn't in the lists above.
// Only a verified source keeps its title, URL, version and content.
export function createSourceRecord({ id, type, status, title, url, version, content }) {
  if (!SOURCE_TYPES.includes(type)) {
    throw new Error('Unknown source type');
  }
  if (!SOURCE_STATUSES.includes(status)) {
    throw new Error('Unknown source status');
  }
  if (status !== 'verified') {
    return { id, type, status };
  }
  return { id, type, status, title, url, version, content };
}
