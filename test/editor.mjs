import assert from "node:assert/strict";
import {mkdtemp, readFile, writeFile, stat, chmod, rm} from "node:fs/promises";
import {resolve} from "node:path";
import {withBrowser} from "./chromium.mjs";
import {nativeEditor} from "./native.mjs";

const directory = await mkdtemp("build/test/editor-test-");
const windows = process.platform === "win32";
const path = `${directory}/${windows ? "score '音'.janet" : 'score "音".janet'}`;
const source = `# Unicode, "quotes", backslash \\ and <html> stay plain text.
(import ./helper)
(import ../../../lib/pattern :as p)
(def synth (daw/plugin "build/test/fixture.perone" {:gain 0.01}))
(daw/output (daw/track synth))
(defn phrase []
  (def items @[])
  (helper/notes items synth)
  (array/push items [0.25 2.5 [:note synth 64 80]])
  (p/events helper/duration items))
(daw/schedule 0 60 (phrase))
(daw/param synth 0.1 :gain 0.02)
(daw/end helper/duration)
` + "# " + "long line ".repeat(50) + "\n# blank\n".repeat(35);
const line = text => source.split("\n").findIndex(row => row.includes(text)) + 1;
const producer = line("array/push"), caller = line("helper/notes");
await writeFile(`${directory}/helper.janet`, `(def duration 3)
(defn notes [items node]
  (array/push items [0 2 [:note node 60 100]]))
`);
await writeFile(path, source);
if (!windows) await chmod(path, 0o640);
const app = nativeEditor(path, {[windows ? "APPDATA" : "XDG_CONFIG_HOME"]: resolve(directory)});
try {
    const url = await app.url;
    await withBrowser(async ({call, evaluate, wait, click, set, selectText, key, diagnostics}) => {
        await call("Page.navigate", {url});
        await wait('document.querySelector("#play")?.disabled === false');
        await evaluate('window.beforeReload = true');
        await call("Page.reload");
        await wait('!window.beforeReload && document.querySelector("#code")?.textContent === ' + JSON.stringify(source));
        await wait('document.querySelector("#play")?.disabled === false');
        await call("Emulation.setDeviceMetricsOverride", {width: 900, height: 520, deviceScaleFactor: 1, mobile: false});
        await evaluate(`(() => {
            const call = webui.call.bind(webui);
            window.reports = []; window.ranges = []; window.origins = [];
            window.statusHasTrace = false;
            webui.call = async (...args) => {
                const response = await call(...args), raw = JSON.parse(response);
                const result = {...raw, ...raw.state, ...raw.state?.view, error: raw.error || raw.state?.view?.error || ""};
                if (["run", "prepare"].includes(args[1]) && window.openEnd && result.score) result.score.end = null;
                if (["run", "prepare"].includes(args[1])) reports.push(result);
                if (args[1] === "range" && result.lanes) {
                    ranges.push(result);
                    if (window.holdRange) {
                        window.rangeHeld = true;
                        while (window.holdRange) await new Promise(resolve => setTimeout(resolve, 10));
                    }
                }
                if (args[1] === "status" && result.frames) origins.push(...result.frames);
                if (args[1] === "status" && result.trace) statusHasTrace = true;
                return JSON.stringify({...result, view: null});
            };
        })()`);
        assert.equal(await evaluate('document.querySelector("#code").textContent'), source);
        assert.equal(await evaluate('document.querySelector("#path").value'), path);
        assert(await evaluate('document.querySelector("#numbers").childElementCount < 30'), "Draw only visible row numbers");
        assert(await evaluate(`(() => {
            const gutter = document.querySelector('#gutter').getBoundingClientRect();
            const number = document.querySelector('#numbers span').getBoundingClientRect();
            return number.left >= gutter.left && number.right <= gutter.right;
        })()`), "Row numbers must remain inside the gutter");
        assert(await evaluate('(document.querySelector("#sheet").clientHeight + document.querySelector("#timeline").clientHeight) > innerHeight * 0.82'), "Keep the editor dense");
        const changed = source.replace("0.01", "0.02");
        await set("#code", changed);
        await click("#play");
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Stop"');
        await wait('parseFloat(document.querySelector("#time").value) > 0.05');
        await wait(`document.querySelector('#marks [data-line="${producer}"]')`);
        assert(await evaluate(`!!document.querySelector('#marks [data-line="${caller}"]')`));
        const report = await evaluate('reports.at(-1).score');
        assert.equal(report.tracks.length, 1);
        assert(await evaluate(`origins.some(frame => frame[0] === ${JSON.stringify(directory + '/helper.janet')} && frame[1] === 3)`));
        await wait('Number(document.querySelector("#score-canvas").dataset.notes) === 2');
        const notes = await evaluate('ranges.at(-1).lanes[0].notes');
        assert.deepEqual(notes.map(note => note.slice(1)), [[0, 2, 60, 100], [0.25, 2.5, 64, 80]]);
        await set("#code", "# new draft\n" + changed);
        assert.equal(await evaluate('document.querySelector("#marks").childElementCount'), 0);
        assert((await evaluate('document.querySelector("#state").textContent')).includes("previous version"));
        assert.equal(await evaluate(`(() => {
            const original = window.confirm;
            let asked = false;
            window.confirm = () => { asked = true; return false; };
            window.dispatchEvent(new Event("close-request"));
            window.confirm = original;
            return asked && webui.isConnected() && document.title.startsWith("* ") && document.title.endsWith("triccheballacche");
        })()`), true, "Cancelling window close preserves the unsaved draft and connection");
        await set("#code", changed);
        await wait(`document.querySelector('#marks [data-line="${producer}"]')`);
        await set("#path", `${directory}/another.janet`);
        assert(await evaluate(`!!document.querySelector('#marks [data-line="${producer}"]')`), "Typing a path does not change the document");
        await evaluate('document.querySelector("#path").focus()');
        await key("Escape");
        assert.equal(await evaluate('document.querySelector("#path").value'), path);
        assert.equal(await evaluate('document.querySelector("#state").textContent'), "Playing");
        await wait(`document.querySelector('#marks [data-line="${producer}"]')`);
        // Gutter and marks follow the editor scroll without changing its text or selection.
        await selectText("#code", 4, 8);
        await evaluate(`(() => {
            const code = document.querySelector("#code");
            code.scrollTop = 60; code.scrollLeft = 100;
            code.dispatchEvent(new Event("scroll"));
        })()`);
        const geometry = await evaluate(`(() => {
            const code = document.querySelector("#code"), style = getComputedStyle(code);
            return [document.querySelector('#marks [data-line="${producer}"]').getBoundingClientRect().top,
                document.querySelector('#numbers [data-line="${producer}"]').getBoundingClientRect().top,
                code.getBoundingClientRect().top + parseFloat(style.paddingTop) + ${producer - 1} * parseFloat(style.lineHeight) - code.scrollTop];
        })()`);
        assert(Math.max(...geometry) - Math.min(...geometry) < 1, "Highlights must stay aligned when scrolling");
        assert.equal(await evaluate('getSelection().toString()'), changed.slice(4, 8));
        await evaluate('document.querySelector("#code").scrollTop = document.querySelector("#code").scrollLeft = 0');
        assert.equal(await readFile(path, "utf8"), source, "Play must not save the draft");
        await click("#views");
        await click("#views");
        await wait('document.querySelector("#state").textContent === "Playing"');
        const screenshot = await call("Page.captureScreenshot", {format: "png"});
        await writeFile("build/test/editor.png", Buffer.from(screenshot.data, "base64"));
        await click('#play[aria-label="Stop"]');
        await wait('document.querySelector("#state").textContent === "Ready"');
        assert.equal(await evaluate('document.querySelector("#marks").childElementCount'), 0);
        assert.equal(await evaluate('Number(document.querySelector("#score-canvas").dataset.notes)'), 2, "Stop retains the prepared projection");
        const notePoint = await evaluate(`(() => {
            const canvas = document.querySelector('#score-canvas'), rect = canvas.getBoundingClientRect();
            const row = document.querySelector("#track-list .track").getBoundingClientRect().height;
            return [rect.left + 18,
                rect.top + 24 + row - 8 - 8.5 * (row - 16) / 13];
        })()`);
        const clickNote = async () => {
            await call("Input.dispatchMouseEvent", {type: "mousePressed", x: notePoint[0], y: notePoint[1], button: "left", clickCount: 1});
            await call("Input.dispatchMouseEvent", {type: "mouseReleased", x: notePoint[0], y: notePoint[1], button: "left", clickCount: 1});
        };
        await clickNote();
        await wait('document.querySelector("#note-info").title.length > 0');
        assert((await evaluate('document.querySelector("#note-info").textContent')).includes("MIDI 64"));
        assert((await evaluate('getSelection().toString()')).includes("array/push"));
        await set("#code", "# different draft\n" + changed);
        await selectText("#code", 0);
        await clickNote();
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(await evaluate('getSelection().toString()'), "", "Old origins must not select code in a changed draft");
        await set("#code", changed);
        await click("#save");
        await wait('!document.querySelector("#modified").textContent');
        assert.equal(await readFile(path, "utf8"), changed);
        if (!windows) assert.equal((await stat(path)).mode & 0o777, 0o640);
        await key("s", "KeyS", 10);
        await wait('document.querySelector(".destination")?.open');
        await set(".destination input", `${directory}/missing/file.janet`);
        await click(".destination [value=save]");
        await wait('!document.querySelector("#errors").hidden');
        assert.equal(await readFile(path, "utf8"), changed);
        assert.equal(await evaluate('document.querySelector("#code").textContent'), changed);
        assert.equal(await evaluate('document.querySelector("#path").value'), path);
        const other = `${directory}/other.janet`;
        await writeFile(other, "# Previous contents\n");
        await evaluate("window.prompts = []; window.confirm = text => { prompts.push(text); return false; }");
        await set("#path", other);
        await click("#save");
        await wait('document.querySelector(".destination")?.open');
        await click(".destination [value=save]");
        await wait('prompts.length === 1 && !document.querySelector("#save").disabled');
        assert.equal(await readFile(other, "utf8"), "# Previous contents\n");
        assert.equal(await evaluate('document.querySelector("#path").value'), path);
        await evaluate("window.confirm = () => true");
        await key("s", "KeyS", 10);
        await wait('document.querySelector(".destination")?.open');
        await set(".destination input", other);
        await click(".destination [value=save]");
        await wait(`document.querySelector("#path").value === ${JSON.stringify(other)} && !document.querySelector("#save").disabled`);
        assert.equal(await readFile(other, "utf8"), changed);
        await click("#show-history");
        await wait('document.querySelectorAll("#version-list button").length === 2');
        await click("#version-list button:last-child");
        await wait('!document.querySelector("#version-proposal").hidden');
        await click("#version-diff");
        assert.match(await evaluate('document.querySelector("#version-changes").textContent'), /Previous contents/);
        await click("#history-close");
        await writeFile(other, "# Changed elsewhere\n");
        await evaluate("window.confirm = text => { prompts.push(text); return false; }");
        await click("#save");
        await wait('prompts.length === 2 && !document.querySelector("#save").disabled');
        assert.match(await evaluate("prompts[1]"), /changed on disk/);
        assert.equal(await readFile(other, "utf8"), "# Changed elsewhere\n");
        await evaluate("delete window.confirm");
        await set("#path", path);
        await evaluate('document.querySelector("#path").focus()');
        await key("Enter");
        await wait('!document.querySelector("#play").disabled');
        await click("#play");
        await wait('document.querySelector("#state").textContent === "Playing"');
        await click("#play");
        await wait('document.querySelector("#state").textContent === "Ready"');
        const preparedRevision = await evaluate('Number(document.querySelector("#timeline").dataset.revision)');
        await set("#code", "# draft\nunknown-binding");
        await click("#play");
        await wait('document.querySelector("#errors").textContent.includes("unknown-binding")');
        await click("#errors button:not(.icon)");
        assert.equal(await evaluate("getSelection().toString()"), "unknown-binding");
        assert.equal(await evaluate('reports.at(-1).score'), undefined);
        assert.equal(await evaluate('Number(document.querySelector("#timeline").dataset.revision)'), preparedRevision);
        assert.equal(await evaluate('Number(document.querySelector("#score-canvas").dataset.notes)'), 2);
        assert.equal(await evaluate('document.querySelector("#marks").childElementCount'), 0);
        assert((await evaluate('document.querySelector("#errors").textContent')).includes(path));
        assert.equal(await evaluate('document.querySelector("#play").getAttribute("aria-label")'), "Play");
        await writeFile(`${directory}/helper.janet`, '(error "Play must not evaluate this import")');
        await set("#code", changed); // Restoring the prepared buffer resumes without evaluating imports.
        await click("#play");
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Stop"');
        assert.equal(await evaluate('Number(document.querySelector("#timeline").dataset.revision)'), preparedRevision);
        assert.equal(await evaluate('document.querySelector("#errors").textContent'), "");
        await click('#play[aria-label="Stop"]');
        await writeFile(`${directory}/helper.janet`, `(def duration 3)
(defn notes [items node] (array/push items [0 2 [:note node 60 100]]))`);
        await set("#code", changed);
        await wait('!document.querySelector("#play").disabled');
        await key("Enter", "Enter", 2);
        await wait(`Number(document.querySelector("#timeline").dataset.revision) > ${preparedRevision} && !document.querySelector("#play").disabled`);
        assert.equal(await evaluate('document.querySelector("#play").getAttribute("aria-label")'), "Play");
        assert.equal(await evaluate('Number(document.querySelector("#time").value)'), 0);
        await click("#play");
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Stop"');
        await wait('document.querySelector("#state").textContent === "Ready"');
        assert.equal(await evaluate('document.querySelector("#marks").childElementCount'), 0);
        assert.equal(await evaluate('statusHasTrace'), false, "Never transfer the complete source report");
        assert.equal(await evaluate('document.querySelector("#errors").hidden'), true);
        await set("#path", `${directory}/absent.janet`);
        await evaluate('document.querySelector("#path").dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}))');
        await wait('!document.querySelector("#errors").hidden');
        assert.equal(await evaluate('document.querySelector("#code").textContent'), changed);
        assert.equal(await evaluate('document.querySelector("#path").value'), path);
        await evaluate('document.querySelector("#path").dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}))');
        await wait('document.querySelector("#errors").hidden && !document.querySelector("#play").disabled');
        const responses = await evaluate(`Promise.all(Array.from({length: 8}, () =>
            webui.call("command", "status").then(JSON.parse)))`);
        assert(responses.every(response => !response.error || response.error.includes("busy")));
        const dense = `(def lead (daw/plugin "build/test/fixture.perone" {:gain 0.001}))
(def fx (daw/plugin "build/test/effect.perone"))
(def tracks @[(daw/track lead {:effects [fx]})])
(for i 0 9 (array/push tracks (daw/track (daw/plugin "build/test/fixture.perone" {:gain 0.001}))))
(daw/output (daw/master (daw/mix tracks)))
(for i 0 1200 (daw/note lead (* i 0.01) 0.03 (+ 60 (% i 12)) 80))
(daw/note lead 0 8 48 90)
(daw/end 16)`;
        await evaluate("window.openEnd = true");
        await set("#code", dense);
        await click("#play");
        await wait('document.querySelector("#score-canvas").dataset.dense === "true"');
        const denseReport = await evaluate('reports.at(-1).score');
        assert.equal(denseReport.end, null, "Exercise navigation and follow with an unknown end");
        assert.equal(denseReport.tracks.length, 11);
        assert.equal(denseReport.tracks[0].length, 3, "Retain the actual effect chain");
        assert.equal(denseReport.tracks.at(-1)[0], -1, "Retain the master lane");
        const denseRange = await evaluate('ranges.at(-1)');
        assert.equal(denseRange.lanes[0].count, 1201);
        assert(denseRange.lanes[0].density.length <= 512);
        assert(denseRange.lanes.length <= 8);
        assert(JSON.stringify(denseRange).length < 30000, "Response cost follows the viewport budget");
        for (let i = 0; i < 3; ++i) await evaluate('document.querySelector("#score-canvas").dispatchEvent(new KeyboardEvent("keydown", {key: "+"}))');
        await wait('document.querySelector("#score-canvas").dataset.dense === "false" && Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        await wait('Number(document.querySelector("#score-canvas").dataset.from) > 0');
        await click('#play[aria-label="Stop"]');
        const changeStart = async value => {
            await evaluate(`(() => {
                const canvas = document.querySelector("#score-canvas"), rect = canvas.getBoundingClientRect();
                canvas.dispatchEvent(new WheelEvent("wheel", {bubbles: true, cancelable: true, shiftKey: true,
                    clientX: rect.left + 300, deltaY: (${value} - Number(canvas.dataset.from)) / Number(canvas.dataset.scale)}));
            })()`);
        };
        await changeStart(0);
        await wait('ranges.at(-1).from === 0 && Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        assert.deepEqual(await evaluate('Array.from(document.querySelector("#timeline-tools").querySelectorAll("button,input")).filter(c => c.getBoundingClientRect().width > 0).map(c => c.id)'), ["show-routing", "follow", "loop", "show-automation", "score-3d"]);
        const beforeZoom = await evaluate('[Number(document.querySelector("#score-canvas").dataset.scale), document.querySelector("#track-list .track").clientHeight]');
        await evaluate(`(() => {
            const c = document.querySelector("#score-canvas"), r = c.getBoundingClientRect();
            c.dispatchEvent(new WheelEvent("wheel", {bubbles: true, cancelable: true, ctrlKey: true, deltaY: -100, clientX: r.left + 300, clientY: r.top + 40}));
        })()`);
        const afterZoom = await evaluate('[Number(document.querySelector("#score-canvas").dataset.scale), ...Array.from(document.querySelectorAll("#track-list .track"), b => b.clientHeight)]');
        assert.equal(afterZoom[0], beforeZoom[0], "Ctrl+wheel preserves the time scale");
        assert(afterZoom.slice(1).every(h => h > beforeZoom[1] && h === afterZoom[1]), "Ctrl+wheel expands every track equally");
        await evaluate(`(() => {
            const c = document.querySelector("#score-canvas"), r = c.getBoundingClientRect();
            c.dispatchEvent(new WheelEvent("wheel", {bubbles: true, cancelable: true, deltaY: -30, clientX: r.left + 250, clientY: r.top + 40}));
        })()`);
        await wait(`Number(document.querySelector("#score-canvas").dataset.scale) < ${beforeZoom[0]}`);
        assert.equal(await evaluate('document.querySelector("#track-list .track").clientHeight'), afterZoom[1]);
        await changeStart(0);
        await wait('ranges.at(-1).from === 0 && Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        await evaluate('window.holdRange = true; window.rangeHeld = false');
        const dragPoint = await evaluate('(() => { const r = document.querySelector("#score-canvas").getBoundingClientRect(); return {x:r.right-10,y:r.top+60}; })()');
        const distance = await evaluate('document.querySelector("#score-canvas").clientWidth * .85');
        await call("Input.dispatchMouseEvent", {type: "mousePressed", ...dragPoint, button: "left", clickCount: 1});
        await call("Input.dispatchMouseEvent", {type: "mouseMoved", x: dragPoint.x - 10, y: dragPoint.y, buttons: 1});
        assert.equal(await evaluate('window.rangeHeld'), false, "Small pans use prefetched notes");
        await call("Input.dispatchMouseEvent", {type: "mouseMoved", x: dragPoint.x - distance, y: dragPoint.y, buttons: 1});
        await wait('window.rangeHeld');
        assert(await evaluate('Number(document.querySelector("#score-canvas").dataset.notes) > 0'), "Dragging retains notes while a range reply is pending");
        await call("Input.dispatchMouseEvent", {type: "mouseMoved", x: dragPoint.x - distance - 10, y: dragPoint.y, buttons: 1});
        assert(await evaluate('Number(document.querySelector("#score-canvas").dataset.notes) > 0'), "Repeated movement must not blank the cached window");
        await call("Input.dispatchMouseEvent", {type: "mouseReleased", x: dragPoint.x - distance - 10, y: dragPoint.y, button: "left", clickCount: 1});
        await evaluate('window.holdRange = false');
        await wait('ranges.at(-1).to > Number(document.querySelector("#score-canvas").dataset.from)');
        const canvasSize = await evaluate('[document.querySelector("#score-canvas").width, document.querySelector("#score-canvas").height]');
        await changeStart(1e9);
        await wait('ranges.at(-1).from <= 1e9 && ranges.at(-1).to > 1e9 && document.querySelector("#score-canvas").dataset.notes === "0"');
        assert.deepEqual(await evaluate('[document.querySelector("#score-canvas").width, document.querySelector("#score-canvas").height]'), canvasSize, "Large times must not allocate a song-sized canvas");
        await evaluate('window.holdRange = true; window.rangeHeld = false');
        await changeStart(100);
        await wait('window.rangeHeld');
        await changeStart(0);
        await evaluate('window.holdRange = false');
        await wait('ranges.at(-1).from === 0 && Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        await evaluate('document.querySelector("#roll").scrollTop = 100000');
        await wait('ranges.at(-1).first > 0');
        await wait('document.querySelector("#score-canvas").dataset.notes === "0"');
        await evaluate('document.querySelector("#roll").scrollTop = 0');
        await wait('ranges.at(-1).first === 0 && Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        const timeView = await evaluate('[document.querySelector("#score-canvas").dataset.from, document.querySelector("#score-canvas").dataset.scale, document.querySelector("#follow").checked]');
        const trackPoint = await evaluate('(() => { const r = document.querySelector("#track-headers").getBoundingClientRect(); return {x:r.left+30, y:r.top+20}; })()');
        await call("Input.dispatchMouseEvent", {type: "mouseWheel", ...trackPoint, deltaX: 0, deltaY: 100});
        await wait('document.querySelector("#roll").scrollTop > 0 && ranges.at(-1).first > 0');
        assert.deepEqual(await evaluate('[document.querySelector("#score-canvas").dataset.from, document.querySelector("#score-canvas").dataset.scale, document.querySelector("#follow").checked]'), timeView,
            "Wheel over track names scrolls vertically without changing time zoom or Follow");
        await call("Input.dispatchMouseEvent", {type: "mouseWheel", ...trackPoint, deltaX: 0, deltaY: -100});
        await wait('document.querySelector("#roll").scrollTop === 0 && ranges.at(-1).first === 0');
        const rpc = args => evaluate(`webui.call("command", ...${JSON.stringify(args)}).then(JSON.parse)`);
        const stale = await rpc(["range", report.revision, "0", "1", 0, 1, 100]);
        assert(stale.stale && !stale.lanes);
        const invalid = await rpc(["range", denseReport.revision, "0", "1", 0, 1000, 100]);
        assert(invalid.error && !invalid.lanes);
        await evaluate("window.openEnd = false");
        await set("#code", changed.replace("(daw/end helper/duration)", "(daw/end 30)"));
        await click("#play");
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Stop"');
        assert.deepEqual(diagnostics, []);
        await click('.track-listen [data-listen="1"]');
        await wait(`document.querySelector('.track-listen [data-listen="1"]').getAttribute('aria-pressed') === 'true'`);
        const revision = String((await rpc(["score"])).score.revision);
        // --serve owns the engine independently of the browser connection.
        await evaluate('window.onbeforeunload = null; window.beforeReload = true');
        await call("Page.reload");
        await wait(`!window.beforeReload && document.querySelector('#timeline')?.dataset.revision === ${JSON.stringify(revision)}`);
        await wait('Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        assert.equal(await evaluate(`document.querySelector('.track-listen [data-listen="1"]').getAttribute('aria-pressed')`), "true",
            "Reload restores mute/solo along with the running score");
        await click('#play[aria-label="Stop"]');
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Play"');
        await click("#views");
        await wait('document.querySelector(".plugin-body > div")?.shadowRoot.querySelector("input")');
        // Leaving the page entirely also leaves the server available for a new connection.
        await call("Page.navigate", {url: "about:blank"});
        await new Promise(resolve => setTimeout(resolve, 300));
        await call("Page.navigate", {url});
        await wait('document.querySelector("#play")?.disabled === false');
        await click("#play");
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Stop"');
        assert.deepEqual(diagnostics, []);
        await evaluate('window.dispatchEvent(new Event("close-request"))');
        await app.exited;
    }, {graphics: true});
    const [code, signal] = await app.exited;
    assert.equal(signal, null, app.log);
    assert.equal(code, 0, app.log);
    console.log("OK: dense WebUI editor, bounded timeline/density, follow, stale requests, source selection, native tracking, producers/imports, edits, scroll, Unicode files, unsaved playback, atomic save, diagnostics, recovery, reload and close during audio");
} finally {
    try { await app.close(); }
    finally {
        await writeFile("build/test/editor-test.log", app.log);
        await rm(directory, {recursive: true, force: true});
    }
}
