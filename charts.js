// Pure chart math for the popup graphs. Kept free of GNOME imports so it
// can be unit tested with gjs outside the shell (tests/test-sensors.js).

// Scale a series of values into drawing points inside width by height.
// Returns an empty array when there is nothing plottable.
export function chartPoints(values, width, height, padding = 2) {
    const clean = (values ?? []).filter(value => Number.isFinite(value));
    if (clean.length === 0 || !(width > 0) || !(height > 0))
        return [];

    let min = Math.min(...clean);
    let max = Math.max(...clean);
    if (max - min < 1) {
        min -= 0.5;
        max += 0.5;
    }

    const pad = Math.max(0, Math.min(padding, height / 2));
    const yFor = value =>
        pad + (1 - (value - min) / (max - min)) * (height - 2 * pad);

    if (clean.length === 1)
        return [{x: width / 2, y: yFor(clean[0])}];

    return clean.map((value, index) => ({
        x: index * (width / (clean.length - 1)),
        y: yFor(value),
    }));
}

// Start and end angles for a donut gauge fraction, starting at the top
// and sweeping clockwise, which is the positive angle direction in Cairo.
export function donutAngles(fraction) {
    const clamped = Number.isFinite(fraction) ?
        Math.min(1, Math.max(0, fraction)) : 0;
    const start = -Math.PI / 2;
    return [start, start + clamped * Math.PI * 2];
}

// Parse a #rrggbb colour into Cairo rgba floats. Invalid input falls back
// to the GNOME accent blue so a bad setting can never break drawing.
export function hexToRgba(hex, alpha = 1) {
    const a = Number.isFinite(alpha) ?
        Math.min(1, Math.max(0, alpha)) : 1;
    const fallback = [53 / 255, 132 / 255, 228 / 255, a];

    if (typeof hex !== 'string')
        return fallback;
    const match = hex.trim().match(/^#([0-9a-fA-F]{6})$/);
    if (!match)
        return fallback;

    const value = Number.parseInt(match[1], 16);
    return [
        ((value >> 16) & 0xff) / 255,
        ((value >> 8) & 0xff) / 255,
        (value & 0xff) / 255,
        a,
    ];
}
