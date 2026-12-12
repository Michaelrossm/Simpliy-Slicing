//! Modelle einer Platte als STL oder OBJ speichern: nur Geometrie in Bettlage (Position, Drehung, Skalierung).
//! Einstellungen, Bemalung und Stützen stehen nur im 3MF.
use crate::{engine, mesh::Mesh, project};
use std::{fs, io::{BufWriter, Write as _}, path::Path};

struct Part {
    name: String,
    vertices: Vec<[f32; 3]>,
    triangles: Vec<[u32; 3]>,
}

/// 3MF-Matrix (Zeilenvektoren): x' = x·m0 + y·m3 + z·m6 + m9. Gespiegelte Modelle drehen den Umlaufsinn um.
fn place(name: &str, vertices: &[[f32; 3]], triangles: &[[u32; 3]], m: &[f64; 12]) -> Part {
    let det = m[0] * (m[4] * m[8] - m[5] * m[7]) - m[1] * (m[3] * m[8] - m[5] * m[6]) + m[2] * (m[3] * m[7] - m[4] * m[6]);
    let vertices = vertices
        .iter()
        .map(|v| {
            let [x, y, z] = v.map(f64::from);
            std::array::from_fn(|a| (x * m[a] + y * m[3 + a] + z * m[6 + a] + m[9 + a]) as f32)
        })
        .collect();
    let triangles = triangles.iter().map(|&[a, b, c]| if det < 0.0 { [a, c, b] } else { [a, b, c] }).collect();
    Part { name: name.to_owned(), vertices, triangles }
}

fn parts(job: &project::Job, meshes: &[Mesh]) -> Result<(Vec<Part>, Vec<String>), String> {
    if job.models.is_empty() || job.models.len() != meshes.len() {
        return Err("Keine Modelle zum Exportieren".into());
    }
    let (mut out, mut notes) = (Vec::new(), Vec::new());
    for (model, mesh) in job.models.iter().zip(meshes) {
        project::validate(model, mesh)?;
        out.push(place(&model.name, &mesh.vertices, &mesh.triangles, &model.matrix));
        let mut skipped = false;
        for volume in &model.volumes {
            match volume.kind {
                project::VolumeKind::ModelPart => out.push(place(&model.name, &volume.vertices, &volume.triangles, &model.matrix)),
                project::VolumeKind::NegativeVolume => skipped = true,
                _ => {}
            }
        }
        if skipped {
            notes.push(format!("{}: Aussparungen (negative Körper) werden in STL/OBJ nicht abgezogen.", model.name));
        }
    }
    Ok((out, notes))
}

fn normal(a: [f32; 3], b: [f32; 3], c: [f32; 3]) -> [f32; 3] {
    let u: [f32; 3] = std::array::from_fn(|i| b[i] - a[i]);
    let v: [f32; 3] = std::array::from_fn(|i| c[i] - a[i]);
    let n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]];
    let length = n.iter().map(|x| x * x).sum::<f32>().sqrt();
    if length > 0.0 { n.map(|x| x / length) } else { [0.0; 3] }
}

fn stl(parts: &[Part], out: &mut impl std::io::Write) -> std::io::Result<()> {
    let mut header = [0u8; 80];
    header[..22].copy_from_slice(b"Simpliy Slicing Export");
    out.write_all(&header)?;
    out.write_all(&(parts.iter().map(|p| p.triangles.len()).sum::<usize>() as u32).to_le_bytes())?;
    for part in parts {
        for triangle in &part.triangles {
            let corners = triangle.map(|i| part.vertices[i as usize]);
            for point in [normal(corners[0], corners[1], corners[2]), corners[0], corners[1], corners[2]] {
                for value in point {
                    out.write_all(&value.to_le_bytes())?;
                }
            }
            out.write_all(&[0, 0])?;
        }
    }
    Ok(())
}

fn obj(parts: &[Part], out: &mut impl std::io::Write) -> std::io::Result<()> {
    writeln!(out, "# Simpliy Slicing Export, Einheit mm")?;
    let mut first = 1u64;
    for (i, part) in parts.iter().enumerate() {
        let name: String = part.name.chars().map(|c| if c.is_whitespace() || c.is_control() { '_' } else { c }).collect();
        writeln!(out, "o {name}_{}", i + 1)?;
        for [x, y, z] in &part.vertices {
            writeln!(out, "v {x} {y} {z}")?;
        }
        for t in &part.triangles {
            writeln!(out, "f {} {} {}", first + u64::from(t[0]), first + u64::from(t[1]), first + u64::from(t[2]))?;
        }
        first += part.vertices.len() as u64;
    }
    Ok(())
}

