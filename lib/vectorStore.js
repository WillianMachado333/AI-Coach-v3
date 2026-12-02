/**
 * lib/vectorStore.js
 * ---------------------------------------------------------------
 * Helpers for OpenAI Vector Store management + retrieval used by
 * the AI-Coach-v3 knowledge-search pipeline.
 *
 * Two kinds of stores:
 *   1. "frameworks-shared" — one global store containing coaching
 *      framework markdowns. Its id lives in FRAMEWORKS_STORE_ID
 *      env var, populated once by scripts/init-frameworks-store.js.
 *   2. "user-<sanitizedUserId>" — one per user. Created on the first
 *      WRITE (report / activity / memory sync), never on a read. Contains that user's report file (synced from
 *      Wix ericaPreparation) and future session-summary memory
 *      files. Lookup is stateless: we query OpenAI by name.
 *
 * State kept in-memory only (store name -> storeId, a short "not found"
 * memory, userId -> lastHash). On server restart the caches repopulate
 * lazily as users connect.
 * ---------------------------------------------------------------
 */

const OpenAI = require('openai');
const { toFile } = require('openai/uploads');
const crypto = require('crypto');
const { hasKnowledgeCheck } = require('./knowledgeChecks');

let openaiClient = null;

/** Initialise the shared OpenAI client. Call once with a fetched key. */
function initClient(apiKey) {
    if (!apiKey) throw new Error('[vectorStore] initClient: apiKey required');
    openaiClient = new OpenAI({ apiKey });
    return openaiClient;
}

function requireClient() {
    if (!openaiClient) {
        throw new Error('[vectorStore] client not initialised — call initClient(apiKey) first');
    }
    return openaiClient;
}

/** Return the OpenAI client if initialised (or null). Used by studioAgent. */
function getClientOrNull() {
    return openaiClient || null;
}

/** Test seam: a fake OpenAI client (vectorStores.list / create, …). */
function setClient(client) {
    openaiClient = client || null;
}

/**
 * Store lookup by name (SEC-03, production QA 10 Nov 2026).
 *
 * The lookup used to read ONE page of 100 stores and create a store on a
 * miss, and every read path reached it: a random id on knowledge-search
 * created an OpenAI vector store, and past 100 stores a member whose store
 * was not on the first page silently got an empty duplicate after a restart.
 *
 *   - findStoreByName lists EVERY page (has_more / after), oldest first, so
 *     the original store wins over any later duplicate. It never creates.
 *   - Found ids are cached for the life of the process, and so is every
 *     name seen on the way: one listing serves many lookups.
 *   - A listing that reached the end saw every store on the account, so for
 *     ACCOUNT_LIST_TTL_MS any name it did not see is known to have no store,
 *     whatever the name (NEW-2, QA retest 10 Nov 2026: the miss used to be
 *     remembered per name, so every guest or member without a store paid a
 *     whole listing, 3.6 to 4.1 s, on their first user_data/all search).
 *   - getOrCreateStoreByName (write paths only) always lists again before
 *     creating, so a store made elsewhere inside that window is reused, never
 *     duplicated; it creates once, and concurrent writers for one new person
 *     share the creation.
 */
const ACCOUNT_LIST_TTL_MS = 5 * 60 * 1000;
const LIST_PAGE_SIZE = 100;
const LIST_MAX_PAGES = 1000; // 100k stores: a cursor that never ends must not spin forever
let nowFn = Date.now;

/** name -> vectorStoreId, for the life of the process. */
const storeIdByName = new Map();
/** When a listing last reached the end of the account (0 = never). */
const accountListing = { completedAt: 0 };
const findInFlight = new Map();
const createInFlight = new Map();
/** Cache of userId -> sha256(lastReportText) so we skip redundant uploads. */
const userReportHashCache = new Map();

/** Turn arbitrary user identifiers into safe vector-store name suffixes. */
function sanitizeUserId(userId) {
    return String(userId || 'unknown')
        .replace(/[^\w-]/g, '_')
        .slice(0, 100);
}

