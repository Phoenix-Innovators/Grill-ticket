import sql from '@forge/sql';
import { ensureSchemaReady } from './status.js';

export class StoreError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

function toDomainSession(row, questionRows) {
  let clarity = {};
  try {
    clarity = typeof row.clarity_json === 'string' ? JSON.parse(row.clarity_json) : (row.clarity_json || {});
  } catch {
    clarity = {};
  }

  return {
    id: row.session_id,
    sessionId: row.session_id,
    siteId: row.site_id,
    ticketKey: row.ticket_key,
    ownerAccountId: row.owner_account_id,
    status: row.status,
    currentQuestionId: row.current_question_id,
    deletedAt: row.deleted_at ?? null,
    expiresAt: row.expires_at ?? null,
    clarity,
    // Forge SQL can return numbers as strings, so convert them before comparing versions.
    version: Number(row.version),
    questions: (questionRows || []).map((q) => ({
      id: q.question_id,
      ordinal: Number(q.ordinal),
      text: q.question_text,
      why: q.why_text || '',
      state: q.state,
      answer: q.answer_text ?? null,
    })),
  };
}

export async function findActiveOrPausedSession({ siteId, ticketKey, ownerAccountId }, deps) {
  await ensureSchemaReady(deps);
  const res = await sql
    
    .prepare(
      `SELECT * FROM grill_sessions
       WHERE site_id = ? AND ticket_key = ? AND owner_account_id = ?
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP(3))
         AND status IN ('active', 'paused')
       ORDER BY updated_at DESC LIMIT 1`
    )

    .bindParams(siteId, ticketKey, ownerAccountId)
    .execute();

  const row = res?.rows?.[0];
  if (!row) return null;
  const questions = await loadQuestions(row.session_id);
  return toDomainSession(row, questions);
}

/** The caller's most recent session for this ticket, in any status (including complete), or null. */
export async function findLatestSession({ siteId, ticketKey, ownerAccountId }, deps) {
  await ensureSchemaReady(deps);
  const res = await sql
   
    .prepare(
      `SELECT * FROM grill_sessions
       WHERE site_id = ? AND ticket_key = ? AND owner_account_id = ?
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP(3))
       ORDER BY updated_at DESC LIMIT 1`
    )

    .bindParams(siteId, ticketKey, ownerAccountId)
    .execute();

  const row = res?.rows?.[0];
  if (!row) return null;
  const questions = await loadQuestions(row.session_id);
  return toDomainSession(row, questions);
}



export async function getSessionById(
  { sessionId, siteId, ticketKey, ownerAccountId },
  deps
) {
  await ensureSchemaReady(deps);
  if (
    typeof siteId !== 'string' || !siteId ||
    typeof ticketKey !== 'string' || !ticketKey ||
    typeof ownerAccountId !== 'string' || !ownerAccountId
  ) {
    throw new StoreError('NOT_FOUND', 'Session not found');
  }

  const res = await sql
    .prepare(
      `SELECT * FROM grill_sessions
       WHERE session_id = ?
         AND site_id = ?
         AND ticket_key = ?
         AND owner_account_id = ?
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP(3))
       LIMIT 1`
    )
    .bindParams(sessionId, siteId, ticketKey, ownerAccountId)
    .execute();

  const row = res?.rows?.[0];

  if (!row) {
    throw new StoreError('NOT_FOUND', 'Session not found');
  }

  const questions = await loadQuestions(row.session_id);

  return toDomainSession(row, questions);
}


export async function createSession(session, deps) {
  await ensureSchemaReady(deps);
  const questions = session.questions || [];
  const currentQuestionId = session.currentQuestionId ?? questions[0]?.id ?? null;

  // Save the questions first. The session row is only added once its questions exist,
  // so a failed save never leaves a session that resume would find without questions.
  await saveQuestions(session.sessionId, questions);

  await sql
    .prepare(
      `INSERT INTO grill_sessions
         (session_id, site_id, ticket_key, owner_account_id, status, current_question_id, clarity_json, version)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`
    )
    .bindParams(
      session.sessionId,
      session.siteId,
      session.ticketKey,
      session.ownerAccountId,
      session.status,
      currentQuestionId,
      JSON.stringify(session.clarity || {}),
      session.version ?? 1
    )
    .execute();

  
  
  return getSessionById(
    {
      sessionId: session.sessionId,
      siteId: session.siteId,
      ticketKey: session.ticketKey,
      ownerAccountId: session.ownerAccountId,
    },
    deps
  );
}



export async function updateSessionWithVersion(
  {
    sessionId,
    siteId,
    ticketKey,
    ownerAccountId,
    expectedVersion,
    status,
    currentQuestionId,
    clarity,
    questions
  },
  deps
) {
  await ensureSchemaReady(deps);

  // SEC-04: Verify ownership, ticket association and session validity.
  await getSessionById(
    { sessionId, siteId, ticketKey, ownerAccountId },
    deps
  );

  const nextVersion = expectedVersion + 1;

  const updateRes = await sql
    .prepare(
      `UPDATE grill_sessions
       SET status = ?, current_question_id = ?, clarity_json = ?, version = ?,
           updated_at = CURRENT_TIMESTAMP(3), last_activity_at = CURRENT_TIMESTAMP(3)
       WHERE session_id = ?
         AND site_id = ?
         AND ticket_key = ?
         AND owner_account_id = ?
         AND deleted_at IS NULL
         AND (expires_at IS NULL OR expires_at > CURRENT_TIMESTAMP(3))
         AND version = ?`
    )
    .bindParams(
      status,
      currentQuestionId ?? null,
      JSON.stringify(clarity || {}),
      nextVersion,
      sessionId,
      siteId,
      ticketKey,
      ownerAccountId,
      expectedVersion
    )
    .execute();

  const affected = Number(
    updateRes?.rows?.affectedRows ??
    updateRes?.rowsAffected ??
    0
  );

  if (affected === 0) {
    throw new StoreError('CONFLICT', 'Session version conflict');
  }

  if (Array.isArray(questions)) {
    await saveQuestions(sessionId, questions);
  }

  return getSessionById(
    { sessionId, siteId, ticketKey, ownerAccountId },
    deps
  );
}

async function loadQuestions(sessionId) {
  const res = await sql
    .prepare(
      `SELECT * FROM grill_session_questions
       WHERE session_id = ?
       ORDER BY ordinal ASC`
    )
    .bindParams(sessionId)
    .execute();
  return res?.rows || [];
}

async function saveQuestions(sessionId, questions) {
  for (let i = 0; i < questions.length; i += 1) {
    const q = questions[i];
    await sql
      .prepare(
        `INSERT INTO grill_session_questions
           (question_id, session_id, ordinal, question_text, why_text, state, answer_text)
         VALUES (?, ?, ?, ?, ?, ?, ?)
         ON DUPLICATE KEY UPDATE
           state = VALUES(state),
           answer_text = VALUES(answer_text),
           version = version + 1,
           updated_at = CURRENT_TIMESTAMP(3)`
      )
      .bindParams(
        q.id || q.questionId,
        sessionId,
        q.ordinal ?? i,
        q.text,
        q.why || '',
        q.state || 'unanswered',
        q.answer ?? null
      )
      .execute();
  }
}
