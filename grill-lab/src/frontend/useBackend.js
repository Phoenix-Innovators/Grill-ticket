import { useEffect, useState } from 'react';

/**
 * Reads the Jira context, then builds the function the panel uses to call the backend.
 * If reading the context fails, `failed` is true and `retry` tries again,
 * so the panel shows an error instead of loading forever.
 *
 * @param {() => Promise<object>} getContext Usually view.getContext from @forge/bridge
 * @param {(context: object) => Function} createCall Builds the backend call from the context
 * @returns {{call: Function|null, failed: boolean, retry: () => void}}
 */
export const useBackend = (getContext, createCall) => {
  // Kept in state so the same backend is used for as long as the panel is open.
  const [call, setCall] = useState(null);
  const [failed, setFailed] = useState(false);
  // Changing this number runs the effect again.
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    // Ignores a late result if the panel closed or a retry started.
    let isCurrent = true;
    setFailed(false);
    getContext()
      .then((context) => {
        const newCall = createCall(context);
        // The extra arrow stops React from running newCall as a state updater.
        if (isCurrent) setCall(() => newCall);
      })
      .catch(() => {
        if (isCurrent) setFailed(true);
      });
    return () => {
      isCurrent = false;
    };
    // Runs once when the panel opens and again on each retry. getContext and createCall are
    // left out on purpose: a caller passing new functions on every render would loop forever.
    // eslint-disable-next-line
  }, [attempt]);

  return { call, failed, retry: () => setAttempt((number) => number + 1) };
};
