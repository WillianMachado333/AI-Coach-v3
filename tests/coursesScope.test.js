// The coach's course search, and its rule on knowledge-check answers.
//
// app.js's scope allow-list for search_knowledge had no 'courses', so a
// courses search went out as 'all': every store, and on a cold cache a lookup
// of the person's store that lists the whole account (~13 s). That allow-list
// is the whole behaviour fix: the server handler and
// vectorStore.searchKnowledge already searched COURSES_STORE_ID alone for
// 'courses'. The searchKnowledge and HTTP tests below pass without the fix
// too; they guard that server side, and the HTTP test posts the body the
// client builds, so the two ends are tested together.
//
// The prompt told the coach to search courses for "quiz questions or answers"
// and that courses carry the quiz Q&A. Eric's rule: the coach never gives,
// hints at or confirms a knowledge-check answer, from an excerpt, a
// deep_think answer or the page; it never hands one to deep_think; it goes
// back to the lesson idea behind the question and lets the learner answer.
// The knowledge-check blocks themselves are kept out of the courses store and
// out of search results: tests/knowledgeChecks.test.js.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const net = require('node:net');
const vm = require('node:vm');
const { spawn } = require('node:child_process');
const { createHarness } = require('./helpers/appHarness');
const vs = require('../lib/vectorStore');

