// The ruler edits a single transport range in seconds. Only the release
// publishes a change, so dragging never rebuilds the audio cursor.
export function loopRuler(request, seek, error) {
    const ruler = document.getElementById("loop-ruler"), band = document.getElementById("loop-range");
    const toggle = document.getElementById("loop"), info = document.getElementById("loop-info");
    let range, pending, drag, left = 0, scale = 1, beat = .5, end = Infinity, time = 0;

    function place({from, to}) {
        // Keep borders on whole pixels. Fractional edges leave trails in WebKit.
        const x = t => Math.round((t - left) / scale);
        band.style.left = Math.max(-12, x(from)) + "px";
        band.style.right = `max(-12px, calc(100% - ${x(to)}px))`;
    }

    function display() {
        const value = drag?.preview || pending || range;
        band.hidden = !value;
        toggle.checked = !!value?.enabled;
        info.hidden = !drag?.preview;
        if (!value) {
            toggle.parentElement.title = "Loop · four beats from playhead";
            return;
        }
        const {from, to, enabled} = value;
        const label = `${from.toFixed(3)} – ${to.toFixed(3)} s`;
        toggle.parentElement.title = "Loop · " + label;
        if (drag?.preview) info.textContent = label;
        band.classList.toggle("active", enabled);
        place(value);
    }

    async function apply(from, to, enabled) {
        if (from >= to) { display(); return; }
        const change = pending = {from, to, enabled};
        display();
        try { await request("loop", String(from), String(to), Number(enabled)); }
        catch (cause) { error(cause); }
        finally {
            if (pending === change) pending = undefined;
            display();
        }
    }

    toggle.onchange = () => {
        const from = Math.max(0, Math.min(time, end - 4 * beat));
        const value = pending || range;
        apply(value?.from ?? from, value?.to ?? Math.min(end, from + 4 * beat), toggle.checked);
    };

    function hit(t, tolerance) {
        const value = pending || range;
        if (!value) return "new";
        const a = Math.abs(t - value.from), b = Math.abs(t - value.to);
        if (Math.min(a, b) <= tolerance) return a < b ? "start" : "end";
        return t > value.from && t < value.to ? "move" : "new";
    }
    const position = event => left + (event.clientX - ruler.getBoundingClientRect().left) * scale;
    ruler.onpointerdown = event => {
        if (event.button || ruler.hidden || drag) return;
        const t = position(event);
        drag = {id: event.pointerId, x: event.clientX, t, range: pending || range,
            mode: hit(t, scale * (event.pointerType === "touch" ? 11 : 6))};
        ruler.setPointerCapture(event.pointerId);
    };
    ruler.onpointermove = event => {
        const t = position(event);
        if (!drag) {
            const mode = hit(t, scale * 6);
            ruler.style.cursor = mode === "new" ? "crosshair" : mode === "move" ? "grab" : "ew-resize";
            return;
        }
        if (toggle.disabled || drag.id !== event.pointerId || (!drag.preview && Math.abs(event.clientX - drag.x) < 3)) return;
        const snap = x => event.shiftKey ? Math.round(x / beat) * beat : x;
        const clamp = x => Math.max(0, Math.min(x, end));
        const {range} = drag;
        let from, to;
        if (drag.mode === "move") {
            const duration = range.to - range.from;
            from = Math.max(0, Math.min(snap(range.from + t - drag.t), end - duration));
            to = from + duration;
        } else {
            const anchor = drag.mode === "new" ? clamp(snap(drag.t)) : drag.mode === "start" ? range.to : range.from;
            const edge = clamp(snap(t));
            from = Math.min(anchor, edge);
            to = Math.max(anchor, edge);
        }
        drag.preview = {from, to, enabled: true};
        display();
    };
    ruler.onpointerup = event => {
        if (drag?.id !== event.pointerId) return;
        const {preview, x} = drag;
        drag = undefined;
        if (preview && !toggle.disabled) apply(preview.from, preview.to, true);
        else if (preview) display();
        else if (!ruler.inert && Math.abs(event.clientX - x) < 3) seek(Math.max(0, Math.min(end, position(event))));
    };
    ruler.onlostpointercapture = event => {
        if (drag?.id !== event.pointerId) return;
        drag = undefined;
        display();
    };

    return {
        get dragging() { return !!drag; },
        get active() { return range?.enabled ? range : null; },
        score(duration, bpm) {
            end = duration || Infinity;
            beat = 60 / (bpm || 120);
            drag = undefined;
            display();
        },
        status(enabled, value, locked) {
            ruler.inert = !enabled;
            toggle.disabled = !enabled || locked;
            if (range?.from === value?.from && range?.to === value?.to && range?.enabled === value?.enabled) return;
            range = value;
            display();
        },
        draw(flat, from, secondsPerPixel, playhead) {
            ruler.hidden = !flat;
            time = playhead;
            if (left === from && scale === secondsPerPixel) return;
            left = from;
            scale = secondsPerPixel;
            const value = drag?.preview || pending || range;
            if (value) place(value);
        }
    };
}
