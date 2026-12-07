import {preparePlayer, prepareScore, attachPlayer, closePlayer} from "../web/player.js";

const check = (ok, message) => { if (!ok) throw Error(message); };
async function rejects(promise, pattern) {
    try { await promise; } catch (error) {
        check(pattern.test(String(error)), "Unexpected error: " + error);
        return;
    }
    throw Error("Expected failure: " + pattern);
}

export async function testPlayerLifecycle(host) {
    const freePlayer = host._player_free, freeScore = host._web_score_free;
    const NativeNode = globalThis.AudioWorkletNode;
    let players = 0, scores = 0, fault, interruptedClose;
    host._player_free = pointer => {
        const context = host.emscriptenGetAudioObject(host._player_context(pointer));
        check(context.state === "closed", "C memory released before the audio context stopped");
        freePlayer(pointer);
        players++;
    };
    host._web_score_free = pointer => { freeScore(pointer); scores++; };
    globalThis.AudioWorkletNode = class extends NativeNode {
        constructor(context, name, options) {
            super(context, name, options);
            if (name === "perone-setup") {
                const post = this.port.postMessage.bind(this.port);
                this.port.postMessage = message => {
                    if (message.type === "seek" && fault === "seek-close") interruptedClose = closePlayer(host);
                    if (message.type === "close" && fault === "send") throw Error("injected send failure");
                    if (message.type === "close" && fault === "drop") return;
                    post(message);
                };
            }
        }
    };
    const open = (path = "test/playback.janet") => preparePlayer(host, path, 48000);
    const clean = count => {
        check(players === count && scores === count, "Resources were not released exactly once");
        check(host.perone.instances.size === 0 && host.perone.remote.size === 0 && host.perone.planned.size === 0,
            "DSP handles remain owned");
    };
    try {
        let player = await open();
        await player.control("watch", 0, true);
        const snapshots = await player.controls([0]);
        check(snapshots.length === 1 && snapshots[0].values.length > 0 && !snapshots[0].error,
            "A batch must return the watched plugin's values");
        for (const id of [-1, .5, NaN, Infinity, 4294967296])
            await rejects(Promise.resolve().then(() => player.controls([id])), /Invalid plugin node/);
        await player.control("watch", 0, false);
        const detached = await player.controls([0]);
        check(detached[0].error, "A detached plugin reports an error inside the batch");
        await player.context.close(); // A caller/browser can close the context before the player.
        await player.close();
        await player.close();
        clean(1);

        player = await open();
        await player.start();
        player.context.suspend = () => Promise.reject(Error("injected suspend failure"));
        await rejects(player.close(), /suspend failure/);
        clean(2); // Closing the context still makes it safe to release C memory.

        player = await open("test/schedule.janet");
        await player.start();
        const close = player.context.close.bind(player.context);
        player.context.close = () => Promise.reject(Error("injected context close failure"));
        await rejects(player.close(), /resources retained/);
        check(players === 2 && scores === 2, "Memory must remain valid until context closure is confirmed");
        await rejects(open(), /current player/);
        await rejects(player.start(), /closing or closed/);
        let processorFailed = false;
        player.node.addEventListener("processorerror", () => { processorFailed = true; });
        await player.context.resume(); // Even an external resume must not access already released DSPs.
        await new Promise(resolve => setTimeout(resolve, 20));
        check(!processorFailed, "The callback used a DSP after teardown began");
        player.context.close = close;
        await player.close();
        clean(3);

        for (const [mode, pattern] of [["send", /send failure/], ["drop", /timed out/]]) {
            player = await open();
            fault = mode;
            await rejects(player.close(), pattern);
            fault = null;
        }
        clean(5);

        // Cancellation waits for the asynchronous miniaudio initialization before touching C state.
        const preparing = rejects(open(), /preparation cancelled/);
        await closePlayer(host);
        await preparing;
        clean(6);

        // A failed preparation returns no player: the host-level close must allow a later retry.
        const getObject = host.emscriptenGetAudioObject, release = host.perone.releasePrepared;
        let failedContext, originalClose;
        host.emscriptenGetAudioObject = handle => {
            const object = getObject(handle);
            if (object instanceof AudioContext && !failedContext) {
                failedContext = object;
                originalClose = object.close.bind(object);
                object.close = () => Promise.reject(Error("injected context close failure"));
            }
            return object;
        };
        host.perone.releasePrepared = () => { throw Error("injected preparation failure"); };
        try {
            await rejects(open(), /preparation failure.*resources retained/);
            check(players === 6 && scores === 6, "Failed preparation released live memory");
        } finally {
            host.emscriptenGetAudioObject = getObject;
            host.perone.releasePrepared = release;
            if (failedContext) failedContext.close = originalClose;
        }
        await closePlayer(host);
        clean(7);
        player = await open();
        await player.close();
        clean(8);

        // Standalone callers can take a projection and retain it across player teardown.
        player = await preparePlayer(host, "test/schedule.janet", 48000,
            host.FS.readFile("test/schedule.janet", {encoding: "utf8"}));
        await player.start();
        const view = player.takeView();
        check(view && !player.takeView(), "Projection ownership must transfer exactly once");
        check(player.time >= 0, "Player must publish its rendered time");
        try {
            await player.close();
            clean(9);
            const pointer = host.ccall("score_view_json", "number",
                ["number", "number", "string", "number", "number", "number", "number", "number", "number"],
                [view, 1, "score", 0, 0, 0, 0, 0, 0]);
            check(pointer, "Cannot query the retained projection");
            try { check(JSON.parse(host.UTF8ToString(pointer)).score.tracks.length > 0, "View was lost with its player"); }
            finally { host._free(pointer); }
        } finally { host._view_free(view); }

        // A close between the worklet seek request and its reply must prevent later C calls.
        player = await open();
        await player.pause();
        fault = "seek-close";
        try {
            await rejects(player.seek(0), /closing or closed/);
            await interruptedClose;
            clean(10);
        } finally { fault = null; }

        // The shared transport owns its projection and borrows audio only until confirmed closure.
        const transport = host._transport_new();
        check(transport, "Cannot allocate transport");
        try {
            const state = () => {
                const pointer = host.ccall("transport_json_web", "number",
                    ["number", "string", ...Array(7).fill("number")], [transport, "score", 0, 0, 0, 0, 0, 0, 0]);
                check(pointer, "Cannot query transport");
                try { return JSON.parse(host.UTF8ToString(pointer)); }
                finally { host._free(pointer); }
            };
            player = await preparePlayer(host, "test/schedule.janet", 48000,
                host.FS.readFile("test/schedule.janet", {encoding: "utf8"}));
            await player.start();
            player.publish(transport);
            check(!player.takeView(), "Published projection still owned by player");
            check(state().playing && state().prepared && state().revision === 1, "Run was not published");
            await player.pause();
            check(!state().playing && state().prepared, "Stop lost the session");
            await player.stop();
            check(!player.active && player.context.state === "suspended", "Stop enabled a disabled engine");
            await player.seek(.01);
            check(state().time === .01, "Seek did not update transport");
            await player.start();
            const close = player.context.close.bind(player.context);
            player.context.close = () => Promise.reject(Error("injected context close failure"));
            await rejects(player.close(), /resources retained/);
            check(state().prepared && !state().playing, "Failed closure did not retain a stopped session");
            player.context.close = close;
            await player.close();
            clean(11);
            const final = state();
            check(!final.prepared && !final.playing && final.revision === 1 && final.view.score.tracks.length > 0,
                "Closure did not detach audio and preserve the visible score");
        } finally {
            await closePlayer(host);
            host._transport_free_web(transport);
        }

        // Closing the editor releases the candidate even when the previous context needs a retry.
        player = await open();
        await attachPlayer(host, prepareScore(host, "test/playback.janet", 48000), player);
        const closePrevious = player.context.close.bind(player.context);
        player.context.close = () => Promise.reject(Error("injected context close failure"));
        try {
            await rejects(closePlayer(host), /resources retained/);
            check(players === 12 && scores === 12, "Candidate leaked after the previous player failed to close");
        } finally {
            player.context.close = closePrevious;
            await closePlayer(host);
        }
        clean(13);
    } finally {
        fault = null;
        try { await closePlayer(host); } finally {
            globalThis.AudioWorkletNode = NativeNode;
            host._player_free = freePlayer;
            host._web_score_free = freeScore;
        }
    }
}
