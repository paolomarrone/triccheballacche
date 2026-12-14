import {Perone} from "./perone.js";

export async function createHost(options = {}, factory) {
    factory ||= (await import("../build/web/offline.mjs")).default;
    const host = await factory(options);
    host.perone = new Perone(host);
    return host;
}

export function analyzeFrames(host, input, output, count) {
    const pcm = host._malloc(input.byteLength);
    if (!pcm) throw Error("Out of memory");
    let result;
    try {
        host.HEAPF32.set(input, pcm / 4);
        result = host._analyze_frames(pcm, count);
        if (!result) throw Error("Cannot analyze audio.");
        output.set(host.HEAPF32.subarray(result / 4, result / 4 + output.length));
    } finally {
        if (result) host._free(result);
        host._free(pcm);
    }
}

export function checkedText(source) {
    const bytes = typeof source === "string" ? new TextEncoder().encode(source) : source;
    if (!(bytes instanceof Uint8Array) || bytes.length > 8 * 1024 * 1024 || bytes.includes(0))
        throw Error("Score must be text without NUL bytes, at most 8 MiB");
    if (typeof source === "string") return source;
    try { return new TextDecoder("utf-8", {fatal: true}).decode(bytes); }
    catch { throw Error("Score must be valid UTF-8"); }
}

export function readScore(host, path) {
    let bytes;
    try { bytes = host.FS.readFile(host.perone.path(path)); }
    catch { throw Error("File missing from the web project: " + path); }
    return checkedText(bytes);
}

// Files are supplied by the caller. Janet reads metadata and imports from this filesystem.
export async function addFile(host, path, bytes) {
    path = host.perone.path(path);
    host.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")) || "/");
    if (path.endsWith(".wasm")) await host.perone.add(path, bytes);
    host.FS.writeFile(path, bytes);
}

// Janet sees scripts and metadata. DSPs are indexed separately and UI assets stay outside its filesystem.
export async function loadProject(host, files, read) {
    host.pluginPaths = {perone: files.filter(file => file.path.endsWith(".perone/product.json"))
        .map(file => file.path.slice(0, -"/product.json".length))};
    host.pluginBinaries = new Set(files.filter(file => !file.asset && file.path.endsWith(".wasm"))
        .map(file => host.perone.path(file.path)));
    const loaded = await Promise.allSettled(files.filter(file => !file.asset && !file.path.endsWith(".wasm"))
        .map(async file => addFile(host, file.path, await read(file))));
    const failed = loaded.find(result => result.status === "rejected");
    if (failed) throw failed.reason;
}

export function renderScore(host, path, sampleRate) {
    const score = host.ccall("score_new", "number", ["string", "number"], [path, sampleRate]);
    if (!score) throw Error("Score preparation failed; see Janet diagnostics");
    try {
        const frames = host._score_frames(score);
        if (!frames) throw Error("Export requires a finite score; set :duration");
        const audio = new Float32Array(frames * 2);
        const pointer = host._score_buffer(score) / 4;
        let peak = 0;
        for (let position = 0; position < audio.length;) {
            const n = host._score_render(score);
            if (n <= 0) throw Error("Audio rendering failed");
            const block = host.HEAPF32.subarray(pointer, pointer + n * 2);
            audio.set(block, position);
            for (const value of block) peak = Math.max(peak, Math.abs(value));
            position += n * 2;
        }
        const normalize = host._score_normalize(score);
        if (normalize && peak) for (let i = 0; i < audio.length; i++) audio[i] = (audio[i] / peak) * normalize;
        return audio;
    } finally {
        host._web_score_free(score);
    }
}
