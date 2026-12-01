import {readFile} from "node:fs/promises";
import {join} from "node:path";
import {parentPort, workerData} from "node:worker_threads";
import {createHost, loadProject, checkedText} from "./host.js";

// Each example gets a fresh editor filesystem and DSP instances. Compiled Wasm is shared.
const {project, modules, directory, path} = workerData;
let diagnostic;
const host = await createHost({printErr: message => { diagnostic ||= message; }});
await loadProject(host, project, file => readFile(join(directory, file.url)));
for (const [binary, module] of modules)
    if (module) host.perone.modules.set(host.perone.path(binary), module);

let reason = "", score = 0;
try {
    const source = checkedText(host.FS.readFile(path, {encoding: "utf8"}));
    score = host.ccall("score_prepare", "number", ["string", "string", "number"], [path, source, 48000]);
    if (!score || host._score_render(score) < 0) reason = diagnostic || "Score render failed";
} catch (error) { reason = error.message || String(error); }
finally { host._web_score_free(score); }
parentPort.postMessage(reason.trimStart().split("\n")[0]);
