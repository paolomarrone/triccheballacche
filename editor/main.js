import {timeline} from "./timeline.js";
import {plugins} from "./plugins.js";
import {settings} from "./settings.js";
import {files} from "./files.js";
import {codeEditor} from "./code.js";
import {workspace} from "./workspace.js";
import {chat} from "./chat.js";
import {audioOutputs, pluginTarget, scoreExcerpt} from "./reference.js";
import {versions} from "./versions.js";
import {history} from "./history.js";
import {dictionary, soundDialog} from "./sound.js";
import {replayStatus, reviewRecording} from "./record.js";

const byId = id => document.getElementById(id);
const path = byId("path"), views = byId("views"), errors = byId("errors");
const code = codeEditor(byId("code"), {change: edit, select: cursor, keydown: shortcut});
let backend, controls, ready = false, busy = false, playing = false, prepared = false, saved = "", savedPath = "", queue = Promise.resolve();
let live = false, audio = false, monitorOnly = false, edited = false, pending, loop;
let scoreView, frames = [], partial = false, tracedSource, tracedPath, seconds = 0;
let snapshots;
let recording, recordWaiting = false;
const layout = workspace(() => controls?.show(false));

function tracking(source = code.value, file = path.value) {
    return scoreView?.revision && source === tracedSource && file === tracedPath;
}

function needsEvaluation() {
    return !prepared || code.value !== (pending?.source ?? tracedSource) || path.value !== (pending?.path ?? tracedPath);
}

function edit() {
    edited = true;
    update();
}

function transportAction() {
    if (recording) return "stop";
    if (!playing && !(monitorOnly && audio)) return "play";
    if (edited && !pending && needsEvaluation()) return "prepare";
    return "stop";
}

function dirty() {
    return code.value !== saved;
}

function unsaved() {
    return dirty() || recording || (byId("take-dialog").open && !byId("take-code").hidden);
}

function text(id, value) {
    const node = byId(id);
    if (node.textContent !== value) node.textContent = value;
}

function cursor() {
    text("position", code.position());
}

function update() {
    const enabled = ready && !busy && !recording;
    preferences.status(enabled, {audio, prepared});
    const tracked = tracking();
    const state = {
        path: path.value, source: code.value, active: prepared ? tracedSource : undefined, activePath: tracedPath,
        enabled, pending: !!pending, playing, live,
        canCapture: prepared && !pending && !monitorOnly && scoreView?.output >= 0,
        loop: loop?.enabled ? loop : undefined
    };
    const chatPreview = assistant.status(state), historyPreview = past.status(state);
    const preview = chatPreview || historyPreview;
    byId("show-history").disabled = !state.enabled || state.pending || assistant.pending || !currentDocument();
    controls?.status(prepared, busy);
    projection.status({prepared, busy: busy || !!recording, loop, monitorOnly, queued: !!pending});
    for (const id of ["open", "save", "show-chat"]) byId(id).disabled = !enabled;
    byId("play").disabled = byId("views").disabled = !ready || busy;
    const record = byId("record");
    record.disabled = !ready || busy || !!pending || assistant.pending || (!recording && playing && !tracked);
    record.setAttribute("aria-pressed", !!recording);
    record.title = recording ? "Finish recording" : "Record MIDI and automation";
    record.setAttribute("aria-label", record.title);
    const play = byId("play"), op = transportAction();
    let label = "Play";
    if (op === "stop") label = monitorOnly && !recording ? "Stop monitoring" : "Stop";
    if (op === "prepare") label = monitorOnly ? "Update graph" : live && path.value === tracedPath ? "Update live score" : "Restart with changes";
    play.setAttribute("aria-label", label);
    play.title = label + " · Ctrl+Space" + (op !== "play" ? " · Esc to stop" : "");
    text("play", op === "play" ? "▶" : op === "prepare" ? "↻" : "■");
    byId("rewind").disabled = byId("time").disabled = !enabled || !prepared;
    path.disabled = !enabled;
    code.readOnly(!enabled);
    text("modified", dirty() ? "●" : "");
    text("state", !ready ? "Connecting…" : busy ? "Please wait…" : recording ? (recordWaiting ? "Waiting for A" : "Recording") :
        !audio ? "Audio off" : !playing ? (monitorOnly ? "Monitoring" : "Ready") :
        pending ? "Playing · revision queued" : preview ? "Playing · preview" :
        tracked ? `Playing${partial ? " · partial origins" : ""}` : "Playing · tracking paused");
    cursor();
    document.title = `${dirty() ? "* " : ""}${savedPath ? savedPath + " · " : ""}triccheballacche`;
    code.mark(playing && tracked ? frames.filter(frame => frame[0] === tracedPath).map(frame => frame[1]) : []);
}

