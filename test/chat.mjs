import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {appendFile, mkdir, mkdtemp, readFile, rm, writeFile} from "node:fs/promises";
import {createServer} from "node:http";
import {resolve} from "node:path";
import {serve} from "./server.mjs";
import {withBrowser} from "./chromium.mjs";
import {nativeEditor} from "./native.mjs";
import {attachments} from "./attachments.mjs";
import {scoreReference} from "../editor/reference.js";

{
    const plugin = id => ({format: "perone", id, path: "/private/" + id, inputs: [{id: "gain"}]});
    const plugins = Array.from({length: 500}, (_, i) => plugin("other_" + i));
    const sounds = [{format: "perone", id: "mono", name: "acid-bass", params: {cutoff: 460}}];
    plugins.unshift(plugin("file:///private/synth"), {...plugin("broken"), error: "/private/broken"});
    plugins.push(plugin("mono"), plugin("live"), plugin("mda_delay"));
    const source = '(daw/plugin :bass ;s/acid-bass) # "other_0"';
    const ref = scoreReference({plugins, sounds}, source, "Try MDA Delay", p => p.id === "live");
    assert(ref.partial);
    assert.deepEqual(ref.plugins.filter(p => p.inputs).map(p => p.id), ["mda_delay", "mono", "live"]);
    assert.equal(ref.plugins[1].sounds["acid-bass"].cutoff, 460);
    assert(!JSON.stringify(ref).includes("/private") && !ref.plugins.some(p => p.id === "broken"));

    const synth = plugin("mono");
    synth.inputs = Array.from({length: 1000}, (_, i) => ({id: "control_" + i}));
    synth.inputs.push({id: "freq", name: "Cutoff"}, {id: "resonance"});
    const [mono] = scoreReference({plugins: [synth], sounds}, '(daw/plugin "mono" {:resonance 3})',
        "Lower the cutoff", () => false).plugins;
    assert(mono.partial);
    assert(mono.inputs.some(p => p.id === "freq") && mono.inputs.some(p => p.id === "resonance"));
}

const directory = await mkdtemp("build/test/chat-"), entry = `${directory}/score.janet`, catalog = `${directory}/catalog.json`;
const config = resolve(directory, "config");
const env = {XDG_CONFIG_HOME: config, APPDATA: config, XDG_DATA_HOME: config,
    SECRET_BACKEND: "service", DBUS_SESSION_BUS_ADDRESS: "unix:path=/nonexistent"};
