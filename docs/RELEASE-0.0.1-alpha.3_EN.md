# Simpliy Slicing 0.0.1-alpha.3

Early alpha for Windows x64. Simpliy Slicing is a standalone user interface for FFF 3D printing. For slicing it uses a separately installed, unmodified PrusaSlicer engine. License: AGPL-3.0-or-later.

**Alpha notice:** This version is not meant for unattended use. Check printer, material and process settings and the generated G-code before every print. Print safety is not guaranteed.

## Features

- **Standalone interface:** model view, tools for move, scale, rotate, cut and paint, multiple build plates, model management.
- **External PrusaSlicer engine:** The engine (tested: PrusaSlicer 3.0.0-alpha15) is not bundled. Simpliy detects an installed engine or one downloaded through the app; the path can be chosen in the settings. No fixed path is assumed.
- **Printer and material profiles:** guided first-run setup with printer catalogue, material library (default PLA and PETG), own process profiles; vendor profiles stay templates.
- **Auto configuration:** rules per material, nozzle, printer and colour (fixed value, factor, offset).
- **Extended nozzle automation:** values for other nozzle diameters from vendor data or documented rules, with a temperature offset per nozzle size.
- **Own support shapes** (tree, pillar, mini) with automatic inspection of the generated G-code for floating support paths and support paths fused with the part, plus local repair.
- **G-code preview and post-processing:** layer view, G-code editor, plain and binary G-code, coasting (experimental, off by default).
- **Safety checks before export:** A result with proven floating or fused support paths is neither saved nor sent, also not through the G-code editor. Profile and material warnings are shown before printing.
- **Project management:** save and open projects (models, placement, processes, material, settings).

## Fixed in this version

- Supports with a 0.5 mm nozzle: where two contact areas met, a contact path could hang over a gap. The repair now adds a support block that reaches the supporting material below. It never widens towards the part.
- Auto configuration rules were silently ignored when the parameter was not in the process (e.g. maximum volumetric speed). They now act on the engine base value. Rules that cannot take effect are reported. For safety limits (volumetric speed, temperatures, maximum speed) slicing is blocked.
- License changed to AGPL-3.0-or-later, third-party notices added.

## Known limitations

- The new support shapes are verified with the real engine but not validated by test prints.
- Gussets and fans are disabled by default until test prints exist.
- Known sporadic PrusaSlicer engine crash with INDX printers using 8 tools (cause in the engine, not fixed).
- A sporadic crash of the WebView2 interface is not fully explained yet.
- Engine compatibility depends on printer and profile; restricted profiles (e.g. Bambu preview profiles) are marked in the catalogue.
- Redistribution rights of the included CR-3D profiles are not yet finally clarified.
- Only Windows x64 is verified in this version.

## System requirements

- Windows x64 with Microsoft Edge WebView2 Runtime. Verified on Windows 11; Windows 10 is not verified.
- PrusaSlicer 3.0 as engine (tested 3.0.0-alpha15), installed separately or downloaded through Simpliy.
