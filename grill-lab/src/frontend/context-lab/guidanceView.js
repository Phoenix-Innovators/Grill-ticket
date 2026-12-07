/**
 * Plain functions that decide how guidance is labeled, kept apart from the visuals so they
 * can be tested without rendering anything.
 */

/**
 * How each statement kind is shown. The word always appears, so color is never the only signal.
 * Lozenge appearances come from UI Kit.
 */
export const KIND_LABELS = {
  fact: { text: 'Fact', appearance: 'success' },
  conclusion: { text: 'Conclusion', appearance: 'information' },
  proposal: { text: 'Proposal', appearance: 'discovery' },
  assumption: { text: 'Assumption', appearance: 'moved' },
  unknown: { text: 'Unknown', appearance: 'default' },
};

/** How each source status is shown. */
export const SOURCE_STATUS = {
  verified: { text: 'Verified', appearance: 'success' },
  unavailable: { text: 'Unavailable', appearance: 'removed' },
  incomplete: { text: 'Incomplete', appearance: 'moved' },
};

/** The freshness of saved guidance, from docs/ui-ux-user-flows.md "Status labels". */
export const FRESHNESS = {
  current: { text: 'Current', appearance: 'success' },
  outdated: { text: 'Outdated', appearance: 'moved' },
  unknown: { text: 'Freshness unknown', appearance: 'default' },
};

/**
 * Finds the sources a statement or step points to. An id the backend didn't describe is kept
 * as "unavailable", so nothing unexplained is shown as checked.
 *
 * @param {string[]} sourceIds
 * @param {object[]} sources The described sources from guidance.get
 */
export const sourcesFor = (sourceIds = [], sources = []) =>
  sourceIds.map(
    (id) => sources.find((source) => source.id === id) || { id, title: 'Unknown source', status: 'unavailable' }
  );

/**
 * The label to show for one statement or step.
 *
 * A Fact or Conclusion is only shown as such when at least one of its sources was verified.
 * Otherwise it keeps its word but is flagged, so an unsupported claim never looks verified.
 *
 * @returns {{text: string, appearance: string, isUnsupported: boolean}}
 */
export const labelFor = (item, sources = []) => {
  const label = KIND_LABELS[item.kind] || KIND_LABELS.unknown;
  const needsSource = item.kind === 'fact' || item.kind === 'conclusion';
  const hasVerifiedSource = sourcesFor(item.sourceIds, sources).some((s) => s.status === 'verified');
  if (needsSource && !hasVerifiedSource) {
    return { text: `${label.text}, unverified`, appearance: 'removed', isUnsupported: true };
  }
  return { ...label, isUnsupported: false };
};

/**
 * Counts the sources by status, for the "2 of 3 sources verified" line.
 */
export const sourceSummary = (sources = []) => {
  const verified = sources.filter((s) => s.status === 'verified').length;
  return { verified, total: sources.length, isPartial: verified < sources.length };
};

/**
 * Explains why confidence is lower, or returns null when nothing lowers it.
 * Covers criteria that aren't approved and sources that couldn't be fully read.
 */
export const confidenceNote = (guidance) => {
  const notApproved = guidance.criteriaStatus !== 'approved';
  const { isPartial } = sourceSummary(guidance.sources);
  if (notApproved && isPartial) {
    return "Criteria aren't approved and some sources couldn't be fully read, so confidence is lower. Treat these steps as a starting point.";
  }
  if (notApproved) {
    return "Criteria aren't approved yet, so this guidance may change once they are. Treat these steps as a starting point.";
  }
  if (isPartial) {
    return "Some sources couldn't be fully read, so parts of this guidance may be missing.";
  }
  return null;
};

// Assumptions, unknowns and Facts or Conclusions with no verified source.
const needsAttention = (item, sources) =>
  item.kind === 'assumption' || item.kind === 'unknown' || labelFor(item, sources).isUnsupported;

/**
 * What needs the reader's attention: assumptions, unknowns and any Fact or Conclusion that
 * has no verified source. Steps are checked the same way, so such a step is listed even when
 * no statement mentions it. Steps stay in the numbered list as well.
 */
export const openQuestions = (guidance) => {
  const { statements = [], payload = {} } = guidance.response;
  const fromStatements = statements.filter((s) => needsAttention(s, guidance.sources));
  const fromSteps = (payload.steps || [])
    .map((step, index) => ({ ...step, id: `step-${index + 1}`, text: `Step ${index + 1}: ${step.text}` }))
    .filter((step) => needsAttention(step, guidance.sources));
  return [...fromStatements, ...fromSteps];
};
