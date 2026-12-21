import { createMockCriteriaBackend } from './mock/mockCriteriaBackend.js';
import { createBrowserStorage, createMockGrillBackend } from './mock/mockGrillBackend.js';
import { createMockGuidanceBackend } from './mock/mockGuidanceBackend.js';

/**
 * Builds the function the panel uses to call the backend (operations in docs/backend-interfaces.md).
 *
 * Live (#118): the Grill session, results and their jobs go to the Forge resolvers through `invoke`.
 * Context Lab guidance has no resolvers yet (v2, #61), so `guidance.*` operations and their
 * "guide-job" job ids stay on the browser mock. Every other operation is passed straight to `invoke`.
 *
 * Mock: everything runs in the browser, so the screens can be tried without Forge SQL.
 *
 * @param {object} context The Forge context from view.getContext()
 * @param {object} options
 * @param {boolean} options.useMock True to run everything on the browser mocks
 * @param {(operation: string, payload?: object) => Promise<object>} options.invoke Usually invoke from @forge/bridge
 * @param {(key: string) => {load: Function, save: Function}} [options.createStorage] Browser storage, replaceable in tests
 */
export const createCall = ({ accountId, extension }, { useMock, invoke, createStorage = createBrowserStorage }) => {
  // One saved mock session, results and guidance per person and ticket.
  const key = `grill-lab-mock:${accountId}:${extension.issue.id}`;
  const guidanceStorage = createStorage(`${key}:guidance`);

  if (!useMock) {
    // Each call is sent to the resolver with the same name. The extra arrow keeps
    // the guidance mock from passing anything but the operation and payload.
    const live = (operation, payload) => invoke(operation, payload);
    return createMockGuidanceBackend({ base: live, storage: guidanceStorage });
  }

  const grill = createMockGrillBackend({ storage: createStorage(key) });
  const criteria = createMockCriteriaBackend({ base: grill, storage: createStorage(`${key}:criteria`) });
  return createMockGuidanceBackend({ base: criteria, storage: guidanceStorage });
};