const userStoreName = (userId) => `user-${sanitizeUserId(userId)}`;

/** Every page of the account's stores, oldest first; stops at `name`. */
async function scanStores(name) {
    const client = requireClient();
    let after = null;
    for (let page = 0; page < LIST_MAX_PAGES; page++) {
        const res = await client.vectorStores.list({ limit: LIST_PAGE_SIZE, order: 'asc', ...(after ? { after } : {}) });
        const data = (res && res.data) || [];
        for (const s of data) {
            if (!s || !s.id || typeof s.name !== 'string') continue;
            if (!storeIdByName.has(s.name)) storeIdByName.set(s.name, s.id); // oldest wins
        }
        if (data.some((s) => s && s.name === name)) return storeIdByName.get(name);
        const next = data.length ? data[data.length - 1].id : null;
        if (!(res && res.has_more) || !next || next === after) {
            accountListing.completedAt = nowFn(); // every store on the account is in storeIdByName now
            return null;
        }
        after = next;
    }
    console.warn(`[vectorStore] ⚠️ store listing stopped after ${LIST_MAX_PAGES} pages without reaching the end`);
    return null;
}

const listedRecently = () => accountListing.completedAt > 0 && nowFn() - accountListing.completedAt < ACCOUNT_LIST_TTL_MS;

/** The read listing under way, shared by every read lookup whatever the name. */
const readListing = { inFlight: null };

/**
 * The id of the store named `name`, or null. Never creates.
 * Read paths use this (searchKnowledge, the Studio's person view): a name the
 * last complete listing did not see is answered from memory for
 * ACCOUNT_LIST_TTL_MS. `fresh` (the write path) always lists again.
 */
async function findStoreByName(name, { fresh = false } = {}) {
    if (!name) return null;
    if (storeIdByName.has(name)) return storeIdByName.get(name);
    if (fresh) {
        if (findInFlight.has(name)) return findInFlight.get(name);
        const p = scanStores(name);
        findInFlight.set(name, p);
        try { return await p; } finally { findInFlight.delete(name); }
    }
    if (listedRecently()) return null;
    // One read listing at a time for the whole account (QA review of #78):
    // when the window expires, simultaneous misses for different names must
    // not each list the account. A listing under way for another name may
    // answer this one too (it reaches the end, or passes this name).
    for (let waits = 0; readListing.inFlight && waits < 3; waits++) {
        await readListing.inFlight.catch(() => null);
        if (storeIdByName.has(name)) return storeIdByName.get(name);
        if (listedRecently()) return null;
    }
    const p = scanStores(name);
    if (!readListing.inFlight) {
        readListing.inFlight = p;
        p.then(() => {}, () => {}).then(() => { if (readListing.inFlight === p) readListing.inFlight = null; });
    }
    return p;
}

/**
 * Look up a vector store by its exact name, creating it if missing.
 * Write paths only (syncUserReport, syncUserActivity, saveSessionMemory).
 */
async function getOrCreateStoreByName(name) {
    if (!name) throw new Error('[vectorStore] getOrCreateStoreByName: name required');
    if (storeIdByName.has(name)) return storeIdByName.get(name);
    if (createInFlight.has(name)) return createInFlight.get(name);
    const p = (async () => {
        // A miss remembered by a read must not stop a write from finding a
        // store that exists: look again before creating.
        const found = await findStoreByName(name, { fresh: true });
        if (found) return found;
        const created = await requireClient().vectorStores.create({ name });
        storeIdByName.set(name, created.id);
        console.log(`[vectorStore] created store ${created.id} (${name.startsWith('user-guest-') ? 'guest' : 'member'})`);
        return created.id;
    })();
    createInFlight.set(name, p);
    try { return await p; } finally { createInFlight.delete(name); }
}

/**
 * The vector store id for a user, or null when they have none. Never creates
 * (SEC-03): a read for an unknown or random id must not make a store.
 */
