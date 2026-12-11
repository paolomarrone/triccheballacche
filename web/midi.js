// The browser owns device permissions and ports. Audio only sees the common C queues.
export function midiDevices(getPlayer, fail) {
    let access, timer, running = false;
    const inputs = new Map(), outputs = new Map();
    const key = port => `${port.type}:${port.id}`;
    const routes = port => port.type === "input" ? inputs : outputs;

    function panic(port) {
        port.clear();
        for (let channel = 0; channel < 16; ++channel)
            for (const cc of [64, 120, 123]) port.send([0xb0 | channel, cc, 0]);
    }
    function stop() {
        running = false;
        clearInterval(timer);
        let failure;
        for (const port of outputs.keys()) {
            if (port.state !== "connected") continue;
            try { panic(port); }
            catch (error) { failure ||= error; }
        }
        if (failure) throw failure;
    }
    function failed(error) {
        try { stop(); }
        catch (cleanup) { error = new AggregateError([error, cleanup], `${error}; ${cleanup}`); }
        fail(error);
    }
    function start() {
        if (running) return;
        running = true;
        if (!outputs.size) return;
        timer = setInterval(() => {
            try {
                const player = getPlayer();
                if (!player?.active) return;
                for (const packet of player.readMidi()) {
                    const latency = player.context.baseLatency + (player.context.outputLatency || 0);
                    const at = performance.now() + Math.max(0, packet.time - player.audioTime + latency) * 1000;
                    for (const [port, node] of outputs)
                        if (node === packet.node && port.state === "connected") port.send(packet.data, at);
                }
            } catch (error) { failed(error); }
        }, 2);
    }
    function release(port) {
        const links = routes(port), node = links.get(port);
        if (!links.delete(port)) return;
        if (port.type === "input") port.onmidimessage = null;
        else if (![...outputs.values()].includes(node)) getPlayer()?.captureMidi(node, false);
    }
    function disconnected({port}) {
        if (port.state !== "disconnected" || !routes(port).has(port)) return;
        // The port may already be absent from MIDIAccess. Close it to cancel automatic reopening.
        try { release(port); }
        catch (error) { failed(error); return; }
        failed(Error(`MIDI device disconnected: ${port.name}`));
        port.close().catch(fail);
    }
    async function ports() {
        if (!access) {
            if (!navigator.requestMIDIAccess) throw Error("This browser does not support Web MIDI");
            access = await navigator.requestMIDIAccess({sysex: true});
            access.onstatechange = disconnected;
        }
        return [...access.inputs.values(), ...access.outputs.values()].filter(p => p.state === "connected");
    }
    async function list() {
        return {devices: (await ports()).map(p => ({
            id: key(p), name: p.name, input: p.type === "input", node: routes(p).get(p) ?? -1
        }))};
    }
    async function connect(id, node) {
        const port = (await ports()).find(p => key(p) === id);
        if (!port || !Number.isInteger(node) || node < -1) throw Error("Invalid MIDI connection");
        // Publish a route only once the device accepted the operation.
        if (node < 0) await port.close();
        else await port.open();
        release(port);
        if (node < 0) return list();
        if (port.state !== "connected") throw Error(`MIDI device disconnected: ${port.name}`);
        if (port.type === "input") {
            port.onmidimessage = event => {
                if (!running) return;
                try {
                    const player = getPlayer();
                    if (player?.active) player.midi(node, event.data);
                } catch (error) { failed(error); }
            };
        } else getPlayer().captureMidi(node, true);
        routes(port).set(port, node);
        return list();
    }
    async function detach() {
        let failure;
        try { stop(); }
        catch (error) { failure = error; }
        for (const port of [...inputs.keys(), ...outputs.keys()]) {
            try { release(port); }
            catch (error) { failure ||= error; }
            try { await port.close(); }
            catch (error) { failure ||= error; }
        }
        if (failure) throw failure;
    }
    return {list, connect, stop, start, detach};
}
