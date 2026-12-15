// One UI's parameter/message exchange. The panel owns its factory and lifetime;
// this object owns edits, gestures and feedback, independently of the DOM or backend.
import {parameterClamp} from "./parameters.js";

export function pluginControls(product, request, fail) {
    const edits = new Map(), gestures = new Set(), messages = [];
    const changes = product.parameters.map(() => 0), uninitialized = new Set(changes.keys());
    const received = [];
    let ui, closed = false, sending;

    async function flush() {
        try {
            while (!closed && (edits.size || messages.length)) {
                for (const index of [...edits.keys()]) {
                    if (closed) return;
                    const value = edits.get(index);
                    // Keep the index pending for feedback. A new edit replaces the in-flight marker.
                    edits.set(index, null);
                    try { await request("parameter", index, value); }
                    finally { if (edits.get(index) === null) edits.delete(index); }
                }
                if (!closed && messages.length) await request("message", messages.shift());
            }
        } catch (error) {
            if (!closed) fail(error);
            return error;
        } finally { sending = undefined; }
    }

    function send(op, ...args) {
        if (closed) return;
        if (op === "parameter") {
            const [index, value] = args;
            ++changes[index]; edits.set(index, value);
            // Fresh automation may restore the value from before this edit.
            received[index] = undefined;
        } else if (messages.length < 64) messages.push(args[0]);
        else { fail(Error("UI message queue full")); return; }
        if (ui && !sending) sending = flush();
    }

    function parameter(index, value) {
        if (closed) return;
        const p = product.parameters[index];
        if (!Number.isInteger(index) || !p || p.direction !== "input" || !Number.isFinite(value)) {
            fail(Error("Invalid UI parameter")); return;
        }
        send("parameter", index, parameterClamp(p, value));
    }

    return {
        values: received,
        callbacks: {product,
            set_parameter_begin(index, value) { if (!closed) { gestures.add(index); parameter(index, value); } },
            set_parameter: parameter,
            set_parameter_end(index, value) { if (!closed) { parameter(index, value); gestures.delete(index); } },
            msg_write(bytes) {
                if (closed) return;
                if (!(bytes instanceof Uint8Array) || !product.messaging?.uiToDspSize || bytes.length > product.messaging.uiToDspSize) {
                    fail(Error("Invalid UI message")); return;
                }
                send("message", Array.from(bytes));
            }},
        attach(view) {
            if (closed) return;
            ui = view;
            if (!sending && (edits.size || messages.length)) sending = flush();
        },
        async poll(read) {
            if (!ui || closed) return false;
            const before = changes.slice(), pending = new Set(edits.keys());
            try {
                const data = await read();
                if (closed) return false;
                if (data.error) throw Error(data.error);
                for (const [index, value] of data.values.entries()) {
                    if (closed) return false;
                    // Deliver only feedback taken after the latest local edit.
                    if (Number.isFinite(value) && !gestures.has(index) && !pending.has(index) &&
                        !edits.has(index) && changes[index] === before[index]) {
                        if (received[index] !== value) ui.set_parameter?.(index, value);
                        received[index] = value;
                        uninitialized.delete(index);
                    }
                }
                for (const bytes of data.messages) {
                    if (closed) return false;
                    ui.msg_in?.(new Uint8Array(bytes));
                }
                return !closed && !uninitialized.size;
            } catch (error) { if (!closed) fail(error); return false; }
        },
        async flush() {
            if (closed) throw Error("Plugin view closed");
            const error = await sending;
            if (error) throw error;
        },
        close() {
            // Queue the last value of each gesture before the panel detaches the UI.
            if (ui) for (const [index, value] of edits)
                if (value !== null) request("parameter", index, value).catch(fail);
            closed = true; ui = undefined; edits.clear(); messages.length = 0;
        }
    };
}
