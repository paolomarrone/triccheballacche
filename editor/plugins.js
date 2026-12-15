import {create as generic} from "./parameter-ui.js";
import {pluginControls} from "./plugin-controls.js";
import {readPreset, writePreset, presetLimit} from "./preset.js";
import {trackNodes} from "./graph.js";
import {fit, floating} from "./plugin-layout.js";
import {dictionary, hasChanges, manualInputs, parameterKey, soundParameters} from "./sound.js";
import {pluginTarget} from "./reference.js";

// Views belong to the prepared project and survive transport stop/restart.
export function plugins(request, adapter, fail, showPanel, showSound) {
    const list = document.getElementById("plugin-list");
    const entries = new Map();
    let score, availableProject = false, busy = false, visible = false, track = 0, node;
    let chain = [];
    let available = new Set(), native = new Set();
    const controlRevision = (view = score) => view.controlRevision ?? view.revision;

    function unmount(entry) {
        const old = entry.token;
        if (!old) return;
        entry.token = undefined; // Ignore callbacks from free() and factories that finish after disposal.
        old.controls.close();
        old.fit?.();
        try { old.ui?.free(); }
        catch (error) { fail(error); }
        entry.body.replaceChildren();
        if (availableProject) request("watch", old.revision, entry.id, "off").catch(() => {});
    }

    function dispose() {
        for (const entry of entries.values()) {
            unmount(entry);
            entry.floating?.remove(); entry.floating = undefined;
            entry.details.append(entry.body);
            buttons(entry);
        }
    }

    function shown(entry) {
        return entry.floating || (visible && chain.includes(entry.id) && entry.details.open);
    }

    function sync(entry) {
        if (!shown(entry)) unmount(entry);
        else if (!entry.token) mount(entry).catch(fail);
    }

    function show(value) {
        visible = value; showPanel(visible);
        for (const entry of entries.values()) sync(entry);
    }

    function failed(entry, token, error) {
        if (entry.token !== token) return;
        unmount(entry);
        fail(error);
    }

    function buttons(entry) {
        for (const button of entry.details.querySelectorAll("summary button")) button.disabled = !availableProject || busy || entry.pending;
        if (entry.window) {
            const open = !!entry.floating || native.has(entry.id);
            const original = available.has(entry.id) && !score.nodes[entry.id].product.ui?.web;
            entry.window.setAttribute("aria-pressed", open);
            // Replacing the label during a press cancels the click in WebKit.
            const icon = open ? "↙" : "↗";
            if (entry.window.textContent !== icon) entry.window.textContent = icon;
            entry.window.title = original ? (open ? "Close native UI" : "Open native UI") : (open ? "Attach plugin" : "Detach plugin");
        }
        entry.parameters?.setAttribute("aria-pressed", entry.generic);
        if (entry.parameters) entry.parameters.title = entry.generic ? "Show plugin UI" : "Show parameters";
    }

    function dock(entry) {
        entry.floating.remove(); entry.floating = undefined;
        entry.details.append(entry.body);
        entry.details.open = true;
        if (!chain.includes(entry.id)) {
            unmount(entry); entry.details.remove(); entries.delete(entry.id);
        } else { buttons(entry); sync(entry); }
    }

    async function windowView(entry) {
        if (!availableProject || busy || entry.pending) return;
        if (entry.floating) { dock(entry); return; }
        if (score.nodes[entry.id].product.ui?.web || !available.has(entry.id)) {
            entry.floating = floating(score.nodes[entry.id].name, entry.body, () => dock(entry));
            entry.floating.element.dataset.node = entry.id;
            entry.details.open = false;
            buttons(entry); sync(entry);
            return;
        }
        entry.pending = true;
        const opening = !native.has(entry.id), revision = controlRevision();
        entry.details.open = false;
        unmount(entry);
        buttons(entry);
        try {
            await request("watch", revision, entry.id, opening ? "native" : "off");
            if (controlRevision() === revision) opening ? native.add(entry.id) : native.delete(entry.id);
        } catch (error) { fail(error); }
        finally { entry.pending = false; buttons(entry); }
    }

    async function preset(entry, file) {
        if (!availableProject || busy || entry.pending) return;
        const revision = controlRevision(), product = score.nodes[entry.id].product;
        entry.pending = true; buttons(entry); entry.body.inert = true;
        let detached = false;
        try {
            fail(null);
            // Drain accepted gestures before capture or replacement.
            await entry.token?.controls.flush();
            let data;
            if (file) {
                if (file.size > presetLimit * 2 + 4096) throw Error("Preset file too large");
                data = readPreset(product, await file.text());
            }
            if (controlRevision() !== revision || entries.get(entry.id) !== entry)
                throw Error("Stale plugin view");
            if (file) { unmount(entry); detached = true; }
            const result = await request(file ? "state-load" : "state-save", revision, entry.id, ...(file ? [data] : []));
            if (!file) {
                const name = (product.bundleName || product.name || "plugin").replace(/[^a-zA-Z0-9._-]/g, "_") + ".tbpreset.json";
                await adapter.exportPreset(request, name, writePreset(product, result.data));
            }
        } catch (error) { fail(error); }
        finally {
            entry.pending = false; entry.body.inert = false; buttons(entry);
            if (detached) await mount(entry);
        }
    }

    async function sounds(ids) {
        const view = score;
        await Promise.all(ids.map(id => entries.get(id)?.token?.controls.flush()));
        const result = await request("controls", controlRevision(view), ids, "inputs");
        if (view !== score) throw Error("The score changed.");
        return result.controls.map(({values, error}, i) => {
            if (error) throw Error(error);
            return soundParameters(view.nodes[ids[i]], values);
        });
    }

    async function capture(entry) {
        if (entry.pending || busy || !availableProject) return;
        entry.pending = true; buttons(entry);
        try {
            const [sound] = await sounds([entry.id]);
            const {token, id} = entry;
            const revert = token?.watching && (() => {
                if (entry.token !== token) return;
                const node = score.nodes[id];
                for (const i of entry.inputs)
                    if (sound.changes.has(parameterKey(node.product.parameters[i], i)))
                        token.controls.callbacks.set_parameter(i, node.initial[i]);
            });
            showSound(id, sound, revert);
        } catch (error) { fail(error); }
        finally { entry.pending = false; buttons(entry); }
    }

    function render() {
        showPanel(visible);
        if (!score) return;
        for (const [id, entry] of entries) if (!chain.includes(id)) {
            entry.details.remove();
            if (!entry.floating) { unmount(entry); entries.delete(id); }
        }
        for (const id of chain) {
            if (entries.has(id)) continue;
            const details = document.createElement("details"), summary = document.createElement("summary");
            const name = document.createElement("span"), body = document.createElement("div");
            const entry = {id, details, body, generic: false};
            entries.set(id, entry);
            details.className = "plugin"; details.dataset.node = id;
            name.className = "plugin-name"; name.textContent = name.title = score.nodes[id].name;
            body.className = "plugin-body";
            summary.onclick = event => { if (entry.pending || busy) event.preventDefault(); };
            summary.append(name); details.append(summary, body);
            if (!score.nodes[id].product) {
                body.textContent = `Inputs: ${score.nodes[id].inputs.map(input => score.nodes[input].label || score.nodes[input].name).join(", ") || "none"}`;
                continue;
            }
            const button = (text, title, action) => {
                const control = document.createElement("button");
                control.textContent = text; control.title = title; control.setAttribute("aria-label", title);
                control.onclick = event => { event.preventDefault(); event.stopPropagation(); action(); };
                summary.append(control);
                return control;
            };
            if (score.nodes[id].product.ui?.web) entry.parameters = button("≡", "Toggle parameter controls", () => {
                entry.generic = !entry.generic;
                unmount(entry); entry.details.open = !entry.floating;
                mount(entry).catch(fail); buttons(entry);
            });
            const input = document.createElement("input");
            input.type = "file"; input.accept = ".tbpreset.json,.json"; input.hidden = true;
            input.onchange = () => { const file = input.files[0]; input.value = ""; if (file) preset(entry, file).catch(fail); };
            details.append(input);
            entry.inputs = manualInputs(score.nodes[id]);
            if (score.nodes[id].product.parameters.some(p => p.direction === "input"))
                entry.sound = button("{}", "Janet sound", () => capture(entry));
            button("↓", "Import preset", () => input.click()).title = "Import preset · pauses playback";
            button("↑", "Export preset", () => preset(entry).catch(fail)).title = "Export preset · pauses playback";
            entry.window = button("↗", "Toggle plugin window", () => windowView(entry));
            details.ontoggle = () => {
                if (entry.floating && details.open) {
                    details.open = false; entry.floating.focus();
                }
                sync(entry);
            };
            buttons(entry);
        }
        chain.forEach((id, index) => {
            const entry = entries.get(id);
            if (list.children[index] !== entry.details) list.insertBefore(entry.details, list.children[index] || null);
            entry.details.open = !entry.floating && id === (node ?? chain[0]) && (node !== undefined || !native.has(id));
            sync(entry);
        });
    }

    function trackChain(index) {
        const track = score.tracks[index];
        return track ? trackNodes(score, track).filter(id => id !== track[1]) : [];
    }

    async function mount(entry) {
        if (entries.get(entry.id) !== entry || !score.nodes[entry.id].product || !availableProject || busy || !shown(entry) || entry.pending) return;
        unmount(entry);
        const id = entry.id, node = score.nodes[id];
        const token = entry.token = {revision: controlRevision()};
        token.controls = pluginControls(node.product, (op, ...args) => request(op, token.revision, id, ...args),
            error => failed(entry, token, error));
        try {
            if (native.has(id)) {
                await request("watch", token.revision, id, "off");
                if (entry.token !== token) return;
                native.delete(id); buttons(entry);
            }
            const host = token.host = document.createElement("div"), shadow = host.attachShadow({mode: "open"});
            // Keep layout available to UI factories without exposing their default values.
            host.style.visibility = "hidden"; host.inert = true;
            const style = document.createElement("style");
            style.textContent = `:host { display: block; font: inherit; -webkit-user-select: none; user-select: none; }
                input, textarea, [contenteditable=true] { -webkit-user-select: text; user-select: text; }
                button, input, select { font: inherit; }`;
            const surface = document.createElement("div"), element = document.createElement("div");
            surface.append(element); shadow.append(style, surface);
            entry.body.append(host);
            const custom = !entry.generic && node.product.ui?.web;
            const create = custom ?
                (await import(adapter.uiUrl(node, token.revision, id))).create : generic;
            if (entry.token !== token) return;
            const ui = await create(element, token.controls.callbacks);
            if (!ui || typeof ui.free !== "function") throw Error("Perone UI must return free()");
            if (entry.token !== token) { ui.free(); return; }
            token.ui = ui;
            if (custom) token.fit = fit(host, surface);
            // No DSP stream until the factory is ready to receive it. Creation-time gestures stay queued.
            await request("watch", token.revision, id, "web");
            if (entry.token !== token) return;
            token.controls.attach(ui);
            token.watching = true;
            // Reveal only after current values, including host overrides, have arrived.
            await pollEntries([entry]);
        } catch (error) { failed(entry, token, error); }
    }

    async function pollEntries(views) {
        const active = views.filter(entry => entry.token?.watching).map(entry => ({entry, token: entry.token}));
        let pending;
        // Capture every UI's edit sequence before awaiting the shared snapshot.
        await Promise.all(active.map(async ({entry, token}, i) => {
            const ready = await token.controls.poll(async () => {
                pending ||= request("controls", token.revision, active.map(view => view.entry.id));
                return (await pending).controls[i];
            });
            if (!ready || entry.token !== token) return;
            if (entry.sound) {
                const changed = hasChanges(score.nodes[entry.id], entry.inputs, token.controls.values);
                if (entry.sound.hasAttribute("data-changed") !== changed) {
                    entry.sound.toggleAttribute("data-changed", changed);
                    entry.sound.title = changed ? "Temporary changes · Apply or revert" : "Janet sound";
                }
            }
            if (token.host.inert) {
                token.host.style.visibility = ""; token.host.inert = false;
            }
        }));
    }

    return {
        flush() {
            return Promise.all([...entries.values()].map(entry => entry.token?.controls.flush()));
        },
        async changes(path, selected) {
            const pinned = new Set(selected?.map(sound => sound.node));
            const ids = score.nodes.flatMap((node, id) => node.product && !pinned.has(id) ? [id] : []);
            if (!ids.length) return;
            const snapshots = await sounds(ids), edits = [];
            let budget = 4000;
            for (const [i, id] of ids.entries()) {
                const {changes} = snapshots[i];
                if (!changes.size) continue;
                const item = {...pluginTarget(score, id, path), parameters: dictionary(changes)};
                const size = JSON.stringify(item).length;
                if (size > budget) continue;
                budget -= size;
                edits.push(item);
            }
            return edits.length ? edits : undefined;
        },
        score(next, nativeAvailable = []) {
            dispose(); entries.clear(); list.replaceChildren();
            score = next;
            node = undefined;
            available = new Set(nativeAvailable); native.clear();
            track = Math.max(0, Math.min(track, next.tracks.length - 1));
            chain = trackChain(track);
            render();
        },
        revise(next) {
            score = next;
            for (const entry of entries.values())
                if (entry.sound) entry.inputs = manualInputs(score.nodes[entry.id]);
        },
        track(index) {
            if (index === track && node === undefined) show(true);
            else { track = index; node = undefined; chain = trackChain(index); visible = true; render(); }
        },
        node(id, path) {
            if (!score?.nodes[id]) return;
            node = id; chain = path;
            render();
            show(true);
            entries.get(id).details.scrollIntoView({block: "nearest", inline: "nearest"});
            entries.get(id).floating?.focus();
        },
        show,
        windows(ids) {
            native = new Set(ids);
            for (const entry of entries.values()) buttons(entry);
        },
        status(value, pending) {
            if (availableProject === value && busy === pending) return;
            const resumed = busy && !pending;
            availableProject = value; busy = pending;
            if (!availableProject) { dispose(); native.clear(); }
            for (const entry of entries.values()) {
                buttons(entry);
                if (availableProject && resumed && !entry.token) mount(entry).catch(fail);
            }
        },
        dispose,
        poll() { return pollEntries([...entries.values()]); }
    };
}
