import {destination} from "./files.js";

export const saveLabel = "Save", saveTitle = "Save · Ctrl+S · Save As · Ctrl+Shift+S";

async function writeChat(op, value, slot = "") {
    if (await webui.call("chatSettings", op, value, slot) !== "ok") throw Error("Chat storage unavailable.");
}

let stream;
const decoder = new TextDecoder();
window.chatgptDelta = bytes => stream?.(JSON.parse(decoder.decode(bytes)));

async function chatgpt(request, signal, emit) {
    if (request === "usage") return webui.call("chatgpt", "usage");
    if (stream) throw Error("ChatGPT is busy.");
    signal.throwIfAborted();
    const cancel = () => webui.call("chatgpt", "cancel").catch(() => {});
    signal.addEventListener("abort", cancel, {once: true});
    stream = delta => { if (!signal.aborted) emit?.(delta); };
    try {
        const reply = JSON.parse(await webui.call("chatgpt", JSON.stringify(request)));
        signal.throwIfAborted();
        if (reply.error) throw Error(reply.error);
        return reply;
    } finally {
        stream = undefined;
        signal.removeEventListener("abort", cancel);
    }
}

export const chatStore = {
    chatgpt,
    label: "Save in keyring",
    load: async () => JSON.parse(await webui.call("chatSettings", "load")),
    save: settings => writeChat("save", JSON.stringify(settings)),
    remember: (slot, url, key) => writeChat("remember", url + "\n" + key, slot),
    forget: slot => writeChat("forget", "", slot),
    key: (slot, url) => webui.call("chatSettings", "key", url, slot)
};

export async function connect() {
    // The bridge creates its socket at DOMContentLoaded; readiness is separate from script loading.
    for (let attempt = 0; ; ++attempt) {
        try { await command("status"); break; }
        catch (error) {
            if (attempt === 30) throw error;
            await new Promise(resolve => setTimeout(resolve, 100));
        }
    }
    if (!webui.windowAction) return; // --serve uses the browser's window.
    const drag = document.getElementById("window-drag");
    drag.hidden = document.getElementById("window-controls").hidden = false;
    document.getElementById("minimize").onclick = () => webui.windowAction("minimize");
    document.getElementById("maximize").onclick = drag.ondblclick = () => webui.windowAction("maximize");
    document.getElementById("window-close").onclick = () => window.dispatchEvent(new Event("close-request"));
}

export async function command(op, ...args) {
    if (op === "message") args[2] = args[2].map(byte => byte.toString(16).padStart(2, "0")).join("");
    if (op === "controls") args[1] = args[1].join(",");
    const reply = JSON.parse(await webui.call("command", op, ...args));
    const state = reply.state;
    if (state?.view?.score) state.view.score.controlRevision = state.controlRevision;
    return {...reply, ...state, ...state?.view, error: reply.error || state?.view?.error || ""};
}

export function uiUrl(node, revision, id) {
    return new URL(`/perone/${revision}/${id}/${node.product.ui.web}`, location.href).href;
}

export async function exportPreset(request, name, text) {
    const path = await destination(name, "Export preset");
    if (path) await request("preset-file", path, text);
}

async function versionCommand(...args) {
    const reply = JSON.parse(await webui.call("versions", ...args));
    if (reply.error) throw Error(reply.error);
    return reply;
}

export const versionStore = {
    remove: (doc, id) => versionCommand("remove", doc, id),
    path: async path => (await versionCommand("path", path)).text,
    list: async doc => (await versionCommand("list", doc)).versions.map(text => JSON.parse(text)),
    read: async (doc, content) => (await versionCommand("read", doc, content)).text,
    async write(doc, row, source) {
        // Publish the entry only when its score is available.
        if (source !== undefined) await versionCommand("store", doc, row.content, source);
        await versionCommand("record", doc, row.id, JSON.stringify(row));
    }
};

export async function analyzeFrames(input, output) {
    const bytes = atob(await webui.analyzeAudio(new Uint8Array(input.buffer, input.byteOffset, input.byteLength)));
    if (bytes.length !== output.byteLength) throw Error("Cannot analyze audio.");
    const view = new Uint8Array(output.buffer, output.byteOffset, output.byteLength);
    for (let i = 0; i < bytes.length; i++) view[i] = bytes.charCodeAt(i);
}

// --serve has no recordMic binding. Its microphone belongs to the browser.
export function microphone() {
    if (!webui.recordMic) return;
    return webui.recordMic("start").then(ok => {
        if (!ok) throw Error("Cannot open the default microphone.");
        return async cancel => {
            const wav = await webui.recordMic(cancel ? "cancel" : "stop");
            if (!cancel && !wav) throw Error("No microphone audio captured.");
            if (!cancel) return "data:audio/wav;base64," + wav;
        };
    });
}
