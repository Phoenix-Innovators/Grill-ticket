// #169: AI settings, read from Forge variables when a job runs or a resolver is called
// (never from the screen or a payload).
//
// AI_ENABLED   'true' turns the real AI on. Anything else keeps the fixed placeholder questions and
//              criteria, so a missing or misspelled variable falls back to the safe, working behaviour.
//
// There is deliberately no switch for real ticket text. SEC-02 (docs/sec-02-data-protection.md) says free
// external models get server-side synthetic fixtures only, until Security and the AI Lead confirm a policy.

export const aiConfig = (env = process.env) => ({
  enabled: env.AI_ENABLED === 'true',
});
