import {janetTokens} from "./janet.js";

const localPath = /^(?:file:|(?:[a-z]:|\.{1,2}|~)?[\\/])/i;
const words = text => " " + text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim() + " ";
const byPriority = (a, b) => b.priority - a.priority;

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
