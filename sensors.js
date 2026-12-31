// Sensor discovery and parsing for the Core and GPU Temps extension.
//
// CPU, AMD GPU, Intel GPU and NVMe temperatures are read directly from
// /sys/class/hwmon (no lm-sensors binary required). NVIDIA GPUs on the
// proprietary driver expose no hwmon temperature, so they are read with
// an asynchronous nvidia-smi subprocess instead of blocking the shell.

import Gio from 'gi://Gio';
import GLib from 'gi://GLib';

const HWMON_ROOT = '/sys/class/hwmon';

// Chip names as reported in /sys/class/hwmon/hwmonN/name.
const CPU_CHIPS = new Set([
    'k10temp',      // AMD Zen
    'coretemp',     // Intel
    'zenpower',     // AMD Zen alternative driver
    'k8temp',       // older AMD
    'via_cputemp',  // older VIA
    'cpu_thermal',  // Raspberry Pi and similar ARM boards
]);

const GPU_CHIPS = new Set([
    'amdgpu',       // AMD Radeon
    'radeon',       // older AMD Radeon
    'i915',         // Intel integrated
    'xe',           // Intel newer integrated and discrete
    'nvidia',       // some NVIDIA setups expose hwmon
    'nouveau',      // open source NVIDIA driver
]);

function readText(path) {
    try {
        const [ok, contents] = Gio.File.new_for_path(path).load_contents(null);
        if (!ok)
            return null;
        return new TextDecoder().decode(contents).trim();
    } catch (e) {
        return null;
    }
}

function readNumber(path) {
    const text = readText(path);
    if (text === null || text === '')
        return null;
    const value = Number.parseFloat(text);
    return Number.isFinite(value) ? value : null;
}

function listNames(path) {
    try {
        const iter = Gio.File.new_for_path(path).enumerate_children(
            'standard::name', Gio.FileQueryInfoFlags.NONE, null);
        const names = [];
        let info;
        while ((info = iter.next_file(null)) !== null)
            names.push(info.get_name());
        iter.close(null);
        return names;
    } catch (e) {
        return [];
    }
}

// Read every hwmon device that exposes at least one temperature input.
// hwmon inputs are reported in millidegrees Celsius.
export function readHwmonDevices(root = HWMON_ROOT) {
    const devices = [];
    const entries = listNames(root)
        .filter(name => /^hwmon\d+$/.test(name))
        .sort((a, b) => Number.parseInt(a.slice(5), 10) -
            Number.parseInt(b.slice(5), 10));

    for (const entry of entries) {
        const dir = `${root}/${entry}`;
        const chip = readText(`${dir}/name`);
        if (!chip)
            continue;

        const temps = [];
        const files = listNames(dir)
            .filter(name => /^temp\d+_input$/.test(name))
            .sort();

        for (const file of files) {
            const match = file.match(/^temp(\d+)_input$/);
            const index = match[1];
            const raw = readNumber(`${dir}/${file}`);
            if (raw === null)
                continue;

            const celsius = raw / 1000;
            // Reject implausible values from half-initialised drivers.
            if (celsius < -50 || celsius > 250)
                continue;

            const label = readText(`${dir}/temp${index}_label`) ?? `Temp ${index}`;
            const critRaw = readNumber(`${dir}/temp${index}_crit`);
            const crit = critRaw === null ? null : critRaw / 1000;

            temps.push({index, label, celsius, crit});
        }

        if (temps.length > 0)
            devices.push({chip, path: dir, temps});
    }

    return devices;
}

export function classifyDevices(devices) {
    const cpuTemps = [];
    const gpuTemps = [];
    const nvmeTemps = [];

    for (const device of devices) {
        const entries = device.temps.map(temp => ({chip: device.chip, ...temp}));
        if (CPU_CHIPS.has(device.chip))
            cpuTemps.push(...entries);
        else if (GPU_CHIPS.has(device.chip))
            gpuTemps.push(...entries);
        else if (device.chip === 'nvme')
            nvmeTemps.push(...entries);
    }

    return {cpuTemps, gpuTemps, nvmeTemps};
}

// The single number shown in the top bar for the CPU.
// k10temp Tctl and coretemp Package are the package temperatures.
export function primaryCpuTemp(cpuTemps) {
    if (!cpuTemps || cpuTemps.length === 0)
        return null;

    const preferred = ['tctl', 'tdie', 'package'];
    for (const needle of preferred) {
        const found = cpuTemps.find(temp =>
            temp.label.toLowerCase().includes(needle));
        if (found)
            return found;
    }

    return cpuTemps[0];
}

