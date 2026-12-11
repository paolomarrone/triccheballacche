import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {resolve} from "node:path";
import {serve} from "./server.mjs";
import {withBrowser} from "./chromium.mjs";
import {nativeEditor} from "./native.mjs";

const directory = await mkdtemp("build/test/chat-"), entry = `${directory}/score.janet`, catalog = `${directory}/catalog.json`;
const config = resolve(directory, "config");
const env = {XDG_CONFIG_HOME: config, APPDATA: config, XDG_DATA_HOME: config,
    SECRET_BACKEND: "service", DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent"};
const source = `(import ../../../lib/pattern :as p)
(def tone (daw/plugin :tone "build/test/fixture.perone" {:gain 0.02}))
(daw/output (daw/track tone))
(daw/tempo 120)
(daw/score (p/loop (p/map |[:note tone $ 100] (p/steps 0.5 [60 64 67 nil]))) {:quantum 0.5})
`;
const edit = source.replace("60 64 67", "48 55 60");
const server = serve(0);
let reply, last;
const model = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    if (req.method === "OPTIONS") { res.end(); return; }
    let body = "";
    for await (const chunk of req) body += chunk;
    last = {url: req.url, auth: req.headers.authorization, ...JSON.parse(body)};
    const {request} = JSON.parse(last.messages.at(-1).content);
    if (request === "question") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({choices: [{message: {content: "A loop."}}]}));
        return;
    }
    res.setHeader("Content-Type", "text/event-stream");
    const data = (content, finish_reason) => "data: " + JSON.stringify({choices: [{delta: {content}, finish_reason}]}) + "\r\n\r\n";
    res.write(": test\r\n\r\n" + data("Lower bass ♫ <img>"));
    reply = () => {
        const code = request === "error" ? '(error "broken proposal")\n' :
            request === "tempo" ? edit.replace("tempo 120", "tempo 128") : edit;
        res.write(data("\n```janet\n" + code + "```"));
        if (request !== "truncated") res.write(data("", "stop") + "data: [DONE]\n\n");
        res.end();
    };
    if (request !== "wait") reply();
}).listen(0, "127.0.0.1");

