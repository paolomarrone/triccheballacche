import {chatGPT} from "./chatgpt.js";
import {complete, endpoint} from "./llm.js";

export function chatSettings() {
    const get = id => document.getElementById(id);
    const url = get("chat-endpoint"), model = get("chat-model"), key = get("chat-key");
    const remember = get("chat-remember"), forget = get("chat-forget"), note = get("chat-storage");
    const provider = get("chat-provider");
    let store, plan, savedFor = "", writes = Promise.resolve();

    const usingPlan = () => plan && provider.value === "chatgpt";
    function modelName() {
        if (usingPlan()) return plan.selection?.model;
        return url.value.trim() && model.value.trim();
    }
    function target() {
        try {
            const address = endpoint(url.value);
            // Query parameters can contain credentials. Use these URLs in memory only.
            return address.search ? "" : address.href;
        } catch { return ""; }
    }
    function update() {
        const address = target();
        get("chat-settings").textContent = modelName() || "Configure";
        get("chat-plan").hidden = !usingPlan() || !plan.selection;
        get("chat-api").hidden = !!usingPlan();
        get("chatgpt").hidden = !usingPlan();
        if (usingPlan()) { note.textContent = ""; return; }
        key.placeholder = savedFor && address === savedFor ? "Saved" : "Optional";
        remember.disabled = key.disabled || !address || !key.value.trim();
        forget.hidden = !savedFor;
        forget.disabled = key.disabled;
        if (url.value && !address) note.textContent = "Only HTTPS or localhost URLs without credentials, queries or fragments are saved.";
        else if (savedFor && address !== savedFor) note.textContent = "Saving will replace the key for " + savedFor;
        else note.textContent = store?.hint || "";
    }
    async function load(storage) {
        store = storage;
        remember.textContent = store.label;
        let settings;
        try { settings = await store.load(); }
        catch { settings = null; }
        if (typeof settings?.url === "string") url.value = settings.url;
        if (typeof settings?.model === "string") model.value = settings.model;
        if (typeof settings?.savedFor === "string") savedFor = settings.savedFor;
        if (store.chatgpt) {
            plan = chatGPT(store.chatgpt, settings?.chatgpt, changed);
            provider.parentElement.hidden = false;
            provider.value = settings?.provider === "api" || (!settings?.provider && url.value) ? "api" : "chatgpt";
        }
        update();
        if (!settings) note.textContent = "Cannot load chat settings.";
    }
    function save() {
        const settings = {url: target() ? url.value.trim() : "", model: model.value.trim(), savedFor};
        if (plan) Object.assign(settings, {provider: provider.value, chatgpt: plan.selection});
        writes = writes.then(() => store.save(settings)).then(() => true, () => false);
        return writes;
    }
    async function changeKey(remove) {
        const address = target();
        let error;
        url.disabled = key.disabled = true;
        update();
        try {
            if (remove) await store.forget();
            else await store.remember(address, key.value.trim());
            savedFor = remove ? "" : address;
            key.value = "";
            if (!await save()) error = "Cannot save chat settings.";
        } catch {
            error = remove ? "Cannot delete the saved key." : "Cannot save the key. It is still available in memory.";
        }
        url.disabled = key.disabled = false;
        update();
        if (error) note.textContent = error;
    }
    async function connection() {
        if (usingPlan()) return plan.connection();
        const address = endpoint(url.value), name = modelName();
        let token = key.value.trim();
        if (!token && address.href === savedFor) {
            token = await store.key(savedFor);
            if (!token) throw Error("Cannot read the saved key. Unlock the keyring or enter a new key.");
        }
        return {
            id: address.href,
            complete: (messages, signal, emit, tool) => complete({url: address, model: name, key: token}, messages, signal, emit, tool)
        };
    }

    url.oninput = () => { key.value = ""; update(); };
    model.oninput = key.oninput = update;
    function show() { if (usingPlan()) plan.show(); }
    async function changed() {
        update();
        if (!await save()) note.textContent = "Cannot save chat settings.";
    }
    provider.onchange = () => { changed(); show(); };
    url.onchange = model.onchange = changed;
    remember.onclick = () => changeKey(false);
    forget.onclick = () => changeKey(true);
    update();
    return {load, show, modelName, connection};
}
