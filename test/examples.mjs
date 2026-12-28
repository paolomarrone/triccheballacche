import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {examplePaths} from "../editor/library.js";

// Run a copy of the scores without build/ or plugins/ so hardcoded paths fail.
const config = mkdtempSync(resolve("build/test/examples-"));
const env = {...process.env, XDG_CONFIG_HOME: config, APPDATA: config};
const test = resolve("build/test/examples" + (process.platform === "win32" ? ".exe" : ""));
const run = args => execFileSync(test, args, {cwd: config, env, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"]});
try {
    const perone = [env.BRICKWORKS_PERONE || "build/library/brickworks", env.MDA_PERONE || "build/library/mda", "plugins"]
        .map(path => resolve(path));
    for (const dir of ["lib", "examples"]) cpSync(dir, resolve(config, dir), {recursive: true});
    mkdirSync(config + "/triccheballacche");
    writeFileSync(config + "/triccheballacche/settings.json", JSON.stringify({
        "plugin-paths": {perone, clap: [], lv2: [], vst3: []}
    }));

    const {files, plugins} = JSON.parse(run([]));
    const standard = examplePaths({files, plugins});
    const expected = readdirSync("examples").filter(f => f.endsWith(".janet")).map(f => "examples/" + f);
    assert.deepEqual(files.map(f => f.path).sort(), expected.sort());
    for (const file of files) assert(!file.error, file.path + ": " + file.error);
    assert.deepEqual(files.map(f => f.path).filter(path => !standard.includes(path)).sort(), [
        "examples/crocevia.janet", "examples/denoiser.janet", "examples/due-corpi.janet", "examples/surge.janet"
    ]);
    assert.deepEqual(examplePaths({files, plugins: []}), []);
    assert.deepEqual(examplePaths({files, plugins: plugins.filter(p => p.id === "piano")}), ["examples/campagnola.janet"]);

    plugins.push({format: "clap", id: "org.surge-synth-team.surge-xt"});
    assert.deepEqual(examplePaths({files, plugins}), standard);
    plugins.push({format: "clap", id: "org.surge-synth-team.surge-xt-fx", error: "Cannot load"});
    assert.deepEqual(examplePaths({files, plugins}), standard);
    delete plugins.at(-1).error;
    assert.deepEqual(examplePaths({files, plugins}).sort(), [...standard, "examples/surge.janet"].sort());

    // Verify the catalog against the actual nodes, including presets and repeated instances.
    const graph = run(standard).trim().split(/\r?\n/).map(line => line.split("\t"));
    for (const {path, plugins} of files) if (standard.includes(path)) {
        const ids = new Set(graph.filter(([file]) => file === path).map(([, id]) => id));
        assert.deepEqual(plugins.sort(), [...ids].map(id => ["perone", id]).sort(), path);
    }

    // Rescan with no search paths. Names, unused references and quoted calls are irrelevant.
    renameSync(config + "/examples/surge.janet", config + "/examples/renamed.janet");
    writeFileSync(config + "/examples/probe.janet", `
(error "Catalogs must never run the score")
'(daw/plugin {:format :clap :id "unused"})
[daw/plugin {:format :clap :id "data"}]
(import ../lib/sounds)
(daw/plugin :lead ;sounds/acid-bass)
(def instrument {:format :perone :id "piano"})
(def keys instrument)
(def voice "A named instance" (daw/plugin :keys keys))
`);
    writeFileSync(config + "/examples/invalid.janet", "(");
    writeFileSync(config + "/triccheballacche/settings.json", JSON.stringify({
        "plugin-paths": {perone: [], clap: [], lv2: [], vst3: []}
    }));
    const empty = JSON.parse(run([]));
    assert.deepEqual(examplePaths(empty), []);
    assert.deepEqual(empty.files.find(f => f.path === "examples/probe.janet").plugins,
        [["perone", "bw_example_synth_mono"], ["perone", "piano"]]);
    assert.deepEqual(examplePaths({...empty, plugins}).sort(), [...standard, "examples/probe.janet", "examples/renamed.janet"].sort());

    console.log(`OK: ${standard.length} bundled examples prepared and rendered at 48 kHz`);
} finally {
    rmSync(config, {recursive: true, force: true});
}
