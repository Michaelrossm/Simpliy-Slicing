# Simpliy Slicing 0.0.2-alpha.1

Early alpha for Windows x64. Safety rework of Simpliy's additional G-code checks. The PrusaSlicer engine stays unmodified. License: AGPL-3.0-or-later.

**Alpha notice:** This version is not meant for unattended use. Check printer, material and process settings and the generated G-code before every print. Print safety is not guaranteed.

## Changes since 0.0.1-alpha.3

### G-code final check
- Shared motion evaluation for the final check and the collision check: relative positioning (G90/G91), relative and absolute extrusion (M82/M83), position set (G92), homing (G28) and arcs (G2/G3, with I/J or R).
- The build-area check uses the real bed shape instead of a bounding rectangle (relevant for round beds). Arcs are checked along their whole path.
- Temperatures are checked in every configuration section (process, printer, filament, per tool).
- With several tools, values are checked per tool; swapped values are detected.

### Collision check for sequential printing
- Three outcomes: passed, collision, not verifiable. If clearance radius, clearance height or object outlines are missing from the G-code, the job is blocked instead of silently passing.

### Output release and G-code editor
- Every Simpliy output gets a marker line and a check record, not only jobs with own supports.
- Foreign files, or files changed with the marker removed, are explicitly **unchecked**: sending to a printer requires confirmation, exporting a preview without check record is blocked.
- After edits in the G-code editor, temperature limits (at most 10 °C above the checked or configured maximum), the full final check, the collision check and, for path changes, the support check run again.
- The syntax check is enforced in the backend when saving; G-code with syntax errors is not saved.
- Binary G-code from the engine is decoded before the checks and follows the same check path as text (PrusaSlicer 3.0.0-alpha15 writes text; the safeguard covers other versions).

### Workspace
- Checking, writing and remembering the workspace happen as one locked step.
- A syntactically valid but structurally invalid workspace is restored from the backup; the broken file is kept.

### Auto configuration
- Material-dependent temperature floor: if a material's profile temperature is below the general floor (default 185 °C), that temperature becomes the floor.

## Known limitations
- Support shapes are verified with the real engine but not validated by test prints. Gussets and fans are active by default in automatic mode and can be turned off with the value 0.
- Direct binary G-code output (without preview) carries no marker line; a later change is then reported as "unchecked" instead of "changed".
- Known sporadic PrusaSlicer engine crash with INDX printers using 8 tools (cause in the engine).
- A sporadic crash of the WebView2 interface is not fully explained yet.
- Redistribution rights of the included CR-3D profiles are not yet finally clarified.
- No installer tested; Windows 10 not verified.

## System requirements
- Windows x64 with Microsoft Edge WebView2 Runtime. Verified on Windows 11.
- PrusaSlicer 3.0 as engine (tested 3.0.0-alpha15), installed separately or downloaded through Simpliy.
