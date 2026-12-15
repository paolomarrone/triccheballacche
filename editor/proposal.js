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
export function proposal({audition, restore}, finish, error, prefix = "") {
    const get = id => document.getElementById(prefix + id);
    const panel = get("proposal"), listen = get("listen"), diff = get("diff"), text = get("changes");
    const keep = get("keep"), discard = get("discard"), note = get("proposal-note");
    let draft, state;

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
    function status(current, locked = false) {
        state = current;
        if (!draft) return false;
        const preview = auditioning(draft.source);
        const waiting = locked || !current.enabled || current.pending;
        const changed = stale();
        listen.disabled = waiting || changed || !current.path.trim() || !(preview ? draft.base : draft.source).trim();
        const label = !preview ? "Preview" : draft.source === draft.base && !draft.before.playing ? "Stop" : "Original";
        if (listen.textContent !== label) listen.textContent = label;
        keep.disabled = waiting || changed;
        if (discard) discard.disabled = waiting;
        const message = changed ? "The document changed. Discard and ask again." : !current.path.trim() ? "Enter a score path." :
            current.pending ? "Waiting for the next grid." : "";
        if (note.textContent !== message) note.textContent = message;
        return preview;
    }
    function showDiff(visible) {
        text.hidden = !visible;
        diff.setAttribute("aria-expanded", String(visible));
        if (visible && !text.childNodes.length) showChanges(text, draft.base, draft.source);
    }
    diff.onclick = () => showDiff(text.hidden);
    listen.onclick = async () => {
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
        draft.before ??= state;
        const failure = await audition(preview ? draft.base : draft.source, draft.before);
        if (failure) {
            if (first) draft.before = undefined;
            error(failure.message);
        }
    };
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
        get stale() { return stale(); },
        get comparing() { return !text.hidden; },
        show({path, source}, next, apply, compare = false) {
            draft = {path, base: source, source: next, apply};
            panel.hidden = false;
            showDiff(compare);
            status(state);
        },
        clear, status, dismiss, accept
    };
}
