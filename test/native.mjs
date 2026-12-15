import {spawn} from "node:child_process";
import {mkdtempSync, rmSync} from "node:fs";
import {tmpdir} from "node:os";
import {join} from "node:path";

// Register exit and output handlers before waiting for readiness; cleanup also works after startup failure.
export function nativeEditor(entry, env = {}, {timeout = 60000} = {}) {
    // Tests must never add scores or recovery drafts to the user's editor.
    const config = process.platform === "win32" ? "APPDATA" : "XDG_CONFIG_HOME";
    const directory = env[config] ? null : mkdtempSync(join(tmpdir(), "triccheballacche-"));
    if (directory) env = {...env, [config]: directory};
    const args = entry ? ["--serve", entry] : ["--serve"];
    const child = spawn(process.platform === "win32" ? "./build/gui.exe" : "./build/gui", args, {env: {...process.env, ...env}});
    let output = "";
    const exited = new Promise(resolve => child.once("close", (code, signal) => resolve([code, signal])));
    const deadline = setTimeout(() => child.kill("SIGKILL"), timeout);
    exited.then(() => {
        clearTimeout(deadline);
        if (directory) rmSync(directory, {recursive: true, force: true});
    });
    child.stderr.on("data", data => output += data);
    const url = new Promise((resolve, reject) => {
        child.once("error", reject);
        exited.then(([code, signal]) => reject(Error(`Editor exited before readiness: ${code ?? signal}\n${output}`)));
        let text = "";
        child.stdout.on("data", data => {
            output += data;
            text += data;
            const match = text.match(/Editor: (http:\/\/\S+)\r?\n/);
            if (match) resolve(match[1]);
        });
    });
    return {
        url, exited,
        get log() { return output; },
        async close() {
            if (child.pid && child.exitCode === null && child.signalCode === null) child.kill();
            const result = await exited;
            if (result[0] !== 0 && result[1] !== "SIGTERM")
                throw Error(`Editor exited: ${result[0] ?? result[1]}\n${output}`);
            return result;
        }
    };
}
