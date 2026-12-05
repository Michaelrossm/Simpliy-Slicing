//! Stürzt der Anzeigeprozess von WebView2 ab, bliebe das Fenster leer. Dann wird die Oberfläche neu geladen;
//! der Arbeitsbereich ist gespeichert. Höchstens dreimal je Minute, damit nichts endlos neu startet.
use std::{fs, io::Write, path::Path, sync::Mutex, time::{Duration, Instant, SystemTime}};

/// Zuletzt gemeldeter Arbeitsschritt der Oberfläche (nur der Name der Aktion, keine Inhalte).
static STEP: Mutex<String> = Mutex::new(String::new());

#[tauri::command]
pub fn ui_step(step: String) {
    let clean: String = step.chars().filter(|c| c.is_ascii_alphanumeric() || *c == '-' || *c == ' ').take(80).collect();
    *STEP.lock().unwrap_or_else(|e| e.into_inner()) = clean;
}

/// Eine Zeile je Absturz: Zeit (Unix-Sekunden), betroffener Teil, letzter Schritt der Oberfläche, Stand von Rust/Engine. Höchstens 200 Zeilen.
fn note(file: &Path, part: &str, step: &str, engine: &str) {
    let seconds = SystemTime::now().duration_since(SystemTime::UNIX_EPOCH).map_or(0, |d| d.as_secs());
    let old = fs::read_to_string(file).unwrap_or_default();
    let mut lines: Vec<&str> = old.lines().collect();
    let skip = lines.len().saturating_sub(199);
    lines.drain(..skip);
    if let Ok(mut out) = fs::File::create(file) {
        for line in lines {
            let _ = writeln!(out, "{line}");
        }
        let _ = writeln!(out, "{seconds}	Teil: {part}	Oberfläche: {}	Rust/Engine: {}", if step.is_empty() { "-" } else { step }, if engine.is_empty() { "-" } else { engine });
    }
}

#[cfg(windows)]
fn part_name(kind: i32) -> String {
    match kind {
        0 => "WebView2-Browserprozess".into(),
        1 => "WebView2-Anzeigeprozess".into(),
        2 => "WebView2-Anzeigeprozess reagiert nicht".into(),
        other => format!("WebView2-Hilfsprozess ({other})"),
    }
}

fn allowed(history: &mut Vec<Instant>, now: Instant) -> bool {
    history.retain(|at| now.duration_since(*at) < Duration::from_secs(60));
    if history.len() >= 3 {
        return false;
    }
    history.push(now);
    true
}

#[cfg(windows)]
pub fn watch(window: &tauri::WebviewWindow) {
    use webview2_com::{Microsoft::Web::WebView2::Win32::*, ProcessFailedEventHandler};
    static HISTORY: Mutex<Vec<Instant>> = Mutex::new(Vec::new());
    let _ = window.with_webview(|webview| unsafe {
        let Ok(core) = webview.controller().CoreWebView2() else { return };
        let handler = ProcessFailedEventHandler::create(Box::new(|sender, args| {
            let mut kind = COREWEBVIEW2_PROCESS_FAILED_KIND::default();
            if let Some(args) = args {
                args.ProcessFailedKind(&mut kind)?;
            }
            if let Ok(file) = crate::data_path().map(|p| p.with_file_name("absturz.log")) {
                let step = STEP.lock().unwrap_or_else(|e| e.into_inner()).clone();
                note(&file, &part_name(kind.0), &step, &crate::slicing::slicing_status());
            }
            if kind == COREWEBVIEW2_PROCESS_FAILED_KIND_RENDER_PROCESS_EXITED && allowed(&mut HISTORY.lock().unwrap_or_else(|e| e.into_inner()), Instant::now()) {
                if let Some(core) = sender {
                    core.Reload()?;
                }
            }
            Ok(())
        }));
        let mut token = 0i64;
        let _ = core.add_ProcessFailed(&handler, &mut token);
    });
}

#[cfg(not(windows))]
pub fn watch(_window: &tauri::WebviewWindow) {
    let _ = (allowed as fn(&mut Vec<Instant>, Instant) -> bool, Mutex::new(()));
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn crash_log_names_the_step_and_stays_short() {
        let file = std::env::temp_dir().join(format!("simpliy-absturz-{}.log", std::process::id()));
        let _ = fs::remove_file(&file);
        for i in 0..230 {
            note(&file, "WebView2-Anzeigeprozess", &format!("slice-now {i}"), "");
        }
        let text = fs::read_to_string(&file).unwrap();
        assert_eq!(text.lines().count(), 200);
        assert!(text.lines().last().unwrap().contains("slice-now 229"));
        ui_step("open<script>".into());
        assert_eq!(*STEP.lock().unwrap(), "openscript");
        let _ = fs::remove_file(&file);
    }

    #[test]
    fn reload_is_limited_per_minute() {
        let (mut history, start) = (Vec::new(), Instant::now());
        assert!((0..3).all(|_| allowed(&mut history, start)));
        assert!(!allowed(&mut history, start + Duration::from_secs(30)));
        assert!(allowed(&mut history, start + Duration::from_secs(61)));
    }
}
