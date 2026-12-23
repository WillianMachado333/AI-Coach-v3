// REG-16, the reply side. Production on 23 Dec 2026: 26 of 690 first answers
// were thin (/api/health, read about 08:30 BRT). Staging on 21 Dec: a new
// connection answered 17 s after the previous one in the same visit, reading
// 1,276 input tokens instead of ~9,000, so before its session.update. The
// guard on user messages did not cover the three paths that send
// response.create by themselves: _requestResponse, the continuation after a
// tool's output, and _flushLiveHeldTurns. Now none of them asks an
// unconfigured session to reply, and a continuation of an older connection is
// dropped instead of reaching the new one.
const test = require('node:test');
const assert = require('node:assert/strict');
const { createHarness, wire } = require('./helpers/appHarness');

function harness() {
    const h = createHarness();
    h.app._liveStandby = true;
    h.app._voiceStepChecked = true;
    h.app._silentCallArm = () => {};
    return h;
}
const started = (h) => h.live.deliver({ type: 'session.started', session: { id: 'ls_late', model: 'gpt-live-1' } });
const sentWire = (h) => wire(h.live.sent()).filter((x) => x !== 'other:session.ping');

// A connection whose channel is open and whose session.started has not come yet.
async function openUnconfigured(h) {
    h.live.autoStart = false;
    h.app.connect({ skipOpeningLine: true }).catch(() => {});
    await h.advance(1000);
    assert.equal(h.live.current().dc.readyState, 'open');
    assert.deepEqual(sentWire(h), [], 'nothing went out yet');
}

test('a reply asked for before the session is configured waits for the session.update, then goes once', async () => {
    const h = harness();
    await openUnconfigured(h);
    h.app._requestResponse('test');
    await h.advance(500);
    assert.deepEqual(sentWire(h).filter((x) => x === 'create'), [], 'no response.create into an unconfigured session');
    started(h);
    await h.advance(2000);
    const w = sentWire(h);
    const update = w.indexOf('update');
    assert.ok(update >= 0, JSON.stringify(w));
    assert.ok(w.indexOf('create') > update, `the response.create comes after the session.update: ${JSON.stringify(w)}`);
    assert.equal(w.filter((x) => x === 'create').length, 1, 'once');
});

test('held turns are never flushed into a session that is not configured; session.started drops them as before', async () => {
    const h = harness();
    await openUnconfigured(h);
    const held = { type: 'response.item.create', item: { type: 'message', role: 'user', content: [{ type: 'input_text', text: 'held one' }] } };
    h.app._liveHeldItems = [held];
    h.app._flushLiveHeldTurns('test');
    await h.advance(300);
    assert.equal(sentWire(h).filter((x) => x === 'item:user:held one' || x === 'create').length, 0, JSON.stringify(sentWire(h)));
    started(h);
    await h.advance(2000);
    assert.equal(sentWire(h).filter((x) => x === 'item:user:held one').length, 0, 'dropped with the old session (the turn watch re-sends unanswered turns)');
    assert.ok(h.logs.warn.some((a) => /dropping 1 held user turn/.test(String(a[0]))));
});

test('a continuation scheduled on one connection is dropped if another connection opened meanwhile', async () => {
    const h = harness();
    h.app.sendTextMessage('look something up');
    await h.advance(3000);
    const before = sentWire(h).filter((x) => x === 'create').length;
    h.app._trackLiveFunctionCall('call_x', 'search_web', 'del_1');
    h.app._afterLiveFunctionOutput('call_x');
    h.app.pc = { replaced: true }; // a new connection took over inside the 200 ms
    await h.advance(400);
    assert.equal(sentWire(h).filter((x) => x === 'create').length, before, 'no response.create for a call the new session never had');
    assert.ok(h.logs.warn.some((a) => /continuation dropped/.test(String(a[0]))), 'and it says so');
});

test('on the same configured connection the continuation goes as before', async () => {
    const h = harness();
    h.app.sendTextMessage('look something up');
    await h.advance(3000);
    const before = sentWire(h).filter((x) => x === 'create').length;
    h.app._trackLiveFunctionCall('call_y', 'search_web', 'del_1');
    h.app._afterLiveFunctionOutput('call_y');
    await h.advance(400);
    assert.equal(sentWire(h).filter((x) => x === 'create').length, before + 1);
});

test('a configured session is not held: a reply asked for goes at once', async () => {
    const h = harness();
    h.app.sendTextMessage('hello');
    await h.advance(3000);
    const before = sentWire(h).filter((x) => x === 'create').length;
    h.app._requestResponse('test');
    assert.equal(sentWire(h).filter((x) => x === 'create').length, before + 1);
});
