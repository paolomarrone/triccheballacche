import {janetTokens} from "./janet.js";
import {trackName, trackNodes} from "./graph.js";

const localPath = /^(?:file:|(?:[a-z]:|\.{1,2}|~)?[\\/])/i;
const words = text => " " + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
const byPriority = (a, b) => b.priority - a.priority;
const label = text => typeof text === "string" && !localPath.test(text) ? text.slice(0, 80) : undefined;

// Relate a live instrument to its score call without exposing bundle or import paths.
export function pluginTarget(score, id, path) {
    const {name, product, site, key} = score.nodes[id];
    return {node: id, key: key && !localPath.test(key) ? key : undefined, name: label(name), format: product.format,
        plugin: localPath.test(product.id) ? undefined : product.id,
        line: site && site[0] === path ? site[1] : undefined};
}

export function audioOutputs(score) {
    const tracks = new Map(score.tracks.map(track => [track[1], trackName(score, track)]));
    const outputs = [];
    score.nodes.forEach(({channels, name, inputs}, id) => {
        if (!channels) return;
        const output = {id, name: label(tracks.get(id) || name)};
        if (tracks.has(id)) output.track = true;
        if (id === score.output) output.mix = true;
        if (inputs.length) output.inputs = inputs;
        outputs.push(output);
    });
    return outputs;
}

// Use the ruler's four-beat grid, not a guessed time signature. Group pitches
// that start together without assigning chord names to drums or layered parts.
export function musicalContext(score, focus, time, range, excerpt) {
    const {bpm, end, nodes, tracks} = score;
    const beats = t => +(t * bpm / 60).toFixed(4);
    const position = t => {
        const beat = beats(t);
        return {bar: 1 + Math.floor(beat / 4), beat: +(1 + beat % 4).toFixed(4)};
    };
    const selected = nodes[focus?.node];
    const track = tracks[focus?.track] ?? (selected && tracks.find(t => t.includes(focus.node)));
    const music = {bpm, endSeconds: end || undefined, beatsPerGridBar: 4, playhead: position(time)};
    if (selected) music.focus = {node: focus.node, key: label(selected.key), name: label(selected.name),
        track: track && label(trackName(score, track)), noteAt: focus.start == null ? undefined : position(focus.start)};
    if (!excerpt) return music;
    music.range = {from: position(range.from), to: position(range.to)};
    music.format = "Parts [onset beats from range start, duration beats, simultaneous MIDI pitches]. Negative offsets sustain into the range.";
    music.parts = [];
    let remaining = 48;
    for (const part of [...excerpt.nodes].sort((a, b) => Number(b.id === focus?.node) - Number(a.id === focus?.node))) {
        if (!part.notes && !part.summary) continue;
        if (music.parts.length === 12) { music.partial = true; break; }
        const events = [];
        for (const [start, duration, pitch] of part.notes ?? []) {
            if (!remaining) { music.partial = true; break; }
            --remaining;
            const at = beats(start - range.from), length = beats(duration), last = events.at(-1);
            if (last && last[0] === at && last[1] === length) last[2].push(pitch);
            else events.push([at, length, [pitch]]);
        }
        music.parts.push({node: part.id, name: part.name, key: label(nodes[part.id].key), events, summary: part.summary});
    }
    return music;
}

// Keep node indices for shared effects. Only resolve source lines in the supplied score.
export function scoreExcerpt(score, {parts, curves, frames, truncated}, path) {
    const source = frames.map(([file, line]) => file === path && line);
    const lines = refs => [...new Set(refs.map(i => source[i]).filter(Boolean))];
    const seconds = t => +t.toFixed(6);
    const tracks = score.tracks.map(track => ({name: label(trackName(score, track)), chain: trackNodes(score, track)}));
    const nodes = score.nodes.map(({name, inputs, midiInputs}, id) => {
        const node = {id, name: label(name)};
        if (inputs.length) node.inputs = inputs;
        if (midiInputs.length) node.midiInputs = midiInputs;
        const {count, pitchRange, notes} = parts[id];
        if (pitchRange) node.summary = {count, pitchRange};
        if (notes) node.notes = notes.sort((a, b) => a[1] - b[1]).map(([, start, end, pitch, velocity, refs]) =>
            [seconds(start), seconds(end - start), pitch, velocity, lines(refs)]);
        return node;
    });
    const automation = curves.map(({node, parameter, points, ...summary}) => {
        const p = score.nodes[node].product?.parameters?.[parameter];
        const id = p ? label(p.id || p.name) ?? parameter : ["gain", "pan"][parameter];
        if (points) summary.points = points.map(([t, v, , refs]) => [seconds(t), v, lines(refs)]);
        return {node, parameter: id, ...summary};
    });
    const format = "Notes [start seconds, duration seconds, MIDI pitch, velocity, source lines]. " +
        "Automation points [seconds, value, source lines] start with the value at A. Dense passages are summarized.";
    return {format, tracks, nodes, output: score.output, automation, partial: truncated || undefined};
}

// Keep separate budgets for the catalog and its controls
// so a large synth cannot crowd out the list of available instruments.
export function scoreReference(library, source, question, inUse) {
    if (!library) return;
    const {api, plugins, sounds} = library;
    const literals = new Set(), symbols = new Set(), keys = new Set();
    for (const [start, end, type] of janetTokens(source, true)) {
        if (type === "string") literals.add(source.slice(start, end));
        if (type === "keyword") keys.add(source.slice(start + 1, end));
        if (type === "symbol") symbols.add(source.slice(start, end).split("/").at(-1));
    }
    const query = words(question);
    const mentioned = name => typeof name === "string" && query.includes(words(name));
    const candidates = [], controls = [];
    for (const entry of plugins) {
        const {format, id, kind, path} = entry;
        if (entry.error || !id || id === path || localPath.test(id)) continue;
        const name = entry.name !== path && entry.name !== id && !localPath.test(entry.name) ? entry.name : undefined;
        const presets = sounds.filter(s => s.format === format && s.id === id);
        const requested = mentioned(id) || mentioned(name) || presets.some(s => mentioned(s.name));
        const used = inUse(entry) || literals.has(JSON.stringify(id)) || literals.has(JSON.stringify(path)) ||
            presets.some(s => symbols.has(s.name));
        const item = {format, id, kind, name};
        if (presets.length) item.sounds = Object.fromEntries(presets.map(s => [s.name, s.params]));
        candidates.push({item, inputs: entry.inputs, priority: requested ? 2 : used ? 1 : 0});
    }
    const result = {api, plugins: []};
    let catalogLeft = 12000, controlsLeft = 12000;
    for (const {item, inputs, priority} of candidates.sort(byPriority)) {
        const size = JSON.stringify(item).length;
        if (size > catalogLeft) { result.partial = true; continue; }
        catalogLeft -= size;
        result.plugins.push(item);
        if (!priority || !inputs.length) continue;
        item.inputs = [];
        for (const input of inputs) {
            const requested = mentioned(input.id) || mentioned(input.name);
            controls.push({item, input, priority: requested ? 2 : keys.has(input.id) ? 1 : 0});
        }
    }
    // Break ties in plugin order, even when controls belong to different plugins.
    for (const {item, input} of controls.sort(byPriority)) {
        const size = JSON.stringify(input).length;
        if (size > controlsLeft) { item.partial = true; continue; }
        controlsLeft -= size;
        item.inputs.push(input);
    }
    return result;
}