async function getUserVectorStoreId(userId) {
    if (!userId) return null;
    return findStoreByName(userStoreName(userId));
}

/** The user's store, created on the first write. */
async function ensureUserVectorStoreId(userId) {
    if (!userId) return null;
    return getOrCreateStoreByName(userStoreName(userId));
}

/**
 * Upload the user's current report text to their vector store, if the
 * content changed since the last sync. No-op when unchanged.
 *
 * @returns {Promise<{changed: boolean, storeId?: string, fileId?: string, reason?: string}>}
 */
async function syncUserReport(userId, reportText) {
    if (!userId || !reportText || !reportText.trim()) {
        return { changed: false, reason: 'missing userId or empty report' };
    }
    const client = requireClient();

    const hash = crypto.createHash('sha256').update(reportText).digest('hex');
    if (userReportHashCache.get(userId) === hash) {
        return { changed: false, reason: 'hash unchanged' };
    }

    const storeId = await ensureUserVectorStoreId(userId);
    const filename = `report-${new Date().toISOString().replace(/[:.]/g, '-')}.md`;

    // Purge previous report files from this user's store BEFORE attaching the
    // new one. Without this, every sync accumulates historical report versions
    // (including pre-extractor uploads with full system-prompt boilerplate)
    // which pollute retrieval scores. We only keep "report-*" and "memory-*"
    // shaped files — session memory files (memory-*) survive; only reports
    // rotate. Errors are logged but non-fatal.
    let purgedCount = 0;
    try {
        const existing = await client.vectorStores.files.list(storeId, { limit: 100 });
        for (const f of existing.data || []) {
            // The list endpoint returns VectorStoreFile objects; we need the
            // filename via a separate files.retrieve call to filter by prefix.
            let name = '';
            try {
                const meta = await client.files.retrieve(f.id);
                name = meta?.filename || '';
            } catch (_) { /* ignore */ }

            if (!name.startsWith('report-')) continue; // keep memory-* etc.

            try {
                // OpenAI SDK v4 uses `del` (not `delete` — reserved JS keyword)
                // for vector store file removal. Signature: del(vectorStoreId, fileId).
                await client.vectorStores.files.del(storeId, f.id);
                try { await client.files.del(f.id); } catch (_) { /* orphan cleanup best-effort */ }
                purgedCount++;
            } catch (_) { /* ignore individual delete failures */ }
        }
    } catch (e) {
        // Do not block the sync on cleanup failures — worst case, retrieval
        // has a stale file for one more turn.
    }

    const file = await client.files.create({
        file: await toFile(Buffer.from(reportText, 'utf8'), filename, { type: 'text/markdown' }),
        purpose: 'assistants'
    });

    await client.vectorStores.files.create(storeId, { file_id: file.id });

    userReportHashCache.set(userId, hash);
    return { changed: true, storeId, fileId: file.id, filename, purgedCount };
}

/**
 * Upload a session summary as a "memory" file to the user's store.
 * Used by the session-end curator (future).
 */
async function saveSessionMemory(userId, summaryText, metadata = {}) {
    if (!userId || !summaryText || !summaryText.trim()) {
        return { saved: false, reason: 'missing userId or empty summary' };
    }
    const client = requireClient();
    const storeId = await ensureUserVectorStoreId(userId);
    const filename = `memory-${new Date().toISOString().replace(/[:.]/g, '-')}.md`;

    const header = [
        '# Session Memory',
        '',
        `- Date: ${new Date().toISOString()}`,
        ...Object.entries(metadata).map(([k, v]) => `- ${k}: ${v}`),
        '',
        '---',
        ''
    ].join('\n');

    const file = await client.files.create({
        file: await toFile(Buffer.from(header + summaryText, 'utf8'), filename, { type: 'text/markdown' }),
        purpose: 'assistants'
    });
    await client.vectorStores.files.create(storeId, { file_id: file.id });
    return { saved: true, storeId, fileId: file.id, filename };
}

