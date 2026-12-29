import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {mkdtempSync, readFileSync, rmSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";
import {exampleProject} from "./example-project.mjs";
import {agentReply} from "../editor/agent.js";
import {eventChanges} from "../editor/event-changes.js";
import {complete, endpoint} from "../editor/llm.js";
import {musicalContext, scoreExcerpt} from "../editor/reference.js";

const [, , url, model] = process.argv;
if (!!url !== !!model) throw Error("Usage: node test/agent.mjs [URL MODEL]");
const file = "examples/groove.janet", score = readFileSync(file, "utf8");
const loop = {enabled: true, from: 12 * 60 / 116, to: 16 * 60 / 116};
const cases = [
    ["Bass", "Raise only the bass in bar 4 by two semitones. Change only the last transpose value.",
        "[0 5 -4 -5]", "[0 5 -4 -3]"],
    ["Drums", "Move the second kick from beat offset 1.75 to 1.5 in every bar. Edit only kick.",
        "[0 1.75 2.5]", "[0 1.5 2.5]"],
    ["Organ", "Set only the Organ track gain to 0.24.", ":gain 0.34", ":gain 0.24"]
];

function prepare(project) {
    const input = "score 0 0 0 0 0 0\nevents 7 0 0 0 0 0\n" + `excerpt 7 ${loop.from} ${loop.to} 0 0 0\n`;
    const binary = resolve("build/test/view_json" + (process.platform === "win32" ? ".exe" : ""));
    const [{score}, events, excerpt] = execFileSync(binary, ["48000", file], {...project, input})
        .trim().split("\n").map(JSON.parse);
    score.bpm = 116;
    return {score, ...events, excerpt: scoreExcerpt(score, excerpt, file)};
}

// Only run the checked-in fixture and trusted reference edits. Never execute model output.
const dir = mkdtempSync(resolve("build/test/agent-"));
let passed = 0;
try {
    const project = exampleProject(dir);
    const original = prepare(project);
    for (const [part, request, find, replace] of cases) {
        const expected = score.replace(find, replace);
        writeFileSync(resolve(dir, file), expected);
        const focus = {node: ["Drums", "Bass", "Organ"].indexOf(part)};
        const report = eventChanges(original, prepare(project), {loop, focus});
        assert(report.endsWith("Changed: " + part), report);
        assert(!report.includes("beyond selection"), report);
        assert.equal(report.includes("outside A–B"), part === "Drums", report);
        const music = musicalContext(original.score, focus, loop.from, loop, original.excerpt);
        const context = {file: "groove.janet", score, music, loop, request, listenUnavailable: "No audio."};
        const start = performance.now();
        let result;
        try {
            const reply = await agentReply(context, [], {}, {
                async stream(messages, tools) {
                    if (!url) return {text: "```janet-edit\n" + JSON.stringify([{find, replace}]) + "\n```"};
                    let text = "";
                    const call = await complete({url: endpoint(url), model}, messages, AbortSignal.timeout(180000),
                        chunk => text += chunk, tools);
                    return {text, call};
                }
            });
            result = reply.source === expected ? "exact" : reply.source ? "different edit" : "no edit";
        } catch (error) { result = error.message; }
        if (result === "exact") ++passed;
        console.log(part, result, url ? Math.round(performance.now() - start) + " ms" : report);
    }
} finally { rmSync(dir, {recursive: true}); }
assert.equal(passed, cases.length, "Exact edits");
