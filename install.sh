#!/usr/bin/env bash
# Install the Core and GPU Temps GNOME Shell extension for the current user.
#
# Usage:
#   ./install.sh          install into ~/.local/share/gnome-shell/extensions and try to enable it
#   ./install.sh --zip    also build core-gpu-temp@benounnas.dev.shell-extension.zip for EGO upload
#
# After installing on Wayland, log out and back in (the running shell cannot
# pick up a brand new extension folder). On X11, restart the shell instead.
# No Chrome or browser extension is involved: this is a local GNOME Shell
# extension and it reads sensors locally.
set -euo pipefail

UUID="core-gpu-temp@benounnas.dev"
SRC_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
DEST="$HOME/.local/share/gnome-shell/extensions/$UUID"
FILES=(extension.js sensors.js charts.js prefs.js metadata.json stylesheet.css)

for tool in glib-compile-schemas python3; do
    if ! command -v "$tool" >/dev/null 2>&1; then
        echo "error: $tool not found" >&2
        exit 1
    fi
done

# Validate metadata and schema before touching the install destination.
python3 -m json.tool "$SRC_DIR/metadata.json" >/dev/null
glib-compile-schemas --dry-run "$SRC_DIR/schemas"

mkdir -p "$DEST/schemas"
for file in "${FILES[@]}"; do
    cp "$SRC_DIR/$file" "$DEST/$file"
done
cp "$SRC_DIR/schemas/org.gnome.shell.extensions.core-gpu-temp.gschema.xml" \
    "$DEST/schemas/"
glib-compile-schemas "$DEST/schemas"

echo "Installed to $DEST"

if command -v gnome-extensions >/dev/null 2>&1; then
    if gnome-extensions enable "$UUID" 2>/dev/null; then
        echo "Enabled. If the top bar label is not visible yet, log out and back in."
    else
        echo "Installed but not enabled yet (normal right after a first install on Wayland)."
        echo "Log out and back in, then run: gnome-extensions enable $UUID"
    fi
fi

if [ "${1:-}" = "--zip" ]; then
    if command -v gnome-extensions >/dev/null 2>&1; then
        (cd "$SRC_DIR" && gnome-extensions pack \
            --extra-source=sensors.js \
            --extra-source=charts.js \
            --schema=schemas/org.gnome.shell.extensions.core-gpu-temp.gschema.xml \
            --force \
            --out-dir="$SRC_DIR")
        echo "Built $SRC_DIR/$UUID.shell-extension.zip"
    else
        if ! command -v zip >/dev/null 2>&1; then
            echo "error: zip not found, cannot build the archive" >&2
            exit 1
        fi
        STAGE="$(mktemp -d "$SRC_DIR/.packXXXXXX")"
        trap 'rm -rf "$STAGE"' EXIT
        for file in "${FILES[@]}"; do
            cp "$SRC_DIR/$file" "$STAGE/$file"
        done
        mkdir -p "$STAGE/schemas"
        cp "$SRC_DIR/schemas/org.gnome.shell.extensions.core-gpu-temp.gschema.xml" \
            "$STAGE/schemas/"
        (cd "$STAGE" && zip -qr "$SRC_DIR/$UUID.shell-extension.zip" .)
        echo "Built $SRC_DIR/$UUID.shell-extension.zip"
    fi
fi

echo "Shell version supported: 45 to 50 (developed and tested on GNOME Shell 50.1)."
echo "Uninstall: gnome-extensions disable $UUID && rm -rf $DEST"
