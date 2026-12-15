import {hash} from "./versions.js";

// A mutable index alongside immutable History. Native recents point at files.
// Browser imports and downloads need a local copy after the tab closes.
export function documents(store, fail) {
    const shelf = store.shelf || "documents";
    let queue = Promise.resolve(), timer, pending, draft;

    function run(task) {
        queue = queue.then(task).catch(error => fail("Local documents: " + error.message));
        return queue;
    }

    async function list() {
        const rows = await store.list(shelf);
        return rows.filter(row => row.id !== draft).sort((a, b) => b.time - a.time);
    }

    // The picker returns absolute paths. Another folder can also contain examples/groove.janet.
    async function example(path, files = []) {
        if (files.some(file => file.path === path)) return path;
        const resolved = await store.path(path);
        const name = files.find(file => resolved.endsWith("/" + file.path))?.path;
        if (name && resolved === await store.path(name)) return name;
    }

    function recent(path, text) {
        return run(async () => {
            const file = await store.path(path);
            const id = await hash(file), row = {id, path: file, time: Date.now()};
            if (text !== undefined) row.content = id;
            await store.write(shelf, row, text);
            const old = (await list()).filter(row => !row.draft).slice(10);
            for (const item of old) await store.remove(shelf, item.id);
        });
    }

    function flush() {
        clearTimeout(timer);
        if (!pending) return queue;
        const {path, text, identity} = pending;
        pending = undefined;
        return run(async () => {
            draft ??= identity ?? await hash(crypto.randomUUID());
            await store.write(shelf, {id: draft, content: draft, draft: true, path, time: Date.now()}, text);
        });
    }

    function discard() {
        clearTimeout(timer);
        pending = undefined;
        return run(async () => {
            const id = draft;
            draft = undefined;
            if (id) await store.remove(shelf, id);
        });
    }

    function edit(path, text, identity) {
        clearTimeout(timer);
        pending = {path, text, identity};
        timer = setTimeout(flush, 500);
    }

    return {
        example, recent, edit, flush, discard,
        async start(row) {
            draft = row?.id;
            return draft ?? hash(crypto.randomUUID());
        },
        list: () => queue.then(list),
        read: row => store.read(shelf, row.id),
        remove: row => store.remove(shelf, row.id)
    };
}
