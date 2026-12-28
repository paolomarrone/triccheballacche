import assert from "node:assert/strict";
import {once} from "node:events";
import {mkdtemp, readFile, writeFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {serve} from "./server.mjs";
import {withBrowser} from "./chromium.mjs";
import {nativeEditor} from "./native.mjs";
import {scoreReference} from "../editor/reference.js";
import {examplePaths} from "../editor/library.js";

const entry = "examples/groove.janet", original = await readFile(entry, "utf8");
const manifest = JSON.parse(await readFile("build/web/project.json", "utf8"));
const published = manifest.map(file => file.path);
const hidden = new Set(manifest.filter(file => file.example === false).map(file => file.path));
const expectedPlugins = published.filter(path => path.endsWith(".perone/product.json"))
    .map(path => path.slice(0, -"/product.json".length)).sort();
const expectedExamples = published.filter(path => path.startsWith("examples/") && path.endsWith(".janet") &&
    !path.startsWith("examples/sources/")).sort();
const products = await Promise.all(expectedPlugins.map(async path =>
    JSON.parse(await readFile(path + "/product.json", "utf8")).product));
for (const id of ["bw_example_synth_mono", "bw_example_fx_svf"]) {
    const matches = products.filter(product => product.bundleName === id);
    assert.equal(matches.length, 1, `Publish one bundle for ${id}`);
    assert(matches[0].ui?.web);
}
assert(expectedExamples.includes(entry) && !hidden.has(entry));
assert(hidden.has("examples/denoiser.janet"), "A native VST3 cannot run on the web");
assert(expectedExamples.includes("examples/patterns.janet"));
assert(expectedExamples.includes("examples/oculus.janet"));
assert(expectedExamples.includes("examples/campagnola.janet"));
assert(published.includes("examples/sources/oculus-non-vidit.janet"), "Imports must be published with their scores");
assert(published.includes("examples/sources/campagnola-theme.janet"), "Imports must be published with their scores");
const directory = await mkdtemp(tmpdir() + "/triccheballacche-files-");
const picked = `${directory}/score "音".janet`;
const pickedSource = '(import ./helper)\n(error helper/message)\n';
await writeFile(picked, pickedSource);
await writeFile(`${directory}/helper.janet`, '(def message "Selected file imports its neighbor")\n');
const upload = `${directory}/upload 音.janet`;
const uploadedSource = '(import ../lib/pattern :as p)\n(error "Uploaded file imports pattern")\n';
await writeFile(upload, uploadedSource);
const server = serve(0);
await once(server, "listening");
let native;
try {
    for (const mode of ["web", "native"]) {
        let url = `http://127.0.0.1:${server.address().port}/editor/index.html`;
        if (mode === "native") {
            native = nativeEditor(null, {XDG_CONFIG_HOME: directory});
            url = await native.url;
        }
        await withBrowser(async ({call, evaluate, wait, click, set, key, diagnostics}) => {
            const unloaded = async () => {
                await wait('document.querySelector("#time").disabled && Number(document.querySelector("#score-canvas").dataset.notes) === 0');
                assert.equal(await evaluate('document.querySelector("#play").getAttribute("aria-label")'), "Play");
                assert.equal(await evaluate('Number(document.querySelector("#time").value)'), 0);
                assert.equal(await evaluate('document.querySelectorAll("#track-list .track, #plugin-list .plugin, .plugin-window").length'), 0);
                assert(await evaluate('!document.querySelector("#settings-audio-engine").checked && document.querySelector("#settings-audio-engine").disabled'));
                assert(!await evaluate('document.querySelector("#catalog-list").textContent.includes("in use")'));
            };
            const fileButton = name => `[...document.querySelectorAll("#file-list button")].find(button => button.dataset.name === ${JSON.stringify(name)})`;
            const screenshot = async name => writeFile(`build/test/${name}-${mode}.png`,
                Buffer.from((await call("Page.captureScreenshot", {format: "png"})).data, "base64"));
            await call("Emulation.setDeviceMetricsOverride", {width: 1200, height: 820, deviceScaleFactor: 1, mobile: false});
            await call("Page.navigate", {url});
            await wait('document.querySelector("#examples")?.disabled === false');
            await wait('document.querySelector("#path").value === "scores/groove.janet"');
            if (mode === "web") {
                const library = await evaluate('import("../web/editor.js").then(web => web.command("library"))');
                const ref = scoreReference(library, original, "", () => false);
                const bass = ref.plugins.find(p => p.sounds?.["acid-bass"]);
                assert.equal(bass.sounds["acid-bass"].vcf_cutoff, 460);
                assert.equal(bass.inputs.find(p => p.id === "vcf_cutoff").default, 20000);
            }
            assert(await evaluate('["open", "save", "settings"].every(id => !document.getElementById(id).textContent.trim())'));
            assert(await evaluate('["open", "save"].every(id => document.getElementById(id).parentElement.id === "file-bar")'));
            assert(await evaluate('document.querySelector("#settings").getBoundingClientRect().right === document.querySelector("#toolbar").getBoundingClientRect().right'));
            await click("#play");
            await wait('Number(document.querySelector("#time").value) > 0');
            await click("#settings");
            await wait('document.querySelector("#settings-dialog").open');
            const plugins = await evaluate('[...document.querySelectorAll(".catalog-item")].map(row => row.dataset.path).sort()');
            assert.deepEqual(mode === "native" ? plugins.filter(path => path.endsWith(".perone")) : plugins,
                expectedPlugins, "Settings must list the published Perone bundles alongside installed native plugins");
            assert(plugins.every(path => !/\/(fxpp_|synthpp_)/.test(path)));
            assert(await evaluate('document.querySelector("#plugin-paths").children.length > 0'));
            assert.match(await evaluate('document.querySelector("#catalog-list").textContent'), /in use/);
            await click("#settings-plugins-tab");
            assert.equal(await evaluate('document.activeElement.id'), "settings-catalog");
            await screenshot("settings");
            await key("Escape", "Escape");
            await wait('!document.querySelector("#settings-dialog").open');
            assert.equal(await evaluate('document.querySelector("#play").getAttribute("aria-label")'), "Stop", "Escape closes Settings without stopping playback");
            assert.equal(await evaluate('document.activeElement.id'), "settings");
            const examples = await evaluate('[...document.querySelector("#examples").options].map(option => option.value).filter(Boolean).sort()');
            if (mode === "native") {
                const catalog = await evaluate('webui.call("command", "library").then(JSON.parse)');
                assert.deepEqual(examples, examplePaths(catalog).sort());
            } else assert.deepEqual(examples, expectedExamples.filter(path => !hidden.has(path)));
            const draft = "# draft\n" + original;
            await set("#code", draft);
            await evaluate('globalThis.confirmations = []; globalThis.confirm = message => { confirmations.push(message); return false; }');
            await set("#examples", "examples/patterns.janet");
            assert.equal(await evaluate('confirmations.length'), 1);
            assert.equal(await evaluate('document.querySelector("#path").value'), "scores/groove.janet");
            assert.equal(await evaluate('document.querySelector("#code").textContent'), draft);
            assert.equal(await evaluate('document.querySelector("#examples").value'), "");
            await wait('Number(document.querySelector("#score-canvas").dataset.notes) > 0');
            const keptRevision = await evaluate('Number(document.querySelector("#timeline").dataset.revision)');
            const keptTime = await evaluate('Number(document.querySelector("#time").value)');
            await wait(`Number(document.querySelector('#time').value) > ${keptTime}`);
            await evaluate('globalThis.confirm = () => true');
            await set("#path", "examples/missing-score.janet");
            await evaluate('document.querySelector("#path").focus()');
            await key("Enter", "Enter");
            await wait('!document.querySelector("#errors").hidden && !document.querySelector("#play").disabled');
            assert.equal(await evaluate('document.querySelector("#code").textContent'), draft);
            assert.equal(await evaluate('Number(document.querySelector("#timeline").dataset.revision)'), keptRevision);
            assert.equal(await evaluate('document.querySelector("#path").value'), "scores/groove.janet");
            assert.equal(await evaluate('document.querySelector("#play").getAttribute("aria-label")'), "Update live score");
            const failedTime = await evaluate('Number(document.querySelector("#time").value)');
            await wait(`Number(document.querySelector('#time').value) > ${failedTime}`);
            await set("#examples", "examples/patterns.janet");
            await wait('document.querySelector("#path").value === "scores/patterns.janet" && !document.querySelector("#play").disabled');
            await unloaded();
            const patternsSource = await readFile("examples/patterns.janet", "utf8");
            assert.equal(await evaluate('document.querySelector("#code").textContent'), patternsSource);
            await click("#open");
            await wait('document.querySelector("#file-directory").value.endsWith("/scores")');
            await click("#file-up");
            await wait(fileButton("examples"));
            await click('#file-list [data-name="examples"]');
            await wait(fileButton("sources"));
            assert.equal(await evaluate('document.querySelector("#code").textContent'), patternsSource, "Opening the picker does not load anything");
            await click('#file-list [data-name="sources"]');
            await wait(fileButton("oculus-non-vidit.janet"));
            await click("#file-up");
            await wait(fileButton("polpo.janet"));
            await screenshot("files");
            await click('#file-list [data-name="polpo.janet"]');
            await wait('!document.querySelector("#file-dialog").open && !document.querySelector("#play").disabled');
            assert.equal(await evaluate('document.querySelector("#code").textContent'), await readFile("examples/polpo.janet", "utf8"));
            assert.equal(await evaluate('document.querySelector("#path").value'), "scores/polpo.janet");
            await unloaded();
            await click("#play");
            await wait('Number(document.querySelector("#time").value) > 0');
            await screenshot("toolbar");
            await click("#open");
            await key("Escape", "Escape");
            await wait('!document.querySelector("#file-dialog").open');
            assert.equal(await evaluate('document.querySelector("#play").getAttribute("aria-label")'), "Stop");
            await set("#path", entry);
            await evaluate('document.querySelector("#path").focus()');
            await key("Enter", "Enter");
            await wait('!document.querySelector("#play").disabled');
            assert.equal(await evaluate('document.querySelector("#path").value'), "scores/groove.janet");
            await unloaded();
            await click("#play");
            await wait('Number(document.querySelector("#time").value) > 0');
            await click("#open");
            await wait('document.querySelector("#file-list").inert === false');
            if (mode === "native") {
                await set("#file-directory", directory);
                await evaluate('document.querySelector("#file-location").requestSubmit()');
                await wait(fileButton("score \"音\".janet"));
                await evaluate(`${fileButton('score "音".janet')}.click()`);
                await wait('!document.querySelector("#file-dialog").open && !document.querySelector("#play").disabled');
                assert.equal(await evaluate('document.querySelector("#code").textContent'), pickedSource);
                assert.equal(await evaluate('document.querySelector("#path").value'), picked);
            } else {
                const {root} = await call("DOM.getDocument");
                const {nodeId} = await call("DOM.querySelector", {nodeId: root.nodeId, selector: "#file-input"});
                await call("DOM.setFileInputFiles", {nodeId, files: [upload]});
                await wait('!document.querySelector("#file-dialog").open && !document.querySelector("#play").disabled');
                assert.equal(await evaluate('document.querySelector("#code").textContent'), uploadedSource);
                assert.equal(await evaluate('document.querySelector("#path").value'), "/scores/upload 音.janet");
            }
            await unloaded();
            await click("#play");
            await wait(`document.querySelector("#errors").textContent.includes(${JSON.stringify(mode === "native" ? "Selected file imports its neighbor" : "Uploaded file imports pattern")})`);
            await set("#examples", entry);
            await wait('document.querySelector("#path").value === "scores/groove.janet" && !document.querySelector("#play").disabled');
            await click("#play");
            await wait('Number(document.querySelector("#time").value) > 0');
            await click("#open");
            await set("#file-directory", "/no/such/directory");
            await evaluate('document.querySelector("#file-location").requestSubmit()');
            await wait('!document.querySelector("#file-error").hidden');
            await key("Escape", "Escape");
            assert.equal(await evaluate('document.querySelector("#code").textContent'), original);
            assert.equal(await readFile(entry, "utf8"), original, "Opening and browsing must never save files");
            await wait('Number(document.querySelector("#score-canvas").dataset.notes) > 0');
            await evaluate('(() => { const t = document.querySelector("#time"); t.focus(); t.value = "60"; })()');
            await key("Enter", "Enter");
            await wait('Number(document.querySelector("#time").value) > 60');
            assert(await evaluate('document.querySelector("#errors").hidden'));
            const playingRevision = await evaluate('Number(document.querySelector("#timeline").dataset.revision)');
            await set("#code", original.replace("[0 1.75 2.5]", "[0 1.5 2.5]"));
            await click("#play");
            await wait(`Number(document.querySelector("#timeline").dataset.revision) > ${playingRevision}`);
            assert.equal(await evaluate('document.querySelector("#play").getAttribute("aria-label")'), "Stop");
            await click('#play[aria-label="Stop"]');
            await set("#code", original);
            assert.deepEqual(diagnostics, []);
            await call("Page.navigate", {url: "about:blank"});
            console.log(`OK: ${mode} Settings, catalog, examples, Groove playback, discard guard, file picker, paths/imports, uploads and modal shortcuts`);
        }, {graphics: true});
    }
} finally {
    try { await native?.close(); }
    finally {
        await writeFile("build/test/library-native.log", native?.log || "");
        server.closeAllConnections();
        await new Promise(resolve => server.close(resolve));
        await rm(directory, {recursive: true, force: true});
    }
}
