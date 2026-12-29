import {transcribe} from "./analysis.js";

const formats = {wav: "audio/wav", mp3: "audio/mpeg", m4a: "audio/mp4", webm: "audio/webm", ogg: "audio/ogg"};

function audioURL(blob, type) {
    if (!Object.values(formats).includes(type)) throw Error("Choose WAV, MP3, M4A, WebM or Ogg audio.");
    if (!blob.size || blob.size > 32 * 1024 * 1024) throw Error("Choose a nonempty audio clip up to 32 MiB.");
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = () => reject(Error("Cannot read audio."));
        reader.readAsDataURL(blob.slice(0, blob.size, type));
    });
}

// No speech processing. Keep the pitches, transients and background sound.
async function browserMicrophone(task) {
    if (!navigator.mediaDevices?.getUserMedia || !window.MediaRecorder)
        throw Error("Recording needs microphone access on HTTPS or localhost.");
    const stream = await navigator.mediaDevices.getUserMedia({
        audio: {echoCancellation: false, noiseSuppression: false, autoGainControl: false}
    });
    const close = () => stream.getTracks().forEach(track => track.stop());
    if (task.signal.aborted) return close;
    try {
        const mimeType = ["audio/webm;codecs=opus", "audio/mp4", "audio/ogg;codecs=opus"]
            .find(type => MediaRecorder.isTypeSupported(type));
        if (!mimeType) throw Error("No supported microphone format.");
        const recorder = new MediaRecorder(stream, {mimeType}), chunks = [];
        const stopped = new Promise(resolve => {
            // The input can disappear before the user presses Stop.
            recorder.onstop = recorder.onerror = event => {
                resolve(event.type === "stop");
                task.finish?.();
            };
        });
        recorder.ondataavailable = event => chunks.push(event.data);
        recorder.start();
        return async cancel => {
            try {
                if (recorder.state !== "inactive") recorder.stop();
            } finally { close(); }
            if (cancel) return;
            if (!await stopped) throw Error("Microphone recording failed.");
            return audioURL(new Blob(chunks), mimeType.split(";")[0]);
        };
    } catch (error) {
        close();
        throw error;
    }
}

