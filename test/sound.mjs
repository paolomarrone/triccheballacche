import assert from "node:assert/strict";
import {applySound, pluginCall, dictionary, soundParameters, soundText} from "../editor/sound.js";

const input = {direction: "input", minimum: 0, maximum: 1, defaultValue: .5};
const path = "examples/test.janet", prefix = "(def 音 ";
const node = {
    site: [path, 2, Buffer.byteLength(prefix) + 1], bundle: "some/fixture.perone",
    initial: [.3, .7, .2, .5, 0],
    automation: [[2, 1]],
    product: {id: "fixture", format: "perone", parameters: [
        {...input, id: "gain"}, {...input, id: "tone"}, {...input, id: "cutoff"},
        {...input, id: "bad key"}, {direction: "output", id: "meter"}
    ]}
};
const {changes, sound} = soundParameters(node, [Math.fround(.3), .5, .99, .75, .9]);
assert.equal(dictionary(changes), "{:tone 0.5 3 0.75}", "Resetting an input to its default is still an edit");
assert.equal(dictionary(sound), "{:gain 0.3 :cutoff 0.2 3 0.75}");
assert.equal(soundText(node, sound, true), '[{:format :perone :id "fixture"}\n {:gain 0.3 :cutoff 0.2 3 0.75}]');
assert(soundText(node, sound, false).includes(':path "some/fixture.perone"'));

const score = args => '# (daw/plugin :tone dummy)\r\n' + prefix + '(daw/plugin :tone ' + args + '))\n';
const apply = (source, values = changes) => applySound(source, path, [node], node, values);
const next = apply(score(";s/bass"));
assert.equal(next, score(";s/bass {:tone 0.5 3 0.75}"));
assert.equal(apply(next, new Map([[":tone", .1]])), score(";s/bass {:tone 0.1 3 0.75}"));
const expression = '(string "a)" name) {:tone (+ e 1)}';
assert.equal(apply(score(expression)), score(expression + " {:tone 0.5 3 0.75}"));
const commented = 'ref {:tone 0.3 # )\n :gain .2}';
assert.equal(apply(score(commented)), score('ref {:tone 0.5 # )\n :gain .2 3 0.75}'));
assert.equal(applySound(next, "other.janet", [node], node, changes), undefined);
assert.equal(applySound(next, path, [node, {...node}], node, changes), undefined);
assert.equal(apply(next.replace("daw/plugin :tone ;", "voice :tone ;")), undefined);

const keyed = {...node, key: "tone"};
const named = score("ref");
const call = pluginCall(named, path, [keyed], keyed);
assert.equal(named.slice(call.args, call.stop), "ref");
assert.equal(pluginCall(named.replace(":tone ref", "name ref"), path, [keyed], keyed).args, undefined);
console.log("OK: sound defaults, automation, float precision, Janet overrides and shared call sites");
