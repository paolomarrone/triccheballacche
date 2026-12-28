import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {examplePaths} from "../editor/library.js";

const files = readdirSync("examples").filter(name => name.endsWith(".janet")).map(name => ({path: "examples/" + name}));
const standard = examplePaths({files, plugins: []});
assert.deepEqual(files.map(f => f.path).filter(path => !standard.includes(path)).sort(), [
    "examples/crocevia.janet", "examples/denoiser.janet", "examples/due-corpi.janet", "examples/surge.janet"
]);
const plugins = [{format: "clap", id: "org.surge-synth-team.surge-xt"}];
assert.deepEqual(examplePaths({files, plugins}), standard);
plugins.push({format: "clap", id: "org.surge-synth-team.surge-xt-fx", error: "Cannot load"});
assert.deepEqual(examplePaths({files, plugins}), standard);
delete plugins[1].error;
assert.deepEqual(examplePaths({files, plugins}).sort(), [...standard, "examples/surge.janet"].sort());

// Use only the freshly built library, even on a machine with other plugins installed.
const config = mkdtempSync(resolve("build/test/examples-"));
const env = {...process.env, XDG_CONFIG_HOME: config, APPDATA: config};
const test = "./build/test/examples" + (process.platform === "win32" ? ".exe" : "");
try {
    const perone = [env.BRICKWORKS_PERONE || "build/library/brickworks", env.MDA_PERONE || "build/library/mda", "plugins"];
    mkdirSync(config + "/triccheballacche");
    writeFileSync(config + "/triccheballacche/settings.json", JSON.stringify({
        "plugin-paths": {perone, clap: [], lv2: [], vst3: []}
    }));
    execFileSync(test, standard, {env, stdio: "inherit"});
    console.log(`OK: ${standard.length} bundled examples prepared and rendered at 48 kHz`);
} finally {
    rmSync(config, {recursive: true, force: true});
}