/**
 * Run a knowledge search across the requested scope, returning the
 * retrieved chunks and a synthesized answer.
 *
 * @param {object} opts
 * @param {string} opts.query       Natural-language question
 * @param {string} opts.scope       'frameworks' | 'courses' | 'user_data' | 'all'
 *                                  'frameworks' and 'courses' search only their
 *                                  shared store (FRAMEWORKS_STORE_ID,
 *                                  COURSES_STORE_ID) and never look up the
 *                                  person's store by name (a cold lookup lists
 *                                  every store on the account).
 * @param {string} [opts.userId]    Required when scope includes user_data
 * @param {string} [opts.model]     Override the synthesis model
 * @param {number} [opts.maxResults]  file_search cap (default 5)
 * @returns {Promise<{chunks: Array, answer: string|null, vectorStoreIds: string[], knowledgeChecksWithheld?: number}>}
 *
 * A chunk that holds any part of a course knowledge check (lib/knowledgeChecks)
 * is withheld, and so is the synthesized answer, which may have used it: a
 * store indexed before the indexers cut those blocks out still holds them.
 */
async function searchKnowledge({ query, scope = 'all', userId = null, objectId = null, model, maxResults = 5 }) {
    if (!query || !query.trim()) {
        return { chunks: [], answer: null, vectorStoreIds: [], reason: 'empty query' };
    }
    const client = requireClient();

    const vectorStoreIds = [];
    const wantFrameworks = scope === 'frameworks' || scope === 'all';
    const wantCourses = scope === 'courses' || scope === 'all';
    const wantUserData = scope === 'user_data' || scope === 'all';

    if (wantFrameworks && process.env.FRAMEWORKS_STORE_ID) {
        vectorStoreIds.push(process.env.FRAMEWORKS_STORE_ID);
    }
    if (wantCourses && process.env.COURSES_STORE_ID) {
        vectorStoreIds.push(process.env.COURSES_STORE_ID);
    }
    if (wantUserData) {
        // Signed-in user store keyed by userId, guest store keyed by
        // "guest-<objectId>" (same convention used by syncUserActivity).
        // Lookup only: no store means no user chunks, never a new store.
        if (userId) {
            const uid = await getUserVectorStoreId(userId);
            if (uid) vectorStoreIds.push(uid);
        } else if (objectId) {
            const gid = await getUserVectorStoreId('guest-' + objectId);
            if (gid) vectorStoreIds.push(gid);
        }
    }

    if (vectorStoreIds.length === 0) {
        return { chunks: [], answer: null, vectorStoreIds: [], reason: 'no stores available for scope' };
    }

    const searchModel = model || process.env.KNOWLEDGE_SEARCH_MODEL || 'gpt-4.1-mini';

    const response = await client.responses.create({
        model: searchModel,
        input: query,
        tools: [{
            type: 'file_search',
            vector_store_ids: vectorStoreIds,
            max_num_results: maxResults
        }],
        include: ['file_search_call.results']
    });

    const chunks = [];
    let answer = null;
    let knowledgeChecksWithheld = 0;

    for (const item of response.output || []) {
        if (item.type === 'file_search_call' && Array.isArray(item.results)) {
            for (const r of item.results) {
                const text = Array.isArray(r.content)
                    ? r.content.map((c) => c.text || '').join('\n')
                    : (r.text || '');
                if (hasKnowledgeCheck(text)) { knowledgeChecksWithheld++; continue; }
                chunks.push({
                    filename: r.filename,
                    score: r.score,
                    text: text.slice(0, 1500) // clip long chunks for transport efficiency
                });
            }
        }
        if (item.type === 'message' && Array.isArray(item.content)) {
            answer = item.content
                .filter((c) => c.type === 'output_text' || c.type === 'text')
                .map((c) => c.text || '')
                .join('\n')
                .trim();
        }
    }

    if (knowledgeChecksWithheld) {
        console.warn(`[vectorStore.searchKnowledge] ${knowledgeChecksWithheld} knowledge-check chunk(s) withheld: re-index the courses store to drop them for good`);
        return { chunks, answer: null, vectorStoreIds, knowledgeChecksWithheld };
    }
    return { chunks, answer, vectorStoreIds };
}

