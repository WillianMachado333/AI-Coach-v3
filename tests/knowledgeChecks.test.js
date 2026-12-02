// Course knowledge checks never reach the coach (Eric's rule): both courses
// indexers cut the blocks out before upload, and a search result that still
// carries one (a store indexed before that) is withheld. lib/knowledgeChecks.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawn } = require('node:child_process');
const { stripKnowledgeChecks, hasKnowledgeCheck } = require('../lib/knowledgeChecks');
const vs = require('../lib/vectorStore');

const root = path.join(__dirname, '..');
const COURSES = path.join(root, 'knowledge-base', 'courses');

function walkMd(dir) {
    const out = [];
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) out.push(...walkMd(p)); else if (e.name.endsWith('.md')) out.push(p);
    }
    return out.sort();
}

// A made-up block in the repo's format (no course's real questions).
const BLOCK = [
    '#### Section 1 — Knowledge check',
    '',
    '_These questions cover the sample section._',
    '',
    '**Q1.** Which colour is the sample sky? (Select one answer)',
    '- ✅ Blue',
    '- ❌ Green',
    '_Feedback (correct):_ Correct!',
    '_Feedback (incorrect):_ Not quite: the sample sky is blue.',
];

// A line that may sit inside a knowledge-check block of the repo's course files.
const KC_LINE = /^(#{2,6} .*knowledge check|_.*_|\*\*Q\d+\.\*\* .*|- [✅❌] .*|_Feedback \((correct|incorrect)\):_ .*)$/i;

// ---------------------------------------------------------------- stripKnowledgeChecks

test('tsb course content: all 8 blocks cut, every lesson line kept, nothing else touched', () => {
    const src = fs.readFileSync(path.join(COURSES, 'tsb', 'course-content.md'), 'utf8');
    assert.ok(hasKnowledgeCheck(src), 'the repo file still carries its knowledge checks');
    const { text, blocks } = stripKnowledgeChecks(src);
    assert.equal(blocks, 8);
    assert.equal(hasKnowledgeCheck(text), false);
    assert.doesNotMatch(text, /✅|❌|_Feedback \(|\*\*Q\d|Select one answer|Select all that apply/);

    const eol = src.includes('\r\n') ? '\r\n' : '\n'; // CRLF in a Windows checkout, LF elsewhere
    const before = src.split(eol);
    const after = text.split(eol);
    // The kept lines are the source's lines, in order; every removed line is blank or a knowledge-check line.
    let j = 0;
    const removed = [];
    for (const line of before) {
        if (j < after.length && after[j] === line) { j++; continue; }
        removed.push(line);
    }
    assert.equal(j, after.length, 'the output adds and reorders nothing');
    assert.deepEqual(removed.filter((l) => l.trim() && !KC_LINE.test(l)), [], 'only knowledge-check lines were removed');
    const lessonHeadings = (s) => s.split(/\r?\n/).filter((l) => /^(## Section \d+ ·|### \d+\.\d+ ·)/.test(l));
    assert.equal(lessonHeadings(text).length, 32, '8 sections and 24 units');
    assert.deepEqual(lessonHeadings(text), lessonHeadings(src));
    assert.ok(text.endsWith(eol) && !text.endsWith(eol + eol), 'one newline at the end');
    assert.ok(!text.includes(eol + eol + eol), 'no double blank lines where a block was');
    assert.equal(stripKnowledgeChecks(text).text, text, 'a second pass changes nothing');
});

test('every other course file has no knowledge check and is uploaded unchanged', () => {
    const files = walkMd(COURSES).filter((f) => !f.endsWith(path.join('tsb', 'course-content.md')));
    assert.ok(files.length > 50);
    for (const f of files) {
        const src = fs.readFileSync(f, 'utf8');
        assert.equal(hasKnowledgeCheck(src), false, f);
        assert.equal(stripKnowledgeChecks(src).text, src, f);
    }
});

test('a block runs to the next heading of its level or higher; a course title that names a check is not a block', () => {
    const md = ['# Final Knowledge Check — Course content', '', '## Section 1 · Basics', '', '### 1.1 · colours', '', 'Lesson text.', '', ...BLOCK, '', '## Section 2 · More', '', 'More text.', ''].join('\n');
    const r = stripKnowledgeChecks(md);
    assert.equal(r.blocks, 1);
    assert.equal(r.text, ['# Final Knowledge Check — Course content', '', '## Section 1 · Basics', '', '### 1.1 · colours', '', 'Lesson text.', '', '## Section 2 · More', '', 'More text.', ''].join('\n'));

    const final = ['## Section 9 · Wrap-up', '', 'Closing text.', '', '## Section 10 · Final Knowledge Check', '', '### Question 1', 'Which one? (Select one answer)', '- ✅ This one', '', '### Question 2', 'And this? (Select all that apply)', '- ❌ No'].join('\r\n') + '\r\n';
    const f = stripKnowledgeChecks(final);
    assert.equal(f.blocks, 1);
    assert.equal(f.text, ['## Section 9 · Wrap-up', '', 'Closing text.'].join('\r\n') + '\r\n', 'sub-headings stay inside the block, CRLF kept');

    const none = '# Course\n\nA lesson that mentions the knowledge check at the end of the section.\n';
    assert.deepEqual(stripKnowledgeChecks(none), { text: none, blocks: 0 });
});

// ---------------------------------------------------------------- hasKnowledgeCheck

test('hasKnowledgeCheck: any marked part of a block, alone, is enough; lesson and framework text is not', () => {
    for (const part of [BLOCK[0], BLOCK[4], BLOCK[5], BLOCK[6], BLOCK[7], BLOCK[8], 'Which one? (Select all that apply)', '  * ✔️ Blue', 'text\n- ❌ Green\nmore']) {
        assert.equal(hasKnowledgeCheck(part), true, part);
    }
    for (const t of [
        '# Dummy Final Knowledge Check — Course content',
        '> 4 sample sections, each with a section-level knowledge check.',
        'Write the sample plan down and review it each week.',
        '### Observable Behaviors\n- names one next step\n- gives specific feedback',
        '✅ First meaningful interaction',
        '',
    ]) assert.equal(hasKnowledgeCheck(t), false, t);
});

// ---------------------------------------------------------------- searchKnowledge

test('searchKnowledge withholds a chunk that carries a knowledge check, and the synthesized answer with it', async (t) => {
    const saved = process.env.COURSES_STORE_ID;
    t.after(() => { if (saved === undefined) delete process.env.COURSES_STORE_ID; else process.env.COURSES_STORE_ID = saved; vs.setClient(null); vs._resetCaches(); });
    process.env.COURSES_STORE_ID = 'vs_courses';
    const results = [
        { filename: 'tsb/course-content.md', score: 0.9, text: '### 1.1 · colours\n\nLesson text about colours.' },
        { filename: 'tsb/course-content.md', score: 0.8, text: 'Lesson end.\n\n' + BLOCK.join('\n') },
        { filename: 'tsb/course-content.md', score: 0.7, content: [{ type: 'text', text: BLOCK.slice(5).join('\n') }] },
        { filename: 'tsb/competency-framework.md', score: 0.6, text: '- names one next step' },
    ];
    let answerText = 'The sample sky is blue (option 1).';
    vs.setClient({ responses: { create: async () => ({ output: [{ type: 'file_search_call', results }, { type: 'message', content: [{ type: 'output_text', text: answerText }] }] }) } });

    const r = await vs.searchKnowledge({ query: 'which colour is the sky?', scope: 'courses' });
    assert.deepEqual(r.chunks.map((c) => c.text), ['### 1.1 · colours\n\nLesson text about colours.', '- names one next step']);
    assert.equal(r.knowledgeChecksWithheld, 2);
    assert.equal(r.answer, null, 'the answer may have used a withheld chunk');

    results.splice(1, 2);
    answerText = 'Colours are covered in lesson 1.1.';
    const clean = await vs.searchKnowledge({ query: 'colours', scope: 'courses' });
    assert.equal(clean.chunks.length, 2);
    assert.equal(clean.answer, 'Colours are covered in lesson 1.1.');
    assert.equal('knowledgeChecksWithheld' in clean, false);
});

// ---------------------------------------------------------------- the two indexers

test('scripts/init-courses-store.js uploads every course file with its knowledge checks cut out', async (t) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'erica-kc-index-'));
    t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
    const preload = path.join(tmp, 'fake-openai.js');
    // The OpenAI SDK, faked in the child process: an empty account, and every upload printed.
    fs.writeFileSync(preload, `
const Module = require('module');
const load = Module._load;
let n = 0;
class OpenAI {
    constructor() {
        this.vectorStores = {
            list: async () => ({ data: [] }),
            create: async ({ name }) => ({ id: 'vs_new', name }),
            retrieve: async () => ({ file_counts: { in_progress: 0, completed: n, failed: 0 } }),
            files: { list: async () => ({ data: [] }), create: async () => ({}), delete: async () => ({}) },
        };
        this.files = {
            create: async ({ file }) => { n++; process.stdout.write('UPLOAD ' + JSON.stringify(file) + '\\n'); return { id: 'file_' + n }; },
            delete: async () => ({}),
        };
    }
}
Module._load = function (request) {
    if (request === 'openai') return OpenAI;
    if (request === 'openai/uploads') return { toFile: async (buf, name) => ({ name, text: Buffer.from(buf).toString('utf8') }) };
    return load.apply(this, arguments);
};
`);
    const out = await new Promise((resolve, reject) => {
        const child = spawn(process.execPath, ['-r', preload, path.join(root, 'scripts', 'init-courses-store.js')], {
            cwd: root, env: { ...process.env, OPENAI_API_KEY: 'sk-test-no-network' }, stdio: ['ignore', 'pipe', 'pipe'],
        });
        let s = '';
        child.stdout.on('data', (c) => { s += c; });
        child.stderr.on('data', (c) => { s += c; });
        child.on('error', reject);
        child.on('close', (code) => (code === 0 ? resolve(s) : reject(new Error(`exit ${code}:\n${s}`))));
    });
    const uploads = out.split('\n').filter((l) => l.startsWith('UPLOAD ')).map((l) => JSON.parse(l.slice(7)));
    const sources = walkMd(COURSES);
    assert.equal(uploads.length, sources.length);
    for (const src of sources) {
        const rel = path.relative(COURSES, src).replace(/\\/g, '/');
        const up = uploads.find((u) => u.name === rel);
        assert.ok(up, rel + ' uploaded');
        assert.equal(hasKnowledgeCheck(up.text), false, rel);
        assert.equal(up.text, stripKnowledgeChecks(fs.readFileSync(src, 'utf8')).text, rel);
    }
    assert.match(out, /uploaded tsb\/course-content\.md -> file_\d+ \(8 knowledge-check blocks left out\)/);
    assert.match(out, /COURSES_STORE_ID=vs_new/);
});

test("server.js's admin re-index (/api/admin/dev/init-courses-store) uploads each file through stripKnowledgeChecks", () => {
    const server = fs.readFileSync(path.join(root, 'server.js'), 'utf8');
    assert.match(server, /const \{ stripKnowledgeChecks \} = require\('\.\/lib\/knowledgeChecks'\);/);
    const start = server.indexOf("'/api/admin/dev/init-courses-store'");
    const end = server.indexOf('if (req.url', start + 1);
    assert.ok(start > 0 && end > start);
    const handler = server.slice(start, end);
    const reads = handler.match(/fs\.readFileSync\([^)]*\)/g) || [];
    assert.deepEqual(reads, ["fs.readFileSync(meta.full, 'utf8')"], 'one read of a file to upload');
    assert.match(handler, /const \{ text: content, blocks \} = stripKnowledgeChecks\(fs\.readFileSync\(meta\.full, 'utf8'\)\);/);
    assert.match(handler, /toFile\(Buffer\.from\(content, 'utf8'\)/);
});
