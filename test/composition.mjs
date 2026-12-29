import assert from "node:assert/strict";
import {agentReply, parseReply} from "../editor/agent.js";
import {eventChanges} from "../editor/event-changes.js";
import {musicalContext} from "../editor/reference.js";
import {melody} from "../editor/analysis.js";

const score = "(def bass [36 43])\n(def keys [60 64 67])\n";
const patch = edits => parseReply("One bar.\n```janet-edit\n" + JSON.stringify(edits) + "\n```", score);
assert.deepEqual(patch([{find: "60 64", replace: "60 63"}, {find: "36 43", replace: "36 41"}]),
    {text: "One bar.", source: "(def bass [36 41])\n(def keys [60 63 67])\n"});
assert.throws(() => patch([{find: "def", replace: "var"}]), /unique/);
assert.throws(() => patch([{find: "36", replace: "37"}, {find: "37", replace: "38"}]), /unique/);
assert.throws(() => patch([{find: "36 43", replace: ""}, {find: "43", replace: ""}]), /overlap/i);
assert.throws(() => patch([{find: "bass", replace: "\0"}]), /Invalid/);
assert.equal(parseReply("```janet\n" + score + "```", "").source, score);
assert.deepEqual(parseReply("Just listen.", score), {text: "Just listen."});

// Exercise the same tool loop as the editor, without a provider or microphone.
function call(name, args = {}) {
    return {call: {name, args: JSON.stringify(args), result: content => [{role: "tool", content}]}};
}
const prepared = {outputs: [{id: 3}], capture: true, inspect: () => ({notes: 3})};
const replies = [call("prepare_score", {mix: true}), call("inspect_score"), {text: "Done"}];
const answer = await agentReply({score}, [], {prepare: true}, {
    stream(messages, tools) {
        const names = tools.map(tool => tool.name);
        assert.deepEqual(names, [["prepare_score"], ["inspect_score"], []][3 - replies.length]);
        if (replies.length === 2) assert.equal(JSON.parse(messages.at(-1).content).playback, "heard");
        if (replies.length === 1) assert.equal(JSON.parse(messages.at(-1).content).notes, 3);
        return replies.shift();
    },
    prepare(mix) { assert(mix); return prepared; },
    listen(current, nodes, approved) {
        assert.equal(current, prepared);
        assert(approved && !nodes.length);
        return "heard";
    }
});
assert.equal(answer.text, "Done");
await assert.rejects(agentReply({score}, [], {prepare: true}, {
    stream: () => call("prepare_score", {mix: "false"})
}), /Invalid tool/);
await assert.rejects(agentReply({score}, [], prepared, {
    stream: () => call("listen", {nodes: [3, 3]})
}), /distinct audio outputs/);
await agentReply({score}, [], prepared, {
    stream(messages, tools) {
        if (messages.length === 2) return call("compare_loop");
        assert.deepEqual(tools, []);
        assert.deepEqual(JSON.parse(messages.at(-1).content), {skipped: true});
        return {text: "Skipped"};
    },
    compare() {}
});
for (const args of [{}, {unknown: true}]) {
    let inspected = 0;
    await assert.rejects(agentReply({score}, [], {inspect: () => ++inspected}, {
        stream: () => call("inspect_score", args)
    }), /Invalid tool/);
    assert.equal(inspected, args.unknown ? 0 : 1);
}

const scope = {loop: {enabled: true, from: 4, to: 5}, focus: {node: 0}};
const graph = {nodes: ["Bass", "Keys"].map(name => ({name, label: name, inputs: []})), tracks: [[0, 0], [1, 1]]};
const snapshot = (bass, keys = []) => ({score: graph, rate: 48000, events: [bass, keys]});
const heldNote = [0, 2, 4, -1, 36, 90, 0], note = channel => [0, 1, 4, -1, 48, 90, channel];
const original = snapshot([heldNote, note(0)]);
assert.equal(eventChanges(original, original, scope), "Scheduled events unchanged");
assert.equal(eventChanges(original, snapshot([heldNote, note(1)]), scope), "Repeats each cycle · Changed: Bass");
assert.match(eventChanges(original, snapshot([note(0)]), scope), /outside A–B/);
assert.match(eventChanges(original, snapshot(original.events[0], [[5, 5, 0, -2, 176, 1, 82]]), scope),
    /beyond selection.*outside A–B.*Keys/);
const a = [4, 4, 0, 0, .1, 0], b = [4, 4, 0, 0, .2, 0];
assert.equal(eventChanges(snapshot([a, b]), snapshot([b, a]), scope), "Changed: Bass");
assert.match(eventChanges(original, {...original, score: {...graph, output: 1}}), /Routing/);
assert.match(eventChanges(original, {truncated: true}), /unavailable/);

const view = {bpm: 120, end: 8, nodes: [{key: "keys", name: "/private/piano"}, {label: "Keys"}], tracks: [[0, 1]]};
const excerpt = {nodes: [{id: 0, notes: [[1.75, .5, 48], [2, .5, 60], [2, .5, 64], [2, .5, 67]]}]};
const music = musicalContext(view, {node: 0, start: 2}, 2.5, {from: 2, to: 4}, excerpt);
assert.equal(music.focus.track, "Keys");
assert.equal(music.focus.name, undefined);
assert.deepEqual(music.focus.noteAt, {bar: 2, beat: 1});
assert.deepEqual(music.playhead, {bar: 2, beat: 2});
assert.deepEqual(music.parts[0].events, [[-.5, 1, [48]], [0, 1, [60, 64, 67]]]);

// Repetition peaks and level from a held A, a rest and a quieter C.
function frame(lag, power) {
    const correlation = new Float32Array(512);
    correlation[lag] = 1;
    return {correlation, power: [power]};
}
const held = (lag, level) => Array(5).fill(frame(lag, level));
const frames = [...held(36, .1), ...held(0, 0), ...held(61, .001)];
assert.deepEqual(melody({frames, from: 0, step: .02}), [[0, .1, 69, 100], [.2, .1, 60, 60]]);
console.log("OK: local score edits, musical position, simultaneous notes, rests and vocal dynamics");
