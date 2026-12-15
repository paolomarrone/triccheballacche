import {Perone} from "./perone.js";
import createModule from "../build/web/player.mjs";

// Each evaluation has its own VM and filesystem. The caller terminates runaway code.
self.onmessage = async ({data}) => {
    const log = [];
    try {
        const host = await createModule({printErr: message => log.push(message),
            pluginPaths: data.pluginPaths, pluginBinaries: data.pluginBinaries});
        for (const {path, bytes} of data.files) {
            host.FS.mkdirTree(path.slice(0, path.lastIndexOf("/")) || "/");
            host.FS.writeFile(path, bytes);
        }
        const args = [data.path, data.source, data.sampleRate], types = ["string", "string", "number"];
        if (data.preview) {
            host.perone = new Perone(host);
            host.perone.modules = data.preview;
            const wav = host.ccall("score_preview", "number", types, args);
            if (!wav) throw Error("Cannot render preview");
            self.postMessage({wav: host.UTF8ToString(wav)});
            host._free(wav);
            return;
        }
        const score = host.ccall("score_describe", "number", types, args);
        if (!score) throw Error("Score preparation failed");
        const pointer = host._score_pack_web(score), length = host._score_pack_length();
        if (!pointer) throw Error("Cannot transfer prepared score");
        const bytes = host.HEAPU8.slice(pointer, pointer + length);
        self.postMessage({bytes}, [bytes.buffer]);
    } catch (error) { self.postMessage({error: log.join("\n") || String(error)}); }
};