/**
 * Deep-think reasoning call. Invokes a reasoning model (gpt-5.6-terra by
 * default, the GPT-Live backend's model; the old default was retired by
 * OpenAI on 23 Oct 2026) to think step-by-step about a question and return
 * a structured response. This is the "camera-behind-the-curtain" the admin panel will
 * visualise later.
 *
 * @param {object} opts
 * @param {string} opts.query    The user's question, restated fully.
 * @param {string} [opts.context] Optional grounding material (chunks from
 *                                search_knowledge, user history summary).
 * @param {string} [opts.model]  Override the reasoning model.
 * @returns {Promise<{reasoning: string|null, answer: string, model: string, raw?: object}>}
 */
async function deepThink({ query, context = '', model } = {}) {
    if (!query || !query.trim()) {
        return { reasoning: null, answer: '', model: null, reason: 'empty query' };
    }
    const client = requireClient();
    const reasoningModel = model || process.env.DEEP_THINK_MODEL || 'gpt-5.6-terra';

    const systemPrompt = [
        'You are a reasoning specialist supporting a life and career coach.',
        'The coach has a user question and needs careful thinking to inform a good coaching response.',
        '',
        'Your job:',
        '1. Reason step-by-step through what the user actually needs (emotionally + practically).',
        '2. Consider psychological safety, coaching best practices, and any grounding material provided.',
        '3. Return a JSON object with exactly two keys:',
        '   - "reasoning": your step-by-step thought process (2-5 short paragraphs, plain text)',
        '   - "answer":    a concise, ready-to-deliver coaching response (2-4 sentences, warm tone)',
        '',
        'Do NOT recite framework text verbatim.',
        'Do NOT mention that you are a reasoning specialist or a separate model.',
        '',
        'Knowledge checks: if the question or the grounding context touches a course knowledge-check or quiz question',
        '(a question with a right answer), never give, hint at or confirm its answer, in "reasoning" or in "answer":',
        'do not say which option is right or wrong and do not rule options out. Instead, the answer goes back to the',
        'lesson idea behind the question, explains it with an example, and asks a question that lets the learner',
        'reason it through and answer it themselves.',
        'Return ONLY the JSON object, no code fences, no prose before or after.'
    ].join('\n');

    const userMessage = context && context.trim()
        ? `User question:\n${query}\n\nGrounding context (do not quote verbatim, only use to inform reasoning):\n${context}`
        : `User question:\n${query}`;

    // summary:'auto' asks the reasoning model to emit a compact rationale
    // trace alongside the answer. We capture it via response.output items
    // of type 'reasoning' (see below) and expose it so admin/session log
    // can render it. BUT: some orgs cannot request summaries until they
    // complete OpenAI's organization verification; the API returns 400 in
    // that case. Detect the specific verification error and retry without
    // summary so the coach never breaks on this feature.
    let response;
    let summaryDisabledReason = null;
    try {
        response = await client.responses.create({
            model: reasoningModel,
            input: [
                { role: 'system', content: systemPrompt },
                { role: 'user', content: userMessage }
            ],
            // 'low': the whole turn has to fit a ~29 s text-mode Live session.
            reasoning: { effort: 'low', summary: 'auto' }
        });
    } catch (e) {
        const msg = String(e?.message || e || '');
        if (/verified.*generate reasoning summaries/i.test(msg) || /Verify Organization/i.test(msg)) {
            console.warn('[vectorStore.deepThink] reasoning.summary disabled — org not verified. Falling back without summary. Message:', msg.slice(0, 200));
            summaryDisabledReason = 'org_not_verified';
            response = await client.responses.create({
                model: reasoningModel,
                input: [
                    { role: 'system', content: systemPrompt },
                    { role: 'user', content: userMessage }
                ],
                reasoning: { effort: 'low' }
            });
        } else {
            throw e;
        }
    }

    // Gather the text output and any reasoning summary the model emitted.
    let outputText = '';
    let reasoningTrace = '';
    for (const item of response.output || []) {
        if (item.type === 'message' && Array.isArray(item.content)) {
            for (const c of item.content) {
                if (c.type === 'output_text' || c.type === 'text') {
                    outputText += (c.text || '');
                }
            }
        }
        if (item.type === 'reasoning' && Array.isArray(item.summary)) {
            reasoningTrace += item.summary.map((s) => s.text || '').join('\n');
        }
    }

    // Model was asked for a JSON blob. Try to parse; fall back to raw text.
    let parsedReasoning = null;
    let parsedAnswer = null;
    try {
        const cleaned = outputText.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
        const obj = JSON.parse(cleaned);
        if (obj && typeof obj === 'object') {
            if (typeof obj.reasoning === 'string') parsedReasoning = obj.reasoning;
            if (typeof obj.answer === 'string') parsedAnswer = obj.answer;
        }
    } catch (_) {
        // Not JSON — that's fine, we still have raw output as answer fallback.
    }

    return {
        reasoning: parsedReasoning || reasoningTrace || null,
        // Raw reasoning summary from the model's built-in reasoning trace
        // (populated when summary:'auto' returns a rationale). Kept separate
        // from `reasoning` (which is the model's structured JSON reasoning)
        // so callers can decide which to expose.
        reasoningSummary: reasoningTrace || null,
        summaryDisabledReason,
        answer: parsedAnswer || outputText.trim(),
        model: reasoningModel
    };
}

