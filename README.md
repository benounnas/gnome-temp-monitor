# Core and GPU Temps

![Core and GPU Temps screenshot](screenshot.png)

GNOME Shell extension that displays live CPU and GPU temperatures in the top bar, with a popup menu showing history sparklines, percentage bars, and per-sensor readings.

- Targets GNOME Shell 45 through 50.
- Local only: no network access, no external assets, no telemetry.
- Uses built-in GNOME libraries and theme symbolic icons.

## Supported sensors

- **CPU:** reads `/sys/class/hwmon` directly (`k10temp`, `coretemp`, `zenpower`, `k8temp`, `via_cputemp`, `cpu_thermal`). No `lm-sensors` binary is required.
- **AMD and Intel GPU:** reads `/sys/class/hwmon` (`amdgpu`, `radeon`, `i915`, `xe`, `nouveau`, `nvidia`).
- **NVIDIA GPU (proprietary driver):** runs an asynchronous `nvidia-smi` query to read temperature, utilisation, VRAM usage, and power draw without blocking the shell.
- **NVMe:** lists composite and per-sensor NVMe temperatures in the popup menu when available.

## Features

- Top bar indicator with optional icons, CPU/GPU labels, degree unit, 0 or 1 decimal places, and GPU utilisation percentage.
- Popup menu with device hero numbers, thermal load bars, Cairo temperature history sparklines, GPU utilisation and VRAM percentage bars, and expandable sensor rows.
- Three colour modes: theme state colours (orange at warning, red at critical), monochrome, or custom hex colours.
- Configurable warning and critical thresholds, refresh interval (1 to 30 s), text size, bold values, and panel position (left, center, right).
- Live top-bar preview inside the GTK4 / libadwaita preferences window.

## Installation

### From GNOME Extensions (recommended)

Install from [GNOME Shell Extensions](https://extensions.gnome.org/extension/12574/core-and-gpu-temps/) or through the GNOME Extension Manager app.

### From source

```sh
git clone https://github.com/benounnas/gnome-temp-monitor.git
cd gnome-temp-monitor
./install.sh
```

On Wayland, log out and log back in after a first install so GNOME Shell loads the new extension directory, then enable it:

```sh
gnome-extensions enable core-gpu-temp@benounnas.dev
```

### Build the release bundle

To build the `.shell-extension.zip` archive for upload to `extensions.gnome.org` or import in Extension Manager:

```sh
./install.sh --zip
```

This runs `gnome-extensions pack` and writes `core-gpu-temp@benounnas.dev.shell-extension.zip`.

## Tests

Run the sensor and chart unit tests with GJS:

```sh
gjs -m tests/test-sensors.js
```

## License

GPL-3.0-or-later. See [LICENSE](LICENSE).
