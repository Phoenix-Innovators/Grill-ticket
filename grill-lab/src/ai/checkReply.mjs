import Ajv2020 from 'ajv/dist/2020.js';
import { createRequire } from 'node:module';
import { MAX_TEXT_CHARS } from './settings.mjs';

const require = createRequire(import.meta.url);
const schema = require('./ai-response.schema.json');
const ajv = new Ajv2020({ strictTypes: false});
const validateShape = ajv.compile(schema);

export function checkReply(replyText, request) {
    let reply;
    try {
        reply = JSON.parse(replyText);
    } catch {
        return { ok: false, code: 'AI_FAILED' };
    }

    if (!validateShape(reply)) {
        return { ok: false, code: 'AI_FAILED' };
    }
    if (reply.profile !== request.profile || reply.type !== request.requestedType) {
        return { ok: false, code: 'AI_FAILED' };
    }

    if (!Array.isArray(request.sources)) {
        return { ok: false, code: 'AI_FAILED' };
    }

    for (const source of reply.sources) {
        const sent = request.sources.find((s) => s.id === source.id);
        if (!sent) {
            return { ok: false, code: 'AI_FAILED' };
        }
        if (source.excerpt && (typeof sent.text !== 'string' || !sent.text.includes(source.excerpt))) {
            return { ok: false, code: 'AI_FAILED' };
        }
    }

    const listedIds = reply.sources.map((source) => source.id);
    for (const id of collectSourceIds(reply, [])) {
        if (!listedIds.includes(id)) {
            return { ok: false, code: 'AI_FAILED' };
        }
    }

    for (const text of collectText(reply, [])) {
        if (text.trim() === '' || text.length > MAX_TEXT_CHARS) {
            return { ok: false, code: 'AI_FAILED' };
        }
    }

    if (hasDuplicateIds(reply)) {
        return { ok: false, code: 'AI_FAILED' };
    }

    if (reply.payload.criteriaStatus !== undefined && reply.payload.criteriaStatus !== request.criteriaStatus) {
        return { ok: false, code: 'AI_FAILED' };
    }

    return { ok: true, reply };
}

function collectSourceIds(value, found) {
    if (Array.isArray(value)) {
        for (const item of value) {
            collectSourceIds(item, found);
        }
    } else if (value && typeof value === 'object') {
        for (const [key, child] of Object.entries(value)) {
            if (key === 'sourceIds') {
                found.push(...child);
            } else {
                collectSourceIds(child, found);
            }
        }
    }
    return found;
}

function collectText(value, found) {
    if (typeof value === 'string') {
        found.push(value);
    } else if (Array.isArray(value)) {
        for (const item of value) {
            collectText(item, found);
        }
    } else if (value && typeof value === 'object') {
        for (const child of Object.values(value)) {
            collectText(child, found);
        }
    }
    return found;
}

function hasDuplicateIds(value, seen = new Set()) {
    if (Array.isArray(value)) {
        return value.some((item) => hasDuplicateIds(item, seen));
    }
    if (value && typeof value === 'object') {
        if (value.id) {
            if (seen.has(value.id)) {
                return true;
            }
            seen.add(value.id);
        }
        return Object.values(value).some((child) => hasDuplicateIds(child, seen));
    }
    return false;
}
