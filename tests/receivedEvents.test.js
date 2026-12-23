// TT-2247 (Diksha, Highest): "Received from AI Coach text" and "Received from
// AI Coach Voice" never fired in V3. They were sent only by the Realtime path,
// and V3 runs GPT-Live. Checked in a browser on 23 Dec 2026 with an app bridge
// stub: after a reply the coach sent "AI Coach Connected" and "Asked AI Coach
// text", and no "Received ..."; "Clicked Change Persona Name" was sent on the
// ⋮ "Change Coach Name" click. The names are the ones CleverTap has had since
// January 2026: no new names.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness } = require('./helpers/appHarness');

function harness() {
    const h = createHarness();
    h.app._liveStandby = true;
    h.app._voiceStepChecked = true;
    h.app._silentCallArm = () => {};
    const events = [];
    h.app.trackCoachEvent = (name, props) => events.push([name, props]);
    return { h, events };
}
const received = (events) => events.filter(([n]) => /^Received from AI Coach/.test(n));

test('text chat: each reply sends "Received from AI Coach text" once, with the Realtime path\'s properties', async () => {
    const { h, events } = harness();
    h.app.sendTextMessage('first question');
    await h.advance(3000);
    h.live.reply('First answer.');
    await h.advance(500);
    h.app.sendTextMessage('second question');
    await h.advance(800);
    h.live.reply('Second answer, longer.', { delegation: 'del_2' });
    await h.advance(500);
    const got = received(events);
    assert.deepEqual(got.map(([n]) => n), ['Received from AI Coach text', 'Received from AI Coach text']);
    // (built inside the page's own realm: compare as JSON)
    assert.equal(JSON.stringify(got[0][1]), JSON.stringify({ Response: 'First answer.', ResponseLength: 13, ResponseCount: 1 }));
    assert.equal(got[1][1].ResponseCount, 2);
});

test('a final message updated again (the QC rewrite of the same bubble) is not counted twice', async () => {
    const { h, events } = harness();
    h.app.sendTextMessage('q');
    await h.advance(3000);
    h.live.reply('An answer.');
    await h.advance(500);
    const id = h.app.messages.filter((m) => m.role === 'bot').pop().id;
    h.app.updateBotMessage(id, 'An answer, corrected.', true, Date.now(), { qcChecked: true });
    assert.equal(received(events).length, 1);
});

test('in a call the spoken reply sends "Received from AI Coach Voice"', async () => {
    const { h, events } = harness();
    h.app.toggleMicTrack();
    await h.advance(3000);
    h.live.say('Here is what I think.');
    await h.advance(2500);
    const got = received(events);
    assert.deepEqual(got.map(([n]) => n), ['Received from AI Coach Voice']);
    assert.equal(got[0][1].Response, 'Here is what I think.');
});

test('restoring the history sends nothing; Realtime keeps its own path', async () => {
    const { h, events } = harness();
    h.app.isRestoringHistory = true;
    h.app.updateBotMessage('hist-1', 'An old answer', true, Date.now());
    h.app.isRestoringHistory = false;
    assert.equal(received(events).length, 0);
    const rt = harness();
    rt.h.app.voiceApiMode = 'realtime';
    rt.h.app.updateBotMessage('rt-1', 'A realtime answer', true, Date.now());
    assert.equal(received(rt.events).length, 0, 'the Realtime path sends its own from response.done');
});
