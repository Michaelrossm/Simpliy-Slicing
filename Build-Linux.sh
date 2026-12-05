#!/usr/bin/env bash
# Simpliy Slicing unter Linux bauen. Ergebnis: src-tauri/target/release/simpliy-slicing und Pakete unter src-tauri/target/release/bundle/ (deb, AppImage).
set -euo pipefail
cd "$(dirname "$0")"
command -v cargo >/dev/null || { echo "Rust/Cargo fehlt (https://rustup.rs)." >&2; exit 2; }
command -v npm >/dev/null || { echo "Node/npm fehlt." >&2; exit 2; }
pkg-config --exists webkit2gtk-4.1 gtk+-3.0 || {
  echo "Systempakete fehlen. Debian/Ubuntu: sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libxdo-dev flatpak" >&2
  echo "Fedora: sudo dnf install webkit2gtk4.1-devel gtk3-devel librsvg2-devel openssl-devel libxdo-devel   Arch: sudo pacman -S webkit2gtk-4.1 gtk3 librsvg openssl xdotool" >&2
  exit 2
}
[ -d node_modules/@tauri-apps/cli ] || npm install
if [ "${1:-}" = "--nur-programm" ]; then
  cargo build --release --manifest-path src-tauri/Cargo.toml
else
  npm run build
fi
echo "Fertig. Programm: src-tauri/target/release/simpliy-slicing"
