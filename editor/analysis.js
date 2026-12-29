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

function velocity(power) {
    return Math.min(127, Math.max(1, Math.round(120 + 20 * Math.log10(power))));
}

function energy(power) {
    let level = 0;
    for (const p of power) level += p;
    return level;
}

// Use the rise in energy to place hits independently of their drum labels.
// The pitch scan advances by 20 ms and also gives us the attack spectrum and tail.
export function rhythm({frames, step, from}, previous) {
    const bands = frames.map(({power}) => {
        let low = 0, mid = 0, high = 0;
        for (let k = 0; k < power.length; ++k) {
            if (k * hz < 500) low += power[k];
            else if (k * hz < 3000) mid += power[k];
            else high += power[k];
        }
        return {low, high, level: low + mid + high};
    });
    const hits = [];
    const levels = bands.map(b => b.level).sort((a, b) => a - b);
    // A single sustained hit may have no quiet frame inside the passage.
    const before = previous && energy(previous.power);
    const noise = Math.min(levels[Math.floor(levels.length / 10)], before ?? Infinity);
    const floor = Math.max(.00001, noise * 5, levels.at(-1) * .0005);
    for (let i = 0; i < bands.length; ++i) {
        const level = bands[i].level, prev = bands[i - 1]?.level ?? before ?? 0;
        if (level < floor || level < 3 * prev) continue;
        // A sharp reattack can be quieter than the preceding hit's tail.
        if (level < 10 * prev && level < 3 * (bands[i - 2]?.level ?? 0)) continue;
        if (hits.length && (i - hits.at(-1)) * step < .075) continue;
        hits.push(i);
    }
    return hits.map((i, index) => {
        const end = hits[index + 1] ?? bands.length;
        let low = 0, high = 0, total = 0, peak = 0;
        for (let j = i; j < end && (j - i) * step < .06; ++j) {
            low += bands[j].low;
            high += bands[j].high;
            total += bands[j].level;
            peak = Math.max(peak, bands[j].level);
        }
        let sound = low > .4 * total ? "kick" : "snare";
        if (high > .65 * total) {
            const tail = i + Math.round(.13 / step);
            sound = tail < end && bands[tail].high > peak * .025 ? "open-hat" : "hat";
        }
        // A weak leading frame places the attack closer to its center.
        const onset = from + (i + .5 * (1 - bands[i].level / peak)) * step;
        return [+onset.toFixed(3), sound, velocity(peak)];
    });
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
                Math.round(pitch), velocity(peak)]);
        active = undefined;
    }
    for (const [i, {power, correlation}] of frames.entries()) {
        const [frequency, confidence] = periodicity(correlation);
        const level = energy(power);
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

export async function transcribe(url, analyze, signal, samples, beatbox = []) {
    const mono = samples ?? await decode(url, signal);
    const data = await scan(analyze, mono, 0, mono.length / rate, Math.ceil(mono.length / 320), signal);
    if (!beatbox.length) return {melody: melody(data), rhythm: []};
    const {frames, step} = data;
    // Include the leading frame, which can see a hit up to half a window early.
    const percussion = frames.map((_, i) => beatbox.some(({from, to}) =>
        from < to && from - size / (2 * rate) <= i * step && i * step < to));
    // Each passage has its own noise floor. Keep all times relative to the clip.
    const result = {melody: [], rhythm: []};
    for (let first = 0; first < frames.length;) {
        let end = first + 1;
        while (end < frames.length && percussion[end] === percussion[first]) ++end;
        const passage = {from: first * step, step, frames: frames.slice(first, end)};
        if (percussion[first]) result.rhythm.push(...rhythm(passage, frames[first - 1]));
        else result.melody.push(...melody(passage));
        first = end;
    }
    return result;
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
