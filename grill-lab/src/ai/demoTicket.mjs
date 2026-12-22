// #169: the ticket the AI sees while real ticket text is not approved (docs/sec-02-data-protection.md).
// It is fixed on the server. Nothing from Jira, the screen or a payload can replace it, and nobody can
// switch it off by renaming a ticket or sending a flag. The AI's questions are therefore about THIS ticket,
// not about the one open in Jira, until Security and the AI Lead approve sending real tickets.

export const DEMO_TICKET = Object.freeze({
  title: 'Add CSV export to the project report',
  status: 'To Do',
  description: [
    'Project managers want to download the monthly project report as a CSV file.',
    'There is an Export button on the report page, but it is disabled.',
    'The file should open in Excel. Large reports must not freeze the page.',
  ].join('\n'),
});
