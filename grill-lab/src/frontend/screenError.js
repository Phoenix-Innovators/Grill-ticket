// Backend failures and thrown bridge errors may carry private diagnostics.
// Only local copy and known control codes may reach screen state.
const messages = new Map([
  ['ACCESS_DENIED', 'Ticket access could not be confirmed.'],
  ['AI_FAILED', 'AI could not complete this request.'],
  ['AI_UNAVAILABLE', 'AI is unavailable.'],
  ['AI_LIMIT_REACHED', 'The AI usage limit has been reached.'],
  ['AI_UNCONFIRMED', 'We could not confirm the AI result.'],
  ['CONFLICT', 'Your session changed. Reload to continue.'],
  ['INVALID_INPUT', 'Check your input and try again.'],
  ['NOT_ALLOWED', 'You do not have access to this operation.'],
  ['NOT_CONNECTED', 'Allow Grill Lab to access Jira to continue.'],
  ['NOT_FOUND', 'The requested item could not be found.'],
  ['SAVE_FAILED', 'Your changes could not be saved.'],
  ['SOURCE_UNAVAILABLE', 'The ticket could not be read.'],
]);

export function toScreenError(error) {
  const code = error?.code;
  if (!messages.has(code)) {
    return { code: 'UNKNOWN', message: "We couldn't reach Grill Lab.", retryable: true };
  }
  return { code, message: messages.get(code), retryable: error.retryable === true };
}
