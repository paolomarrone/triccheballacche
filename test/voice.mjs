// Optional local evaluation against vocadito, annotator 1. No uploads.
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {analyze} from "./analyze.mjs";
import {rate, transcribe} from "../editor/analysis.js";

const [, , root, option] = process.argv;
const controls = option === "--controls";
if (!root || option && !controls) throw Error("Usage: node test/voice.mjs DIRECTORY [--controls]");
const folder = controls ? root : join(root, "Audio");
const files = readdirSync(folder).filter(name => controls ? name.endsWith(".wav") : /^vocadito_\d+\.wav$/.test(name)).sort();
if (!files.length) throw Error("No recordings found");

// Recorders may insert metadata or padding between the format and the audio.
function samples(name) {
    const wav = readFileSync(join(folder, name));
    let step;
    if (wav.toString("ascii", 0, 4) === "RIFF" && wav.toString("ascii", 8, 12) === "WAVE") {
        for (let i = 12; i + 8 <= wav.length;) {
            const id = wav.toString("ascii", i, i + 4), size = wav.readUInt32LE(i + 4);
            i += 8;
            if (i + size > wav.length) break;
            if (id === "fmt " && size >= 16 && wav.readUInt16LE(i) === 1 &&
                wav.readUInt16LE(i + 2) === 1 && wav.readUInt16LE(i + 14) === 16)
                step = wav.readUInt32LE(i + 4) / rate;
            if (id === "data" && step > 0 && size && !(size % 2) && size <= 2 * step * rate * 61)
                return Float32Array.from({length: Math.floor(size / (2 * step))},
                    (_, j) => wav.readInt16LE(i + Math.floor(j * step) * 2) / 32768);
            i += size + (size % 2);
        }
    }
    throw Error("Expected mono PCM16 WAV up to 61 seconds: " + name);
}

const signal = new AbortController().signal;
let hits = 0, expected = 0, detected = 0, withNotes = 0;
for (const name of files) {
    const notes = await transcribe(null, analyze, signal, samples(name));
    detected += notes.length;
    if (notes.length) ++withNotes;
    if (controls) continue;
    const labels = readFileSync(join(root, "Annotations/Notes", name.replace(".wav", "_notesA1.csv")), "utf8");
    for (const line of labels.trim().split(/\r?\n/)) {
        const [start, hz] = line.split(",").map(Number);
        const pitch = 69 + 12 * Math.log2(hz / 440);
        ++expected;
        const i = notes.findIndex(([t, , p]) => Math.abs(t - start) <= .05 && Math.abs(p - pitch) <= .5);
        if (i >= 0) { ++hits; notes.splice(i, 1); }
    }
}
console.log(controls ? {clips: files.length, withNotes, detected} :
    {clips: files.length, hits, expected, detected, precision: detected ? hits / detected : 0, recall: hits / expected});
