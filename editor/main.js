import {timeline} from "./timeline.js";
import {plugins} from "./plugins.js";
import {settings} from "./settings.js";
import {destination, files} from "./files.js";
import {browseSounds} from "./sounds.js";
import {documents} from "./documents.js";
import {codeEditor} from "./code.js";
import {workspace} from "./workspace.js";
import {chat} from "./chat.js";
import {audioOutputs, musicalContext, pluginTarget, scoreExcerpt} from "./reference.js";
import {versions} from "./versions.js";
import {history} from "./history.js";
import {dictionary, soundDialog} from "./sound.js";
import {recordedScore, replayStatus, reviewRecording} from "./record.js";

const byId = id => document.getElementById(id);
const path = byId("path"), views = byId("views"), errors = byId("errors");
const code = codeEditor(byId("code"), {change: edit, select: cursor, keydown: shortcut});
let backend, controls, ready = false, busy = false, playing = false, prepared = false, saved = "", savedPath = "", queue = Promise.resolve();
let live = false, audio = false, monitorOnly = false, edited = false, pending, loop;
let scoreView, frames = [], partial = false, tracedSource, tracedPath, seconds = 0;
let snapshots, local, pickFile, untitled;
let recording, lastTake, recordWaiting = false;
const layout = workspace(() => controls?.show(false));

function tracking(source = code.value, file = savedPath) {
    return scoreView?.revision && source === tracedSource && file === tracedPath;
}

function needsEvaluation() {
    return !prepared || code.value !== (pending?.source ?? tracedSource) || savedPath !== (pending?.path ?? tracedPath);
}

function edit() {
    edited = true;
    if (dirty()) local.edit(savedPath, code.value, untitled);
    else local.discard();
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
    return dirty() || assistant.unsaved || recording || (byId("take-dialog").open && !byId("take-code").hidden);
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
        path: savedPath, source: code.value, active: prepared ? tracedSource : undefined, activePath: tracedPath,
        enabled, pending: !!pending, playing, live,
        canCapture: prepared && !pending && !monitorOnly && scoreView?.output >= 0,
        loop, seconds, audio, listening: projection.listening,
        focus: scoreView?.nodes[projection.focus?.node], bpm: scoreView?.bpm,
        selection: projection.focus, view: scoreView
    };
    const chatPreview = assistant.status(state), historyPreview = past.status(state);
    const preview = chatPreview || historyPreview;
    byId("show-history").disabled = !state.enabled || state.pending || assistant.pending || !snapshots;
    controls?.status(prepared, busy);
    projection.status({prepared, busy: busy || !!recording, loop, monitorOnly, queued: !!pending});
    for (const id of ["open", "save", "show-chat", "recover"]) byId(id).disabled = !enabled;
    byId("sounds").disabled = !enabled || !preferences.library || !!pending || assistant.pending;
    byId("play").disabled = byId("views").disabled = !ready || busy;
    byId("prepare").hidden = prepared;
    byId("prepare").disabled = !enabled;
    const record = byId("record");
    record.disabled = !ready || busy || !!pending || assistant.pending || (!recording && playing && !tracked);
    if (record.getAttribute("aria-pressed") !== String(!!recording)) {
        record.setAttribute("aria-pressed", !!recording);
        record.title = recording ? "Finish recording" : "Record MIDI and automation";
        record.setAttribute("aria-label", record.title);
    }
    const play = byId("play"), op = transportAction();
    let label = "Play";
    if (op === "stop") label = monitorOnly && !recording ? "Stop monitoring" : "Stop";
    if (op === "prepare") label = monitorOnly ? "Update graph" : live && savedPath === tracedPath ? "Update live score" : "Restart with changes";
    if (play.getAttribute("aria-label") !== label) {
        play.setAttribute("aria-label", label);
        play.title = label + " · Ctrl+Space" + (op !== "play" ? " · Esc to stop" : "");
        byId("play-icon").setAttribute("href", "#icon-" + op);
    }
    byId("rewind").disabled = byId("time").disabled = !enabled || !prepared;
    path.disabled = !enabled;
    code.readOnly(!enabled);
    byId("new-score").hidden = !untitled;
    text("modified", dirty() ? "●" : "");
    text("state", !ready ? "Connecting…" : busy ? "Please wait…" : recording ? (recordWaiting ? "Waiting for A" : "Recording") :
        !audio ? "Audio off" : !playing ? (monitorOnly ? "Monitoring" : "Ready") :
        preview ? "Playing · preview" : pending ? "Playing · update queued" :
        tracked ? `Playing${partial ? " · partial highlights" : ""}` : "Playing previous version");
    cursor();
    document.title = `${dirty() ? "* " : ""}${savedPath ? savedPath + " · " : ""}triccheballacche`;
    code.mark(playing && tracked ? frames.filter(frame => frame[0] === tracedPath).map(frame => frame[1]) : []);
}

