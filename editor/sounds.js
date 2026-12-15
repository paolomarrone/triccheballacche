import {dictionary, pluginCall, pluginReference} from "./sound.js";

function instruments({plugins, sounds, phrases}) {
    const presets = [], defaults = [];
    for (const plugin of plugins) {
        if (plugin.error || plugin.kind !== "Instrument") continue;
        const {id, format, name, path} = plugin;
        const duplicate = plugins.some(p => p !== plugin && p.id === id && p.format === format && !p.error);
        const ref = pluginReference(plugin, duplicate ? path : undefined);
        const notes = plugin.midi && (phrases[id] || [48, 55, 60, 63, 67, 60]);
        defaults.push({plugin, name, label: format.toUpperCase(), args: ref, notes});
        for (const sound of sounds) {
            if (sound.format !== format || sound.id !== id) continue;
            const params = Object.entries(sound.params).map(([key, value]) => [":" + key, value]);
            presets.push({plugin, name: sound.name, label: name, args: ref + " " + dictionary(params),
                notes: phrases[sound.name] || notes, preset: true});
        }
    }
    return presets.concat(defaults);
}

// The preview and the new document play the same self-contained Janet score.
function exampleScore({args, notes}) {
    const lines = ["(def voice (daw/plugin :voice " + args + "))", "(daw/output (daw/track voice))", ""];
    if (notes) notes.forEach((pitch, i) => lines.push(`(daw/note voice ${i / 4} 0.22 ${pitch} ${i % 2 ? 80 : 100})`));
    lines.push("(daw/end 3)", "");
    return lines.join("\n");
}

export function browseSounds(library, {source, path, nodes, selection, preview, apply, create}) {
    const get = id => document.getElementById("sounds-" + id);
    const dialog = get("dialog"), list = get("list"), search = get("search"), filter = get("filter");
    const use = get("use"), target = get("target"), error = get("error");
    const items = instruments(library), player = new Audio();
    let selected, active, cached;

    function stop() {
        if (!active) return;
        const {button} = active;
        button.querySelector("use").setAttribute("href", "#icon-play");
        button.setAttribute("aria-label", "Preview " + button.title);
        active = undefined;
        player.pause();
        player.removeAttribute("src");
        player.load();
    }

    async function play(item, button) {
        const previous = active?.button;
        stop();
        if (previous === button) return;
        error.hidden = true;
        const playback = active = {button};
        button.querySelector("use").setAttribute("href", "#icon-stop");
        button.setAttribute("aria-label", "Stop preview");
        try {
            // Keep one clip and skip intermediate selections while the DSP is busy.
            if (cached && cached.item !== item) await cached.wav.catch(() => {});
            if (active !== playback) return;
            if (cached?.item !== item) cached = {item, wav: preview(exampleScore(item), item.plugin.binary)};
            const wav = await cached.wav;
            if (active !== playback) return;
            player.src = "data:audio/wav;base64," + wav;
            await player.play();
        } catch (cause) {
            if (cached?.item === item) cached = undefined;
            if (active !== playback) return;
            stop();
            error.textContent = cause.message;
            error.hidden = false;
        }
    }
    player.onended = stop;
    document.addEventListener("visibilitychange", stop);

    function show() {
        stop();
        list.replaceChildren();
        list.scrollTop = 0;
        selected = undefined;
        error.hidden = true;
        const query = search.value.trim().toLowerCase().split(/\s+/);
        for (const item of items) {
            if (filter.value && (filter.value === "Presets") !== !!item.preset) continue;
            const text = [item.name, item.label, item.plugin.id, item.plugin.format].join(" ").toLowerCase();
            if (!query.every(word => text.includes(word))) continue;
            const row = document.createElement("div"), name = document.createElement("button");
            const title = document.createElement("span"), detail = document.createElement("small");
            const button = document.getElementById("replay-button").content.firstElementChild.cloneNode(true);
            title.textContent = button.title = item.name;
            detail.textContent = item.label;
            button.setAttribute("aria-label", "Preview " + item.name);
            name.title = item.plugin.path;
            name.append(title, detail);
            function select() {
                list.querySelector("[aria-pressed=true]")?.setAttribute("aria-pressed", "false");
                name.setAttribute("aria-pressed", "true");
                selected = item;
            }
            button.onclick = () => { select(); play(item, button); };
            name.onclick = () => { if (selected !== item) stop(); select(); };
            row.append(button, name);
            list.append(row);
            if (!selected) select();
        }
        use.disabled = !selected;
        if (!selected) {
            const empty = document.createElement("p");
            empty.textContent = items.length ? "No matches" : "No instruments available";
            list.append(empty);
        }
    }

    const [start, end] = selection, destinations = [];
    function add(label, action, insert) {
        target.add(new Option(label, String(destinations.length)));
        destinations.push({action, insert});
    }
    target.replaceChildren();
    add("New score", "Create", item => create(exampleScore(item)));
    if (source.trim()) {
        for (const node of nodes) {
            if (!node.product || !node.channels || node.inputs.length || node.automation.length) continue;
            const call = pluginCall(source, path, nodes, node);
            if (call?.args === undefined) continue;
            const name = node.key ? ":" + node.key : node.name;
            add(name, "Replace", item => apply(source.slice(0, call.args) + item.args + source.slice(call.stop)));
            if (start >= call.start && start <= call.stop) target.selectedIndex = destinations.length - 1;
        }
        add(start === end ? "At cursor" : "Selection", "Insert", item =>
            apply(source.slice(0, start) + "(daw/plugin " + item.args + ")" + source.slice(end)));
    }
    target.onchange = () => { use.textContent = destinations[target.selectedIndex].action; };
    target.onchange();
    use.onclick = () => {
        dialog.close();
        destinations[target.selectedIndex].insert(selected);
    };
    search.value = filter.value = "";
    search.oninput = filter.onchange = show;
    dialog.onclose = () => {
        document.removeEventListener("visibilitychange", stop);
        stop();
        search.oninput = filter.onchange = use.onclick = target.onchange = dialog.onclose = null;
        list.replaceChildren();
    };
    show();
    dialog.showModal();
}
