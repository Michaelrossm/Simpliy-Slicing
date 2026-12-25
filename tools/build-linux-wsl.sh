#!/usr/bin/env bash
# Von tools/builder.ps1 in WSL ausgefuehrt. $1 = Projektordner unter /mnt/...
# Gebaut wird in einer Kopie im Linux-Dateisystem (schneller, und node_modules von Windows bleiben unberuehrt).
set -euo pipefail
project="$1"
work="$HOME/simpliy-builder"
export PATH="$HOME/.cargo/bin:$PATH"
export CARGO_TARGET_DIR="$work/target"
export APPIMAGE_EXTRACT_AND_RUN=1
command -v cargo >/dev/null || { echo "Rust fehlt in WSL (https://rustup.rs)."; exit 2; }
command -v npm >/dev/null || { echo "Node/npm fehlt in WSL."; exit 2; }

rm -rf "$work/src"
mkdir -p "$work/src" "$project/dist/linux"
echo "Quellen kopieren ..."
tar -C "$project" --exclude=./node_modules --exclude=./src-tauri/target --exclude=./.git --exclude=./dist \
  --exclude=./Testprotokolle --exclude=./Sicherungen --exclude=./videos -cf - . | tar -C "$work/src" -xf -
cd "$work/src"
npm ci --no-audit --no-fund
rm -rf "$work/target/release/bundle"
npm run build
find "$work/target/release/bundle" -type f \( -name '*.deb' -o -name '*.AppImage' \) -exec cp -f {} "$project/dist/linux/" \;
