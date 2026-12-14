// Prefer the model's advertised choices. OpenAI-compatible endpoints may not have a catalog.
export function setEffort(select, value, {levels, fallback = ""} = {}) {
    const choices = levels ?? ["low", "medium", "high", "xhigh", "max"];
    const options = choices.map(level =>
        new Option(level === "xhigh" ? "Extra high" : level[0].toUpperCase() + level.slice(1), level));
    if (!fallback) options.unshift(new Option("Default", ""));
    select.replaceChildren(...options);
    select.value = choices.includes(value) ? value : fallback;
}

// The native host owns sign-in, tokens and requests.
export function chatGPTConnection(call, {account, model, effort}) {
    return {
        id: "chatgpt:" + account,
        async complete(messages, signal, emit, tools) {
            const {output} = await call({op: "send", account, model, effort, messages, tools}, signal, emit);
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
    const account = get("account"), model = get("model"), effort = get("effort"), status = get("status");
    const login = get("login"), logout = get("logout"), cancel = get("cancel"), retry = get("retry");
    let selection = saved?.account && saved.model ? saved : undefined, pending, models;
    const provider = document.getElementById("chat-provider");

    async function run(op) {
        if (pending) return;
        const controller = new AbortController();
        pending = {op, controller};
        login.disabled = logout.disabled = retry.disabled = account.disabled = model.disabled = effort.disabled = true;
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
            models = info.models || [];
            model.replaceChildren(...models.map(([id, name]) => new Option(name, id)));
            const sameAccount = selection && info.account === selection.account;
            if (sameAccount && info.models?.some(([id]) => id === selection.model)) model.value = selection.model;
            model.parentElement.hidden = effort.parentElement.hidden = !model.length;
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
            provider.disabled = login.disabled = logout.disabled = retry.disabled = model.disabled = effort.disabled = false;
            account.disabled = !logout.hidden;
        }
    }
    function select() {
        const same = selection?.account === account.value && selection.model === model.value;
        setEffort(effort, same ? selection.effort : undefined, {levels: models[model.selectedIndex]?.[2]});
        effort.parentElement.hidden = !model.length || effort.length === 1;
        if (same && selection.effort === (effort.value || undefined)) return;
        if (!selection && !model.value) return;
        selection = model.value && account.value ? {account: account.value, model: model.value} : undefined;
        changed();
    }
    model.onchange = select;
    effort.onchange = () => {
        selection = {...selection, effort: effort.value || undefined};
        changed();
    };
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
