/**
 * Made-up Context Lab guidance for building and testing the screen without a live AI.
 *
 * `response` follows the `guidance` type in docs/ai-response-contracts.md: the AI sets
 * statements, source ids and the payload. `sources` is what the backend adds afterwards
 * (title, link, version and status), following docs/backend-interfaces.md.
 */

/** Every source the pretend backend can read for the sample ticket. */
export const MOCK_SOURCES = [
  {
    id: 'ticket-1',
    type: 'ticket',
    title: 'Ticket requirements',
    link: 'https://example.atlassian.net/browse/PI-42',
    version: '2026-12-01T10:00:00Z',
    status: 'verified',
    excerpt: 'Bug and Story tickets each map to a task type.',
  },
  {
    id: 'page-1',
    type: 'page',
    title: 'Model pricing page',
    link: 'https://example.atlassian.net/wiki/spaces/GL/pages/123',
    version: '7',
    status: 'verified',
    excerpt: 'Each model lists its cost per thousand tokens and its average response time.',
  },
  {
    id: 'code-1',
    type: 'code',
    title: 'recommend.js',
    link: 'https://github.com/example/grill-lab/blob/main/src/recommend.js',
    version: 'a1b2c3d',
    status: 'verified',
    excerpt: 'export const recommend = (ticket, models) => models.filter(fitsTask(ticket));',
  },
  {
    id: 'test-1',
    type: 'test',
    title: 'recommend.test.js',
    link: 'https://github.com/example/grill-lab/blob/main/test/recommend.test.js',
    version: 'a1b2c3d',
    status: 'verified',
    excerpt: "test('picks the cheapest model that fits')",
  },
];

/**
 * Builds one sample guidance response.
 *
 * @param {object} options
 * @param {'approved'|'not_approved'} options.criteriaStatus Must match what the backend sent the AI
 * @param {string} [options.question] A follow-up question, answered with an extra statement
 * @param {boolean} [options.minimal] Leaves out the optional parts: no statements, examples or sources
 */
export const buildMockGuidance = ({ criteriaStatus, question, minimal = false }) => {
  if (minimal) {
    return {
      schemaVersion: '1',
      profile: 'technical_analysis',
      type: 'guidance',
      statements: [],
      sources: [],
      payload: {
        criteriaStatus,
        steps: [
          {
            text: 'Write down what "done" means for this ticket before choosing an approach.',
            kind: 'proposal',
            sourceIds: [],
          },
        ],
        codeExamples: [],
        verification: ['Ask the ticket reporter to confirm the definition of done.'],
      },
    };
  }

  const statements = [
    {
      id: 's1',
      kind: 'fact',
      text: 'The ticket already maps Bug and Story to task types.',
      sourceIds: ['ticket-1'],
    },
    {
      id: 's2',
      kind: 'conclusion',
      text: 'Recommendations can reuse the existing filter in recommend.js.',
      sourceIds: ['code-1', 'test-1'],
    },
    {
      id: 's3',
      kind: 'assumption',
      text: 'The model list is small enough to filter on every request.',
      sourceIds: [],
    },
    {
      id: 's4',
      kind: 'unknown',
      text: 'No source says what to show when no model fits.',
      sourceIds: [],
    },
  ];

  if (question) {
    statements.push({
      id: 's5',
      kind: 'proposal',
      text: `About "${question}": start with the fallback in step 2, then add detail once the team agrees on it.`,
      sourceIds: [],
    });
  }

  return {
    schemaVersion: '1',
    profile: 'technical_analysis',
    type: 'guidance',
    statements,
    sources: [{ id: 'ticket-1' }, { id: 'page-1' }, { id: 'code-1' }, { id: 'test-1' }],
    payload: {
      criteriaStatus,
      steps: [
        {
          text: 'Agree on the recommendation inputs: task type, capabilities and cost.',
          kind: 'proposal',
          sourceIds: ['page-1'],
        },
        {
          text: 'Define a safe fallback. If no model fits, say what is unavailable.',
          kind: 'assumption',
          sourceIds: [],
        },
        {
          text: "Reuse the ticket's issue type. Bug and Story already map to task types.",
          kind: 'fact',
          sourceIds: ['ticket-1'],
        },
        {
          text: 'Extend the existing filter in recommend.js rather than writing a new one.',
          kind: 'conclusion',
          sourceIds: ['code-1', 'test-1'],
        },
      ],
      codeExamples: [
        {
          language: 'javascript',
          code: "if (!models.length) {\n  return { gap: 'No model fits this ticket.' };\n}",
          note: 'Example only. The gap field is not in the codebase yet.',
        },
      ],
      verification: [
        'Test a ticket with a clear model fit.',
        'Test a ticket with missing inputs and confirm the gap shows.',
        'Run recommend.test.js and confirm the existing tests still pass.',
      ],
    },
  };
};
