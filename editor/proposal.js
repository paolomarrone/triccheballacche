// Display just the changed runs. Unique, unchanged lines make cheap anchors even in long scores.
function changes(before, after) {
    const a = before.split("\n"), b = after.split("\n");
    const anchors = new Map(), diff = document.createDocumentFragment();
    for (const [i, line] of b.entries()) anchors.set(line, anchors.has(line) ? -1 : i);
    function block(kind, prefix, lines) {
        if (!lines.length) return;
        const span = document.createElement("span");
        span.className = kind;
        span.textContent = prefix + lines.join("\n" + prefix);
        diff.append(span);
    }
    let i = 0, j = 0, end = a.length, next = b.length;
    while (end && next && a[end - 1] === b[next - 1]) { --end; --next; }
    while (i < end || j < next) {
        if (i < end && j < next && a[i] === b[j]) { ++i; ++j; continue; }
        const start = i;
        while (i < end && !(anchors.get(a[i]) >= j && anchors.get(a[i]) < next)) ++i;
        const stop = i < end ? anchors.get(a[i]) : next;
        block("line", "", [`@@ -${start + 1} +${j + 1} @@`]);
        block("remove", "- ", a.slice(start, i));
        block("add", "+ ", b.slice(j, stop));
        j = stop;
    }
    return diff;
}

// Audition uses the transport. Only Keep writes to the editor.
export function proposal({audition, restore, replace}, finish, error) {
    const get = id => document.getElementById(id);
    const panel = get("proposal"), listen = get("listen"), diff = get("diff"), text = get("changes");
    let draft, state;

    function auditioning(source) {
        return !!draft.before && state.activePath === draft.path && state.active === source;
    }

    function clear() {
        draft = undefined;
        panel.hidden = text.hidden = true;
        diff.setAttribute("aria-expanded", "false");
        text.replaceChildren();
    }
    function status(current) {
        state = current;
        if (!draft) return false;
        const stale = current.path !== draft.path || current.source !== draft.base;
        const preview = auditioning(draft.source);
        const waiting = !current.enabled || current.pending;
        listen.disabled = waiting || stale || !current.path.trim() || (preview && !draft.base.trim());
        const label = preview ? "Original" : "Listen";
        if (listen.textContent !== label) listen.textContent = label;
        get("keep").disabled = waiting || stale;
        get("discard").disabled = waiting;
        const note = stale ? "The document changed. Discard and ask again." : !current.path.trim() ? "Enter a score path." :
            current.pending ? "Waiting for the next grid." : "Listen runs Janet code. Review changes first.";
        if (get("proposal-note").textContent !== note) get("proposal-note").textContent = note;
        return preview;
    }
    diff.onclick = () => {
        if (!text.childNodes.length) text.append(changes(draft.base, draft.source));
        text.hidden = !text.hidden;
        diff.setAttribute("aria-expanded", String(!text.hidden));
    };
    listen.onclick = async () => {
        error("");
        const preview = auditioning(draft.source);
        // Capture the transport once, even when comparing the two versions repeatedly.
        const first = !draft.before;
        draft.before ??= state;
        const failure = await audition(preview ? draft.base : draft.source, draft.before);
        if (failure) {
            if (first) draft.before = undefined;
            error(failure.message);
        }
    };
    get("keep").onclick = () => {
        const {source} = draft;
        clear();
        replace(source);
        finish("Kept");
    };
    get("discard").onclick = async () => {
        if (auditioning(draft.source) || auditioning(draft.base)) {
            const failure = await restore(draft.before);
            if (failure) { error(failure.message); return; }
        }
        clear();
        finish("Discarded");
    };
    return {
        get pending() { return !!draft; },
        show({path, source}, next) {
            draft = {path, base: source, source: next};
            panel.hidden = false;
            status(state);
        },
        clear, status
    };
}
