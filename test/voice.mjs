// Optional local evaluation against vocadito (annotator 1) or AVP. No uploads.
import {readFileSync, readdirSync} from "node:fs";
import {join} from "node:path";
import {analyze} from "./analyze.mjs";
import {rate, transcribe} from "../editor/analysis.js";

const [, , root, option] = process.argv;
const controls = option === "--controls", beats = option === "--beatbox";
if (!root || option && !controls && !beats) throw Error("Usage: node test/voice.mjs DIRECTORY [--controls|--beatbox]");
const folder = option ? root : join(root, "Audio");
const files = readdirSync(folder, {recursive: beats}).filter(name => beats
    ? name.includes("_Improvisation_") && name.endsWith(".wav") && !name.includes("Discarded")
    : controls ? name.endsWith(".wav") : /^vocadito_\d+\.wav$/.test(name)).sort();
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
const drums = {kd: "kick", sd: "snare", hhc: "hat", hho: "open-hat"};
let correct = 0, error = 0;
let hits = 0, expected = 0, detected = 0, withNotes = 0;
for (const name of files) {
    const pcm = samples(name);
    const ranges = beats ? [{from: 0, to: pcm.length / rate}] : [];
    const {melody, rhythm} = await transcribe(null, analyze, signal, pcm, ranges);
    const notes = beats ? rhythm : melody;
    detected += notes.length;
    if (notes.length) ++withNotes;
    if (controls) continue;
    const path = beats ? join(root, name.replace(".wav", ".csv")) : join(root, "Annotations/Notes", name.replace(".wav", "_notesA1.csv"));
    const labels = readFileSync(path, "utf8");
    for (const line of labels.trim().split(/\r?\n/)) {
        const [start, label] = line.split(",");
        if (beats && !drums[label?.trim()]) continue;
        const pitch = beats ? undefined : 69 + 12 * Math.log2(label / 440);
        ++expected;
        const i = notes.findIndex(([t, , p]) => Math.abs(t - start) <= .05 && (beats || Math.abs(p - pitch) <= .5));
        if (i < 0) continue;
        ++hits;
        const [[time, sound]] = notes.splice(i, 1);
        error += Math.abs(time - start);
        if (beats && sound === drums[label.trim()]) ++correct;
    }
}
console.log(controls ? {clips: files.length, withNotes, detected} :
    {clips: files.length, hits, expected, detected, precision: detected ? hits / detected : 0, recall: hits / expected});
if (beats && hits) console.log({meanErrorMs: 1000 * error / hits, correct, labelAccuracy: correct / hits});
