// #169: AI settings, read from Forge variables when a job runs or a resolver is called
// (never from the screen or a payload).
//
// AI_ENABLED   'true' turns the real AI on. Anything else keeps the fixed placeholder questions and
//              criteria, so a missing or misspelled variable falls back to the safe, working behaviour.
//
// AI_REAL_TICKETS  #177: 'true' sends the open ticket's title and description (read as the user, filtered,
//              at most 12,000 characters) instead of the fixed demo ticket. Anything else keeps the demo
//              ticket. Only takes effect with AI_ENABLED. Approved by Security on Dec 22, 2026 (#177).

export const aiConfig = (env = process.env) => ({
  enabled: env.AI_ENABLED === 'true',
  realTickets: env.AI_ENABLED === 'true' && env.AI_REAL_TICKETS === 'true',
});
