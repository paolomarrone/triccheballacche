// The native host owns sign-in, tokens and requests. The page sees account labels and model IDs.
export function chatGPTConnection(call, {account, model}) {
    return {
        id: "chatgpt:" + account,
        async complete(messages, signal, emit, tool) {
            const {output} = await call({op: "send", account, model, messages, tool}, signal, emit);
            if (!output) return;
            const calls = output.filter(item => item.type === "function_call");
            if (calls.length !== 1 || !calls[0].call_id) throw Error("Expected one tool call.");
            const {name, arguments: args, call_id} = calls[0];
            return {name, args, result: value => [...output, {type: "function_call_output", call_id, output: value}]};
        }
    };
}

export function chatGPT(call, saved, changed) {
    const get = name => document.getElementById("chatgpt-" + name);
    const account = get("account"), model = get("model"), status = get("status");
    const login = get("login"), logout = get("logout"), cancel = get("cancel"), retry = get("retry");
    let selection = saved?.account && saved.model ? saved : undefined, pending;
    const provider = document.getElementById("chat-provider");

    async function run(op) {
        if (pending) return;
        const controller = new AbortController();
        pending = {op, controller};
        login.disabled = logout.disabled = retry.disabled = account.disabled = model.disabled = true;
        provider.disabled = op !== "status";
        cancel.hidden = op !== "login";
        status.textContent = op === "login" ? "Continue in your browser…" : "Connecting…";
        try {
            const previous = account.value;
            const info = await call({op, account: previous}, controller.signal);
            account.replaceChildren(...info.accounts.map(({id, label}) => new Option(label, id)));
            if (!info.account) account.add(new Option("Another account", ""));
            account.parentElement.hidden = !info.accounts.length;
            if (info.account) account.value = info.account;
            else if (info.accounts.some(p => p.id === previous)) account.value = previous;
            login.hidden = !!info.account && !info.consent;
            login.textContent = info.consent ? "Enable plan usage" : "Continue with ChatGPT";
            logout.hidden = !info.account;
            model.replaceChildren(...(info.models || []).map(([id, name]) => new Option(name, id)));
            const sameAccount = selection && info.account === selection.account;
            if (sameAccount && info.models?.some(([id]) => id === selection.model)) model.value = selection.model;
            model.parentElement.hidden = !model.length;
            retry.hidden = !login.hidden || !!model.length;
            status.textContent = info.warning || (info.account ? "Using ChatGPT plan" : "");
            // A temporary catalog failure must not erase the user's model choice.
            if (provider.value === "chatgpt" && (!sameAccount || info.models || info.consent)) select();
            if (info.welcome) get("welcome").showModal();
        } catch (error) {
            status.textContent = controller.signal.aborted ? "" : error.message;
            retry.hidden = controller.signal.aborted;
        } finally {
            pending = undefined;
            cancel.hidden = true;
            provider.disabled = login.disabled = logout.disabled = retry.disabled = model.disabled = false;
            account.disabled = !logout.hidden;
        }
    }
    function select() {
        if (selection?.account === account.value && selection.model === model.value) return;
        if (!selection && !model.value) return;
        selection = model.value && account.value ? {account: account.value, model: model.value} : undefined;
        changed();
    }
    model.onchange = select;
    login.onclick = () => run("login");
    logout.onclick = () => run("logout");
    retry.onclick = () => run("status");
    const dismiss = () => { if (pending && pending.op !== "logout") pending.controller.abort(); };
    cancel.onclick = dismiss;
    document.getElementById("settings-dialog").addEventListener("close", dismiss);
    window.addEventListener("pagehide", dismiss);
    for (const button of document.querySelectorAll(".chatgpt-usage")) button.onclick = () => call("usage");
    return {
        show: () => run("status"),
        get selection() { return selection; },
        connection: () => chatGPTConnection(call, selection)
    };
}
