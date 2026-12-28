// Documents are local names. Neither the path nor the storage backend enters a version ID.
export async function hash(text) {
    const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
    return Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, "0")).join("");
}

export function versions(store, path, original, identity) {
    let document, contents, head;

    async function key(file) {
        const name = await store.path(file);
        return hash(store.project ? JSON.stringify([store.project, name]) : name);
    }

    async function list() {
        document ??= identity ?? await key(path);
        const rows = await store.list(document);
        rows.sort((a, b) => b.time - a.time || b.id.localeCompare(a.id));
        // A second editor may have made a different edit from the same base.
        // Refresh the list without moving this editor's parent.
        if (!contents) {
            const content = await hash(original);
            head = rows.find(row => row.content === content);
        }
        contents = new Set(rows.map(row => row.content));
        return rows;
    }

    async function append(source, author, message) {
        const content = await hash(source);
        if (head?.content === content) return head;
        // The imported text predates the history. Independent first edits of it
        // must agree on a parent even if they happen at different times.
        const time = author === "file" ? null : Math.max(Date.now(), (head?.time || 0) + 1);
        const info = {
            content, parents: head ? [head.id] : [], time,
            author, message: message.trim().slice(0, 120)
        };
        const row = {...info, id: await hash(JSON.stringify(info))};
        await store.write(document, row, contents.has(content) ? undefined : source);
        contents.add(content);
        head = row;
        return row;
    }

    async function record(source, {author = "user", message = "", before} = {}) {
        if (!contents) await list();
        if (!head && (before !== undefined || original !== source)) await append(original, "file", "Original");
        if (before !== undefined) await append(before, "user", "Draft");
        return append(source, author, message);
    }

    async function read(row, from = document) {
        const source = await store.read(from, row.content);
        if (typeof source !== "string" || await hash(source) !== row.content) throw Error("Missing or damaged score version.");
        return source;
    }

    // Keep checkpoints and their parents when an untitled score gets its first filename.
    async function moveTo(file) {
        const target = await key(file);
        for (const row of (await list()).reverse()) await store.write(target, row, await read(row));
        document = target;
        identity = undefined;
        path = file;
    }

    // Older web versions were shared by every catalog on the site. Only copy them on request.
    async function shared(rows) {
        if (!store.project || identity) return;
        const old = await hash(await store.path(path));
        const known = new Set(rows.map(row => row.id));
        const missing = (await store.list(old)).filter(row => !known.has(row.id));
        if (!missing.length) return;
        return async () => {
            for (const row of missing.sort((a, b) => a.time - b.time))
                await store.write(document, row, await read(row, old));
            if (!head) contents = undefined;
        };
    }

    return {
        list, record, read, moveTo, shared,
        get current() { return head; },
        checkout(row) { head = row; }
    };
}

// Walk up from the newest tips first. This orders siblings by the latest
// edit anywhere in their branch, even when work alternates between branches.
export function versionTree(rows, current) {
    const nodes = new Map(rows.map(row => [row.id, {row, children: []}]));
    const roots = [], seen = new Set();
    for (let node of nodes.values()) {
        while (node && !seen.has(node)) {
            seen.add(node);
            const parent = nodes.get(node.row.parents[0]);
            (parent ? parent.children : roots).push(node);
            node = parent;
        }
    }

    // Visit oldest first, folding only unbroken runs of ordinary saves.
    // Reversing the result puts the newest branch above its siblings.
    const save = row => row.author === "user" && (!row.message || row.message === "Saved");
    const result = [], stack = roots.map(node => ({node, lane: 0}));
    while (stack.length) {
        let {node, lane} = stack.pop();
        const group = [node.row];
        while (node.children.length === 1 && node.row.id !== current?.id &&
                save(node.row) && save(node.children[0].row)) {
            node = node.children[0];
            group.push(node.row);
        }
        result.push({rows: group.reverse(), lane, children: node.children.length});
        node.children.forEach((child, i) => stack.push({node: child, lane: lane + i}));
    }
    return result.reverse();
}
