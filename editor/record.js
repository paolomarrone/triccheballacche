import {janetTokens} from "./janet.js";
import {copyCode, inputValue, parameterKey} from "./sound.js";

// Keep exact sample times through note pairing. A repeated attack closes the
// previous note, just as the sequencer does. Never record score or MIDI thru.
function performanceEvents(events, end) {
    const held = new Map(), pedals = new Map(), result = [];
    function release(key, frame) {
        const note = held.get(key);
        if (!note) return;
        note.until = Math.max(note.frame + 1, frame);
        held.delete(key);
    }
    for (const [frame, node, parameter, value, a, b] of events) {
        if (parameter >= 0) {
            result.push({frame, node, parameter, value});
            continue;
        }
        const type = value >> 4, channel = value & 15, port = node * 16 + channel;
        if (type === 8 || type === 9) {
            const key = port * 128 + a;
            release(key, frame);
            if (type === 9 && b) {
                const note = {frame, node, channel, pitch: a, velocity: b};
                held.set(key, note);
                result.push(note);
            }
        } else {
            if (type === 11) {
                if (a === 120 || a === 123)
                    for (const key of held.keys()) if (Math.floor(key / 128) === port) release(key, frame);
                if (a === 64 && b >= 64) pedals.set(port, {node, channel});
                if ((a === 64 && b < 64) || a === 121) pedals.delete(port);
            }
            result.push({frame, node, midi: b === undefined ? [value, a] : [value, a, b]});
        }
    }
    for (const key of held.keys()) release(key, end);
    for (const {node, channel} of pedals.values())
        result.push({frame: end - 1, node, midi: [176 + channel, 64, 0]});
    return result;
}

// Only insert immediately before a single top-level timeline declaration.
// Helpers, reader macros and imported scores can still use the copied text.
function insertion(source) {
    let depth = 0, start, found, prefix = false;
    for (const [a, b, type] of janetTokens(source, true)) {
        if (type === "comment") continue;
        const word = source.slice(a, b);
        if (start !== undefined && (word === "daw/end" || word === "daw/score")) {
            if (found !== undefined) return;
            found = start;
        }
        start = undefined;
        if ("([{".includes(word.at(-1))) {
            if (!depth && !prefix && word === "(") start = a;
            ++depth;
        } else if (")]}".includes(word)) --depth;
        prefix = type === "punctuation" && "',;~|".includes(word);
    }
    return found;
}

