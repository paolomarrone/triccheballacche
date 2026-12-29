import assert from "node:assert/strict";
import {parseReply} from "../editor/chat.js";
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
