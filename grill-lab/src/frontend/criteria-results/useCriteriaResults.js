import { toScreenError } from '../screenError.js';
import { useCallback, useEffect, useRef, useState } from 'react';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// How long the screen waits for an AI job: the job's 2-minute limit (src/ai/limits.js), plus time
// waiting in the queue, plus a margin. Measured by the clock, because each check also takes time.
const AI_WAIT_MS = 210 * 1000;

/**
 * v1 results: the AI's suggested acceptance criteria and open questions, read-only.
 * Saved results are loaded as they are; the AI is only asked when there are none yet.
 * Editing and approving are v2.
 *
 * @param {(operation: string, payload?: object) => Promise<object>} call
 *   Sends one operation from docs/backend-interfaces.md. Pass the mock or the real backend.
 * @param {{pollMs?: number, maxPolls?: number, maxWaitMs?: number}} options
 */
export const useCriteriaResults = (call, { pollMs = 1000, maxPolls = 400, maxWaitMs = AI_WAIT_MS } = {}) => {
    // 'loading' until access and saved results are checked, then 'ready' or 'blocked'.
    const [phase, setPhase] = useState('loading');
    const [canEdit, setCanEdit] = useState(false);
    const [sessionId, setSessionId] = useState(null);
    // null, or { criteria, openDecisions, assumptions } from criteria.getDraft.
    const [results, setResults] = useState(null);
    const [busy, setBusy] = useState(null);
    const [error, setError] = useState(null);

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

    const waitForJob = async (jobId) => {
        const startedAt = Date.now();
        for (let i = 0; i < maxPolls && Date.now() - startedAt < maxWaitMs; i += 1) {
            const job = await send('job.status', { jobId });
            if (job.state === 'succeeded') return job.result;
            if (job.state === 'failed' || job.state === 'unconfirmed') throw toScreenError(job.error);
            await wait(pollMs);
        }
        throw { code: 'AI_UNCONFIRMED', message: "We couldn't confirm the results.", retryable: false };
    };

    // Runs one action at a time. Extra clicks while one is running are ignored.
    const run = async (action, message, work) => {
        if (locked.current) return;
        locked.current = true;
        setBusy({ action, message });
        setError(null);
        try {
            await work();
        } catch (caught) {
            const screenError = toScreenError(caught);
            // Access was refused: hide the saved results, so nothing private stays on screen (#118).
            if (screenError.code === 'ACCESS_DENIED') {
                setResults(null);
                setCanEdit(false);
                setPhase('blocked');
            }
            // A failure while writing results is a 'write' failure, even when it happened while opening.
            setError({ ...screenError, action: caught?.action === 'write' ? 'write' : action });
        } finally {
            locked.current = false;
            setBusy(null);
        }
    };

    const writeResults = async (forSessionId) => {
        setBusy({ action: 'write', message: 'Writing results from your answers' });
        const { jobId } = await send('criteria.draft', { sessionId: forSessionId, requestId: requestId.current });
        await waitForJob(jobId);
        // Read the draft of the session that was just used, not whichever session is newest.
        setResults(await send('criteria.getDraft', { sessionId: forSessionId }));
    };

    const open = () =>
        run('open', 'Loading results', async () => {
            setPhase('loading');
            let panel;
            try {
                panel = await send('panel.open');
            } catch (caught) {
                // Access couldn't be confirmed, so show nothing that was saved.
                setResults(null);
                setPhase('blocked');
                throw caught;
            }
            setCanEdit(panel.canEdit);
            const panelSessionId = panel.session ? panel.session.id : null;
            setSessionId(panelSessionId);

            let saved = null;
            try {
                saved = await send('criteria.getDraft');
            } catch (caught) {
                if (caught.code !== 'NOT_FOUND') throw caught;
            }
            setResults(saved);
            setPhase('ready');

            // Ask the AI only when nothing is saved yet, and only for someone who can edit the ticket.
            if (!saved && panel.canEdit && panelSessionId) {
        try {
          await writeResults(panelSessionId);
        } catch (caught) {
          // Marked as 'write' so the screen offers Try again.
          throw { ...toScreenError(caught), action: 'write' };
        }
      }
        });

    useEffect(() => {
        open();
        // Only when the screen opens, or is given a different backend.
        // eslint-disable-next-line
    }, [call]);

    // After a failed AI call. The Grill session is untouched.
    const retry = () => {
        if (!canEdit || !sessionId) return Promise.resolve();
        return run('write', 'Writing results from your answers', () => writeResults(sessionId));
    };

    return { phase, canEdit, sessionId, results, busy, error, open, retry };
};