export function recordedScore({rate, events, to, full}, nodes, source, monitoring) {
    const seconds = frame => +(frame / rate).toFixed(6);
    const groups = new Map(), notices = [];
    let notes = 0, points = 0, messages = 0, skipped = false;
    for (const event of performanceEvents(events, to)) {
        const {node, frame, parameter} = event, time = seconds(frame);
        if (!groups.has(node)) groups.set(node, {
            lines: [], curves: new Map(), automated: new Set(nodes[node].automation?.map(([i]) => i))
        });
        const {lines, curves, automated} = groups.get(node);
        if (event.pitch !== undefined) {
            const channel = event.channel ? " " + event.channel : "";
            lines.push(`(daw/note node ${time} ${seconds(event.until - frame)} ${event.pitch} ${event.velocity}${channel})`);
            ++notes;
        } else if (event.midi) {
            lines.push(`(daw/midi-event node ${time} [${event.midi.join(" ")}])`);
            ++messages;
        } else {
            const {product} = nodes[node], p = product.parameters[parameter];
            if (p.automatable === false || p.hidden || automated.has(parameter)) {
                skipped = true;
                continue;
            }
            const value = inputValue(product, p, event.value);
            const key = parameterKey(p, parameter);
            if (!curves.has(key)) curves.set(key, []);
            const curve = curves.get(key);
            if (curve.at(-1)?.[1] === value) continue;
            curve.push([time, value]);
            ++points;
        }
    }
    const blocks = [];
    for (const [id, {lines, curves}] of groups) {
        for (const [key, curve] of curves) {
            if (curve.length === 1) lines.push(`(daw/param node ${curve[0][0]} ${key} ${curve[0][1]})`);
            else {
                const pairs = curve.map(([time, value]) => `[${time} ${value}]`).join("\n     ");
                lines.push(`(each [t v]\n    [${pairs}]\n    (daw/param node t ${key} v))`);
            }
        }
        if (!lines.length) continue;
        const key = nodes[id].key;
        const keyword = /^[a-zA-Z0-9_./-]+$/.test(key) ? ":" + key : `(keyword ${JSON.stringify(key)})`;
        const target = key ? `(daw/node ${keyword})` : id;
        blocks.push(`(let [node ${target}]\n  ${lines.join("\n  ")})`);
    }
    if (full) notices.push("Event limit reached. The take was cut short.");
    if (skipped) notices.push("Skipped hidden, non-automatable or already automated parameters.");
    const summary = [[notes, "note"], [messages, "MIDI message"], [points, "point"]]
        .filter(([n]) => n).map(([n, label]) => n + " " + label + (n === 1 ? "" : "s")).join(" · ");
    let text = blocks.join("\n\n"), next, line;
    function insert(before, after) {
        line = before.split("\n").length;
        next = before + text + after;
    }
    if (!text) {
        if (!skipped) notices.push("No input recorded. Connect a keyboard in Settings → MIDI or move a plugin control.");
    } else if (seconds(to) > 3600) notices.push("The take exceeds Janet’s one-hour timeline limit.");
    else if (monitoring) {
        text += `\n\n(daw/end ${seconds(to)})`;
        insert(source.trimEnd() + "\n\n", "\n");
    } else {
        const at = insertion(source);
        if (at === undefined) notices.push("Copy the take before daw/score or daw/end.");
        else insert(source.slice(0, at), "\n\n" + source.slice(at));
    }
    return {text, next, line, summary, note: notices.join(" ")};
}

export function replayStatus(playing) {
    const listen = document.getElementById("take-listen");
    if (listen.getAttribute("aria-pressed") === String(playing)) return;
    listen.setAttribute("aria-pressed", playing);
    listen.textContent = playing ? "Stop" : "Listen";
}

export function reviewRecording(take, nodes, source, monitoring, {apply, attach, replay, release}) {
    const {text, next, line, summary, note} = recordedScore(take, nodes, source, monitoring);
    const get = id => document.getElementById("take-" + id);
    const dialog = get("dialog"), listen = get("listen");
    const {from, to, rate, mixFrames} = take;
    const duration = (to - from) / rate;
    const partial = mixFrames && mixFrames < to - from;
    const message = partial ? `Preview limited to ${(mixFrames / rate).toFixed(1)} s. ${note}` : note;
    get("summary").textContent = summary ? `${summary} · ${duration.toFixed(2)} s` : "Recording";
    get("note").textContent = message;
    get("code").textContent = text;
    get("code").hidden = get("copy").hidden = get("chat").hidden = !text;
    listen.hidden = !mixFrames || !take.events.length;
    replayStatus(false);
    listen.onclick = async () => {
        const play = listen.getAttribute("aria-pressed") !== "true";
        listen.disabled = true;
        get("note").textContent = message;
        try {
            await replay(play);
            replayStatus(play);
        } catch (error) { get("note").textContent = error.message; }
        finally { listen.disabled = false; }
    };
    get("copy").onclick = () => copyCode(get("code"), get("note"));
    get("apply").hidden = !next;
    get("apply").onclick = () => {
        close();
        apply(next, line);
    };
    get("chat").onclick = () => {
        close();
        attach({from: from / rate, to: to / rate, janet: text}, summary);
    };
    function close() {
        // Queue release before Apply can trigger another evaluation.
        release();
        dialog.close();
        dialog.oncancel = listen.onclick = null;
        for (const id of ["chat", "apply", "copy", "discard"]) get(id).onclick = null;
        get("code").textContent = "";
    }
    get("discard").onclick = close;
    dialog.oncancel = event => { event.preventDefault(); close(); };
    dialog.showModal();
}
