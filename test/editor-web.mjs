import assert from "node:assert/strict";
import {writeFile, readFile, mkdtemp, rm} from "node:fs/promises";
import {resolve, basename} from "node:path";
import {once} from "node:events";
import {serve} from "./server.mjs";
import {withBrowser} from "./chromium.mjs";

const entry = process.argv[2] || "examples/polpo.janet";
const downloads = await mkdtemp("build/test/editor-downloads-");
const server = serve(0);
await once(server, "listening");
try {
    await withBrowser(async ({call, evaluate, wait, click, set, key, diagnostics}) => {
        await call("Browser.setDownloadBehavior", {behavior: "allow", downloadPath: resolve(downloads)});
        await call("Emulation.setDeviceMetricsOverride", {width: 1000, height: 760, deviceScaleFactor: 1, mobile: false});
        await call("Page.navigate", {url: `http://127.0.0.1:${server.address().port}/editor/index.html?score=${encodeURIComponent(entry)}`});
        await wait('document.querySelector("#play")?.disabled === false');
        assert(await evaluate('crossOriginIsolated && !globalThis.webui'));
        assert.equal(await evaluate('document.querySelector("#save").getAttribute("aria-label")'), "Download");
        assert(await evaluate('document.querySelector("#views").getBoundingClientRect().width > 0'));
        assert.equal(await evaluate('getComputedStyle(document.querySelector("#sheet")).display'), "flex");
        const source = await evaluate('document.querySelector("#code").textContent');
        await click("#play");
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Stop"');
        await wait('Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        const revision = await evaluate('document.querySelector("#timeline").dataset.revision');
        await wait(`(async () => {
            const {frames = []} = await (await import('../web/editor.js')).command('status');
            const frame = frames.find(([file]) => file === document.querySelector('#path').value);
            if (!frame) return false;
            const code = document.querySelector('#code');
            code.scrollTop = (frame[1] - 1) * parseFloat(getComputedStyle(code).lineHeight);
            code.dispatchEvent(new Event('scroll'));
            return true;
        })()`);
        await wait('document.querySelector("#marks").childElementCount > 0');
        assert.equal(await evaluate('document.querySelector("#errors").hidden'), true);
        const screenshot = await call("Page.captureScreenshot", {format: "png"});
        await writeFile(`build/test/editor-web-${basename(entry, ".janet")}.png`, Buffer.from(screenshot.data, "base64"));
        await set("#code", "# draft\n" + source);
        assert.equal(await evaluate('document.querySelector("#marks").childElementCount'), 0);
        await key("Escape");
        await wait('document.querySelector("#state").textContent === "Ready"');
        assert.equal(await evaluate('document.querySelector("#timeline").dataset.revision'), revision);
        const size = await evaluate('[document.querySelector("#score-canvas").width,document.querySelector("#score-canvas").height]');
        await evaluate(`(() => {
            const c = document.querySelector("#score-canvas");
            c.dispatchEvent(new WheelEvent("wheel", {bubbles: true, shiftKey: true, deltaY: 1e9 / Number(c.dataset.scale)}));
        })()`);
        await wait('document.querySelector("#score-canvas").dataset.notes === "0"');
        assert.deepEqual(await evaluate('[document.querySelector("#score-canvas").width,document.querySelector("#score-canvas").height]'), size);
        await evaluate('document.querySelector("#score-canvas").dispatchEvent(new KeyboardEvent("keydown", {key: "Home"}))');
        await wait('Number(document.querySelector("#score-canvas").dataset.notes) > 0');
        await set("#code", "(error \"wasm error 音\")");
        await click("#play");
        await wait('document.querySelector("#errors").textContent.includes("wasm error 音")');
        assert.equal(await evaluate('document.querySelector("#timeline").dataset.revision'), revision);
        assert(await evaluate('Number(document.querySelector("#score-canvas").dataset.notes) > 0'));
        await set("#code", source); // Restore the exact unsaved score.
        await click("#play");
        await wait('document.querySelector("#play").getAttribute("aria-label") === "Stop"');
        assert.equal(await evaluate('document.querySelector("#timeline").dataset.revision'), revision, "Restoring the prepared buffer resumes the existing score");
        await click('#play[aria-label="Stop"]');
        await wait('document.querySelector("#state").textContent === "Ready"');
        assert.equal(await evaluate('document.querySelector("#errors").hidden'), true);
        const downloaded = source + "\n# Unicode 音\n";
        await set("#code", downloaded);
        await click("#save");
        if (await evaluate('document.querySelector(".destination")?.open')) await click(".destination [value=save]");
        await wait('!document.querySelector("#modified").textContent');
        let contents;
        for (let i = 0; i < 100; ++i) {
            try { contents = await readFile(`${downloads}/${basename(entry)}`, "utf8"); break; }
            catch { await new Promise(resolve => setTimeout(resolve, 20)); }
        }
        assert.equal(contents, downloaded);
        assert.equal(await readFile(entry, "utf8"), source, "Download must not modify server files");
        await evaluate('document.querySelector("#path").dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}))');
        await wait('!document.querySelector("#play").disabled');
        assert.equal(await evaluate('document.querySelector("#code").textContent'), downloaded, "Downloads also update the session filesystem");
        await set("#path", "examples/absent.janet");
        await evaluate('document.querySelector("#path").dispatchEvent(new KeyboardEvent("keydown", {key: "Enter", bubbles: true, cancelable: true}))');
        await wait('document.querySelector("#errors").textContent.includes("missing")');
        assert.equal(await evaluate('document.querySelector("#code").textContent'), downloaded);
        assert.deepEqual(diagnostics, []);
        await call("Page.navigate", {url: "about:blank"});
        console.log(`OK: shared editor in pure Wasm, ${entry}, bounded timeline, source tracking, drafts, stop, diagnostics, recovery and downloads`);
    }, {graphics: true});
} finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await rm(downloads, {recursive: true, force: true});
}
