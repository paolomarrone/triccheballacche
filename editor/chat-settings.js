import {chatGPT, setEffort} from "./chatgpt.js";
import {complete, endpoint} from "./llm.js";
import {audioEndpoint, maxAudioRequests} from "./listen.js";

export function chatSettings() {
    const get = id => document.getElementById(id);
    const url = get("chat-endpoint"), model = get("chat-model");
    const effort = get("chat-effort"), audioEffort = get("audio-effort");
    const provider = get("chat-provider"), note = get("chat-storage");
    get("audio-request-limit").textContent = maxAudioRequests;
    let store, plan, writes = Promise.resolve();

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

    // A compatible chat server and the audio API never share credentials.
    function credential(slot, address) {
        const key = get(slot + "-key"), remember = get(slot + "-remember"), forget = get(slot + "-forget");
        const placeholder = key.placeholder;
        let savedFor = "";
        async function change(remove) {
            const to = address();
            let error;
            key.disabled = true;
            if (slot === "chat") url.disabled = true;
            update();
            try {
                if (remove) await store.forget(slot);
                else await store.remember(slot, to, key.value.trim());
                savedFor = remove ? "" : to;
                key.value = "";
                if (!await save()) error = "Cannot save chat settings.";
            } catch {
                error = remove ? "Cannot delete the saved key." : "Cannot save the key. It is still available in memory.";
            }
            key.disabled = false;
            if (slot === "chat") url.disabled = false;
            update();
            if (error) note.textContent = error;
        }
        key.oninput = update;
        remember.onclick = () => change(false);
        forget.onclick = () => change(true);
        return {
            load(saved) {
                remember.textContent = store.label;
                if (typeof saved === "string") savedFor = saved;
            },
            get savedFor() { return savedFor; },
            get available() { return !!key.value.trim() || (!!savedFor && savedFor === address()); },
            update() {
                key.placeholder = savedFor && address() === savedFor ? "Saved" : placeholder;
                remember.disabled = key.disabled || !address() || !key.value.trim();
                forget.hidden = !savedFor;
                forget.disabled = key.disabled;
            },
            async read() {
                if (key.value.trim() || !savedFor || savedFor !== address()) return key.value.trim();
                const token = await store.key(slot, savedFor);
                if (!token) throw Error("Cannot read the saved key. Unlock the keyring or enter a new key.");
                return token;
            }
        };
    }
    const chat = credential("chat", target), audio = credential("audio", () => audioEndpoint);
    function update() {
        const address = target();
        get("chat-settings").textContent = modelName() || "Configure";
        get("chat-plan").hidden = !usingPlan() || !plan.selection;
        get("chat-api").hidden = !!usingPlan();
        get("chatgpt").hidden = !usingPlan();
        chat.update();
        audio.update();
        if (!usingPlan() && url.value && !address) note.textContent = "Only HTTPS or localhost URLs without credentials, queries or fragments are saved.";
        else if (!usingPlan() && chat.savedFor && address !== chat.savedFor) note.textContent = "Saving will replace the key for " + chat.savedFor;
        else note.textContent = store?.hint || "";
    }
    async function load(storage) {
        store = storage;
        let settings;
        try { settings = await store.load(); }
        catch { settings = null; }
        if (typeof settings?.url === "string") url.value = settings.url;
        if (typeof settings?.model === "string") model.value = settings.model;
        chat.load(settings?.savedFor);
        audio.load(settings?.audioFor);
        setEffort(effort, settings?.effort);
        setEffort(audioEffort, settings?.audioEffort, {fallback: "low"});
        if (store.chatgpt) {
            plan = chatGPT(store.chatgpt, settings?.chatgpt, changed);
            provider.parentElement.hidden = false;
            provider.value = settings?.provider === "api" || (!settings?.provider && url.value) ? "api" : "chatgpt";
        }
        update();
        if (!settings) note.textContent = "Cannot load chat settings.";
    }
    function save() {
        const settings = {url: target() ? url.value.trim() : "", model: model.value.trim(), savedFor: chat.savedFor};
        if (audio.savedFor) settings.audioFor = audio.savedFor;
        if (effort.value) settings.effort = effort.value;
        if (audioEffort.value !== "low") settings.audioEffort = audioEffort.value;
        if (plan) Object.assign(settings, {provider: provider.value, chatgpt: plan.selection});
        writes = writes.then(() => store.save(settings)).then(() => true, () => false);
        return writes;
    }
    async function connection() {
        if (usingPlan()) return plan.connection();
        const address = endpoint(url.value), name = modelName();
        const options = {url: address, model: name, effort: effort.value, key: await chat.read()};
        return {id: address.href, complete: (...args) => complete(options, ...args)};
    }

    url.oninput = () => { get("chat-key").value = ""; effort.value = ""; update(); };
    model.oninput = () => { effort.value = ""; update(); };
    function show() { if (usingPlan()) plan.show(); }
    async function changed() {
        update();
        if (!await save()) note.textContent = "Cannot save chat settings.";
    }
    provider.onchange = () => { changed(); show(); };
    url.onchange = model.onchange = effort.onchange = audioEffort.onchange = changed;
    update();
    return {load, show, modelName, connection, audio, get audioEffort() { return audioEffort.value; }};
}
