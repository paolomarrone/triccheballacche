// The editor chooses the sample rate and time grid. The DSP sees only mono frames.
export const rate = 16000;
const size = 1024, bins = size + 1, stride = bins + size / 2;
const hz = rate / (2 * size);

export async function decode(url, signal) {
    if (!url.startsWith("data:audio/")) throw Error("Expected an audio attachment.");
    const bytes = await (await fetch(url, {signal})).arrayBuffer();
    const context = new OfflineAudioContext(1, 1, rate);
    const audio = await context.decodeAudioData(bytes);
    signal.throwIfAborted();
    if (audio.duration > 61) throw RangeError("Local analysis is limited to one minute.");
    const mono = audio.getChannelData(0);
    for (let channel = 1; channel < audio.numberOfChannels; ++channel) {
        const other = audio.getChannelData(channel);
        for (let i = 0; i < mono.length; ++i) mono[i] += (other[i] - mono[i]) / (channel + 1);
    }
    return mono;
}

export async function scan(analyze, mono, from, to, limit, signal) {
    if (!Number.isFinite(from) || !Number.isFinite(to) || from < 0 || from >= to || to > mono.length / rate)
        throw RangeError("Invalid audio range.");
    const first = Math.round(from * rate), end = Math.round(to * rate);
    if (first === end) throw RangeError("Empty audio range.");
    const count = Math.min(limit, Math.ceil((end - first) / (rate / 100))), step = (to - from) / count;
    const frames = [];
    // Bound the native bridge messages and let the browser process input between batches.
    for (let base = 0; base < count; base += 64) {
        if (base) await new Promise(resolve => setTimeout(resolve, 0));
        signal.throwIfAborted();
        const n = Math.min(64, count - base);
        const pcm = new Float32Array(n * size), output = new Float32Array(n * stride);
        for (let i = 0; i < n; ++i) {
            const time = from + (base + i + .5) * step;
            const start = Math.round(time * rate) - size / 2;
            const left = Math.max(first, start);
            pcm.set(mono.subarray(left, Math.min(end, start + size)), i * size + left - start);
        }
        await analyze(pcm, output, n);
        signal.throwIfAborted();
        for (let i = 0; i < n; ++i) {
            const offset = i * stride;
            frames.push({power: output.subarray(offset, offset + bins), correlation: output.subarray(offset + bins, offset + stride)});
        }
    }
    return {from, to, step, frames};
}

// Refine a local maximum between samples. A spectral peak or lag need not be the fundamental.
function offset(a, b, c) {
    return .5 * (a - c) / (a - 2 * b + c) || 0;
}

function peaks(power, low, high) {
    function frequency(k) {
        const delta = offset(Math.log(power[k - 1]), Math.log(power[k]), Math.log(power[k + 1]));
        return (k + delta) * hz;
    }
    let a = 0, b = 0;
    for (let k = Math.max(1, Math.floor(low / hz)); k < bins - 1 && k <= Math.ceil(high / hz); ++k) {
        if (power[k] <= power[k - 1] || power[k] < power[k + 1] || power[k] < 1e-12) continue;
        const f = frequency(k);
        if (f < low || f > high) continue;
        if (!a || power[k] > power[a]) { b = a; a = k; }
        else if (!b || power[k] > power[b]) b = k;
    }
    const result = [];
    for (const k of [a, b]) {
        if (!k || power[k] < power[a] * .001) break;
        result.push(Math.round(10 * frequency(k)) / 10, Math.round(10 * Math.log10(power[k])));
    }
    return result;
}

function periodicity(r) {
    let best = 0;
    for (let i = 2; i < r.length - 1; ++i) {
        if (r[i] <= 0 || r[i] <= r[i - 1] || r[i] < r[i + 1]) continue;
        // Prefer the shorter lag when multiples are nearly tied.
        if (!best || r[i] > r[best] + .02) best = i;
    }
    if (!best) return [null, 0];
    const lag = best + offset(r[best - 1], r[best], r[best + 1]);
    return [Math.round(10 * rate / lag) / 10, Math.round(100 * r[best]) / 100];
}

// A single voice, on the same grid as the spectrum. Reject unvoiced frames,
// tolerate vibrato and bridge a single missing frame, but keep real rests.
export function melody({frames, from, step}) {
    const notes = [];
    let active;
    function finish() {
        if (!active) return;
        const {start, end, pitch, peak} = active;
        if ((end - start) * step >= .07)
            notes.push([+(from + start * step).toFixed(3), +((end - start) * step).toFixed(3),
                Math.round(pitch), Math.min(127, Math.max(1, Math.round(120 + 20 * Math.log10(peak))))]);
        active = undefined;
    }
    for (const [i, {power, correlation}] of frames.entries()) {
        const [frequency, confidence] = periodicity(correlation);
        let level = 0;
        for (const p of power) level += p;
        if (confidence < .72 || frequency < 65 || frequency > 1200 || level < .00001) continue;
        const pitch = 69 + 12 * Math.log2(frequency / 440);
        if (active && (i > active.end + 1 || Math.abs(pitch - active.pitch) > .7)) finish();
        active ??= {start: i, pitch, peak: 0};
        active.pitch += (pitch - active.pitch) / (i + 1 - active.start);
        active.end = i + 1;
        active.peak = Math.max(active.peak, level);
    }
    finish();
    return notes;
}

export async function transcribe(url, analyze, signal, samples) {
    const mono = samples ?? await decode(url, signal);
    return melody(await scan(analyze, mono, 0, mono.length / rate, Math.ceil(mono.length / 320), signal));
}

export function measurements({from, step, frames}, low = 0, high = rate / 2) {
    if (!Number.isFinite(low) || !Number.isFinite(high) || low < 0 || high > rate / 2 || low >= high)
        throw RangeError("Invalid frequency range.");
    // Share a single scan with the image while keeping the numeric report small.
    const hop = Math.ceil(frames.length / 80);
    return {
        firstCenterSeconds: +(from + step / 2).toFixed(6), stepSeconds: +(step * hop).toFixed(6), windowMs: size * 1000 / rate,
        columns: "Repetition Hz, correlation (0-1), then up to two spectral peaks (Hz, dBFS). Repetition uses the full band. Peaks and repetition may be harmonics or noise.",
        rows: frames.filter((_, i) => i % hop === 0)
            .map(({power, correlation}) => [...periodicity(correlation), ...peaks(power, low, high)])
    };
}
