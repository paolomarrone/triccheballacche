import {spawn} from "node:child_process";
import {createHash, createPublicKey, randomBytes, verify} from "node:crypto";
import {once} from "node:events";
import {createServer} from "node:http";
import {setTimeout as delay} from "node:timers/promises";

const issuer = "https://auth.openai.com", accounts = issuer + "/api/accounts";
export const resource = "https://api.openai.com/v1";
const permission = "chatgpt.tokens.use.direct";
const scopes = "openid profile email offline_access resource.invoke " + permission;
const random = () => randomBytes(32).toString("base64url");

// Only these messages can leave the helper. Network exceptions can contain URLs or credentials.
export class ChatError extends Error {}

export async function request(url, options) {
    try {
        return await fetch(url, {redirect: "error", ...options});
    } catch { throw new ChatError("Cannot reach OpenAI. Check your connection."); }
}

function openBrowser(url, reject) {
    const [program, ...args] = process.platform === "win32" ? ["rundll32.exe", "url.dll,FileProtocolHandler"]
        : [process.platform === "darwin" ? "open" : "xdg-open"];
    const child = spawn(program, [...args, url], {stdio: "ignore", detached: true});
    const fail = () => reject(new ChatError("Cannot open the system browser."));
    child.on("error", fail);
    child.on("exit", code => { if (code) fail(); });
    child.unref();
}

// Use a one-time local redirect so even the ID token hint stays off the command line.
async function authorize(host, profile, signal) {
    const state = random(), nonce = random(), verifier = random(), start = "/start/" + random();
    const server = createServer();
    try {
        server.listen(0, "127.0.0.1");
        await once(server, "listening", {signal});
        const origin = "http://127.0.0.1:" + server.address().port;
        const redirect_uri = origin + "/auth/callback";
        const params = new URLSearchParams({
            client_id: profile?.client_id ?? "dynamic_agent_client", ext_agent_host_id: host,
            redirect_uri, response_type: "code", scope: scopes, resource, state, nonce,
            code_challenge_method: "S256", code_challenge: createHash("sha256").update(verifier).digest("base64url")
        });
        if (!profile) params.set("agent_name_hint", "triccheballacche");
        if (profile?.id_token) {
            params.set("id_token_hint", profile.id_token);
            if (!permitted(profile)) params.set("prompt", "consent");
        }
        const result = await new Promise((resolve, reject) => {
            const timeout = AbortSignal.any([signal, AbortSignal.timeout(180000)]);
            timeout.throwIfAborted();
            timeout.addEventListener("abort", () => reject(new ChatError("ChatGPT sign-in timed out.")), {once: true});
            server.on("request", (req, res) => {
                res.setHeader("Cache-Control", "no-store");
                res.setHeader("Referrer-Policy", "no-referrer");
                res.setHeader("Content-Type", "text/plain; charset=utf-8");
                if (req.method !== "GET" || "http://" + req.headers.host !== origin)
                    return res.writeHead(400).end();
                if (req.url === start)
                    return res.writeHead(302, {Location: accounts + "/authorize?" + params}).end();
                if (!req.url.startsWith("/auth/callback?")) return res.writeHead(404).end();
                const query = new URLSearchParams(req.url.slice(req.url.indexOf("?") + 1));
                if (query.get("state") !== state) return res.writeHead(400).end("Invalid sign-in state.");
                res.end("Return to triccheballacche to finish signing in.", () => resolve(query));
            });
            openBrowser(origin + start, reject);
        });
        if (result.has("error")) throw new ChatError("ChatGPT sign-in was declined or interrupted.");
        const code = result.get("code"), client_id = result.get("client_id") ?? profile?.client_id;
        if (!code || !client_id || client_id === "dynamic_agent_client" || (profile && client_id !== profile.client_id))
            throw new ChatError("Invalid ChatGPT sign-in response.");
        return {nonce, grant: {grant_type: "authorization_code", client_id, code, code_verifier: verifier, redirect_uri}};
    } finally {
        server.close();
        server.closeAllConnections();
    }
}