let app;
try {
    await writeFile(entry, source);
    await mkdir(`${config}/triccheballacche`, {recursive: true});
    const paths = {perone: ["build/test/fixture.perone"], clap: [], lv2: [], vst3: []};
    await writeFile(`${config}/triccheballacche/settings.json`, JSON.stringify({"plugin-paths": paths}));
    execFileSync("node", ["web/catalog.mjs", catalog, entry, "lib", "build/test/fixture.perone"]);
    for (const mode of ["web", "native"]) {
        if (mode === "native") app = nativeEditor(entry, env);
        const url = app ? await app.url : `http://127.0.0.1:${server.address().port}/editor/index.html?score=${entry}&project=../${catalog}`;
        await withBrowser(async ({call, evaluate, wait, set, click, key, diagnostics}) => {
            const code = 'document.querySelector("#code").textContent';
            const time = 'Number(document.querySelector("#time").value)';
            const revision = 'Number(document.querySelector("#timeline").dataset.revision)';
            const ready = '!document.querySelector("#proposal").hidden && !document.querySelector("#listen").disabled';
            const ask = async text => { await set("#prompt", text); await click("#send"); };
            await call("Page.navigate", {url});
            await wait('document.querySelector("#show-chat")?.disabled === false');
            await click("#show-chat");
            await click("#chat-settings");
            if (app) {
                assert.equal(await evaluate('document.querySelector("#chat-provider").value'), "chatgpt");
                await wait('!document.querySelector("#chatgpt-login").disabled');
                assert.equal(await evaluate('document.querySelector("#chatgpt-status").textContent'), "");
                assert(await evaluate('!!document.querySelector("#chatgpt-login").offsetWidth'));
                await set("#chat-provider", "api");
            } else assert(await evaluate('document.querySelector("#chat-provider").parentElement.hidden'));
            const endpoint = `http://127.0.0.1:${model.address().port}/v1`;
            await set("#chat-endpoint", endpoint + "?token=private");
            await set("#chat-key", "transient");
            assert(await evaluate('document.querySelector("#chat-remember").disabled'));
            await set("#chat-endpoint", endpoint);
            assert.equal(await evaluate('document.querySelector("#chat-key").value'), "");
            await set("#chat-model", "test");
            await set("#chat-key", "secret");
            if (mode === "web") {
                await click("#chat-remember");
                await wait('document.querySelector("#chat-key").placeholder === "Saved"');
                assert(!await evaluate('JSON.stringify(localStorage).includes("secret")'));
            } else if (process.platform === "linux") {
                await click("#chat-remember");
                await wait('document.querySelector("#chat-storage").textContent.includes("Cannot save")');
            }
            await click("#settings-dialog [data-close]");

            await ask("question");
            await wait('document.querySelector("#chat-log").textContent.includes("A loop.")');
            assert.equal(last.url, "/v1/chat/completions");
            assert.equal(last.auth, "Bearer secret");
            assert.equal(last.model, "test");
            assert(last.stream && !JSON.stringify(last.messages).includes("secret"));
            assert.equal(JSON.parse(last.messages.at(-1).content).score, source);

            if (app) {
                const prefs = JSON.parse(await readFile(`${config}/triccheballacche/chat.json`, "utf8"));
                assert.deepEqual(prefs, {provider: "api", url: endpoint, model: "test", savedFor: ""});
                assert(!app.log.includes("secret"));
            }
            await evaluate('window.beforeReload = true');
            await call("Page.reload");
            await wait('!window.beforeReload && document.querySelector("#show-chat")?.disabled === false');
            assert.equal(await evaluate('document.querySelector("#chat-settings").textContent'), "test");
            await click("#show-chat");
            assert.equal(await evaluate('document.querySelector("#chat-key").value'), "");
            await ask("question");
            await wait('document.querySelector("#chat-log").textContent.includes("A loop.")');
            assert.equal(last.auth, app ? undefined : "Bearer secret");
            await click("#chat-settings");
            await set("#chat-endpoint", endpoint + "/other");
            await click("#settings-dialog [data-close]");
            await ask("question");
            await wait('document.querySelector("#cancel").hidden');
            assert.equal(last.url, "/v1/other");
            assert.equal(last.auth, undefined);
            assert.equal(last.messages.length, 2, "Do not forward history to another endpoint");
            await click("#chat-settings");
            await set("#chat-endpoint", endpoint);
            if (!app) {
                await click("#chat-forget");
                await wait('document.querySelector("#chat-forget").hidden');
                assert(!await evaluate('JSON.stringify(sessionStorage).includes("secret")'));
            }
            await click("#settings-dialog [data-close]");
            await ask("wait");
            await wait('document.querySelector("#chat-log").textContent.includes("Lower bass ♫")');
            assert.equal(last.auth, undefined);
            assert.equal(last.messages.length, 2);
            assert.equal(await evaluate('document.querySelector("#chat-log img")'), null);
            await click("#cancel");
            await wait('document.querySelector("#cancel").hidden');
            assert(await evaluate('document.querySelector("#proposal").hidden'));
            await ask("truncated");
            await wait('document.querySelector("#chat-error").textContent.includes("connection closed")');
            assert(await evaluate('document.querySelector("#proposal").hidden'));

            await ask("wait");
            await wait('document.querySelector("#chat-log").textContent.includes("Lower bass ♫")');
            await set("#code", source + "# manual");
            reply();
            await wait('!document.querySelector("#proposal").hidden');
            assert(await evaluate('document.querySelector("#keep").disabled && document.querySelector("#listen").disabled'));
            await click("#discard");
            assert.equal(await evaluate(code), source + "# manual");
            await set("#code", source);
            await click("#play");
            await wait(time + " > 0.1");
            const initial = await evaluate(revision);
            await ask("error");
            await wait(ready);
            assert(await evaluate('document.querySelector("#errors").hidden'));
            await click("#listen");
            await wait('document.querySelector("#errors").textContent.includes("broken proposal")');
            assert.match(await evaluate('document.querySelector("#chat-error").textContent'), /broken proposal/);
            assert.equal(await evaluate(revision), initial);
            await click("#discard");

            await ask("bass");
            await wait(ready);
            assert.match(last.messages.at(-2).content, /\[Discarded\]$/);
            assert.equal(await evaluate(revision), initial);
            assert(JSON.parse(last.messages.at(-1).content).playheadSeconds > 0);
            await click("#diff");
            assert.match(await evaluate('document.querySelector("#changes .add").textContent'), /48 55 60/);
            const before = await evaluate(time);
            await click("#listen");
            await wait(revision + " > " + initial);
            assert.equal(await evaluate(code), source);
            assert.equal(await evaluate('document.querySelector("#listen").textContent'), "Original");
            await click("#listen");
            await wait(revision + " > " + (initial + 1));
            await click("#listen");
            await wait(revision + " > " + (initial + 2));
            await click("#discard");
            await wait(revision + " > " + (initial + 3));
            assert(await evaluate(time + " > " + before));
            assert.equal(await evaluate(code), source);

            // From rest the two versions may have different tempos. Discard must still stop playback.
            await click("#play");
            await ask("tempo");
            await wait(ready);
            await click("#listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await click("#listen");
            await wait(ready + ' && document.querySelector("#listen").textContent === "Listen"');
            await click("#listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await click("#discard");
            await wait('document.querySelector("#proposal").hidden');
            assert.equal(await evaluate('document.querySelector("#state").textContent'), "Audio off");
            assert.equal(await evaluate(code), source);

            await ask("bass");
            await wait(ready);
            await click("#listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await click("#keep");
            assert.equal(await evaluate(code), edit);
            assert.equal(await readFile(entry, "utf8"), source);
            assert(await evaluate('document.querySelector("#modified").textContent'));
            await click("#play");
            await wait('document.querySelector("#code").isContentEditable');
            await click("#code");
            await key("z", "KeyZ", 2);
            await wait(code + " === " + JSON.stringify(source));
            await ask("wait");
            await wait('!document.querySelector("#cancel").hidden');
            await evaluate('document.querySelector("#path").focus()');
            await key("Enter", "Enter");
            await wait('document.querySelector("#chat-log").childElementCount === 0');
            assert(await evaluate('document.querySelector("#cancel").hidden'));
            await ask("question");
            await wait('document.querySelector("#chat-log").textContent.includes("A loop.")');
            assert.equal(last.messages.length, 2);
            await click("#chat-close");
            await set("#code", "");
            await call("Emulation.setDeviceMetricsOverride", {width: 375, height: 660, deviceScaleFactor: 1, mobile: true});
            await click("#show-chat");
            await wait('document.querySelector("#chat").matches(":modal")');
            await click("#chat-clear");
            assert.equal(await evaluate('document.querySelector("#chat-log").childElementCount'), 0);
            await ask("bass");
            await wait(ready);
            assert.equal(JSON.parse(last.messages.at(-1).content).score, "");
            await click("#keep");
            await wait('document.querySelector("#chat").hidden');
            assert.equal(await evaluate(code), edit);
            await key("z", "KeyZ", 2);
            await wait(code + ' === ""');
            await set("#code", source);
            assert.deepEqual(diagnostics, []);
            await call("Page.navigate", {url: "about:blank"});
            console.log(`OK: ${mode} chat settings, key scope, cancellation, stale edits, live preview, discard, keep, undo and mobile`);
        }, {graphics: true});
        if (app) { await app.close(); app = undefined; }
    }
} finally {
    await app?.close();
    for (const s of [model, server]) { s.closeAllConnections(); s.close(); }
    await rm(directory, {recursive: true, force: true});
}
