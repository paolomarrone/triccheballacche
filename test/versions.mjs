import assert from "node:assert/strict";
import {documents} from "../editor/documents.js";
import {versionTree, versions} from "../editor/versions.js";
import {versionStore} from "../web/versions.js";

const rows = new Map(), scores = new Map();
const store = {
    path: path => path,
    list: doc => [...rows.values()].filter(row => row.doc === doc),
    read: (doc, id) => scores.get(doc + id),
    remove(doc, id) { scores.delete(doc + id); rows.delete(doc + id); },
    write(doc, row, source) {
        if (source !== undefined) scores.set(doc + row.content, source);
        rows.set(doc + row.id, {...row, doc});
    }
};

const a = versions(store, "beat.janet", "original");
const concurrent = versions(store, "beat.janet", "original");
await concurrent.list();
const first = await a.record("first");
const original = (await a.list()).find(row => row.id === first.parents[0]);
assert.equal(await a.read(original), "original");
assert.equal((await a.record("first")).id, first.id);
assert.equal(rows.size, 2);

const b = versions(store, "beat.janet", "first");
await b.list();
const ai = await a.record("ai", {before: "manual", author: "ai"});
const manual = (await a.list()).find(row => row.id === ai.parents[0]);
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

// One site, separate projects, same score path. Only the storage backend is simulated.
const project = url => ({...versionStore(store.path, new URL(url, "https://example.org")), ...store});
const file = "/scores/beat.janet";
const shared = versions(store, file, "old");
const previous = await shared.record("earlier");
const left = versions(project("/a.json"), file, "left");
const right = versions(project("/b.json"), file, "right");
assert.deepEqual(await left.list(), []);
const local = await left.record("changed");
assert.deepEqual(await right.list(), []);
assert.deepEqual(await versions(project("/a.json?v=2"), file, "").list(), []);
assert.deepEqual(await versions(project("https://other.example/a.json"), file, "").list(), []);
const reopened = versions(project("/a.json#fragment"), file, "changed");
const saved = await reopened.list();
assert.equal(reopened.current.id, local.id);
const copyEarlier = await reopened.shared(saved);
await copyEarlier();
assert.equal(await reopened.read(previous), "earlier");
assert.equal(await reopened.shared(await reopened.list()), undefined);
assert.deepEqual((await reopened.record("later")).parents, [local.id]);
assert.deepEqual((await shared.list()).map(row => row.id), [previous.id, ...previous.parents]);
assert.deepEqual(await right.list(), []);
const untitled = versions(project("/b.json"), "Untitled.janet", "right", "draft-id");
const checkpoint = await untitled.record("take");
assert.equal(await untitled.shared(await untitled.list()), undefined);
await untitled.moveTo(file);
assert.equal((await right.list())[0].id, checkpoint.id);
assert.equal(await right.read(checkpoint), "take");
assert(!(await reopened.list()).some(row => row.id === checkpoint.id));
console.log("OK: project history, explicit import of older versions and first save");

const files = documents(store, assert.fail), second = documents(store, assert.fail);
const catalog = [{path: "examples/a.janet"}];
const picker = documents({...store, path: file => new URL(file, "file:///app/").pathname}, assert.fail);
assert.equal(await picker.example("/app/examples/a.janet", catalog), "examples/a.janet");
assert.equal(await picker.example("examples/./a.janet", catalog), "examples/a.janet");
assert.equal(await picker.example("/other/examples/a.janet", catalog), undefined);
const copy = await files.start();
assert.deepEqual(await second.list(), []);
files.edit("scores/a.janet", "edit", copy);
await files.flush();
await files.discard();
assert.deepEqual(await second.list(), []);
files.edit("scores/a.janet", "another edit", copy);
await files.flush();
assert.equal((await second.list())[0].id, copy);
await files.discard();

files.edit("a.janet", "first");
files.edit("a.janet", "latest");
await files.flush();
const [draft] = await second.list();
assert.equal(await second.read(draft), "latest");
assert.deepEqual(await files.list(), []);
second.edit("a.janet", "other tab");
await second.flush();
assert.equal(await files.read((await files.list())[0]), "other tab");
await second.discard();
for (let i = 0; i < 12; ++i) await files.recent(i + ".janet", "saved");
const recent = await second.list();
assert.equal(recent.length, 11);
assert.equal(recent.filter(row => row.draft).length, 1);
assert.equal(await second.read(draft), "latest");
await files.discard();
assert.equal((await second.list()).length, 10);
console.log("OK: draft coalescing, concurrent editing, recent limit and cleanup");