async function identity(token, client, nonce, signal) {
    const invalid = new ChatError("Cannot verify the ChatGPT account.");
    const parts = token?.split(".") ?? [];
    if (parts.length !== 3) throw invalid;
    const decode = value => JSON.parse(Buffer.from(value, "base64url").toString("utf8"));
    const {alg, kid} = decode(parts[0]);
    if (alg !== "RS256" || !kid) throw invalid;
    const keys = await request(issuer + "/.well-known/jwks.json", {signal});
    if (!keys.ok) throw invalid;
    const key = (await keys.json()).keys.find(k => k.kid === kid && k.kty === "RSA"
        && (!k.alg || k.alg === alg) && (!k.use || k.use === "sig"));
    if (!key || !verify("RSA-SHA256", Buffer.from(parts[0] + "." + parts[1]),
        createPublicKey({key, format: "jwk"}), Buffer.from(parts[2], "base64url"))) throw invalid;
    const claims = decode(parts[1]), now = Date.now() / 1000;
    const audience = Array.isArray(claims.aud) ? claims.aud : [claims.aud];
    if (claims.iss !== issuer || !audience.includes(client) || ((claims.azp || audience.length > 1) && claims.azp !== client)
        || claims.nonce !== nonce || !Number.isFinite(claims.exp) || claims.exp <= now || claims.nbf > now
        || typeof claims.sub !== "string" || !claims.sub) throw invalid;
    return {sub: claims.sub, email: claims.email || claims.name || "ChatGPT"};
}

async function exchange(grant, signal) {
    const response = await request(accounts + "/oauth/token", {
        method: "POST", body: new URLSearchParams({...grant, resource}), signal
    });
    const data = await response.json();
    if (!response.ok) {
        const code = data.error?.code ?? data.error;
        const expired = ["invalid_refresh_token", "token_expired", "refresh_token_expired",
            "refresh_token_invalidated", "refresh_token_reused"].includes(code);
        if (code === "invalid_grant" || (expired && grant.grant_type === "refresh_token")) return null;
        throw new ChatError("ChatGPT authorization failed. Try signing in again.");
    }
    if (!data.access_token || !(data.expires_in > 0) || (grant.grant_type === "refresh_token" && !data.refresh_token)
        || (data.token_type && data.token_type.toLowerCase() !== "bearer"))
        throw new ChatError("Incomplete ChatGPT credentials.");
    return {access_token: data.access_token, refresh_token: data.refresh_token, id_token: data.id_token,
        scope: data.scope, expires: Date.now() + data.expires_in * 1000};
}

export async function login(host, profile, signal) {
    let registration = profile;
    for (let attempt = 0; attempt < 2; ++attempt) {
        const {nonce, grant} = await authorize(host, registration, signal);
        const timeout = AbortSignal.any([signal, AbortSignal.timeout(30000)]);
        const tokens = await exchange(grant, timeout);
        if (!tokens) {
            // Retry an expired code with fresh PKCE values and the same client.
            registration ??= {client_id: grant.client_id};
            continue;
        }
        const user = await identity(tokens.id_token, grant.client_id, nonce, timeout);
        if (profile && profile.sub !== user.sub) throw new ChatError("The selected ChatGPT account changed.");
        return {...user, client_id: grant.client_id, ...tokens};
    }
    throw new ChatError("ChatGPT sign-in expired. Try again.");
}

export function permitted(profile) {
    return profile.scope?.split(" ").includes(permission);
}

export async function refresh(profile) {
    if (!profile.refresh_token) return null;
    const tokens = await exchange({grant_type: "refresh_token", client_id: profile.client_id,
        refresh_token: profile.refresh_token}, AbortSignal.timeout(30000));
    if (!tokens) return null;
    return {...tokens, scope: tokens.scope ?? profile.scope, id_token: tokens.id_token ?? profile.id_token};
}

export async function revoke(profile) {
    if (!profile.refresh_token) return true;
    const body = new URLSearchParams({client_id: profile.client_id, token: profile.refresh_token, token_type_hint: "refresh_token"});
    for (let i = 0; i < 2; ++i) {
        if (i) await delay(500);
        const response = await request(accounts + "/oauth/revoke", {
            method: "POST", body, signal: AbortSignal.timeout(6000)
        }).catch(() => null);
        if (response?.status === 200) return true;
        if (response && response.status < 500) break;
    }
    return false;
}
