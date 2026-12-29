# Simpliy Slicing unter Linux

Geprüft am 2026-11-29 auf Ubuntu 24.04 (WSL2, Xvfb), mit der offiziellen PrusaSlicer-Flatpak-Version als Engine: Übersetzen, DEB- und AppImage-Paket
(Installation und Start), Flatpak-Installation per Klick in der Oberfläche, Dateidialoge (GTK), Modell importieren, Slicen, G-Code-Vorschau,
G-Code speichern (7,9 MB, Kopf „PrusaSlicer 3.0.0-alpha15“), Netzwerk-Upload zu einem PrusaLink-Ersatzserver (echte TCP-Verbindung, Test `real_tcp_prusalink_test_and_upload`).
Nicht oder nur eingeschränkt geprüft: **Wayland** nur mit einem Weston ohne Bildschirm und Eingabegeräte (das Programm läuft nativ unter Wayland ohne Absturz, die Darstellung ist
nicht gesehen); echte Drucker (Netzwerk und USB-Seriell); echter Desktop mit Fenstermanager; andere Distributionen; Flatpak-System-Installation (getestet wurde die Benutzer-Installation).

## Prusa-Engine: offizielles Flatpak (Flathub-Beta)
PrusaSlicer 3.0 gibt es für Linux nur als Flatpak im Flathub-Beta-Zweig (`com.prusa3d.PrusaSlicer//beta`, Stand 2026-12-29: 3.0.0-beta1; damit ist nur das Slicen geprüft, die Oberflächenprüfung oben lief mit alpha15).
Simpliy startet es als eigenen, unveränderten Prozess:
- **Erkennung:** Ist das Flatpak installiert, legt Simpliy beim Start `~/.local/share/SimpliySlicing/engines/<Version>/prusa-slicer` an (ein Startskript:
  `flatpak run --branch=beta --filesystem=<Simpliy-Datenordner> com.prusa3d.PrusaSlicer "$@"`) und trägt es als Engine ein.
- **Installation:** Engine-Seite → „Versionen von GitHub laden“ → Zeile „Flatpak“ → Installieren. Simpliy richtet die Quellen `flathub` (Laufzeit org.gnome.Platform)
  und `flathub-beta` für den Benutzer ein und installiert die App (ca. 160 MB + Laufzeit). Von Hand: 
  `flatpak remote-add --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo`,
  `flatpak remote-add --user flathub-beta https://flathub.org/beta-repo/flathub-beta.flatpakrepo`,
  `flatpak install --user flathub-beta com.prusa3d.PrusaSlicer//beta`.
- **Versionsprüfung:** wie bei jeder Engine über `--version` (Flatpak-Metadaten nennen nur „3.0.0“, die Engine meldet die genaue Version).
- **Dateizugriff:** Die Sandbox sieht den Home-Ordner (Flatpak-Vorgabe der App) und zusätzlich Simpliys Datenordner. Arbeitsdateien liegen deshalb unter
  `~/.local/share/SimpliySlicing/tmp` statt in `/tmp` (das die Sandbox nicht sieht).
- **Wayland:** Die Flatpak-Engine nutzt X11 (`sockets=x11`). Unter einer reinen Wayland-Sitzung braucht sie XWayland (auf GNOME und KDE vorhanden).
- **Anzeige nötig:** PrusaSlicer startet auch für `--version` eine GUI-Bibliothek; ohne `DISPLAY` (X11/XWayland) meldet es einen Fehler. Auf Desktops ist das gegeben.
- Eigene oder anderweitig beschaffte Engines gehen weiterhin: Pfad eintragen oder `SIMPLIY_ENGINE=/pfad/prusa-slicer`; auch `.AppImage` (läuft mit `APPIMAGE_EXTRACT_AND_RUN=1`).

## Pakete
`./Build-Linux.sh` erzeugt `Simpliy Slicing_<Version>_amd64.deb` (8 MB, Abhängigkeiten libwebkit2gtk-4.1-0 und libgtk-3-0, empfiehlt flatpak) und `.AppImage` (83 MB, enthält WebKitGTK) unter
`src-tauri/target/release/bundle/`. AppImage ohne FUSE: `APPIMAGE_EXTRACT_AND_RUN=1`. Gebaut mit `APPIMAGE_EXTRACT_AND_RUN=1 NO_STRIP=true` (linuxdeploy wird beim ersten Mal von GitHub geladen).

## Drucker
- **Netzwerk (PrusaLink, OctoPrint, Moonraker, Duet):** plattformneutral (eigener HTTP-Client).
- **USB/Seriell:** Linux braucht Zugriff auf `/dev/ttyUSB*`/`/dev/ttyACM*`: `sudo usermod -aG dialout $USER`, danach neu anmelden (Arch: Gruppe `uucp`). Simpliy nennt das in der Fehlermeldung.

## Bauen
Debian/Ubuntu: `sudo apt install build-essential pkg-config libwebkit2gtk-4.1-dev libgtk-3-dev librsvg2-dev libssl-dev libxdo-dev flatpak`, dazu Rust (rustup) und Node/npm.
`./Build-Linux.sh` (Pakete deb/AppImage) oder `./Build-Linux.sh --nur-programm`; Starten mit `./Starten-Linux.sh`.
Dateidialoge laufen über GTK3 (ohne xdg-desktop-portal). Das Fenstersymbol `src-tauri/icons/icon.png` muss RGBA sein (Linux-Anforderung).

## Daten
Arbeitsbereich und Engines: `$XDG_DATA_HOME/SimpliySlicing` (Standard `~/.local/share/SimpliySlicing`).

## Tests
`cargo test --lib` läuft unter Linux (173 Tests, inkl. Instanzsperre per Dateisperre). Slicing-Test mit der Flatpak-Engine:
`xvfb-run -a dbus-run-session -- cargo test --lib flatpak_real_engine_slices -- --ignored --nocapture`.

## Nicht übertragen
- Das Videosystem (`tools/video`) nutzt WebView2 und läuft nur unter Windows. macOS ist nicht Ziel.
