import assert from "node:assert/strict";
import {analyze as native} from "./analyze.mjs";
import {scan, measurements, melody} from "../editor/analysis.js";

let analyze = native;
if (!process.argv.includes("--native")) {
    const {createHost, analyzeFrames} = await import("../web/host.js");
    const host = await createHost();
    analyze = (input, output, count) => analyzeFrames(host, input, output, count);
}
const signal = new AbortController().signal;
const rate = 16000, sine = (freq, t) => Math.sin(2 * Math.PI * freq * t);
const audio = (seconds, sample) => Float32Array.from({length: seconds * rate}, (_, i) => sample(i / rate));
const close = (x, y, tolerance) => assert(Math.abs(x - y) < tolerance, `${x} ≠ ${y}`);

const silence = await scan(analyze, new Float32Array(rate), 0, 1, 1, signal);
assert.deepEqual(measurements(silence).rows, [[null, 0]]);
const tone = audio(1, t => .3 + .5 * sine(250, t));
const frame = await scan(analyze, tone, 0, 1, 1, signal);
const {power, correlation} = frame.frames[0];
close(power[32], .25, 1e-6);
close(power[30], .0625, 1e-6);
close(power[0], 0, 1e-10);
close(correlation[0], 1, 1e-6);
close(correlation[32], -1, 1e-6);
close(correlation[64], 1, 1e-6);
assert.deepEqual(measurements(frame).rows, [[250, 1, 250, -6]]);

// Compare the FFT against direct sums, including the edges of the lag and frequency ranges.
let seed = 1;
const noise = audio(1, () => ((seed = Math.imul(1664525, seed) + 1013904223 >>> 0) / 2 ** 32) - .5);
const random = await scan(analyze, noise, 0, 1, 1, signal);
const data = random.frames[0], n = 1024;
const x = Array.from(noise.subarray(rate / 2 - n / 2, rate / 2 + n / 2));
const mean = x.reduce((a, b) => a + b) / n;
for (let i = 0; i < n; ++i) x[i] -= mean;
for (const k of [0, 1, 7, 129, 511, 1024]) {
    let re = 0, im = 0, cross = 0, energy = 0;
    for (let i = 0; i < n; ++i) {
        const a = i * Math.PI / n, y = (.5 - .5 * Math.cos(2 * a)) * x[i];
        re += y * Math.cos(k * a);
        im -= y * Math.sin(k * a);
        if (i + k < n) {
            cross += x[i] * x[i + k];
            energy += x[i] ** 2 + x[i + k] ** 2;
        }
    }
    const scale = (k && k < n ? 4 : 2) / n;
    close(data.power[k], (re ** 2 + im ** 2) * scale ** 2, 1e-9);
    if (k < n / 2) close(data.correlation[k], 2 * cross / energy, 1e-7);
}
assert(measurements(random).rows[0][1] < .25);

// The second harmonic is stronger. Keep the 90 ms D between E and C.
const phrase = [[.1, 0], [.65, 174.61], [.99, 164.81], [1.08, 146.83], [1.42, 130.81], [1.8, 110]];
let phase = 0;
const motif = audio(1.8, t => {
    const [, f] = phrase.find(([end]) => t < end);
    phase += 2 * Math.PI * f / rate;
    const fade = Math.max(0, Math.min(1, (t - .1) / .01, (1.8 - t) / .01));
    return fade * (.25 * Math.sin(phase) + .5 * Math.sin(2 * phase));
});
const overview = measurements(await scan(analyze, motif, 0, 1.8, 80, signal));
const notes = melody(await scan(analyze, motif, 0, 1.8, 90, signal));
assert.deepEqual(notes.map(row => row[2]), [53, 52, 50, 48, 45]);
close(notes[2][1], .09, .03);
assert.deepEqual(melody(silence), []);
assert.deepEqual(melody(random), []);

// 5 Hz vibrato, a repeated attack, then a short slide between two held pitches.
async function pitches(samples) {
    return melody(await scan(analyze, samples, 0, 1, 50, signal)).map(row => row[2]);
}
const vibrato = audio(1, t => .5 * Math.sin(2 * Math.PI * 220 * t + .8 * sine(5, t)));
assert.deepEqual(await pitches(vibrato), [57]);
const repeated = audio(1, t => t > .4 && t < .54 ? 0 : .4 * sine(220, t));
assert.deepEqual(await pitches(repeated), [57, 57]);
let slide = 0;
const glissando = audio(1, t => {
    const position = Math.min(1, Math.max(0, (t - .45) / .1));
    slide += 2 * Math.PI * 220 * 2 ** (position / 3) / rate;
    return .4 * Math.sin(slide);
});
assert.deepEqual(await pitches(glissando), [57, 61]);
assert.deepEqual(await pitches(noise), []);
assert.deepEqual(await pitches(noise.map((x, i) => x * Math.exp(-(i % 3200) / 160))), []);
assert.deepEqual(await pitches(vibrato.map((x, i) => x + noise[i] * .1 + .04 * sine(146.83, i / rate))), [57]);
const rows = overview.rows;
for (let i = 1; i < phrase.length; ++i) {
    const [end, f] = phrase[i];
    const center = (phrase[i - 1][0] + end) / 2;
    const [hz, strength, peak] = rows[Math.floor(center / overview.stepSeconds)];
    close(hz, f, .25);
    assert(strength > .99);
    close(peak, 2 * f, .5);
}
const detail = measurements(await scan(analyze, motif, .99, 1.08, 80, signal), 146, 147);
close(detail.rows[4][2], 146.83, .5);
assert(detail.rows.every(row => row.length === 2 || row[2] >= 146 && row[2] <= 147));
const quiet = await scan(analyze, motif, 0, .1, 80, signal);
assert(measurements(quiet).rows.every(([hz]) => hz === null));
await assert.rejects(scan(analyze, motif, -1, 2, 80, signal), /range/);
assert.throws(() => measurements(frame, 0, 9000), /frequency/);
const cancelled = AbortSignal.abort();
await assert.rejects(scan(analyze, tone, 0, 1, 80, cancelled), {name: "AbortError"});
console.log("OK: Hann spectrum, linear autocorrelation, silence, noise, harmonic dominance, 90 ms passing tone and zoom");