function showError(error, source) {
    const message = error?.message || String(error || "");
    errors.replaceChildren();
    errors.hidden = !message;
    if (!message) return;
    const dismiss = document.createElement("button");
    dismiss.className = "icon";
    dismiss.textContent = "×";
    dismiss.setAttribute("aria-label", "Dismiss error");
    dismiss.onclick = () => showError("");
    errors.append(dismiss);
    const start = source === code.value && savedPath ? message.indexOf(savedPath + ":") : -1;
    const location = start >= 0 && message.slice(start + savedPath.length).match(/^:(\d+):\d+/);
    if (!location) { errors.append(message); return; }
    const link = document.createElement("button");
    link.textContent = savedPath + location[0];
    link.onclick = () => { layout.view("code"); code.reveal(Number(location[1])); };
    errors.append(message.slice(0, start), link, message.slice(start + link.textContent.length));
}

function showScore({score, listening, nativeAvailable, bpm}) {
    lastTake = undefined;
    scoreView = score;
    score.bpm = bpm;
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
            result.score.bpm = result.bpm ?? scoreView.bpm;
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
        lastTake = undefined;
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
    const {from, to, rate, mixFrames} = take;
    const {next, line, ...clip} = recordedScore(take, view.nodes, code.value, monitorOnly);
    const attachment = {...clip, revision: view.revision, from: from / rate, to: to / rate,
        mix: take.events.length && mixFrames / rate};
    lastTake = {attachment, next, line};
    reviewTake(attachment, true);
}

// A session holds one stereo mix. Older chat attachments keep only their Janet.
function releaseTake(take = lastTake?.attachment) {
    if (!take || take !== lastTake?.attachment) return;
    lastTake = undefined;
    if (prepared) request("record", scoreView.revision, -1).catch(showError);
}

function reviewTake(take, fresh = false) {
    if (!fresh && (busy || recording)) return;
    const current = prepared && take === lastTake?.attachment;
    const {next, line} = current && take.revision === scoreView.revision ? lastTake : {};
    const replay = async play => {
        if (play && !audio) await request("audio", 1);
        await request("replay", scoreView.revision, Number(play));
    };
    reviewRecording(take, {
        apply: next && tracking() && !assistant.pending && (() => {
            if (byId("plugins").matches(":modal")) controls.show(false);
            if (byId("chat").matches(":modal")) layout.chat(false);
            editor.apply(next);
            code.reveal(line);
        }),
        attach: fresh && (() => {
            assistant.attachTake(take);
            layout.chat(true);
        }),
        replay: current && !playing && replay,
        close(attaching) {
            if (fresh && !attaching) releaseTake(take);
            else if (current && take.mix && !playing) replay(false).catch(showError);
        }
    });
}

function documentSaved(file, history) {
    untitled = undefined;
    path.value = savedPath = file;
    saved = code.value;
    snapshots = history ?? versions(backend.versionStore, file, saved);
    return local.recent(file, backend.canUpload ? saved : undefined);
}

