// Preferences for Core and GPU Temps.
//
// Targets GNOME Shell 45 through 50 using GTK4 and libadwaita widgets
// and theme icons. No external assets and no network access.

import Adw from 'gi://Adw';
import Gtk from 'gi://Gtk';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

import {formatTemp} from './sensors.js';

function makeSwitchRow(title, subtitle, settings, key) {
    const row = new Adw.SwitchRow({title, subtitle});
    settings.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
    return row;
}

function makeSpinRow(title, subtitle, settings, key, lower, upper) {
    const adjustment = new Gtk.Adjustment({
        lower,
        upper,
        step_increment: 1,
        page_increment: 5,
    });
    const row = new Adw.SpinRow({title, subtitle, adjustment});
    row.value = settings.get_int(key);
    row.connect('notify::value', () => {
        settings.set_int(key, Math.round(row.value));
    });
    return row;
}

function makeComboRow(title, subtitle, options, settings, key) {
    const row = new Adw.ComboRow({title, subtitle});
    const model = new Gtk.StringList();
    for (const option of options)
        model.append(option);
    row.model = model;
    row.selected = settings.get_int(key);
    row.connect('notify::selected', () => {
        settings.set_int(key, row.selected);
    });
    return row;
}

function rgbaToHex(rgba) {
    const channel = value =>
        Math.round(Math.min(1, Math.max(0, value)) * 255)
            .toString(16).padStart(2, '0');
    return `#${channel(rgba.red)}${channel(rgba.green)}${channel(rgba.blue)}`;
}

function makeColorRow(title, subtitle, settings, key) {
    const row = new Adw.ActionRow({title, subtitle});
    const rgba = new Gdk.RGBA();
    rgba.parse(settings.get_string(key));
    const dialog = new Gtk.ColorDialog({
        with_alpha: false,
        title,
    });
    const button = new Gtk.ColorDialogButton({
        dialog,
        rgba,
        valign: Gtk.Align.CENTER,
    });
    button.connect('notify::rgba', () => {
        settings.set_string(key, rgbaToHex(button.rgba));
    });
    row.add_suffix(button);
    row.activatable_widget = button;
    return row;
}

