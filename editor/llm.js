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

export async function complete({url, model, key, effort}, messages, signal, emit, tools) {
    const headers = {"Content-Type": "application/json"};
    if (key) headers.Authorization = "Bearer " + key;
    const body = {model, messages, stream: true};
    if (effort) body.reasoning_effort = effort;
    if (tools?.length) body.tools = tools.map(tool => ({type: "function", function: tool}));
    if (tools?.length > 1) body.parallel_tool_calls = false;
    let response;
    try {
        response = await fetch(url, {
            method: "POST", headers, signal, credentials: "omit", redirect: "error", referrerPolicy: "no-referrer",
            body: JSON.stringify(body)
        });
    } catch (error) {
        if (signal.aborted) throw error;
        throw Error("Cannot reach the model. Check the endpoint and its CORS settings.");
    }
    if (!response.ok) throw Error(`Chat request failed (HTTP ${response.status}).`);
    let id, name = "", args = "", finished;
    function receive(chunk) {
        if (chunk.error) throw Error("The model returned an error.");
        const part = chunk.choices?.[0];
        if (!part) return;
        finished ||= part.finish_reason;
        if (finished && finished !== "stop" && finished !== "tool_calls")
            throw Error(finished === "length" ? "The model ran out of tokens." : "The model stopped early.");
        const message = part.delta || part.message;
        if (message?.content) emit(message.content);
        const calls = message?.tool_calls;
        if (!calls?.length) return;
        const [call] = calls;
        if (calls.length !== 1 || call.index || (id && call.id && id !== call.id)) throw Error("Expected one tool call.");
        id ||= call.id;
        name += call.function?.name || "";
        args += call.function?.arguments || "";
    }
    if (response.headers.get("content-type")?.includes("application/json")) {
        receive(await response.json());
    } else {
        for await (const event of events(response.body)) {
            if (event === "[DONE]") { finished ||= "stop"; break; }
            receive(JSON.parse(event));
        }
        if (!finished) throw Error("The connection closed before the reply was complete.");
    }
    if (!id && !name && finished !== "tool_calls") return;
    if (!id) throw Error("Missing tool call ID.");
    const call = {id, type: "function", function: {name, arguments: args}};
    return {name, args, result: (content, text) => [
        {role: "assistant", content: text || null, tool_calls: [call]},
        {role: "tool", tool_call_id: id, content}
    ]};
}