const root = path.join(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');

// ---------------------------------------------------------------- client

/**
 * The real app.js; /api/knowledge-search answers one chunk and records each
 * body, /api/deep-think answers a reasoning and an answer.
 */
function appWithSearch({ search = '' } = {}) {
    const h = createHarness({ search });
    if (search) delete h.app.getUserIdFromURL; // the harness stubs it to null; the real one reads ?userId= from the page URL
    h.app._liveStandby = true;
    h.app._voiceStepChecked = true;
    h.app._silentCallArm = () => {};
    const searches = [];
    const base = h.ctx.fetch;
    const reply = (body) => Promise.resolve({ ok: true, status: 200, json: async () => body, text: async () => JSON.stringify(body) });
    h.ctx.fetch = (url, init = {}) => {
        if (String(url).includes('/api/deep-think')) return reply({ reasoning: 'some reasoning', answer: 'a suggested answer', model: 'm' });
        if (!String(url).includes('/api/knowledge-search')) return base(url, init);
        searches.push(JSON.parse(init.body));
        return reply({ chunks: [{ filename: 'lesson.md', score: 0.8, text: 'a lesson excerpt' }], answer: null, vectorStoreIds: ['vs_x'] });
    };
    const out = [];
    h.app._sendFunctionResult = (id, result) => out.push([id, JSON.parse(result)]);
    return { h, searches, out };
}

test("search_knowledge sends scope 'courses' as 'courses' (it used to become 'all'); the other scopes are unchanged", async () => {
    const { h, searches, out } = appWithSearch();
    const cases = [['courses', 'courses'], ['frameworks', 'frameworks'], ['user_data', 'user_data'], ['all', 'all'], ['quizzes', 'all'], [undefined, 'all']];
    for (const [i, [asked]] of cases.entries()) {
        h.app.executeFunction('search_knowledge', { query: 'what is a behavior?', ...(asked === undefined ? {} : { scope: asked }) }, 'call_' + i, null);
        await h.advance(100);
    }
    assert.deepEqual(searches.map((b) => b.scope), cases.map(([, sent]) => sent));
    assert.deepEqual(out.map(([, r]) => r.scopeApplied), cases.map(([, sent]) => sent));
    assert.equal(searches[0].query, 'what is a behavior?');
    assert.equal(out[0][1].chunkCount, 1);
});

test('the excerpts come back with the rule: a knowledge-check answer in an excerpt is never given, hinted at or confirmed', async () => {
    const { h, out } = appWithSearch();
    h.app.executeFunction('search_knowledge', { query: 'which option is right?', scope: 'courses' }, 'call_r', null);
    await h.advance(100);
    assert.match(out[0][1].instruction, /knowledge-check or quiz question or its answer, never give, hint at or confirm that answer/);
    assert.match(out[0][1].instruction, /lesson idea behind it and let the learner answer it themselves/);
});

// ---------------------------------------------------------------- prompt and tool text

const app = read('app.js');

/** The knowledge-grounding directive the coach's instructions end with, as text. */
function groundingDirective() {
    const decl = 'const knowledgeGroundingDirective = ';
    const start = app.indexOf(decl);
    const end = app.indexOf("].join('\\n');", start);
    assert.ok(start > 0 && end > start, 'knowledgeGroundingDirective found in app.js');
    return vm.runInNewContext(app.slice(start + decl.length, end + 1)).join('\n');
}

test('the prompt no longer sends the coach to courses for quiz questions or answers', () => {
    assert.doesNotMatch(app, /quiz questions or answers/i);
    assert.doesNotMatch(app, /quiz Q&A/i);
    assert.doesNotMatch(app, /correct\/incorrect feedback/i);
    const d = groundingDirective();
    assert.match(d, /scope='courses'/, 'course content still goes to the courses scope');
    assert.match(d, /for the lesson idea behind it,\s+never for the question or its answer/);
    assert.ok(app.includes('instructions = `${instructions}\\n${knowledgeGroundingDirective}`;'), 'the directive reaches the instructions');
});

test('the prompt says: never give, hint at or confirm a knowledge-check answer, even if asked or an excerpt has it; go back to the lesson idea', () => {
    const d = groundingDirective();
    assert.match(d, /Never give, hint at or confirm the answer to a knowledge-check or quiz\s+question/);
    assert.match(d, /not when the learner asks for it outright/);
    assert.match(d, /search_knowledge excerpt, a deep_think answer or the page happens to\s+contain it/);
    assert.match(d, /stuck on a question or got one wrong, go back to the\s+lesson idea behind it/);
    assert.match(d, /let\s+them answer it themselves/);
});

test('deep_think cannot carry a knowledge-check answer: the coach never passes one to it, and its result and its model keep the rule', async () => {
    const d = groundingDirective();
    const rule = d.slice(d.indexOf('KNOWLEDGE CHECKS — NEVER GIVE THE ANSWER:'), d.indexOf('MANDATORY BEHAVIOR FOR deep_think:'));
    assert.match(rule, /Never pass a knowledge-check question, its options or its answer to\s+deep_think, as query or as context/);
    assert.match(rule, /torn between two options\s+on a course question is not a dilemma for deep_think/);
    const dt = d.slice(d.indexOf('MANDATORY BEHAVIOR FOR deep_think:'), d.indexOf('GENERAL:'));
    assert.match(dt, /`context` argument to deep_think \(never a\s+knowledge-check question or answer: see KNOWLEDGE CHECKS above\)/);

    const { h, out } = appWithSearch();
    const tool = h.app._toolDefinitions().find((t) => t.name === 'deep_think');
    assert.match(tool.description, /Never pass a knowledge-check or quiz question, its options or its answer, in query or context/);
    h.app.executeFunction('deep_think', { query: 'I feel torn between two options', context: 'a lesson excerpt' }, 'call_dt', null);
    await h.advance(100);
    assert.equal(out[0][1].suggestedAnswer, 'a suggested answer');
    assert.match(out[0][1].instruction, /If it touches a course knowledge-check or quiz question, never give, hint at or confirm that answer: go back to the lesson idea and let the learner answer it themselves/);
});

test("vectorStore.deepThink tells the reasoning model: no knowledge-check answer, in its reasoning or its answer", async (t) => {
    const calls = [];
    vs.setClient({ responses: { create: async (body) => { calls.push(body); return { output: [{ type: 'message', content: [{ type: 'output_text', text: '{"reasoning":"r","answer":"a"}' }] }] }; } } });
    t.after(() => vs.setClient(null));
    const r = await vs.deepThink({ query: 'B or C on the section check?', context: 'an excerpt' });
    assert.equal(r.answer, 'a');
    const system = calls[0].input.find((m) => m.role === 'system').content;
    assert.match(system, /knowledge-check or quiz question\n\(a question with a right answer\), never give, hint at or confirm its answer, in "reasoning" or in "answer"/);
    assert.match(system, /do not say which option is right or wrong and do not rule options out/);
    assert.match(system, /lesson idea behind the question/);
});

test('the search_knowledge tool: courses is lessons and the competency framework, never quiz answers', () => {
    const { h } = appWithSearch();
    const tool = h.app._toolDefinitions().find((t) => t.name === 'search_knowledge');
    assert.ok(tool);
    assert.doesNotMatch(tool.description, /quiz (questions|feedback)/i);
    assert.match(tool.description, /"courses" for course lessons and the competency framework/);
    assert.match(tool.description, /Never search for, give, hint at or confirm the answer to a knowledge-check or quiz question, even if an excerpt contains it/);
    const scope = tool.parameters.properties.scope;
    assert.deepEqual([...scope.enum], ['user_data', 'frameworks', 'courses', 'all']);
    assert.doesNotMatch(scope.description, /quiz/i);
    assert.match(scope.description, /courses = course lessons \+ competency framework/);
});

test('app.js changed: index.html loads it with a new ?v=', () => {
    const html = read('index.html');
    assert.doesNotMatch(html, /app\.js\?v=20261125a/, 'app.js changed: its ?v= must too');
    assert.match(html, /<script src="app\.js\?v=\d{8}[a-z]+"><\/script>/);
});

// ---------------------------------------------------------------- lib/vectorStore.searchKnowledge

function fakeClient(stores) {
    const calls = { list: [], create: [], responses: [] };
    const client = {
        vectorStores: {
            list: async (q = {}) => {
                calls.list.push({ ...q });
                const start = q.after ? stores.findIndex((s) => s.id === q.after) + 1 : 0;
                const limit = q.limit || 20;
                await new Promise((r) => setImmediate(r));
                return { data: stores.slice(start, start + limit), has_more: start + limit < stores.length };
            },
            create: async ({ name }) => { calls.create.push(name); return { id: 'vs_new', name }; },
        },
        responses: {
            create: async (body) => {
                calls.responses.push(body);
                const ids = body.tools[0].vector_store_ids;
                return { output: [{ type: 'file_search_call', results: ids.map((id) => ({ filename: id + '.md', score: 0.9, text: 'chunk from ' + id })) }] };
            },
        },
    };
    return { client, calls };
}

function coldAccount() {
    const stores = [];
    for (let i = 0; i < 250; i++) stores.push({ id: `vs_${i}`, name: `user-member-${i}` });
    const f = fakeClient(stores);
    vs._resetCaches(); // a cold cache: the case that cost ~13 s
    vs.setClient(f.client);
    return f;
}

const savedEnv = { FRAMEWORKS_STORE_ID: process.env.FRAMEWORKS_STORE_ID, COURSES_STORE_ID: process.env.COURSES_STORE_ID };
function storesEnv(env) {
    for (const [k, v] of Object.entries(env)) {
        if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
}
test.after(() => { storesEnv(savedEnv); vs.setClient(null); vs._resetCaches(); });

test("searchKnowledge scope 'courses': only COURSES_STORE_ID, and no lookup of the person's store even with a userId and objectId on a cold cache", async () => {
    storesEnv({ FRAMEWORKS_STORE_ID: 'vs_frameworks', COURSES_STORE_ID: 'vs_courses' });
    const { calls } = coldAccount();
    const r = await vs.searchKnowledge({ query: 'what does Consistent look like for this behavior?', scope: 'courses', userId: 'member-240', objectId: 'ct-1' });
    assert.deepEqual(r.vectorStoreIds, ['vs_courses']);
    assert.deepEqual(calls.responses.map((b) => b.tools[0].vector_store_ids), [['vs_courses']]);
    assert.deepEqual(r.chunks.map((c) => c.text), ['chunk from vs_courses']);
    assert.equal(calls.list.length, 0, 'the store-by-name lookup (vectorStores.list) never ran');
    assert.deepEqual(calls.create, []);
});

test("searchKnowledge scope 'courses' with no COURSES_STORE_ID: nothing searched, nothing listed", async () => {
    storesEnv({ FRAMEWORKS_STORE_ID: 'vs_frameworks', COURSES_STORE_ID: undefined });
    const { calls } = coldAccount();
    const r = await vs.searchKnowledge({ query: 'q', scope: 'courses', userId: 'member-5' });
    assert.deepEqual([r.vectorStoreIds, r.reason], [[], 'no stores available for scope']);
    assert.deepEqual([calls.list.length, calls.responses.length], [0, 0]);
});

test("searchKnowledge 'all' and 'user_data' are unchanged: 'all' is frameworks + courses + the person's store, 'user_data' the person's alone", async () => {
    storesEnv({ FRAMEWORKS_STORE_ID: 'vs_frameworks', COURSES_STORE_ID: 'vs_courses' });
    let f = coldAccount();
    assert.deepEqual((await vs.searchKnowledge({ query: 'q', scope: 'all', userId: 'member-240' })).vectorStoreIds, ['vs_frameworks', 'vs_courses', 'vs_240']);
    assert.equal(f.calls.list.length, 3, 'the lookup lists to page 3, as before');
    f = coldAccount();
    assert.deepEqual((await vs.searchKnowledge({ query: 'q', scope: 'user_data', userId: 'member-240' })).vectorStoreIds, ['vs_240']);
    assert.equal(f.calls.list.length, 3);
    f = coldAccount();
    assert.deepEqual((await vs.searchKnowledge({ query: 'q', scope: 'frameworks', userId: 'member-240' })).vectorStoreIds, ['vs_frameworks']);
    assert.equal(f.calls.list.length, 0);
});

// ---------------------------------------------------------------- server.js /api/knowledge-search

const freePort = () => new Promise((resolve, reject) => {
    const s = net.createServer();
    s.on('error', reject);
    s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

function startServer(port, env) {
    return new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-r', path.join(__dirname, 'helpers', 'fakeWixPrep.js'), 'server.js'], {
            cwd: root, env: { ...process.env, PORT: String(port), ...env }, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let out = '';
        let done = false;
        const timer = setTimeout(() => { child.kill(); reject(new Error(`server did not start:\n${out}`)); }, 20000);
        const onData = (c) => {
            out += String(c);
            if (!done && /Server running at http:/.test(out) && /clients initialised/.test(out)) { done = true; clearTimeout(timer); resolve({ child, out: () => out }); }
        };
        child.stdout.on('data', onData); child.stderr.on('data', onData); child.on('error', reject);
    });
}

function post(port, route, { ip, body }) {
    return new Promise((resolve, reject) => {
        const data = JSON.stringify(body);
        const req = http.request({ host: '127.0.0.1', port, path: route, method: 'POST', headers: {
            'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(data), 'X-Forwarded-For': `${ip}, 10.0.0.1` } }, (res) => {
            const chunks = []; res.on('data', (c) => chunks.push(c));
            res.on('end', () => { const t = Buffer.concat(chunks).toString(); let j = null; try { j = JSON.parse(t); } catch (_) {} resolve({ status: res.statusCode, json: j, text: t }); });
        });
        req.on('error', reject); req.write(data); req.end();
    });
}

const count = (out, re) => (out().match(re) || []).length;

test("HTTP /api/knowledge-search scope 'courses', with the body app.js sends: the courses store alone, no store listing, no prepared-member refusal; a bad token is still a 401; 'all' and 'user_data' as before", async () => {
    // The body the client builds for a courses search by member-C.
    const client = appWithSearch({ search: '?userId=member-C' });
    client.h.app.executeFunction('search_knowledge', { query: 'what does Consistent look like?', scope: 'courses' }, 'call_c', null);
    await client.h.advance(100);
    const clientBody = client.searches[0];
    assert.deepEqual([clientBody.scope, clientBody.userId], ['courses', 'member-C']);

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erica-courses-scope-'));
    const stores = [];
    for (let i = 0; i < 250; i++) stores.push({ id: `vs_${i}`, name: `user-filler-${i}` });
    stores.splice(230, 0, { id: 'vs_member_C', name: 'user-member-C' });
    const env = {
        SESSION_DATA_DIR: path.join(tmp, 'sessions'), SESSION_PROMPTS_DIR: path.join(tmp, 'prompts'), CLIPBOARD_DATA_DIR: path.join(tmp, 'clipboard'),
        AUDIT_DIR: path.join(tmp, 'audit'), ACTIVITY_DATA_DIR: path.join(tmp, 'activity'), INJECTED_DATA_DIR: path.join(tmp, 'injected'),
        USER_SETTINGS_DIR: path.join(tmp, 'user-settings'), SESSION_SECRET: 'x', WIX_IDENTITY_SECRET: 'courses-scope-secret-' + 'c'.repeat(32), ERICA_REQUIRE_SIGNED_IDENTITY: '',
        OPENAI_API_KEY: 'sk-test-no-network', FRAMEWORKS_STORE_ID: 'vs_frameworks', COURSES_STORE_ID: 'vs_courses',
        CLEVERTAP_ACCOUNT_ID: '', CLEVERTAP_PASSCODE: '', ERICA_LOG_LEVEL: 'debug', ERICA_RATE_LIMIT_MAX: '1000',
        FAKE_WIX_PREP: '200', FAKE_OPENAI_VECTOR_STORES: JSON.stringify(stores),
    };
    let child = null;
    try {
        const port = await freePort();
        const srv = await startServer(port, env);
        child = srv.child;
        const { out } = srv;
        const lists = () => count(out, /\[fake-openai\] vector_stores\.list/g);
        const search = (ip, body) => post(port, '/api/knowledge-search', { ip, body: { query: 'what does Consistent look like?', ...body } });

        // A member never prepared from this address, cold cache, the client's own body: courses is shared, so 200, and nothing is listed.
        const M = '203.0.113.77';
        const fromClient = await post(port, '/api/knowledge-search', { ip: M, body: clientBody });
        assert.equal(fromClient.status, 200, fromClient.text);
        assert.deepEqual(fromClient.json.vectorStoreIds, ['vs_courses']);
        assert.equal(lists(), 0, 'no store listing for the client\'s courses search');
        const c = await search(M, { scope: 'courses', userId: 'member-C', objectId: 'ct-C' });
        assert.equal(c.status, 200, c.text);
        assert.deepEqual(c.json.vectorStoreIds, ['vs_courses']);
        assert.deepEqual(c.json.chunks.map((x) => x.text), ['chunk from vs_courses']);
        assert.equal(c.json.userDataRefused, undefined);
        assert.equal(lists(), 0, 'no store listing for a courses search');
        assert.match(out(), /\[fake-openai\] file_search stores=vs_courses\n/);

        // The signed identity is still checked for 'courses': a token that fails verification is refused.
        const bad = await search(M, { scope: 'courses', userId: 'member-C', identityToken: 'not.a.token' });
        assert.equal(bad.status, 401, bad.text);
        assert.equal(bad.json.error, 'identity refused');

        // Prepared from this address: still the courses store alone.
        assert.equal((await post(port, '/api/erica-preparation', { ip: M, body: { caller: 'web', userId: 'member-C' } })).status, 200);
        await new Promise((r) => setTimeout(r, 300)); // any fire-and-forget sync after the preparation has landed
        const listedAfterPrep = lists();
        const c2 = await search(M, { scope: 'courses', userId: 'member-C' });
        assert.deepEqual([c2.status, c2.json.vectorStoreIds], [200, ['vs_courses']]);
        assert.equal(lists(), listedAfterPrep, 'a prepared member: no listing either');

        // Unchanged: 'all' and 'user_data' find the person's store (page 3).
        const all = await search(M, { scope: 'all', userId: 'member-C' });
        assert.deepEqual([all.status, all.json.vectorStoreIds], [200, ['vs_frameworks', 'vs_courses', 'vs_member_C']], all.text);
        const own = await search(M, { scope: 'user_data', userId: 'member-C' });
        assert.deepEqual([own.status, own.json.vectorStoreIds], [200, ['vs_member_C']], own.text);
        assert.equal(count(out, /\[fake-openai\] vector_stores\.create/g), 0);
    } finally {
        if (child) child.kill();
    }
});

// Staging, 8 Dec 2026: "is it B?" got "you're very close". The base prompt, which
// every learner gets, forbids warmer-or-colder cues too, not only the Courses block.
test('KNOWLEDGE CHECKS forbids warmer-or-colder cues and echoing an option', () => {
    const d = groundingDirective();
    const rule = d.slice(d.indexOf('KNOWLEDGE CHECKS — NEVER GIVE THE ANSWER:'), d.indexOf('MANDATORY BEHAVIOR FOR deep_think:'));
    assert.match(rule, /No warmer-or-colder cues: if the learner guesses or names an option,\s+do not react to the guess \(no "close", "almost", "on the right track",\s+"not quite"\)/);
    assert.match(rule, /do not reuse or paraphrase the wording of an\s+option, and do not end with a question that only one option fits/);
});