function showError(error) {
    errors.textContent = error?.message || String(error || "");
    errors.hidden = !errors.textContent;
}

function showScore({score, listening, nativeAvailable, bpm}) {
    scoreView = score;
    projection.score(score, listening, bpm);
    controls.score(score, nativeAvailable);
    preferences.score(score);
}

// Serialize editor operations across either backend, including viewport requests and polling.
function request(op, ...args) {
    const result = queue.then(async () => {
        const response = await backend.command(op, ...args);
        // Any command may observe a live revision. A successful Run replaces the
        // whole session; its score must not inherit the old session's queued source.
        if (scoreView?.revision && response.prepared !== false &&
            (!["run", "prepare"].includes(op) || response.error) &&
            Number.isInteger(response.revision) && response.revision !== scoreView.revision) {
            const result = response.score ? response : await backend.command("score");
            if (result.error) throw Error(result.error);
            scoreView = result.score;
            projection.revise(result.score);
            controls.revise(result.score);
            preferences.score(result.score);
            tracedSource = pending?.source;
            tracedPath = pending?.path;
            pending = undefined;
        }
        if (response.queued === false) pending = undefined;
        else if (response.queued && !pending) pending = {}; // The native session can outlive the page.
        if (typeof response.playing === "boolean") playing = response.playing;
        if (typeof response.audio === "boolean") audio = response.audio;
        if (typeof response.prepared === "boolean") prepared = response.prepared;
        if (response.loop !== undefined) loop = response.loop;
        if (typeof response.live === "boolean") live = response.live;
        if (typeof response.monitorOnly === "boolean") monitorOnly = response.monitorOnly;
        if (Number.isFinite(response.time)) {
            seconds = response.time;
            if (document.activeElement !== byId("time")) byId("time").value = seconds.toFixed(2);
        }
        if (op === "status") {
            recordWaiting = response.recordWaiting && loop?.enabled;
            if (byId("take-dialog").open) replayStatus(!!response.replaying);
            if (response.nativeOpen) controls?.windows(response.nativeOpen);
            frames = response.revision === scoreView?.revision ? response.frames || [] : [];
            partial = response.truncated;
        }
        // Plugin feedback carries no transport state and needs no editor repaint.
        if (typeof response.playing === "boolean") {
            projection.position(seconds, playing, op === "seek" && !response.error);
            update();
        }
        if (response.error) throw Error(response.error);
        return response;
    });
    queue = result.catch(() => {});
    return result;
}

async function record() {
    if (!recording) {
        if (!prepared || !tracking() || pending || assistant.pending) throw Error("Prepare the current score before recording.");
        await controls.flush();
        if (!audio) await request("audio", 1);
        if (!playing && loop?.enabled && seconds > loop.from && seconds < loop.to) await request("seek", loop.from);
        await request("record", scoreView.revision, 1);
        recording = scoreView;
        recordWaiting = playing && loop?.enabled;
        if (!playing && !monitorOnly) await request("play");
        return;
    }

    const view = recording;
    await controls.flush();
    let take;
    const deadline = performance.now() + 2000;
    for (;;) {
        const drain = audio && (playing || monitorOnly) && performance.now() < deadline;
        ({take} = await request("record", view.revision, 2, Number(drain)));
        if (take) break;
        if (performance.now() > deadline) throw Error("The audio engine did not finish recording.");
        await new Promise(resolve => setTimeout(resolve, 10));
    }
    recording = undefined;
    if (playing) await request("stop").catch(showError);
    reviewRecording(take, view.nodes, code.value, monitorOnly, {
        apply(next, line) {
            if (byId("plugins").matches(":modal")) controls.show(false);
            editor.apply(next);
            code.reveal(line);
        },
        attach(performance, summary) {
            assistant.attachTake(view.revision, performance, summary);
            layout.chat(true);
        },
        async replay(play) {
            if (play && !audio) await request("audio", 1);
            await request("replay", view.revision, Number(play));
        },
        release() { request("record", view.revision, -1).catch(showError); }
    });
}

