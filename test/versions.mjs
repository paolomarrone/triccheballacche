import assert from "node:assert/strict";
import {versionTree, versions} from "../editor/versions.js";

const rows = new Map(), scores = new Map();
const store = {
    path: path => path,
    list: doc => [...rows.values()].filter(row => row.doc === doc),
    read: (doc, id) => scores.get(doc + id),
    write(doc, row, source) {
        if (source !== undefined) scores.set(doc + row.content, source);
        rows.set(row.id, {...row, doc});
    }
};

const a = versions(store, "beat.janet", "original");
const concurrent = versions(store, "beat.janet", "original");
await concurrent.list();
const first = await a.record("first");
const original = rows.get(first.parents[0]);
assert.equal(await a.read(original), "original");
assert.equal((await a.record("first")).id, first.id);
assert.equal(rows.size, 2);

const b = versions(store, "beat.janet", "first");
await b.list();
const ai = await a.record("ai", {before: "manual", author: "ai"});
const manual = rows.get(ai.parents[0]);
assert.equal(manual.author, "user");
assert.equal(await a.read(manual), "manual");
assert.deepEqual(manual.parents, [first.id]);
assert.equal((await b.list())[0].id, ai.id);
const other = await b.record("different");
assert.deepEqual(other.parents, [first.id], "Reading changes must not silently rebase a draft");
a.checkout(first);
assert.equal(a.current.id, first.id);
assert.equal((await a.record(await a.read(first))).id, first.id);
assert.equal(rows.size, 5);
const branch = await a.record("ai");
assert.deepEqual(branch.parents, [first.id]);
assert.equal(branch.content, ai.content);
assert.notEqual(branch.id, ai.id);
assert.equal(await a.read(ai), "ai");
assert.equal(rows.size, 6);
assert.equal(scores.size, 5);
assert.deepEqual((await concurrent.record("third take")).parents, [original.id]);
assert.deepEqual(await versions(store, "other.janet", "first").list(), []);

const takes = versions(store, "takes.janet", "root");
const one = await takes.record("one", {message: "Saved"});
const two = await takes.record("two");
const three = await takes.record("three");
const named = await takes.record("four", {message: "Ending"});
const five = await takes.record("five");
const six = await takes.record("six");
const history = await takes.list();
const visible = () => versionTree(history, takes.current).map(group => group.rows[0].id);
assert.deepEqual(visible(), [six.id, named.id, three.id, history.at(-1).id]);
takes.checkout(two);
assert.deepEqual(visible(), [six.id, named.id, three.id, two.id, history.at(-1).id]);
await takes.record("another take");
const fork = versionTree(await takes.list(), takes.current).find(group => group.rows[0].id === two.id);
assert.equal(fork.children, 2);
assert.deepEqual(fork.rows.map(row => row.id), [two.id, one.id]);
assert.equal(await takes.read(five), "five");

// The newest edit can be on the oldest branch. Each fork frees its lanes
// for the next subtree, without mixing saves from unrelated edits.
const row = (id, parent) => ({id, author: "user", parents: parent ? [parent] : []});
const tree = versionTree([
    row("a2", "a1"), row("b2", "b"), row("a1", "a"), row("b1", "b"),
    row("b", "root"), row("a", "root"), row("root")
]);
assert.deepEqual(tree.map(({rows, lane, children}) => [rows.map(r => r.id), lane, children]), [
    [["a2", "a1", "a"], 0, 0],
    [["b2"], 1, 0],
    [["b1"], 2, 0],
    [["b"], 1, 2],
    [["root"], 0, 2]
]);

const full = {...store, write() { throw Error("Storage full"); }};
const retry = versions(full, "beat.janet", "first");
await assert.rejects(retry.record("new draft"), /Storage full/);
assert.equal(retry.current.id, first.id);
full.write = store.write;
const recovered = await retry.record("new draft");
assert.deepEqual(recovered.parents, [first.id]);
assert.equal(await retry.read(recovered), "new draft");
scores.clear();
await assert.rejects(a.read(first), /Missing/);
console.log("OK: score versions, checkout, branches, folded saves, concurrent editors and storage isolation");
