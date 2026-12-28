import {proposal} from "./proposal.js";
import {versionTree, hash} from "./versions.js";

export function history(editor) {
    const get = id => document.getElementById(id);
    const dialog = get("history"), list = get("version-list"), close = get("history-close");
    const form = get("version-form"), name = get("version-name");
    const earlier = get("version-import");
    const date = new Intl.DateTimeFormat(undefined, {dateStyle: "medium", timeStyle: "medium"});
    const draft = proposal(editor, null, error, "version-");
    const label = document.createElement("strong");
    label.textContent = "Current";
    let state, versions, loading, initial, importEarlier;

    function error(message) {
        get("history-error").textContent = message;
        get("history-error").hidden = !message;
    }
    function status(current) {
        state = current;
        if (!dialog.open) return false;
        list.inert = !state.enabled || state.pending;
        form.inert = list.inert || !!loading;
        earlier.disabled = form.inert;
        get("version-proposal").inert = !!loading;
        close.disabled = !!loading || !state.enabled;
        return draft.status(state);
    }
    function run(task) {
        if (loading) return;
        error("");
        loading = Promise.resolve().then(task).catch(cause => error(cause.message)).finally(() => {
            loading = undefined;
            status(state);
        });
        status(state);
    }

    function mark(button) {
        list.querySelector("[aria-current]")?.removeAttribute("aria-current");
        button.setAttribute("aria-current", "true");
        button.querySelector("small").append(label);
    }

    async function select(button, row) {
        const compare = draft.comparing;
        const source = await versions.read(row);
        if (!await draft.dismiss()) return;
        list.querySelector("[aria-pressed=true]")?.setAttribute("aria-pressed", "false");
        button.setAttribute("aria-pressed", "true");
        draft.show(state, source, () => {
            versions.checkout(row);
            if (source !== state.source) editor.load(source);
            mark(button);
            button.setAttribute("aria-pressed", "false");
            form.hidden = true;
            button.focus({preventScroll: true});
            button.scrollIntoView({block: "nearest"});
        }, compare);
    }

    function entry(row, lane, children = 1) {
        const button = document.createElement("button"), meta = document.createElement("small");
        const author = row.author === "ai" ? "AI" : row.author === "file" ? "File" : "You";
        meta.textContent = row.time ? author + " · " + date.format(row.time) : author;
        const stem = document.createElement("span");
        stem.className = "stem";
        if (!children) stem.classList.add("tip");
        if (!row.parents.length) stem.classList.add("root");
        for (let i = 1; i < children; ++i) {
            const branch = document.createElement("i");
            branch.style.setProperty("--branch", i);
            stem.append(branch);
        }
        button.style.setProperty("--lane", lane);
        button.style.setProperty("--width", lane + Math.max(0, children - 1));
        button.append(stem, row.message || "Saved", meta);
        button.title = row.id.slice(0, 10);
        button.dataset.author = row.author;
        if (row.id === versions.current?.id) mark(button);
        button.setAttribute("aria-pressed", "false");
        const selected = () => button.getAttribute("aria-pressed") === "true";
        button.onclick = () => { if (!selected()) run(() => select(button, row)); };
        button.ondblclick = async () => {
            // The first click may still be reading the score.
            await loading;
            if (selected()) draft.accept();
        };
        return button;
    }

    async function render() {
        const rows = await versions.list();
        list.replaceChildren();
        form.hidden = versions.current?.content === await hash(state.source);
        if (!rows.length) list.textContent = "No saved versions.";
        const tree = versionTree(rows, versions.current);
        list.style.setProperty("--lanes", tree.reduce((max, group) => Math.max(max, group.lane), 1));
        for (const {rows: [first, ...older], lane, children} of tree) {
            list.append(entry(first, lane, children));
            if (!older.length) continue;
            const fold = document.createElement("details"), summary = document.createElement("summary");
            summary.style.setProperty("--lane", lane);
            summary.textContent = older.length === 1 ? "1 earlier save" : older.length + " earlier saves";
            fold.append(summary);
            fold.ontoggle = () => {
                if (!fold.isConnected) return;
                if (fold.open && fold.childElementCount === 1) fold.append(...older.map(row => entry(row, lane)));
                const active = fold.querySelector("[aria-current] small");
                if (active) (fold.open ? active : summary).append(label);
            };
            list.append(fold);
        }
        list.querySelector("[aria-current]")?.scrollIntoView({block: "nearest"});
        importEarlier = await versions.shared(rows);
        earlier.hidden = !importEarlier;
    }

    function hide() {
        dialog.close();
        if (state.source !== initial) editor.checkpoint();
        initial = undefined;
        versions = undefined;
        earlier.hidden = true;
        importEarlier = undefined;
        label.remove();
        list.replaceChildren();
        name.value = "";
    }

    earlier.onclick = () => run(async () => {
        if (!confirm("Import earlier versions of this file? They may include edits from other projects on this site.")) return;
        if (!await draft.dismiss()) return;
        await importEarlier();
        await render();
    });
    form.onsubmit = event => {
        event.preventDefault();
        run(async () => {
            if (!await draft.dismiss()) return;
            await versions.record(state.source, {message: name.value.trim() || "Snapshot"});
            name.value = "";
            await render();
        });
    };
    get("version-diff").addEventListener("click", () => {
        list.querySelector("[aria-pressed=true]")?.scrollIntoView({block: "nearest"});
    });
    close.onclick = () => run(async () => {
        if (!await draft.dismiss()) draft.clear();
        hide();
    });
    dialog.oncancel = event => { event.preventDefault(); close.click(); };
    dialog.onclick = event => {
        if (event.target !== dialog) return;
        const bounds = dialog.getBoundingClientRect();
        if (event.clientX < bounds.left || event.clientY < bounds.top || event.clientY > bounds.bottom) close.click();
    };
    return {
        show(document) {
            versions = document;
            form.hidden = true;
            // Browsing several versions is a single undo step.
            initial = state.source;
            editor.checkpoint();
            dialog.showModal();
            run(render);
        },
        status
    };
}
