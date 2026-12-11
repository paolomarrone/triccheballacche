// Chat Completions. A local server can also return a single JSON response.
export function endpoint(value) {
    let url;
    try { url = new URL(value); }
    catch { throw Error("Enter a Chat Completions URL."); }
    const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
    if (url.protocol !== "https:" && !(local && url.protocol === "http:"))
        throw Error("Use HTTPS or a local server.");
    if (url.username || url.password || url.hash) throw Error("Use a URL without credentials or fragment.");
    if (/\/v1\/?$/.test(url.pathname)) url.pathname = url.pathname.replace(/\/?$/, "/chat/completions");
    return url;
}

export async function* events(body) {
    const reader = body.getReader(), decoder = new TextDecoder("utf-8", {fatal: true});
    let rest = "", data = [];
    try {
        for (;;) {
            const {done, value} = await reader.read();
            rest += decoder.decode(value, {stream: !done});
            const lines = rest.split(/\r?\n/);
            rest = done ? "" : lines.pop();
            if (done) lines.push("");
            for (const line of lines) {
                if (line.startsWith("data:")) data.push(line.slice(5).trimStart());
                if (line === "" && data.length) {
                    yield data.join("\n");
                    data = [];
                }
            }
            if (done) break;
        }
    } finally { await reader.cancel(); }
}

function choice(chunk) {
    if (chunk.error) throw Error("The model returned an error.");
    const first = chunk.choices?.[0];
    if (first?.finish_reason && first.finish_reason !== "stop")
        throw Error(first.finish_reason === "length" ? "The model ran out of tokens." : "The model stopped early.");
    return first;
}

export async function complete({url, model, key}, messages, signal, emit) {
    const headers = {"Content-Type": "application/json"};
    if (key) headers.Authorization = "Bearer " + key;
    let response;
    try {
        response = await fetch(url, {
            method: "POST", headers, signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
            body: JSON.stringify({model, messages, stream: true})
        });
    } catch (error) {
        if (signal.aborted) throw error;
        throw Error("Cannot reach the model. Check the endpoint and its CORS settings.");
    }
    if (!response.ok) throw Error(`Chat request failed (HTTP ${response.status}).`);
    if (response.headers.get("content-type")?.includes("application/json")) {
        emit(choice(await response.json())?.message?.content || "");
        return;
    }
    let finished = false;
    for await (const event of events(response.body)) {
        if (event === "[DONE]") return;
        const part = choice(JSON.parse(event));
        if (part?.delta?.content) emit(part.delta.content);
        if (part?.finish_reason === "stop") finished = true;
    }
    if (!finished) throw Error("The connection closed before the reply was complete.");
}
