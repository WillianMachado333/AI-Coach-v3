// Simple HTTP server for development
// Run with: node server.js
// Then open: http://localhost:8000

// Load environment variables from .env file
// Use __dirname so the correct .env is always found next to server.js,
// regardless of what directory the process was launched from.
require('dotenv').config({ path: require('path').join(__dirname, '.env') });

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// AI-Coach-v3: OpenAI Vector Store helpers for knowledge-search
const vectorStore = require('./lib/vectorStore');
const { stripKnowledgeChecks } = require('./lib/knowledgeChecks');
const activity = require('./lib/activity');
// Coach Studio admin — /admin/* login + protected pages (Phase 0 foundation).
const admin = require('./lib/admin');
const mcpAuth = require('./lib/mcpAuth');
const mcpServer = require('./lib/mcpServer');
// Session logger — persists Erica sessions for the Coach Studio observatory.
const sessionLog = require('./lib/sessionLog');
// GPT-Live cost guardrails (#40): max duration + idle cut, server backstop.
const liveGuard = require('./lib/liveGuard');
// The speech gate's on-device VAD files (#40 step 2), served under /vad/.
const vadAssets = require('./lib/vadAssets');
const studioAgent = require('./lib/studioAgent');
const genSessions = require('./lib/genSessions');
const attachments = require('./lib/attachments');
const metrics = require('./lib/metrics');
const simulator = require('./lib/simulator');
const agentHistory = require('./lib/agentHistory');
// The Studio co-worker's history is per person (the signed-in email), not
// the shared 'admin' subject every session carries.
function historyKey(sess) { return (sess && (sess.actor || sess.sub)) || 'admin'; }
const runtimeConfig = require('./lib/runtimeConfig');
const { LANGUAGE_RULE, STARTUP_SAFETY } = require('./lib/coachUiRules');
const injectedDataStore = require('./lib/injectedDataStore');
const coachClipboard = require('./lib/coachClipboard');
const userSettings = require('./lib/userSettings');
const sessionTurns = require('./lib/sessionTurns');
const pipeline = require('./lib/pipeline');
const navigatorInfer = require('./lib/navigatorInfer');
const signedIdentity = require('./lib/signedIdentity');
const auditLog = require('./lib/audit');

// #28: an identity the request may not act as → 401, said plainly.
function refuseIdentity(res, idn) {
    res.writeHead(401, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'identity refused', reason: idn.reason || 'signed identity required' }));
}

// Preparation + history (V2 ac93495): per-IP rate limit, and an unsigned
// userId's history only from the IP that prepared it. lib/historyGuard.js.
const historyGuard = require('./lib/historyGuard').fromEnv();
const clientIp = (req) => signedIdentity.ipOf(req) || 'unknown';
/** Count the request; false (429 sent) when this IP is over the limit. */
function passRateLimit(req, res, endpoint) {
    const ip = clientIp(req);
    const r = historyGuard.hit(ip);
    if (r.ok) return true;
    // Once per IP per window: a flood must not flood the log too.
    if (r.first) console.warn(`[SERVER] 🚦 ${endpoint} - rate limit exceeded (${r.limit}/min) for ip#${signedIdentity.ipHash(ip)}`);
    res.writeHead(429, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'Too many requests. Please try again later.', reason: 'rate_limited' }));
    return false;
}
/** 403: `which` id ('userId' | 'objectId') was not prepared from this IP. */
function refuseNotPrepared(req, res, endpoint, idn, which) {
    console.warn(`[SERVER] ⛔ ${endpoint} - ${which} not prepared from this ip (ip#${signedIdentity.ipHash(clientIp(req))}, identity ${idn.source}) → 403`);
    res.writeHead(403, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ error: 'Unauthorized', reason: 'not_prepared_from_this_address' }));
}
/** An unsigned userId not prepared from this IP: false (403 sent). A signed identity always passes. */
function passHistoryBinding(req, res, endpoint, idn) {
    if (!idn.userId || idn.source === 'signed') return true;
    if (historyGuard.admit(clientIp(req), idn.userId)) return true;
    refuseNotPrepared(req, res, endpoint, idn, 'userId');
    return false;
}
// Member data (SEC-01/02, production QA 10 Nov 2026): coach settings, the
// clipboard, the activity timeline and the person's own vector store were
// served to ANY loose id. Until the Wix side mints signed tokens, the rule
// history follows: an unsigned userId, or a guest's CleverTap objectId
// (unsigned by design), passes only when the preparation for it came from
// this IP within the binding window. Guest ids bind in their own map, so an
// objectId can never stand in for a userId, nor the reverse.
const guestBindings = require('./lib/historyGuard').fromEnv();
/**
 * The member ids this request may act on: { ok, userId, objectId, refused, droppedObjectId }.
 * The primary id (userId, else objectId) must pass, or ok is false and
 * `refused` names it. A signed userId always passes. An objectId sent next
 * to a userId (a guest record the account would adopt) that did not pass is
 * dropped, not refused: the account's own data still opens.
 */
function memberAccess(req, idn) {
    const ip = clientIp(req);
    const guestOk = (id) => guestBindings.admit(ip, id);
    if (idn.userId) {
        if (idn.source !== 'signed' && !historyGuard.admit(ip, idn.userId)) return { ok: false, refused: 'userId' };
        const objectId = idn.objectId && guestOk(idn.objectId) ? idn.objectId : null;
        return { ok: true, userId: idn.userId, objectId, droppedObjectId: !!idn.objectId && !objectId };
    }
    if (idn.objectId) {
        if (!guestOk(idn.objectId)) return { ok: false, refused: 'objectId' };
        return { ok: true, userId: null, objectId: idn.objectId };
    }
    return { ok: true, userId: null, objectId: null };
}
/** memberAccess, or null with the 403 sent. */
function passMemberBinding(req, res, endpoint, idn) {
    const a = memberAccess(req, idn);
    if (!a.ok) { refuseNotPrepared(req, res, endpoint, idn, a.refused); return null; }
    if (a.droppedObjectId) logAt('info', `[SERVER] ${endpoint} - objectId not prepared from this ip: ignored (no guest record adopted)`);
    return a;
}
// Server → Wix HTTP functions: the bearer those functions should require
// (the Wix side of #28). Sent whenever the secret is configured.
const wixAuthHeader = () => (process.env.ERICA_WIX_API_SECRET ? { Authorization: 'Bearer ' + process.env.ERICA_WIX_API_SECRET } : {});
const { createHealthPayload } = require('./lib/health');
const goLive = require('./lib/goLive');
const { guardRequest, failRequest } = require('./lib/requestGuard');
const failureStats = require('./lib/failureStats');
const firstAnswerWatch = require('./lib/firstAnswerWatch');
const bodyLimit = require('./lib/bodyLimit');
const { enforceBodyLimit } = bodyLimit;
// A request body as an object. Empty → {}; JSON that is not an object (null,
// a number, a string, an array) → {} too, so reading a field from it can never
// throw. A body of `null` crashed the whole process on several endpoints
// (production retest, 10 Nov 2026, NEW-1). Invalid JSON still throws, as before.
function bodyObject(text) {
    if (!text || !String(text).trim()) return {};
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}
const { resolvePublicPath, publicRelativePath, looksLikeProbe } = require('./lib/staticPath');
const brandIcons = require('./lib/brandIcons');
const { liveSessionInput } = require('./lib/liveSessionInput');
const wixSite = require('./lib/wixSite');
const { revalidationHeaders, iconHeaders, isNotModified, negotiate } = require('./lib/staticCache');

/**
 * Fire-and-forget helper that extracts the user report body from an
 * ericaPreparation JSON response and uploads it to the user's vector store.
 *
 * Hash-cached in vectorStore.syncUserReport, so calling this on every
 * preparation fetch is safe — repeats are no-ops when content hasn't
 * changed. Does NOT throw; failures log a warning and are swallowed so
 * the client-facing response is never affected.
 */
function syncPreparationToVectorStore(userId, prepJsonText) {
    if (!userId || !prepJsonText) return;

    let parsed;
    try {
        parsed = JSON.parse(prepJsonText);
    } catch (e) {
        logAt('warn', '[SERVER] syncPreparationToVectorStore - could not parse prep response:', e?.message);
        return;
    }

    const message = typeof parsed?.message === 'string' ? parsed.message : '';
    if (!message || message.length < 500) {
        logAt('debug', '[SERVER] syncPreparationToVectorStore - message too short or missing, skipping');
        return;
    }

    // Extract the USER-SPECIFIC portion. The ericaPreparation message is
    // mostly generic boilerplate (Talent Transformation prompt, off-topic
    // handling, resource rules) with the user's actual quiz results / report
    // content interleaved. Uploading the whole thing pollutes retrieval with
    // system-prompt chunks that get returned instead of real user data.
    //
    // Strategy: locate the first quiz/report marker and keep everything from
    // there onward. No sign of one person (a report, a quiz taken, a name,
    // goals) means no body: the generic guest text an unknown id gets must
    // not become a "report" and a new vector store (lib/userReport.js).
    const userSpecific = extractUserSpecificReport(message);
    if (!userSpecific || userSpecific.length < 200) {
        logAt('debug', '[SERVER] syncPreparationToVectorStore - no user-specific body found (generic or guest preparation), skipping; no store touched');
        return;
    }

    // Fire-and-forget — do not await, do not throw. Sync typically finishes
    // in a few seconds; the client already has its response by then.
    Promise.resolve()
        .then(() => vectorStore.syncUserReport(userId, userSpecific))
        .then((res) => {
            if (res.changed) {
                logAt('info', '[SERVER] ✅ user report synced', {
                    userId,
                    storeId: res.storeId,
                    fileId: res.fileId,
                    bytes: userSpecific.length,
                    originalBytes: message.length,
                    trimmedRatio: (userSpecific.length / message.length).toFixed(2)
                });
            } else {
                logAt('debug', '[SERVER] user report sync skipped:', res.reason);
            }
        })
        .catch((err) => {
            logAt('warn', '[SERVER] ⚠️ user report sync failed:', err?.message || err);
        });
}

/**
 * Take a preparation response body (JSON text) and prepend the three
 * canonical Injected Data blocks (courses / quizzes / safety rules) plus
 * a short usage directive to its `customInstructions` field.
 *
 * The prep response is sometimes wrapped: `{ data: <string of JSON> }` or
 * top-level JSON depending on the upstream. We handle both.
 *
 * Idempotent: strips any previously injected block before re-injecting so
 * repeated boots don't stack.
 *
 * Returns the mutated JSON string. If parsing fails, returns the original
 * body unchanged — never take down the preparation path over this.
 */
