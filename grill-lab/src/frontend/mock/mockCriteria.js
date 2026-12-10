// Sample criteria for the pretend AI draft. All data is made up.
// Skipped Grill questions are added as open decisions, never as criteria
// (docs/ai-response-contracts.md, criteria_draft).

export const MOCK_CRITERIA = [
    { id: 'c1', text: 'The user can request a model recommendation from the ticket.', sourceIds: ['jira-1'] },
    { id: 'c2', text: 'The app explains the recommendation using capability and cost information.', sourceIds: ['jira-1'] },
    { id: 'c3', text: 'When information is missing, the app names the gap instead of inventing a reason.', sourceIds: [] },
];

export const MOCK_OPEN_DECISIONS = [{ id: 'd1', text: 'Decide how to handle unavailable models.' }];

// Statements the AI marked as assumptions (kind "assumption" in the shared envelope).
export const MOCK_ASSUMPTIONS = [{ id: 's1', text: 'Cost information is available for every recommended model.' }];