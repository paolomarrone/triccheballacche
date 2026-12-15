// Both backends expose directory entries; paths stay meaningful for imports and saving.
export function files(request, open, upload) {
    const byId = id => document.getElementById(id);
    const dialog = byId("file-dialog"), directory = byId("file-directory"), list = byId("file-list");
    const error = byId("file-error"), input = byId("file-input");
    let current = ".", version = 0;

    async function browse(path) {
        const pending = ++version;
        error.hidden = true;
        list.inert = true;
        byId("file-upload").disabled = true;
        try {
            const result = await request("files", path);
            if (!dialog.open || pending !== version) return;
            current = directory.value = result.path;
            byId("file-upload").disabled = false;
            list.replaceChildren();
            const entries = result.files.filter(file => file.directory || file.name.endsWith(".janet"));
            entries.sort((a, b) => Number(b.directory) - Number(a.directory) || a.name.localeCompare(b.name));
            for (const file of entries) {
                const button = document.createElement("button");
                button.textContent = file.name + (file.directory ? "/" : "");
                button.dataset.name = file.name;
                button.onclick = () => {
                    const path = `${current.replace(/\/$/, "")}/${file.name}`;
                    if (file.directory) browse(path);
                    else { dialog.close(); open(path); }
                };
                list.append(button);
            }
            if (!entries.length) {
                const empty = document.createElement("p");
                empty.textContent = "No Janet files or folders.";
                list.append(empty);
            }
        } catch (cause) {
            if (pending !== version) return;
            error.textContent = cause.message;
            error.hidden = false;
        } finally {
            if (pending === version) list.inert = false;
        }
    }

    byId("file-location").onsubmit = event => { event.preventDefault(); browse(directory.value); };
    byId("file-up").onclick = () => browse(current + "/..");
    byId("file-upload").onclick = () => input.click();
    input.onchange = () => {
        const file = input.files[0];
        input.value = "";
        if (file) { dialog.close(); upload(file, current); }
    };
    dialog.onclose = () => { ++version; };

    return (path, local) => {
        byId("file-local").hidden = !local;
        dialog.showModal();
        browse(path.slice(0, path.lastIndexOf("/") + 1) || ".");
    };
}

export function download(name, text, type) {
    const url = URL.createObjectURL(new Blob([text], {type}));
    const link = document.createElement("a");
    link.href = url; link.download = name; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function destination(name, title, action = "Save") {
    return new Promise(resolve => {
        const dialog = document.createElement("dialog"), form = document.createElement("form");
        const label = document.createElement("label"), path = document.createElement("input");
        const save = document.createElement("button"), cancel = document.createElement("button");
        dialog.className = "destination";
        form.method = "dialog";
        label.textContent = title;
        path.value = name; path.required = true; path.spellcheck = false;
        save.textContent = action; save.value = "save";
        cancel.textContent = "Cancel"; cancel.type = "button"; cancel.onclick = () => dialog.close();
        label.append(path); form.append(label, cancel, save); dialog.append(form); document.body.append(dialog);
        dialog.onclose = () => { resolve(dialog.returnValue === "save" ? path.value : null); dialog.remove(); };
        dialog.showModal(); path.focus(); path.select();
    });
}
