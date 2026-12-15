import {janetTokens} from "./janet.js";
import {parameterClamp} from "./parameters.js";
import {showChanges} from "./proposal.js";

export function parameterKey(p, index) {
    // Parameter IDs are arbitrary strings. Indices work for every Janet plugin.
    return /^[a-zA-Z0-9_./-]+$/.test(p.id) ? ":" + p.id : String(index);
}

function singlePrecision(product) {
    return product.format === "perone" || product.format === "lv2";
}

function same(product, a, b) {
    return singlePrecision(product) ? Math.fround(a) === Math.fround(b) : a === b;
}

// Only these inputs can be compared with the score while audio is running.
export function manualInputs({product, automation}) {
    const automated = new Set(automation.map(([index]) => index));
    const inputs = new Set();
    product.parameters.forEach((p, i) => {
        if (p.direction === "input" && !p.hidden && !automated.has(i)) inputs.add(i);
    });
    return inputs;
}

export function hasChanges({product, initial}, inputs, values) {
    for (const i of inputs)
        if (Number.isFinite(values[i]) && !same(product, values[i], initial[i])) return true;
    return false;
}

export function inputValue(product, p, value) {
    // Print the shortest decimal that gives the same float in the plugin.
    if (singlePrecision(product) && !p.integer) {
        for (let digits = 1; digits <= 9; ++digits) {
            const rounded = +value.toPrecision(digits);
            if (Math.fround(rounded) === Math.fround(value)) return parameterClamp(p, rounded);
        }
    }
    return parameterClamp(p, value);
}

// Changes are relative to the evaluated score. A standalone sound starts at factory defaults.
export function soundParameters(node, values) {
    const {product, initial} = node;
    const manual = manualInputs(node);
    const changes = new Map(), sound = new Map();
    product.parameters.forEach((p, i) => {
        if (p.direction !== "input") return;
        const name = parameterKey(p, i), base = initial[i];
        const value = manual.has(i) ? values[i] : base;
        if (!Number.isFinite(value)) throw Error("Missing plugin parameter value.");
        const start = p.isBypass ? 0 : p.initialValue ?? p.defaultValue;
        if (same(product, value, base) && same(product, value, start)) return;
        const next = inputValue(product, p, value);
        if (!same(product, next, base)) changes.set(name, next);
        if (!same(product, next, start)) sound.set(name, next);
    });
    return {changes, sound};
}

export function dictionary(values) {
    return "{" + Array.from(values, ([name, value]) => name + " " + value).join(" ") + "}";
}

export function pluginReference(product, path) {
    const location = path ? " :path " + JSON.stringify(path) : "";
    return "{:format :" + product.format + " :id " + JSON.stringify(product.id) + location + "}";
}

export function soundText({product, bundle}, sound, listed) {
    const ref = pluginReference(product, listed ? undefined : bundle);
    return "[" + ref + "\n " + dictionary(sound) + "]";
}

// Update literal values without reformatting the call. For computed arguments,
// append an override instead of replacing code or changing a shared sound.
function updateMap(text, edits, parameters) {
    const remaining = new Map(edits);
    let key, offset = 0, result = "";
    for (const [a, b, type] of janetTokens(text, true)) {
        if (type === "comment") continue;
        if (!key) {
            const name = text.slice(a, b);
            if (type === "keyword") key = name;
            else if (type === "number" && parameters[+name]) key = parameterKey(parameters[+name], +name);
            else return;
        } else {
            if (type !== "number") return;
            if (remaining.delete(key)) {
                result += text.slice(offset, a) + edits.get(key);
                offset = b;
            }
            key = undefined;
        }
    }
    if (key) return;
    result += text.slice(offset);
    if (remaining.size) result += (text.trim() ? " " : "") + dictionary(remaining).slice(1, -1);
    return result;
}

