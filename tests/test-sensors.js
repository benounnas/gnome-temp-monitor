// Sensor tests for Core and GPU Temps. Run with:
//   gjs -m tests/test-sensors.js
// from the extension folder. On this machine it must find the k10temp CPU
// sensor and query the NVIDIA GPU through nvidia-smi.

import GLib from 'gi://GLib';
import {
    collectSnapshot,
    formatTemp,
    parseNvidiaSmi,
    readCpuModelName,
    tempLevel,
} from '../sensors.js';
import {chartPoints, donutAngles, hexToRgba} from '../charts.js';
import {queryNvidiaSmi} from '../sensors.js';

function assert(condition, message) {
    if (!condition)
        throw new Error(`FAIL: ${message}`);
    console.log(`ok: ${message}`);
}

// Live hwmon snapshot from /sys/class/hwmon.
const snapshot = collectSnapshot();
console.log(JSON.stringify(snapshot, null, 2));

assert(snapshot.cpuPrimary !== null, 'CPU primary sensor found');
assert(Number.isFinite(snapshot.cpuPrimary.celsius),
    'CPU primary temperature is numeric');
console.log(`CPU primary: ${snapshot.cpuPrimary.chip} ` +
    `${snapshot.cpuPrimary.label} ${snapshot.cpuPrimary.celsius} C`);
assert(snapshot.cpuTemps.length >= 1, 'at least one CPU sensor listed');

// nvidia-smi CSV parsing, including the [N/A] power case.
const parsed = parseNvidiaSmi(
    'NVIDIA GeForce RTX 4060, 41.00, 7, 900, 8188, 15.20\n');
assert(parsed !== null, 'nvidia-smi line parses');
assert(parsed.name === 'NVIDIA GeForce RTX 4060', 'GPU name parsed');
assert(parsed.celsius === 41, 'GPU temperature parsed');
assert(parsed.utilization === 7, 'GPU utilisation parsed');
assert(parsed.memoryUsedMiB === 900, 'GPU memory used parsed');
assert(parsed.powerW === 15.2, 'GPU power parsed');

const noPower = parseNvidiaSmi('Some GPU, 50, 0, 100, 8000, [N/A]\n');
assert(noPower !== null && noPower.powerW === null,
    '[N/A] power becomes null instead of NaN');

// Formatting and thresholds.
assert(formatTemp(100, false) === '100°C', 'Celsius formatting');
assert(formatTemp(100, true) === '212°F', 'Fahrenheit formatting');
assert(formatTemp(null, false) === '--', 'missing temperature formatting');
assert(tempLevel(60, 70, 85) === 'normal', 'normal below warning');
assert(tempLevel(75, 70, 85) === 'warning', 'warning between thresholds');
assert(tempLevel(90, 70, 85) === 'critical', 'critical above threshold');
assert(tempLevel(null, 70, 85) === 'unknown', 'unknown for missing sensor');
assert(formatTemp(72.4, false, 1) === '72.4°C', 'one decimal formatting');
assert(formatTemp(72.4, false, 0, false) === '72', 'unit can be hidden');

const cpuName = readCpuModelName();
assert(cpuName.length > 0, 'CPU model name found');
console.log(`CPU model: ${cpuName}`);

// Chart math used by the popup sparklines and utilisation donut.
const points = chartPoints([40, 80], 100, 50, 0);
assert(points.length === 2 && points[0].y === 50 && points[1].y === 0,
    'sparkline scales minimum to bottom and maximum to top');
assert(chartPoints([], 100, 50).length === 0, 'empty series gives no points');
const singlePoint = chartPoints([55], 100, 50, 0);
assert(singlePoint.length === 1 && singlePoint[0].x === 50,
    'single sample is centred');
const [donutStart, donutEnd] = donutAngles(0.5);
assert(Math.abs(donutStart + Math.PI / 2) < 0.001 &&
    Math.abs(donutEnd - Math.PI / 2) < 0.001,
    'donut half sweeps from top to bottom');
assert(Math.abs(hexToRgba('#3584e4')[0] - 53 / 255) < 0.001,
    'hex colour parses to rgba floats');
assert(hexToRgba('not-a-colour').length === 4,
    'invalid hex falls back safely');

// Live async nvidia-smi query. On a machine without NVIDIA this
// legitimately resolves to null, which is still a finished query.
const loop = new GLib.MainLoop(null, false);
let finished = false;
let liveResult = null;
queryNvidiaSmi(result => {
    liveResult = result;
    finished = true;
    console.log(`nvidia-smi live result: ${JSON.stringify(result)}`);
    loop.quit();
});
GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 10, () => {
    loop.quit();
    return GLib.SOURCE_REMOVE;
});
loop.run();

assert(finished, 'live nvidia-smi query finished');
if (liveResult !== null) {
    assert(Number.isFinite(liveResult.celsius),
        'live GPU temperature is numeric');
    console.log(`GPU live: ${liveResult.name} ${liveResult.celsius} C`);
} else {
    console.log('note: no NVIDIA GPU result on this machine, hwmon path only');
}

console.log('PASS: all sensor tests passed');
