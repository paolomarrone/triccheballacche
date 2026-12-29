import {execFileSync} from "node:child_process";

export function analyze(input, output) {
    const binary = "./build/test/analysis" + (process.platform === "win32" ? ".exe" : "");
    const bytes = execFileSync(binary, {input: Buffer.from(input.buffer)});
    if (bytes.length !== output.byteLength) throw Error("Incomplete analysis batch");
    new Uint8Array(output.buffer).set(bytes);
}
