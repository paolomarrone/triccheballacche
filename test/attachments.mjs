import assert from "node:assert/strict";

// The browser encodes a real oscillator, never a hardware input. Only the API
// response is simulated. The native --serve client must use that browser too.
export async function attachments({call, click, wait, evaluate, set, ask, last}) {
    const ready = '!document.querySelector("#clip-preview").hidden && !document.querySelector("#send").disabled';
    let sent = await evaluate("recordings.length");
    async function checkSent(requests = 0) {
        await wait('document.querySelector("#cancel").hidden');
        assert(await evaluate('document.querySelector("#attachment").hidden'), await evaluate('document.querySelector("#chat-error").textContent'));
        sent += requests;
        assert.equal(await evaluate("recordings.length"), sent);
    }
    async function inspect(...views) {
        await evaluate(`window.inspections = ${JSON.stringify(views)}.map(view => ({
            view, from: 0, to: null, lowHz: 0, highHz: 8000
        }))`);
    }
    async function attach(index, name) {
        await evaluate(`{
            const input = document.querySelector("#chat-file-input"), files = new DataTransfer();
            const data = ${index} < 0 ? "broken" : atob(recordings[${index}].input[0].content[0].audio_url.split(",")[1]);
            files.items.add(new File([Uint8Array.from(data, c => c.charCodeAt(0))], "${name}"));
            input.files = files.files;
            input.dispatchEvent(new Event("change"));
        }`);
        await wait(ready);
    }
    const released = 'window.track?.readyState === "ended"';
    await evaluate(`{
        window.source = new AudioContext();
        const oscillator = source.createOscillator();
        oscillator.start();
        window.sound = () => {
            const output = source.createMediaStreamDestination();
            oscillator.connect(output);
            window.track = output.stream.getAudioTracks()[0];
            return output.stream;
        };
        navigator.mediaDevices.getUserMedia = () => new Promise(resolve => { window.grant = () => resolve(sound()); });
    }`);
    await click("#chat-mic");
    await wait("typeof grant === 'function'");
    await click("#clip-remove");
    await evaluate("grant(); navigator.mediaDevices.getUserMedia = async () => sound(); void 0");
    await wait(released);
    await click("#chat-mic");
    await wait('!document.querySelector("#clip-stop").hidden');
    await click("#chat-close");
    await wait(released);
    await click("#show-chat");
    await click("#chat-mic");
    await wait('!document.querySelector("#clip-stop").hidden');
    await new Promise(resolve => setTimeout(resolve, 200));
    await evaluate("track.stop()");
    await wait(ready);
    await click("#clip-remove");
    assert.equal(await evaluate("recordings.length"), 1);
    await set("#audio-effort", "xhigh");
    await evaluate(`inspections.push(
        {view: "measurements", from: .1, to: .35, lowHz: 400, highHz: 500},
        {view: "spectrogram", from: .35, to: null, lowHz: 0, highHz: 8000})`);

    const r = await evaluate('document.querySelector("#chat-mic").getBoundingClientRect().toJSON()');
    const press = type => call("Input.dispatchMouseEvent", {type, x: r.x + 10, y: r.y + 10, button: "left", clickCount: 1});
    await press("mousePressed");
    await wait('!document.querySelector("#clip-stop").hidden');
    await new Promise(resolve => setTimeout(resolve, 500));
    await press("mouseReleased");
    await wait(ready);
    await wait(released);
    assert.equal(await evaluate("recordings.length"), 1, "Recording alone is local");
    assert.match(await evaluate('document.querySelector("#clip-billing").textContent'), /1–3 paid OpenAI requests/);
    await click("#send");
    await checkSent(3);
    await click('.recording button[aria-label="Play Microphone"]');
    await wait('document.querySelector(\'.recording button[aria-label="Pause Microphone"]\')');
    const [initial, followup, final] = await evaluate("recordings.slice(1)");
    assert.equal(await evaluate("audioReads"), 1, "Both ranges share one decode");
    assert.deepEqual(initial.reasoning, {effort: "xhigh"});
    assert.deepEqual(initial.input[0].content.map(part => part.type), ["input_audio", "input_text"]);
    assert.equal(initial.tools[0].name, "inspect_audio");
    assert.deepEqual(followup.tools, initial.tools);
    assert.equal(followup.parallel_tool_calls, false);
    assert(!final.tools);
    for (const request of [followup, final]) {
        assert.equal(request.store, false);
        assert.deepEqual(request.reasoning, initial.reasoning);
        assert.deepEqual(request.text, initial.text);
    }
    assert.deepEqual(final.input.slice(0, followup.input.length), followup.input);
    assert.deepEqual(followup.input[0], initial.input[0]);
    assert.equal(followup.input[1].encrypted_content, "opaque");
    assert.equal(followup.input[2].name, "inspect_audio");
    const result = followup.input[3];
    assert.equal(result.type, "function_call_output");
    assert.equal(result.call_id, followup.input[2].call_id);
    const {rows, firstCenterSeconds} = JSON.parse(result.output[0].text);
    assert.equal(firstCenterSeconds, .105);
    assert(rows.length === 25 && rows.some(([hz, r, peak]) => Math.abs(hz - 440) < 1 && r > .9 && Math.abs(peak - 440) < 1));
    assert.equal(result.output.length, 1);
    const [reasoning, call2, image] = final.input.slice(followup.input.length);
    assert.equal(reasoning.encrypted_content, "opaque");
    assert.notEqual(call2.call_id, result.call_id);
    assert.equal(image.call_id, call2.call_id);
    assert.equal(image.type, "function_call_output");
    assert(image.output[0].image_url.startsWith("data:image/png;base64,"));
    assert(!last().tools?.some(t => t.function.name === "inspect_audio"));
    assert(!/data:image|opaque|firstCenterSeconds/.test(JSON.stringify(last())));
    assert.equal(last().context.audio.kind, "microphone");
    assert.equal(last().context.request, "Raddoppia il basso");
    assert.equal(last().context.audio.report, "Two short rising notes.");
    assert(last().context.audio.melody.some(row => row[2] === 69));
    assert.equal(last().context.audio.rhythm, undefined);
    assert(!JSON.stringify(last()).includes("data:audio"));
    await wait('!document.querySelector("#proposal").hidden');
    await click("#discard");
    await ask("question");
    await checkSent();
    const previous = last().messages.at(-3);
    assert.equal(previous.role, "user");
    assert.equal(JSON.parse(previous.content).audio.report, "Two short rising notes.");
    assert(!JSON.stringify(last()).includes("data:audio"));

    // A spoken request can ask for playback. Sending it only authorizes the microphone.
    await evaluate('window.voice = {speech: "Compare Keys with its input", music: "", beatbox: []}');
    await click("#chat-mic");
    await wait('!document.querySelector("#clip-stop").hidden');
    await new Promise(resolve => setTimeout(resolve, 200));
    await click("#clip-stop");
    await wait(ready);
    await click("#send");
    await wait('document.querySelector("#chat-log .settings-actions button")?.textContent === "Play & send"');
    assert(await evaluate('document.querySelector("#attachment").hidden'));
    assert.equal(await evaluate('document.querySelectorAll(".recording").length'), 3);
    assert.equal(last().context.audio, undefined);
    assert.equal(last().context.listenUnavailable, undefined);
    assert.equal(last().context.audioOutputs[1].name, "Keys");
    assert(last().tools.some(t => t.function.name === "listen"));
    assert.equal(await evaluate("recordings.length"), sent + 1);
    await click("#chat-log .settings-actions button:first-child");
    await checkSent(2);
    assert.deepEqual(JSON.parse(last().messages.at(-3).content).nodes, [1, 0]);
    assert.deepEqual(await evaluate('recordings.at(-1).input[0].content.map(p => p.type)'),
        ["input_audio", "input_audio", "input_text"]);
    await click("#play");
    await click("#rewind");
    await click('.recording button[aria-label="Play Keys (#1)"]');
    await wait('document.querySelector(\'.recording button[aria-label="Pause Keys (#1)"]\')');
    await click('.recording button[aria-label$="(#0)"]');
    await wait('document.querySelector(\'.recording button[aria-label$="(#0)"]\').ariaLabel.startsWith("Pause")');
    assert(await evaluate('document.querySelector(\'.recording button[aria-label="Play Keys (#1)"]\') !== null'));
    await click("#chat-close");
    await wait('!document.querySelector(\'.recording button[aria-label^="Pause"]\')');
    await click("#show-chat");
    assert.equal(await evaluate('document.querySelectorAll(".recording").length'), 5);
    assert.equal(await evaluate("recordings.length"), sent);
    await evaluate("source.close()");

    // Keep an editable melody while withholding the recording.
    await attach(1, "tone.webm");
    await click("#clip-notes");
    await wait('document.querySelector("#prompt").value.includes(" 69 ")');
    const melody = await evaluate('document.querySelector("#prompt").value.replace(" 69 ", " 67 ")');
    await set("#prompt", melody);
    await click("#send");
    await checkSent();
    assert.equal(last().context.request, melody);
    assert(!last().context.audio);
    await click("#discard");

    // The model can also stop after one inspection or revisit the same passage.
    await inspect("both");
    await attach(1, "tone.webm");
    await ask("question");
    await checkSent(2);
    assert.deepEqual(await evaluate('recordings.at(-1).input.at(-1).output.map(part => part.type)'), ["input_text", "input_image"]);
    assert(!/data:audio|data:image/.test(JSON.stringify(last())));

    await inspect("spectrogram", "measurements", "both");
    await attach(1, "tone.webm");
    await ask("question");
    await checkSent(3);
    assert.equal(await evaluate("inspections.length"), 1, "No third inspection");
    assert.deepEqual(await evaluate('recordings.at(-1).input.filter(i => i.type === "function_call_output").map(i => i.output[0].type)'),
        ["input_image", "input_text"]);

    // Cancel inside the second analysis. The report request must never leave the editor.
    await inspect("measurements", "spectrogram");
    const cancelled = await evaluate(`(async () => {
        const {analyzeAudio} = await import("./listen.js");
        const controller = new AbortController();
        const url = recordings[1].input[0].content[0].audio_url;
        try {
            await analyzeAudio("test", {kind: "file", urls: [url]}, controller.signal, "low", () => {
                if (!inspections.length) controller.abort();
            });
        } catch (error) { return error.name; }
    })()`);
    assert.equal(cancelled, "AbortError");
    sent += 2;
    assert.equal(await evaluate("recordings.length"), sent);

    await inspect("measurements");
    await attach(-1, "invalid.wav");
    await ask("question");
    await checkSent(2);
    assert.match(await evaluate("recordings.at(-1).input.at(-1).output"), /unavailable/);
    assert(!await evaluate("recordings.at(-1).tools"), "No retry on decode failure");
    await attach(0, "private-name.wav");
    await wait('document.querySelector("#clip-preview").duration === 2');
    await ask("truncated");
    await wait('document.querySelector("#chat-error").textContent.includes("connection closed")');
    await wait(ready);
    ++sent;
    assert.equal(await evaluate("recordings.length"), sent);
    await ask("question");
    await checkSent();
    assert.equal(last().context.audio.kind, "file");
    assert.equal(last().context.audio.report, "Short notes.");
    assert(!JSON.stringify(last()).includes("private-name"));
    await set('.recording input[aria-label="Seek private-name.wav"]', "1");
    await click('.recording button[aria-label="Play private-name.wav"]');
    await wait('document.querySelector(\'.recording input[aria-label="Seek private-name.wav"]\').valueAsNumber > 1');
    assert.equal(await evaluate("recordings.length"), sent);

    await click("#loop");
    await click("#chat-mix");
    await wait('!document.querySelector("#clip-stop").hidden');
    await wait('document.querySelector("#state").textContent === "Playing"');
    await new Promise(resolve => setTimeout(resolve, 350));
    await click("#clip-stop");
    await wait(ready);
    await wait('document.querySelector("#clip-preview").duration > 0');
    await ask("question");
    await checkSent(1);
    const {audio} = last().context;
    assert.equal(audio.kind, "mix");
    assert(audio.from >= 0 && audio.to > audio.from && audio.to - audio.from < 3);
    assert(!last().tools, "An attached mix already contains playback audio");
    await click("#play");
    await click("#rewind");
    await click("#loop");
}
