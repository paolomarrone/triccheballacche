import {rate} from "./analysis.js";

// Offset the logarithmic axis to include DC in a full-band view.
export function spectrogram({from, to, frames}, low = 0, high = rate / 2) {
    const canvas = document.createElement("canvas");
    const width = 900, height = 400, left = 60, top = 24;
    canvas.width = width + left + 24;
    canvas.height = height + top + 36;
    const ctx = canvas.getContext("2d");
    ctx.fillStyle = "#141414";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    const pixels = ctx.createImageData(width, height);
    const ratio = (high + 50) / (low + 50);
    const frequency = y => (high + 50) * Math.pow(ratio, -y / height) - 50;
    const bin = y => frequency(y) * (frames[0].power.length - 1) / (rate / 2);
    for (let y = 0; y < height; ++y) {
        const lo = Math.round(bin(y + 1)), hi = Math.round(bin(y));
        for (let x = 0; x < width; ++x) {
            const {power} = frames[Math.floor(x * frames.length / width)];
            let peak = power[lo];
            for (let i = lo + 1; i <= hi; ++i) peak = Math.max(peak, power[i]);
            const level = Math.max(0, 1 + Math.log10(peak) / 8);
            const p = 4 * (y * width + x);
            pixels.data[p] = 12 + level * 420;
            pixels.data[p + 1] = 14 + level * level * 320;
            pixels.data[p + 2] = 23 + level * 85;
            pixels.data[p + 3] = 255;
        }
    }
    ctx.putImageData(pixels, left, top);
    ctx.font = "14px sans-serif";
    ctx.fillStyle = "#eee";
    ctx.strokeStyle = "#ffffff30";
    ctx.beginPath();
    ctx.textAlign = "right";
    for (let i = 0; i <= 10; ++i) {
        const y = top + height * i / 10;
        ctx.fillText(Math.round(frequency(y - top)), left - 8, y + 5);
        ctx.moveTo(left, y);
        ctx.lineTo(left + width, y);
    }
    ctx.textAlign = "center";
    for (let i = 0; i <= 10; ++i) {
        const x = left + i * width / 10;
        ctx.fillText((from + i * (to - from) / 10).toFixed(2), x, top + height + 21);
        ctx.moveTo(x, top);
        ctx.lineTo(x, top + height);
    }
    ctx.stroke();
    ctx.fillText("Hz (log + 50)    ·    seconds    ·    −80 to 0 dBFS", left + width / 2, 16);
    return canvas.toDataURL();
}
