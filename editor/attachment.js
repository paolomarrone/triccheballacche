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

export function attachment(editor, update, error) {
    const get = id => document.getElementById(id);
    const mic = get("chat-mic"), file = get("chat-file"), input = get("chat-file-input"), mix = get("chat-mix");
    const panel = get("attachment"), preview = get("clip-preview"), label = get("clip-name");
    const stop = get("clip-stop"), remove = get("clip-remove");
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
    function status(current, busy) {
        state = current;
        const recording = job?.kind === "microphone" && !job.signal.aborted;
        mic.setAttribute("aria-pressed", String(recording));
        mic.disabled = busy || !!clip || (!!job && !recording);
        file.disabled = busy || !!clip || !!job;
        mix.disabled = file.disabled || !state.playing || state.pending || state.active !== state.source || state.activePath !== state.path;
        panel.hidden = !clip && (!job || job.signal.aborted);
        preview.hidden = !clip;
        get("clip-billing").hidden = !clip || !!clip.analysis;
        remove.disabled = busy;
        stop.hidden = !job?.finish;
    }
    async function prepare(kind, name, read) {
        if (clip || job) return;
        error("");
        const task = job = new AbortController();
        task.kind = kind;
        label.textContent = name;
        update();
        try {
            const result = await read(task);
            if (task.signal.aborted) return;
            clip = {kind, name, ...result};
            label.textContent = clip.name;
            preview.src = clip.url;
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
            return {name: "Microphone", url: await finish(task.signal.aborted)};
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
            url: await audioURL(selected, formats[selected.name.split(".").pop().toLowerCase()])
        }));
    };
    mix.onclick = () => prepare("mix", "Recording mix…", async task => {
        const transport = await editor.transport(state);
        if (!transport.capture) throw Error("Play the current score first.");
        let finish = false;
        if (transport.loop?.enabled) label.textContent = "Capturing A–B…";
        else task.finish = () => { finish = true; };
        update();
        const take = await transport.capture(task.signal, () => finish);
        return {...take, name: `Mix · ${take.from.toFixed(2)}–${take.to.toFixed(2)} s`};
    });
    stop.onclick = () => job?.finish();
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
