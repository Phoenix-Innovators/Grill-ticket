import { toScreenError } from '../screenError.js';
import { useCallback, useEffect, useRef, useState } from 'react';

const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// How long the screen waits for an AI job: the job's 2-minute limit (src/ai/limits.js), plus time
// waiting in the queue, plus a margin. Measured by the clock, because each check also takes time.
const AI_WAIT_MS = 210 * 1000;

/**
 * All the behavior of a Grill session, with no visuals.
 *
 * @param {(operation: string, payload?: object) => Promise<object>} call
 *   Sends one operation from docs/backend-interfaces.md. Pass the mock or the real backend.
 * @param {{pollMs?: number, maxPolls?: number, maxWaitMs?: number}} options How often and how long to check on AI work
 */
export const useGrillSession = (call, { pollMs = 1000, maxPolls = 400, maxWaitMs = AI_WAIT_MS } = {}) => {
  // 'loading' until access and saved work are checked, then 'ready' or 'blocked'.
  const [phase, setPhase] = useState('loading');
  const [canEdit, setCanEdit] = useState(false);
  const [session, setSession] = useState(null);
  // False until the user clicks Start or Continue in this visit. Nothing runs before that.
  const [entered, setEntered] = useState(false);
  // What is happening now: null or { action, message }.
  const [busy, setBusy] = useState(null);
  const [error, setError] = useState(null);
  const [notice, setNotice] = useState('');
  // An earlier question opened again: null or { question, previousAnswer }.
  const [revisiting, setRevisiting] = useState(null);
  // Unsent answers and follow-up replies, kept per question so errors never lose them.
  const [drafts, setDrafts] = useState({});
  const [replies, setReplies] = useState({});
  // True after a change is saved until the session is loaded again. Until then the question
  // on screen may be out of date, so it can't be answered, skipped or asked about.
  const [needsReload, setNeedsReload] = useState(false);
  // True when questions come from the AI (panel.open says so), false for the sample questions.
  const [aiMode, setAiMode] = useState(false);
  // #177: true when the AI reads this ticket, false when it uses the built-in sample ticket.
  const [aiRealTickets, setAiRealTickets] = useState(false);
  // True when the AI's last turn said it knows enough to draft criteria, so it asked no new question.
  const [readyToDraft, setReadyToDraft] = useState(false);

  // A ref changes immediately, unlike state, so a fast double click is caught.
  const locked = useRef(false);
  // The server issues this. Sending the same one again can't save twice.
  const requestId = useRef(null);
  // The AI job the screen last waited for. If the wait timed out, "Check again" looks at it once more.
  const lastJobId = useRef(null);

  const send = useCallback(
    async (operation, payload) => {
      const response = await call(operation, payload);
      if (!response || !response.ok) throw toScreenError(response && response.error);
      if (response.nextRequestId) requestId.current = response.nextRequestId;
      return response.data;
    },
    [call]
  );

  const load = useCallback(
    async (sessionId) => {
      setSession(await send('session.get', { sessionId }));
      setNeedsReload(false);
    },
    [send]
  );

  const waitForJob = async (jobId) => {
    const startedAt = Date.now();
    for (let i = 0; i < maxPolls && Date.now() - startedAt < maxWaitMs; i += 1) {
      const job = await send('job.status', { jobId });
      if (job.state === 'succeeded') return job.result;
      if (job.state === 'failed' || job.state === 'unconfirmed') throw toScreenError(job.error);
      await wait(pollMs);
    }
    throw { code: 'AI_UNCONFIRMED', message: "We couldn't confirm the result.", retryable: false };
  };

  // Runs one action at a time. Extra clicks while one is running are ignored.
  const run = async (action, message, work) => {
    if (locked.current) return;
    locked.current = true;
    setBusy({ action, message });
    setError(null);
    setNotice('');
    try {
      await work((nextMessage) => setBusy({ action, message: nextMessage }));
    } catch (caught) {
      const screenError = toScreenError(caught);
      // Access was refused (for example, edit access was removed while the panel was open).
      // Hide everything that was saved or typed, so nothing private stays on screen (#118).
      if (screenError.code === 'ACCESS_DENIED') forgetSavedWork();
      setError({ ...screenError, action });
    } finally {
      locked.current = false;
      setBusy(null);
    }
  };

  // Removes the session, unsent text and replies from the screen and shows the blocked state.
  // Nothing is deleted: it all comes back once access is confirmed again.
  const forgetSavedWork = () => {
    setSession(null);
    setDrafts({});
    setReplies({});
    setRevisiting(null);
    setNeedsReload(false);
    setEntered(false);
    setCanEdit(false);
    setPhase('blocked');
    lastJobId.current = null;
  };

  // Waits for the AI, then shows the saved session even if the AI failed,
  // because the user's answer or skip was saved before the AI started.
  const finishWithJob = async (jobId, sessionId) => {
    lastJobId.current = jobId;
    setReadyToDraft(false);
    try {
      const result = await waitForJob(jobId);
      setReadyToDraft(Boolean(result && result.offerDraft));
    } finally {
      await load(sessionId);
    }
  };

  const open = () =>
    run('open', 'Checking your access and saved work', async () => {
      setPhase('loading');
      try {
        const panel = await send('panel.open');
        setCanEdit(panel.canEdit);
        setAiMode(Boolean(panel.aiMode));
        setAiRealTickets(Boolean(panel.aiRealTickets));
        if (panel.session && panel.canEdit) {
          await load(panel.session.id);
        } else {
          // Without edit access (or with no saved session), nothing from an earlier load may stay.
          setSession(null);
          setDrafts({});
          setReplies({});
          setRevisiting(null);
        }
        setPhase('ready');
      } catch (caught) {
        // Access couldn't be confirmed, so show nothing that was saved.
        forgetSavedWork();
        throw caught;
      }
    });

  useEffect(() => {
    open();
    // Only when the panel opens, or is given a different backend.
    // eslint-disable-next-line
  }, [call]);

  const start = () =>
    run('start', aiMode ? 'The AI is preparing your question. This can take up to a minute.' : 'Preparing your question', async () => {
      const { sessionId, jobId } = await send('session.start', { requestId: requestId.current });
      setEntered(true);
      await finishWithJob(jobId, sessionId);
    });

  // Also closes a revisited question, whose wording may be out of date. It can be opened again.
  const refresh = () =>
    run('refresh', 'Loading the latest', async () => {
      const loaded = await send('session.get', { sessionId: session.id });
      setSession(loaded);
      setNeedsReload(false);
      setRevisiting(null);
      // The wait for the AI may have timed out while the AI was saying "ready to draft". That has no
      // question to show, so ask the job once more.
      if (aiMode && !loaded.question && !readyToDraft && lastJobId.current) {
        const job = await send('job.status', { jobId: lastJobId.current });
        if (job.state === 'succeeded') setReadyToDraft(Boolean(job.result && job.result.offerDraft));
      }
    });

  // Why the question is blocked after a save: null (it isn't), 'waiting' (the answer or skip
  // was saved and the next question is still being prepared), or 'failed' (loading it failed).
  let reloadState = null;
  if (needsReload) {
    const isWaiting = busy && (busy.action === 'answer' || busy.action === 'skip');
    reloadState = isWaiting ? 'waiting' : 'failed';
  }

  const activeQuestion = revisiting ? revisiting.question : session && session.question;

  const setDraft = (questionId, text) => setDrafts((all) => ({ ...all, [questionId]: text }));

  const respond = (action, operation, message, savedMessage, extra) => {
    if (needsReload) return Promise.resolve();
    return run(action, message, async (update) => {
      const questionId = activeQuestion.id;
      const { version, jobId } = await send(operation, {
        sessionId: session.id,
        questionId,
        version: session.version,
        requestId: requestId.current,
        ...extra,
      });
      setSession((previous) => ({ ...previous, version }));
      setNeedsReload(true);
      setDraft(questionId, undefined);
      update(aiMode
        ? `${savedMessage} The AI is preparing the next question. This can take up to a minute.`
        : `${savedMessage} Looking for the next question`);
      try {
        await finishWithJob(jobId, session.id);
      } finally {
        setRevisiting(null);
      }
      setNotice(savedMessage);
    });
  };

  const answer = (text) =>
    respond('answer', 'session.answer', 'Sending your answer', 'Answer saved.', { answer: text });

  const skip = () =>
    respond('skip', 'session.skip', 'Skipping this question', 'Question skipped. It stays unresolved.');

  const revisit = (questionId) =>
    needsReload ? Promise.resolve() : run('revisit', 'Opening the question', async () => {
      const data = await send('session.revisit', {
        sessionId: session.id,
        questionId,
        version: session.version,
      });
      setSession((previous) => ({ ...previous, version: data.version }));
      setRevisiting({ question: data.question, previousAnswer: data.previousAnswer });
      setEntered(true);
    });

  const cancelRevisit = () => {
    if (locked.current) return;
    setRevisiting(null);
    setError(null);
  };

  // Resolves to true when the reply arrived, so the box can be cleared.
  const askFollowUp = async (text) => {
    if (needsReload) return false;
    let replied = false;
    await run('followUp', 'Asking about this question', async () => {
      const questionId = activeQuestion.id;
      const { jobId } = await send('session.followUp', {
        sessionId: session.id,
        questionId,
        text,
        requestId: requestId.current,
      });
      const { payload } = await waitForJob(jobId);
      setReplies((all) => ({ ...all, [questionId]: { asked: text, reply: payload.reply } }));
      replied = true;
      // The AI may have reworded the question, so always load it again. If that fails,
      // block the question until it loads, so no one answers wording they didn't see.
      try {
        if (revisiting) {
          const data = await send('session.revisit', {
            sessionId: session.id,
            questionId,
            version: session.version,
          });
          setSession((previous) => ({ ...previous, version: data.version }));
          setRevisiting((previous) => ({ ...previous, question: data.question }));
        } else {
          await load(session.id);
        }
      } catch (caught) {
        setNeedsReload(true);
        throw caught;
      }
    });
    return replied;
  };

  // The contract uses the same operation to pause and to end. Both keep all work.
  const leave = (action, message, doneMessage) =>
    run(action, message, async () => {
      const { status, version } = await send('session.pause', {
        sessionId: session.id,
        version: session.version,
      });
      setSession((previous) => ({ ...previous, status, version }));
      setRevisiting(null);
      setEntered(false);
      setNotice(doneMessage);
    });

  const pause = () => leave('pause', 'Pausing', 'Grill session paused. Your progress is saved.');
  const end = () => leave('end', 'Ending', 'Grill session ended. Your work is kept.');

  // v1 Finish: mark the session complete, then run onComplete (opens results).
  const finish = (onComplete) =>
    run('finish', 'Finishing your session', async () => {
      await send('session.finish', {
        sessionId: session.id,
        version: session.version,
        requestId: requestId.current,
      });
      setRevisiting(null);
      setEntered(true);
      await load(session.id);
      setNotice('Grill session complete.');
      if (onComplete) onComplete();
    });

  return {
    phase, canEdit, session, entered, busy, error, notice, revisiting, activeQuestion, drafts, replies,
    needsReload, reloadState, aiMode, aiRealTickets, readyToDraft,
    open, start, refresh, answer, skip, revisit, cancelRevisit, askFollowUp, pause, end, finish, setDraft,
  };
};
