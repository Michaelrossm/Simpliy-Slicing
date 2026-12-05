#!/usr/bin/env bash
# Simpliy Slicing unter Linux starten (gebautes Programm, sonst Entwicklungsbetrieb).
cd "$(dirname "$0")"
if [ -x src-tauri/target/release/simpliy-slicing ]; then exec src-tauri/target/release/simpliy-slicing "$@"; fi
exec npm run dev