export default class CoreGpuTempPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        window._settings = settings;
        window.set_default_size(620, 760);

        const page = new Adw.PreferencesPage({
            title: 'Temperatures',
            icon_name: 'utilities-system-monitor-symbolic',
        });

        // Live preview follows every setting below.
        const previewRow = new Adw.ActionRow({
            title: 'CPU --',
            subtitle: 'Top bar preview with example values',
        });

        const colorRows = [];

        const updatePreview = () => {
            const useFahrenheit = settings.get_boolean('use-fahrenheit');
            const decimals = settings.get_int('decimal-places');
            const includeUnit = settings.get_boolean('show-unit');
            const parts = [];
            if (settings.get_boolean('show-cpu'))
                parts.push(`CPU ${formatTemp(72.4, useFahrenheit, decimals, includeUnit)}`);
            if (settings.get_boolean('show-gpu')) {
                let gpu = `GPU ${formatTemp(47.6, useFahrenheit, decimals, includeUnit)}`;
                if (settings.get_boolean('show-gpu-util'))
                    gpu += ' 54%';
                parts.push(gpu);
            }
            previewRow.title = parts.length > 0 ? parts.join('   ') :
                'Nothing enabled, turn on CPU or GPU above';
        };

        const updateColorSensitivity = () => {
            const sensitive = settings.get_int('color-scheme') === 2;
            for (const row of colorRows)
                row.sensitive = sensitive;
        };

        const changedId = settings.connect('changed', () => {
            updatePreview();
            updateColorSensitivity();
        });
        window.connect('close-request', () => {
            settings.disconnect(changedId);
            window._settings = null;
            return false;
        });

        const displayGroup = new Adw.PreferencesGroup({
            title: 'Top bar',
            description: 'What is shown in the top bar and how often it updates',
        });
        displayGroup.add(previewRow);
        displayGroup.add(makeSwitchRow(
            'Show CPU temperature', 'CPU package temperature from hwmon',
            settings, 'show-cpu'));
        displayGroup.add(makeSwitchRow(
            'Show GPU temperature', 'GPU temperature from nvidia-smi or hwmon',
            settings, 'show-gpu'));
        displayGroup.add(makeSwitchRow(
            'Show CPU icon', 'A cpu-symbolic icon before the CPU temperature',
            settings, 'show-cpu-icon'));
        displayGroup.add(makeSwitchRow(
            'Show GPU icon', 'A video-display-symbolic icon before the GPU temperature',
            settings, 'show-gpu-icon'));
        displayGroup.add(makeSwitchRow(
            'Show CPU and GPU labels', 'The CPU and GPU words before the temperatures',
            settings, 'show-labels'));
        displayGroup.add(makeSwitchRow(
            'Show the unit', 'The degree unit after top bar temperatures',
            settings, 'show-unit'));
        displayGroup.add(makeSpinRow(
            'Decimal places', 'Decimal places for temperatures (0 or 1)',
            settings, 'decimal-places', 0, 1));
        displayGroup.add(makeSwitchRow(
            'Show GPU utilisation', 'GPU utilisation percentage after the GPU temperature',
            settings, 'show-gpu-util'));
        displayGroup.add(makeSpinRow(
            'Refresh interval', 'Seconds between temperature updates',
            settings, 'refresh-interval', 1, 30));

        const unitRow = new Adw.ComboRow({
            title: 'Temperature unit',
            subtitle: 'Unit used in the top bar and the menu',
        });
        const units = new Gtk.StringList();
        units.append('Celsius (°C)');
        units.append('Fahrenheit (°F)');
        unitRow.model = units;
        unitRow.selected = settings.get_boolean('use-fahrenheit') ? 1 : 0;
        unitRow.connect('notify::selected', () => {
            settings.set_boolean('use-fahrenheit', unitRow.selected === 1);
        });
        displayGroup.add(unitRow);
        page.add(displayGroup);

        const appearanceGroup = new Adw.PreferencesGroup({
            title: 'Appearance',
            description: 'Colours, weight, size and panel position',
        });
        appearanceGroup.add(makeComboRow(
            'Colour scheme',
            'Theme state colours turn orange then red, custom colours use the two pickers below',
            ['Theme state colours', 'Monochrome', 'Custom colours'],
            settings, 'color-scheme'));
        const warningColorRow = makeColorRow(
            'Warning colour', 'Used from the warning threshold up',
            settings, 'warning-color');
        const criticalColorRow = makeColorRow(
            'Critical colour', 'Used from the critical threshold up',
            settings, 'critical-color');
        colorRows.push(warningColorRow, criticalColorRow);
        appearanceGroup.add(warningColorRow);
        appearanceGroup.add(criticalColorRow);
        appearanceGroup.add(makeSwitchRow(
            'Bold values', 'Show temperature values in bold',
            settings, 'bold-values'));
        appearanceGroup.add(makeComboRow(
            'Text size', 'Top bar text size relative to the panel default',
            ['Default', 'Large', 'Extra large'],
            settings, 'text-size'));
        appearanceGroup.add(makeComboRow(
            'Panel position', 'Where the indicator sits in the top bar',
            ['Right', 'Center', 'Left'],
            settings, 'panel-position'));
        page.add(appearanceGroup);

        const menuGroup = new Adw.PreferencesGroup({
            title: 'Popup menu',
            description: 'History graphs and sensor detail rows',
        });
        menuGroup.add(makeSwitchRow(
            'Show graphs', 'Temperature history sparklines under the CPU and GPU',
            settings, 'show-graphs'));
        menuGroup.add(makeSpinRow(
            'Graph history', 'Recent samples kept in the menu graphs',
            settings, 'graph-history', 10, 120));
        menuGroup.add(makeSwitchRow(
            'Show sensor details', 'Every core sensor, GPU load row and NVMe sensor',
            settings, 'show-details'));
        page.add(menuGroup);

        const alertGroup = new Adw.PreferencesGroup({
            title: 'Colour thresholds',
            description: 'Temperatures turn orange at the warning threshold and red at the critical threshold. Thresholds are stored in degrees Celsius.',
        });
        alertGroup.add(makeSpinRow(
            'Warning threshold', 'Degrees Celsius',
            settings, 'warning-threshold', 30, 120));
        alertGroup.add(makeSpinRow(
            'Critical threshold', 'Degrees Celsius',
            settings, 'critical-threshold', 40, 150));
        page.add(alertGroup);

        const aboutGroup = new Adw.PreferencesGroup({title: 'About'});
        const aboutRow = new Adw.ActionRow({
            title: 'About Core and GPU Temps',
            subtitle: 'Version 2.0.0, GPL-3.0-or-later',
            activatable: true,
        });
        aboutRow.connect('activate', () => {
            const about = new Adw.AboutWindow({
                application_name: 'Core and GPU Temps',
                application_icon: 'utilities-system-monitor-symbolic',
                version: '2.0.0',
                license_type: Gtk.License.GPL_3_0,
                developers: ['Oussama Benounnas'],
                website: 'https://github.com/benounnas/gnome-temp-monitor',
                issue_url: 'https://github.com/benounnas/gnome-temp-monitor/issues',
                comments: 'CPU and GPU temperature in the top bar, ' +
                    'read from hwmon sensors and nvidia-smi. Local only, ' +
                    'no network access and no external assets.',
            });
            about.set_transient_for(window);
            about.present();
        });
        aboutGroup.add(aboutRow);
        page.add(aboutGroup);

        updatePreview();
        updateColorSensitivity();
        window.add(page);
    }
}
