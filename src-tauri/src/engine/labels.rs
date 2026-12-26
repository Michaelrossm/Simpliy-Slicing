//! Eigene Stuetzkoerper im G-Code kenntlich machen.
use super::*;

pub(super) const SUPPORT_OBJECT: &str = "Simpliy-Stuetze";

/// Stuetzkoerper sind fuer die Engine Objekte. Nur ihre Typ-Kommentare werden umbenannt, kein Fahrbefehl.
pub(crate) fn label_support_bodies(text: &str) -> String {
    label_marked(text, &crate::contact_roles::Marks::default())
}

pub(super) fn contact_bodies(job: &project::Job) -> Vec<&crate::contact_roles::Body> {
    job.models.iter().filter_map(|m| m.contact.as_deref()).collect()
}

/// Wie `label_support_bodies`; für Bahnen mit bekannter Zugehörigkeit (`marks`) entscheidet diese statt der Engine-Rolle.
pub(super) fn label_marked(text: &str, marks: &crate::contact_roles::Marks) -> String {
    let known = marks.lines.iter().any(Option::is_some);
    // Mit bekannter Geometrie ist eine volle Lage (z. B. der Boden eines Körpers) nicht von selbst Kontaktlage.
    let inside_role = |role: &str| -> String {
        let found = support_role(role);
        if known && found == "Support material interface" { "Support material".to_owned() } else { found.to_owned() }
    };
    let mut written = String::new(); // zuletzt ausgegebene Stützrolle im Stützkörper
    let mut out = String::with_capacity(text.len() + 4096);
    let mut ids = std::collections::HashSet::<String>::new();
    let mut inside = false;
    let mut role = String::new();
    for (number, raw) in text.split_inclusive('\n').enumerate() {
        let line = raw.trim_end();
        if let Some(mark) = marks.get(number) {
            let wanted = if mark.contact { "Support material interface" } else { "Support material" };
            if written != wanted {
                out.push_str(&format!(";TYPE:{wanted}\n"));
                written = wanted.to_owned();
            }
        }
        if let Some(name) = line.strip_prefix("; printing object ") {
            let now = name.starts_with(SUPPORT_OBJECT);
            out.push_str(raw);
            // Die Rolle gilt weiter, bis die Engine eine neue schreibt. Beim Wechsel daher wiederholen.
            if now != inside && !role.is_empty() {
                written = if now { inside_role(&role) } else { String::new() };
                out.push_str(&format!(";TYPE:{}\n", if now { written.as_str() } else { role.as_str() }));
            }
            inside = now;
            continue;
        }
        if let Some(rest) = line.strip_prefix("M486 ") {
            // RepRapFirmware: M486 S2 A"Name", danach nur noch M486 S2
            if let Some(id) = rest.strip_prefix('S').and_then(|s| s.split_whitespace().next()) {
                if rest.contains(SUPPORT_OBJECT) {
                    ids.insert(id.to_owned());
                }
                let now = ids.contains(id);
                out.push_str(raw);
                if now != inside && !role.is_empty() {
                    written = if now { inside_role(&role) } else { String::new() };
                    out.push_str(&format!(";TYPE:{}\n", if now { written.as_str() } else { role.as_str() }));
                }
                inside = now;
                continue;
            }
        }
        if line.starts_with("; stop printing object ") {
            out.push_str(raw);
            if inside && !role.is_empty() {
                out.push_str(&format!(";TYPE:{role}\n"));
            }
            inside = false;
            continue;
        }
        if let Some(found) = line.strip_prefix(";TYPE:") {
            role = found.to_owned();
            if inside {
                written = inside_role(found);
                out.push_str(&format!(";TYPE:{written}\n"));
                continue;
            }
        }
        out.push_str(raw);
    }
    out
}

pub(super) fn support_role(role: &str) -> &str {
    match role {
        // Nur die dichten Lagen sind Kontaktlagen. Normale Innenfüllung eigener Stützkörper bleibt „Support material“,
        // sonst gälte jede Füllung als Kontaktfläche (Kontaktprüfung und Vorschau wären verfälscht).
        "Top solid infill" | "Solid infill" => "Support material interface",
        "Custom" | "Wipe tower" | "Skirt/Brim" | "Skirt" => role,
        _ => "Support material",
    }
}
