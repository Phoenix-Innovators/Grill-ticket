import { useCallback, useEffect, useRef, useState } from 'react';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Turns any failure into the { code, message, retryable } shape the screen shows.
const toScreenError = (error) =>
  error && error.code
    ? error
    : { code: 'UNKNOWN', message: "We couldn't reach Grill Lab.", retryable: true };

/**
 * All the behavior of Context Lab, with no visuals.
 *
 * Phases:
 *   'loading'  access and saved guidance are being checked
 *   'ready'    show the screen; `guidance` is null until the user asks for some
 *   'hidden'   access couldn't be confirmed, so nothing saved is shown
 *
 * @param {(operation: string, payload?: object) => Promise<object>} call
 *   Sends one operation from docs/backend-interfaces.md. Pass the mock or the real backend.
 * @param {{pollMs?: number, maxPolls?: number}} options How often and how long to check on AI work
 */
export const useContextLab = (call, { pollMs = 1000, maxPolls = 90 } = {}) => {
  const [phase, setPhase] = useState('loading');
  // The saved guidance from guidance.get, or null when there is none yet.
  const [guidance, setGuidance] = useState(null);
  // What is happening now: null or { action, message }.
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  // The AI job whose result we couldn't confirm, so the user can check on it later.
  const [unconfirmedJob, setUnconfirmedJob] = useState(null);

  // A ref changes immediately, unlike state, so a fast double click is caught.
  const locked = useRef(false);
  // The server issues this. Sending the same one again can't start a second AI job.
  const requestId = useRef(null);

  const send = useCallback(
    async (operation, payload) => {
      const response = await call(operation, payload);
      if (!response || !response.ok) throw toScreenError(response && response.error);
      if (response.nextRequestId) requestId.current = response.nextRequestId;
      return response.data;
    },
    [call]
  );

  // Loads saved guidance. "Not found" just means none has been made yet.
  // "Access denied" hides everything, even guidance already on screen.
  const load = useCallback(async () => {
    try {
      setGuidance(await send('guidance.get'));
      setPhase('ready');
    } catch (caught) {
      if (caught.code === 'NOT_FOUND') {
        setGuidance(null);
        setPhase('ready');
        return;
      }
      if (caught.code === 'ACCESS_DENIED') {
        setGuidance(null);
        setPhase('hidden');
      }
      throw caught;
    }
  }, [send]);

  // Runs one action at a time. Extra clicks while one is running are ignored.
  const run = async (action, message, work) => {
    if (locked.current) return;
    locked.current = true;
    setBusy({ action, message });
    setError(null);
    setNotice('');
    try {
      await work();
    } catch (caught) {
      setError({ ...toScreenError(caught), action });
    } finally {
      locked.current = false;
      setBusy(null);
    }
  };

  // Checks the AI job until it finishes. Never starts the job again on its own.
  // The job ID is kept until its outcome is known, so if a status check itself fails
  // (for example a dropped connection), the user can still check on the same job later.
  const waitForJob = async (jobId) => {
    setUnconfirmedJob(jobId);
    for (let i = 0; i < maxPolls; i += 1) {
      const job = await send('job.status', { jobId });
      if (job.state === 'succeeded') {
        setUnconfirmedJob(null);
        return;
      }
      if (job.state === 'failed') {
        setUnconfirmedJob(null);
        throw toScreenError(job.error);
      }
      if (job.state === 'unconfirmed') throw toScreenError(job.error);
      await wait(pollMs);
    }
    throw { code: 'AI_UNCONFIRMED', message: "We couldn't confirm the result.", retryable: false };
  };

  const open = () =>
    run('open', 'Checking your access and saved guidance', async () => {
      setPhase('loading');
      try {
        // Gives this screen its own request ID and says whether saved guidance exists.
        const panel = await send('panel.open');
        if (panel.guidance) {
          await load();
        } else {
          setGuidance(null);
          setPhase('ready');
        }
      } catch (caught) {
        // Access couldn't be confirmed, so show nothing that was saved.
        setGuidance(null);
        setPhase('hidden');
        throw caught;
      }
    });

  useEffect(() => {
    open();
    // Only when the panel opens, or is given a different backend.
    // eslint-disable-next-line
  }, [call]);

  /**
   * Asks for guidance. With no question it is "Get guidance" or "Request fresh review";
   * with a question it is a follow-up. Earlier guidance stays on screen until the new one is saved.
   * Resolves to true when new guidance arrived, so the follow-up box can be cleared.
   */
  const request = async (question) => {
    let arrived = false;
    const action = question ? 'followUp' : 'request';
    const message = question ? 'Looking into your question' : 'Reading the sources you can access';
    await run(action, message, async () => {
      setUnconfirmedJob(null);
      const payload = { requestId: requestId.current };
      if (question) payload.question = question;
      const { jobId } = await send('guidance.request', payload);
      await waitForJob(jobId);
      await load();
      arrived = true;
      setNotice('New guidance is ready.');
    });
    return arrived;
  };

  // After a timeout, looks once more without starting a new AI job.
  const checkAgain = () =>
    run('check', 'Checking whether the result arrived', async () => {
      const job = await send('job.status', { jobId: unconfirmedJob });
      if (job.state === 'succeeded') {
        setUnconfirmedJob(null);
        await load();
        setNotice('New guidance is ready.');
        return;
      }
      if (job.state === 'failed') {
        setUnconfirmedJob(null);
        throw toScreenError(job.error);
      }
      throw { code: 'AI_UNCONFIRMED', message: "We still couldn't confirm the result.", retryable: false };
    });

  return { phase, guidance, busy, error, notice, unconfirmedJob, open, request, checkAgain };
};
