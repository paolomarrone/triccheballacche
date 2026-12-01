import {readdir, readFile, stat, lstat, mkdir, copyFile, writeFile} from "node:fs/promises";
import {dirname, basename, extname, join, normalize, sep} from "node:path";
import {createHash} from "node:crypto";
import {Worker} from "node:worker_threads";
import {once} from "node:events";

const args = process.argv.slice(2);
const check = args[0] === "--check-examples";
const [output, ...roots] = check ? args.slice(1) : args;
if (!output || !roots.length) throw Error("Usage: node web/catalog.mjs [--check-examples] output.json directory-or-file ...");
const files = new Set();
const notice = path => /(^|[-_])(LICENSE|LICENCE|COPYING|NOTICE)([.-]|$)/i.test(basename(path));
const modules = new Map();
async function dspModule(path) {
    if (!modules.has(path)) {
        const module = new WebAssembly.Module(await readFile(path));
        const perone = !WebAssembly.Module.imports(module).length &&
            WebAssembly.Module.exports(module).some(e => e.name === "perone_get_api" && e.kind === "function");
        modules.set(path, perone ? module : null);
    }
    return modules.get(path);
}
async function collect(path, explicit = false) {
    path = normalize(path).split(sep).join("/"); // Manifest paths and bundle URLs are platform-independent.
    if ((await stat(path)).isDirectory()) {
        const names = (await readdir(path, {withFileTypes: true}))
            .filter(entry => !entry.name.startsWith(".") && !entry.isSymbolicLink()).map(entry => entry.name).sort();
        if (basename(path).endsWith(".perone")) {
            if (!names.includes("product.json")) {
                if (explicit) throw Error("Missing product.json in " + path);
                return;
            }
            const {product} = JSON.parse(await readFile(join(path, "product.json"), "utf8"));
            if (!names.includes("wasm32")) return;
            const binary = join(path, "wasm32", `${product.bundleName}.wasm`).split(sep).join("/");
            try {
                if (!(await lstat(binary)).isFile() || !await dspModule(binary)) return;
            } catch (error) {
                if (error.code !== "ENOENT") throw error;
                return;
            }
        }
        for (const name of names) await collect(join(path, name));
    } else if (path.includes(".perone/ui/") || (path.includes(".perone/") && notice(path)) ||
        [".janet", ".json", ".wasm"].includes(extname(path))) files.add(path);
}
for (const root of roots) await collect(root, true);
const assets = basename(output, ".json") + "-files", manifest = [];
await mkdir(join(dirname(output), assets), {recursive: true});
for (const path of files) {
    // Keep each bundle's relative URLs intact, including ES imports, CSS and auxiliary UI Wasm.
    const bundle = path.match(/^(.*\.perone)\/(.*)$/);
    const hash = createHash("sha256").update(bundle ? bundle[1] : path).digest("hex").slice(0, 24);
    const name = bundle ? `${hash}/${bundle[2]}` : hash + extname(path);
    const url = `${assets}/${name}`;
    await mkdir(dirname(join(dirname(output), url)), {recursive: true});
    await copyFile(path, join(dirname(output), url));
    let asset = bundle && (bundle[2].startsWith("ui/") || notice(path));
    if (!asset && extname(path) === ".wasm") asset = !await dspModule(path);
    manifest.push({path, url, ...(asset ? {asset: true} : {})});
}
if (check) {
    const project = manifest.filter(file => !file.asset);
    for (const file of manifest) {
        if (!/^examples\/(?!sources\/).*\.janet$/.test(file.path)) continue;
        const worker = new Worker(new URL("./check-example.mjs", import.meta.url), {
            workerData: {project, modules, directory: dirname(output), path: file.path}
        });
        let reason = "check did not complete";
        worker.once("message", message => { reason = message; });
        const timeout = setTimeout(() => { reason = "timed out"; worker.terminate(); }, 60000);
        try { await once(worker, "exit"); }
        finally { clearTimeout(timeout); }
        if (reason) {
            file.example = false;
            console.warn(`Skipping ${file.path}: ${reason}`);
        }
    }
}
await writeFile(output, JSON.stringify(manifest, null, 2) + "\n");
console.log(`${output}: ${manifest.length} files`);
