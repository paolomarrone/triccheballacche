// Messages are text. Only the editor creates elements, including inline formatting.
export function formatReply(node, text) {
    node.replaceChildren();
    text = text.replace(/^([ \t]*)[-*] /gm, "$1• ");
    let start = 0;
    for (const match of text.matchAll(/\*\*([^*\n]+)\*\*|`([^`\n]+)`/g)) {
        const part = document.createElement(match[1] ? "strong" : "code");
        part.textContent = match[1] || match[2];
        node.append(text.slice(start, match.index), part);
        start = match.index + match[0].length;
    }
    node.append(text.slice(start));
}

// One local player for the conversation. Only the selected take is decoded.
export function replay(log, error, audio) {
    const player = new Audio();
    let active;
    const time = t => t < 60 ? t.toFixed(1) + " s"
        : Math.floor(t / 60) + ":" + String(Math.floor(t % 60)).padStart(2, "0");

    function paint() {
        if (!active) return;
        const {button, seek, clock, name} = active;
        const playing = !player.paused && !player.ended;
        button.querySelector("use").setAttribute("href", playing ? "#icon-pause" : "#icon-play");
        button.setAttribute("aria-label", (playing ? "Pause " : "Play ") + name);
        const t = player.ended ? 0 : player.currentTime;
        if (Number.isFinite(player.duration) && player.duration > 0) {
            seek.max = player.duration;
            seek.disabled = false;
        }
        seek.value = t;
        clock.textContent = time(!playing && !t && !seek.disabled ? Number(seek.max) : t);
    }
    player.onplay = player.onpause = player.ontimeupdate = player.ondurationchange = player.onended = paint;
    player.onerror = () => { if (active) error("This browser cannot play the recording."); };

    function clear() {
        if (!active) return;
        player.pause();
        active = undefined;
        player.removeAttribute("src");
        player.load();
    }

    function add(parent, clip) {
        const {from, to, urls, names} = clip;
        if (from != null) {
            const range = document.createElement("small");
            range.textContent = `${from.toFixed(2)}–${to.toFixed(2)} s`;
            parent.append(range);
        }
        const duration = from == null ? clip.duration : to - from;
        urls.forEach((url, i) => addRow(parent, names?.[i] ?? clip.name, url, duration));
    }

    function addRow(parent, name, url, duration) {
        const row = document.createElement("span");
        const button = document.getElementById("replay-button").content.firstElementChild.cloneNode(true);
        const label = document.createElement("span"), seek = document.createElement("input"), clock = document.createElement("small");
        row.className = "recording";
        button.setAttribute("aria-label", "Play " + name);
        label.textContent = label.title = name;
        seek.type = "range";
        seek.setAttribute("aria-label", "Seek " + name);
        seek.min = seek.value = 0;
        seek.step = "any";
        seek.disabled = !duration;
        if (!seek.disabled) seek.max = duration;
        clock.textContent = time(seek.disabled ? 0 : duration);
        const take = {button, seek, clock, name};
        button.onclick = async () => {
            if (audio.busy) return;
            audio.pause();
            if (active === take && !player.paused) { player.pause(); return; }
            if (active !== take) {
                player.pause();
                paint();
                active = take;
                player.src = url;
                player.currentTime = seek.valueAsNumber;
            }
            try { await player.play(); }
            catch (cause) { if (cause.name !== "AbortError" && active === take) error("Cannot play the recording."); }
        };
        seek.oninput = () => {
            if (active === take) player.currentTime = seek.valueAsNumber;
            clock.textContent = time(seek.valueAsNumber);
        };
        row.append(button, label, seek, clock);
        parent.append(row);
    }
    const pause = () => player.pause();
    log.closest("dialog").addEventListener("close", pause);
    document.addEventListener("visibilitychange", () => { if (document.hidden) pause(); });
    return {add, clear, pause};
}