/**
 * Generate 3 short user-voice follow-up questions given the recent
 * conversation. Used to power the dynamic "quick-action" pills the user
 * sees after each coach reply. Small/fast model (gpt-4.1-mini) — we pay
 * this on every bot final so latency + cost matter.
 *
 * @param {object} opts
 * @param {Array<{role: string, content: string}>} opts.messages
 *        Last ~8 messages in order (oldest first). role in ('user','coach','system').
 * @param {string} [opts.persona] Optional persona label (Supportive, Directive, ...) to nudge tone.
 * @returns {Promise<{suggestions: string[]}>}
 */
async function suggestFollowUps({ messages = [], persona = '', activity = null, model } = {}) {
    const filtered = (Array.isArray(messages) ? messages : [])
        .filter((m) => m && typeof m.content === 'string' && m.content.trim())
        .slice(-8);

    // Need either conversation history OR user activity to produce
    // meaningful suggestions; otherwise return empty and let the client
    // fall back to static persona defaults.
    const hasActivity = activity && typeof activity === 'string' && activity.trim();
    if (filtered.length === 0 && !hasActivity) {
        return { suggestions: [] };
    }

    const client = requireClient();
    const suggestionModel = model || process.env.SUGGESTIONS_MODEL || 'gpt-4.1-mini';

    const transcript = filtered
        .map((m) => `${m.role === 'user' ? 'User' : 'Coach'}: ${m.content}`)
        .join('\n');

    // For starter suggestions (no conversation yet), tailor the framing so
    // the model produces OPENERS grounded in the activity. For continuation
    // it should still lean on the latest coach turn.
    const isStarter = filtered.length === 0;

    const systemPrompt = [
        'You suggest what a person opening (or continuing) a coaching conversation might ASK NEXT.',
        'Produce EXACTLY 2 short messages the USER might send.',
        '',
        'Rules:',
        '- Write in the user\'s voice (first person), not the coach\'s.',
        '- Never reveal or repeat names, emails, IDs, URLs, or other private telemetry.',
        '- Refer to activity only as a broad safe signal (for example, a lesson or decision), never as a quoted event.',
        '- Each item: 3-6 words, punchy and casual — not a full formal question. No trailing punctuation except a question mark.',
        isStarter
            ? '- Ground the suggestions in the user\'s RECENT ACTIVITY (from telemetry). Reference what they just did on the platform, in a natural way.'
            : '- Highly relevant to what the coach just said or asked. Where useful, also connect to the user\'s recent activity if provided.',
        // Bias the mix toward FORWARD motion. Prior versions asked for a
        // "meta/pause" option every turn which made every pill set feel
        // hedgy ("maybe I should stop"). Forward-moving intents keep energy
        // and give the user a real choice of angles.
        '- Provide TWO forward-moving intents: (a) one concrete next-step ("How would I…", "What would I try first"), (b) one deeper reflection ("What\'s underneath this", "Why does that matter to me").',
        '- Do NOT suggest pausing, stopping, taking a break, or asking whether to continue. The user is here to move forward.',
        '- No greetings, no thanks, no filler.',
        persona ? `- Match the tone of a "${persona}" coach\'s style (subtle) — but tone only, not risk-aversion.` : '',
        '',
        'Return ONLY a JSON array of 2 strings. No code fences, no prose.'
    ].filter(Boolean).join('\n');

    let userMessage;
    if (isStarter) {
        const safeActivity = String(activity)
            .replace(/[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}/g, '[account]')
            .replace(/\b[0-9a-f]{16,}\b/gi, '[event]')
            .slice(0, 6000);
        userMessage = `User's recent activity on the platform (use only broad safe signals; do not quote it):\n${safeActivity}\n\nSuggest 2 opening messages the user might send to their coach.`;
    } else if (hasActivity) {
        userMessage = `User's recent activity on the platform:\n${activity}\n\nRecent conversation:\n${transcript}\n\nSuggest 2 next user messages.`;
    } else {
        userMessage = `Recent conversation:\n${transcript}\n\nSuggest 2 next user messages.`;
    }

    const response = await client.responses.create({
        model: suggestionModel,
        input: [
            { role: 'system', content: systemPrompt },
            { role: 'user', content: userMessage }
        ]
    });

    let outputText = '';
    for (const item of response.output || []) {
        if (item.type === 'message' && Array.isArray(item.content)) {
            for (const c of item.content) {
                if (c.type === 'output_text' || c.type === 'text') {
                    outputText += (c.text || '');
                }
            }
        }
    }

    let parsed = [];
    try {
        const cleaned = outputText.replace(/^```(?:json)?\s*|\s*```$/g, '').trim();
        const obj = JSON.parse(cleaned);
        if (Array.isArray(obj)) {
            parsed = obj
                .filter((s) => typeof s === 'string' && s.trim())
                .map((s) => s.replace(/[\r\n]+/g, ' ').trim())
                .filter((s) => s.length <= 120 && !/https?:\/\/|www\.|@|\b\d{6,}\b/i.test(s))
                .slice(0, 2);
        }
    } catch (_) { /* fall back to empty on parse failure */ }

    return { suggestions: parsed, model: suggestionModel };
}

