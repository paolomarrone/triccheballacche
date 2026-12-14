import {randomUUID} from "node:crypto";
import {createInterface} from "node:readline";
import {events} from "../editor/llm.js";
import {ChatError, login, permitted, refresh, request, resource, revoke} from "./chatgpt-auth.mjs";
import {withAccounts} from "./chatgpt-store.mjs";

async function session({op, account}, signal, host, accounts) {
    const profiles = accounts.profiles;
    let profile = profiles.find(p => p.access_token);
    let warning, welcome = false;
    function signOut(message) {
        const {id, client_id, sub, email} = profile;
        profiles[profiles.indexOf(profile)] = {id, client_id, sub, email};
        profile = undefined;
        warning = message;
    }
    if (op === "login") {
        const saved = profiles.find(p => p.id === account);
        if (profile && (profile !== saved || permitted(profile)))
            throw new ChatError("Sign out before switching ChatGPT accounts.");
        if (account && !saved) throw new ChatError("Unknown ChatGPT account.");
        const result = await login(host, saved, signal);
        profile = saved ?? {id: randomUUID()};
        Object.assign(profile, result);
        if (!saved) profiles.push(profile);
        if (permitted(profile) && !accounts.welcomed) welcome = accounts.welcomed = true;
    } else if (op !== "status" && (!profile || profile.id !== account)) {
        throw new ChatError("The ChatGPT account changed. Check Settings.");
    } else if (op === "logout") {
        const revoked = await revoke(profile);
        signOut(revoked ? undefined : "Signed out locally. Revocation was not confirmed. Check ChatGPT settings.");
    } else if (profile && permitted(profile) && profile.expires < Date.now() + 60000) {
        const updated = await refresh(profile);
        if (updated) Object.assign(profile, updated);
        else signOut("Your ChatGPT session expired. Sign in again.");
    }
    const labels = profiles.map(({id, email}, i) => ({
        id, label: profiles.some((p, j) => j < i && p.email === email) ? email + " · " + (i + 1) : email
    }));
    const status = {accounts: labels, account: profile?.id, welcome, warning};
    if (profile && !permitted(profile)) {
        status.consent = true;
        status.warning = "Allow ChatGPT plan usage or choose another provider.";
    }
    return {status, token: profile && permitted(profile) ? profile.access_token : null};
}

async function api(token, path, signal, body) {
    const headers = {Authorization: "Bearer " + token};
    const options = {headers, signal};
    if (body) {
        headers["Content-Type"] = "application/json";
        options.method = "POST";
        options.body = JSON.stringify(body);
    }
    const response = await request(resource + path, options);
    if (response.ok) return response;
    const {error} = await response.json().catch(() => ({}));
    if (response.status === 429) throw new ChatError("ChatGPT usage limit reached. See Manage usage.");
    if (response.status === 401) throw new ChatError("ChatGPT authorization failed. Sign out and sign in again.");
    if (error?.code === "subscription_sharing_user_not_eligible")
        throw new ChatError("ChatGPT plan usage is unavailable for this account or workspace.");
    throw new ChatError(`ChatGPT request failed (HTTP ${response.status}).`);
}

async function respond({messages, model, tools, effort}, token, signal, emit) {
    const [system, ...input] = messages;
    if (system.role !== "system" || !model || !input.length) throw new ChatError("Invalid chat request.");
    const body = {model, instructions: system.content, input, store: false, stream: true};
    if (effort) body.reasoning = {effort};
    if (tools?.length) {
        body.tools = [{type: "namespace", name: "daw", description: "Current score and playback",
            tools: tools.map(tool => ({...tool, type: "function"}))}];
        body.parallel_tool_calls = false;
        body.include = ["reasoning.encrypted_content"];
    }
    const stream = await api(token, "/responses", signal, body);
    for await (const data of events(stream.body)) {
        const event = JSON.parse(data);
        if (event.type === "response.completed") {
            const output = event.response?.output;
            return output?.some(item => item.type === "function_call") ? {output} : {};
        }
        if (event.type === "response.output_text.delta" && typeof event.delta === "string") emit(event.delta);
        if (["response.failed", "response.incomplete", "error"].includes(event.type))
            throw new ChatError("ChatGPT could not complete the reply.");
    }
    throw new ChatError("The connection closed before the reply was complete.");
}

async function run(file, data, unlock, signal, emit) {
    if (!["login", "logout", "send", "status"].includes(data.op)) throw new ChatError("Invalid ChatGPT command.");
    const {status, token} = await withAccounts(file, data.op === "login", unlock,
        (host, accounts) => session(data, signal, host, accounts));
    signal.throwIfAborted();
    if (data.op === "send") {
        if (!token) throw new ChatError(status.warning || "Sign in with ChatGPT.");
        return respond(data, token, signal, emit);
    }
    if (token) {
        try {
            const response = await api(token, "/models", AbortSignal.any([signal, AbortSignal.timeout(20000)]));
            const {models} = await response.json();
            status.models = models.filter(m => m.visibility === "list").map(m =>
                [m.slug, m.display_name, m.supported_reasoning_levels?.map(level => level.effort)]);
            if (!status.models.length) status.warning = "No models are available for this account.";
        } catch (error) {
            status.warning = error instanceof ChatError ? error.message : "Cannot load ChatGPT models.";
        }
    }
    return status;
}

// One JSON request over private pipes. Credentials stay in the helper.
const controller = new AbortController();
const lines = createInterface({input: process.stdin, crlfDelay: Infinity});
lines.on("close", () => controller.abort());
const input = lines[Symbol.asyncIterator]();
const send = (kind, data) => process.stdout.write(kind + data + "\n");
async function unlock(fresh) {
    send("K", fresh);
    return (await input.next()).value || "";
}
try {
    const [file, arg] = JSON.parse((await input.next()).value);
    const result = await run(file, arg, unlock, controller.signal, delta => send("D", JSON.stringify(delta)));
    send("R", JSON.stringify(result));
} catch (error) {
    const message = error instanceof ChatError ? error.message : "ChatGPT request failed. Check your connection and account settings.";
    send("R", JSON.stringify({error: message}));
} finally {
    lines.close();
    process.stdin.destroy();
}
