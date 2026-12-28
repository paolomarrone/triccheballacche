import assert from "node:assert/strict";
import {execFileSync, spawnSync} from "node:child_process";
import {existsSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync} from "node:fs";
import {join} from "node:path";

// Integration with real upstream sources and binaries, after `make library`.
// No network is permitted during the incremental/recovery checks.
const [source, root, platform, make = "make", deps = ".deps/library"] = process.argv.slice(2);
assert(source && root && platform && platform !== "wasm32", "Native library build required");
const names = readdirSync(join(source, "examples")).filter(name => /^(fx_|synth_)/.test(name)).sort();
assert(names.length > 0);
assert.deepEqual(readdirSync(root).filter(name => /^(fx|synth)/.test(name)).sort(), names);
const bundles = names.map(name => join(root, name, "build", `bw_example_${name}.perone`));
const suffix = platform.endsWith("-windows") ? ".dll" : ".so";
const binaries = bundles.map((path, i) => join(path, platform, `bw_example_${names[i]}${suffix}`));
for (let i = 0; i < names.length; i++) {
    const {product} = JSON.parse(readFileSync(join(bundles[i], "product.json"), "utf8"));
    assert.equal(product.bundleName, `bw_example_${names[i]}`);
    assert(statSync(binaries[i]).size > 0);
    assert(product.ui?.web, "Every C example includes a web UI");
    assert(existsSync(join(bundles[i], product.ui.web)));
    assert.equal(readFileSync(join(bundles[i], "ui/parameters.js"), "utf8"), readFileSync("editor/parameters.js", "utf8"),
        "Bundles carry the shared parameter mappings without runtime host imports");
}
for (const name of ["drums", "shape", "echo", "piano", "asid", "tibia"]) {
    const id = name === "tibia" ? "tibia-test" : name;
    assert(statSync(join("plugins", name, "build/plugin.perone", platform, id + suffix)).size > 0);
}
execFileSync("./build/test/dsp", bundles, {stdio: "inherit"});

const log = "build/test/library-build.log";
writeFileSync(log, "");
function rebuild(extra = [], success = true, target = "library") {
    // MAKEFLAGS' jobserver descriptors are not inherited by Node child processes.
    // Explicit jobs avoid those stale descriptors while preserving variable overrides.
    const env = {...process.env};
    delete env.MAKEFLAGS;
    delete env.MFLAGS;
    const result = spawnSync(make, ["--no-print-directory", "-j2", target, "GIT=false",
        `LIBRARY_DEPS=${deps}`, `BRICKWORKS_PERONE=${root}`, `PERONE_PLATFORM=${platform}`, ...extra],
        {encoding: "utf8", env});
    writeFileSync(log, (result.stdout || "") + (result.stderr || ""), {flag: "a"});
    if (result.error) throw result.error;
    if (success) assert.equal(result.status, 0, `Library rebuild failed; see ${log}`);
    else assert.notEqual(result.status, 0, "Compiler failure must reach the top-level make");
}
const mda = process.env.MDA_PERONE || "build/library/mda";
const mdaBundles = readdirSync(mda).filter(name => name.endsWith(".perone")).map(name => join(mda, name));
const assets = [...bundles, ...mdaBundles].flatMap(bundle =>
    readdirSync(join(bundle, "ui")).map(file => join(bundle, "ui", file)));
for (const bundle of mdaBundles) assets.push(join(bundle, "LICENSE"), join(bundle, "MDA-LICENSE"));
const mtimes = (files = binaries) => files.map(path => statSync(path, {bigint: true}).mtimeNs);
const before = mtimes(), assetTimes = mtimes(assets);
rebuild();
assert.deepEqual(mtimes(), before, "A cached build must not recompile any binary");
assert.deepEqual(mtimes(assets), assetTimes, "A cached build must not rewrite interfaces or licenses");

// A changed compiler option rebuilds the DSP once, without rebuilding its wrappers or siblings.
const target = "library-build-" + names[0];
const wrapper = join("build/generated/library", names[0], "Makefile");
const wrapperTime = statSync(wrapper, {bigint: true}).mtimeNs;
const changedFlags = [`CFLAGS=${process.env.CFLAGS || ""} -O0 -g -DBUILD_FLAG_REBUILD_TEST`];
try {
    rebuild(changedFlags, true, target);
    const changed = mtimes();
    assert.notEqual(changed[0], before[0], "Changing the flags must rebuild the selected DSP");
    rebuild(changedFlags, true, target);
    assert.deepEqual(mtimes(), changed);
    assert.deepEqual(changed.slice(1), before.slice(1));
    assert.equal(statSync(wrapper, {bigint: true}).mtimeNs, wrapperTime);
} finally { rebuild([], true, target); }

// Simulate an interrupted build without discarding the working binary.
const missing = binaries[0], saved = missing + ".test-backup";
assert(!existsSync(saved));
renameSync(missing, saved);
try {
    rebuild(["CC=false"], false, target);
    rebuild();
    assert(existsSync(missing));
    assert.deepEqual(mtimes().slice(1), before.slice(1), "Repair must leave other binaries untouched");
} finally {
    if (existsSync(missing)) rmSync(saved);
    else renameSync(saved, missing);
}

// Render an actual score using a polyphonic synth, compressor, stereo pan and reverb.
// The editor's settings-backed catalog is exercised by test/library.mjs.
const env = {...process.env};
if (root === "build/library/brickworks") delete env.BRICKWORKS_PERONE;
else env.BRICKWORKS_PERONE = root;
execFileSync("./build/cli", ["examples/patterns.janet", "build/test/library-smoke.wav", "48000"],
    {stdio: "inherit", env});
const wav = readFileSync("build/test/library-smoke.wav");
assert.equal(wav.toString("ascii", 0, 4), "RIFF");
assert(wav.length > 48000 * 4, "The score must produce a complete stereo render");

// Render each patch separately so a working instrument can't mask a silent one.
const patchScore = "build/test/library-sound.janet", patchWav = "build/test/library-sound.wav";
const rate = 24000;
for (const name of ["sub", "acid-bass", "soft-keys", "organ-stab", "glass-bell", "slow-pad"]) {
    writeFileSync(patchScore, `(import ../../lib/sounds :as s)
(def voice (daw/plugin :voice ;s/${name}))
(daw/output voice)
(daw/note voice 0 0.75 60 100)
(daw/end 1 {:format :pcm16})
`);
    execFileSync("./build/cli", [patchScore, patchWav, String(rate)], {env});
    const pcm = readFileSync(patchWav).subarray(-rate * 2 * 2);
    assert.equal(pcm.length, rate * 2 * 2);
    assert(pcm.some(byte => byte !== 0), `Silent patch: ${name}`);
}
console.log(`OK: ${names.length} Brickworks bundles, local DSPs, offline cache, failure recovery, score and sound renders`);
