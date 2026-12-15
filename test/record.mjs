import assert from "node:assert/strict";
import {recordedScore} from "../editor/record.js";

const input = {minimum: 0, maximum: 1, direction: "input"};
const nodes = [{key: "keys"}, {key: "bass", automation: [[1]], product: {
    format: "perone", parameters: [{...input, id: "cutoff"}, {...input, id: "level"},
        {...input, id: "attack", automatable: false}, {...input, id: "trim", hidden: true}]
}}];
const source = '# (daw/end 99)\n(def s "(daw/score phrase)")\n(daw/end 4)\n';
const take = {rate: 48000, from: 48000, to: 96000, events: [
    [48000, 0, -1, 0x92, 48, 96], [48000, 0, -1, 0x90, 48, 92],
    [49000, 1, 0, Math.fround(.7)], [49900, 1, 0, .7], [50000, 1, 0, .25],
    [50000, 1, 1, .2], [50000, 1, 2, .4], [50000, 1, 3, 1],
    [51000, 0, -1, 0xb2, 64, 127], [54000, 0, -1, 0x92, 48, 0],
    [60000, 0, -1, 0x90, 48, 104], [72000, 0, -1, 0x80, 48, 35],
    [75000, 0, -1, 0xc2, 5], [84000, 0, -1, 0x92, 84, 80]
]};
const {text, next, summary, note} = recordedScore(take, nodes, source);
assert.equal(summary, "4 notes · 3 MIDI messages · 2 points");
assert.match(note, /Skipped/);
assert.match(text, /daw\/note node 1 0.125 48 96 2/);
assert.match(text, /daw\/note node 1 0.25 48 92\)/);
assert.match(text, /daw\/note node 1.25 0.25 48 104\)/);
assert.match(text, /daw\/note node 1.75 0.25 84 80 2/);
assert.match(text, /1.999979 \[178 64 0\]/);
assert.match(text, /\[194 5\]/);
assert.match(text, /\[1.020833 0.7\]/);
assert.equal(next, source.replace("(daw/end 4)", text + "\n\n(daw/end 4)"));
assert(!recordedScore(take, nodes, "(defn seal [] (daw/end 4))\n(seal)").next);
assert(!recordedScore(take, nodes, source + "(daw/score p)").next);
assert(!recordedScore(take, nodes, "' # quoted\n(daw/end 4)").next);
assert.equal(recordedScore(take, nodes, "(init) (daw/end 4)").line, 1);
assert(!recordedScore({...take, events: []}, nodes, source).next);
assert(!recordedScore({...take, events: [[48000, 1, 1, .2]]}, nodes, source, true).next);
assert(!recordedScore({...take, events: [[48000, 1, 3, 1]]}, nodes, source).next);
assert.match(recordedScore({...take, full: true}, nodes, source).note, /cut short/);
const graph = "(def out (daw/midi))\n(daw/midi-output out)";
const free = recordedScore({rate: 44100, to: 88200, events: [
    [1, 0, -1, 144, 60, 110], [1, 0, -1, 128, 60, 0], [441, 0, -1, 144, 66, 111],
    [882, 0, -1, 176, 123, 0]
]}, [{}], graph, true);
assert.match(free.next, /node 0\.000023 0\.000023 60 110/);
assert.match(free.next, /node 0\.01 0\.01 66 111/);
assert(free.next.endsWith("(daw/end 2)\n"));
console.log("OK: MIDI channels, retriggers, sustain, held notes, manual controls, timing and safe insertion");