const CANONICAL_MARKER_START = '=== CANONICAL LISTS (hard data — never invent) ===';
const CANONICAL_MARKER_END = '=== END CANONICAL LISTS ===';
function injectCanonicalBlocksIntoPrep(bodyText) {
    if (typeof bodyText !== 'string' || !bodyText.trim()) return bodyText;
    let parsed;
    try { parsed = JSON.parse(bodyText); } catch (_) { return bodyText; }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return bodyText;

    const coursesBlock = injectedDataStore.computeSystemPromptBlock('canonical-courses');
    const quizzesBlock = injectedDataStore.computeSystemPromptBlock('canonical-quizzes');
    const safetyBlock = injectedDataStore.computeSystemPromptBlock('safety-rules');
    if (!coursesBlock && !quizzesBlock && !safetyBlock) return bodyText;

    // Directive supersedes the older Wix preamble line that says "Do not
    // provide URLs to resources" — that predates the canonical lists, and
    // now that we have vetted names + URLs the coach should cite them.
    const parts = [CANONICAL_MARKER_START,
        'The lists below are the ONLY canonical source for course / quiz names',
        'and URLs. This SUPERSEDES any earlier instruction that says "do not',
        'provide URLs" — the URLs in this list are vetted, approved resources.',
        'When you cite one:',
        '- Use the exact name and URL from this list — never invent.',
        '- If a row has an empty URL, cite the name only and say you can share',
        '  the link once it is configured (do not fabricate a URL).',
        '- Only recommend an item when it clearly fits the user\'s goal, skill',
        '  or current situation — do not suggest items just because they exist.',
        '',
        coursesBlock,
        quizzesBlock,
        safetyBlock,
        CANONICAL_MARKER_END
    ].filter(Boolean).join('\n');

    // The Wix preparation exposes the system prompt in the `message` field
    // (10k+ chars of persona guidance + rules). Client reads it as
    // customInstructions. We patch `message` on the top-level object; some
    // response shapes wrap the payload in a `data` string, so walk both.
    const FIELDS = ['message', 'customInstructions'];
    function tryPatchObject(obj) {
        if (!obj || typeof obj !== 'object') return false;
        for (const field of FIELDS) {
            if (typeof obj[field] === 'string') {
                let stripped = obj[field].replace(
                    new RegExp('\\n?' + CANONICAL_MARKER_START.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
                        + '[\\s\\S]*?' + CANONICAL_MARKER_END.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\n?', 'g'),
                    ''
                );
                obj[field] = parts + '\n\n' + stripped;
                return true;
            }
        }
        return false;
    }
    let patched = tryPatchObject(parsed);
    if (!patched && parsed && typeof parsed.data === 'string') {
        try {
            const inner = JSON.parse(parsed.data);
            if (tryPatchObject(inner)) {
                parsed.data = JSON.stringify(inner);
                patched = true;
            }
        } catch (_) { /* leave as-is */ }
    }
    if (!patched) return bodyText;
    return JSON.stringify(parsed);
}

/**
 * Fire-and-forget helper that pulls this user's activity from CleverTap (with
 * cache), indexes it as a markdown timeline in their vector store, and logs
 * the outcome. Called from the preparation handler for both cache-hit and
 * cache-miss paths so activity refreshes independently of the prep cache.
 */
function syncActivityForSession(userId, objectId) {
    if (!userId && !objectId) return;
    const identifier = userId || objectId;
    const identifierType = userId ? 'userId' : 'objectId';

    Promise.resolve()
        .then(() => activity.getActivityHistory({ identifier, identifierType }))
        .then((result) => {
            if (!result || !result.events || result.events.length === 0) {
                logAt('debug', '[SERVER] activity sync: no events', { identifierType, identifier });
                return null;
            }
            logAt('info', '[SERVER] ✅ activity fetched', {
                identifierType,
                cached: result.cached,
                delta: result.delta,
                total: result.events.length
            });
            // Push the fresh timeline into the vector store so search_knowledge
            // (scope=user_data) can retrieve activity chunks alongside the
            // quiz report.
            return vectorStore.syncUserActivity({
                identifier,
                identifierType,
                markdown: result.markdown
            });
        })
        .then((vsRes) => {
            if (vsRes && vsRes.changed) {
                logAt('info', '[SERVER] ✅ activity indexed to vector store', {
                    storeId: vsRes.storeId,
                    fileId: vsRes.fileId,
                    purgedCount: vsRes.purgedCount
                });
            }
        })
        .catch((err) => {
            logAt('warn', '[SERVER] ⚠️ activity sync failed:', err?.message || err);
        });
}

// The person-specific part of a preparation (none in Wix's generic guest
// text, which an unknown id gets): lib/userReport.js.
const { extractUserSpecificReport } = require('./lib/userReport');

const PORT = process.env.PORT || 8002;

// ---- Logging helpers ----
// Keep logs readable by default; allow turning on noisier logs when investigating.
// ERICA_LOG_LEVEL: "silent" | "error" | "warn" | "info" | "debug"
const ERICA_LOG_LEVEL = (process.env.ERICA_LOG_LEVEL || 'info').toLowerCase();
const ERICA_LOG_ALL_REQUESTS = String(process.env.ERICA_LOG_ALL_REQUESTS || '').toLowerCase() === 'true';
const ERICA_DEBUG_HISTORY = String(process.env.ERICA_DEBUG_HISTORY || '').toLowerCase() === 'true';

const levelOrder = { silent: 0, error: 1, warn: 2, info: 3, debug: 4 };
const currentLevel = levelOrder[ERICA_LOG_LEVEL] ?? levelOrder.info;
function logAt(level, ...args) {
    if ((levelOrder[level] ?? 999) <= currentLevel) {
        // eslint-disable-next-line no-console
        console[level](...args);
    }
}
function makeReqId(prefix = 'req') {
    return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}
function safePreview(str, maxLen = 220) {
    if (typeof str !== 'string') return '';
    const s = str.replace(/\s+/g, ' ').trim();
    return s.length > maxLen ? `${s.slice(0, maxLen)}…` : s;
}

// ---- OpenAI Realtime model selection ----
// Verified against platform.openai.com/docs/models on 2026-09 — the
// 'gpt-4o-realtime' / 'gpt-4o-mini-realtime' names in an earlier version of
// this comment were beta-era names that do not appear in the current GA
// catalog at all; don't reuse them. Current v1/realtime-compatible options,
// cheapest to priciest by audio token cost (same $/1M for input+output in
// each pair): gpt-realtime-mini and gpt-realtime-2.1-mini ($10/$20, mini
// tier is being superseded by the 2.1 mini but both still work);
// gpt-realtime, gpt-realtime-1.5, and gpt-realtime-2.1 ($32/$64 — 2.1 adds
// reasoning effort + better tool-use/instruction-following/interruption
// handling at the same audio price, small text-token premium).
// gpt-live-1 is NOT a drop-in option here: it's a different product (full
// duplex, delegated backend agent) on a different endpoint (v1/live/sessions
// instead of v1/realtime) — swapping to it needs an integration rewrite, not
// just this env var.
// Examples:
//   ERICA_REALTIME_MODEL=gpt-realtime-2.1
//   REALTIME_MODEL=gpt-realtime-2.1-mini
const { REALTIME_MODEL } = require('./lib/voiceConfig');

// ---- Voice API selection: Realtime (today's default) vs GPT-Live (spike) ----
// Comparison build for Willian to A/B by ear — context retention and voice
// naturalness, not a production default. Config-only switch, no redeploy of
// code needed: ERICA_VOICE_API=live flips every new connection to GPT-Live.
// 'realtime' (default) is untouched by this — same proxy, same model
// selection above.
const { VOICE_API } = require('./lib/voiceConfig');

// Backend model GPT-Live delegates reasoning/tool-use to (Responses
// delegation). Verified against platform.openai.com/docs/models on 2026-09:
// gpt-5.6-terra balances quality/cost; gpt-5.6-luna is the cost-sensitive
// option. Defaulting to terra since this build is about quality/naturalness,
// not cost.
const { LIVE_BACKEND_MODEL } = require('./lib/voiceConfig');
// OpenAI's /v1/live/sessions create gives up after this (the client's own
// /api/proxy/live fetch gives up at 12 s too): a hung create left the
// connect, and the turn waiting on it, hanging with no answer.
const LIVE_CREATE_TIMEOUT_MS = Math.max(100, Number(process.env.ERICA_LIVE_CREATE_TIMEOUT_MS) || 12000);

// Cost metering (/api/session-log kind 'usage'): the client names the model
// it saw in session.created / session.started; when it could not, the
// server's own configuration is the fallback — marked modelSource:
// 'server-config' on the stored line so a mismatch is visible, not hidden.
function defaultUsageModel(snapshot) {
    switch (snapshot && snapshot.source) {
        case 'response.done': return REALTIME_MODEL;
        case 'response.completed': return LIVE_BACKEND_MODEL;
        case 'input_audio_transcription.completed': return 'whisper-1';
        case 'session.usage.updated':
        case 'session.closed': return 'gpt-live-1';
        case 'disconnect': return snapshot.voiceMode === 'live' ? 'gpt-live-1' : REALTIME_MODEL;
        default: return null;
    }
}

// ---- Preview TTS cache (filesystem) ----
const PREVIEW_TTS_CACHE_DIR =
    process.env.ERICA_PREVIEW_TTS_CACHE_DIR ||
    path.join(__dirname, 'preview_cache');
const PREVIEW_TTS_CACHE_TTL_MS =
    Number(process.env.ERICA_PREVIEW_TTS_CACHE_TTL_MS) ||
    7 * 24 * 60 * 60 * 1000; // 7 days

function ensurePreviewCacheDir() {
    try {
        if (!fs.existsSync(PREVIEW_TTS_CACHE_DIR)) {
            fs.mkdirSync(PREVIEW_TTS_CACHE_DIR, { recursive: true });
        }
    } catch (err) {
        console.warn('[SERVER] preview cache dir error:', err?.message || err);
    }
}

function buildPreviewCacheKey({ model, voice, text, instructions, format }) {
    const hash = crypto.createHash('sha256');
    hash.update(String(model || ''));
    hash.update('|');
    hash.update(String(voice || ''));
    hash.update('|');
    hash.update(String(format || ''));
    hash.update('|');
    hash.update(String(text || ''));
    hash.update('|');
    hash.update(String(instructions || ''));
    return hash.digest('hex');
}

function getPreviewCachePath(key) {
    return path.join(PREVIEW_TTS_CACHE_DIR, `${key}.mp3`);
}

// Store OpenAI API key fetched from external service
let openAIKey = null;
let openAISecondaryKey = null;

// Handle OpenAI web search call
function handleSearch(query, apiKey, res) {
    const https = require('https');

    // Responses API format - use models that support web_search
    // gpt-4.1 and gpt-5.1 support web_search (gpt-5.1 needs reasoning_effort: 'none')
    // Allow overriding via environment variables for cost/quality tuning
    const webSearchModel =
        process.env.ERICA_WEBSEARCH_MODEL ||
        process.env.WEBSEARCH_MODEL ||
        'gpt-4.1'; // default

    const requestData = JSON.stringify({
        model: webSearchModel,  // configurable web_search model
        input: query,
        tools: [
            {
                type: 'web_search',
                external_web_access: true  // Enable live web access
            }
        ],
        tool_choice: 'auto'
    });

    // Validate JSON is valid
    try {
        JSON.parse(requestData);
    } catch (e) {
        console.error('[SERVER] /api/search - Invalid JSON generated:', e);
        res.writeHead(500, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'Failed to generate valid JSON request' }));
        return;
    }

    console.log('[SERVER] /api/search - Calling OpenAI Responses API');

    const requestBuffer = Buffer.from(requestData, 'utf8');

    const options = {
        hostname: 'api.openai.com',
        port: 443,
        path: '/v1/responses',
        method: 'POST',
        headers: {
            'Authorization': `Bearer ${apiKey}`,
            'Content-Type': 'application/json',
            'Content-Length': requestBuffer.length,
            'OpenAI-Beta': 'responses=v1'  // May be required for Responses API
        }
    };

    const openaiReq = https.request(options, (openaiRes) => {
        let responseData = '';

        openaiRes.on('data', (chunk) => {
            responseData += chunk;
        });

        openaiRes.on('end', () => {
            console.log('[SERVER] /api/search - OpenAI response status:', openaiRes.statusCode);

            if (openaiRes.statusCode !== 200) {
                console.error('[SERVER] /api/search - OpenAI API error status:', openaiRes.statusCode);
                res.writeHead(openaiRes.statusCode, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(responseData);
                return;
            }

            try {
                const openaiResult = JSON.parse(responseData);

                // Extract the response content from Responses API
                // Structure: output[] -> message -> content[] -> output_text -> text
                let content = '';

                try {
                    if (openaiResult.output && Array.isArray(openaiResult.output)) {
                        for (const item of openaiResult.output) {
                            if (item.type === 'message' && item.content && Array.isArray(item.content)) {
                                for (const part of item.content) {
                                    // Responses API may use either output_text.text or type/text
                                    if (part.output_text && part.output_text.text) {
                                        content = part.output_text.text;
                                        break;
                                    }
                                    if (part.type === 'output_text' && part.text) {
                                        content = part.text;
                                        break;
                                    }
                                }
                            }
                            if (content) break;
                        }
                    }
                } catch (extractErr) {
                    console.warn('[SERVER] /api/search - Could not extract content:', extractErr);
                }

                if (!content && openaiResult.output_text) {
                    content = openaiResult.output_text;
                }

                if (!content && openaiResult.text) {
                    content = openaiResult.text;
                }

                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({
                    answer: content,
                    content: content,
                    raw: openaiResult
                }));
            } catch (parseError) {
                console.error('[SERVER] /api/search - Error parsing OpenAI response:', parseError);
                res.writeHead(500, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: 'Failed to parse OpenAI response' }));
            }
        });
    });

    openaiReq.on('error', (error) => {
        console.error('[SERVER] /api/search - OpenAI request error:', error);
        res.writeHead(500, {
            'Content-Type': 'application/json',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(JSON.stringify({ error: 'Failed to reach OpenAI Web Search', details: error.message }));
    });

    // Write request body and end
    openaiReq.write(requestBuffer);
    openaiReq.end();
}

// Load OpenAI key from OPENAI_API_KEY env var. This function used to fall
// back to a Wix endpoint with a hard-coded shared password — that endpoint
// + password were exposed in this public repo and have been removed. If
// the env var is missing, we fail loudly instead of reaching for a
// legacy credential.
function fetchOpenAIKey() {
    return new Promise((resolve, reject) => {
        if (!process.env.OPENAI_API_KEY) {
            const msg = 'OPENAI_API_KEY not set. Configure it on Railway (or in .env for local) — the legacy Wix key-fetch has been removed for security.';
            console.error('[SERVER]', msg);
            return reject(new Error(msg));
        }
        openAIKey = process.env.OPENAI_API_KEY;
        openAISecondaryKey = process.env.OPENAI_SECONDARY_KEY || openAIKey;
        try {
            vectorStore.initClient(openAIKey);
            studioAgent.setClient(vectorStore.getClientOrNull());
            simulator.setClient(vectorStore.getClientOrNull());
            genSessions.setClient(vectorStore.getClientOrNull());
            console.log('[SERVER] OpenAI key loaded from OPENAI_API_KEY env var; clients initialised');
        } catch (vsErr) {
            console.warn('[SERVER] vectorStore init failed:', vsErr?.message || vsErr);
        }
        resolve({ openAIkey: openAIKey, openAISecondarykey: openAISecondaryKey });
    });
}

// The guard hangs up a Live session at OpenAI when a client did not end it
// (lib/liveGuard.js). The hang-up's status is logged, never the key.
liveGuard.configure({
    hangup: async (liveId) => {
        if (!openAIKey) { try { await fetchOpenAIKey(); } catch (_) { /* reported below */ } }
        if (!openAIKey) return { status: null, error: 'OpenAI key not available on server' };
        const r = await fetch(`https://api.openai.com/v1/live/sessions/${encodeURIComponent(liveId)}/hangup`, {
            method: 'POST',
            headers: { Authorization: `Bearer ${openAIKey}` },
            signal: AbortSignal.timeout(10000),
        });
        const body = await r.text().catch(() => '');
        return { status: r.status, body: body.slice(0, 300) };
    },
    logEvent: (sid, name, meta) => {
        try { sessionLog.logEvent(sid, { name, meta }); } catch (e) { console.error('[liveGuard] event NOT logged:', name, e && e.message); }
    },
});
liveGuard.start();

const mimeTypes = {
    '.html': 'text/html',
    '.js': 'text/javascript',
    '.css': 'text/css',
    '.json': 'application/json',
    '.png': 'image/png',
    '.jpg': 'image/jpg',
    '.gif': 'image/gif',
    '.svg': 'image/svg+xml',
    '.webp': 'image/webp',
    '.ico': 'image/x-icon',
    '.wav': 'audio/wav',
    '.mp4': 'video/mp4',
    '.woff': 'application/font-woff',
    '.ttf': 'application/font-ttf',
    '.eot': 'application/vnd.ms-fontobject',
    '.otf': 'application/font-otf',
    '.wasm': 'application/wasm'
};

// === External API host (sandbox / production) ===
// The configured Wix site: guests, and pages that are none of our Wix sites.
// Production: talenttransformation.com  |  Sandbox: awav.com
// Override via env var:  ERICA_API_HOST=awav.com
const ERICA_API_HOST = process.env.ERICA_API_HOST || process.env.PREP_HOST || 'talenttransformation.com';
// #61: a Wix member id only means something on the site that issued it, so
// a person's preparation and history come from the Wix site of the page the
// coach sits on (talenttransformation.com or awav.com; anything else: the
// host above). The API secret goes to the configured host only.
function wixTarget(pageUrl) {
    const host = wixSite.wixHostFor(pageUrl, ERICA_API_HOST);
    return { host, origin: `https://www.${host}`, auth: host === ERICA_API_HOST ? wixAuthHeader() : {} };
}

// === Preparation response cache (server-side) ===
// Cache guest preparation responses to reduce Wix API load and improve speed
const PREP_CACHE_GUEST_TTL_MS = Number(process.env.ERICA_PREP_GUEST_TTL_MS) || 24 * 60 * 60 * 1000; // 24 hours default
const PREP_CACHE_AUTH_TTL_MS = Number(process.env.ERICA_PREP_AUTH_TTL_MS) || 2 * 60 * 1000; // 2 minutes default
// A fallback (Wix failed) is generic, not this person's preparation: cache it
// only long enough to absorb a burst of reloads against a rate-limited Wix,
// so the person gets their real preparation back seconds after Wix recovers.
const PREP_CACHE_FALLBACK_TTL_MS = Number(process.env.ERICA_PREP_FALLBACK_TTL_MS) || 20 * 1000; // 20 seconds default
const prepCache = new Map(); // key -> { ts: number, data: string, statusCode: number, headers: object, fallback?: true }

// Helper to get cache key from request
function getPrepCacheKey(userId, email) {
    if (userId) return `user:${userId}`;
    if (email) return `email:${email}`;
    return '__guest__';
}

// Individual paths (rarely need overriding, but supported)
const PREP_PATH = process.env.PREP_PATH || '/_functions/ericaPreparation';

// Every request goes through handleRequest. An error it does not catch
// itself is answered with a 500 and a red log line, instead of becoming an
// unhandled rejection that stops the whole process for everyone (production
// retest, 10 Nov 2026, NEW-1: one POST with the body `null` crashed it).
// The body listeners (req.on('data'/'end')) run outside that promise, so
// guardRequest sends their errors to the same failRequest. Every failure is
// counted, and /api/health says "degraded" for a while after one
// (lib/requestGuard.js, lib/failureStats.js). Every body has a size limit:
// over it, a 413 and the route never sees the rest (lib/bodyLimit.js).
const server = http.createServer((req, res) => {
    guardRequest(req, res);
    if (!enforceBodyLimit(req, res)) return;
    handleRequest(req, res).catch((err) => failRequest(req, res, err));
});

// Last line of defence for a promise nobody awaited (an upstream call, a
// timer): logged in red and counted (health turns "degraded"), never
// swallowed silently, and the process keeps serving everyone else.
process.on('unhandledRejection', (reason) => {
    failureStats.note('unhandledRejection');
    console.error('[SERVER] 🔴 Unhandled promise rejection (process kept running; /api/health degraded):', reason && reason.stack || reason);
});

async function handleRequest(req, res) {
    // Avoid spamming logs for static assets; focus on API requests.
    const isApi = typeof req.url === 'string' && req.url.startsWith('/api/');
    if (ERICA_LOG_ALL_REQUESTS || isApi) {
        logAt('info', `${req.method} ${req.url}`);
    }

    // Coach Studio admin routes: /admin/* (login, protected pages, JSON
    // endpoints) and /auth/* (Wix OAuth). Handled by lib/admin.js — if it
    // takes the request, we return; otherwise fall through to the rest of
    // the server.
    if (typeof req.url === 'string' && (req.url.startsWith('/admin') || req.url.startsWith('/auth'))) {
        try {
            const handled = await admin.handle(req, res);
            if (handled) return;
        } catch (e) {
            console.error('[SERVER] admin.handle error:', e?.message || e);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'text/plain' });
                res.end('Admin error');
            }
            return;
        }
    }

    // The Coach Studio CLI and its Skill, for an assistant with a terminal
    // (Claude Code, Codex): the install scripts and the files they fetch.
    if (typeof req.url === 'string' && req.url.startsWith('/cli/') && require('./lib/cliAssets').handle(req, res)) return;

    // Remote MCP connector for the Coach Studio (#38): the OAuth metadata and
    // endpoints (lib/mcpAuth.js, sign-in = the Studio's) and POST /mcp
    // (lib/mcpServer.js, the Studio tool registry over MCP).
    if (typeof req.url === 'string' && (req.url.startsWith('/.well-known/oauth-') || req.url.startsWith('/oauth/') || req.url === '/mcp' || req.url.startsWith('/mcp?'))) {
        try {
            if (await mcpAuth.handle(req, res, { identity: admin.studioIdentity, audit: auditLog, ip: clientIp(req) })) return;
            if (await mcpServer.handle(req, res)) return;
        } catch (e) {
            console.error('[SERVER] MCP error:', e?.message || e);
            if (!res.headersSent) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'server_error' }));
            }
            return;
        }
    }

    // Session logger ingestion — the client posts turn events here so the
    // Coach Studio observatory (/admin/sessions) can replay them.
    // POST /api/session-log  body: { sessionId, kind, ... }
    //   kind='user_turn'  { text }
    //   kind='bot_turn'   { text, promptSnapshot? }
    //   kind='tool_call'  { name, args, result, error, ms }
    //   kind='event'      { name, meta }
    //   kind='usage'      { source, voiceMode, model, backendModel, connectionId,
    //                       responseId|itemId, usage (API field names), sessionMinutes }
    if (req.url === '/api/session-log' && req.method === 'POST') {
        let body = '';
        req.on('data', (c) => { body += c.toString(); });
        req.on('end', () => {
            try {
                const p = bodyObject(body);
                const sid = p.sessionId;
                if (!sid) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'sessionId required' }));
                    return;
                }
                let promptHash = null;
                if (typeof p.promptSnapshot === 'string' && p.promptSnapshot.length) {
                    promptHash = sessionLog.savePromptSnapshot(p.promptSnapshot);
                } else if (typeof p.promptHash === 'string') {
                    promptHash = p.promptHash;
                }
                let guardVerdict = null;
                switch (p.kind) {
                    // Real turns (#30): one per final message. The meta is a
                    // whitelist (no client-set `synthetic`, which would store
                    // user text raw); user text redaction is sessionLog's.
                    case 'user_turn':
                    case 'bot_turn': {
                        const text = sessionTurns.sanitizeTurnText(p.text);
                        const role = p.kind === 'user_turn' ? 'user' : 'bot';
                        liveGuard.noteTurn(sid);
                        // Which pipeline stage this turn reaches (counted before
                        // it is appended; lib/pipeline.js).
                        const tr = pipeline.trackTurn(sid, { type: 'turn', role, text }, (id) => (sessionLog.readSession(id) || {}).entries);
                        if (role === 'user') sessionLog.logUserTurn(sid, { text, promptHash, meta: sessionTurns.sanitizeTurnMeta(p.meta, 'user_turn') });
                        else sessionLog.logBotTurn(sid, { text, promptHash, meta: sessionTurns.sanitizeTurnMeta(p.meta, 'bot_turn') });
                        for (const stage of tr.reached) {
                            sessionLog.logEvent(sid, { name: 'onboarding_milestone', meta: {
                                stage, variant: tr.variant || null, meaningful: tr.counter.meaningful, userTurns: tr.counter.userTurns,
                                msSinceEntry: tr.entryAt ? Date.now() - Date.parse(tr.entryAt) : null,
                            } });
                        }
                        break;
                    }
                    // The page hosting the coach, from the bridge's page context
                    // (the referer is origin-only across origins): address only.
                    case 'visit_context': {
                        const hostPage = pipeline.pageOnly(p.meta && p.meta.hostPage);
                        if (hostPage) sessionLog.logEvent(sid, { name: 'visit_context', meta: { hostPage } });
                        break;
                    }
                    case 'turn_revised': {
                        const rev = sessionTurns.sanitizeRevision(p.meta);
                        if (rev) sessionLog.logEvent(sid, { name: 'turn_revised', meta: rev });
                        break;
                    }
                    case 'tool_call':
                        sessionLog.logToolCall(sid, {
                            name: p.name, args: p.args, result: p.result, error: p.error, ms: p.ms
                        });
                        break;
                    case 'usage':
                        sessionLog.logUsage(sid, Object.assign({}, p, {
                            model: p.model || defaultUsageModel(p),
                            modelSource: p.model ? 'client' : 'server-config',
                            backendModel: p.backendModel || (p.voiceMode === 'live' ? LIVE_BACKEND_MODEL : null)
                        }));
                        // REG-16 watch: was this connection's first answer
                        // made without the composed prompt? (no user text)
                        {
                            const first = firstAnswerWatch.onUsage(sid, p);
                            if (first && first.thin) console.warn(`[SERVER] ⚠️ REG-16 thin first answer: ${sid} connection ${p.connectionId || '?'} read ${first.inputTokens} input tokens (< ${firstAnswerWatch.THRESHOLD}: the turn likely reached the model before the session was configured)`);
                            else if (first) logAt('info', `[SERVER] first answer: ${sid} connection ${p.connectionId || '?'} read ${first.inputTokens} input tokens`);
                        }
                        // Recorded first (the money is spent), then: past a limit?
                        guardVerdict = liveGuard.onUsage(p);
                        break;
                    case 'event':
                    default:
                        sessionLog.logEvent(sid, { name: p.name || p.kind, meta: p.meta });
                        // What a Railway log search must find (Varsha's stall
                        // left only 201s in the logs): no message text in these.
                        {
                            const name = p.name || p.kind;
                            const m = p.meta && typeof p.meta === 'object' ? p.meta : {};
                            if (name === 'turn_failed') console.error(`[turnWatch] turn_failed ${String(m.cause || '?').slice(0, 60)} · visit ${sid} · after ${Number(m.attempts) || 0} recovery session(s)${m.partial ? ' · reply cut off' : ''}`);
                            else if (name === 'safety_fallback_shown') console.error(`[turnWatch] safety_fallback_shown ${String(m.trigger || '?').slice(0, 40)} · visit ${sid}`);
                            else if (name === 'live_closed' && m.reason === 'content') console.error(`[turnWatch] live_closed content (safety filter) · visit ${sid} · session age ${m.sessionAgeS ?? '?'} s · turn open ${!!m.turnOpen}`);
                            else if (name === 'call_reconnect_capped') console.error(`[turnWatch] call_reconnect_capped · visit ${sid} · ${Number(m.reconnects) || 0} automatic reconnects in ${Number(m.windowS) || 0} s, call ended`);
                        }
                        // Also feed the prompt-budget analyzer so the admin
                        // home surfaces the exact chars of the last live
                        // session's system prompt breakdown, not just an
                        // estimate.
                        if ((p.name || p.kind) === 'prompt_breakdown' && p.meta && typeof p.meta === 'object') {
                            try {
                                runtimeConfig; // ensure module already loaded
                                const promptBudget = require('./lib/promptBudget');
                                promptBudget.recordBreakdown({
                                    // The id maps to a framework file on disk, so
                                    // the analyzer can read the persona markdown
                                    // directly. Label kept separately for display.
                                    persona: p.meta.personaId || p.meta.persona || null,
                                    personaLabel: p.meta.personaLabel || p.meta.persona || null,
                                    blocks: p.meta.blocks || {},
                                    session: { sessionId: sid, at: new Date().toISOString() }
                                });
                            } catch (err) {
                                console.warn('[SERVER] prompt_breakdown record failed:', err?.message || err);
                            }
                        }
                        break;
                }
                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                // Turn posts learn how user text was stored ('raw' | 'redacted'),
                // so a run can prove which mode it exercised.
                // A usage snapshot past a Live limit answers { cut: true }: the
                // client ends the connection (#40 tripwire).
                res.end(JSON.stringify(p.kind === 'user_turn' || p.kind === 'bot_turn'
                    ? { ok: true, promptHash, store: sessionLog.storeMode() }
                    : { ok: true, promptHash, ...(guardVerdict && guardVerdict.cut ? { cut: true, reason: guardVerdict.reason } : {}) }));
            } catch (e) {
                console.error('[SERVER] /api/session-log error:', e?.message || e);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        });
        return;
    }

    // Export: assemble a text blob (metrics + top sessions) for the given
    // window, prefixed with the known DATA PITFALLS so whoever the operator
    // pastes this into (ChatGPT, Claude) inherits the caveats — PADROES 1B.7.
    if (req.url.split('?')[0] === '/api/admin/export' && req.method === 'GET') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        try {
            const parsed = new URL(req.url, 'http://x');
            const days = Math.min(30, Math.max(1, parseInt(parsed.searchParams.get('days') || '1', 10)));
            const format = parsed.searchParams.get('format') === 'md' ? 'md' : 'txt';
            const includeTesters = parsed.searchParams.get('include_testers') === '1';
            const since = new Date(Date.now() - days * 24 * 60 * 60 * 1000).toISOString();
            const m = metrics.compute({ since, includeTesters });
            const sessionLog = require('./lib/sessionLog');
            const rows = sessionLog.listSessions({
                tester: includeTesters ? 'all' : 'exclude',
                limit: 20
            }).filter((s) => new Date(s.lastAt || s.startedAt).getTime() >= Date.now() - days * 24 * 60 * 60 * 1000);
            const preamble = [
                '=== READ ME FIRST — KNOWN PITFALLS OF THIS DATA ===',
                '',
                '1. STORE_MESSAGE_TEXT is currently "' + (process.env.STORE_MESSAGE_TEXT || 'redacted') + '".',
                '   When redacted, user text is stored as a SHA hash — you can count turns',
                '   but you CANNOT read what the user said. Bot text is stored in full.',
                '',
                '2. Testers vs real users. Emails matching "@' + (process.env.TESTER_INTERNAL_DOMAINS || 'talenttransformation.com') + '"',
                '   or containing the markers "' + (process.env.TESTER_EMAIL_MARKERS || '+demo,+test,+qa') + '" are flagged',
                '   as testers. This export ' + (includeTesters ? 'INCLUDES' : 'EXCLUDES') + ' them.',
                '',
                '3. Turns are NOT people. A session with 12 turns is one conversation.',
                '   Do not sum turns to estimate audience size.',
                '',
                '4. Sessions of caller="synthetic" were generated by scripts/gen-synthetic-sessions.js',
                '   to seed the observatory — they are model-produced coach text, not real coaching.',
                '',
                '5. Sample sizes below ~5 sessions are not statistically informative;',
                '   treat any percentage over such a base as illustrative only.',
                '',
                '6. Tool failures listed below are ACTUAL model tool calls that returned an error,',
                '   NOT infra failures. A failed tool call may still have produced a useful answer.',
                '',
                '=== SUMMARY ===',
                '',
                'Window: last ' + days + ' day(s), ending ' + new Date().toISOString(),
                'Testers: ' + (includeTesters ? 'included' : 'excluded'),
                '',
                'Volume:',
                '  24h: ' + m.volume.last24h.sessions + ' sessions, ' + m.volume.last24h.turns + ' turns, ' + m.volume.last24h.tools + ' tool calls',
                '  7d:  ' + m.volume.last7d.sessions + ' sessions, ' + m.volume.last7d.turns + ' turns, ' + m.volume.last7d.tools + ' tool calls',
                '  30d: ' + m.volume.last30d.sessions + ' sessions, ' + m.volume.last30d.turns + ' turns, ' + m.volume.last30d.tools + ' tool calls',
                '',
                'Quality signals:',
                '  Rage close (short session ending on user): ' + m.qualitySignals.rageClose,
                '  Long silence (>90s gap between turns): ' + m.qualitySignals.longSilenceCount,
                '  Tool failure sessions: ' + m.qualitySignals.toolFailureCount,
                '',
                'Top tool usage (all-time, aggregated):',
                // metrics.compute() returns toolUsage as a sorted array of
                // [name, count] tuples — iterate it directly. (Old code did
                // Object.entries on the array, producing numeric-keyed rows
                // like "- 0: my-tool,3 calls" in the export.)
                ...(Array.isArray(m.toolUsage) ? m.toolUsage : Object.entries(m.toolUsage || {})).slice(0, 8).map(([n, c]) => {
                    const errArr = Array.isArray(m.toolErrors) ? m.toolErrors : Object.entries(m.toolErrors || {});
                    const errRow = errArr.find((r) => r[0] === n);
                    const err = errRow ? errRow[1] : 0;
                    return '  - ' + n + ': ' + c + ' calls' + (err ? ' (' + err + ' errors)' : '');
                }),
                '',
                '=== RECENT SESSIONS (up to 20 within window) ===',
                '',
                ...rows.map((s) => [
                    '- ' + s.sessionId + ' (' + s.turns + ' turns, ' + (s.actor?.tester ? 'TESTER — ' : '') + (s.actor?.email || s.actor?.userId || s.actor?.objectId || 'guest') + ')',
                    '  started: ' + s.startedAt,
                    '  last:    ' + s.lastAt
                ].join('\n')),
                '',
                '=== END EXPORT ==='
            ].join('\n');
            const filename = 'coach-studio-export-' + days + 'd-' + new Date().toISOString().slice(0, 10) + '.txt';
            res.writeHead(200, {
                'Content-Type': 'text/plain; charset=utf-8',
                'Content-Disposition': 'attachment; filename="' + filename + '"'
            });
            res.end(preamble);
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e?.message || 'export failed' }));
        }
        return;
    }

    // Attachment GET — serve a stored image by its opaque id so the message
    // bubble can render <img src="/api/admin/attachments/{id}"> without
    // reloading the payload. Admin-only.
    if (req.url.startsWith('/api/admin/attachments/') && req.method === 'GET') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        const id = decodeURIComponent(req.url.slice('/api/admin/attachments/'.length).split('?')[0]);
        const rec = attachments.load(id);
        if (!rec) {
            res.writeHead(404, { 'Content-Type': 'text/plain' });
            res.end('not found');
            return;
        }
        res.writeHead(200, {
            'Content-Type': rec.contentType,
            'Content-Length': rec.buffer.length,
            'Cache-Control': 'private, max-age=3600'
        });
        res.end(rec.buffer);
        return;
    }

    // Attachment upload — used by the Coach Studio composer for pasted
    // screenshots. Body: { dataUrl } (base64-encoded image data URL). Server
    // validates by magic bytes, caps size after decoding, stores on the
    // Railway volume, returns { id, contentType, bytes }.
    if (req.url === '/api/admin/attachments' && req.method === 'POST') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        let body = '';
        req.on('data', (c) => {
            body += c.toString();
            // Cap the raw POST body at 8MB (base64 inflation is ~33%,
            // so 8MB base64 ~ 6MB decoded, well over our 4MB decoded cap).
            if (body.length > 8 * 1024 * 1024) { req.destroy(); }
        });
        req.on('end', () => {
            try {
                const p = bodyObject(body);
                const dataUrl = String(p.dataUrl || '');
                const m = dataUrl.match(/^data:([a-z0-9.+-]+\/[a-z0-9.+-]+);base64,(.+)$/i);
                if (!m) throw new Error('bad or missing dataUrl');
                const buf = Buffer.from(m[2], 'base64');
                const rec = attachments.saveDecoded(buf);
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(rec));
            } catch (e) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e?.message || 'upload failed' }));
            }
        });
        req.on('error', () => {
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'upload aborted' }));
        });
        return;
    }

    // Studio agent — SSE streaming variant. Body: { message, page, attachments? }.
    // Server owns history: rebuilds context from disk instead of trusting
    // the client. Client sends only the new message. Attachments referenced
    // by id are pulled from the volume and passed inline as data URLs.
    if (req.url === '/api/admin/agent' && req.method === 'POST') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        let body = '';
        req.on('data', (c) => { body += c.toString(); });
        req.on('end', async () => {
            let p = {};
            try { p = bodyObject(body); } catch (_) { /* defaults */ }
            const originalUserText = String(p.message || '').trim();
            let userMessage = originalUserText;
            const page = typeof p.page === 'string' ? p.page : null;
            const attachmentIds = Array.isArray(p.attachments) ? p.attachments.slice(0, 3) : [];
            const attachmentsForModel = [];
            for (const aid of attachmentIds) {
                const url = attachments.dataUrl(aid);
                if (url) attachmentsForModel.push({ id: aid, dataUrl: url });
            }
            const ALLOWED_MARKER_TYPES = ['chart', 'model_sentence', 'number', 'quote', 'text'];
            const marker = (p.marker && typeof p.marker.text === 'string' && p.marker.text.trim())
                ? {
                    text: p.marker.text.trim().slice(0, 800),
                    source: p.marker.source || null,
                    type: ALLOWED_MARKER_TYPES.includes(p.marker.type) ? p.marker.type : 'text'
                }
                : null;
            if (marker) {
                const typeLabel = {
                    chart: 'CHART',
                    model_sentence: 'MODEL-GENERATED SENTENCE',
                    number: 'NUMBER',
                    quote: 'USER QUOTE',
                    text: 'PLAIN TEXT'
                }[marker.type] || 'TEXT';
                userMessage = 'MARKED IN THE REPORT [type=' + typeLabel + ', from ' + (marker.source || 'unknown page') + ']:\n"' + marker.text + '"\n\n' + userMessage;
            }
            if (!userMessage) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'message required' }));
                return;
            }
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache, no-transform',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no'
            });
            const send = (evt) => {
                try { res.write('data: ' + JSON.stringify(evt) + '\n\n'); } catch (_) {}
            };
            // Ensure OpenAI client is up (external key service may have been
            // down at boot). One retry per request; if it still fails, surface
            // the error to the UI instead of silently returning "not initialised".
            if (!openAIKey) {
                try { await fetchOpenAIKey(); } catch (_) { /* handled below */ }
            }
            if (!openAIKey) {
                send({ type: 'error', message: 'OpenAI key unavailable — external key service unreachable. Retry in a moment.' });
                try { res.end(); } catch (_) {}
                return;
            }
            // Rebuild context from persisted history on disk.
            const history = agentHistory.rebuildInput(historyKey(sess));
            let finalText = '';
            const wrappedSend = (evt) => {
                if (evt && evt.type === 'done' && typeof evt.text === 'string') finalText = evt.text;
                send(evt);
            };
            try {
                await studioAgent.runTurnStreamed(
                    { history, userMessage, page, attachments: attachmentsForModel },
                    wrappedSend
                );
                // Persist the turn AFTER the model completed so a failure
                // mid-stream doesn't leave a half-answer in the log.
                if (finalText) {
                    agentHistory.append(historyKey(sess), {
                        question: originalUserText,
                        marker: marker || null,
                        answer: finalText,
                        page,
                        attachments: attachmentsForModel.map((a) => a.id)
                    });
                }
            } catch (e) {
                send({ type: 'error', message: e?.message || 'agent failure' });
            } finally {
                try { res.end(); } catch (_) {}
            }
        });
        return;
    }

    // Suggest 3 follow-up prompts after the last turn — separate cheap call.
    if (req.url === '/api/admin/agent/suggestions' && req.method === 'POST') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        let body = '';
        req.on('data', (c) => { body += c.toString(); });
        req.on('end', async () => {
            try {
                if (!openAIKey) {
                    try { await fetchOpenAIKey(); } catch (_) { /* handled below */ }
                }
                if (!openAIKey) {
                    res.writeHead(200, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ suggestions: [] }));
                    return;
                }
                const p = bodyObject(body);
                const items = agentHistory.readAll(historyKey(sess), { limit: 4 });
                const last = items[items.length - 1] || null;
                const suggestions = await studioAgent.suggestFollowups({
                    lastQuestion: last?.question || null,
                    lastAnswer: last?.answer || p.lastAnswer || null
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ suggestions }));
            } catch (e) {
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e?.message || 'suggestions failed' }));
            }
        });
        return;
    }

    // Load previously-persisted turns for the current actor (page load).
    if (req.url.split('?')[0] === '/api/admin/agent/history' && req.method === 'GET') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        const items = agentHistory.readAll(historyKey(sess), { limit: 40 });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ items }));
        return;
    }

    // Dev: rebuild the shared "courses-shared" vector store from the on-disk
    // knowledge-base/courses/ tree. Streams SSE progress. Prints the store id
    // to set as COURSES_STORE_ID. Admin-only. Every knowledge-check block is
    // cut out before upload (lib/knowledgeChecks): the coach never receives
    // a knowledge-check question or answer from this store.
    if (req.url.split('?')[0] === '/api/admin/dev/init-courses-store' && req.method === 'POST') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        const send = (evt) => { try { res.write('data: ' + JSON.stringify(evt) + '\n\n'); } catch (_) {} };
        (async () => {
            try {
                if (!openAIKey) { try { await fetchOpenAIKey(); } catch (_) {} }
                if (!openAIKey) { send({ type: 'error', message: 'OpenAI key unavailable' }); return; }
                // Reuse the client vectorStore already initialised with.
                const OpenAI = require('openai');
                const client = new OpenAI({ apiKey: openAIKey });
                const path = require('path');
                const fs = require('fs');
                const { toFile } = require('openai/uploads');
                const COURSES_DIR = path.join(__dirname, 'knowledge-base', 'courses');
                const COURSES_OVERLAY_DIR = process.env.COURSES_OVERLAY_DIR || '/data/courses';
                const QUIZZES_DIR = path.join(__dirname, 'knowledge-base', 'quizzes');
                const QUIZZES_OVERLAY_DIR = process.env.QUIZZES_OVERLAY_DIR || '/data/quizzes';
                // Collect all .md files from BOTH courses AND quizzes, defaults
                // and overlays. Overlay wins on collision. Relative path is
                // prefixed with 'courses/' or 'quizzes/' so filenames are unique
                // in the vector store.
                function walkMd(root, prefix) {
                    const out = [];
                    if (!fs.existsSync(root)) return out;
                    function walk(dir) {
                        for (const name of fs.readdirSync(dir)) {
                            const full = path.join(dir, name);
                            const stat = fs.statSync(full);
                            if (stat.isDirectory()) walk(full);
                            else if (name.endsWith('.md')) {
                                out.push({ full, relative: prefix + '/' + path.relative(root, full).replace(/\\/g, '/') });
                            }
                        }
                    }
                    walk(root);
                    return out;
                }
                const STORE_NAME = 'courses-shared';
                const byRel = new Map();
                for (const f of walkMd(COURSES_DIR, 'courses')) byRel.set(f.relative, f);
                for (const f of walkMd(COURSES_OVERLAY_DIR, 'courses')) byRel.set(f.relative, f);
                for (const f of walkMd(QUIZZES_DIR, 'quizzes')) byRel.set(f.relative, f);
                for (const f of walkMd(QUIZZES_OVERLAY_DIR, 'quizzes')) byRel.set(f.relative, f);
                const files = Array.from(byRel.values()).sort((a, b) => a.relative.localeCompare(b.relative)).map((x) => x.full);
                if (files.length === 0) {
                    send({ type: 'error', message: 'no course files on disk — build them first' });
                    return;
                }
                send({ type: 'start', count: files.length });
                const page = await client.vectorStores.list({ limit: 100 });
                let store = (page.data || []).find((s) => s.name === STORE_NAME);
                if (store) send({ type: 'log', text: 'reusing store ' + store.id });
                else { store = await client.vectorStores.create({ name: STORE_NAME }); send({ type: 'log', text: 'created store ' + store.id }); }
                let existing = await client.vectorStores.files.list(store.id, { limit: 100 });
                let purged = 0;
                for (const f of existing.data || []) {
                    try {
                        await client.vectorStores.files.delete(f.id, { vector_store_id: store.id });
                        try { await client.files.delete(f.id); } catch (_) {}
                        purged++;
                    } catch (_) {}
                }
                if (purged > 0) send({ type: 'log', text: 'purged ' + purged + ' old files' });
                let i = 0;
                const merged = Array.from(byRel.entries()).sort((a, b) => a[0].localeCompare(b[0]));
                for (const [relative, meta] of merged) {
                    const { text: content, blocks } = stripKnowledgeChecks(fs.readFileSync(meta.full, 'utf8'));
                    if (blocks) send({ type: 'log', text: relative + ': ' + blocks + ' knowledge-check blocks left out' });
                    const file = await client.files.create({
                        file: await toFile(Buffer.from(content, 'utf8'), relative, { type: 'text/markdown' }),
                        purpose: 'assistants'
                    });
                    await client.vectorStores.files.create(store.id, { file_id: file.id });
                    i++;
                    send({ type: 'file', i, total: merged.length, relative });
                }
                const start = Date.now();
                while (Date.now() - start < 60000) {
                    const s = await client.vectorStores.retrieve(store.id);
                    const c = s.file_counts || {};
                    if (c.in_progress === 0) { send({ type: 'indexed', completed: c.completed, failed: c.failed }); break; }
                    await new Promise((r) => setTimeout(r, 1500));
                }
                send({ type: 'done', storeId: store.id, hint: 'Set COURSES_STORE_ID=' + store.id + ' on Railway and redeploy.' });
            } catch (e) {
                send({ type: 'error', message: e?.message || 'init failed' });
            } finally {
                try { res.end(); } catch (_) {}
            }
        })();
        return;
    }

    // Dev: generate N synthetic sessions using the server's own OpenAI key.
    // Streams SSE progress events. Admin-only. Idempotent-ish (each run adds
    // fresh sessions with new IDs).
    if (req.url.split('?')[0] === '/api/admin/dev/gen-sessions' && req.method === 'POST') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        const parsed = new URL(req.url, 'http://x');
        const count = Math.min(100, Math.max(1, parseInt(parsed.searchParams.get('count') || '30', 10)));
        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache, no-transform',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no'
        });
        const send = (evt) => { try { res.write('data: ' + JSON.stringify(evt) + '\n\n'); } catch (_) {} };
        (async () => {
            if (!openAIKey) {
                try { await fetchOpenAIKey(); } catch (_) {}
            }
            if (!openAIKey) {
                send({ type: 'error', message: 'OpenAI key unavailable' });
                try { res.end(); } catch (_) {}
                return;
            }
            try {
                await genSessions.run({ count }, send);
            } catch (e) {
                send({ type: 'error', message: e?.message || 'generation failed' });
            } finally {
                try { res.end(); } catch (_) {}
            }
        })();
        return;
    }

    // Purge empty sessions — drops every session on disk that has zero turns
    // and zero tool calls (session_start only). Handy after a failed run of
    // gen-sessions so the observatory doesn't fill up with placeholders.
    if (req.url.split('?')[0] === '/api/admin/dev/purge-empty-sessions' && req.method === 'POST') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        try {
            const fs = require('fs');
            const path = require('path');
            const dir = process.env.SESSION_DATA_DIR || '/data/sessions';
            let deleted = 0, kept = 0;
            for (const f of fs.readdirSync(dir)) {
                if (!f.endsWith('.ndjson')) continue;
                const p = path.join(dir, f);
                const raw = fs.readFileSync(p, 'utf8');
                let hasTurn = false;
                for (const ln of raw.split('\n')) {
                    if (!ln.trim()) continue;
                    try {
                        const obj = JSON.parse(ln);
                        if (obj.type === 'turn' || obj.type === 'tool_call') { hasTurn = true; break; }
                    } catch (_) { /* skip bad line */ }
                }
                if (!hasTurn) {
                    try { fs.unlinkSync(p); deleted++; } catch (_) {}
                } else {
                    kept++;
                }
            }
            res.writeHead(200, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ deleted, kept }));
        } catch (e) {
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: e?.message || 'purge failed' }));
        }
        return;
    }

    // Clear the actor's conversation history. Also drops any attachments the
    // cleared turns referenced (PADROES 2.21 — apagar conversa apaga o que
    // ela carregava).
    if (req.url.split('?')[0] === '/api/admin/agent/history' && req.method === 'DELETE') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        try {
            const items = agentHistory.readAll(historyKey(sess), { limit: 10000 });
            let removed = 0;
            for (const it of items) {
                const ids = Array.isArray(it?.attachments) ? it.attachments : [];
                for (const aid of ids) { if (attachments.remove(aid)) removed++; }
            }
            if (removed) console.log('[admin] cleared ' + removed + ' attachments for ' + historyKey(sess));
        } catch (e) { console.warn('[admin] attachment cleanup failed:', e?.message || e); }
        agentHistory.clear(historyKey(sess));
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ ok: true }));
        return;
    }

    // Studio agent chat — protected by admin cookie. Client posts
    // { history: [...], message: '...' }, we run one agent turn and return
    // { text, history } to be echoed back on the next call.
    if (req.url === '/api/admin/studio-chat' && req.method === 'POST') {
        const session = await admin.requireAdminSession(req);
        if (!session) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        let body = '';
        req.on('data', (c) => { body += c.toString(); });
        req.on('end', async () => {
            try {
                const p = bodyObject(body);
                const userMessage = String(p.message || '').trim();
                if (!userMessage) {
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'message required' }));
                    return;
                }
                const history = Array.isArray(p.history) ? p.history : [];
                const page = typeof p.page === 'string' ? p.page : null;
                const started = Date.now();
                const out = await studioAgent.runTurn({ history, userMessage, page });
                console.log('[SERVER] /api/admin/studio-chat ->', {
                    ms: Date.now() - started, textLen: (out.text || '').length, historyLen: out.history.length
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify(out));
            } catch (e) {
                console.error('[SERVER] /api/admin/studio-chat error:', e?.message || e);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        });
        return;
    }

    // Simulator — admin-only. body: { personaName, guardrails, extraDirective,
    // userMessage, priorTurns?, replaySessionId?, replayTurnIndex? }
    // If replaySessionId+replayTurnIndex are provided, we prefill userMessage
    // and priorTurns from that session (if not redacted).
    if (req.url === '/api/admin/simulate' && req.method === 'POST') {
        const session = await admin.requireAdminSession(req);
        if (!session) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        let body = '';
        req.on('data', (c) => { body += c.toString(); });
        req.on('end', async () => {
            try {
                const p = bodyObject(body);
                let userMessage = p.userMessage;
                let priorTurns = Array.isArray(p.priorTurns) ? p.priorTurns : [];
                let originalResponse = null;
                if (p.replaySessionId && Number.isFinite(p.replayTurnIndex)) {
                    const rep = simulator.extractReplayableTurn(p.replaySessionId, p.replayTurnIndex);
                    if (rep.error) {
                        res.writeHead(400, { 'Content-Type': 'application/json' });
                        res.end(JSON.stringify({ error: rep.error, replay: rep }));
                        return;
                    }
                    userMessage = rep.userMessage;
                    priorTurns = rep.priorTurns;
                    originalResponse = rep.originalResponse;
                }
                const out = await simulator.simulate({
                    personaName: p.personaName || 'Erica',
                    guardrails: p.guardrails || '',
                    extraDirective: p.extraDirective || '',
                    userMessage,
                    priorTurns
                });
                res.writeHead(200, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ ok: true, simulated: out, originalResponse, userMessage }));
            } catch (e) {
                console.error('[SERVER] /api/admin/simulate error:', e?.message || e);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        });
        return;
    }

    // Simulator: coach presets — one entry per coaching framework file so the
    // operator picks "Supportive" / "Directive" / etc and the guardrails
    // textarea auto-fills with real production framework text.
    if (req.url === '/api/admin/simulator/presets' && req.method === 'GET') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        const contentStore = require('./lib/contentStore');
        const names = contentStore.listFrameworks();
        const presets = names.map((n) => {
            const r = contentStore.readFramework(n);
            return { id: n, name: n, source: r?.source || 'default', guardrails: r?.text || '' };
        });
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ presets }));
        return;
    }

    // Simulator: seed candidates — recent real (non-tester, non-synthetic)
    // sessions with their first user turn text as a seed for simulations.
    if (req.url.startsWith('/api/admin/simulator/seeds') && req.method === 'GET') {
        const sess = await admin.requireAdminSession(req);
        if (!sess) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        const sessionLog = require('./lib/sessionLog');
        const parsed = new URL(req.url, 'http://x');
        const limit = Math.min(40, Math.max(1, parseInt(parsed.searchParams.get('limit') || '15', 10)));
        const list = sessionLog.listSessions({ tester: 'exclude', limit: 200 });
        const seeds = [];
        for (const row of list) {
            if (seeds.length >= limit) break;
            if (row.actor?.caller === 'synthetic') continue;
            const data = sessionLog.readSession(row.sessionId);
            if (!data) continue;
            const firstUser = data.entries.find((e) => e.type === 'turn' && e.role === 'user' && e.text);
            if (!firstUser) continue;
            const text = typeof firstUser.text === 'string'
                ? firstUser.text
                : (firstUser.text?.redacted ? null : (firstUser.text?.text || null));
            if (!text || text.length < 8) continue;
            seeds.push({
                sessionId: row.sessionId,
                actor: row.actor?.email || row.actor?.userId || row.actor?.objectId || 'guest',
                turns: row.turns,
                startedAt: row.startedAt,
                seed: text.slice(0, 400)
            });
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ seeds }));
        return;
    }

    // Real multi-turn simulator — runs a conversation of `maxTurns` turns
    // between a fake user persona and the coach persona, streaming each
    // turn as it lands via SSE.
    if (req.url === '/api/admin/simulate-conversation' && req.method === 'POST') {
        const sessCheck = await admin.requireAdminSession(req);
        if (!sessCheck) {
            res.writeHead(401, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'auth_required' }));
            return;
        }
        let body = '';
        req.on('data', (c) => { body += c.toString(); });
        req.on('end', async () => {
            res.writeHead(200, {
                'Content-Type': 'text/event-stream',
                'Cache-Control': 'no-cache, no-transform',
                'Connection': 'keep-alive',
                'X-Accel-Buffering': 'no'
            });
            const send = (evt) => { try { res.write('data: ' + JSON.stringify(evt) + '\n\n'); } catch (_) {} };
            try {
                if (!openAIKey) { try { await fetchOpenAIKey(); } catch (_) {} }
                if (!openAIKey) { send({ type: 'error', message: 'OpenAI key unavailable' }); return; }
                const p = bodyObject(body);
                await simulator.simulateConversation({
                    coach: {
                        name: p.coachName || 'Erica',
                        guardrails: p.guardrails || '',
                        extraDirective: p.extraDirective || ''
                    },
                    userPersona: p.userPersona || '',
                    seedMessage: p.seedMessage || '',
                    priorTranscript: Array.isArray(p.priorTranscript) ? p.priorTranscript : [],
                    maxTurns: Math.min(20, Math.max(2, parseInt(p.maxTurns, 10) || 8))
                }, send);
            } catch (e) {
                send({ type: 'error', message: e?.message || 'simulation failed' });
            } finally {
                try { res.end(); } catch (_) {}
            }
        });
        return;
    }

    // Handle web search API requests
    if (req.url.startsWith('/api/search')) {
        logAt('info', '[SERVER] /api/search request received:', req.url);

        const url = new URL(req.url, `http://${req.headers.host}`);
        let query = url.searchParams.get('q');
        let apiKey = null;

        // If no query in URL, try to read POST body JSON { query: "...", apiKey?: "..." }
        if (!query && req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk.toString(); });
            req.on('end', () => {
                try {
                    if (body && body.trim() !== '') {
                        const parsed = bodyObject(body);
                        if (!query && parsed.query) query = parsed.query;
                        // Do not accept API keys from the client
                    }
                } catch (e) {
                    console.warn('[SERVER] /api/search - Failed to parse body JSON:', e);
                }

                // Fall back to server-fetched key if none provided
                if (!apiKey && openAIKey) {
                    apiKey = openAIKey;
                    console.log('[SERVER] /api/search - Using server-fetched OpenAI key');
                }

                logAt('debug', '[SERVER] /api/search - Query extracted:', query);

                if (!query) {
                    console.warn('[SERVER] /api/search - No query provided');
                    res.writeHead(400, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'Search query is required' }));
                    return;
                }

                if (!apiKey) {
                    console.warn('[SERVER] /api/search - Server OpenAI key not available');
                    res.writeHead(500, { 'Content-Type': 'application/json' });
                    res.end(JSON.stringify({ error: 'OpenAI key not available on server' }));
                    return;
                }

                // proceed with OpenAI call below using query/apiKey
                handleSearch(query, apiKey, res);
            });
            req.on('error', (err) => {
                console.error('[SERVER] /api/search - Request stream error:', err);
                res.writeHead(500, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Failed to read request body' }));
            });
            return; // stop further processing; will continue in handler
        }

        // Fall back to server-fetched key if none provided
        if (!apiKey && openAIKey) {
            apiKey = openAIKey;
            logAt('debug', '[SERVER] /api/search - Using server-fetched OpenAI key');
        }

        logAt('debug', '[SERVER] /api/search - Query extracted:', query);

        if (!query) {
            console.warn('[SERVER] /api/search - No query provided');
            res.writeHead(400, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'Search query is required' }));
            return;
        }

        if (!apiKey) {
            console.warn('[SERVER] /api/search - Server OpenAI key not available');
            res.writeHead(500, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: 'OpenAI key not available on server' }));
            return;
        }

        // proceed with OpenAI call using query/apiKey
        handleSearch(query, apiKey, res);
        return;
    }

    // Handle helpful resources fetch
    if (req.url.startsWith('/api/helpful-resources')) {
        const url = new URL(req.url, `http://${req.headers.host}`);
        let query = url.searchParams.get('q') || '';
        let type = url.searchParams.get('type') || '';
        let limit = Number.parseInt(url.searchParams.get('limit') || '', 10);

        if (req.method !== 'GET' && req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        const finalize = () => {
            const filePath = path.join(__dirname, 'resources', 'Helpful_Resources_content.json');
            fs.readFile(filePath, 'utf8', (error, content) => {
                if (error) {
                    console.error('[SERVER] /api/helpful-resources - File read error:', error);
                    res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'Failed to read resources file' }));
                    return;
                }

                try {
                    const parsed = JSON.parse(content);
                    const items = Array.isArray(parsed) ? parsed : [];
                    const normalizedQuery = query.trim().toLowerCase();
                    const normalizedType = type.trim().toLowerCase();
                    const maxLimit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, 50) : 10;

                    const filtered = items.filter((item) => {
                        if (!item || typeof item !== 'object') return false;
                        const itemType = String(item.type || '').toLowerCase();
                        if (normalizedType && itemType !== normalizedType) return false;
                        if (!normalizedQuery) return true;
                        const haystack = [
                            item.Name,
                            item.description,
                            item.type,
                            item.link
                        ]
                            .filter(Boolean)
                            .map((value) => String(value).toLowerCase())
                            .join(' ');
                        return haystack.includes(normalizedQuery);
                    });

                    const limited = filtered.slice(0, maxLimit);

                    res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({
                        items: limited,
                        total: items.length,
                        filtered: filtered.length,
                        limit: maxLimit
                    }));
                } catch (parseError) {
                    console.error('[SERVER] /api/helpful-resources - JSON parse error:', parseError);
                    res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'Failed to parse resources file' }));
                }
            });
        };

        if (req.method === 'POST') {
            let body = '';
            req.on('data', chunk => { body += chunk.toString(); });
            req.on('end', () => {
                try {
                    if (body && body.trim() !== '') {
                        const parsed = bodyObject(body);
                        if (typeof parsed.query === 'string') query = parsed.query;
                        if (typeof parsed.q === 'string') query = parsed.q;
                        if (typeof parsed.type === 'string') type = parsed.type;
                        if (Number.isFinite(parsed.limit)) limit = parsed.limit;
                    }
                } catch (e) {
                    console.warn('[SERVER] /api/helpful-resources - Failed to parse body JSON:', e);
                }
                finalize();
            });
            req.on('error', (err) => {
                console.error('[SERVER] /api/helpful-resources - Request stream error:', err);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Failed to read request body' }));
            });
            return;
        }

        finalize();
        return;
    }

    // SECURITY: Never expose OpenAI keys to the browser.
    // This endpoint is disabled by default. Enable only for local debugging by setting:
    //   ALLOW_OPENAI_KEY_ENDPOINT=true
    if (req.url.startsWith('/api/openai-key')) {
        const allow = String(process.env.ALLOW_OPENAI_KEY_ENDPOINT || '').toLowerCase() === 'true';
        if (!allow) {
            res.writeHead(404, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Not found' }));
            return;
        }
        // If explicitly enabled, keep legacy behavior (still not recommended for production)
        if (req.method !== 'GET') {
            res.writeHead(405, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }
        logAt('warn', '[SERVER] /api/openai-key - Request received (ALLOW_OPENAI_KEY_ENDPOINT=true)');
        if (!openAIKey) {
            try {
                fetchOpenAIKey().catch(() => { });
            } catch (_) { }
        }
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        res.end(JSON.stringify({ openAIkey: openAIKey, openAISecondarykey: openAISecondaryKey }));
        return;
    }

    // Handle summarization requests
    if (req.url.startsWith('/api/summarize')) {
        if (req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });
        req.on('end', () => {
            // Basic parsing
            let messages = [];
            try {
                const parsed = bodyObject(body);
                messages = parsed.messages || [];
            } catch (e) {
                console.warn('[SERVER] /api/summarize - Failed to parse body:', e);
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Invalid JSON body' }));
                return;
            }

            if (!messages || !Array.isArray(messages) || messages.length === 0) {
                res.writeHead(400, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'No messages provided to summarize' }));
                return;
            }

            // Ensure we have an API key
            if (!openAIKey) {
                // Try to fetch? relying on periodic fetch usually, but let's just fail fast or wait.
                // Ideally openAIKey is already set by startup or prior requests.
                console.warn('[SERVER] /api/summarize - No OpenAI key available');
                res.writeHead(503, { 'Content-Type': 'application/json' });
                res.end(JSON.stringify({ error: 'Server not ready (OpenAI key missing)' }));
                return;
            }

            // Call OpenAI for summarization
            const https = require('https');
            const summarySystemPrompt = "You are a helpful assistant. Summarize the following conversation messages into a detailed and comprehensive summary (2-3 paragraphs). Retain all key facts, user preferences, specific details, and important context for a future AI interaction. Do not be too brief; ensure that nuanced information is preserved so the AI does not lose context.";

            // Convert messages to a string block for the prompt to save complexity, or pass as chat messages
            // passing as chat messages is cleaner.
            const apiMessages = [
                { role: "system", content: summarySystemPrompt },
                { role: "user", content: JSON.stringify(messages) }
            ];

            const requestData = JSON.stringify({
                model: "gpt-4o-mini", // Cost-effective model for summarization
                messages: apiMessages,
                temperature: 0.5,
                max_tokens: 1000
            });

            const options = {
                hostname: 'api.openai.com',
                port: 443,
                path: '/v1/chat/completions',
                method: 'POST',
                headers: {
                    'Authorization': `Bearer ${openAIKey}`,
                    'Content-Type': 'application/json',
                    'Content-Length': Buffer.byteLength(requestData)
                }
            };

            const openaiReq = https.request(options, (openaiRes) => {
                let responseData = '';
                openaiRes.on('data', chunk => { responseData += chunk; });
                openaiRes.on('end', () => {
                    if (openaiRes.statusCode !== 200) {
                        console.error('[SERVER] /api/summarize - OpenAI error:', openaiRes.statusCode, responseData);
                        res.writeHead(502, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                        res.end(JSON.stringify({ error: 'Upstream summarization failed' }));
                        return;
                    }

                    try {
                        const result = JSON.parse(responseData);
                        const summary = result.choices?.[0]?.message?.content || null;

                        if (!summary) {
                            throw new Error('No content in OpenAI response');
                        }

                        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                        res.end(JSON.stringify({ summary }));

                    } catch (e) {
                        console.error('[SERVER] /api/summarize - Parse error:', e);
                        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                        res.end(JSON.stringify({ error: 'Failed to process summary' }));
                    }
                });
            });

            openaiReq.on('error', (e) => {
                console.error('[SERVER] /api/summarize - Request exception:', e);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Internal server error during summarization' }));
            });

            openaiReq.write(requestData);
            openaiReq.end();
        });
        return;
    }

    // Handle knowledge-search (AI-Coach-v3 grounding pipeline)
    // POST body: { query: string, scope?: 'frameworks'|'courses'|'user_data'|'all', userId?: string }
    // Returns:   { chunks: [...], answer: string, vectorStoreIds: [...] }
    // 'frameworks' and 'courses' search only their shared store
    // (FRAMEWORKS_STORE_ID, COURSES_STORE_ID): no prepared-member check and
    // no lookup of the person's store, which on a cold cache lists every
    // store. The signed identity is still resolved for every scope, these two
    // included: a token that fails verification (expired, bad signature,
    // wrong audience) is refused with a 401.
    if (req.url.startsWith('/api/knowledge-search')) {
        logAt('info', '[SERVER] /api/knowledge-search - Request received:', req.method);

        if (req.method !== 'POST') {
            res.writeHead(405, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const requestData = bodyObject(body);
                const query = String(requestData.query || '').trim();
                const scope = String(requestData.scope || 'all');
                const idn = signedIdentity.resolve(req, {
                    userId: requestData.userId ? String(requestData.userId) : null,
                    objectId: requestData.objectId ? String(requestData.objectId) : null
                }, { endpoint: 'knowledge-search', audit: auditLog, body: requestData });
                if (!idn.ok) return refuseIdentity(res, idn);

                if (!query) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'query is required' }));
                    return;
                }

                // The person's own store (reports, activity, memory) only for
                // an id prepared from this IP, or signed (SEC-02). 'user_data'
                // asks for nothing else → 403. 'all' still searches the shared
                // stores, without the person's, and says so: a 403 there would
                // take the coach's framework grounding down with it.
                let userId = null;
                let objectId = null;
                let userDataRefused = null;
                if ((scope === 'user_data' || scope === 'all') && (idn.userId || idn.objectId)) {
                    const access = memberAccess(req, idn);
                    if (access.ok) {
                        userId = access.userId;
                        objectId = access.objectId;
                    } else if (scope === 'user_data') {
                        return refuseNotPrepared(req, res, '/api/knowledge-search', idn, access.refused);
                    } else {
                        userDataRefused = 'not_prepared_from_this_address';
                        console.warn(`[SERVER] ⚠️ /api/knowledge-search - ${access.refused} not prepared from this ip (ip#${signedIdentity.ipHash(clientIp(req))}, identity ${idn.source}): scope 'all' searched WITHOUT the person's store`);
                    }
                }

                logAt('info', '[SERVER] /api/knowledge-search -', { scope, userId, objectId, userDataRefused, queryPreview: safePreview(query, 120) });

                const result = await vectorStore.searchKnowledge({ query, scope, userId, objectId });
                if (userDataRefused) result.userDataRefused = userDataRefused;

                logAt('info', '[SERVER] /api/knowledge-search -> chunks:', result.chunks.length, 'stores:', result.vectorStoreIds.length);

                res.writeHead(200, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify(result));
            } catch (e) {
                console.error('[SERVER] /api/knowledge-search error:', e?.message || e);
                const isNotReady = /not initialised/i.test(e?.message || '');
                res.writeHead(isNotReady ? 503 : 500, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        });
        return;
    }

    // Debug endpoint — one-shot introspection of everything Erica has for a
    // given user: activity events, vector store contents (file names +
    // previews), preparation cache size. Deliberately GET so Willian can
    // just paste it in a browser tab.
    // GET /api/debug/user?userId=X   or   ?objectId=Y
    if (req.url.startsWith('/api/debug/user')) {
        (async () => {
            try {
                // Any person's activity + vector-store files: Coach Studio
                // admins only (#28 — it was an open GET).
                const adminSession = await admin.requireAdminSession(req);
                if (!adminSession) {
                    res.writeHead(401, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
                    res.end(JSON.stringify({ error: 'admin session required' }));
                    return;
                }
                const url = new URL(req.url, `http://${req.headers.host}`);
                const userId = url.searchParams.get('userId') || null;
                const objectId = url.searchParams.get('objectId') || null;
                if (!userId && !objectId) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'userId or objectId required' }));
                    return;
                }
                const identifier = userId || objectId;
                const identifierType = userId ? 'userId' : 'objectId';

                const [activityResult, storeInfo] = await Promise.all([
                    activity.getActivityHistory({ identifier, identifierType }).catch((e) => ({ error: e?.message || String(e) })),
                    (async () => {
                        try {
                            const storeKey = identifierType === 'objectId' ? `guest-${identifier}` : identifier;
                            const storeId = await vectorStore.getUserVectorStoreId(storeKey);
                            if (!storeId) return { storeKey, storeId: null, files: [] };
                            const files = await vectorStore.listUserStoreFiles(storeId).catch(() => []);
                            return { storeKey, storeId, files };
                        } catch (e) {
                            return { error: e?.message || String(e) };
                        }
                    })()
                ]);

                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({
                    identifier,
                    identifierType,
                    activity: activityResult && activityResult.events
                        ? {
                            eventsCount: activityResult.events.length,
                            events: activityResult.events,
                            markdown: activityResult.markdown,
                            meta: activityResult.meta
                        }
                        : activityResult,
                    vectorStore: storeInfo
                }, null, 2));
            } catch (e) {
                console.error('[SERVER] /api/debug/user error:', e?.message || e);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        })();
        return;
    }

    // Handle user activity history fetch (Fase C.2)
    // POST body: { userId?: string, objectId?: string }
    // Returns:   { events: [...], meta: {...}, cached: N, delta: N }
    //
    // Uses cache-first strategy: reads the on-disk timeline for this
    // identifier, fetches delta from CleverTap since the last known event,
    // merges + persists, and returns the full timeline.
    if (req.url.startsWith('/api/user-activity')) {
        if (req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const requestData = bodyObject(body);
                const idn = signedIdentity.resolve(req, { userId: requestData.userId, objectId: requestData.objectId },
                    { endpoint: 'user-activity', audit: auditLog, body: requestData });
                if (!idn.ok) return refuseIdentity(res, idn);
                if (!idn.userId && !idn.objectId) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'userId or objectId required' }));
                    return;
                }
                // The person's activity timeline: an id prepared from this IP, or signed (SEC-01).
                const access = passMemberBinding(req, res, '/api/user-activity', idn);
                if (!access) return;
                const userId = access.userId;
                const objectId = access.objectId;

                if (!userId && !objectId) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'userId or objectId required' }));
                    return;
                }

                const identifier = userId || objectId;
                const identifierType = userId ? 'userId' : 'objectId';

                const result = await activity.getActivityHistory({ identifier, identifierType });

                logAt('info', '[SERVER] /api/user-activity ->', {
                    identifierType,
                    cached: result.cached,
                    delta: result.delta,
                    total: result.events.length
                });

                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({
                    events: result.events,
                    meta: result.meta,
                    cached: result.cached,
                    delta: result.delta
                }));

                // Also index the fresh timeline into the vector store so
                // search_knowledge (scope=user_data) can find activity chunks.
                // Fire-and-forget after the response has been sent.
                if (result.events.length > 0) {
                    vectorStore.syncUserActivity({
                        identifier,
                        identifierType,
                        markdown: result.markdown
                    })
                        .then((vsRes) => {
                            if (vsRes && vsRes.changed) {
                                logAt('info', '[SERVER] ✅ activity indexed to vector store', {
                                    storeId: vsRes.storeId,
                                    fileId: vsRes.fileId,
                                    purgedCount: vsRes.purgedCount
                                });
                            }
                        })
                        .catch((err) => {
                            logAt('warn', '[SERVER] ⚠️ activity vector-store sync failed:', err?.message || err);
                        });
                }
            } catch (e) {
                console.error('[SERVER] /api/user-activity error:', e?.message || e);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        });
        return;
    }

    // The coach's clipboard (#23): Erica's private notes about the person.
    // An unsigned userId or guest objectId opens it only when the preparation
    // for it came from this IP, exactly as for conversation history (SEC-01;
    // memberAccess above). Neither route ever returns more than the rendered
    // block for the caller's own identity.
    //
    //   POST /api/clipboard/block   { sessionId?, userId?, objectId?, caller? } -> { text, lines }
    //   POST /api/clipboard/distill { sessionId, userId?, objectId?, caller?, turns[], cursor, visitAt? } -> { ok, skipped?, diff? }
    // Coach settings (lib/userSettings.js): the image card / voice, the voice
    // step, names given to the coach, the coaching style. Signed-in: kept per
    // userId ('account'). Guest: per CleverTap id for one visit ('visit');
    // nothing on the device. No identity: 'none'.
    //   POST /api/user-settings { userId?, objectId?, set?: {…}, by? } -> { scope, settings, changed? }
    if (req.url.startsWith('/api/user-settings')) {
        const reply = (status, obj) => {
            res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(obj));
        };
        if (req.method !== 'POST') return reply(405, { error: 'Method not allowed' });
        let body = '';
        let tooBig = false;
        req.on('data', (chunk) => { body += chunk.toString(); if (body.length > 8 * 1024) { tooBig = true; req.destroy(); } });
        req.on('end', () => {
            if (tooBig) return;
            let p;
            try { p = bodyObject(body); } catch (_) { return reply(400, { error: 'invalid JSON' }); }
            const idn = signedIdentity.resolve(req, { userId: typeof p.userId === 'string' ? p.userId : null, objectId: typeof p.objectId === 'string' ? p.objectId : null },
                { endpoint: 'user-settings', audit: auditLog, body: p });
            if (!idn.ok) return refuseIdentity(res, idn);
            if (!userSettings.keyFor({ userId: idn.userId, objectId: idn.objectId })) return reply(200, { scope: 'none', settings: null });
            // Read and write alike: an id prepared from this IP, or signed (SEC-01).
            const access = passMemberBinding(req, res, '/api/user-settings', idn);
            if (!access) return;
            const ident = { userId: access.userId, objectId: access.objectId };
            try {
                if (p.set && typeof p.set === 'object') {
                    const { settings, changed, scope } = userSettings.update(ident, p.set, { by: typeof p.by === 'string' ? p.by : 'picker' });
                    return reply(200, { scope, settings, changed });
                }
                return reply(200, { scope: ident.userId ? 'account' : 'visit', settings: userSettings.read(ident) });
            } catch (e) {
                console.error('[SERVER] /api/user-settings error:', e?.message || e);
                return reply(500, { error: 'settings unavailable' });
            }
        });
        return;
    }

    // In-chat AI Navigator (lib/navigatorInfer.js): the three Navigator tags
    // read from this visit's first exchanges → a coaching style.
    //   POST /api/navigator/infer { sessionId, userId?, objectId?, turns[], turnIndex } -> { tags, confidence, style, autonomy, via, ready, ask }
    if (req.url.startsWith('/api/navigator/infer')) {
        const reply = (status, obj) => {
            res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
            res.end(JSON.stringify(obj));
        };
        if (req.method !== 'POST') return reply(405, { error: 'Method not allowed' });
        let body = '';
        let tooBig = false;
        req.on('data', (chunk) => { body += chunk.toString(); if (body.length > 32 * 1024) { tooBig = true; req.destroy(); } });
        req.on('end', async () => {
            if (tooBig) return;
            let p;
            try { p = bodyObject(body); } catch (_) { return reply(400, { error: 'invalid JSON' }); }
            const idn = signedIdentity.resolve(req, { userId: typeof p.userId === 'string' ? p.userId : null, objectId: typeof p.objectId === 'string' ? p.objectId : null },
                { endpoint: 'navigator-infer', audit: auditLog, body: p });
            if (!idn.ok) return refuseIdentity(res, idn);
            const sid = typeof p.sessionId === 'string' && /^s-[A-Za-z0-9_-]{4,60}$/.test(p.sessionId) ? p.sessionId : null;
            if (!sid) return reply(400, { error: 'sessionId required' });
            if (!navigatorInfer.allowCall(sid)) return reply(429, { error: `at most ${navigatorInfer.CALLS_PER_VISIT_MAX} per visit` });
            const turnIndex = Number.isInteger(p.turnIndex) ? p.turnIndex : null;
            try {
                const r = await navigatorInfer.infer({ client: vectorStore.getClientOrNull(), model: process.env.NAVIGATOR_MODEL || 'gpt-4.1-mini', turns: p.turns });
                sessionLog.logEvent(sid, { name: 'style_inferred', meta: { tags: r.tags, confidence: r.confidence, style: r.style, autonomy: r.autonomy, via: r.via, ready: r.ready, ask: r.ask ? r.ask.id : null, turnIndex, model: r.model } });
                if (r.usage) sessionLog.logUsage(sid, { source: 'navigator.infer', model: r.model, responseId: r.responseId, usage: r.usage });
                console.log(`[navigator] ${sid} turn ${turnIndex}: ${Object.values(r.tags).join('|') || '(none)'} → ${r.style || '-'} (${r.via}${r.ready ? ', ready' : ''})`);
                return reply(200, { tags: r.tags, confidence: r.confidence, style: r.style, autonomy: r.autonomy, via: r.via, ready: r.ready, ask: r.ask });
            } catch (e) {
                console.error(`[navigator] ❌ ${sid} inference failed:`, e?.message || e);
                sessionLog.logEvent(sid, { name: 'style_inference_failed', meta: { error: String(e?.message || e).slice(0, 200), turnIndex } });
                return reply(502, { error: 'navigator inference failed' });
            }
        });
        return;
    }

    if (req.url.startsWith('/api/clipboard/block') || req.url.startsWith('/api/clipboard/distill')) {
        const isDistill = req.url.startsWith('/api/clipboard/distill');
        if (req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }
        let body = '';
        let tooBig = false;
        req.on('data', (chunk) => {
            body += chunk.toString();
            if (body.length > 96 * 1024) { tooBig = true; req.destroy(); }
        });
        req.on('end', async () => {
            if (tooBig) return;
            const reply = (status, obj) => {
                res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
                res.end(JSON.stringify(obj));
            };
            let p;
            try { p = bodyObject(body); } catch (_) { return reply(400, { error: 'invalid JSON' }); }
            const idn = signedIdentity.resolve(req, { userId: typeof p.userId === 'string' ? p.userId : null, objectId: typeof p.objectId === 'string' ? p.objectId : null },
                { endpoint: 'clipboard', audit: auditLog, body: p });
            if (!idn.ok) return refuseIdentity(res, idn);
            const access = passMemberBinding(req, res, `/api/clipboard/${isDistill ? 'distill' : 'block'}`, idn);
            if (!access) return;
            const identity = { userId: access.userId, objectId: access.objectId, caller: p.caller || null };
            const sid = typeof p.sessionId === 'string' ? p.sessionId : null;
            try {
                if (!isDistill) {
                    const block = coachClipboard.blockForVisit(identity);
                    if (sid && block.key) {
                        sessionLog.logEvent(sid, { name: 'clipboard_read', meta: { key: block.key, lines: block.lines, omitted: block.omitted || 0, chars: block.text.length, adopted: !!block.adopted } });
                    }
                    return reply(200, { text: block.text, lines: block.lines });
                }
                const result = await coachClipboard.runDistill(
                    { ...identity, sessionId: sid, turns: p.turns, cursor: typeof p.cursor === 'string' ? p.cursor.slice(0, 120) : null, visitAt: typeof p.visitAt === 'string' ? p.visitAt.slice(0, 40) : null },
                    { client: vectorStore.getClientOrNull(), model: process.env.CLIPBOARD_MODEL || 'gpt-4.1-mini', sessionLog }
                );
                return reply(result.ok ? 200 : 502, result);
            } catch (e) {
                console.error(`[SERVER] /api/clipboard/${isDistill ? 'distill' : 'block'} error:`, e?.message || e);
                return reply(500, { error: 'clipboard error' });
            }
        });
        return;
    }

    // Handle follow-up suggestions (dynamic quick-action pills)
    // POST body: { messages: [...], persona?: string }
    // Returns:   { suggestions: string[], model: string }
    if (req.url.startsWith('/api/suggest-followups')) {
        if (req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const requestData = bodyObject(body);
                const messages = Array.isArray(requestData.messages) ? requestData.messages : [];
                const persona = String(requestData.persona || '');
                // Optional live activity context so starter pills reference
                // what the user actually just did (and continuation pills can
                // ground back into telemetry when relevant).
                const activity = typeof requestData.activity === 'string' ? requestData.activity : null;

                const result = await vectorStore.suggestFollowUps({ messages, persona, activity });

                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify(result));
            } catch (e) {
                console.error('[SERVER] /api/suggest-followups error:', e?.message || e);
                const isNotReady = /not initialised/i.test(e?.message || '');
                res.writeHead(isNotReady ? 503 : 500, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        });
        return;
    }

    // Handle deep-think reasoning (AI-Coach-v3 reasoning layer)
    // POST body: { query: string, context?: string }
    // Returns:   { reasoning, answer, model }
    if (req.url.startsWith('/api/deep-think')) {
        logAt('info', '[SERVER] /api/deep-think - Request received:', req.method);

        if (req.method !== 'POST') {
            res.writeHead(405, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', (chunk) => { body += chunk.toString(); });
        req.on('end', async () => {
            try {
                const requestData = bodyObject(body);
                const query = String(requestData.query || '').trim();
                const context = String(requestData.context || '');

                if (!query) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'query is required' }));
                    return;
                }

                logAt('info', '[SERVER] /api/deep-think -', {
                    queryPreview: safePreview(query, 120),
                    contextLength: context.length
                });

                const result = await vectorStore.deepThink({ query, context });

                logAt('info', '[SERVER] /api/deep-think ->', {
                    model: result.model,
                    reasoningChars: (result.reasoning || '').length,
                    reasoningSummaryChars: (result.reasoningSummary || '').length,
                    answerChars: (result.answer || '').length
                });

                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify(result));
            } catch (e) {
                console.error('[SERVER] /api/deep-think error:', e?.message || e);
                const isNotReady = /not initialised/i.test(e?.message || '');
                res.writeHead(isNotReady ? 503 : 500, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: e?.message || 'Internal error' }));
            }
        });
        return;
    }

    // Lightweight liveness endpoint for Railway. Keep it independent from
    // OpenAI and upstream services so it reflects whether this process can
    // accept requests without exposing configuration or credentials.
    if (req.url.split('?')[0] === '/api/health') {
        if (req.method !== 'GET' && req.method !== 'HEAD') {
            res.writeHead(405, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*',
                'Allow': 'GET, HEAD'
            });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        const payload = JSON.stringify({ ...createHealthPayload({ failures: failureStats.snapshot() }), goLive: goLive.isOn(), firstAnswers: firstAnswerWatch.snapshot(), bodyTooLarge: bodyLimit.snapshot() });
        res.writeHead(200, {
            'Content-Type': 'application/json',
            'Cache-Control': 'no-store',
            'Access-Control-Allow-Origin': '*'
        });
        res.end(req.method === 'HEAD' ? undefined : payload);
        return;
    }

    // Handle Erica preparation API requests
    if (req.url.startsWith('/api/erica-preparation')) {
        logAt('info', '[SERVER] /api/erica-preparation - Request received:', req.method, req.url);
        if (!passRateLimit(req, res, '/api/erica-preparation')) return;

        if (req.method !== 'POST') {
            res.writeHead(405, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
        });

        req.on('end', async () => {
            // Set once the visit is opened, so every fallback below can still
            // hand the client its visit id.
            let prepSessionId = null;
            try {
                logAt('debug', '[SERVER] /api/erica-preparation - Body received:', safePreview(body, 500));

                if (!body || body.trim() === '') {
                    console.error('[SERVER] /api/erica-preparation - Empty body');
                    res.writeHead(400, {
                        'Content-Type': 'application/json',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: 'Request body is required' }));
                    return;
                }

                const requestData = bodyObject(body);
                console.log('[SERVER] /api/erica-preparation - Parsed data:', requestData);

                // Who this is (#28): from the Wix-signed token when there is one;
                // the loose userId/email only while ERICA_REQUIRE_SIGNED_IDENTITY
                // is off. objectId (CleverTap, guest) stays unsigned either way.
                // The Studio Simulator poses as a user: allowed for an admin session only.
                const simulatorCaller = String(requestData.caller || '').toLowerCase().includes('simulator') || String(req.url || '').includes('simulator=1');
                const trustLoose = simulatorCaller && signedIdentity.status().required && !signedIdentity.tokenFrom(req, requestData)
                    ? !!(await admin.requireAdminSession(req)) : false;
                const idn = signedIdentity.resolve(req, { userId: requestData.userId, email: requestData.email, objectId: requestData.objectId },
                    { endpoint: 'erica-preparation', audit: auditLog, body: requestData, trustLoose });
                if (!idn.ok) return refuseIdentity(res, idn);
                const userId = idn.userId;
                const email = idn.email;
                const objectId = idn.objectId;
                if (idn.source === 'unsigned') logAt('info', '[SERVER] /api/erica-preparation - identity is UNSIGNED (loose userId/email; ERICA_REQUIRE_SIGNED_IDENTITY off)');
                // This IP may now read / save this userId's history and member
                // data (lib/historyGuard.js; memberAccess). Signed too: if a later
                // call arrives without its token, it still passes. The guest's
                // CleverTap objectId binds in its own map, for its own data.
                if (userId) historyGuard.bind(clientIp(req), userId);
                if (objectId) guestBindings.bind(clientIp(req), objectId);

                // NEW-3: an open coach refused after a restart or an address
                // change asks for the binding alone. Same identity rules, same
                // rate limit, same binding as above; none of the preparation's
                // work (Wix, stores, a new session).
                if (requestData.bindOnly === true) {
                    logAt('info', `[SERVER] /api/erica-preparation - bind only (${userId ? 'userId' : ''}${userId && objectId ? ' + ' : ''}${objectId ? 'objectId' : ''}${!userId && !objectId ? 'nothing to bind' : ''})`);
                    res.writeHead(204, { 'Access-Control-Allow-Origin': '*', 'Cache-Control': 'no-store' });
                    res.end();
                    return;
                }

                if (!userId && !email) {
                    logAt('info', '[SERVER] /api/erica-preparation - No userId/email provided; proceeding in guest mode');
                }

                // Simulator mode: coach embedded in admin simulator (?simulator=1
                // OR caller=admin-simulator). We skip CleverTap activity sync so
                // testing does not read/write anything that could pollute v2.
                const isSimulatorMode = String(requestData.caller || '').toLowerCase().includes('simulator')
                    || String(req.url || '').includes('simulator=1');

                logAt('info', '[SERVER] /api/erica-preparation - Request for:', { userId: userId || null, email: email || null, simulator: isSimulatorMode });

                // Allocate a session id for the Coach Studio observatory.
                // Deterministic on the strongest available identifier so a
                // reconnect within the same browser reuses the same file
                // instead of piling up empty NDJSONs.
                // One session per page visit (#27): the client sends the id it
                // already holds so a reconnect within the page resumes it.
                const sessionId = sessionLog.startSession({
                    email, userId, objectId,
                    caller: requestData.caller || null,
                    url: req.headers.referer || null,
                    resumeSessionId: typeof requestData.sessionId === 'string' ? requestData.sessionId : null,
                    identitySource: idn.source,
                    // Onboarding pipeline (lib/pipeline.js): today's flow is inchat@1.
                    onboarding: { variant: pipeline.VARIANT, context: pipeline.sanitizeContext(requestData.context, { caller: requestData.caller, referer: req.headers.referer }) }
                });
                prepSessionId = sessionId;

                // Check cache first
                // #61: the person's own Wix site answers; a guest's preparation
                // is generic and keeps the configured site.
                const wix = wixTarget(userId || email ? requestData.context && requestData.context.hostPage : null);
                const cacheKey = (wix.host === ERICA_API_HOST ? '' : wix.host + '|') + getPrepCacheKey(userId, email);
                const cached = prepCache.get(cacheKey);
                const now = Date.now();
                const ttl = cacheKey === '__guest__' ? PREP_CACHE_GUEST_TTL_MS : PREP_CACHE_AUTH_TTL_MS;
                const cachedTtl = cached && cached.fallback ? PREP_CACHE_FALLBACK_TTL_MS : ttl;

                if (cached && (now - cached.ts) < cachedTtl) {
                    // Cache hit - return immediately
                    logAt(cached.fallback ? 'warn' : 'info', `[SERVER] ${cached.fallback ? '🛡️' : '✅'} /api/erica-preparation - Cache HIT${cached.fallback ? ' (FALLBACK — Wix failed moments ago)' : ''}:`, cacheKey, {
                        age: Math.round((now - cached.ts) / 1000) + 's',
                        ttl: Math.round(cachedTtl / 1000) + 's'
                    });
                    if (cached.fallback) {
                        sessionLog.logEvent(sessionId, { name: 'prep_fallback', meta: { reason: 'cached', upstreamStatus: cached.upstreamStatus || null, ageS: Math.round((now - cached.ts) / 1000) } });
                    }

                    const responseHeaders = {
                        'Content-Type': cached.headers['content-type'] || 'application/json',
                        'Access-Control-Allow-Origin': '*',
                        'Access-Control-Expose-Headers': 'X-Session-Id, X-Erica-Fallback',
                        'Cache-Control': cached.fallback ? 'no-store' : cacheKey === '__guest__' ? 'public, max-age=86400' : 'private, max-age=120',
                        'X-Cache': 'HIT',
                        'X-Session-Id': sessionId,
                        ...(cached.fallback ? { 'X-Erica-Fallback': 'true' } : {})
                    };

                    // Inject canonical Injected Data blocks (courses / quizzes /
                    // safety rules) into customInstructions before returning.
                    // Idempotent — strips prior injection so cache-hit boots
                    // pick up latest admin edits.
                    const patchedData = injectCanonicalBlocksIntoPrep(cached.data);
                    res.writeHead(cached.statusCode, responseHeaders);
                    res.end(patchedData);

                    // Best-effort sync to user's vector store. Cheap when unchanged
                    // (hash cache short-circuits). Never blocks the response.
                    if (!cached.fallback && runtimeConfig.isEnabled('user_report')) syncPreparationToVectorStore(userId, cached.data);
                    // Activity keeps its own on-disk cache so a repeated cache-hit
                    // here is still cheap. Signed-in users use userId; guest users
                    // use their bridged objectId.
                    if (!isSimulatorMode && runtimeConfig.isEnabled('activity_timeline')) syncActivityForSession(userId, objectId);
                    return;
                }

                // Cache miss - proceed with proxy
                if (cached) {
                    logAt('info', '[SERVER] ⏰ /api/erica-preparation - Cache EXPIRED:', cacheKey, {
                        age: Math.round((now - cached.ts) / 1000) + 's'
                    });
                    prepCache.delete(cacheKey);
                } else {
                    logAt('info', '[SERVER] ❌ /api/erica-preparation - Cache MISS:', cacheKey);
                }

                // Proxy to configurable preparation backend (real mode)
                const https = require('https');

                const payload = {};
                if (userId) payload.userId = userId;
                if (email) payload.email = email;

                const postData = JSON.stringify(payload);

                const options = {
                    hostname: wix.host,
                    port: 443,
                    path: PREP_PATH,
                    method: 'POST',
                    headers: {
                        ...wix.auth,
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(postData, 'utf8'),
                        // Emulate a standard browser to avoid aggressive WAF/bot blocking (429s)
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                        'Accept': 'application/json, text/plain, */*',
                        'Accept-Language': 'en-US,en;q=0.9',
                        'Connection': 'keep-alive',
                        'Origin': wix.origin,
                        'Referer': wix.origin + '/'
                    }
                };

                logAt('info', '[SERVER] /api/erica-preparation - Proxying to:', `${options.hostname}${options.path}`);

                const externalReq = https.request(options, (externalRes) => {
                    let responseData = '';

                    externalRes.on('data', (chunk) => {
                        responseData += chunk;
                    });

                    externalRes.on('end', () => {
                        const statusCode = externalRes.statusCode || 500;

                        // FALLBACK: If upstream API returns non-200, use local fallback file
                        if (statusCode !== 200) {
                            console.warn(`[SERVER] /api/erica-preparation - Upstream returned ${statusCode}, attempting fallback...`);
                            servePrepFallback(res, cacheKey, now, sessionId, { reason: 'upstream_status', upstreamStatus: statusCode });
                            return;
                        }

                        // Cache successful responses (200 OK only)
                        if (statusCode === 200) {
                            prepCache.set(cacheKey, {
                                ts: now,
                                data: responseData,
                                statusCode: statusCode,
                                headers: externalRes.headers
                            });
                            logAt('info', '[SERVER] 💾 /api/erica-preparation - Cached response:', cacheKey, {
                                size: responseData.length,
                                ttl: Math.round(ttl / 1000) + 's'
                            });
                        }

                        const responseHeaders = {
                            'Content-Type': externalRes.headers['content-type'] || 'application/json',
                            'Access-Control-Allow-Origin': '*',
                            'Access-Control-Expose-Headers': 'X-Session-Id',
                            'Cache-Control': cacheKey === '__guest__' ? 'public, max-age=86400' : 'private, max-age=120',
                            'X-Cache': 'MISS',
                            'X-Session-Id': sessionId
                        };
                        // Inject canonical Injected Data blocks — same
                        // idempotent helper the cache-hit branch uses.
                        const patchedResponse = injectCanonicalBlocksIntoPrep(responseData);
                        res.writeHead(statusCode, responseHeaders);
                        res.end(patchedResponse);

                        // Best-effort sync to user's vector store (see helper above).
                        if (runtimeConfig.isEnabled('user_report')) syncPreparationToVectorStore(userId, responseData);
                        // And pull latest CleverTap activity delta, index to
                        // vector store. Uses userId when present, otherwise
                        // the guest objectId bridged from the parent page.
                        if (!isSimulatorMode && runtimeConfig.isEnabled('activity_timeline')) syncActivityForSession(userId, objectId);
                    });
                });

                externalReq.on('error', (error) => {
                    console.error('[SERVER] /api/erica-preparation - Upstream request error:', error);
                    // FALLBACK: On network error, use local fallback file
                    servePrepFallback(res, cacheKey, now, sessionId, { reason: 'upstream_error', error: error?.code || error?.message || null });
                });

                externalReq.write(postData, 'utf8');
                externalReq.end();
            } catch (error) {
                console.error('[SERVER] /api/erica-preparation - Handler error:', error);
                // FALLBACK: On handler error, try fallback
                const cacheKeyFallback = getPrepCacheKey(req.userId, req.email);
                servePrepFallback(res, cacheKeyFallback, Date.now(), prepSessionId, { reason: 'handler_error', error: error?.message || null });
            }
        });

        req.on('error', (error) => {
            console.error('[SERVER] /api/erica-preparation - Request stream error:', error);
            res.writeHead(500, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: error.message }));
        });

        return;
    }

    // Helper to serve ericaPreparationFallBack.txt
    // `sessionId`: the visit the handler already opened. The client needs it
    // here too, or it invents an s-c- id and the visit's events land apart
    // from its actor/identity in the Studio.
    // `why`: { reason: upstream_status | upstream_error | handler_error,
    // upstreamStatus?, error? }. The visit records a prep_fallback event:
    // Erica ran without this person's preparation, and the Studio says so.
    function servePrepFallback(res, cacheKey, now, sessionId, why = {}) {
        const fallbackPath = path.join(__dirname, 'ericaPreparationFallBack.txt');
        const meta = { reason: why.reason || 'unknown', upstreamStatus: why.upstreamStatus || null, error: why.error ? String(why.error).slice(0, 200) : null, cached: false };
        fs.readFile(fallbackPath, 'utf8', (err, data) => {
            if (err) {
                console.error('[SERVER] ❌ /api/erica-preparation - Fallback file error:', err.message);
                sessionLog.logEvent(sessionId, { name: 'prep_fallback', meta: { ...meta, fallbackMissing: true } });
                res.writeHead(503, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'Service Unavailable (Upstream failed and fallback missing)' }));
                return;
            }

            console.warn('[SERVER] 🛡️ /api/erica-preparation - Serving fallback response for:', cacheKey, { sessionId: sessionId || null, reason: meta.reason, upstreamStatus: meta.upstreamStatus, cachedFor: Math.round(PREP_CACHE_FALLBACK_TTL_MS / 1000) + 's' });
            sessionLog.logEvent(sessionId, { name: 'prep_fallback', meta });

            // Cache the fallback briefly (see PREP_CACHE_FALLBACK_TTL_MS): a
            // reload burst doesn't re-hit Wix, recovery shows within seconds.
            prepCache.set(cacheKey, {
                ts: now,
                data: data,
                statusCode: 200,
                headers: { 'content-type': 'application/json' },
                fallback: true,
                upstreamStatus: meta.upstreamStatus
            });

            res.writeHead(200, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*',
                'Access-Control-Expose-Headers': 'X-Session-Id, X-Erica-Fallback',
                'Cache-Control': 'no-store',
                'X-Erica-Fallback': 'true',
                'X-Cache': 'MISS',
                ...(sessionId ? { 'X-Session-Id': sessionId } : {})
            });
            // Fallback path also gets canonical blocks — Erica still needs
            // the right names/URLs even in degraded mode.
            res.end(injectCanonicalBlocksIntoPrep(data));
        });
    }

    // Handle conversation history save API requests
    if (req.url.startsWith('/api/conversation-history-save')) {
        if (!passRateLimit(req, res, '/api/conversation-history-save')) return;
        if (req.method !== 'POST') {
            res.writeHead(405, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
        });

        req.on('end', () => {
            try {
                const requestData = bodyObject(body);
                const idn = signedIdentity.resolve(req, { userId: requestData.userId }, { endpoint: 'conversation-history-save', audit: auditLog, body: requestData });
                if (!idn.ok) return refuseIdentity(res, idn);
                if (signedIdentity.status().required && idn.source !== 'signed') return refuseIdentity(res, { reason: 'signed identity required' });
                if (!passHistoryBinding(req, res, '/api/conversation-history-save', idn)) return;
                const userId = idn.userId;
                const text = requestData.text;

                if (!userId || !text) {
                    res.writeHead(400, {
                        'Content-Type': 'application/json',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: 'userId and text are required' }));
                    return;
                }

                const wix = wixTarget(requestData.hostPage);
                const https = require('https');
                const postData = JSON.stringify({
                    userId: userId,
                    text: text
                });

                const options = {
                    hostname: wix.host,
                    port: 443,
                    path: '/_functions/ericaConversationHistorySave',
                    method: 'POST',
                    headers: {
                        ...wix.auth,
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(postData, 'utf8'),
                        // Emulate a standard browser to avoid aggressive WAF/bot blocking (429s)
                        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
                        'Accept': 'application/json, text/plain, */*',
                        'Accept-Language': 'en-US,en;q=0.9',
                        'Connection': 'keep-alive',
                        'Origin': wix.origin,
                        'Referer': wix.origin + '/'
                    }
                };

                const externalReq = https.request(options, (externalRes) => {
                    let responseData = '';

                    externalRes.on('data', (chunk) => {
                        responseData += chunk;
                    });

                    externalRes.on('end', () => {
                        const responseHeaders = {
                            'Content-Type': externalRes.headers['content-type'] || 'application/json',
                            'Access-Control-Allow-Origin': '*'
                        };

                        res.writeHead(externalRes.statusCode, responseHeaders);
                        res.end(responseData);
                    });
                });

                externalReq.on('error', (error) => {
                    console.error('[SERVER] /api/conversation-history-save - Request error:', error);
                    res.writeHead(500, {
                        'Content-Type': 'application/json',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: error.message }));
                });

                externalReq.write(postData, 'utf8');
                externalReq.end();
            } catch (error) {
                console.error('[SERVER] /api/conversation-history-save - Parse error:', error);
                res.writeHead(500, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: error.message }));
            }
        });

        req.on('error', (error) => {
            console.error('[SERVER] /api/conversation-history-save - Request stream error:', error);
            res.writeHead(500, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: error.message }));
        });

        return;
    }

    // Handle conversation history fetch API requests
    if (req.url.startsWith('/api/conversation-history-fetch')) {
        const reqId = makeReqId('histfetch');
        const startMs = Date.now();
        logAt('info', '[SERVER] /api/conversation-history-fetch - Request received:', { reqId, method: req.method, url: req.url });
        if (!passRateLimit(req, res, '/api/conversation-history-fetch')) return;

        if (req.method !== 'POST') {
            res.writeHead(405, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
        });

        req.on('end', () => {
            try {
                if (ERICA_DEBUG_HISTORY) {
                    logAt('debug', '[SERVER] /api/conversation-history-fetch - Body received:', safePreview(body, 400));
                }
                const requestData = bodyObject(body);
                const idn = signedIdentity.resolve(req, { userId: requestData.userId }, { endpoint: 'conversation-history-fetch', audit: auditLog, body: requestData });
                if (!idn.ok) return refuseIdentity(res, idn);
                if (signedIdentity.status().required && idn.source !== 'signed') return refuseIdentity(res, { reason: 'signed identity required' });
                if (!passHistoryBinding(req, res, '/api/conversation-history-fetch', idn)) return;
                const userId = idn.userId;

                if (!userId) {
                    logAt('warn', '[SERVER] /api/conversation-history-fetch - No userId in request:', { reqId });
                    res.writeHead(400, {
                        'Content-Type': 'application/json',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: 'userId is required' }));
                    return;
                }

                if (ERICA_DEBUG_HISTORY) {
                    logAt('debug', '[SERVER] /api/conversation-history-fetch - Request for userId:', { reqId, userId });
                }

                const wix = wixTarget(requestData.hostPage);
                const https = require('https');
                const postData = JSON.stringify({
                    userId: userId
                });

                const options = {
                    hostname: wix.host,
                    port: 443,
                    path: '/_functions/ericaConversationHistoryFetch',
                    method: 'POST',
                    headers: {
                        ...wix.auth,
                        'Content-Type': 'application/json',
                        'Content-Length': Buffer.byteLength(postData, 'utf8')
                    }
                };

                if (ERICA_DEBUG_HISTORY) {
                    logAt('debug', '[SERVER] /api/conversation-history-fetch - Proxying to:', options.hostname + options.path);
                }

                const externalReq = https.request(options, (externalRes) => {
                    let responseData = '';

                    const status = externalRes.statusCode;
                    const retryAfter = externalRes.headers?.['retry-after'] || null;
                    const rateLimit = {
                        limit: externalRes.headers?.['x-ratelimit-limit'] || null,
                        remaining: externalRes.headers?.['x-ratelimit-remaining'] || null,
                        reset: externalRes.headers?.['x-ratelimit-reset'] || null
                    };
                    if (status === 429 || ERICA_DEBUG_HISTORY) {
                        logAt('warn', '[SERVER] /api/conversation-history-fetch - External response:', {
                            reqId,
                            status,
                            retryAfter,
                            rateLimit
                        });
                    } else {
                        logAt('info', '[SERVER] /api/conversation-history-fetch - External response status:', status);
                    }

                    externalRes.on('data', (chunk) => {
                        responseData += chunk;
                    });

                    externalRes.on('end', () => {
                        const durationMs = Date.now() - startMs;
                        if (status === 429 || ERICA_DEBUG_HISTORY) {
                            logAt('warn', '[SERVER] /api/conversation-history-fetch - Completed:', {
                                reqId,
                                durationMs,
                                bytes: responseData.length,
                                responsePreview: safePreview(responseData, 260)
                            });
                        } else {
                            logAt('info', '[SERVER] /api/conversation-history-fetch - Completed:', { reqId, durationMs, bytes: responseData.length });
                        }
                        const responseHeaders = {
                            'Content-Type': externalRes.headers['content-type'] || 'application/json',
                            'Access-Control-Allow-Origin': '*'
                        };

                        res.writeHead(externalRes.statusCode, responseHeaders);
                        res.end(responseData);
                    });
                });

                externalReq.on('error', (error) => {
                    logAt('error', '[SERVER] /api/conversation-history-fetch - Request error:', { reqId, message: error.message, code: error.code });
                    res.writeHead(500, {
                        'Content-Type': 'application/json',
                        'Access-Control-Allow-Origin': '*'
                    });
                    res.end(JSON.stringify({ error: error.message }));
                });

                externalReq.write(postData, 'utf8');
                externalReq.end();
            } catch (error) {
                logAt('error', '[SERVER] /api/conversation-history-fetch - Parse error:', { reqId, message: error.message });
                res.writeHead(500, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*'
                });
                res.end(JSON.stringify({ error: error.message }));
            }
        });

        req.on('error', (error) => {
            logAt('error', '[SERVER] /api/conversation-history-fetch - Request stream error:', { reqId, message: error.message, code: error.code });
            res.writeHead(500, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: error.message }));
        });

        return;
    }

    // Handle TTS preview requests (mp3)
    if (req.url.startsWith('/api/preview-tts')) {
        if (req.method !== 'POST') {
            res.writeHead(405, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', (chunk) => {
            body += chunk.toString();
        });

        req.on('end', () => {
            try {
                const payload = bodyObject(body);
                const text = typeof payload.text === 'string' ? payload.text.trim() : '';
                const voice = typeof payload.voice === 'string' ? payload.voice.trim() : '';
                const instructions = typeof payload.instructions === 'string' ? payload.instructions.trim() : '';

                if (!text) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'text is required' }));
                    return;
                }
                if (!voice) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'voice is required' }));
                    return;
                }

                const model = process.env.ERICA_PREVIEW_TTS_MODEL || 'gpt-4o-mini-tts';
                const format = 'mp3';
                const cacheKey = buildPreviewCacheKey({ model, voice, text, instructions, format });
                const cachePath = getPreviewCachePath(cacheKey);

                ensurePreviewCacheDir();
                try {
                    if (fs.existsSync(cachePath)) {
                        const stat = fs.statSync(cachePath);
                        const ageMs = Date.now() - stat.mtimeMs;
                        if (ageMs <= PREVIEW_TTS_CACHE_TTL_MS) {
                            res.writeHead(200, {
                                'Content-Type': 'audio/mpeg',
                                'Access-Control-Allow-Origin': '*'
                            });
                            fs.createReadStream(cachePath).pipe(res);
                            return;
                        }
                        try {
                            fs.unlinkSync(cachePath);
                        } catch (_) { }
                    }
                } catch (err) {
                    console.warn('[SERVER] /api/preview-tts - Cache check error:', err?.message || err);
                }

                const ensureKey = (cb) => {
                    if (openAIKey) return cb(openAIKey);
                    fetchOpenAIKey()
                        .then(() => cb(openAIKey))
                        .catch((err) => {
                            console.error('[SERVER] /api/preview-tts - OpenAI key not available:', err?.message || err);
                            cb(null);
                        });
                };

                ensureKey((apiKey) => {
                    if (!apiKey) {
                        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                        res.end(JSON.stringify({ error: 'OpenAI key not available on server' }));
                        return;
                    }

                    const https = require('https');
                    const requestBody = JSON.stringify({
                        model,
                        voice,
                        input: text,
                        format,
                        instructions: instructions || undefined
                    });

                    const options = {
                        hostname: 'api.openai.com',
                        port: 443,
                        path: '/v1/audio/speech',
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${apiKey}`,
                            'Content-Type': 'application/json',
                            'Content-Length': Buffer.byteLength(requestBody, 'utf8')
                        }
                    };

                    const openaiReq = https.request(options, (openaiRes) => {
                        const status = openaiRes.statusCode || 500;
                        if (status !== 200) {
                            let errBody = '';
                            openaiRes.on('data', (chunk) => {
                                errBody += chunk.toString();
                            });
                            openaiRes.on('end', () => {
                                res.writeHead(status, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                                res.end(errBody || JSON.stringify({ error: 'TTS request failed' }));
                            });
                            return;
                        }

                        const chunks = [];
                        openaiRes.on('data', (chunk) => chunks.push(chunk));
                        openaiRes.on('end', () => {
                            const audioBuffer = Buffer.concat(chunks);
                            try {
                                fs.writeFile(cachePath, audioBuffer, (err) => {
                                    if (err) {
                                        console.warn('[SERVER] /api/preview-tts - Cache write failed:', err.message || err);
                                    }
                                });
                            } catch (err) {
                                console.warn('[SERVER] /api/preview-tts - Cache write error:', err?.message || err);
                            }
                            res.writeHead(200, {
                                'Content-Type': 'audio/mpeg',
                                'Access-Control-Allow-Origin': '*'
                            });
                            res.end(audioBuffer);
                        });
                    });

                    openaiReq.on('error', (error) => {
                        console.error('[SERVER] /api/preview-tts - Request error:', error);
                        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                        res.end(JSON.stringify({ error: error.message }));
                    });

                    openaiReq.write(requestBody, 'utf8');
                    openaiReq.end();
                });
            } catch (error) {
                console.error('[SERVER] /api/preview-tts - Parse error:', error);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: error.message }));
            }
        });

        req.on('error', (error) => {
            console.error('[SERVER] /api/preview-tts - Request stream error:', error);
            res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: error.message }));
        });

        return;
    }

    // Handle message quality control requests
    if (req.url.startsWith('/api/message-qc')) {
        if (req.method !== 'POST') {
            res.writeHead(405, {
                'Content-Type': 'application/json',
                'Access-Control-Allow-Origin': '*'
            });
            res.end(JSON.stringify({ error: 'Method not allowed' }));
            return;
        }

        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
        });

        req.on('end', () => {
            try {
                const payload = bodyObject(body);
                const text = typeof payload.text === 'string' ? payload.text : '';
                logAt('info', '[SERVER] /api/message-qc - Payload', {
                    hasText: typeof payload.text === 'string',
                    textLength: typeof payload.text === 'string' ? payload.text.length : 0
                });

                if (!text) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'text is required', hasText: typeof payload.text === 'string' }));
                    return;
                }

                const ensureKey = (cb) => {
                    if (openAIKey) return cb(openAIKey);
                    fetchOpenAIKey()
                        .then(() => cb(openAIKey))
                        .catch((err) => {
                            console.error('[SERVER] /api/message-qc - OpenAI key not available:', err?.message || err);
                            cb(null);
                        });
                };

                ensureKey((apiKey) => {
                    if (!apiKey) {
                        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                        res.end(JSON.stringify({ error: 'OpenAI key not available on server' }));
                        return;
                    }

                    const https = require('https');
                    const qcModel = process.env.ERICA_MESSAGE_QC_MODEL || 'gpt-4.1-mini';
                    const prompt =
                        'You are a quality control filter for assistant messages. ' +
                        'Return JSON with keys: ok (boolean), cleanedText (string), issues (array of strings). ' +
                        'Rules: remove code block/markdown formatting, fix bare URLs by adding https://, ' +
                        'remove placeholder artifacts like {coach: erica} or template tags, and remove stray JSON fragments. ' +
                        'If the message is fine, ok=true and cleanedText must match the original text exactly. ' +
                        'Respond with JSON only.';

                    const requestBody = JSON.stringify({
                        model: qcModel,
                        input: `${prompt}\n\nMessage:\n${text}`,
                        temperature: 0
                    });

                    const options = {
                        hostname: 'api.openai.com',
                        port: 443,
                        path: '/v1/responses',
                        method: 'POST',
                        headers: {
                            'Authorization': `Bearer ${apiKey}`,
                            'Content-Type': 'application/json',
                            'Content-Length': Buffer.byteLength(requestBody, 'utf8'),
                            'OpenAI-Beta': 'responses=v1'
                        }
                    };

                    const openaiReq = https.request(options, (openaiRes) => {
                        let responseData = '';
                        openaiRes.on('data', (chunk) => {
                            responseData += chunk.toString();
                        });
                        openaiRes.on('end', () => {
                            if (openaiRes.statusCode !== 200) {
                                res.writeHead(openaiRes.statusCode || 500, {
                                    'Content-Type': 'application/json',
                                    'Access-Control-Allow-Origin': '*'
                                });
                                res.end(responseData || JSON.stringify({ error: 'QC request failed' }));
                                return;
                            }

                            try {
                                const openaiResult = JSON.parse(responseData);
                                let content = '';
                                if (openaiResult.output && Array.isArray(openaiResult.output)) {
                                    for (const item of openaiResult.output) {
                                        if (item.type === 'message' && item.content && Array.isArray(item.content)) {
                                            for (const part of item.content) {
                                                if (part.output_text && part.output_text.text) {
                                                    content = part.output_text.text;
                                                    break;
                                                }
                                                if (part.type === 'output_text' && part.text) {
                                                    content = part.text;
                                                    break;
                                                }
                                            }
                                        }
                                        if (content) break;
                                    }
                                }
                                if (!content && openaiResult.output_text) {
                                    content = openaiResult.output_text;
                                }
                                const parsed = JSON.parse(content);
                                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                                res.end(JSON.stringify(parsed));
                            } catch (e) {
                                res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                                res.end(JSON.stringify({ ok: true, cleanedText: text, issues: ['qc_parse_failed'] }));
                            }
                        });
                    });

                    openaiReq.on('error', (error) => {
                        console.error('[SERVER] /api/message-qc - Request error:', error);
                        res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                        res.end(JSON.stringify({ error: error.message }));
                    });

                    openaiReq.write(requestBody, 'utf8');
                    openaiReq.end();
                });
            } catch (error) {
                console.error('[SERVER] /api/message-qc - Parse error:', error);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: error.message }));
            }
        });

        req.on('error', (error) => {
            console.error('[SERVER] /api/message-qc - Request stream error:', error);
            res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
            res.end(JSON.stringify({ error: error.message }));
        });

        return;
    }

    // Handle API proxy requests — OpenAI Realtime GA API
    // GA endpoint: POST /v1/realtime/calls with FormData (sdp + session)
    // Beta endpoint (/v1/realtime with raw SDP) was shut down May 12, 2026.
    if (req.url.startsWith('/api/proxy/realtime')) {
        let body = '';
        req.on('data', chunk => {
            body += chunk.toString();
        });

        req.on('end', async () => {
            // Use server-held OpenAI key (never provided by client)
            let apiKey = openAIKey;
            if (!apiKey) {
                try {
                    await fetchOpenAIKey();
                    apiKey = openAIKey;
                } catch (err) {
                    console.error('[SERVER] /api/proxy/realtime - OpenAI key not available:', err?.message || err);
                }
            }
            if (!apiKey) {
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'OpenAI key not available on server' }));
                return;
            }

            try {
                // Build FormData for GA endpoint
                // Field 'sdp': raw SDP offer string (NOT Blob)
                // Field 'session': JSON-stringified session config with voice
                const voice = req.headers['x-erica-voice'] || 'marin';
                const formData = new FormData();
                formData.set('sdp', body);
                formData.set('session', JSON.stringify({
                    type: 'realtime',
                    model: REALTIME_MODEL,
                    audio: {
                        input: {
                            transcription: { model: 'whisper-1' }
                        },
                        output: { voice: voice }
                    }
                }));

                const openaiRes = await fetch('https://api.openai.com/v1/realtime/calls', {
                    method: 'POST',
                    headers: {
                        'Authorization': `Bearer ${apiKey}`
                        // Content-Type auto-set by FormData to multipart/form-data
                    },
                    body: formData
                });

                const responseBody = await openaiRes.text();

                if (openaiRes.status !== 200 && openaiRes.status !== 201) {
                    console.error('OpenAI API Error:', {
                        status: openaiRes.status,
                        body: responseBody.substring(0, 500)
                    });
                }

                res.writeHead(openaiRes.status, {
                    'Content-Type': openaiRes.headers.get('content-type') || 'text/plain',
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Methods': 'POST, OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type, X-Erica-Voice'
                });
                res.end(responseBody);
            } catch (error) {
                console.error('Proxy error:', error);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: error.message }));
            }
        });
        return;
    }

    // GPT-Live comparison spike: same SDP-exchange shape as the Realtime
    // proxy above, but POSTs to /v1/live/sessions with a Responses-delegation
    // config instead of /v1/realtime/calls. See VOICE_API at top of this
    // file. The short session.instructions text is computed client-side
    // (it needs the selected persona, known before connecting) and passed
    // base64-encoded in a header — the SDP body stays raw text, matching
    // the Realtime proxy's convention above rather than mixing JSON in.
    if (req.url.startsWith('/api/proxy/live')) {
        let body = '';
        req.on('data', chunk => { body += chunk.toString(); });

        req.on('end', async () => {
            let apiKey = openAIKey;
            if (!apiKey) {
                try {
                    await fetchOpenAIKey();
                    apiKey = openAIKey;
                } catch (err) {
                    console.error('[SERVER] /api/proxy/live - OpenAI key not available:', err?.message || err);
                }
            }
            if (!apiKey) {
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'OpenAI key not available on server' }));
                return;
            }

            // Raw SDP, or JSON { sdp, input } when the client restores a
            // conversation: input becomes session.input (lib/liveSessionInput.js).
            let sdp = body;
            let input = [];
            if (String(req.headers['content-type'] || '').toLowerCase().includes('application/json')) {
                try {
                    const parsed = bodyObject(body);
                    sdp = String(parsed.sdp || '');
                    input = liveSessionInput(parsed.input);
                } catch (_) {
                    res.writeHead(400, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: 'Expected JSON { sdp, input }' }));
                    return;
                }
            }

            // #40: the visit this connection belongs to, and whether the client
            // reconnected on its own. Right after a cut only a reconnect the
            // person asked for opens a new session.
            // 'recover' is the client's one fresh session for an unanswered
            // turn after a session died: automatic too, so it is refused
            // right after a cut and never lifts one.
            const guardSid = String(req.headers['x-erica-session'] || '').slice(0, 120) || null;
            const reconnectKind = req.headers['x-erica-reconnect'];
            const autoReconnect = reconnectKind === 'auto';
            const automatic = reconnectKind === 'auto' || reconnectKind === 'recover';
            const priorCut = automatic ? liveGuard.refuseAutoReconnect(guardSid) : null;
            if (priorCut) {
                console.warn(`[SERVER] /api/proxy/live - automatic reconnect (${reconnectKind}) refused for ${guardSid}: cut (${priorCut.reason}) ${Math.round((Date.now() - priorCut.at) / 1000)} s ago`);
                res.writeHead(409, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: 'live_session_cut', cut: true, reason: priorCut.reason }));
                return;
            }
            if (!automatic) liveGuard.clearCut(guardSid);

            const voice = req.headers['x-erica-voice'] || 'marin';
            let shortInstructions = 'You are a voice coaching assistant. Delegate substantive reasoning, ' +
                'knowledge lookups, and tool use to your backend. Keep spoken replies natural, warm, and ' +
                'concise. ' + LANGUAGE_RULE;
            try {
                const encoded = req.headers['x-erica-live-instructions'];
                if (encoded) shortInstructions = Buffer.from(String(encoded), 'base64').toString('utf8');
            } catch (_) { /* keep default */ }
            // REG-16: the session carries the minimal safety rules from its
            // creation, whatever the client sent, in case a turn ever reaches
            // it before the client's session.update (lib/coachUiRules.js).
            if (!shortInstructions.includes(STARTUP_SAFETY)) shortInstructions = `${shortInstructions}

${STARTUP_SAFETY}`;

            try {
                const openaiRes = await fetch('https://api.openai.com/v1/live/sessions', {
                    method: 'POST',
                    signal: AbortSignal.timeout(LIVE_CREATE_TIMEOUT_MS),
                    headers: {
                        'Authorization': `Bearer ${apiKey}`,
                        'Content-Type': 'application/json'
                    },
                    body: JSON.stringify({
                        session: {
                            model: 'gpt-live-1',
                            instructions: shortInstructions,
                            audio: { output: { voice } },
                            ...(input.length ? { input } : {}),
                            delegation: {
                                type: 'responses',
                                responses: {
                                    model: LIVE_BACKEND_MODEL,
                                    // Real persona/canonical-list substance arrives moments later
                                    // via session.update once the client's preparation fetch
                                    // resolves — same "connect first, configure fully after"
                                    // shape as the Realtime path. This start-up value is a safe
                                    // generic fallback, not the real prompt.
                                    instructions: 'Help the user with their coaching conversation. ' +
                                        'Use the available tools to ground answers in real data. ' +
                                        'Return concise, spoken-friendly results. ' + STARTUP_SAFETY,
                                    // Tool schemas arrive via the client's session.update right
                                    // after connecting — same "minimal at creation, real config
                                    // pushed by the client once connected" shape as the Realtime
                                    // proxy above (which also creates with no tools at all).
                                    // Keeps one source of truth for tool schemas (app.js) instead
                                    // of duplicating ~150 lines of JSON schema here.
                                    tool_choice: 'auto',
                                    parallel_tool_calls: true
                                }
                            }
                        },
                        transport: { type: 'webrtc', sdp }
                    })
                });

                const responseText = await openaiRes.text();
                if (input.length) console.log('[SERVER] /api/proxy/live - session.input:', input.length, 'prior messages');
                if (openaiRes.ok) {
                    let liveId = null;
                    try { liveId = (JSON.parse(responseText).session || {}).id || null; } catch (_) { /* reported below */ }
                    if (liveId) {
                        liveGuard.register({ liveId, sessionId: guardSid, maxHeader: req.headers['x-erica-live-max-min'], idleHeader: req.headers['x-erica-live-idle-min'], auto: autoReconnect });
                    } else {
                        console.error('[SERVER] /api/proxy/live - ⚠️ the Live session has no id: the server cannot hang it up at the limit (#40); the client guard still applies');
                    }
                }
                if (openaiRes.status !== 200 && openaiRes.status !== 201) {
                    console.error('[SERVER] /api/proxy/live - OpenAI API error:', {
                        status: openaiRes.status,
                        body: responseText.substring(0, 500)
                    });
                }
                res.writeHead(openaiRes.status, {
                    'Content-Type': 'application/json',
                    'Access-Control-Allow-Origin': '*',
                    'Access-Control-Allow-Methods': 'POST, OPTIONS',
                    'Access-Control-Allow-Headers': 'Content-Type, X-Erica-Voice, X-Erica-Live-Instructions, X-Erica-Session, X-Erica-Reconnect'
                });
                res.end(responseText);
            } catch (error) {
                if (error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
                    console.error(`[SERVER] /api/proxy/live - the session create timed out after ${LIVE_CREATE_TIMEOUT_MS / 1000} s`);
                    res.writeHead(504, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                    res.end(JSON.stringify({ error: `live session create timed out after ${LIVE_CREATE_TIMEOUT_MS / 1000} s` }));
                    return;
                }
                console.error('[SERVER] /api/proxy/live - Proxy error:', error);
                res.writeHead(500, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
                res.end(JSON.stringify({ error: error.message }));
            }
        });
        return;
    }

    // Tells the client which voice API to speak (Realtime vs GPT-Live).
    // Config-only toggle — no code redeploy needed, just ERICA_VOICE_API.
    if (req.url.startsWith('/api/voice-mode')) {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Access-Control-Allow-Origin': '*' });
        // Model names ride along so usage snapshots can be priced even when
        // the session events did not name them (cost metering, lib/usageCost.js).
        const guardCfg = liveGuard.config();
        res.end(JSON.stringify({
            mode: VOICE_API,
            model: REALTIME_MODEL,
            liveModel: 'gpt-live-1',
            backendModel: LIVE_BACKEND_MODEL,
            // #40: when a Live connection ends (the client cuts at these; the
            // server backs it up one minute later).
            liveMaxSessionMin: guardCfg.maxMin,
            liveIdleCutMin: guardCfg.idleMin,
            // #40 step 2: in a GPT-Live call the mic reaches OpenAI only while
            // someone speaks or Erica is busy (on-device VAD). ERICA_SPEECH_GATE=off
            // turns it off; without its files it is off, and says so.
            speechGate: {
                enabled: String(process.env.ERICA_SPEECH_GATE || 'on').toLowerCase() !== 'off' && vadAssets.available(),
                assets: vadAssets.BASE,
                model: 'v5'
            }
        }));
        return;
    }

    // Handle OPTIONS preflight requests
    if (req.method === 'OPTIONS') {
        res.writeHead(200, {
            'Access-Control-Allow-Origin': '*',
            'Access-Control-Allow-Methods': 'POST, OPTIONS',
            'Access-Control-Allow-Headers': 'Content-Type, X-Erica-Voice, X-Erica-Live-Instructions, X-Erica-Session, X-Erica-Reconnect'
        });
        res.end();
        return;
    }

    if (await vadAssets.handle(req, res)) return;

    // Serve static files — only what the browser needs (lib/staticPath.js).
    const filePath = resolvePublicPath(req.url, __dirname);
    if (!filePath) {
        if (looksLikeProbe(req.url)) {
            console.warn('[SERVER] Refused static path:', JSON.stringify(String(req.url).slice(0, 200)),
                'ip:', req.headers['x-forwarded-for'] || req.socket?.remoteAddress || '?',
                'ua:', JSON.stringify(String(req.headers['user-agent'] || '').slice(0, 120)));
        }
        res.writeHead(404, { 'Content-Type': 'text/html' });
        res.end('<h1>404 - File Not Found</h1>', 'utf-8');
        return;
    }

    const extname = String(path.extname(filePath)).toLowerCase();
    const contentType = mimeTypes[extname] || 'application/octet-stream';

    fs.readFile(filePath, (error, content) => {
        if (error) {
            if (error.code === 'ENOENT') {
                res.writeHead(404, { 'Content-Type': 'text/html' });
                res.end('<h1>404 - File Not Found</h1>', 'utf-8');
            } else {
                res.writeHead(500);
                res.end(`Server Error: ${error.code}`, 'utf-8');
            }
            return;
        }
        // The go-live switch rides inside bridge.js (lib/goLive.js); the ETag
        // below is computed after, so flipping the flag changes it.
        if (publicRelativePath(req.url) === 'bridge.js') content = goLive.bridgeSource(content);
        // .html/.js/.css revalidate on every load (lib/staticCache.js); the
        // Wix embed kept stale versions after deploys without this. The brand
        // icons are cached for a day.
        fs.stat(filePath, (statError, stat) => {
            const mtime = statError ? null : stat.mtime;
            // Our own text goes out gzipped when the browser takes it (its own ETag).
            const { headers: cache, body } = negotiate(req.headers, brandIcons.isBrandIcon(publicRelativePath(req.url))
                ? iconHeaders(content, mtime)
                : revalidationHeaders(extname, content, mtime), content);
            if (isNotModified(req.headers, cache)) {
                const { 'Content-Encoding': _encoding, ...notModified } = cache;
                res.writeHead(304, { ...notModified, 'Access-Control-Allow-Origin': '*' });
                res.end();
                return;
            }
            res.writeHead(200, {
                'Content-Type': contentType,
                'Access-Control-Allow-Origin': '*',
                ...cache
            });
            res.end(body);
        });
    });
}

// A deploy stops this process with SIGTERM: close cleanly and exit 0, so
// Railway's "Deployment crashed" alert only fires for a real crash.
const { installGracefulShutdown } = require('./lib/shutdown'); // here, next to its one use: no shared require-block edits
installGracefulShutdown(server, { graceMs: Number(process.env.ERICA_SHUTDOWN_GRACE_MS) || 5000 });

server.listen(PORT, () => {
    console.log(`Server running at http://localhost:${PORT}/`);
    console.log('Press Ctrl+C to stop the server');
    console.log(`[SERVER] Voice API: ${VOICE_API}` + (VOICE_API === 'live'
        ? ` (model gpt-live-1, backend ${LIVE_BACKEND_MODEL})`
        : ` (model ${REALTIME_MODEL})`));

    // Go-live switch: say which way it is set; loudly if bridge.js lost its marker.
    try {
        const gl = goLive.status(fs.readFileSync(path.join(__dirname, 'bridge.js'), 'utf8'));
        if (gl.on && !gl.markerFound) console.error(`[SERVER] 🔴 ${goLive.FLAG}=on but bridge.js has no "${goLive.MARKER}" line — V3 stays behind the preview gate`);
        else console.log(`[SERVER] Go-live (${goLive.FLAG}): ${gl.on ? 'ON — V3 on talenttransformation.com, V2 Ask Erica hidden' : 'off — preview gate only'}`);
    } catch (e) { console.error('[SERVER] 🔴 Go-live check could not read bridge.js:', e.message); }

    // Signed identity (#28): say which mode this server is in, loudly if misconfigured.
    const idStatus = signedIdentity.status();
    if (idStatus.required && !idStatus.secretConfigured) console.error('[SERVER] 🔴 ERICA_REQUIRE_SIGNED_IDENTITY=on but WIX_IDENTITY_SECRET is not set — every signed-in identity will be refused');
    else console.log(`[SERVER] Identity: signed tokens ${idStatus.secretConfigured ? 'verified' : 'NOT verifiable (no WIX_IDENTITY_SECRET)'}; unsigned userId/email ${idStatus.required ? 'REFUSED' : 'accepted (ERICA_REQUIRE_SIGNED_IDENTITY off)'}`);
    const hg = historyGuard.config;
    console.log(`[SERVER] History guard: ${hg.rateLimitMax} req/${Math.round(hg.rateWindowMs / 1000)}s per IP on preparation + history (ERICA_RATE_LIMIT_MAX); unsigned history and member data (settings, clipboard, activity, own vector store) only from the IP that prepared the id, ${Math.round(hg.bindingTtlMs / 1000)}s window (ERICA_HISTORY_BINDING_TTL_MS)`);

    // Coach settings: a guest's record lasts one visit (30 min after last use).
    try { userSettings.sweepExpiredGuests(); } catch (_) { /* logged inside */ }
    setInterval(() => { try { userSettings.sweepExpiredGuests(); } catch (_) { /* logged inside */ } }, 10 * 60 * 1000).unref();

    // Coach clipboard: guest records expire 90 days after the last visit.
    try { coachClipboard.sweepExpiredGuests(); } catch (e) { console.warn('[SERVER] clipboard sweep failed:', e?.message || e); }
    setInterval(() => { try { coachClipboard.sweepExpiredGuests(); } catch (_) {} }, 24 * 3600 * 1000).unref();

    // Fetch OpenAI key on server start
    fetchOpenAIKey().catch((error) => {
        console.warn('[SERVER] Failed to fetch OpenAI key on startup. Manual key entry will be required.');
        console.warn('[SERVER] Error:', error.message);
    });
});
