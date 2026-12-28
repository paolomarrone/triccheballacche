import {scoreReference} from "./reference.js";

// Check the demos against the current scan. All scores remain accessible from the file picker.
const external = {
    "examples/crocevia.janet": [
        ["lv2", "https://www.orastron.com/asid"], ["clap", "org.surge-synth-team.surge-xt"],
        ["vst3", "3347F70263444985B2010E0E7FD7CD3F"]
    ],
    "examples/denoiser.janet": [["vst3", "ABCDEF019182FAEB4272746D446E636C"], ["vst3", "FDEF4AACEADD4EFAA4C00EC372FE9602"]],
    "examples/due-corpi.janet": [["clap", "dev.mlm-games.samplo"], ["clap", "dev.example.vitsel"]],
    "examples/surge.janet": [["clap", "org.surge-synth-team.surge-xt"], ["clap", "org.surge-synth-team.surge-xt-fx"]]
};

export function examplePaths({files, plugins}) {
    const installed = ([format, id]) => plugins.some(p => !p.error && p.format === format && p.id === id);
    return files.map(file => file.path).filter(path => !external[path] || external[path].every(installed));
}

// Settings, examples and the score reference share one scan.
export function library(request, open, fail) {
    const byId = id => document.getElementById(id);
    const examples = byId("examples"), list = byId("catalog-list"), paths = byId("plugin-paths");
    const format = byId("catalog-filter"), search = byId("catalog-search"), unavailable = byId("catalog-unavailable").querySelector("input");
    let data, loading, error, enabled = false, used = new Map();
    const names = {perone: "Perone", clap: "CLAP", lv2: "LV2", vst3: "VST3"};
    function element(tag, text, className) {
        const node = document.createElement(tag);
        node.textContent = text;
        if (className) node.className = className;
        return node;
    }
    function filter() {
        if (!data) return;
        const query = search.value.trim().toLowerCase();
        let matches = 0;
        data.plugins.forEach((entry, i) => {
            const show = (!format.value || format.value === entry.format) && (!unavailable.checked || entry.error) &&
                `${entry.name} ${entry.path} ${entry.id || ""} ${entry.format}`.toLowerCase().includes(query);
            list.children[i].hidden = !show;
            if (show) ++matches;
        });
        byId("catalog-empty").hidden = matches > 0;
        byId("catalog-empty").textContent = data.plugins.length ? "No matches" : "No plugins";
    }
    function count(entry) {
        return used.get(entry.id ? `${entry.path}\n${entry.id}` : entry.path);
    }
    function usage() {
        data?.plugins.forEach((entry, i) => {
            const n = count(entry);
            list.children[i].querySelector(".catalog-use").textContent = n ? ` · ${n} in use` : "";
        });
    }
    function catalog() {
        const previous = format.value, formats = [...new Set(data.plugins.map(entry => entry.format))].sort();
        format.replaceChildren(new Option("All formats", ""), ...formats.map(key => new Option(names[key] || key, key)));
        if (formats.length > 1 && formats.includes(previous)) format.value = previous;
        format.hidden = formats.length < 2;
        const failed = data.plugins.filter(entry => entry.error).length;
        unavailable.parentElement.hidden = !failed;
        if (!failed) unavailable.checked = false;
        byId("catalog-title").textContent = `${data.plugins.length - failed} available${failed ? ` · ${failed} unavailable` : ""}`;
        list.replaceChildren();
        for (const entry of data.plugins) {
            const row = element("details", "", "catalog-item"), heading = element("summary", "", "catalog-heading");
            row.dataset.path = entry.path;
            row.dataset.available = String(!entry.error);
            const status = entry.error ? "Unavailable" : entry.kind;
            const info = element("small", [format.hidden ? "" : names[entry.format] || entry.format, status,
                !entry.error && entry["ui-error"] ? "GUI unavailable" : ""].filter(Boolean).join(" · "));
            info.append(element("span", "", "catalog-use"));
            const name = entry.name && entry.name !== entry.path ? entry.name : entry.path.split(/[/\\]/).pop();
            heading.append(element("span", name), info);
            row.append(heading, element("div", entry.path, "catalog-path"));
            if (entry.id) row.append(element("div", entry.id, "catalog-path"));
            const note = entry.error || entry["ui-error"];
            if (note) row.append(element("div", note, "catalog-note"));
            list.append(row);
        }
        usage(); filter();
    }
    const lines = input => [...new Set(input.value.split("\n").map(line => line.trim()).filter(Boolean))];
    const inputs = () => [...paths.querySelectorAll("textarea")];
    const changed = () => inputs().some((input, i) => JSON.stringify(lines(input)) !== JSON.stringify(data.sources[i].paths));
    function status() {
        const disabled = !enabled || !data || !!loading, dirty = !!data && changed();
        examples.disabled = byId("plugin-defaults").disabled = disabled;
        byId("plugin-apply").disabled = disabled || !(dirty || data.settingsError);
        byId("plugin-revert").disabled = disabled || !dirty;
        byId("plugin-refresh").disabled = disabled || dirty;
        paths.inert = disabled;
        byId("settings-catalog").setAttribute("aria-busy", String(!!loading));
        byId("catalog-status").textContent = loading ? "Scanning…" : dirty ? "Unsaved" : "";
    }
    function sources() {
        paths.replaceChildren();
        for (const source of data.sources) {
            const row = element("div", "", "plugin-source"), label = element("label", names[source.format] || source.format);
            const body = element("div", "");
            if (data.editable) {
                const input = document.createElement("textarea");
                input.id = `plugin-paths-${source.format}`;
                input.rows = Math.min(4, Math.max(2, source.paths.length + 1));
                input.value = source.paths.join("\n");
                input.spellcheck = false;
                input.wrap = "off";
                input.setAttribute("aria-label", `${names[source.format]} search paths`);
                input.oninput = status;
                label.htmlFor = input.id;
                body.append(input);
                const missing = (source.roots || []).filter(root => root.error);
                if (missing.length) body.append(element("div", missing.map(root => `${root.path}: ${root.error}`).join(" · "), "catalog-note"));
            } else for (const path of source.paths) body.append(element("div", path, "catalog-path"));
            row.append(label, body); paths.append(row);
        }
        byId("plugin-path-actions").hidden = !data.editable;
        byId("plugin-source-title").textContent = data.editable ? "Search paths" : "Catalog URL";
        byId("plugin-path-help").hidden = !data.editable;
        byId("plugin-path-help").textContent = "One path per line; blank disables discovery.";
        byId("settings-location").textContent = data.settingsPath || "";
    }
    async function load(op = "library", settings) {
        if (loading) return loading;
        if (data && op === "library") { fail(error); return; }
        loading = (async () => {
            try {
                error = undefined;
                fail(null);
                const result = await request(op, ...(settings ? [settings] : []));
                const scores = examplePaths(result);
                const plugins = result.plugins.slice().sort((a, b) => (a.name || a.path).localeCompare(b.name || b.path) || a.path.localeCompare(b.path));
                data = {...result, plugins};
                examples.length = 1;
                for (const path of scores.sort()) examples.add(new Option(path.replace(/^examples\//, ""), path));
                sources(); catalog();
                if (data.settingsError) error = `Cannot read settings: ${data.settingsError}. Apply to save the paths shown.`;
            } catch (cause) { error = cause; }
            finally { loading = undefined; if (error) fail(error); status(); }
        })();
        status();
        return loading;
    }
    search.oninput = format.onchange = unavailable.onchange = filter;
    byId("plugin-refresh").onclick = () => load("library-refresh");
    byId("plugin-apply").onclick = () => {
        const selected = {};
        for (const [i, input] of inputs().entries()) {
            const paths = lines(input), source = data.sources[i];
            if (JSON.stringify(paths) !== JSON.stringify(source.defaults)) selected[source.format] = paths;
        }
        load("library-save", JSON.stringify(selected));
    };
    byId("plugin-defaults").onclick = () => {
        for (const [i, input] of inputs().entries()) input.value = data.sources[i].defaults.join("\n");
        status();
    };
    byId("plugin-revert").onclick = () => { sources(); status(); };
    examples.onchange = () => {
        const path = examples.value;
        examples.value = "";
        if (path) open(path);
    };
    return {
        load,
        get data() { return data; },
        listed({product, bundle}) {
            return data?.plugins.find(p => !p.error && p.format === product.format && p.id === product.id)?.path === bundle;
        },
        reference(source, query) { return scoreReference(data, source, query, count); },
        status(value) { enabled = value; status(); },
        score(score) {
            used = new Map();
            for (const node of score?.nodes || []) if (node.bundle) {
                const key = node.product?.id ? `${node.bundle}\n${node.product.id}` : node.bundle;
                used.set(key, (used.get(key) || 0) + 1);
            }
            usage();
        }
    };
}
