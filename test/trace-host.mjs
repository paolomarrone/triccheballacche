import {addFile} from "../web/host.js";

const encoder = new TextEncoder();
export const entry = "/trace-run.janet";
const output = "/trace.json";

// The user's file stays at its original path, preserving imports and source coordinates.
export async function traceScore(host, path, source) {
    await addFile(host, path, encoder.encode(source));
    if (host.FS.analyzePath(output).exists) host.FS.unlink(output);
    await addFile(host, entry, encoder.encode(`
(def entry (dyn :current-file))
(import ./lib/trace)
(def report (trace/install (curenv) entry))
(def daw/script ${JSON.stringify(path)})
(dofile daw/script :env (curenv))
(spit ${JSON.stringify(output)} (json/encode (report)))
`));
    return entry;
}

export function readTrace(host) {
    return JSON.parse(host.FS.readFile(output, {encoding: "utf8"}));
}

// Query the same score projection that supplies notes and highlights to the editor.
export function withProjection(host, path, source, rate, inspect) {
    const score = host.ccall("score_describe", "number", ["string", "string", "number"], [path, source, rate]);
    if (!score) throw Error("Cannot describe " + path);
    const view = host._score_take_view(score);
    host._web_score_free(score);
    if (!view) throw Error("Missing projection for " + path);
    try { inspect(viewQuery(host, view, 1)); }
    finally { host._view_free(view); }
}

export function viewQuery(host, view, revision) {
    return (op, ...values) => {
        const args = Array.from({length: 6}, (_, i) => values[i] ?? 0);
        const pointer = host.ccall("score_view_json", "number",
            ["number", "number", "string", ...args.map(() => "number")], [view, revision, op, ...args]);
        if (!pointer) throw Error("Cannot query " + op);
        try { return JSON.parse(host.UTF8ToString(pointer)); }
        finally { host._free(pointer); }
    };
}
