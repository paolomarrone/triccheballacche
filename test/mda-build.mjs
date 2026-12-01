import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile} from "node:fs/promises";
import {join, resolve} from "node:path";

// Exercise the real porting patch under either Windows checkout convention.
const source = process.argv[2];
assert(source, "Expected the pinned MDA source directory");
const prepare = resolve("plugins/mda/prepare.mjs");
const patch = (await readFile("patches/mda-perone.patch", "utf8")).replaceAll("\r\n", "\n");
const names = (await readdir(join(source, "mda-vst/src"))).filter(name => /\.(h|cpp)$/.test(name) && !name.includes("GUI"));
const originals = await Promise.all(names.map(name => readFile(join(source, "mda-vst/src", name), "utf8")));
const directory = await mkdtemp("build/test/mda-build-");
try {
    await mkdir(join(directory, "source/mda-vst/src"), {recursive: true});
    await mkdir(join(directory, "patches"));
    await cp(join(source, "LICENSE"), join(directory, "source/LICENSE"));
    let expected;
    for (const sourceEol of ["\n", "\r\n"]) {
        for (const patchEol of ["\n", "\r\n"]) {
            await Promise.all(names.map((name, i) => writeFile(join(directory, "source/mda-vst/src", name),
                originals[i].replaceAll("\r\n", "\n").replaceAll("\n", sourceEol))));
            await writeFile(join(directory, "patches/mda-perone.patch"), patch.replaceAll("\n", patchEol));
            execFileSync(process.execPath, [prepare, "source", "port"], {cwd: directory, stdio: "pipe"});
            const result = await Promise.all(names.map(name => readFile(join(directory, "port", name), "utf8")));
            assert(result[names.indexOf("mdaAmbience.h")].includes("float fParam0{};"), "Porting patch was not applied");
            if (expected) assert.deepEqual(result, expected, "Checkout line endings changed the generated port");
            expected = result;
        }
    }
    console.log("OK: MDA port preparation with LF/CRLF source and patch files, including repeated preparation");
} finally {
    await rm(directory, {recursive: true, force: true});
}