// A browser import can replace a local copy just like Save As.
async function writeScore(op, file, source, expected) {
    const result = await request(op, file, source, ...(expected === undefined ? [] : [expected]));
    if (!result.conflict) return result;
    if (await local.example(file, preferences.library?.files))
        throw Error("Choose a new name to keep the example intact.");
    const reason = expected === undefined ? "already exists" : backend.canUpload ? "has a newer local copy" : "changed on disk";
    if (!confirm(`${file} ${reason}. Replace it?`)) return;
    const history = versions(backend.versionStore, file, result.text);
    await history.record(result.text, {message: "Before overwrite"});
    const retry = await request(op, file, source, result.text);
    if (retry.conflict) throw Error("The file changed again. Save a copy instead.");
    return {...retry, history};
}

async function save(as) {
    if (!ready || busy || recording) return;
    let file = path.value;
    path.value = savedPath;
    if (as || untitled || !savedPath || file !== savedPath) {
        file = await destination(file, backend.saveLabel + " As", backend.saveLabel);
        if (!file?.trim()) return;
    }
    busy = true;
    update();
    try {
        const same = !untitled && file === savedPath;
        const result = await writeScore("save", file, code.value, same ? saved : undefined);
        if (!result) return;
        const draft = untitled && snapshots;
        await local.discard();
        await documentSaved(result.path, result.history ?? (same ? snapshots : undefined));
        try {
            if (draft) {
                await draft.moveTo(result.path);
                snapshots = draft;
            }
            await snapshots.record(saved);
        } catch (error) { showError("Saved without version history. " + error.message); }
    } catch (error) { showError(error); }
    finally { busy = false; update(); }
}

async function restoreTransport({seconds, loop: range, listening, audio}) {
    if (seconds && !monitorOnly) await request("seek", seconds);
    if (!monitorOnly && (range || loop))
        await request("loop", range?.from ?? 0, range?.to ?? 0, Number(!!range?.enabled));
    for (const [i, flags] of listening.entries())
        if (flags && i < scoreView.tracks.length) await request("listen", scoreView.revision, i, flags);
    if (!audio) await request("audio", 0);
}

function unloaded(result) {
    tracedSource = tracedPath = undefined;
    frames = []; partial = false;
    showScore(result);
    views.checked = false;
    controls.show(false);
}

async function openScore(op, entry, {row, file, source = "", initial = false}) {
    const virtual = op === "new" || op === "recover";
    if (op === "new") entry = "scores/Untitled.janet";
    if (!initial && !entry.trim()) throw Error("Enter a score path.");
    if (file) {
        if (file.size > 8 * 1024 * 1024) throw Error("Score too large (at most 8 MiB)");
        source = new Uint8Array(await file.arrayBuffer());
    } else if (row?.content) {
        source = await local.read(row);
        if (typeof source !== "string") throw Error("Missing local document.");
    }

    // Only release the current document once the replacement is readable.
    let result;
    if (virtual) result = {path: entry, text: source};
    else if (op === "import") result = await writeScore(op, entry, source);
    else result = await request(op, entry);
    if (!result) return;
    const example = op === "open" && await local.example(result.path, preferences.library?.files);
    if (!initial) {
        unloaded(await request("unload"));
        assistant.clear();
        await local.discard();
        layout.view("code");
    }
    code.load(result.text);
    edited = false;
    if (!virtual && !example) return documentSaved(result.path);

    // Copies can share a suggested filename while keeping independent histories.
    path.value = savedPath = example ? example.replace(/^examples\//, "scores/") : result.path;
    saved = example ? result.text : row ? undefined : "";
    untitled = await local.start(row);
    snapshots = versions(backend.versionStore, savedPath, result.text, untitled);
    if (!row && dirty()) local.edit(savedPath, code.value, untitled);
}

async function action(op, entry = savedPath, options = {}) {
    let {source, restart = false, restore} = options;
    if (!ready || busy) return;
    if (recording) {
        if (op !== "stop" && op !== "record") return;
        op = "record";
    } else if (op === "record" && needsEvaluation()) {
        if (playing || await action("prepare")) return;
    }
    const opening = ["new", "recover", "open", "import"].includes(op);
    if (opening) path.value = savedPath;
    if (opening && unsaved() && !confirm("Open another file and discard unsaved changes?")) return;
    busy = true;
    if (op !== "stop" && op !== "seek") showError("");
    update();
    try {
        // Prior commands may invalidate the preparation or finish a live revision.
        await queue;
        if (opening) return await openScore(op, entry, options);
        if (op === "record") return await record();
        if (restore && playing) await request("stop");
        if (op === "play" && needsEvaluation()) op = "run";
        const evaluating = op === "run" || op === "prepare";
        const updating = evaluating && !restart && live && playing && entry === tracedPath;
        if (evaluating && !entry.trim()) throw Error("Enter a score path.");
        if (evaluating || op === "play" || op === "seek") frames = [];
        source ??= evaluating ? code.value : "";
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
            if (restore) result.listening = restore.listening;
            showScore(result);
            if (restore) await restoreTransport(restore);
        }
        if (op === "unload") unloaded(result);
    } catch (error) {
        if (op === "record" && recording) {
            await request("record", recording.revision, -1).catch(() => {});
            recording = undefined;
        }
        // Keep Stop available after a rejected draft. Editing it offers an update again.
        if (op === "run" || op === "prepare") edited = false;
        showError(error, source);
        return error;
    } finally {
        busy = false;
        update();
    }
}

