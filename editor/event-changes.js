import {trackName, trackNodes} from "./graph.js";

// Compare one scheduled template per event, even for an infinite score.
// Keep order within a timestamp: two parameter writes need not commute.
function same(a, b) {
    return a.length === b.length && a.every((row, i) =>
        row.length === b[i].length && row.every((value, j) => value === b[i][j]));
}

function inside([start, end, period], {from, to}, rate) {
    const a = Math.round(from * rate), b = Math.round(to * rate);
    const cycle = period ? Math.max(0, Math.ceil(((a - .5) / rate - start) / period)) : 0;
    const onset = Math.round((start + cycle * period) * rate);
    return onset >= a && onset < b && Math.round((end + cycle * period) * rate) <= b;
}

function graph(score) {
    const nodes = score.nodes.map(({key, name, inputs, midiInputs, product}) =>
        [key, name, inputs, midiInputs, product?.format, product?.id]);
    return JSON.stringify([score.output, score.tracks, nodes]);
}

export function eventChanges(before, after, {loop, focus} = {}) {
    if (!before?.events || !after?.events) return "Event comparison unavailable";
    const {score, rate} = before;
    if (rate !== after.rate || graph(score) !== graph(after.score)) return "Routing or instruments changed · check all parts";
    const labels = new Set(), warnings = [];
    if (score.bpm !== after.score.bpm) warnings.push("Tempo changed");
    if (score.end !== after.score.end) warnings.push("Duration changed");
    let outside = false, other = false, repeats = false, settings = false;
    const tracks = score.tracks.map(track => trackNodes(score, track));
    const selected = tracks[focus?.track] ?? tracks.find(ids => ids.includes(focus?.node));
    for (const [id, rows] of before.events.entries()) {
        const node = score.nodes[id];
        const initial = JSON.stringify(node.initial) !== JSON.stringify(after.score.nodes[id].initial);
        const next = after.events[id];
        if (!initial && same(rows, next)) continue;
        settings ||= initial;
        const periodic = row => row[2] > 0;
        repeats ||= !same(rows.filter(periodic), next.filter(periodic));
        if (loop?.enabled && !outside) {
            const beyond = row => !inside(row, loop, rate);
            outside = !same(rows.filter(beyond), next.filter(beyond));
        }
        if (focus && !(selected ?? [focus.node]).includes(id)) other = true;
        const track = score.tracks[tracks.findIndex(ids => ids.includes(id))];
        const label = track ? trackName(score, track) : node.label || node.key || node.name;
        labels.add(/[/\\]/.test(label) ? "Node " + id : label);
    }
    if (other) warnings.push("Changes beyond selection");
    if (outside) warnings.push("Events outside A–B");
    if (settings) warnings.push("Initial settings changed");
    if (repeats) warnings.push("Repeats each cycle");
    if (labels.size) warnings.push("Changed: " + [...labels].join(", "));
    return warnings.join(" · ") || "Scheduled events unchanged";
}