async function action(op, entry = path.value, {file, source, restart = false} = {}) {
    if (!ready || busy) return;
    if (recording) {
        if (op !== "stop" && op !== "record") return;
        op = "record";
    } else if (op === "record" && needsEvaluation()) {
        if (playing || await action("prepare")) return;
    }
    const opening = op === "open" || op === "import";
    if (opening && dirty() && !confirm("Open another file and discard unsaved changes?")) return;
    busy = true;
    showError("");
    update();
    try {
        // Prior commands may invalidate the preparation or finish a live revision.
        await queue;
        if (op === "record") return await record();
        if (op === "play" && needsEvaluation()) op = "run";
        const evaluating = op === "run" || op === "prepare";
        const updating = evaluating && !restart && live && playing && entry === tracedPath;
        if ((opening || evaluating || op === "save") && !entry.trim()) throw Error("Enter a score path.");
        if (evaluating || op === "play" || op === "seek") frames = [];
        if (file?.size > 8 * 1024 * 1024) throw Error("Score too large (at most 8 MiB)");
        if (file) source = new Uint8Array(await file.arrayBuffer());
        else source ??= evaluating || op === "save" ? code.value : "";
        const result = op === "stop" && monitorOnly
            ? await request("audio", 0)
            : await request(updating ? "update" : op, entry, source);
        if (evaluating) edited = false;
        if (evaluating && result.queued) {
            pending = {source, path: result.path};
        } else if (evaluating) {
            pending = undefined;
            tracedSource = source;
            tracedPath = result.path;
            showScore(result);
        }
        if (opening || op === "unload") {
            // Reading or importing must succeed before releasing the current document.
            const cleared = opening ? await request("unload") : result;
            tracedSource = tracedPath = undefined;
            frames = []; partial = false;
            showScore(cleared);
            views.checked = false;
            controls.show(false);
        }
        if (opening) {
            assistant.clear();
            layout.view("code");
            code.load(result.text);
            edited = false;
        }
        if (opening || op === "save") {
            if (opening || result.path !== savedPath) snapshots = versions(backend.versionStore, result.path, code.value);
            path.value = savedPath = result.path;
            saved = code.value;
            if (op === "save") {
                try { await snapshots.record(saved); }
                catch (error) { showError("Saved without version history. " + error.message); }
            }
        }
    } catch (error) {
        if (op === "record" && recording) {
            await request("record", recording.revision, -1).catch(() => {});
            recording = undefined;
        }
        // Keep Stop available after a rejected draft. Editing it offers an update again.
        if (op === "run" || op === "prepare") edited = false;
        showError(error);
        return error;
    } finally {
        busy = false;
        update();
    }
}

const preferences = settings(request, entry => action("open", entry), showError);
const pickFile = files(request, entry => action("open", entry),
    (file, directory) => action("import", `${directory.replace(/\/$/, "")}/${file.name}`, {file}));
function currentDocument() {
    return path.value === savedPath ? snapshots : undefined;
}

