# Simpliy Slicing 0.3.1-beta.1

Beta for Windows x64 and Linux x64. New tools for processes and models, better supports and more precise surface detection. The PrusaSlicer engine stays unmodified. License: AGPL-3.0-or-later.

**Note:** This beta has not been validated by test prints either. Check printer, material and process settings and the generated G-code before every print.

## New since 0.0.2-alpha.1

### Processes
- One color per process in the 3D view, assign by clicking.
- Compare processes and copy single values across.
- Base process and variants; a variant for a single part (right-click).

### Models and view
- Multiple copies, split into parts, simplify mesh.
- Automatic layer height based on the shape.
- Material cost in the preview.
- Faster 3D view using less graphics memory, new detail shading.

### Supports
- On tall parts branches merge lower down, trunks get thicker towards the bottom.
- Fans with a single branching point and a straight trunk.
- New: "Free bridges up to" and sturdy or gentle tips.
- Pillars standing on the part stay vertical.
- More precise detection of holes, chamfers and curved surfaces.
- Fixed: in manual mode, changing a setting regenerated the automatic supports.
- Fixed: gusset supports could block the G-code because of merged paths.

### Other
- Checks for updates at startup. Beta and alpha versions only if you tick the box or already run one.
- Slightly faster slicing.
- The setup assistant waits until the engine data has loaded.
- The fixed memory limit is gone; the engine may use the computer's RAM.
- Fixed: an incompletely copied profile bundle made the engine crash on every slice.
- Fixed: a nozzle offset on automatic line width produced far too wide lines.
- Internal restructuring for maintainability.

## Testing of this build (Windows, engine 3.0.0-beta1)
- JavaScript: 471 tests passed. Rust: 337 passed, 45 ignored.
- Linux (Ubuntu 24.04, WSL2): Rust 336 passed, slicing with the Flatpak engine and program start checked.
- Full regression: 82 suites passed, 0 failed.
- Automated tests do not replace test prints.

## Known limitations
- No test prints. Gussets and fans are active in automatic mode (turn off with the value 0).
- No custom supports for cut models; user-defined zones are still in development.
- No direct USB printing; firmware flashing not tested with real hardware.
- Rare crashes of the WebView2 display (cause unknown) and of the engine with 8 tools.
- Installer and program are unsigned; Windows may warn on start.
- Linux: tested only on Ubuntu 24.04 in WSL2, not on a real desktop and not on Wayland. Slicing checked with the Flatpak engine 3.0.0-beta1 from Flathub beta.
- No macOS packages. Windows 10 not verified.

## Downloads
- **Windows x64 installer** or **portable ZIP**.
- **Linux x64 AppImage** or **DEB** (engine: PrusaSlicer Flatpak from Flathub beta, installable from within Simpliy).
- **Source code** as ZIP and **SHA256SUMS.txt**.

On Windows requires: WebView2 and a PrusaSlicer 3.0 engine (tested 3.0.0-beta1), installed separately or downloaded through Simpliy Slicing. Not an official Prusa Research product.