const source = `(import ../../../lib/pattern :as p)
(def tone (daw/plugin :tone "build/test/fixture.perone" {:gain 0.02}))
(daw/output (daw/track tone {:name "Keys" :gain 0.5}))
(daw/tempo 120)
(def notes (p/map |[:note tone $ 100] (p/steps 0.5 [60 64 67 nil])))
(def gain (p/events 2 [[1 1 [:param tone :gain 0.025]]]))
(daw/score (p/loop (p/parallel [notes gain])) {:quantum 0.5})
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
    last.context = JSON.parse(last.messages.findLast(message => message.role === "user").content);
    const {request} = last.context;
    const result = last.messages.at(-1).role === "tool";
    const compare = request === "Compare Keys with its input";
    if (request === "hear-fail" && result) { res.end("{}"); return; }
    if (request.startsWith("hear") || compare) {
        res.setHeader("Content-Type", "application/json");
        const name = ["prepare_score", "listen", "inspect_score"].find(name => last.tools?.some(t => t.function.name === name));
        const args = name !== "listen" ? "{}" : compare ? '{"nodes":[1,0]}' : request.startsWith("hear ") ? request.slice(5) : "{}";
        const tool_calls = [{id: name, type: "function", function: {name, arguments: args}}];
        const message = last.tools ? {tool_calls} : {content: "Heard."};
        res.end(JSON.stringify({choices: [{message}]}));
        return;
    }
    if (request === "explain") {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({choices: [{message: {content: "**Bass**\n- Try `60` <img>"}}]}));
        return;
    }
    if (request === "question" || last.context.audio?.kind === "comparison" || (request === "inspect" && result)) {
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({choices: [{message: {content: result ? "Six notes." : "A loop."}}]}));
        return;
    }
    if (request === "inspect-json" && !result) {
        res.setHeader("Content-Type", "application/json");
        const tool_calls = [{id: "abc", type: "function", function: {name: "inspect_score", arguments: "{}"}}];
        res.end(JSON.stringify({choices: [{message: {tool_calls}, finish_reason: "tool_calls"}]}));
        return;
    }
    res.setHeader("Content-Type", "text/event-stream");
    const data = (content, finish_reason) => "data: " + JSON.stringify({choices: [{delta: {content}, finish_reason}]}) + "\r\n\r\n";
    if (request === "inspect") {
        const tool = part => "data: " + JSON.stringify({choices: [{delta: {tool_calls: [{index: 0, ...part}]}}]}) + "\n\n";
        res.write(data("Checking.") + tool({id: "abc", type: "function", function: {name: "inspect_score", arguments: "{"}}));
        reply = () => res.end(tool({function: {arguments: "}"}}) + data("", "tool_calls") + "data: [DONE]\n\n");
        return;
    }
    res.write(": test\r\n\r\n" + data("Lower bass ♫ <img>"));
    reply = () => {
        const code = request === "error" ? '(error "broken proposal")\n' :
            request === "tempo" ? edit.replace("tempo 120", "tempo 128") :
            request === "use this sound" ? edit.replace("{:gain 0.02}", "{:gain 0.02} " + last.context.selectedSounds?.[0]?.overrides) :
            request === "refine" ? last.context.score.replace("48 55 60", "36 43 48") : edit;
        if (request === "edit-loop")
            res.write(data('\n```janet-edit\n[{"find":"60 64 67","replace":"48 55 60"}]\n```'));
        else res.write(data("\n```janet\n" + code + "```"));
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
    const files = JSON.parse(await readFile(catalog, "utf8"));
    const music = files.find(file => file.path === "lib/music.janet");
    await appendFile(resolve(directory, music.url), '\n(defn probe [] "body-only")\n(defn hidden :private "private-doc" [] nil)\n');
    for (const mode of ["web", "native"]) {
        if (mode === "native") app = nativeEditor(entry, env);
        const url = app ? await app.url : `http://127.0.0.1:${server.address().port}/editor/index.html?score=${entry}&project=../${catalog}`;
        await withBrowser(async ({call, reload, evaluate, wait, set, click, key, selectText, diagnostics}) => {
            const code = 'document.querySelector("#code").textContent';
            const time = 'Number(document.querySelector("#time").value)';
            const revision = 'Number(document.querySelector("#timeline").dataset.revision)';
            const ready = '!document.querySelector("#proposal").hidden && !document.querySelector("#listen").disabled';
            const ask = async text => { await set("#prompt", text); await click("#send"); };
            await call("Page.navigate", {url});
            await wait('document.querySelector("#show-chat")?.disabled === false');
            const rect = id => evaluate(`document.getElementById("${id}").getBoundingClientRect().toJSON()`);
            assert.equal((await rect("window-controls")).width, 0, "Browsers have their own window controls");
            assert((await rect("views")).left >= (await rect("examples")).right);
            assert((await rect("show-chat")).left > (await rect("views")).left);
            assert.equal((await rect("chat-split")).width, 0);
            await click("#show-chat");
            const originalWidth = (await rect("chat")).width;
            const dragChat = async dx => {
                const divider = await rect("chat-split");
                const x = divider.left + divider.width / 2, y = divider.top + divider.height / 2;
                await call("Input.dispatchMouseEvent", {type: "mousePressed", x, y, button: "left", clickCount: 1});
                await call("Input.dispatchMouseEvent", {type: "mouseMoved", x: x + dx, y, button: "left", buttons: 1});
                await call("Input.dispatchMouseEvent", {type: "mouseReleased", x: x + dx, y, button: "left", clickCount: 1});
            };
            await dragChat(-150);
            assert.equal((await rect("chat")).width, originalWidth + 150);
            await key("ArrowRight");
            assert.equal((await rect("chat")).width, originalWidth + 130);
            await click("#chat-close");
            await click("#show-chat");
            assert.equal((await rect("chat")).width, originalWidth + 130);
            await dragChat(400);
            assert.equal((await rect("chat")).width, 300);
            await dragChat(-900);
            assert.equal((await rect("workspace")).width, 360);
            await click("#chat-split", 2);
            assert.equal((await rect("chat")).width, originalWidth);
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
            assert(!("reasoning_effort" in last));
            assert(last.stream && !JSON.stringify(last.messages).includes("secret"));
            const first = last.context;
            assert.equal(first.score, source);
            const {api, plugins} = first.reference;
            assert(api.some(line => line.startsWith("(daw/note node seconds duration pitch &opt velocity channel)")));
            assert(api.some(line => line.startsWith("(pattern/loop pattern)")));
            assert(api.some(line => line.startsWith("(music/degree root intervals n)")));
            assert(!api.some(line => line.includes("daw/check-command")));
            if (mode === "web") {
                assert(api.some(line => line.startsWith("(music/probe)")));
                assert(!api.some(line => /body-only|private-doc/.test(line)));
            }
            assert.equal(plugins.length, 1);
            assert.equal(plugins[0].id, "fixture");
            assert.deepEqual(plugins[0].inputs, [
                {id: "gain", name: 'Intensity "音"', unit: "linear", min: 0, max: 1, default: 0.5, choices: {Silent: 0, Full: 1}},
                {id: "mode", name: "mode", min: 0, max: 3, default: 0, integer: true}
            ]);
            assert(!JSON.stringify(first.reference).includes("build/test"));

            if (app) {
                const prefs = JSON.parse(await readFile(`${config}/triccheballacche/chat.json`, "utf8"));
                assert.deepEqual(prefs, {provider: "api", url: endpoint, model: "test", savedFor: ""});
                assert(!app.log.includes("secret"));
            }
            await click("#chat-settings");
            assert.equal(await evaluate('document.querySelector("#audio-effort").value'), "low");
            await set("#chat-effort", "high");
            await set("#audio-effort", "medium");
            await click("#settings-dialog [data-close]");
            if (app) await wait('webui.call("chatSettings", "load").then(json => JSON.parse(json).audioEffort === "medium")');
            await reload();
            await wait('document.querySelector("#show-chat")?.disabled === false');
            assert.equal(await evaluate('document.querySelector("#chat-settings").textContent'), "test");
            await click("#show-chat");
            assert.equal(await evaluate('document.querySelector("#chat-key").value'), "");
            await ask("question");
            await wait('document.querySelector("#chat-log").textContent.includes("A loop.")');
            assert.equal(last.auth, app ? undefined : "Bearer secret");
            assert.equal(last.reasoning_effort, "high");
            assert.equal(await evaluate('document.querySelector("#audio-effort").value'), "medium");
            await click("#chat-settings");
            await set("#chat-endpoint", endpoint + "/other");
            await click("#settings-dialog [data-close]");
            await ask("question");
            await wait('document.querySelector("#cancel").hidden');
            assert.equal(last.url, "/v1/other");
            assert(!("reasoning_effort" in last), "Effort resets when switching endpoints");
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
            await click("#code");
            await selectText("#code", source.indexOf("(def notes"), source.indexOf("(daw/score"));
            await wait('document.querySelector("#chat-context").textContent === "L5–6"');
            await click("#prompt");
            await ask("explain");
            await wait('document.querySelector("#chat-log strong")');
            assert.deepEqual(last.context.selectedLines, [5, 6]);
            assert.equal(await evaluate('document.querySelector("#chat-log code").textContent'), "60");
            assert.equal(await evaluate('document.querySelector("#chat-log img")'), null);
            await selectText("#code", 0);
            await click("#play");
            await wait(time + " > 0.1");
            const initial = await wait(revision);
            await click("#views");
            const setMode = async value => {
                const mode = 'document.querySelector(".plugin-body > div:not([inert])")?.shadowRoot?.querySelectorAll("input")[1]';
                await wait(`Boolean(${mode})`);
                await evaluate(`(() => { const input = ${mode}; input.value = ${value};
                    input.dispatchEvent(new Event("input")); input.dispatchEvent(new Event("change")); })()`);
            };
            await setMode(1);
            await click("#show-chat");
            await ask("error");
            await wait(ready);
            const target = {node: 0, key: "tone", name: "Perone host fixture", format: "perone", plugin: "fixture", line: 2};
            assert.deepEqual(last.context.pluginChanges, [{...target, parameters: "{:mode 3}"}],
                "Closed panels retain edits, without output or automation values");
            assert(await evaluate('document.querySelector("#errors").hidden'));
            await click("#listen");
            await wait('document.querySelector("#errors").textContent.includes("broken proposal")');
            assert.match(await evaluate('document.querySelector("#chat-error").textContent'), /broken proposal/);
            assert.equal(await evaluate(revision), initial);
            assert(await evaluate('document.querySelector("#keep").disabled'));
            await click("#fix");
            await wait(ready);
            assert.match(last.context.previewError, /broken proposal/);
            assert(last.context.draft && last.context.score.includes("broken proposal"));
            assert(await evaluate('!document.querySelector("#keep").disabled'));
            await click("#discard");

            const attachSound = async () => {
                await click("#views");
                await click('.plugin button[aria-label="Janet sound"]');
                await wait('document.querySelector("#sound-dialog").open');
                await click("#sound-chat");
                await wait('document.querySelector("#chat").open && !document.querySelector("#plugins").open');
            };
            await set("#prompt", "use this sound");
            await attachSound();
            await click('#chat-selections button[aria-label="Remove sound :tone"]');
            assert.equal(await evaluate('document.querySelector("#chat-selections").childElementCount'), 0);
            await attachSound();
            assert.equal(await evaluate('document.querySelector("#prompt").value'), "use this sound");
            await click("#views");
            await setMode(0);
            await click("#show-chat");
            await click("#send");
            await wait(ready);
            assert.deepEqual(last.context.selectedSounds, [{...target, settings: "{:gain 0.02 :mode 3}", overrides: "{:mode 3}"}]);
            assert.equal(last.context.pluginChanges, undefined);
            assert.equal(await evaluate('document.querySelector("#chat-selections").childElementCount'), 0);
            assert.equal(await evaluate(code), source);
            await click("#diff");
            assert.match(await evaluate('document.querySelector("#changes").textContent'), /:mode 3/);
            await click("#discard");

            await ask("bass");
            await wait(ready);
            assert.equal(last.context.selectedSounds, undefined);
            assert(!last.messages.slice(1, -1).some(m => m.content.includes('"selectedSounds"')));
            assert.match(last.messages.at(-2).content, /\[Discarded\]$/);
            assert.equal(await evaluate(revision), initial);
            assert(last.context.playheadSeconds > 0);
            assert.equal(last.context.loop, undefined, "A repeating pattern alone leaves the transport range unset");
            assert(!last.tools);
            await click("#diff");
            assert.match(await evaluate('document.querySelector("#changes .add").textContent'), /48 55 60/);
            await attachSound();
            await ask("question");
            await wait('document.querySelector("#cancel").hidden');
            assert(last.context.draft && last.context.score === edit);
            const [reference] = last.context.selectedSounds;
            assert.equal(reference.settings, "{:gain 0.02}");
            for (const field of ["node", "line", "overrides"])
                assert(!(field in reference), "An unplayed draft cannot inherit " + field);
            assert(await evaluate(ready));
            await ask("truncated");
            await wait('document.querySelector("#chat-error").textContent.includes("connection closed")');
            assert(await evaluate(ready));
            await ask("refine");
            await wait('document.querySelector("#changes .add")?.textContent.includes("36 43 48")');
            assert.equal(last.context.score, edit);
            assert.equal(await evaluate(code), source);
            const before = await evaluate(time);
            await click("#listen");
            await wait(revision + " > " + initial);
            assert.equal(await evaluate(code), source);
            assert.equal(await evaluate('document.querySelector("#listen").textContent'), "Original");
            await wait('document.querySelector("#proposal-note").textContent.includes("Changed: Keys")');
            await click("#listen");
            await wait(revision + " > " + (initial + 1));
            await click("#listen");
            await wait(revision + " > " + (initial + 2));
            await click("#discard");
            await wait(revision + " > " + (initial + 3));
            assert(await evaluate(time + " > " + before));
            assert.equal(await evaluate(code), source);

            await click("#play");
            await click("#rewind");
            await wait(time + " === 0");
            // Attach a take without applying it. Send only the Janet performance on the next turn.
            const attachTake = async value => {
                await click("#record");
                await wait('document.querySelector("#state").textContent === "Recording"');
                await click("#views");
                await setMode(value);
                await click("#record");
                await wait('document.querySelector("#take-dialog").open');
                const take = await evaluate('document.querySelector("#take-code").textContent');
                assert.match(take, /daw\/param node (?:t|[\d.]+) :mode/);
                const previous = last;
                await click("#take-chat");
                await wait('document.querySelector("#chat-selections button")');
                assert.equal(last, previous);
                assert.equal(await evaluate(code), source);
                return take;
            };
            await set("#prompt", "question");
            const take = await attachTake(1);
            assert(await evaluate(`(() => {
                const event = new Event("beforeunload", {cancelable: true});
                window.dispatchEvent(event);
                return event.defaultPrevented;
            })()`), "An unsent take must survive cancelling a close");
            await click("#chat-selections .review-take");
            await wait('document.querySelector("#take-dialog").open');
            assert.equal(await evaluate('document.querySelector("#take-code").textContent'), take);
            assert(await evaluate('!document.querySelector("#take-listen").hidden'));
            await click("#take-discard");
            assert.equal(await evaluate('document.querySelector("#prompt").value'), "question");
            await ask("truncated");
            await wait('document.querySelector("#chat-error").textContent.includes("connection closed")');
            assert.equal(last.context.selectedTakes[0].janet, take);
            await ask("question");
            await wait('document.querySelector("#cancel").hidden');
            assert.equal(last.context.score, source);
            const [performance] = last.context.selectedTakes;
            assert(performance.to > 0);
            assert.deepEqual(performance, {from: 0, to: performance.to, janet: take});
            assert(!last.context.audio && !last.context.selectedSounds);
            await click("#chat-log .review-take");
            assert.equal(await evaluate('document.querySelector("#take-code").textContent'), take);
            await click("#take-discard");
            assert.equal(await evaluate('document.querySelector("#chat-selections").childElementCount'), 0);
            await ask("question");
            await wait('document.querySelector("#cancel").hidden');
            assert(!last.messages.slice(1).some(m => m.content.includes('"selectedTakes"')));

            await attachTake(0);
            await attachSound();
            assert.equal(await evaluate('document.querySelector("#chat-selections").childElementCount'), 2);
            await set("#code", source + "# revised");
            await ask("question");
            await wait('document.querySelector("#cancel").hidden');
            assert(last.context.selectedTakes[0].referenceOnly);
            assert.equal(last.context.selectedSounds[0].key, "tone");
            assert(!("node" in last.context.selectedSounds[0]));
            await set("#code", source);
            await click("#rewind");
            await wait(time + " === 0");
            const askLoop = async () => {
                await ask("question");
                await wait('document.querySelector("#cancel").hidden');
                return last.context.loop;
            };
            // A range created during a preview belongs to the preview.
            await ask("bass");
            await wait(ready);
            await click("#listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await click("#loop");
            await wait('document.querySelector("#loop").checked');
            await click("#discard");
            await wait('document.querySelector("#proposal").hidden');
            assert(await evaluate('document.querySelector("#loop-range").hidden'));
            assert.equal(await askLoop(), undefined);

            await click("#loop");
            assert.deepEqual(await askLoop(), {from: 0, to: 2, enabled: true});
            assert.equal(last.context.music.bpm, 120);
            assert.deepEqual(last.context.music.range.to, {bar: 2, beat: 1});
            assert.deepEqual(last.context.music.parts[0].events[0], [0, .5, [60]]);
            assert.equal(last.context.playheadSeconds, 0);
            assert.equal(last.tools[0].function.name, "inspect_score");
            assert(!last.messages.some(m => m.role === "tool"));

            // Use the real mix and the two real bridges. Only the paid endpoint is stubbed.
            await evaluate(`{
                const fetch = window.fetch;
                window.recordings = [];
                window.inspections = [];
                window.voice = {speech: "Raddoppia il basso", music: "Two short rising notes.", beatbox: []};
                window.audioReads = 0;
                window.fetch = async (url, options) => {
                    if (String(url).startsWith("data:audio/")) ++window.audioReads;
                    if (url !== "https://api.openai.com/v1/responses") return fetch(url, options);
                    recordings.push({auth: options.headers.Authorization, ...JSON.parse(options.body)});
                    if (inspections.length && recordings.at(-1).tools) {
                        return Response.json({status: "completed", output: [
                            {type: "reasoning", encrypted_content: "opaque", summary: []},
                            {type: "function_call", call_id: "call-" + recordings.length, name: "inspect_audio",
                                arguments: JSON.stringify(inspections.shift())}
                        ]});
                    }
                    const text = recordings.at(-1).text?.format.name === "voice" ? JSON.stringify(voice) : "Short notes.";
                    return Response.json({status: "completed", output: [{type: "message",
                        content: [{type: "output_text", text}]}]});
                };
            }`);
            await click("#play");
            await wait(time + " > 0.1");
            await askLoop();
            assert.equal(last.tools.length, 1, "Audio requires its own key");
            assert.match(last.context.listenUnavailable, /Configure Audio/);
            await click("#chat-settings");
            await click("#chat-audio summary");
            assert.equal(await evaluate('document.querySelector("#audio-request-limit").textContent'), "3");
            await set("#audio-key", "audio-secret");
            if (!app) {
                await click("#audio-remember");
                await wait('document.querySelector("#audio-key").placeholder === "Saved"');
                assert(!await evaluate('JSON.stringify(localStorage).includes("audio-secret")'));
            }
            await click("#settings-dialog [data-close]");
            const approve = "#chat-log .settings-actions button:first-child", done = 'document.querySelector("#cancel").hidden';
            const current = await evaluate(revision);
            await ask("hear");
            await wait('document.querySelector("#chat-log .settings-actions button")');
            assert.match(await evaluate('document.querySelector("#chat-log").textContent'), /1–3 paid OpenAI requests/);
            assert.deepEqual(last.tools.map(tool => tool.function.name), ["inspect_score", "listen"]);
            assert.equal(last.parallel_tool_calls, false);
            assert.equal(last.auth, undefined);
            await click("#chat-log .settings-actions button:last-child");
            await wait(done);
            assert.deepEqual(JSON.parse(last.messages.at(-3).content), {skipped: true});
            await ask("hear");
            await click(approve);
            await wait('document.querySelector("#chat-log").textContent.includes("Capturing")');
            await click("#cancel");
            await wait(done);
            await ask("hear");
            await wait('document.querySelector("#chat-log .settings-actions button")');
            await click("#loop");
            await click(approve);
            await wait('document.querySelector("#chat-error").textContent.includes("loop changed")');
            // Let the audio callback consume the first loop edit before reversing it.
            await wait(time + " > " + (await evaluate(time) + .05));
            await click("#loop");
            assert.equal(await evaluate("recordings.length"), 0);
            await ask("hear");
            await wait(time + " !== " + await evaluate(time));
            await click(approve);
            await wait(done);
            assert.equal(await evaluate('document.querySelector("#chat-error").textContent'), "");
            const [audio] = await evaluate("recordings");
            assert.equal(await evaluate("recordings.length"), 1);
            assert.equal(await evaluate("audioReads"), 0, "A direct answer needs no local decoding");
            assert.equal(audio.auth, "Bearer audio-secret");
            assert.equal(audio.model, "gpt-6.3-astra");
            assert.equal(audio.store, false);
            assert.deepEqual(audio.reasoning, {effort: "medium"});
            assert.equal(audio.tools[0].name, "inspect_audio");
            assert.equal(audio.parallel_tool_calls, false);
            assert(!JSON.stringify(audio.input).includes("daw/"));
            const clip = audio.input[0].content[0];
            assert.equal(clip.type, "input_audio");
            assert.match(clip.audio_url, /^data:audio\/wav;base64,/);
            const wav = Buffer.from(clip.audio_url.split(",")[1], "base64");
            assert.equal(wav.toString("ascii", 0, 4), "RIFF");
            assert.equal(wav.readUInt32LE(4), wav.length - 8);
            assert.equal(wav.toString("ascii", 8, 16), "WAVEfmt ");
            assert.equal(wav.readUInt16LE(22), 2);
            assert.equal(wav.readUInt16LE(34), 16);
            assert.equal(wav.readUInt32LE(40), wav.length - 44);
            assert.equal(wav.length, 44 + 2 * 4 * wav.readUInt32LE(24));
            assert(wav.subarray(44).some(Boolean));
            assert.deepEqual(JSON.parse(last.messages.at(-3).content), {from: 0, to: 2, report: "Short notes."});
            assert(!/data:audio|audio-secret/.test(JSON.stringify(last)));
            assert.equal(await evaluate(revision), current);
            await click("#play");
            await click("#rewind");
            await askLoop();
            assert.deepEqual(last.tools.map(t => t.function.name), ["inspect_score", "listen"]);
            await ask("hear");
            await wait('document.querySelector("#chat-log .settings-actions button")?.textContent === "Play & send"');
            await click("#chat-log .settings-actions button:last-child");
            await wait(done);
            assert.equal(await evaluate(time), 0);
            assert.equal(await evaluate("recordings.length"), 1);
            const heard = JSON.parse(last.messages.find(m => m.role === "user" && m.content.includes('"playback"')).content);
            assert.deepEqual(heard.playback.outputs, ["Mix"]);
            assert.equal(heard.playback.report, "Short notes.");
            assert.equal(heard.playback.scoreHash, last.context.scoreHash);
            assert(!JSON.stringify(last).includes("data:audio"));
            await click('.recording button[aria-label="Play Mix"]');
            await wait('document.querySelector(\'.recording button[aria-label="Pause Mix"]\')');
            await wait('Number(document.querySelector(".recording input").value) > 0');
            await click('.recording button[aria-label="Pause Mix"]');
            assert.equal(await evaluate("recordings.length"), 1);
            await attachments({call, click, wait, evaluate, set, ask, last: () => last});
            await click("#play");
            await wait(time + " > 0.1");
            const sent = await evaluate("recordings.length");
            for (const nodes of [[1, 1], [0, 1, 2], [-1], ["0"], null]) {
                await ask("hear " + JSON.stringify({nodes}));
                await wait(done);
                assert.match(await evaluate('document.querySelector("#chat-error").textContent'), /audio output/);
            }
            await evaluate(`window.inspections = [0, 1].map(node => ({
                node, view: "measurements", from: 0, to: .1, lowHz: 0, highHz: 8000
            }))`);
            await ask('hear {"nodes":[1,0]}');
            await wait('document.querySelector("#chat-log .settings-actions button")');
            assert.deepEqual(last.context.audioOutputs[1], {id: 1, name: "Keys", track: true, mix: true, inputs: [0]});
            assert.match(await evaluate('document.querySelector("#chat-log").lastElementChild.textContent'),
                /Keys \(#1\) and .* \(#0\) separately, A–B/);
            assert.equal(await evaluate("recordings.length"), sent);
            await click(approve);
            await wait(done);
            assert.equal(await evaluate("recordings.length"), sent + 3);
            const pair = await evaluate("recordings.at(-3)");
            assert.deepEqual(pair.tools[0].parameters.properties.node.enum, [1, 0]);
            assert.deepEqual(pair.input[0].content.map(p => p.type), ["input_audio", "input_audio", "input_text"]);
            const [track, dry] = pair.input[0].content.slice(0, 2).map(p => Buffer.from(p.audio_url.split(",")[1], "base64"));
            assert.equal(track.length, wav.length);
            assert.equal(dry.length, wav.length);
            assert(track.readInt16LE(44) > 0);
            assert(Math.abs(2 * track.readInt16LE(44) - dry.readInt16LE(44)) <= 1);
            assert.deepEqual(JSON.parse(last.messages.at(-3).content), {from: 0, to: 2, nodes: [1, 0], report: "Short notes."});
            assert(!/data:audio|audio-secret/.test(JSON.stringify(last)));
            await ask('hear {"nodes":[0]}');
            await click(approve);
            await wait(done);
            assert.equal(await evaluate("recordings.length"), sent + 4);
            const single = await evaluate("recordings.at(-1).input[0].content");
            assert.deepEqual(single.map(p => p.type), ["input_audio", "input_text"]);
            assert(single[0].audio_url === pair.input[0].content[1].audio_url);
            await click("#play");
            await click("#rewind");
            await ask("inspect");
            await wait('document.querySelector("#chat-log").lastElementChild.textContent === "Checking."');
            const ruler = await evaluate('document.querySelector("#loop-ruler").getBoundingClientRect().toJSON()');
            const second = await evaluate('1 / Number(document.querySelector("#score-canvas").dataset.scale)');
            for (const type of ["mousePressed", "mouseMoved", "mouseReleased"])
                await call("Input.dispatchMouseEvent", {type, x: ruler.x + (type === "mousePressed" ? 1 : 2) * second,
                    y: ruler.y + 10, button: "left", buttons: type === "mouseReleased" ? 0 : 1});
            reply();
            await wait('document.querySelector("#cancel").hidden');
            assert.equal(await evaluate('document.querySelector("#chat-log").lastElementChild.textContent'), "Six notes.");
            assert.deepEqual(last.tools.map(t => t.function.name), ["listen"]);
            assert.equal(last.messages.at(-2).tool_calls[0].function.arguments, "{}");
            assert.equal(last.messages.at(-2).content, "Checking.");
            assert.equal(last.messages.at(-1).tool_call_id, "abc");
            const excerpt = JSON.parse(last.messages.at(-1).content);
            assert.deepEqual(excerpt.tracks[0].chain, [0, 1]);
            assert.deepEqual(excerpt.nodes[0].notes.map(n => n[0]), [0, .25, .5, 1, 1.25, 1.5], "Use A–B at Send");
            assert.deepEqual(excerpt.nodes[0].notes[0], [0, .25, 60, 100, [5]]);
            assert.equal(excerpt.automation[0].parameter, "gain");
            assert.deepEqual(excerpt.automation[0].points[1], [.5, .025, [6]]);
            assert(!last.messages.at(-1).content.includes("build/test"));
            assert.deepEqual(await askLoop(), {from: 1, to: 3, enabled: true});
            assert(!last.messages.some(m => m.role === "tool" || m.tool_calls), "Events stay out of history");
            await ask("inspect-json");
            await wait(ready);
            assert.equal(JSON.parse(last.messages.at(-1).content).nodes[0].notes[0][0], 1);
            await click("#discard");
            await set("#code", source + "# draft");
            assert.equal(await askLoop(), undefined, "The range belongs to the evaluated score");
            assert.equal(last.context.playheadSeconds, undefined);
            assert.deepEqual(last.tools.map(t => t.function.name), ["prepare_score"]);
            await ask("hear");
            await wait('document.querySelector("#chat-log .settings-actions button")?.textContent === "Prepare"');
            await set("#code", source);
            await click(approve);
            await wait('document.querySelector("#chat-error").textContent.includes("score or playback changed")');

            // A replacement score must never answer an inspection of the previous revision.
            await ask("inspect");
            await wait('document.querySelector("#chat-log").lastElementChild.textContent === "Checking."');
            const previous = await evaluate(revision);
            await set("#code", edit);
            await click("#play");
            await wait(revision + " > " + previous);
            reply();
            await wait('document.querySelector("#chat-error").textContent.includes("score changed")');
            assert.equal(last.messages.at(-1).role, "user");
            await click("#play");
            await set("#code", source);
            await click("#play");
            await wait('document.querySelector("#state").textContent === "Playing"');
            await click("#play");
            await wait('document.querySelector("#state").textContent === "Ready"');

            // Submit in the same event turn, before the transport acknowledges the toggle.
            await set("#prompt", "tempo");
            await evaluate('document.querySelector("#loop").click(); document.querySelector("#send").click()');
            await wait(ready);
            assert.deepEqual(last.context.loop, {from: 1, to: 3, enabled: false});
            assert.deepEqual(last.tools.map(t => t.function.name), ["listen"]);

            // From rest the two versions may have different tempos. Discard must still stop playback.
            await click("#listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await wait('document.querySelector("#proposal-note").textContent.includes("Tempo changed")');
            assert(!await evaluate('document.querySelector("#proposal-note").textContent.includes("outside A–B")'));
            await click("#listen");
            await wait(ready + ' && document.querySelector("#listen").textContent === "Preview"');
            await click("#listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await click("#discard");
            await wait('document.querySelector("#proposal").hidden');
            assert.equal(await evaluate('document.querySelector("#state").textContent'), "Ready");
            assert.equal(await evaluate(code), source);

            await ask("bass");
            await wait(ready);
            await click("#listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await ask("question");
            await wait(done);
            assert(last.context.draft && last.context.score === edit);
            assert.match(last.context.eventChanges, /Changed: Keys/);
            assert(last.tools.some(t => t.function.name === "listen"));
            await click("#keep");
            await wait('document.querySelector("#proposal").hidden');
            assert.equal(await evaluate(code), edit);
            assert.equal(await readFile(entry, "utf8"), source);
            assert(await evaluate('document.querySelector("#modified").textContent'));
            await click("#show-history");
            await click("#version-list button:last-child");
            await wait('document.querySelector("#version-list button:last-child[aria-pressed=true]")');
            await click("#version-listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            await click("#history-close");
            await wait('document.querySelector("#state").textContent === "Playing"');
            assert.equal(await evaluate(code), edit);
            await click("#play");
            await wait('document.querySelector("#code").isContentEditable');
            await evaluate('document.querySelector("#time").focus(); document.querySelector("#time").value = "1.5"');
            await key("Enter");
            await wait(time + " === 1.5");
            await click("#loop");
            await wait('document.querySelector("#loop").checked');
            await click('[data-listen="2"]');
            await wait('document.querySelector(\'[data-listen="2"]\').getAttribute("aria-pressed") === "true"');
            await click("#show-history");
            await wait('document.querySelectorAll("#version-list button").length === 2');
            assert.match(await evaluate('document.querySelector("#version-list button").textContent'), /Lower bass.*AI/);
            await click("#version-list [aria-current]");
            await wait('document.querySelector("#version-list [aria-current][aria-pressed=true] strong")?.textContent === "Current"');
            assert(!await evaluate('document.querySelector("#version-list img")'));
            await click("#version-diff");
            assert.equal(await evaluate('document.querySelector("#version-changes").textContent'), "No changes");
            await click("#version-listen");
            await wait('document.querySelector("#version-listen").textContent === "Stop"');
            await click("#version-listen");
            await wait('document.querySelector("#state").textContent === "Ready"');
            await click("#version-list button:last-child");
            await wait('document.querySelector("#version-list button:last-child[aria-pressed=true]")');
            await wait('document.querySelector("#version-changes .add")');
            assert(await evaluate('document.querySelector("#version-list button:first-child").hasAttribute("aria-current")'));
            assert.match(await evaluate('document.querySelector("#version-changes .add").textContent'), /60 64 67/);
            await click("#version-listen");
            await wait('document.querySelector("#state").textContent.includes("preview")');
            assert.equal(await evaluate(code), edit);
            await click("#history-close");
            await wait('!document.querySelector("#history").open');
            assert.equal(await evaluate('document.querySelector("#state").textContent'), "Ready");
            assert.equal(await evaluate(time), 1.5);
            assert(await evaluate('document.querySelector("#loop").checked'));
            assert(await evaluate('!!document.querySelector(\'[data-listen="2"][aria-pressed="true"]\')'));
            await click("#loop");
            await click("#code");
            await key("z", "KeyZ", 2);
            await wait(code + " === " + JSON.stringify(source));
            const manual = source + "# Another draft ♫\n";
            await set("#code", manual);
            await click("#show-history");
            await click("#version-list button:first-child");
            await wait('!document.querySelector("#version-proposal").hidden');
            await click("#version-keep");
            await wait(code + " === " + JSON.stringify(edit));
            await click("#history-close");
            assert.equal(await evaluate(code), edit);
            assert.equal(await readFile(entry, "utf8"), source);
            await click("#code");
            await key("z", "KeyZ", 2);
            await wait(code + " === " + JSON.stringify(manual));
            await set("#code", source);
            await ask("wait");
            await wait('!document.querySelector("#cancel").hidden');
            await wait('document.querySelector("#chat-log").lastElementChild.textContent.includes("Lower bass")');
            const manualChanges = last.context.comparison;
            assert.match(last.messages.at(-4).content, /Lower bass.*\[Kept\]$/);
            assert.equal(last.messages.at(-2).content, "A loop.");
            assert.match(manualChanges.id, /^[a-f0-9]{64}$/);
            assert.match(manualChanges.diff, /- .*48 55 60.*\n\+ .*60 64 67/);
            await evaluate('document.querySelector("#path").focus()');
            await key("Enter", "Enter");
            await wait('document.querySelector("#chat-log").childElementCount === 0');
            assert(await evaluate('document.querySelector("#cancel").hidden'));
            await ask("question");
            await wait('document.querySelector("#chat-log").textContent.includes("A loop.")');
            assert.equal(last.messages.length, 2);
            assert(!last.context.comparison);
            assert.equal(last.context.loop, undefined);
            // From a fresh document, prepare only after approval. Arm before the
            // first device block and rewind a finished score just like Play.
            await set("#code", source.replace(":quantum 0.5", ":duration 0.25"));
            await ask("hear");
            await wait('document.querySelector("#chat-log .settings-actions button")?.textContent === "Prepare"');
            await click(approve);
            await wait('document.querySelector("#chat-log .settings-actions button")?.textContent === "Play & send"');
            assert.equal(JSON.parse(last.messages.at(-1).content).audioOutputs[1].name, "Keys");
            assert.equal(await evaluate(time), 0);
            for (let pass = 0; pass < 2; ++pass) {
                if (pass) {
                    await ask("hear");
                    await wait('document.querySelector("#chat-log .settings-actions button")?.textContent === "Play & send"');
                    assert.match(await evaluate('document.querySelector("#chat-log").lastElementChild.textContent'), /from the start/);
                }
                await click(approve);
                await wait(done);
                assert.equal(await evaluate('document.querySelector("#chat-error").textContent'), "");
                assert.deepEqual(JSON.parse(last.messages.at(-1).content), {from: 0, to: .25, report: "Short notes."});
                await wait('document.querySelector("#state").textContent === "Ready"');
            }
            await ask("hear-fail");
            await click(approve);
            await wait(done);
            assert(await evaluate('!document.querySelector("#chat-error").hidden'));
            assert.equal(await evaluate('document.querySelectorAll(".recording").length'), 3);

            // Same range, two revisions. Only the comparison report goes to the chat provider.
            await click("#loop");
            await wait('document.querySelector("#loop").checked');
            await ask("edit-loop");
            await wait(ready);
            await click("#compare-loop");
            await wait('document.querySelector("#chat-log .settings-actions button")?.textContent === "Compare & send"');
            await click(approve);
            await wait(done);
            assert.equal(await evaluate('document.querySelector("#chat-error").textContent'), "");
            const pairReport = last.context.audio;
            assert.equal(pairReport.kind, "comparison");
            assert(!("nodes" in pairReport));
            assert.deepEqual(await evaluate('recordings.at(-1).tools[0].parameters.properties.node.enum'), [0, 1]);
            assert.equal(pairReport.to - pairReport.from, .25);
            assert.equal(pairReport.versions.draft, last.context.scoreHash);
            assert.notEqual(pairReport.versions.original, pairReport.versions.draft);
            assert(!JSON.stringify(last.messages).includes("data:audio"));
            assert.equal(await evaluate('recordings.at(-1).input[0].content.filter(p => p.type === "input_audio").length'), 2);
            await click("#discard");
            await wait('document.querySelector("#proposal").hidden');

            await set("#code", source);
            await click("#chat-close");
            await click("#show-history");
            await wait('document.querySelectorAll("#version-list button").length === 2');
            await click("#version-list button:first-child", 2);
            await wait('document.querySelector("#history[open] #version-list button:first-child[aria-current]")');
            assert.equal(await evaluate(code), edit);
            assert.equal(await readFile(entry, "utf8"), source);
            assert.equal(await evaluate('document.querySelectorAll("#version-list button").length'), 2);
            await click("#version-list button:last-child", 2);
            await wait('document.querySelector("#history[open] #version-list button:last-child[aria-current]")');
            assert.equal(await evaluate(code), source);
            await click("#history-close");
            await call("Browser.setDownloadBehavior", {behavior: "deny"});
            const saved = '!document.querySelector("#save").disabled && !document.querySelector("#modified").textContent';
            await click("#save");
            await wait(saved);
            await click("#show-history");
            await wait('document.querySelector("#version-list button:last-child[aria-current]")');
            assert.equal(await evaluate('document.querySelectorAll("#version-list button").length'), 2);
            await click("#history-close");
            await set("#code", "");
            await call("Emulation.setDeviceMetricsOverride", {width: 375, height: 660, deviceScaleFactor: 1, mobile: true});
            await click("#show-chat");
            await wait('document.querySelector("#chat").matches(":modal")');
            assert.equal((await rect("chat-split")).width, 0);
            assert((await rect("chat")).width >= 360);
            await click("#chat-clear");
            assert.equal(await evaluate('document.querySelector("#chat-log").childElementCount'), 0);
            await ask("bass");
            await wait(ready);
            assert.equal(last.context.score, "");
            await click("#keep");
            await wait('document.querySelector("#chat").hidden');
            assert.equal(await evaluate(code), edit);
            await key("z", "KeyZ", 2);
            await wait(code + ' === ""');
            await set("#code", source + "# New ending\n");
            await click("#show-history");
            await wait('!document.querySelector("#version-form").inert');
            await set("#version-name", "Second take ♫");
            await click("#version-create");
            const latest = 'document.querySelector("#version-list button")?.textContent';
            await wait(latest + '?.includes("Second take ♫")');
            const count = await evaluate('document.querySelectorAll("#version-list button").length');
            assert(await evaluate('document.querySelector("#history").scrollWidth <= document.querySelector("#history").clientWidth'));
            await click("#history-close");
            await click("#save");
            await wait(saved);
            await reload();
            await wait('document.querySelector("#show-history")?.disabled === false');
            await click("#show-history");
            await wait(latest + '?.includes("Second take ♫")');
            assert.equal(await evaluate('document.querySelectorAll("#version-list button").length'), count);
            assert.equal(await evaluate('document.querySelectorAll("#version-list button:last-child .stem i").length'), 1);
            await click("#history-close");
            await call("Emulation.clearDeviceMetricsOverride");
            for (let i = 0; i < 4; ++i) {
                await set("#code", source + "# Take " + i);
                await click("#save");
                await wait(saved);
            }
            await click("#show-history");
            await wait('document.querySelector("#version-list summary")');
            assert.equal(await evaluate('document.querySelector("#version-list summary").textContent'), "3 earlier saves");
            assert.equal(await evaluate('document.querySelectorAll("#version-list button").length'), count + 1);
            await click("#version-list summary");
            await wait('document.querySelectorAll("#version-list details button").length === 3');
            await click("#version-list > button:last-child");
            await wait('!document.querySelector("#version-proposal").hidden');
            await click("#version-diff");
            await wait('document.querySelector("#version-changes .remove")');
            await click("#version-list details button");
            await wait('document.querySelector("#version-changes .add")?.textContent.includes("Take 2")');
            await click("#version-list details button", 2);
            await wait('document.querySelector("#history[open] #version-list details button[aria-current]")');
            assert.equal(await evaluate(code), source + "# Take 2");
            await click("#version-list summary");
            await wait('document.querySelector("#version-list summary strong")?.textContent === "Current"');
            await click("#version-list > button:last-child", 2);
            await wait('document.querySelector("#history[open] #version-list > button:last-child[aria-current]")');
            assert.equal(await evaluate(code), source);
            await click("#history-close");
            await key("z", "KeyZ", 2);
            await wait(code + " === " + JSON.stringify(source + "# Take 3"));
            await set("#code", source + "# Variation");
            await click("#save");
            await wait(saved);
            await click("#show-history");
            await wait('document.querySelector("#version-list button:first-child[aria-current]")');
            assert.equal(await evaluate('document.querySelectorAll("#version-list > button:last-child .stem i").length'),
                mode === "web" ? 3 : 2);
            await click("#history-close");
            assert.deepEqual(diagnostics, []);
            await call("Page.navigate", {url: "about:blank"});
            console.log(`OK: ${mode} chat, voice, file, mix, separate outputs, A-B selection, cancellation, live preview, keep, discard, checkout, folded saves, undo and mobile`);
        }, {graphics: true});
        if (app) { await app.close(); app = undefined; }
    }
} finally {
    await app?.close();
    for (const s of [model, server]) { s.closeAllConnections(); s.close(); }
    await rm(directory, {recursive: true, force: true});
}