const editor = {
    preferences,
    get selectedLines() { return code.selectedLines; },
    microphone: () => backend.microphone?.(),
    analyzeFrames: (...args) => backend.analyzeFrames(...args),
    async transport({source: original, path: file}, source = original) {
        await queue; // Include a loop edit released just before Send.
        if (pending) return {unavailable: "Wait for the pending revision."};
        if (!prepared || !tracking(source, file)) {
            if (source !== original)
                return {loop, unavailable: "Click Listen to preview the draft first."};
            if (playing) return {unavailable: "Apply the editor changes before listening."};
            if (!file.trim() || !source.trim()) return {unavailable: "Open a score first."};
            return {prepare: async () => {
                if (busy || playing || code.value !== source || path.value !== file)
                    throw Error("The score or playback changed. Ask again.");
                const error = await action("prepare", file, {source});
                if (error) throw error;
            }};
        }
        const view = scoreView, {from, to} = loop?.enabled ? loop : {from: 0, to: 0};
        const context = {time: seconds, loop, playing, revision: view.revision};
        context.pluginChanges = selected => view === scoreView ? controls.changes(file, selected) : undefined;
        if (to) context.inspect = async () => {
            const result = await request("excerpt", view.revision, String(from), String(to));
            if (result.stale) throw Error("The score changed. Ask again.");
            return scoreExcerpt(view, result, file);
        };
        if (view.output < 0 || monitorOnly) {
            context.unavailable = view.output < 0 ? "This score has no audio output." : "This score has no timeline.";
            return context;
        }
        context.outputs = audioOutputs(view);
        context.rewind = !playing && !to && view.end > 0 && seconds >= view.end;
        context.capture = async (signal, {nodes = [], finish} = {}) => {
            const [first = view.output, second = -1] = nodes;
            const take = action => request("capture", view.revision, String(from), String(to), action, first, second);
            const deadline = performance.now() + (to ? 2000 * (to - from) : 16000) + 5000;
            signal.throwIfAborted();
            if (busy || view !== scoreView || !tracking(source, file) || code.value !== original || path.value !== file || playing !== context.playing ||
                (!playing && seconds !== context.time))
                throw Error("The score or playback changed. Ask again.");
            if (context.rewind) {
                if (loop?.enabled) throw Error("The loop changed. Ask again.");
                await request("seek", 0);
            }
            signal.throwIfAborted();
            const started = await take(1);
            try {
                if (!started.playing) {
                    if (context.playing) throw Error("Playback stopped. Ask again.");
                    signal.throwIfAborted();
                    await request("play");
                }
                for (;;) {
                    await new Promise(resolve => setTimeout(resolve, 100));
                    signal.throwIfAborted();
                    const result = await take(finish?.() ? 2 : 0);
                    if (result.wavs) return {from: result.from, to: result.to, nodes: nodes.length ? nodes : undefined,
                        urls: result.wavs.map(wav => "data:audio/wav;base64," + wav)};
                    if (performance.now() > deadline) throw Error("Timed out recording audio.");
                }
            } catch (error) {
                await take(-1).catch(() => {}); // The score may already be gone.
                throw error;
            }
        };
        return context;
    },
    audition(source, before) {
        const restart = !before.playing || !before.live || before.activePath !== path.value;
        return action("run", path.value, {source, restart});
    },
    restore(before) {
        if (!playing || !before.playing || !before.active) return action("unload");
        if (pending) return action("run", before.activePath, {source: before.active, restart: true});
        if (tracedSource !== before.active || tracedPath !== before.activePath)
            return action("run", before.activePath, {source: before.active, restart: !before.live});
    },
    async keep(source, before, message) {
        const document = currentDocument();
        if (!document) throw Error("Save the score before accepting an edit.");
        let row;
        busy = true;
        update();
        try { row = await document.record(source, {author: "ai", before, message}); }
        finally { busy = false; update(); }
        if (byId("chat").matches(":modal")) layout.chat(false);
        editor.apply(source);
        return row;
    },
    apply(source) {
        editor.checkpoint();
        code.replace(source);
        code.checkpoint();
    },
    checkpoint() {
        layout.view("code");
        code.checkpoint();
    },
    load: code.replace
};
const assistant = chat(editor);
const past = history(editor);

