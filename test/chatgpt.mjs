import assert from "node:assert/strict";
import {spawn} from "node:child_process";
import {mkdtemp, readFile, rm} from "node:fs/promises";
import {createInterface} from "node:readline";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {once} from "node:events";
import {chatGPTConnection} from "../editor/chatgpt.js";

const root = await mkdtemp(join(tmpdir(), "triccheballacche-")), file = join(root, "chatgpt.db");
let key, account;
async function call(op, mode = "", request) {
    const child = spawn(process.execPath, ["--import", "./test/chatgpt-provider.mjs", "native/chatgpt.mjs"], {
        env: {...process.env, CHATGPT_FIXTURE: mode}, stdio: ["pipe", "pipe", "inherit"], timeout: 10000
    });
    const exit = once(child, "exit");
    const content = JSON.stringify({score: "60 64 67\n", request: "bass"});
    const messages = [{role: "system", content: "Compose."}, {role: "user", content}];
    request ??= {op, account, model: "fixture", messages};
    child.stdin.write(JSON.stringify([file, request]) + "\n");
    let reply, text = "";
    for await (const line of createInterface({input: child.stdout})) {
        if (line[0] === "K") {
            key ||= line.slice(1);
            child.stdin.write((mode === "locked" ? "" : key) + "\n");
        } else {
            assert(!line.includes("fixture-refresh") && !line.includes("fixture-access"));
            if (line[0] === "D") text += JSON.parse(line.slice(1));
            else reply = JSON.parse(line.slice(1));
        }
    }
    assert.deepEqual(await exit, [0, null], "helper failed during " + mode);
    return {...reply, text};
}
try {
    assert.deepEqual((await call("status")).accounts, []);
    for (const mode of ["nonce", "signature", "deny", "audience", "expired-id"]) {
        const reply = await call("login", mode);
        assert.match(reply.error, mode === "deny" ? /declined/ : /Cannot verify/, mode);
        assert.deepEqual((await call("status")).accounts, []);
    }
    const signed = await call("login", "short");
    assert(signed.welcome && signed.account, JSON.stringify(signed));
    account = signed.account;
    assert.deepEqual(signed.models, [["fixture", "Test model", ["medium", "high"]]]);
    const encrypted = await readFile(file);
    for (const secret of [key, "fixture-refresh", "fixture-access", "fixture@example.org"]) assert(!encrypted.includes(secret));
    const reply = await call("send", "rotated");
    assert(!reply.error, reply.error);
    assert.match(reply.text, /48 55 60/);
    assert(!(await call("logout", "rotated")).warning);
    assert.match((await call("login", "wrong-user")).error, /account changed/);
    const again = await call("login", "returning");
    assert.equal(again.account, account);
    assert(!again.welcome);
    const saved = await readFile(file);
    assert.match((await call("status", "locked")).error, /keyring/);
    assert.equal((await call("status")).account, account);
    assert.match((await call("send", "incomplete")).error, /closed/);
    assert.match((await call("send", "limit")).error, /limit/);
    const connection = chatGPTConnection(async (request, signal, emit) => {
        const {text, error, ...result} = await call("send", "inspect", request);
        assert(!error, error);
        if (text) emit(text);
        return result;
    }, {account, model: "fixture", effort: "high"});
    const messages = [{role: "system", content: "Compose."}, {role: "user", content: "Here?"}];
    let text = "";
    const emit = chunk => text += chunk;
    const tool = await connection.complete(messages, null, emit, [{name: "inspect_score"}, {name: "listen"}]);
    assert.equal(tool.name, "inspect_score");
    assert.equal(tool.args, "{}");
    assert(!await connection.complete([...messages, ...tool.result('{"notes":[]}')], null, emit));
    assert.equal(text, "No notes.");
    assert.deepEqual(await readFile(file), saved, "A query must not rewrite stored credentials");
    const logout = await call("logout", "revoke-error");
    assert(!logout.account && logout.warning);
    assert(!(await call("status")).account);
    account = undefined;
    account = (await call("login", "retry")).account;
    assert(account);
    await call("logout");
    account = undefined;
    account = (await call("login", "short")).account;
    assert.match((await call("send", "expired")).error, /expired/);
    assert(!(await call("status")).account);
    account = undefined;
    const restricted = await call("login", "denied-plan");
    assert(!restricted.models && restricted.warning && restricted.consent);
    assert.equal(new Set(restricted.accounts.map(p => p.label)).size, restricted.accounts.length);
    account = restricted.account;
    assert.equal((await call("status")).account, account);
    assert.match((await call("send")).error, /Allow ChatGPT plan usage/);
    const enabled = await call("login", "consent");
    assert.equal(enabled.account, account);
    assert(enabled.models?.length);
    console.log("OK: ChatGPT OAuth, state, PKCE, ID token, consent, encrypted restart, rotation, streaming and revocation");
} finally {
    await rm(root, {recursive: true, force: true});
}