export function attachment(editor, update, error, pauseReplay) {
    const get = id => document.getElementById(id);
    const mic = get("chat-mic"), file = get("chat-file"), input = get("chat-file-input"), mix = get("chat-mix");
    const panel = get("attachment"), preview = get("clip-preview"), label = get("clip-name");
    const stop = get("clip-stop"), remove = get("clip-remove");
    const notes = get("clip-notes"), prompt = get("prompt");
    let clip, job, state, pressed;

    function clear() {
        // Keep the device reserved until prepare() finishes closing it.
        job?.abort();
        clip = undefined;
        preview.pause();
        preview.removeAttribute("src");
        preview.load();
        update();
    }
    function status(current, {blocked, sending, canCapture}) {
        state = current;
        const recording = job?.kind === "microphone" && !job.signal.aborted;
        mic.setAttribute("aria-pressed", String(recording));
        mic.disabled = blocked || !!clip || (!!job && !recording);
        file.disabled = blocked || !!clip || !!job;
        mix.disabled = file.disabled || !canCapture;
        panel.hidden = sending || (!clip && (!job || job.signal.aborted));
        preview.hidden = !clip;
        notes.hidden = !clip || clip.kind === "mix" || !!clip.notesOnly;
        notes.disabled = blocked || !!job;
        get("clip-billing").hidden = !clip || !!clip.analysis || !!clip.notesOnly;
        remove.disabled = blocked;
        stop.hidden = !job?.finish;
    }
    async function prepare(kind, name, read) {
        if (clip || job) return;
        pauseReplay();
        error("");
        const task = job = new AbortController();
        task.kind = kind;
        label.textContent = name;
        update();
        try {
            const result = await read(task);
            if (task.signal.aborted) return;
            clip = {kind, name, ...result};
            label.textContent = kind === "mix" ? `Mix · ${clip.from.toFixed(2)}–${clip.to.toFixed(2)} s` : clip.name;
            preview.src = clip.urls[0];
        } catch (cause) {
            if (!task.signal.aborted) error(cause.message);
        } finally {
            if (task === job) { job = undefined; update(); }
        }
    }

    function record() {
        if (job) {
            if (job.finish) job.finish();
            else clear();
            return;
        }
        prepare("microphone", "Opening microphone…", async task => {
            const finish = await (editor.microphone() || browserMicrophone(task));
            if (task.signal.aborted) return finish(true);
            const start = performance.now();
            const tick = () => {
                const seconds = Math.floor((performance.now() - start) / 1000);
                label.textContent = `Recording · ${seconds} s`;
                if (seconds >= 60) task.finish();
            };
            const stopped = new Promise(resolve => {
                task.finish = resolve;
                task.signal.addEventListener("abort", resolve, {once: true});
            });
            tick();
            update();
            const timer = setInterval(tick, 250);
            await stopped;
            clearInterval(timer);
            const duration = (performance.now() - start) / 1000;
            return {name: "Microphone", duration, urls: [await finish(task.signal.aborted)]};
        });
    }
    mic.onpointerdown = event => {
        if (event.button || !event.isPrimary) return;
        mic.setPointerCapture(event.pointerId);
        pressed = job ? undefined : performance.now();
        record();
    };
    mic.onpointerup = () => {
        if (pressed !== undefined && performance.now() - pressed >= 350 && job) record();
        pressed = undefined;
    };
    mic.onpointercancel = () => { if (job) clear(); };
    mic.onclick = event => { if (!event.detail) record(); }; // Keyboard or assistive technology.
    file.onclick = () => input.click();
    input.onchange = () => {
        const selected = input.files[0];
        input.value = "";
        if (selected) prepare("file", selected.name, async () => ({
            urls: [await audioURL(selected, formats[selected.name.split(".").pop().toLowerCase()])]
        }));
    };
    mix.onclick = () => prepare("mix", "Recording mix…", async task => {
        const transport = await editor.transport(state, state.active);
        if (!transport.capture) throw Error("The score changed. Try again.");
        let finish = false;
        if (transport.loop?.enabled) label.textContent = "Capturing A–B…";
        else task.finish = () => { finish = true; };
        update();
        const take = await transport.capture(task.signal, {finish: () => finish});
        return {...take, name: "Mix"};
    });
    stop.onclick = () => job?.finish();
    notes.onclick = async () => {
        const task = job = new AbortController();
        const original = label.textContent;
        label.textContent = "Finding notes…";
        error("");
        update();
        try {
            const {melody: rows} = await transcribe(clip.urls[0], editor.analyzeFrames, task.signal);
            task.signal.throwIfAborted();
            if (!rows.length) throw Error("No steady pitches found. Try humming one note at a time.");
            const data = rows.map(row => "[" + row.join(" ") + "]").join("\n ");
            prompt.value += (prompt.value ? "\n" : "") + "# Melody [start seconds, duration seconds, MIDI pitch, velocity]\n[" + data + "]";
            clip.notesOnly = true;
            label.textContent = "Notes in message · audio stays local";
            prompt.focus();
        } catch (cause) {
            label.textContent = original;
            if (!task.signal.aborted) error(cause.message);
        } finally {
            if (task === job) { job = undefined; update(); }
        }
    };
    preview.onplay = pauseReplay;
    preview.ondurationchange = () => {
        if (clip && Number.isFinite(preview.duration)) clip.duration = preview.duration;
    };
    remove.onclick = clear;
    const dismiss = () => {
        if (job) clear();
        else preview.pause();
    };
    get("chat").addEventListener("close", dismiss);
    document.addEventListener("visibilitychange", () => { if (document.hidden) dismiss(); });
    return {
        clear, status, pause: () => preview.pause(),
        get clip() { return clip; },
        get busy() { return !!job && !job.signal.aborted; }
    };
}
