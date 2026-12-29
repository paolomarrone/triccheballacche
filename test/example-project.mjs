import {cpSync, mkdirSync, writeFileSync} from "node:fs";
import {resolve} from "node:path";

// Use the built bundles and a copy of the scores, independent of user settings.
export function exampleProject(config) {
    const env = {...process.env, XDG_CONFIG_HOME: config, APPDATA: config};
    const perone = [env.BRICKWORKS_PERONE || "build/library/brickworks", env.MDA_PERONE || "build/library/mda", "plugins"]
        .map(path => resolve(path));
    for (const dir of ["lib", "examples"]) cpSync(dir, resolve(config, dir), {recursive: true});
    mkdirSync(config + "/triccheballacche");
    writeFileSync(config + "/triccheballacche/settings.json", JSON.stringify({
        "plugin-paths": {perone, clap: [], lv2: [], vst3: []}
    }));
    return {cwd: config, env, encoding: "utf8"};
}
