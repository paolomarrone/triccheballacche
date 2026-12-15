export const compact = matchMedia("(max-width: 760px), (pointer: coarse) and (max-height: 500px)");

// Measure from the grab point so dragging back from a limit never jumps.
export function splitter(handle, move) {
    const vertical = handle.getAttribute("aria-orientation") === "vertical";
    const keys = vertical ? ["ArrowLeft", "ArrowRight"] : ["ArrowUp", "ArrowDown"];
    function offset(event) {
        const rect = handle.getBoundingClientRect();
        return vertical ? event.clientX - rect.left : event.clientY - rect.top;
    }
    let grab;
    handle.onpointerdown = event => {
        if (event.button || !event.isPrimary) return;
        event.preventDefault();
        handle.focus({preventScroll: true});
        handle.setPointerCapture(event.pointerId);
        grab = offset(event);
    };
    handle.onpointermove = event => {
        if (handle.hasPointerCapture(event.pointerId)) move(offset(event) - grab);
    };
    handle.onkeydown = event => {
        if (!keys.includes(event.key)) return;
        event.preventDefault();
        move(event.key === keys[0] ? -20 : 20);
    };
}

// Rearrange the existing views without replacing their contents or session.
export function workspace(closePlugins) {
    const get = id => document.getElementById(id);
    const viewport = window.visualViewport;
    let active = "code";

    function view(name) {
        active = name;
        if (compact.matches && name !== "code" && get("code").contains(document.activeElement)) document.activeElement.blur();
        document.body.dataset.view = name;
        for (const value of ["code", "score"]) get(`view-${value}`).setAttribute("aria-pressed", value === name);
    }

    function sidebar(id, toggle, close) {
        const panel = get(id);
        get(id + "-close").onclick = close;
        panel.oncancel = event => { event.preventDefault(); close(); };
        panel.onclick = event => {
            if (event.target !== panel || !panel.matches(":modal")) return;
            const r = panel.getBoundingClientRect();
            if (event.clientX < r.left || event.clientX > r.right || event.clientY < r.top || event.clientY > r.bottom) close();
        };
        function show(value) {
            get(toggle).checked = value;
            if (panel.open && (!value || panel.matches(":modal") !== compact.matches)) panel.close();
            panel.hidden = !value;
            if (value && !panel.open) {
                if (compact.matches) panel.showModal();
                else panel.open = true;
            }
        }
        compact.addEventListener("change", () => {
            if (panel.hidden || panel.matches(":modal") === compact.matches) return;
            // A sidebar turning into a modal must not cover an open dialog.
            if (compact.matches && document.querySelector("dialog:modal")) close();
            else show(true);
        });
        return show;
    }

    function resize() {
        // The on-screen keyboard resizes the visual viewport, not always the page.
        const fit = compact.matches && viewport?.scale === 1;
        document.body.style.setProperty("--app-height", fit ? `${viewport.height}px` : "100dvh");
        document.body.style.setProperty("--app-top", fit ? `${viewport.offsetTop}px` : "0px");
    }

    for (const name of ["code", "score"]) get(`view-${name}`).onclick = () => view(name);
    const showPlugins = sidebar("plugins", "views", closePlugins);
    const showChat = sidebar("chat", "show-chat", () => chat(false));
    function chat(value) {
        if (value) closePlugins();
        showChat(value);
        if (value && !compact.matches) get("prompt").focus();
    }
    const panel = get("chat"), divider = get("chat-split");
    splitter(divider, dx => panel.style.setProperty("--chat-width", panel.offsetWidth - dx + "px"));
    divider.ondblclick = () => panel.style.removeProperty("--chat-width");
    get("show-chat").onchange = event => chat(event.target.checked);
    compact.addEventListener("change", () => { view(active); resize(); });
    viewport?.addEventListener("resize", resize);
    viewport?.addEventListener("scroll", resize);
    view(active); resize();
    return {view, chat, plugins(value) { if (value) chat(false); showPlugins(value); }};
}
