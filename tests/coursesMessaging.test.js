// Courses hands an open coach tab its question by message (4 Dec 2026): who may,
// and what is taken from the message (lib/coachUiRules.js, used by app.js
// setupCoursesMessaging).
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { isCoursesOrigin, coursesAsk } = require('../lib/coachUiRules');

test('the Courses sites may hand over a question; nothing else may', () => {
    for (const o of ['https://courses.talenttransformation.com', 'https://courses-staging.talenttransformation.com',
        'https://courses-web-staging.up.railway.app']) {
        assert.equal(isCoursesOrigin(o, 'https://aicoaches.talenttransformation.com'), true, o);
    }
    for (const o of ['http://courses.talenttransformation.com', 'https://evil.courses.talenttransformation.com',
        'https://courses.talenttransformation.com.evil.com', 'https://pims-staging.talenttransformation.com',
        'https://web-staging-2c7ff.up.railway.app', 'null', '', undefined,
        // Any Railway account can take a courses-web-<name> subdomain: exact hosts only.
        'https://courses-web-attacker.up.railway.app', 'https://courses-web-production-1a2b.up.railway.app',
        'https://courses-web.up.railway.app', 'https://courses-web-staging.up.railway.app.evil.com']) {
        assert.equal(isCoursesOrigin(o, 'https://aicoaches.talenttransformation.com'), false, String(o));
    }
});

test('localhost only for a coach that runs on localhost itself', () => {
    assert.equal(isCoursesOrigin('http://localhost:3000', 'http://localhost:8080'), true);
    assert.equal(isCoursesOrigin('http://127.0.0.1:3000', 'http://localhost:8080'), true);
    assert.equal(isCoursesOrigin('http://localhost:3000', 'https://aicoaches.talenttransformation.com'), false);
});

test('a question is taken trimmed and cut at 500, with its context; anything else is not a question', () => {
    const got = coursesAsk({ type: 'tt-coach:ask', id: 'abc', question: '  Why?  ', context: { mode: 'lesson' } });
    assert.deepEqual(got, { id: 'abc', question: 'Why?', context: { mode: 'lesson' } });
    assert.equal(coursesAsk({ type: 'tt-coach:ask', question: 'x'.repeat(900) }).question.length, 500);
    assert.equal(coursesAsk({ type: 'tt-coach:ask', question: 'q', context: [1] }).context, null);
    for (const bad of [null, 'tt-coach:ask', { type: 'other', question: 'q' }, { type: 'tt-coach:ask', question: '   ' }, { type: 'tt-coach:ask', question: 7 }]) {
        assert.equal(coursesAsk(bad), null, JSON.stringify(bad));
    }
});

test('app.js listens for it at start-up, and acks before sending', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');
    assert.match(src, /this\.setupTuningMessaging\(\);\s*this\.setupCoursesMessaging\(\);/);
    const body = src.slice(src.indexOf('setupCoursesMessaging() {'), src.indexOf('setupTuningMessaging() {'));
    assert.ok(body.indexOf("type: 'tt-coach:ack'") > 0 && body.indexOf("type: 'tt-coach:ack'") < body.indexOf('this.sendTextMessage(ask.question'));
});