/// Schreibt erst in eine Zwischendatei und überschreibt nie eine vorhandene Datei.
fn save(parts: &[Part], output: &Path) -> Result<(), String> {
    let extension = output.extension().and_then(|e| e.to_str()).unwrap_or("").to_ascii_lowercase();
    if extension != "stl" && extension != "obj" {
        return Err("Die Ausgabedatei muss auf .stl oder .obj enden.".into());
    }
    if output.exists() {
        return Err("Die Ausgabedatei existiert bereits. Bitte einen neuen Namen wählen.".into());
    }
    let temporary = std::env::temp_dir().join(crate::uid("export"));
    let written = fs::File::create(&temporary).and_then(|file| {
        let mut writer = BufWriter::new(file);
        if extension == "stl" { stl(parts, &mut writer)? } else { obj(parts, &mut writer)? }
        writer.flush()
    });
    let result = written.map_err(|e| format!("Speichern fehlgeschlagen: {e}")).and_then(|_| engine::copy_new(&temporary, output));
    let _ = fs::remove_file(&temporary);
    result
}

#[tauri::command]
pub async fn export_mesh(engine_path: String, job: project::Job, output: String) -> Result<Vec<String>, String> {
    crate::blocking(move || {
        let engine = engine::Engine::open(&engine_path)?;
        let meshes = job
            .models
            .iter()
            .map(|m| match &m.inline {
                Some(inline) => inline.mesh(),
                None => engine.cached_mesh(&m.path).map(|mesh| (*mesh).clone()),
            })
            .collect::<Result<Vec<_>, _>>()?;
        let (parts, notes) = parts(&job, &meshes)?;
        save(&parts, Path::new(&output))?;
        Ok(notes)
    })
    .await
}

#[cfg(test)]
mod tests {
    use super::*;

    fn tetra(matrix: [f64; 12]) -> Part {
        let v = [[0.0, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0], [0.0, 0.0, 1.0]];
        let t = [[0, 2, 1], [0, 1, 3], [0, 3, 2], [1, 2, 3]];
        place("Teil A", &v, &t, &matrix)
    }

    fn volume(part: &Part) -> f32 {
        part.triangles.iter().map(|t| {
            let [a, b, c] = t.map(|i| part.vertices[i as usize]);
            (a[0] * (b[1] * c[2] - b[2] * c[1]) + a[1] * (b[2] * c[0] - b[0] * c[2]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0
        }).sum()
    }

    #[test]
    fn transform_applies_and_mirrored_parts_stay_outward() {
        // Skalierung 2, 90° um Z, Verschiebung.
        let turned = tetra([0.0, 2.0, 0.0, -2.0, 0.0, 0.0, 0.0, 0.0, 2.0, 10.0, 20.0, 0.0]);
        assert_eq!(turned.vertices[1], [10.0, 22.0, 0.0]);
        let mirrored = tetra([-1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 5.0, 0.0, 0.0]);
        assert!((volume(&turned) - 8.0 / 6.0).abs() < 1e-3);
        assert!(volume(&mirrored) > 0.0);
    }

    #[test]
    fn stl_and_obj_are_written_and_never_overwritten() {
        let parts = [tetra([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0]), tetra([1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0, 5.0, 0.0, 0.0])];
        let dir = std::env::temp_dir().join(crate::uid("exporttest"));
        fs::create_dir_all(&dir).unwrap();
        let (a, b) = (dir.join("a.stl"), dir.join("a.obj"));
        save(&parts, &a).unwrap();
        save(&parts, &b).unwrap();
        let bytes = fs::read(&a).unwrap();
        assert_eq!(bytes.len(), 84 + 8 * 50);
        assert_eq!(Mesh::from_stl(&bytes).unwrap().triangles.len(), 8);
        let text = fs::read_to_string(&b).unwrap();
        assert!(text.contains("o Teil_A_2") && text.contains("\nf 5 7 6\n"));
        assert!(save(&parts, &a).is_err());
        assert!(save(&parts, &dir.join("a.exe")).is_err());
        let _ = fs::remove_dir_all(dir);
    }
}