/**
 * Sync a user's activity timeline (markdown) into their vector store. Removes
 * previous "activity-*" files first so retrieval never returns stale timelines.
 * Uses the SAME store as reports so search_knowledge scope=user_data finds
 * both quiz report AND recent activity in one query.
 *
 * @param {object} opts
 * @param {string} opts.identifier    userId or objectId
 * @param {string} [opts.identifierType='userId']
 * @param {string} opts.markdown      timeline text to upload
 * @returns {Promise<{changed: boolean, storeId?, fileId?, purgedCount?}>}
 */
async function syncUserActivity({ identifier, identifierType = 'userId', markdown }) {
    if (!identifier || !markdown || !markdown.trim()) {
        return { changed: false, reason: 'missing identifier or empty markdown' };
    }
    const client = requireClient();

    // Reuse the user's store (same as reports). For guest objectId we prefix
    // to keep it distinct in the OpenAI listing.
    const storeKey = identifierType === 'objectId' ? `guest-${identifier}` : identifier;
    const storeId = await ensureUserVectorStoreId(storeKey);
    const filename = `activity-${new Date().toISOString().replace(/[:.]/g, '-')}.md`;

    // Purge previous activity-* files (report-* survive). We instrument this
    // heavily because the previous silent-catch swallowed the real error and
    // stale files kept accumulating in the vector store.
    let purgedCount = 0;
    let purgeErrors = [];
    try {
        const existing = await client.vectorStores.files.list(storeId, { limit: 100 });
        const files = existing.data || [];
        console.log('[vectorStore.syncUserActivity] listing store', storeId, 'returned', files.length, 'files');
        for (const f of files) {
            let name = '';
            try {
                const meta = await client.files.retrieve(f.id);
                name = meta?.filename || '';
            } catch (err) {
                purgeErrors.push({ fileId: f.id, stage: 'retrieve', err: err?.message });
                continue;
            }
            if (!name.startsWith('activity-')) continue;
            try {
                // OpenAI SDK v4 uses `del` (not `delete`) for both endpoints —
                // `delete` is a reserved JS keyword.
                await client.vectorStores.files.del(storeId, f.id);
                try { await client.files.del(f.id); } catch (err) {
                    purgeErrors.push({ fileId: f.id, stage: 'files.del', err: err?.message });
                }
                purgedCount++;
            } catch (err) {
                purgeErrors.push({ fileId: f.id, filename: name, stage: 'vectorStores.files.del', err: err?.message });
            }
        }
        if (purgeErrors.length > 0) {
            console.warn('[vectorStore.syncUserActivity] purge errors:', purgeErrors);
        }
    } catch (err) {
        console.warn('[vectorStore.syncUserActivity] listing failed:', err?.message);
    }

    const file = await client.files.create({
        file: await toFile(Buffer.from(markdown, 'utf8'), filename, { type: 'text/markdown' }),
        purpose: 'assistants'
    });
    await client.vectorStores.files.create(storeId, { file_id: file.id });

    return { changed: true, storeId, fileId: file.id, filename, purgedCount };
}

