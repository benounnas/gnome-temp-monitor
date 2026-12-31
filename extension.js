// Core and GPU Temps: CPU and GPU temperature in the GNOME top bar.
//
// Popup layout: one column, device sections separated by rules, hero
// numbers over flat history sparklines, one fact per row below. Top bar
// numbers are coloured by state; the popup also writes the state as a
// word.
//
// Targets GNOME Shell 45 through 50. CPU data comes from
// /sys/class/hwmon, NVIDIA GPU data from an asynchronous nvidia-smi
// query (see sensors.js). Everything drawn here uses built-in GNOME
// libraries and theme symbolic icons only.

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import St from 'gi://St';
import Clutter from 'gi://Clutter';
import Pango from 'gi://Pango';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import GObject from 'gi://GObject';

import {
    collectSnapshot,
    formatTemp,
    queryNvidiaSmi,
    readCpuModelName,
    tempLevel,
} from './sensors.js';
import {chartPoints, hexToRgba} from './charts.js';

const WARNING_HEX = '#e5a50f';
const CRITICAL_HEX = '#ff5f56';
const NORMAL_HEX = '#3584e4';
const UNKNOWN_HEX = '#8a8a8a';

// Flat history sparkline drawn with Cairo through St.DrawingArea.
const Sparkline = GObject.registerClass(class Sparkline extends St.DrawingArea {
    _init() {
        super._init({
            style_class: 'temp-sparkline',
            x_expand: true,
        });
        this._values = [];
        this._colorHex = NORMAL_HEX;
        this.connect('repaint', area => this._draw(area));
    }

    setValues(values, colorHex) {
        this._values = [...values];
        this._colorHex = colorHex;
        this.queue_repaint();
    }

    _draw(area) {
        const cr = area.get_context();
        try {
            const [width, height] = area.get_surface_size();
            const points = chartPoints(this._values, width, height, 4);
            if (points.length === 0)
                return;

            const [r, g, b] = hexToRgba(this._colorHex);

            // Subtle baseline track so the chart area is anchored.
            cr.setLineWidth(1);
            cr.setSourceRGBA(0.5, 0.5, 0.5, 0.22);
            cr.moveTo(0, height - 0.5);
            cr.lineTo(width, height - 0.5);
            cr.stroke();

            const drawPoints = points.length === 1 ?
                [{x: 0, y: points[0].y}, {x: width, y: points[0].y}] :
                points;

            cr.setLineWidth(1.75);
            cr.moveTo(drawPoints[0].x, drawPoints[0].y);
            for (const point of drawPoints.slice(1))
                cr.lineTo(point.x, point.y);

            // Flat translucent fill under the line, no gradient.
            cr.save();
            cr.lineTo(drawPoints[drawPoints.length - 1].x, height);
            cr.lineTo(drawPoints[0].x, height);
            cr.closePath();
            cr.setSourceRGBA(r, g, b, 0.16);
            cr.fill();
            cr.restore();

            cr.moveTo(drawPoints[0].x, drawPoints[0].y);
            for (const point of drawPoints.slice(1))
                cr.lineTo(point.x, point.y);
            cr.setSourceRGBA(r, g, b, 1);
            cr.stroke();

            const last = drawPoints[drawPoints.length - 1];
            cr.arc(last.x, last.y, 2.5, 0, Math.PI * 2);
            cr.fill();
        } finally {
            cr.$dispose();
        }
    }
});

// Flat horizontal progress bar drawn with Cairo through St.DrawingArea.
const ProgressBar = GObject.registerClass(class ProgressBar extends St.DrawingArea {
    _init() {
        super._init({
            style_class: 'temp-bar',
            x_expand: true,
        });
        this._fraction = 0;
        this._colorHex = NORMAL_HEX;
        this.connect('repaint', area => this._draw(area));
    }

    setFraction(fraction, colorHex) {
        this._fraction = Number.isFinite(fraction) ?
            Math.min(1, Math.max(0, fraction)) : 0;
        this._colorHex = colorHex;
        this.queue_repaint();
    }

    _draw(area) {
        const cr = area.get_context();
        try {
            const [width, height] = area.get_surface_size();
            if (!(width > 0) || !(height > 0))
                return;

            // Background track.
            cr.setSourceRGBA(0.5, 0.5, 0.5, 0.25);
            cr.rectangle(0, 0, width, height);
            cr.fill();

            // Active fill.
            const fillWidth = Math.round(width * this._fraction);
            if (fillWidth > 0) {
                cr.setSourceRGBA(...hexToRgba(this._colorHex, 1));
                cr.rectangle(0, 0, fillWidth, height);
                cr.fill();
            }
        } finally {
            cr.$dispose();
        }
    }
});