const preferences = settings(request, entry => action("open", entry), showError);

const editor = {
    preferences, reviewTake, releaseTake,
    get selectedLines() { return code.selectedLines; },
    microphone: () => backend.microphone?.(),
    analyzeFrames: (...args) => backend.analyzeFrames(...args),
    async events(score) {
        const result = await request("events", score.revision);
        if (result.stale || score !== scoreView) return;
        return {score, rate: result.rate, events: result.events};
    },
    async transport({source: original, path: file}, source = original) {
        await queue; // Include a loop edit released just before Send.
        if (pending) return {unavailable: "Wait for the pending revision."};
        if (!prepared || !tracking(source, file)) {
            if (source !== original)
                return {loop, unavailable: "Preview the draft first."};
            if (playing) return {unavailable: "Apply the editor changes before listening."};
            if (!file.trim() || !source.trim()) return {unavailable: "Open a score first."};
            return {prepare: async () => {
                if (busy || playing || code.value !== source || savedPath !== file)
                    throw Error("The score or playback changed. Ask again.");
                const error = await action("prepare", file, {source});
                if (error) throw error;
            }};
        }
        const view = scoreView, {from, to} = loop?.enabled ? loop : {from: 0, to: 0};
        const context = {time: seconds, loop, playing, revision: view.revision};
        context.pluginChanges = selected => view === scoreView ? controls.changes(file, selected) : undefined;
        const focus = projection.focus;
        const bar = 240 / view.bpm, start = Math.floor(seconds / bar) * bar;
        const range = to ? {from, to} : {from: start, to: Math.min(start + bar, view.end || Infinity)};
        let excerpt;
        async function read() {
            if (view !== scoreView) throw Error("The score changed. Ask again.");
            if (!excerpt) {
                const result = await request("excerpt", view.revision, String(range.from), String(range.to));
                if (result.stale || view !== scoreView) throw Error("The score changed. Ask again.");
                excerpt = scoreExcerpt(view, result, file);
            }
            return excerpt;
        }
        if (to) context.inspect = read;
        if (view.bpm > 0) context.music = async () => musicalContext(view, focus, context.time, range,
            !monitorOnly && range.to - range.from > .001 ? await read() : undefined);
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
            if (busy || view !== scoreView || !tracking(source, file) || code.value !== original || savedPath !== file || playing !== context.playing ||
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
        const restart = !before.playing || !before.live || before.activePath !== savedPath;
        return action("run", savedPath, {source, restart});
    },
    restore(before) {
        if (!before.active) return action("unload");
        if (!before.playing || !playing)
            return action("prepare", before.activePath, {source: before.active, restore: before});
        if (pending) return action("run", before.activePath, {source: before.active, restart: true});
        if (tracedSource !== before.active || tracedPath !== before.activePath)
            return action("run", before.activePath, {source: before.active, restart: !before.live});
    },
    async keep(source, before, message) {
        const document = snapshots;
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

function showSound(id, params, revert) {
    const view = scoreView, node = view.nodes[id];
    const target = pluginTarget(view, id, tracedPath);
    const current = () => view === scoreView && tracking() && !busy && !pending && !recording && !assistant.pending;
    soundDialog(node, params, {
        nodes: view.nodes, listed: preferences.listed(node), source: current() && code.value, path: savedPath, revert,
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

byId("sounds").onclick = () => browseSounds(preferences.library, {
    source: code.value, path: savedPath, nodes: tracking() ? scoreView.nodes : [], selection: code.selection,
    preview: async (source, binary) => (await request("preview", "preview.janet", source, binary || "")).text,
    apply: editor.apply,
    create: source => untitled && !code.value ? editor.apply(source) : action("new", savedPath, {source})
});
byId("save").onclick = event => save(event.shiftKey);
byId("show-history").onclick = () => past.show(snapshots);
byId("play").onclick = () => action(transportAction());
byId("prepare").onclick = () => action("prepare");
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
byId("open").onclick = byId("recover").onclick = () => pickFile(savedPath, backend.canUpload);
for (const button of document.querySelectorAll("[data-close]")) button.onclick = () => button.closest("dialog").close();
views.addEventListener("change", () => controls?.show(views.checked));
window.addEventListener("pagehide", () => { assistant.clear(); code.destroy(); controls?.dispose(); backend?.close?.().catch(showError); });
document.addEventListener("visibilitychange", () => { if (document.hidden) local?.flush(); });
window.addEventListener("close-request", async () => {
    if (unsaved() && !confirm("Close and discard unsaved changes?")) return;
    await local?.discard();
    window.onbeforeunload = null;
    request("close").catch(error => { window.onbeforeunload = beforeUnload; showError(error); });
});

path.addEventListener("keydown", event => {
    if (event.key === "Enter" && !event.ctrlKey && !event.metaKey) {
        event.preventDefault();
        if (untitled && path.value === savedPath) path.blur();
        else action("open", path.value);
    } else if (event.key === "Escape") {
        event.preventDefault();
        path.value = savedPath;
        path.blur();
    }
});
function shortcut(event) {
    if (event.defaultPrevented || document.querySelector("dialog:modal, :popover-open")) return;
    let op;
    if ((event.ctrlKey || event.metaKey) && event.key === "Enter") op = "prepare";
    if ((event.ctrlKey || event.metaKey) && event.code === "Space") op = transportAction();
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "s") op = "save";
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") op = "open";
    if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "n") op = "new";
    if (event.key === "Escape" && (playing || (audio && monitorOnly))) op = "stop";
    if (op) {
        event.preventDefault();
        if (!event.repeat) {
            if (op === "save") save(event.shiftKey);
            else if (op === "open") byId("open").click();
            else action(op);
        }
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
        local = documents(backend.versionStore, showError);
        pickFile = files(request, action, local, showError);
        await preferences.chat.load(backend.chatStore);
        window.onbeforeunload = beforeUnload;
        ready = true;
        await preferences.load();
        await openScore("open", "", {initial: true}).catch(showError);
        // A served native engine can outlive this page. Its source buffer belongs
        // to the previous page, so restore the view without claiming source tracking.
        if (prepared) showScore(await request("score"));
    } catch (error) {
        showError(error);
    }
    busy = false;
    update();
    poll();
}
