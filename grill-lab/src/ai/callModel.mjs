import { MODEL, BACKUP_MODELS, PROVIDER_URL, TIMEOUT_MS, MAX_ATTEMPTS, MAX_REPLY_TOKENS, CLOUDFLARE_MODEL, CLOUDFLARE_URL, OPENROUTER_PROVIDER } from './settings.mjs';
import { checkReply } from './checkReply.mjs';

function withTimeout(promise, ms, controller) {
    let timer;
    const timeout = new Promise((resolve, reject) => {
        timer = setTimeout(() => {
            controller.abort();
            reject(new Error('timeout'));
        }, ms);
    });
    return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

// Time left before the caller's deadline (epoch ms). Infinity when the caller set none.
const timeLeft = (deadlineAt) => deadlineAt - Date.now();

// The deadline passed before anything was sent. The caller can give the call back and try again.
const NOT_SENT = { ok: false, code: 'AI_FAILED', notSent: true };

async function callProvider({ url, apiKey, body, request, fetchFn, timeoutMs, deadlineAt }) {
    for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
        // No request starts after the deadline, and one that starts is cut off at it.
        // On the first try nothing has been sent yet. After that, the earlier try reached the
        // provider and failed (5xx or a bad reply), so the result is a failure that stays counted.
        const left = timeLeft(deadlineAt);
        if (!(left > 0)) return attempt === 1 ? NOT_SENT : { ok: false, code: 'AI_FAILED' };
        const tryMs = Math.min(timeoutMs, left);
        const deadline = Date.now() + tryMs;
        const controller = new AbortController();
        let response;
        try {
            response = await withTimeout(fetchFn(url, {
                method: 'POST',
                redirect: 'error',
                signal: controller.signal,
                headers: {
                    Authorization: `Bearer ${apiKey}`,
                    'Content-Type': 'application/json',
                },
                body: JSON.stringify(body),
            }), tryMs, controller);
        } catch {
            return { ok: false, code: 'AI_UNCONFIRMED' };
        }

        if (response.status === 429) {
            return { ok: false, code: 'AI_LIMIT_REACHED' };
        }
        if (response.status === 400 || response.status === 401 || response.status === 403) {
            return { ok: false, code: 'AI_FAILED' };
        }
        if (response.status === 408 || response.status === 504) {
            return { ok: false, code: 'AI_UNCONFIRMED' };
        }
        if (!response.ok) {
            continue;
        }

        let bodyText;
        try {
            bodyText = await withTimeout(response.text(), deadline - Date.now(), controller);
        } catch {
            return { ok: false, code: 'AI_UNCONFIRMED' };
        }

        let data;
        try {
            data = JSON.parse(bodyText);
        } catch {
            continue;
        }

        const choice = data && data.choices && data.choices[0];
        const badEndings = ['length', 'content_filter', 'error'];
        if (!choice || !choice.message || badEndings.includes(choice.finish_reason)) {
            continue;
        }

        const result = checkReply(choice.message.content, request);
        if (result.ok) {
            return result;
        }
    }
    return { ok: false, code: 'AI_FAILED' };
}

// `deadlineAt` (epoch ms, optional) is the caller's total deadline across every try and the fallback.
export async function callModel({ instructions, request, apiKey, cloudflare, fetchFn, timeoutMs = TIMEOUT_MS, deadlineAt = Infinity }) {
    const messages = [
        { role: 'system', content: instructions },
        { role: 'user', content: JSON.stringify(request) },
    ];

    const result = await callProvider({
        url: PROVIDER_URL,
        apiKey,
        body: {
            models: [MODEL, ...BACKUP_MODELS],
            // Only hosts that keep no data (settings.mjs).
            provider: OPENROUTER_PROVIDER,
            max_tokens: MAX_REPLY_TOKENS,
            reasoning: { effort: 'low' },
            response_format: { type: 'json_object' },
            messages,
        },
        request,
        fetchFn,
        timeoutMs,
        deadlineAt,
    });

    if (result.code !== 'AI_LIMIT_REACHED' || !cloudflare || !cloudflare.accountId || !cloudflare.apiToken) {
        return result;
    }

    const fallback = await callProvider({
        url: CLOUDFLARE_URL.replace('{accountId}', cloudflare.accountId),
        apiKey: cloudflare.apiToken,
        body: {
            model: CLOUDFLARE_MODEL,
            max_tokens: MAX_REPLY_TOKENS,
            response_format: { type: 'json_object' },
            chat_template_kwargs: { enable_thinking: false },
            messages,
        },
        request,
        fetchFn,
        timeoutMs,
        deadlineAt,
    });
    // No time was left to try Cloudflare: OpenRouter's answer (over its limit) stands.
    return fallback.notSent ? result : fallback;
}