const Indicator = GObject.registerClass(class Indicator extends PanelMenu.Button {
    _init(extension) {
        super._init(0.0, 'Core and GPU Temps', false);

        this._extension = extension;
        this._settings = extension.getSettings();
        this._cancellable = new Gio.Cancellable();
        this._cpuModelName = readCpuModelName();
        this._alive = true;
        this._querying = false;
        this._timerId = 0;
        this._settingsId = 0;
        this._intervalId = 0;
        this._snapshot = null;
        this._nvidia = null;
        this._detailItems = [];
        this._cpuHistory = [];
        this._gpuHistory = [];

        this._cpuIcon = new St.Icon({
            icon_name: 'cpu-symbolic',
            fallback_icon_name: 'computer-symbolic',
            icon_size: 16,
            style_class: 'system-status-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._cpuText = new St.Label({
            text: 'CPU',
            style_class: 'temp-indicator-label temp-indicator-text',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._cpuLabel = new St.Label({
            text: '--',
            style_class: 'temp-indicator-label temp-value-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._separator = new St.Widget({
            style_class: 'temp-separator',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._gpuIcon = new St.Icon({
            icon_name: 'video-display-symbolic',
            fallback_icon_name: 'display-symbolic',
            icon_size: 16,
            style_class: 'system-status-icon',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._gpuText = new St.Label({
            text: 'GPU',
            style_class: 'temp-indicator-label temp-indicator-text',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._gpuLabel = new St.Label({
            text: '--',
            style_class: 'temp-indicator-label temp-value-label',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._gpuUtilLabel = new St.Label({
            text: '',
            style_class: 'temp-indicator-label temp-gpu-util-label',
            y_align: Clutter.ActorAlign.CENTER,
        });

        this._box = new St.BoxLayout({
            style_class: 'temp-indicator-box',
            y_align: Clutter.ActorAlign.CENTER,
        });
        for (const actor of [this._cpuIcon, this._cpuText, this._cpuLabel,
            this._separator, this._gpuIcon, this._gpuText, this._gpuLabel,
            this._gpuUtilLabel])
            this._box.add_child(actor);
        this.add_child(this._box);

        this._section = new PopupMenu.PopupMenuSection();
        this.menu.addMenuItem(this._section);

        const refreshItem = new PopupMenu.PopupMenuItem('Refresh now');
        const refreshIcon = new St.Icon({
            icon_name: 'view-refresh-symbolic',
            icon_size: 16,
            style_class: 'popup-menu-icon',
        });
        refreshItem.insert_child_at_index(refreshIcon, 0);
        refreshItem.connect('activate', () => this._refresh());
        this.menu.addMenuItem(refreshItem);

        const prefsItem = new PopupMenu.PopupMenuItem('Settings');
        const prefsIcon = new St.Icon({
            icon_name: 'preferences-system-symbolic',
            icon_size: 16,
            style_class: 'popup-menu-icon',
        });
        prefsItem.insert_child_at_index(prefsIcon, 0);
        prefsItem.connect('activate', () => this._extension.openPreferences());
        this.menu.addMenuItem(prefsItem);

        this.menu.connect('open-state-changed', (_menu, open) => {
            if (open)
                this._refresh();
        });

        this._settingsId = this._settings.connect('changed', () => {
            this._applySettings();
            this._refresh();
        });
        this._intervalId = this._settings.connect(
            'changed::refresh-interval', () => this._restartTimer());

        this._applySettings();
        this._restartTimer();
        this._refresh();
    }

    _restartTimer() {
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        const seconds = Math.max(1, this._settings.get_int('refresh-interval'));
        this._timerId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT, seconds, () => {
                this._refresh();
                return GLib.SOURCE_CONTINUE;
            });
    }

    _safeHex(value, fallback) {
        return /^#[0-9a-fA-F]{6}$/.test(value ?? '') ? value : fallback;
    }

    _level(celsius) {
        return tempLevel(celsius,
            this._settings.get_int('warning-threshold'),
            this._settings.get_int('critical-threshold'));
    }

    _levelWord(celsius) {
        const level = this._level(celsius);
        return level === 'unknown' ? 'no data' : level;
    }

    // Colour a value label by thermometer state, per the colour scheme
    // setting: theme classes, monochrome (no colour), or custom hex.
    _styleValueLabel(label, celsius) {
        label.remove_style_class_name('temp-warning');
        label.remove_style_class_name('temp-critical');
        label.style = '';

        const level = this._level(celsius);
        if (level !== 'warning' && level !== 'critical')
            return;

        const scheme = this._settings.get_int('color-scheme');
        if (scheme === 1)
            return;

        if (scheme === 2) {
            const hex = level === 'critical' ?
                this._safeHex(this._settings.get_string('critical-color'),
                    CRITICAL_HEX) :
                this._safeHex(this._settings.get_string('warning-color'),
                    WARNING_HEX);
            label.style = `color: ${hex};`;
        } else {
            label.add_style_class_name(
                level === 'critical' ? 'temp-critical' : 'temp-warning');
        }
    }

    _levelHex(celsius) {
        if (this._settings.get_int('color-scheme') === 1)
            return UNKNOWN_HEX;
        const level = this._level(celsius);
        if (level === 'critical')
            return this._settings.get_int('color-scheme') === 2 ?
                this._safeHex(this._settings.get_string('critical-color'),
                    CRITICAL_HEX) : CRITICAL_HEX;
        if (level === 'warning')
            return this._settings.get_int('color-scheme') === 2 ?
                this._safeHex(this._settings.get_string('warning-color'),
                    WARNING_HEX) : WARNING_HEX;
        return level === 'unknown' ? UNKNOWN_HEX : NORMAL_HEX;
    }

    _applySettings() {
        const settings = this._settings;
        const showCpu = settings.get_boolean('show-cpu');
        const showGpu = settings.get_boolean('show-gpu');
        const showLabels = settings.get_boolean('show-labels');

        this._cpuIcon.visible = showCpu && settings.get_boolean('show-cpu-icon');
        this._cpuText.visible = showCpu && showLabels;
        this._cpuLabel.visible = showCpu;
        this._gpuIcon.visible = showGpu && settings.get_boolean('show-gpu-icon');
        this._gpuText.visible = showGpu && showLabels;
        this._gpuLabel.visible = showGpu;
        this._gpuUtilLabel.visible = showGpu &&
            settings.get_boolean('show-gpu-util') &&
            (this._nvidia?.utilization ?? null) !== null;
        this._separator.visible = showCpu && showGpu;

        for (const cls of ['temp-text-large', 'temp-text-xlarge',
            'temp-bold-values'])
            this._box.remove_style_class_name(cls);
        if (settings.get_boolean('bold-values'))
            this._box.add_style_class_name('temp-bold-values');
        const textSize = settings.get_int('text-size');
        if (textSize === 1)
            this._box.add_style_class_name('temp-text-large');
        else if (textSize >= 2)
            this._box.add_style_class_name('temp-text-xlarge');
    }

    _gpuCelsius() {
        if (this._nvidia && this._nvidia.celsius !== null)
            return this._nvidia.celsius;
        return this._snapshot?.gpuPrimary?.celsius ?? null;
    }

    _pushHistory(list, value) {
        if (value === null || value === undefined || !Number.isFinite(value))
            return;
        list.push(value);
        const cap = Math.max(10, this._settings.get_int('graph-history'));
        while (list.length > cap)
            list.shift();
    }

    _refresh() {
        if (!this._alive)
            return;

        try {
            this._snapshot = collectSnapshot();
        } catch (e) {
            this._snapshot = null;
        }

        const cpuCelsius = this._snapshot?.cpuPrimary?.celsius ?? null;
        this._pushHistory(this._cpuHistory, cpuCelsius);
        this._pushHistory(this._gpuHistory, this._gpuCelsius());

        this._updateUi();

        if (this._querying)
            return;
        this._querying = true;
        queryNvidiaSmi(result => {
            this._querying = false;
            if (!this._alive)
                return;
            this._nvidia = result;
            this._updateUi();
        }, this._cancellable);
    }

    _updateUi() {
        const settings = this._settings;
        const useFahrenheit = settings.get_boolean('use-fahrenheit');
        const decimals = settings.get_int('decimal-places');
        const includeUnit = settings.get_boolean('show-unit');
        const cpuCelsius = this._snapshot?.cpuPrimary?.celsius ?? null;
        const gpuCelsius = this._gpuCelsius();

        this._cpuLabel.text =
            formatTemp(cpuCelsius, useFahrenheit, decimals, includeUnit);
        this._gpuLabel.text =
            formatTemp(gpuCelsius, useFahrenheit, decimals, includeUnit);
        this._gpuUtilLabel.text = this._nvidia?.utilization !== null &&
            this._nvidia?.utilization !== undefined ?
            `${Math.round(this._nvidia.utilization)}%` : '';
        this._styleValueLabel(this._cpuLabel, cpuCelsius);
        this._styleValueLabel(this._gpuLabel, gpuCelsius);
        this._applySettings();

        if (this.menu.isOpen)
            this._rebuildMenu(useFahrenheit, decimals);
    }

    _clearMenu() {
        for (const item of this._detailItems)
            item.destroy();
        this._detailItems = [];
    }

    _trackItem(item) {
        this._section.addMenuItem(item);
        this._detailItems.push(item);
        return item;
    }

    _addSeparator() {
        this._trackItem(new PopupMenu.PopupSeparatorMenuItem());
    }

    // One fact per row: name on the left, value right aligned.
    _addRow(leftText, rightText, celsius = null) {
        const item = new PopupMenu.PopupMenuItem('', {
            reactive: false,
            can_focus: false,
            style_class: 'temp-info-item',
        });
        if (item.label)
            item.label.visible = false;

        const row = new St.BoxLayout({x_expand: true});
        const left = new St.Label({
            text: leftText,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'temp-menu-key',
        });
        left.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        row.add_child(left);

        if (rightText !== null && rightText !== undefined) {
            const right = new St.Label({
                text: rightText,
                style_class: 'temp-menu-value',
                x_align: Clutter.ActorAlign.END,
                y_align: Clutter.ActorAlign.CENTER,
            });
            if (celsius !== null)
                this._styleValueLabel(right, celsius);
            row.add_child(right);
        }

        item.add_child(row);
        return this._trackItem(item);
    }

    // Device heading row: name and state word left, hero number right,
    // optional thermal percentage bar underneath.
    _addHeroRow(title, subtitle, valueText, celsius) {
        const item = new PopupMenu.PopupMenuItem('', {
            reactive: false,
            can_focus: false,
            style_class: 'temp-hero-item',
        });
        if (item.label)
            item.label.visible = false;

        const container = new St.BoxLayout({vertical: true, x_expand: true});

        const row = new St.BoxLayout({x_expand: true});
        const left = new St.BoxLayout({vertical: true, x_expand: true});
        const titleLabel = new St.Label({
            text: title,
            style_class: 'temp-menu-title',
        });
        titleLabel.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        left.add_child(titleLabel);
        if (subtitle) {
            const subLabel = new St.Label({
                text: subtitle,
                style_class: 'temp-menu-subtitle',
            });
            subLabel.opacity = 180;
            left.add_child(subLabel);
        }
        row.add_child(left);

        const value = new St.Label({
            text: valueText,
            style_class: 'temp-hero-value',
            y_align: Clutter.ActorAlign.CENTER,
        });
        this._styleValueLabel(value, celsius);
        row.add_child(value);
        container.add_child(row);

        const critical = Math.max(1, this._settings.get_int('critical-threshold'));
        if (celsius !== null && Number.isFinite(celsius)) {
            const bar = new ProgressBar();
            bar.setFraction(celsius / critical, this._levelHex(celsius));
            container.add_child(bar);
        }

        item.add_child(container);
        return this._trackItem(item);
    }

    _addSparkline(values, celsius) {
        if (!values || values.length === 0)
            return;
        const chart = new Sparkline();
        chart.setValues(values, this._levelHex(celsius));

        const item = new PopupMenu.PopupMenuItem('', {
            reactive: false,
            can_focus: false,
            style_class: 'temp-graph-item',
        });
        if (item.label)
            item.label.visible = false;
        item.add_child(chart);
        this._trackItem(item);
    }

    // Fact row with a horizontal percentage bar below the label and value.
    _addBarRow(leftText, rightText, fraction, colorHex = NORMAL_HEX) {
        const item = new PopupMenu.PopupMenuItem('', {
            reactive: false,
            can_focus: false,
            style_class: 'temp-info-item',
        });
        if (item.label)
            item.label.visible = false;

        const container = new St.BoxLayout({vertical: true, x_expand: true});

        const row = new St.BoxLayout({x_expand: true});
        const left = new St.Label({
            text: leftText,
            x_expand: true,
            y_align: Clutter.ActorAlign.CENTER,
            style_class: 'temp-menu-key',
        });
        left.clutter_text.set_ellipsize(Pango.EllipsizeMode.END);
        row.add_child(left);

        const right = new St.Label({
            text: rightText,
            style_class: 'temp-menu-value',
            x_align: Clutter.ActorAlign.END,
            y_align: Clutter.ActorAlign.CENTER,
        });
        row.add_child(right);
        container.add_child(row);

        const bar = new ProgressBar();
        const barColor = this._settings.get_int('color-scheme') === 1 ?
            UNKNOWN_HEX : colorHex;
        bar.setFraction(fraction, barColor);
        container.add_child(bar);

        item.add_child(container);
        this._trackItem(item);
    }

    _rebuildMenu(useFahrenheit, decimals) {
        this._clearMenu();

        const fmt = celsius => formatTemp(celsius, useFahrenheit, decimals, true);

        if (!this._snapshot) {
            this._addRow('Temperature sensors', 'none found');
            return;
        }

        const settings = this._settings;
        const showDetails = settings.get_boolean('show-details');
        const showGraphs = settings.get_boolean('show-graphs');

        // CPU section.
        const cpuPrimary = this._snapshot.cpuPrimary;
        if (cpuPrimary) {
            this._addHeroRow(
                this._cpuModelName,
                `${cpuPrimary.label}, ${this._levelWord(cpuPrimary.celsius)}`,
                fmt(cpuPrimary.celsius),
                cpuPrimary.celsius);
            if (showGraphs)
                this._addSparkline(this._cpuHistory, cpuPrimary.celsius);
            if (showDetails) {
                for (const temp of this._snapshot.cpuTemps) {
                    if (temp === cpuPrimary)
                        continue;
                    this._addRow(`${temp.chip} ${temp.label}`,
                        fmt(temp.celsius), temp.celsius);
                }
            }
        } else {
            this._addRow('CPU temperature', '--');
            this._addRow('k10temp or coretemp driver not loaded', null);
        }

        this._addSeparator();

        // GPU section.
        if (this._nvidia && this._nvidia.celsius !== null) {
            const nvidia = this._nvidia;
            this._addHeroRow(
                nvidia.name,
                `GPU temperature, ${this._levelWord(nvidia.celsius)}`,
                fmt(nvidia.celsius),
                nvidia.celsius);
            if (showGraphs)
                this._addSparkline(this._gpuHistory, nvidia.celsius);
            if (showDetails) {
                if (nvidia.utilization !== null) {
                    const utilPct = Math.round(nvidia.utilization);
                    const utilColor = utilPct >= 90 ? CRITICAL_HEX :
                        utilPct >= 75 ? WARNING_HEX : NORMAL_HEX;
                    this._addBarRow(
                        'GPU utilisation',
                        `${utilPct}%`,
                        nvidia.utilization / 100,
                        utilColor);
                }
                if (nvidia.memoryUsedMiB !== null &&
                    nvidia.memoryTotalMiB !== null &&
                    nvidia.memoryTotalMiB > 0) {
                    const memFrac = nvidia.memoryUsedMiB / nvidia.memoryTotalMiB;
                    const memPct = Math.round(memFrac * 100);
                    const memColor = memPct >= 90 ? CRITICAL_HEX :
                        memPct >= 75 ? WARNING_HEX : NORMAL_HEX;
                    this._addBarRow(
                        'GPU memory',
                        `${Math.round(nvidia.memoryUsedMiB)} / ` +
                        `${Math.round(nvidia.memoryTotalMiB)} MiB (${memPct}%)`,
                        memFrac,
                        memColor);
                }
                if (nvidia.powerW !== null)
                    this._addRow('GPU power', `${nvidia.powerW.toFixed(1)} W`);
                for (const temp of this._snapshot.gpuTemps)
                    this._addRow(`${temp.chip} ${temp.label}`,
                        fmt(temp.celsius), temp.celsius);
            }
        } else if (this._snapshot.gpuPrimary) {
            const gpuPrimary = this._snapshot.gpuPrimary;
            this._addHeroRow(
                'GPU',
                `${gpuPrimary.chip} ${gpuPrimary.label}, ` +
                    `${this._levelWord(gpuPrimary.celsius)}`,
                fmt(gpuPrimary.celsius),
                gpuPrimary.celsius);
            if (showGraphs)
                this._addSparkline(this._gpuHistory, gpuPrimary.celsius);
            if (showDetails) {
                for (const temp of this._snapshot.gpuTemps) {
                    if (temp === gpuPrimary)
                        continue;
                    this._addRow(`${temp.chip} ${temp.label}`,
                        fmt(temp.celsius), temp.celsius);
                }
            }
        } else {
            this._addRow('GPU temperature', '--');
            this._addRow('nvidia-smi gave no data', null);
        }

        // NVMe is a bonus section when present.
        const nvmePrimary = this._snapshot.nvmePrimary;
        if (nvmePrimary) {
            this._addSeparator();
            this._addRow(`NVMe ${nvmePrimary.label}`,
                fmt(nvmePrimary.celsius), nvmePrimary.celsius);
            if (showDetails) {
                for (const temp of this._snapshot.nvmeTemps) {
                    if (temp === nvmePrimary)
                        continue;
                    this._addRow(`NVMe ${temp.label}`,
                        fmt(temp.celsius), temp.celsius);
                }
            }
        }
    }

    destroy() {
        this._alive = false;
        if (this._cancellable) {
            this._cancellable.cancel();
            this._cancellable = null;
        }
        if (this._timerId) {
            GLib.source_remove(this._timerId);
            this._timerId = 0;
        }
        if (this._settingsId) {
            this._settings.disconnect(this._settingsId);
            this._settingsId = 0;
        }
        if (this._intervalId) {
            this._settings.disconnect(this._intervalId);
            this._intervalId = 0;
        }
        this._clearMenu();
        this._settings = null;
        this._extension = null;
        super.destroy();
    }
});

export default class CoreGpuTempExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._indicator = null;
        this._positionId = this._settings.connect(
            'changed::panel-position', () => {
                this._removeIndicator();
                this._placeIndicator();
            });
        this._placeIndicator();
    }

    _placeIndicator() {
        if (this._indicator)
            return;
        const position = this._settings.get_int('panel-position');
        const box = position === 1 ? 'center' :
            position === 2 ? 'left' : 'right';
        this._indicator = new Indicator(this);
        Main.panel.addToStatusArea(this.uuid, this._indicator, 0, box);
    }

    _removeIndicator() {
        this._indicator?.destroy();
        this._indicator = null;
    }

    disable() {
        if (this._positionId) {
            this._settings.disconnect(this._positionId);
            this._positionId = 0;
        }
        this._removeIndicator();
        this._settings = null;
    }
}