export function pluginCall(source, path, nodes, node) {
    if (!node.site || node.site[0] !== path) return;
    const [, line, column] = node.site;
    if (nodes.some(n => n !== node && n.site?.[0] === path && n.site[1] === line && n.site[2] === column)) return;
    // Janet columns count UTF-8 bytes.
    const newline = /\r\n?|\n/g;
    for (let i = 1; i < line; ++i) if (!newline.exec(source)) return;
    const row = newline.lastIndex;
    const bytes = new TextEncoder().encode(source.slice(row, row + column - 1));
    const start = row + new TextDecoder().decode(bytes.subarray(0, column - 1)).length;
    const call = source.slice(start);
    const head = call.match(/^\(\s*daw\/plugin\s+(?::([^\s()[\]{}]+)\s+)?/);
    if (!head) return;
    // A computed ID cannot be reconstructed from its evaluated value.
    const args = head[1] === (node.key ?? undefined) ? start + head[0].length : undefined;
    let depth = 0, map, end;
    for (const [a, b, type] of janetTokens(call, true)) {
        if (type === "comment") continue;
        const token = call.slice(a, b);
        if (token === "(" || token === "@(") ++depth;
        if (token === ")" && --depth === 0)
            return {start, args, stop: start + a, map: map && start + map, end: end && start + end};
        if (token === "{") map = b;
        end = token === "}" ? a : undefined;
    }
}

export function applySound(source, path, nodes, node, edits) {
    if (!edits.size) return;
    const call = pluginCall(source, path, nodes, node);
    if (!call) return;
    const {map, end, stop} = call;
    if (map && end) {
        const updated = updateMap(source.slice(map, end), edits, node.product.parameters);
        if (updated) return source.slice(0, map) + updated + source.slice(end);
    }
    return source.slice(0, stop) + " " + dictionary(edits) + source.slice(stop);
}

export function soundDialog(node, {changes, sound}, {nodes, listed, source, path, apply, attach, revert}) {
    const get = name => document.getElementById("sound-" + name);
    const dialog = get("dialog"), code = get("code"), note = get("note"), diff = get("diff");
    const next = source && applySound(source, path, nodes, node, changes);
    get("title").textContent = node.name + (node.key ? " · :" + node.key : "");
    diff.replaceChildren();
    if (next) showChanges(diff, source, next);
    function select(full) {
        get("edits").setAttribute("aria-pressed", !full);
        get("full").setAttribute("aria-pressed", full);
        code.textContent = full ? soundText(node, sound, listed) : dictionary(changes);
        get("copy").disabled = !full && !changes.size;
        diff.hidden = get("apply").hidden = full || !next;
        get("revert").hidden = full || !changes.size || !revert;
        note.textContent = full ? "Use as (daw/plugin :id ;sound)." :
            !changes.size ? "No changes." : !source ? "Evaluate this score to apply changes." :
            !next ? "No unique daw/plugin call in this file." : "Temporary until applied to the score.";
        if (node.automation.length) note.textContent += " Automated inputs keep their score values.";
    }
    get("edits").onclick = () => select(false);
    get("full").onclick = () => select(true);
    get("revert").onclick = () => {
        dialog.close();
        revert();
    };
    get("apply").onclick = () => {
        dialog.close();
        apply(next);
    };
    get("chat").onclick = () => {
        dialog.close();
        attach();
    };
    get("copy").onclick = () => copyCode(code, note);
    dialog.onclose = () => {
        for (const id of ["apply", "revert", "edits", "full", "copy", "chat"]) get(id).onclick = null;
        code.textContent = diff.textContent = "";
    };
    select(!changes.size);
    dialog.showModal();
}

export async function copyCode(code, note) {
    const range = document.createRange();
    range.selectNodeContents(code);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    try {
        if (!document.execCommand("copy")) await navigator.clipboard.writeText(code.textContent);
        note.textContent = "Copied";
    } catch { note.textContent = "Press Ctrl/Command+C to copy."; }
}
