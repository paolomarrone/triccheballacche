import {eventChanges} from "./event-changes.js";

// All matches refer to the same snapshot. Never guess which repetition to edit.
export function editScore(source, edits) {
    if (!Array.isArray(edits) || !edits.length || edits.length > 64) throw Error("Expected 1–64 score edits.");
    const spans = edits.map(edit => {
        const {find, replace} = edit ?? {};
        if (typeof find !== "string" || !find.trim() || typeof replace !== "string" || replace.includes("\0"))
            throw Error("Invalid score edit.");
        const start = source.indexOf(find);
        if (start < 0 || source.indexOf(find, start + 1) >= 0)
            throw Error("The edit needs a unique match in this score. Ask for more surrounding lines.");
        return {start, end: start + find.length, replace};
    }).sort((a, b) => a.start - b.start);
    let result = "", cursor = 0;
    for (const {start, end, replace} of spans) {
        if (start < cursor) throw Error("Overlapping score edits.");
        result += source.slice(cursor, start) + replace;
        cursor = end;
    }
    return result + source.slice(cursor);
}

// Unique, unchanged lines make cheap anchors even in long scores.
export function changes(before, after) {
    if (before === after) return [];
    const a = before.split("\n"), b = after.split("\n");
    const anchors = new Map(), diff = [];
    for (const [i, line] of b.entries()) anchors.set(line, anchors.has(line) ? -1 : i);
    function block(prefix, lines) {
        if (lines.length) diff.push(prefix + lines.join("\n" + prefix));
    }
    let i = 0, j = 0, end = a.length, next = b.length;
    while (end && next && a[end - 1] === b[next - 1]) { --end; --next; }
    while (i < end || j < next) {
        if (i < end && j < next && a[i] === b[j]) { ++i; ++j; continue; }
        const start = i;
        while (i < end && !(anchors.get(a[i]) >= j && anchors.get(a[i]) < next)) ++i;
        const stop = i < end ? anchors.get(a[i]) : next;
        diff.push(`@@ -${start + 1} +${j + 1} @@`);
        block("- ", a.slice(start, i));
        block("+ ", b.slice(j, stop));
        j = stop;
    }
    return diff;
}

export function showChanges(text, before, after) {
    text.replaceChildren();
    for (const block of changes(before, after)) {
        const span = document.createElement("span");
        span.className = block[0] === "+" ? "add" : block[0] === "-" ? "remove" : "line";
        span.textContent = block;
        text.append(span);
    }
    if (!text.childNodes.length) text.textContent = "No changes";
}

// Chat edits and past versions share the same audition and transport rollback.
export function proposal({audition, restore, events}, finish, error, prefix = "") {
    const get = id => document.getElementById(prefix + id);
    const panel = get("proposal"), listen = get("listen"), diff = get("diff"), text = get("changes");
    const keep = get("keep"), discard = get("discard"), note = get("proposal-note"), fix = get("fix");
    let draft, state, locked = false;

    function auditioning(source) {
        return !!draft.before && state.activePath === draft.path && state.active === source;
    }

    function clear() {
        draft = undefined;
        panel.hidden = true;
        note.textContent = "";
        showDiff(false);
        text.replaceChildren();
    }
    function stale() {
        return !!draft && (state.path !== draft.path || state.source !== draft.base);
    }
    // Only inspect versions already prepared by the user. Live edits may arrive on a later grid.
    async function inspect(current, side, view) {
        current[side] = {view, data: events(view).catch(() => undefined)};
        current.report = undefined;
        const {original, preview} = current;
        if (!original || !preview) return;
        const [before, after] = await Promise.all([original.data, preview.data]);
        if (current !== draft || current.original !== original || current.preview !== preview) return;
        current.report = eventChanges(before, after, current.scope);
        status(state);
    }
    function status(current, lock = locked) {
        locked = lock;
        state = current;
        if (!draft) return false;
        const preview = auditioning(draft.source);
        const waiting = locked || !current.enabled || current.pending;
        const changed = stale();
        if (!prefix && !changed && current.enabled && !current.pending && current.view && current.activePath === draft.path) {
            const side = current.active === draft.base ? "original" : current.active === draft.source ? "preview" : null;
            if (side && draft[side]?.view !== current.view) inspect(draft, side, current.view);
        }
        listen.disabled = waiting || changed || !current.path.trim() || !(preview ? draft.base : draft.source).trim();
        const label = !preview ? "Preview" : draft.source === draft.base && !draft.before.playing ? "Stop" : "Original";
        if (listen.textContent !== label) listen.textContent = label;
        keep.disabled = waiting || changed || !!draft.failure;
        if (fix) {
            fix.hidden = !draft.failure;
            fix.disabled = waiting || changed;
        }
        if (discard) discard.disabled = waiting;
        const message = changed ? "The document changed. Discard and ask again." : !current.path.trim() ? "Enter a score path." :
            current.pending ? "Waiting for the next grid." : draft.report ||
            (draft.preview && !draft.original ? "Play Original to check event changes." : "");
        if (note.textContent !== message) note.textContent = message;
        return preview;
    }
    function showDiff(visible) {
        text.hidden = !visible;
        diff.setAttribute("aria-expanded", String(visible));
        if (visible && !text.childNodes.length) showChanges(text, draft.base, draft.source);
    }
    diff.onclick = () => showDiff(text.hidden);
    async function toggle(before = state) {
        const current = draft;
        error("");
        const preview = auditioning(draft.source);
        if (preview && draft.source === draft.base) {
            const failure = await restore(draft.before);
            if (failure) error(failure.message);
            else draft.before = undefined;
            status(state);
            return;
        }
        // Capture the transport once, even when comparing the two versions repeatedly.
        const first = !draft.before;
        draft.before ??= before;
        const failure = await audition(preview ? draft.base : draft.source, draft.before);
        if (current !== draft) return;
        if (!prefix && !preview) draft.failure = failure?.message;
        if (failure) {
            if (first) draft.before = undefined;
            error(failure.message);
        }
        status(state);
        return failure;
    }
    listen.onclick = () => toggle();
    async function accept() {
        if (!draft || keep.disabled) return;
        try {
            const {source, apply} = draft;
            const row = await apply();
            clear();
            finish?.("Kept", {...row, source});
        } catch (cause) { error(cause.message); }
    }
    keep.onclick = accept;
    async function dismiss(replacing = false) {
        if (!draft) return true;
        if ((draft.before && state.pending) || auditioning(draft.source) || auditioning(draft.base)) {
            const failure = await restore(draft.before);
            if (failure) { error(failure.message); return false; }
        }
        clear();
        if (!replacing) finish?.("Discarded");
        return true;
    }
    if (discard) discard.onclick = () => dismiss();
    return {
        get pending() { return !!draft; },
        get source() { return draft?.source; },
        get failure() { return draft?.failure; },
        get report() { return draft?.report; },
        get stale() { return stale(); },
        get comparing() { return !text.hidden; },
        show({path, source}, next, apply, compare = false, scope) {
            draft = {path, base: source, source: next, apply, scope};
            panel.hidden = false;
            showDiff(compare);
            status(state);
        },
        clear, status, dismiss, accept, toggle
    };
}
