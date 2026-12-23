// Diksha, 21 Dec 2026 (staging, also the case in production): a person wrote
// "My name is robin", the model called change_coach_name("Robin"), and the
// coach became "Robin": in the header and in the Selected Persona event, with
// Erica's face. A self-introduction never renames the coach; asking to call
// the coach something still does.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { createHarness } = require('./helpers/appHarness');
const rules = require('../lib/coachUiRules');

const src = fs.readFileSync(path.join(__dirname, '..', 'app.js'), 'utf8');

test('rule: the person introducing themselves is told apart from asking to call the coach something', () => {
    const own = [
        ['My name is robin', 'Robin'], ['my name is Robin.', 'robin'], ["I'm Robin", 'Robin'],
        ['I’m robin, nice to meet you', 'Robin'], ['hi, call me Mike', 'Mike'], ["it's Sam here", 'Sam'],
        ['me llamo Ana', 'Ana'], ['meu nome é João', 'João'], ['eu sou o Pedro', 'Pedro'],
        ['je m’appelle Luc', 'Luc'], ['ich heiße Jörg', 'Jörg'], ['Ich bin Jörg', 'Jörg'],
    ];
    for (const [text, name] of own) assert.equal(rules.selfIntroducedName(text, name), true, text);
    const notOwn = [
        ['Can I call you Robin?', 'Robin'], ["I'd like to call you Alex", 'Alex'], ["I'm going to call you Sam", 'Sam'],
        ['him robin', 'Robin'], ['My name is Robina', 'Robin'], ['Robin is my friend', 'Robin'],
        ['', 'Robin'], ['My name is Robin', ''],
    ];
    for (const [text, name] of notOwn) assert.equal(rules.selfIntroducedName(text, name), false, text);
});

function harness() {
    const h = createHarness();
    h.app._liveStandby = true;
    h.app._voiceStepChecked = true;
    h.app._silentCallArm = () => {};
    const saved = [];
    h.app._saveCoachSettings = (set, by) => saved.push([set, by]);
    h.app._updateCoachChip = () => {};
    return { h, saved };
}
const toolOutputs = (h) => h.live.sent()
    .filter((m) => m && m.item && m.item.type === 'function_call_output')
    .map((m) => { try { return JSON.parse(m.item.output); } catch (_) { return m.item.output; } });

test('"My name is robin": the coach keeps its name, the model is told why, and the refusal is logged', async () => {
    const { h, saved } = harness();
    h.app.sendTextMessage('My name is robin');
    await h.advance(3000);
    h.live.functionCall('change_coach_name', { new_name: 'Robin' });
    await h.advance(1500);
    assert.equal(h.app.currentVoiceProfile.character, 'Erica', 'the coach keeps her name');
    assert.deepEqual(saved, [], 'nothing saved as the coach\'s name');
    const out = toolOutputs(h).pop();
    assert.equal(out.refused, true);
    assert.match(out.message, /Keep your own name, and call them Robin\./);
    assert.equal(h.events('coach_rename_refused').length, 1);
    assert.equal(h.events('coach_renamed').length, 0);
});

test('"Can I call you Alex?": the rename still happens, as before', async () => {
    const { h, saved } = harness();
    h.app.sendTextMessage('Can I call you Alex?');
    await h.advance(3000);
    h.live.functionCall('change_coach_name', { new_name: 'Alex' });
    await h.advance(1500);
    assert.equal(h.app.currentVoiceProfile.character, 'Alex');
    assert.equal(saved.length, 1);
    assert.equal(toolOutputs(h).pop().success, true);
    assert.equal(h.events('coach_rename_refused').length, 0);
});

test('the tool tells the model that the person\'s own name is not a rename', () => {
    assert.match(src, /Never use it when the person tells you their own name \("My name is Sam", "I\\'m Sam", "call me Sam"\): that is their name, not yours\./);
    // The rename itself still goes through the one path the ⋮ menu uses.
    assert.match(src, /this\.setCoachDisplayName\(newName, 'tool'\);/);
});

// Diksha, 21 Dec 2026: with Erica selected, the reply said "I'm Evan". After a
// reload the page remembers no coach switch, and the model carried on as the
// coach in the restored history. A reply in the conversation that introduced
// itself as another coach now counts as an earlier coach, so both layers are
// told who they are now.
function switchHarness(messages) {
    const { h } = harness();
    h.app.voiceProfilesArray = ['Erica', 'Evan', 'Steve', 'Sarah'].map((character) => ({ character }));
    h.app.messages = messages;
    delete h.app._coachSwitchLine; // the harness stubs it to ''; this is the real one
    return h;
}

test('a restored reply that said "I\'m Evan" makes the switch line name Evan, with Erica selected', () => {
    const h = switchHarness([
        { role: 'user', text: 'hello' },
        { role: 'bot', text: "Hi! I'm Evan, your coach. What would you like to explore?" },
        { role: 'user', text: 'Tell me more' },
    ]);
    const line = h.app._coachSwitchLine();
    assert.match(line, /earlier replies were from Evan\. You are Erica now/);
    assert.match(line, /never call yourself Evan\./);
});

test('no line when the history only has the selected coach, or mentions another coach without being them', () => {
    const own = switchHarness([{ role: 'bot', text: "Hi, I'm Erica. How can I help?" }]);
    assert.equal(own.app._coachSwitchLine(), '');
    const mention = switchHarness([{ role: 'bot', text: 'Steve is another coach you could try; I can keep helping you here.' }]);
    assert.equal(mention.app._coachSwitchLine(), '');
    const user = switchHarness([{ role: 'user', text: "I'm Sarah" }]);
    assert.equal(user.app._coachSwitchLine(), '', 'what the person says about themselves is not a coach');
});

test('a switch made on this page is still noted, and joined with a restored one', () => {
    const h = switchHarness([{ role: 'bot', text: "I'm Steve, glad you are here." }]);
    h.app._earlierCoachNames = new Set(['Sarah']);
    const line = h.app._coachSwitchLine();
    assert.match(line, /earlier replies were from (Sarah and Steve|Steve and Sarah)\./);
});

test('both layers carry the switch line (wiring unchanged)', () => {
    assert.match(src, /if \(this\._coachSwitchLine\(\)\) instructions \+= '\\n\\n' \+ this\._coachSwitchLine\(\);/);
    assert.match(src, /\(this\._coachSwitchLine\(\) \? ' ' \+ this\._coachSwitchLine\(\) : ''\)/);
});
