// Preloaded only in the isolated test helper. The callback and signing checks are real.
// Replace the system browser and all outbound HTTP traffic, including discovery.
import assert from "node:assert/strict";
import child from "node:child_process";
import {createHash, generateKeyPairSync, sign} from "node:crypto";
import {EventEmitter} from "node:events";
import {syncBuiltinESMExports} from "node:module";

const mode = process.env.CHATGPT_FIXTURE;
const local = globalThis.fetch;
const issuer = "https://auth.openai.com";
const client = ["denied-plan", "consent"].includes(mode) ? "oaiapp_second" : "oaiapp_fixture";
let auth, pair;
async function browser(url) {
    assert.match(url, /^http:\/\/127\.0\.0\.1:\d+\/start\//);
    const redirect = await local(url, {redirect: "manual"});
    assert.equal(redirect.status, 302);
    const target = new URL(redirect.headers.get("location"));
    assert.equal(target.origin + target.pathname, issuer + "/api/accounts/authorize");
    const previous = auth;
    auth = target.searchParams;
    const returning = ["returning", "consent", "wrong-user"].includes(mode) || !!previous;
    if (previous) {
        assert.notEqual(auth.get("state"), previous.get("state"));
        assert.notEqual(auth.get("code_challenge"), previous.get("code_challenge"));
        assert.equal(auth.get("ext_agent_host_id"), previous.get("ext_agent_host_id"));
    }
    assert.equal(auth.get("code_challenge_method"), "S256");
    assert.match(auth.get("ext_agent_host_id"), /^urn:uuid:/);
    assert.equal(auth.get("client_id"), returning ? client : "dynamic_agent_client");
    assert.equal(auth.has("agent_name_hint"), !returning);
    assert.equal(auth.has("id_token_hint"), mode === "consent");
    assert.equal(auth.get("prompt"), mode === "consent" ? "consent" : null);
    const callback = new URL(auth.get("redirect_uri"));
    assert.equal(callback.origin, new URL(url).origin);
    callback.searchParams.set("state", "unrelated");
    assert.equal((await local(callback)).status, 400);
    if (mode === "cancel") return;
    callback.searchParams.set("state", auth.get("state"));
    if (mode === "deny") callback.searchParams.set("error", "access_denied");
    else {
        callback.searchParams.set("code", previous ? "new-code" : "fixture-code");
        if (!returning) callback.searchParams.set("client_id", client);
    }
    await local(callback);
}
child.spawn = (program, args) => {
    const proc = new EventEmitter();
    proc.unref = () => {};
    browser(args.at(-1)).catch(error => { console.error(error); proc.emit("error", error); });
    return proc;
};
syncBuiltinESMExports();

globalThis.fetch = async (url, {body, headers, signal, redirect}) => {
    assert.equal(redirect, "error");
    if (url === issuer + "/api/accounts/oauth/token") {
        assert.equal(body.get("client_id"), client);
        assert.equal(body.get("resource"), "https://api.openai.com/v1");
        if (body.get("grant_type") === "refresh_token") {
            assert.equal(body.get("refresh_token"), "fixture-refresh");
            assert(!body.has("scope"));
            if (mode === "expired") return Response.json({error: "invalid_grant"}, {status: 400});
            return Response.json({access_token: "fixture-rotated", refresh_token: "fixture-replacement", expires_in: 3600});
        }
        if (mode === "retry" && body.get("code") === "fixture-code")
            return Response.json({error: "invalid_grant"}, {status: 400});
        assert.equal(body.get("code"), mode === "retry" ? "new-code" : "fixture-code");
        assert.equal(body.get("redirect_uri"), auth.get("redirect_uri"));
        assert.equal(createHash("sha256").update(body.get("code_verifier")).digest("base64url"), auth.get("code_challenge"));
        pair = generateKeyPairSync("rsa", {modulusLength: 2048});
        const encode = value => Buffer.from(JSON.stringify(value)).toString("base64url");
        const claims = {iss: issuer, aud: client, nonce: auth.get("nonce"), exp: Date.now() / 1000 + 300,
            sub: "test-subject", email: "fixture@example.org"};
        if (mode === "nonce") claims.nonce = "other";
        if (mode === "audience") claims.aud = "other";
        if (mode === "wrong-user") claims.sub = "different-subject";
        if (mode === "expired-id") claims.exp = 0;
        const data = encode({alg: "RS256", kid: "local"}) + "." + encode(claims);
        const signature = sign("RSA-SHA256", Buffer.from(data), pair.privateKey).toString("base64url");
        return Response.json({access_token: "fixture-access", refresh_token: mode === "denied-plan" ? undefined : "fixture-refresh",
            id_token: data + "." + (mode === "signature" ? "bad" : signature),
            scope: mode === "denied-plan" ? "openid" : auth.get("scope"), expires_in: mode === "short" ? 30 : 3600});
    }
    if (url === issuer + "/.well-known/jwks.json")
        return Response.json({keys: [{...pair.publicKey.export({format: "jwk"}), kid: "local"}]});
    if (url === issuer + "/api/accounts/oauth/revoke") {
        assert.equal(body.get("token_type_hint"), "refresh_token");
        assert.equal(body.get("token"), mode === "rotated" ? "fixture-replacement" : "fixture-refresh");
        return new Response("", {status: mode === "revoke-error" ? 503 : 200});
    }
    assert.equal(headers.Authorization, mode === "rotated" ? "Bearer fixture-rotated" : "Bearer fixture-access");
    if (url === "https://api.openai.com/v1/models")
        return Response.json({models: [{slug: "hidden"}, {visibility: "list", slug: "fixture", display_name: "Test model",
            supported_reasoning_levels: [{effort: "medium"}, {effort: "high"}]}]});
    assert.equal(url, "https://api.openai.com/v1/responses");
    const data = JSON.parse(body);
    assert.equal(data.model, "fixture");
    assert.equal(data.store, false);
    assert.equal(data.stream, true);
    assert.deepEqual(data.reasoning, mode === "inspect" ? {effort: "high"} : undefined);
    assert(data.instructions);
    const event = obj => "data: " + JSON.stringify(obj) + "\r\n\r\n";
    const delta = text => event({type: "response.output_text.delta", delta: text});
    if (mode === "inspect") {
        const output = [{type: "reasoning", encrypted_content: "opaque", summary: []},
            {type: "function_call", call_id: "abc", name: "inspect_score", arguments: "{}"}];
        if (data.tools) {
            assert.equal(data.tools[0].type, "namespace");
            assert.equal(data.tools[0].name, "daw");
            assert.deepEqual(data.tools[0].tools, [{type: "function", name: "inspect_score"}, {type: "function", name: "listen"}]);
            assert(!data.parallel_tool_calls && data.include.includes("reasoning.encrypted_content"));
            return new Response(event({type: "response.completed", response: {output}}));
        }
        assert.deepEqual(data.input.slice(1), [...output, {type: "function_call_output", call_id: "abc", output: '{"notes":[]}'}]);
        return new Response(delta("No notes.") + event({type: "response.completed"}));
    }
    assert.equal(data.input.at(-1).role, "user");
    if (mode === "limit") return Response.json({error: {}}, {status: 429});
    const {score, request} = JSON.parse(data.input.at(-1).content);
    const code = score.replace("60 64 67", "48 55 60");
    const reply = delta("New bass ♫") + delta("\n```janet\n" + code + "```");
    if (request === "wait") return new Response(new ReadableStream({start(controller) {
        controller.enqueue(Buffer.from(reply));
        signal.addEventListener("abort", () => controller.error(signal.reason));
    }}));
    return new Response(reply + (mode === "incomplete" ? "" : event({type: "response.completed"})));
};