async function listUserStoreFiles(storeId, { limit = 25 } = {}) {
    if (!storeId) return [];
    const client = requireClient();
    const res = await client.vectorStores.files.list(storeId, { limit });
    const files = res.data || [];
    // Enrich with filename (the list endpoint returns only IDs) so the debug
    // view is human-readable. Pull each file's metadata in parallel.
    const enriched = await Promise.all(files.map(async (f) => {
        let name = '';
        let bytes = null;
        try {
            const info = await client.files.retrieve(f.id);
            name = info?.filename || '';
            bytes = info?.bytes ?? null;
        } catch (_) { /* best-effort */ }
        return {
            id: f.id,
            filename: name,
            bytes,
            status: f.status,
            createdAt: f.created_at ? new Date(f.created_at * 1000).toISOString() : null
        };
    }));
    return enriched;
}

module.exports = {
    initClient,
    getClientOrNull,
    getOrCreateStoreByName,
    findStoreByName,
    getUserVectorStoreId,
    ensureUserVectorStoreId,
    listUserStoreFiles,
    syncUserReport,
    syncUserActivity,
    saveSessionMemory,
    searchKnowledge,
    deepThink,
    suggestFollowUps,
    // exposed for tests / diagnostics
    setClient,
    ACCOUNT_LIST_TTL_MS,
    _cache: { storeIdByName, accountListing, userReportHashCache },
    _setNow: (fn) => { nowFn = typeof fn === 'function' ? fn : Date.now; },
    _resetCaches: () => { storeIdByName.clear(); accountListing.completedAt = 0; userReportHashCache.clear(); findInFlight.clear(); createInFlight.clear(); readListing.inFlight = null; }
};