function showSound(id, params) {
    const view = scoreView, node = view.nodes[id];
    const target = pluginTarget(view, id, tracedPath);
    const current = () => view === scoreView && tracking() && !busy && !pending && !recording && !assistant.pending;
    soundDialog(node, params, {
        nodes: view.nodes, listed: preferences.listed(node), source: current() && code.value, path: path.value,
        apply(source) {
            if (!current()) return showError("The score changed. Open the sound again.");
            if (byId("plugins").matches(":modal")) controls.show(false);
            editor.apply(source);
        },
        attach() {
            assistant.attachSound(view.revision, {...target, settings: dictionary(params.sound), overrides: dictionary(params.changes)});
            layout.chat(true);
        }
    });
}

const projection = timeline(request, origins => {
    if (!tracking()) return;
    const frame = origins.find(([file]) => file === tracedPath);
    if (!frame) return;
    layout.view("code");
    code.reveal(frame[1]);
    update();
}, {
    track(index) { controls?.track(index); },
    node(id, path) { controls?.node(id, path); }
}, time => action("seek", time), showError);

byId("save").onclick = () => action("save");
byId("show-history").onclick = () => past.show(currentDocument());
byId("play").onclick = () => action(transportAction());
byId("record").onclick = () => action("record");
byId("rewind").onclick = () => action("seek", 0);
byId("time").onkeydown = event => {
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        const time = byId("time").valueAsNumber;
        byId("time").blur();
        action("seek", time);
    } else if (event.key === "Escape") {
        event.preventDefault();
        byId("time").blur();
    }
};
byId("time").onblur = () => { byId("time").value = seconds.toFixed(2); };
byId("open").onclick = () => pickFile(path.value, backend.canUpload);
for (const button of document.querySelectorAll("[data-close]")) button.onclick = () => button.closest("dialog").close();
views.addEventListener("change", () => controls?.show(views.checked));
window.addEventListener("pagehide", () => { assistant.clear(); code.destroy(); controls?.dispose(); backend?.close?.().catch(showError); });
window.addEventListener("close-request", () => {
    if (unsaved() && !confirm("Close and discard unsaved changes?")) return;
    window.onbeforeunload = null;
    request("close").catch(error => { window.onbeforeunload = beforeUnload; showError(error); });
});
path.addEventListener("input", edit);
path.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        action("open");
    }
});
function shortcut(event) {
    if (event.defaultPrevented || document.querySelector("dialog:modal, :popover-open")) return;
    let op;
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") op = "prepare";
    if ((event.ctrlKey || event.metaKey) && event.code === "Space") op = transportAction();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") op = "save";
    if (event.key === "Escape" && (playing || (audio && monitorOnly))) op = "stop";
    if (op) {
        event.preventDefault();
        if (!event.repeat) action(op);
    }
}
document.addEventListener("keydown", shortcut);

// Cancelling a close must preserve the unsaved buffer and its backend.
function beforeUnload(event) {
    if (unsaved()) {
        event.preventDefault();
        event.returnValue = "";
    }
}

async function poll() {
    if (ready && !busy) {
        try {
            const status = await request("status");
            if (recording && (status.recordReady || !audio || (!monitorOnly && !playing))) await action("record");
            await controls.poll();
        }
        catch (error) {
            if (recording && !audio) await action("record");
            showError(error);
        }
    }
    setTimeout(poll, 50);
}

export async function startEditor(adapter) {
    backend = adapter;
    busy = true;
    controls = plugins(request, adapter, showError, layout.plugins, showSound);
    byId("save").setAttribute("aria-label", backend.saveLabel);
    byId("save").title = backend.saveTitle;
    try {
        await backend.connect();
        await preferences.chat.load(backend.chatStore);
        window.onbeforeunload = beforeUnload;
        ready = true;
        const result = await request("open").catch(showError);
        if (result) {
            path.value = savedPath = result.path;
            code.load(result.text);
            saved = code.value;
            snapshots = versions(backend.versionStore, result.path, saved);
        }
        // A served native engine can outlive this page. Its source buffer belongs
        // to the previous page, so restore the view without claiming source tracking.
        if (prepared) showScore(await request("score"));
        await preferences.load();
    } catch (error) {
        showError(error);
    }
    busy = false;
    update();
    poll();
}