// The single number shown in the top bar for the GPU.
export function primaryGpuTemp(gpuTemps) {
    if (!gpuTemps || gpuTemps.length === 0)
        return null;

    const preferred = ['edge', 'gpu core', 'core', 'gpu'];
    for (const needle of preferred) {
        const found = gpuTemps.find(temp =>
            temp.label.toLowerCase().includes(needle));
        if (found)
            return found;
    }

    return gpuTemps[0];
}

export function collectSnapshot(root = HWMON_ROOT) {
    const devices = readHwmonDevices(root);
    const {cpuTemps, gpuTemps, nvmeTemps} = classifyDevices(devices);

    return {
        devices,
        cpuTemps,
        gpuTemps,
        nvmeTemps,
        cpuPrimary: primaryCpuTemp(cpuTemps),
        gpuPrimary: primaryGpuTemp(gpuTemps),
        nvmePrimary: nvmeTemps.find(temp => /composite/i.test(temp.label)) ??
            nvmeTemps[0] ?? null,
    };
}

// Parse one line of:
// nvidia-smi --query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw --format=csv,noheader,nounits
export function parseNvidiaSmi(text) {
    if (!text)
        return null;

    const line = text.split('\n').map(part => part.trim()).find(Boolean);
    if (!line)
        return null;

    const parts = line.split(',').map(part => part.trim());
    if (parts.length < 2)
        return null;

    const num = value => {
        const parsed = Number.parseFloat(value);
        return Number.isFinite(parsed) ? parsed : null;
    };

    return {
        name: parts[0],
        celsius: num(parts[1]),
        utilization: num(parts[2]),
        memoryUsedMiB: num(parts[3]),
        memoryTotalMiB: num(parts[4]),
        powerW: num(parts[5]),
    };
}

// Async query so the shell main loop is never blocked waiting on nvidia-smi.
// The callback receives the parsed object, or null when unavailable.
export function queryNvidiaSmi(callback, cancellable = null) {
    if (!GLib.find_program_in_path('nvidia-smi')) {
        callback(null);
        return;
    }

    let proc;
    try {
        proc = Gio.Subprocess.new([
            'nvidia-smi',
            '--query-gpu=name,temperature.gpu,utilization.gpu,memory.used,memory.total,power.draw',
            '--format=csv,noheader,nounits',
        ], Gio.SubprocessFlags.STDOUT_PIPE | Gio.SubprocessFlags.STDERR_PIPE);
    } catch (e) {
        callback(null);
        return;
    }

    let cancelId = 0;
    if (cancellable)
        cancelId = cancellable.connect(() => proc.force_exit());

    proc.communicate_utf8_async(null, cancellable, (source, result) => {
        if (cancellable && cancelId)
            cancellable.disconnect(cancelId);
        try {
            const [, stdout] = source.communicate_utf8_finish(result);
            callback(parseNvidiaSmi(stdout ?? ''));
        } catch (e) {
            callback(null);
        }
    });
}

// Human readable CPU model from /proc/cpuinfo, used as the popup title.
// Falls back to a plain CPU label when cpuinfo has no model name (ARM).
export function readCpuModelName() {
    let name = null;
    try {
        const [ok, contents] =
            Gio.File.new_for_path('/proc/cpuinfo').load_contents(null);
        if (ok) {
            // Prefer the human readable "model name" line. AMD cpuinfo also
            // has a numeric "model" code line first, which must not win.
            let hardware = null;
            for (const line of new TextDecoder().decode(contents).split('\n')) {
                const colon = line.indexOf(':');
                if (colon < 0)
                    continue;
                const key = line.slice(0, colon).trim().toLowerCase();
                const value = line.slice(colon + 1).trim();
                if (key === 'model name' && value.length > 0) {
                    name = value;
                    break;
                } else if (key === 'model' && !/^[0-9]+$/.test(value) &&
                    value.length > 3) {
                    name = name ?? value;
                } else if (key === 'hardware' && value.length > 0) {
                    hardware = hardware ?? value;
                }
            }
            name = name ?? hardware;
        }
    } catch (e) {
        name = null;
    }

    return name && name.length > 0 ? name : 'CPU';
}

export function formatTemp(celsius, useFahrenheit = false, decimals = 0,
    includeUnit = true) {
    if (celsius === null || celsius === undefined || !Number.isFinite(celsius))
        return '--';
    const value = useFahrenheit ? celsius * 9 / 5 + 32 : celsius;
    const places = Number.isFinite(decimals) ?
        Math.min(2, Math.max(0, Math.round(decimals))) : 0;
    const number = value.toFixed(places);
    return includeUnit ? `${number}°${useFahrenheit ? 'F' : 'C'}` : number;
}

export function tempLevel(celsius, warningThreshold, criticalThreshold) {
    if (celsius === null || celsius === undefined || !Number.isFinite(celsius))
        return 'unknown';
    if (celsius >= criticalThreshold)
        return 'critical';
    if (celsius >= warningThreshold)
        return 'warning';
    return 'normal';
}
