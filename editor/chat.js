import {agentReply} from "./agent.js";
import {changes, proposal} from "./proposal.js";
import {hash} from "./versions.js";
import {analyzeAudio, maxAudioRequests} from "./listen.js";
import {attachment} from "./attachment.js";
import {formatReply, replay} from "./conversation.js";

// Keep the diagnostic short and remove local directories from stack frames.
function diagnostic(message, path) {
    if (!message) return;
    const text = path ? message.split(path).join(path.split(/[\\/]/).at(-1)) : message;
    return text.slice(0, 1200).replace(/(?:[A-Za-z]:)?[\\/][^\s:()]*[\\/]/g, "…/");
}

export function chat(editor) {
    const get = id => document.getElementById(id);
    const log = get("chat-log"), prompt = get("prompt"), send = get("send"), cancel = get("cancel");
    const compare = get("compare-loop"), fix = get("fix");
    const settings = editor.preferences.chat, selections = new Map();
    const billing = `1–${maxAudioRequests} paid OpenAI requests`;
    get("clip-billing").textContent = `Send uses ${billing}`;
    let state = {}, request, provider, history = [], previous, proposed;
    const audio = attachment(editor, update, error, () => player.pause());
    const player = replay(log, error, audio);
    const draft = proposal(editor, (outcome, version) => {
        error("");
        if (version) previous = version;
        message(outcome, "small");
        proposed.content += " [" + outcome + "]";
        proposed = undefined;
        update();
    }, error);

    function message(value, tag = "p") {
        const node = document.createElement(tag);
        node.textContent = value;
        log.append(node);
        log.scrollTop = log.scrollHeight;
        return node;
    }
    function error(value) {
        get("chat-error").textContent = value;
        get("chat-error").hidden = !value;
    }
    function takeButton(take, name) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = "review-take";
        button.textContent = name;
        button.onclick = () => editor.reviewTake(take);
        return button;
    }
    function attach(id, name, title, item) {
        const chip = document.createElement("span"), remove = document.createElement("button");
        chip.title = title;
        if (item.take) chip.append(takeButton(item.take, name));
        remove.type = "button";
        remove.textContent = item.take ? "×" : name + " ×";
        remove.setAttribute("aria-label", item.sound ? "Remove sound " + name : "Remove " + name);
        remove.onclick = () => {
            if (item.take) editor.releaseTake(item.take);
            selections.delete(id);
            chip.remove();
            update();
        };
        chip.append(remove);
        selections.get(id)?.chip.remove();
        selections.set(id, {id, name, chip, ...item});
        get("chat-selections").append(chip);
        update();
    }
    function attachSound(revision, sound) {
        const name = sound.key ? ":" + sound.key : (sound.name || "Plugin") + " #" + sound.node;
        attach(sound.key ?? sound.node, name, (sound.name || name) + " " + sound.settings, {revision, sound});
    }
    function attachTake(take) {
        const name = "Take · " + take.summary;
        attach(take, name, `${take.from.toFixed(2)}–${take.to.toFixed(2)} s · Janet`, {revision: take.revision, take});
    }
    function canCompare(base) {
        return draft.pending && !draft.failure && !draft.stale && base.canCapture && base.loop?.enabled &&
            base.loop.to - base.loop.from <= 16 && base.activePath === base.path &&
            (base.active === base.source || base.active === draft.source) && settings.audio.available;
    }
    function update() {
        send.hidden = !!request;
        cancel.hidden = !request;
        get("chat-selections").inert = !!request;
        const preview = draft.status(state, !!request || audio.busy);
        const blocked = !state.enabled || !!request || draft.stale || (draft.pending && state.pending);
        const current = state.activePath === state.path && state.active === (draft.source ?? state.source);
        audio.status(state, {blocked, sending: !!request, canCapture: current && state.canCapture});
        compare.hidden = !canCompare(state);
        compare.disabled = blocked || audio.busy || !!audio.clip || !!selections.size;
        if (audio.clip || selections.size) fix.disabled = true;
        send.disabled = blocked || audio.busy || ((!audio.clip || audio.clip.notesOnly) && !prompt.value.trim());
        get("chat-clear").disabled = !!request || draft.pending || (!log.childElementCount && !selections.size && !audio.clip && !audio.busy);
        const lines = editor.selectedLines;
        let target = "";
        if (draft.pending) target = "Draft";
        else if (lines) target = "L" + (lines[0] === lines[1] ? lines[0] : lines.join("–"));
        const loop = (current || draft.pending) && state.loop?.enabled && state.loop;
        const focus = current && state.focus;
        const context = [target, focus && (focus.key ? ":" + focus.key : focus.label || focus.name),
            loop && `A–B ${loop.from.toFixed(2)}–${loop.to.toFixed(2)} s`,
            current && (focus || loop) && state.bpm && `${+state.bpm.toFixed(2)} BPM`].filter(Boolean).join(" · ");
        const hintNode = get("chat-context");
        if (hintNode.textContent !== context) hintNode.title = hintNode.textContent = context;
        const hint = draft.pending ? "Refine this draft…" : "Ask about this score…";
        if (prompt.placeholder !== hint) prompt.placeholder = hint;
        return preview;
    }
    function clear() {
        request?.abort();
        request = undefined;
        provider = previous = proposed = undefined;
        draft.clear();
        history.length = 0;
        editor.releaseTake();
        selections.clear();
        get("chat-selections").replaceChildren();
        prompt.value = "";
        player.clear();
        log.replaceChildren();
        error("");
        audio.clear();
    }

    // Each response has its own text buffer. A preamble before a tool call
    // must never become part of the proposed score.
    async function stream(connection, messages, signal, answer, tools) {
        let frame, text = "";
        function paint() {
            frame = undefined;
            const follow = log.scrollHeight - log.clientHeight - log.scrollTop < 24;
            const fence = text.search(/^```janet(?:-edit)?\s/im);
            answer.textContent = fence < 0 ? text : text.slice(0, fence) + "Writing draft…";
            if (follow) log.scrollTop = log.scrollHeight;
        }
        try {
            signal.throwIfAborted();
            const call = await connection.complete(messages, signal, chunk => {
                signal.throwIfAborted();
                if (typeof chunk !== "string") throw Error("Expected a text response.");
                text += chunk;
                frame ??= requestAnimationFrame(paint);
            }, tools);
            signal.throwIfAborted();
            return {text, call};
        } finally { cancelAnimationFrame(frame); }
    }

    async function analyze(clip, answer, signal) {
        if (clip.analysis) return clip.analysis;
        const key = await settings.audio.read();
        if (!key) throw Error("Enter an OpenAI API key for audio in Settings → Chat.");
        answer.textContent = "Listening…";
        // Keep the result with an unsent draft if the subsequent chat request fails.
        clip.analysis = await analyzeAudio(key, clip, signal, settings.audioEffort, editor.analyzeFrames);
        return clip.analysis;
    }

    async function approve(answer, signal, question, label) {
        signal.throwIfAborted();
        const actions = document.createElement("span");
        const allow = document.createElement("button"), skip = document.createElement("button");
        actions.className = "settings-actions";
        allow.textContent = label;
        skip.textContent = "Skip";
        actions.append(allow, skip);
        answer.textContent = question;
        answer.append(actions);
        log.scrollTop = log.scrollHeight;
        const approved = await new Promise(resolve => {
            allow.onclick = () => resolve(true);
            skip.onclick = () => resolve(false);
            signal.addEventListener("abort", () => resolve(false), {once: true});
        });
        signal.throwIfAborted();
        answer.textContent = "…";
        return approved;
    }

    async function capture(answer, transport, signal, nodes = [], names = ["Mix"]) {
        player.pause();
        answer.textContent = transport.loop?.enabled ? "Capturing A–B…" : "Recording audio…";
        const take = await transport.capture(signal, {nodes});
        take.names = names;
        return take;
    }

    async function hear(answer, transport, signal, nodes) {
        const names = nodes.map(id => {
            const output = transport.outputs.find(node => node.id === id);
            if (!output) throw Error("Unknown audio output.");
            return `${output.name || "Node"} (#${id})`;
        });
        const selection = names.length === 2 ? names.join(" and ") + " separately" : names[0] || "the mix";
        const loop = transport.loop?.enabled && transport.loop;
        const range = loop ? `A–B (${loop.from.toFixed(2)}–${loop.to.toFixed(2)} s)`
            : transport.rewind ? "up to 16 s from the start" : "up to 16 s from the playhead";
        const action = transport.playing ? "Send audio" : "Play & send";
        if (!await approve(answer, signal, `Send ${selection}, ${range}? Uses ${billing}.`, action)) return;
        return capture(answer, transport, signal, nodes, names.length ? names : undefined);
    }

    async function compareMixes({base, score, answer, signal}) {
        const {from, to} = base.loop;
        const range = from.toFixed(2) + "–" + to.toFixed(2) + " s";
        if (!await approve(answer, signal, `Play both versions, run the other Janet score locally and send both mixes (${range})? Uses ${billing}.`, "Compare & send")) return;
        player.pause();
        const originalFirst = base.active === base.source;
        const other = originalFirst ? score : base.source;
        const names = ["Original", "Draft"], urls = [];
        for (const source of [base.active, other]) {
            signal.throwIfAborted();
            if (draft.stale || state.activePath !== base.path || !state.loop?.enabled || state.loop.from !== from || state.loop.to !== to)
                throw Error("The score or loop changed. Compare again.");
            const index = source === score ? 1 : 0;
            answer.textContent = "Capturing " + names[index] + "…";
            if (source === other) {
                if (state.active !== base.active || !state.enabled || state.pending) throw Error("Playback changed. Compare again.");
                const failure = await draft.toggle(base);
                if (failure) throw failure;
                const deadline = performance.now() + 21000;
                while (state.pending) {
                    signal.throwIfAborted();
                    if (performance.now() > deadline) throw Error("Still waiting for the next grid.");
                    await new Promise(resolve => setTimeout(resolve, 75));
                }
            }
            const transport = await editor.transport(base, source);
            if (!transport.capture || !transport.loop?.enabled || transport.loop.from !== from || transport.loop.to !== to)
                throw Error("Both versions need the same active loop.");
            const take = await transport.capture(signal);
            if (Math.abs(take.from - from) > .0001 || Math.abs(take.to - to) > .0001)
                throw Error("The captured ranges differ. Compare again.");
            urls[index] = take.urls[0];
        }
        return {kind: "comparison", from, to, names, urls,
            versions: {original: await hash(base.source), draft: await hash(score)}};
    }

    async function listenTo(take, turn) {
        turn.take = take;
        player.add(turn.ask, take);
        return analyze(take, turn.answer, turn.signal);
    }

    async function prepare(turn, transport, mix) {
        const {answer, signal, base} = turn;
        const question = mix ? `Run the current Janet score locally, play and send the mix (active loop or up to 16 s)? Uses ${billing}.`
            : "Run the current Janet score locally to find audio outputs?";
        if (!await approve(answer, signal, question, mix ? "Prepare & send mix" : "Prepare")) return;
        answer.textContent = "Preparing score…";
        await transport.prepare();
        signal.throwIfAborted();
        return editor.transport(base);
    }

    async function submit(compareNow = false) {
        if (request || (compareNow ? compare.disabled || compare.hidden : send.disabled)) return;
        error("");
        if (!settings.modelName()) { editor.preferences.open("chat"); return; }
        const base = state, question = prompt.value.trim(), clip = audio.clip;
        const score = draft.source ?? base.source;
        const attached = [...selections.values()];
        const names = attached.length ? attached.map(item => item.name) : undefined;
        const selectedLines = draft.pending ? undefined : editor.selectedLines;
        if (clip && !clip.notesOnly && !settings.audio.available && !clip.analysis) {
            editor.preferences.open("chat");
            get("chat-audio").open = true;
            get("audio-key").focus();
            return;
        }
        player.pause();
        audio.pause();
        const controller = request = new AbortController();
        const ask = message(question || (compareNow ? "Compare original and draft" : clip?.name)), answer = message("…");
        const turn = {base, score, ask, answer, signal: controller.signal};
        ask.className = "question";
        prompt.value = "";
        update();
        try {
            const [connection, transport, content] = await Promise.all([
                settings.connection(), editor.transport(base, score), hash(score)
            ]);
            controller.signal.throwIfAborted();
            if (draft.pending && provider !== connection.id) throw Error("Keep or discard the draft before switching providers.");
            // Only the captured revision owns the node index, source line and parameter delta.
            const selectedSounds = [], selectedTakes = [];
            for (const {sound, take, revision} of attached) {
                const current = revision === transport.revision;
                if (take) {
                    const {from, to, text: janet} = take;
                    selectedTakes.push({from, to, janet, referenceOnly: current ? undefined : true});
                } else selectedSounds.push(current ? sound : {...sound, node: undefined, line: undefined, overrides: undefined});
            }
            const pluginChanges = await transport.pluginChanges?.(selectedSounds);
            controller.signal.throwIfAborted();
            const music = await transport.music?.();
            controller.signal.throwIfAborted();
            let analysis;
            if (compareNow) {
                const pair = await compareMixes(turn);
                if (!pair) {
                    ask.remove();
                    answer.remove();
                    if (!prompt.value) prompt.value = question;
                    return;
                }
                analysis = await listenTo(pair, turn);
            } else if (clip && !clip.notesOnly) analysis = await analyze(clip, answer, controller.signal);
            controller.signal.throwIfAborted();
            const requestText = [compareNow ? "Compare the original and draft mixes." : "", question, analysis?.speech].filter(Boolean).join("\n");
            const recording = compareNow ? {kind: "comparison", ...analysis} :
                analysis?.report || analysis?.rhythm ? {kind: clip.kind, from: clip.from, to: clip.to,
                    report: analysis.report, melody: analysis.melody, rhythm: analysis.rhythm} : undefined;
            if (clip) {
                ask.textContent = requestText;
                player.add(ask, clip);
                answer.textContent = "…";
            }
            if (names) {
                const label = document.createElement("small");
                for (const {take, name} of attached) {
                    if (label.childNodes.length) label.append(" · ");
                    label.append(take ? takeButton(take, name) : name);
                }
                ask.append(label);
            }
            const recent = connection.id === provider ? history.slice(-12) : [];
            const from = recent.length ? previous : undefined;
            const comparison = from && from.source !== score ? {
                id: from.id, content: from.content,
                diff: changes(from.source, score).join("\n")
            } : undefined;

            const listenUnavailable = compareNow ? "Use the supplied comparison." : !settings.audio.available ? "Configure Audio in Settings → Chat."
                : clip?.kind === "mix" ? "Use the attached mix."
                : transport.unavailable;
            const activeVersion = draft.pending && state.activePath === base.path && !state.pending
                ? state.active === score ? "draft" : state.active === base.source ? "original" : undefined
                : undefined;
            const context = {
                file: base.path.split(/[\\/]/).at(-1), score, scoreHash: content, comparison,
                draft: draft.pending || undefined, activeVersion, selectedLines, pluginChanges, music,
                previewError: diagnostic(draft.failure, base.path), eventChanges: draft.report,
                selectedSounds: selectedSounds.length ? selectedSounds : undefined,
                selectedTakes: selectedTakes.length ? selectedTakes : undefined,
                reference: editor.preferences.reference(score, requestText),
                playheadSeconds: transport.time, loop: transport.loop ?? undefined, request: requestText,
                audio: recording, audioOutputs: listenUnavailable ? undefined : transport.outputs, listenUnavailable
            };
            const {text, source} = await agentReply(context, recent, transport, {
                stream: (messages, tools) => stream(connection, messages, turn.signal, answer, tools),
                prepare: mix => prepare(turn, transport, mix),
                listen: async (current, nodes, approved) => {
                    const take = approved ? await capture(answer, current, turn.signal) :
                        await hear(answer, current, turn.signal, nodes);
                    if (take) return listenTo(take, turn);
                },
                compare: !compareNow && clip?.kind !== "mix" && canCompare(base) ? async () => {
                    const pair = await compareMixes(turn);
                    if (pair) return listenTo(pair, turn);
                } : undefined
            });
            const changed = source && source !== score;
            const showDiff = draft.comparing;
            if (changed && draft.pending && !await draft.dismiss(true))
                throw Error("Could not restore the original score. The previous draft is still open.");
            controller.signal.throwIfAborted();
            const response = text || (changed ? "Proposed score" : "No changes.");
            formatReply(answer, response);
            provider = connection.id;
            previous = {source: score, content};
            const {take} = turn;
            const playback = !compareNow && take ? {...take.analysis, scoreHash: content, outputs: take.names} : undefined;
            const contentText = recording || playback || names ?
                JSON.stringify({request: requestText, attachments: names, audio: recording, playback}) : requestText;
            const assistant = {role: "assistant", content: response};
            history = [...recent, {role: "user", content: contentText}, assistant];
            if (clip) audio.clear();
            for (const item of attached) if (selections.get(item.id) === item) {
                selections.delete(item.id);
                item.chip.remove();
            }
            if (changed) {
                proposed = source !== base.source ? assistant : undefined;
                const title = answer.textContent.split("\n")[0] || "AI edit";
                if (proposed) draft.show(base, source, () => editor.keep(source, base.source, title), showDiff,
                    {loop: transport.loop, focus: base.selection});
            }
            log.scrollTop = log.scrollHeight;
        } catch (cause) {
            if (request !== controller) return;
            // The captured outputs are still useful if the final response fails.
            if (!turn.take) {
                player.pause();
                ask.remove();
            }
            answer.remove();
            if (!prompt.value) prompt.value = question;
            if (!controller.signal.aborted) error(cause instanceof SyntaxError ? "Invalid chat response." : cause.message);
        } finally {
            if (request === controller) { request = undefined; update(); }
        }
    }

    get("chat-settings").onclick = () => editor.preferences.open("chat");
    compare.onclick = () => submit(true);
    fix.onclick = () => {
        if (audio.clip || selections.size) return;
        if (!prompt.value.trim()) prompt.value = "Fix the preview error, keeping the musical intent.";
        update();
        submit();
    };
    function unsaved() {
        return !!audio.clip || audio.busy || [...selections.values()].some(item => item.take);
    }
    get("chat-clear").onclick = () => {
        if (!unsaved() || confirm("Clear chat and discard unsent recordings?")) clear();
    };
    prompt.oninput = update;
    prompt.onkeydown = event => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
            event.preventDefault();
            if (draft.pending && (event.ctrlKey || event.metaKey)) {
                if (!event.repeat) get("listen").click();
            } else submit();
        }
    };
    get("chat-form").onsubmit = event => { event.preventDefault(); submit(); };
    cancel.onclick = () => request?.abort();
    return {
        clear, attachSound, attachTake,
        get pending() { return !!request || draft.pending; },
        get unsaved() { return unsaved() || draft.pending; },
        status(value) { state = value; return update(); }
    };
}
