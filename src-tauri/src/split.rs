//! Netz in seine einzelnen Körper zerlegen (Dreiecke, die keine Punkte teilen).
//! Ein innen liegender Hohlraum (nach innen zeigende Hülle) bleibt bei dem Körper, der ihn umschließt.
use crate::mesh::Mesh;

pub const MAX_PARTS: usize = 100;

fn root(parent: &mut [u32], mut i: u32) -> u32 {
    while parent[i as usize] != i {
        parent[i as usize] = parent[parent[i as usize] as usize];
        i = parent[i as usize];
    }
    i
}

struct Shell {
    triangles: Vec<[u32; 3]>,
    low: [f32; 3],
    high: [f32; 3],
    volume: f64,
}

fn shells(mesh: &Mesh) -> Vec<Shell> {
    let mut parent: Vec<u32> = (0..mesh.vertices.len() as u32).collect();
    for &[a, b, c] in &mesh.triangles {
        for other in [b, c] {
            let (x, y) = (root(&mut parent, a), root(&mut parent, other));
            if x != y {
                parent[y as usize] = x;
            }
        }
    }
    let mut slot = std::collections::HashMap::new();
    let mut shells: Vec<Shell> = Vec::new();
    for &triangle in &mesh.triangles {
        let id = root(&mut parent, triangle[0]);
        let index = *slot.entry(id).or_insert_with(|| {
            shells.push(Shell { triangles: Vec::new(), low: [f32::INFINITY; 3], high: [f32::NEG_INFINITY; 3], volume: 0.0 });
            shells.len() - 1
        });
        let shell = &mut shells[index];
        let [a, b, c] = triangle.map(|i| mesh.vertices[i as usize].map(f64::from));
        shell.volume += (a[0] * (b[1] * c[2] - b[2] * c[1]) - a[1] * (b[0] * c[2] - b[2] * c[0]) + a[2] * (b[0] * c[1] - b[1] * c[0])) / 6.0;
        for i in triangle {
            for axis in 0..3 {
                shell.low[axis] = shell.low[axis].min(mesh.vertices[i as usize][axis]);
                shell.high[axis] = shell.high[axis].max(mesh.vertices[i as usize][axis]);
            }
        }
        shell.triangles.push(triangle);
    }
    shells
}

/// Die Körper des Netzes in den Koordinaten des Originals; ein Netz aus einem Körper liefert genau einen.
pub fn split(mesh: &Mesh) -> Result<Vec<Mesh>, String> {
    let shells = shells(mesh);
    // Ein komplett falsch herum orientiertes Netz hat keine „Hohlräume“.
    let solid_exists = shells.iter().any(|s| s.volume > 0.0);
    let cavity = |s: &Shell| solid_exists && s.volume < 0.0;
    let mut owner: Vec<usize> = (0..shells.len()).collect();
    for (i, inner) in shells.iter().enumerate().filter(|(_, s)| cavity(s)) {
        owner[i] = shells
            .iter()
            .enumerate()
            .filter(|(_, outer)| !cavity(outer) && (0..3).all(|a| outer.low[a] <= inner.low[a] && outer.high[a] >= inner.high[a]))
            .min_by(|(_, a), (_, b)| a.volume.total_cmp(&b.volume))
            .map_or(i, |(j, _)| j);
    }
    let mut groups: Vec<Vec<[u32; 3]>> = vec![Vec::new(); shells.len()];
    for (i, shell) in shells.iter().enumerate() {
        groups[owner[i]].extend_from_slice(&shell.triangles);
    }
    groups.retain(|g| !g.is_empty());
    if groups.len() > MAX_PARTS {
        return Err(format!("Das Netz besteht aus {} einzelnen Flächenstücken (höchstens {MAX_PARTS}). Bitte zuerst unter „Netz“ reparieren.", groups.len()));
    }
    Ok(groups.into_iter().map(|triangles| Mesh { vertices: mesh.vertices.clone(), triangles }).collect())
}

/// Mitte in X/Y und Unterkante der benutzten Punkte – so zentriert auch das Laden.
pub fn anchor(part: &Mesh) -> [f32; 3] {
    let (mut low, mut high) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3]);
    for &i in part.triangles.iter().flatten() {
        for axis in 0..3 {
            low[axis] = low[axis].min(part.vertices[i as usize][axis]);
            high[axis] = high[axis].max(part.vertices[i as usize][axis]);
        }
    }
    [(low[0] + high[0]) / 2.0, (low[1] + high[1]) / 2.0, low[2]]
}

#[cfg(test)]
mod tests {
    use super::*;

    /// Würfel mit Kantenlänge `size` ab `at`; `inward` dreht die Flächen nach innen (Hohlraum).
    fn cube(mesh: &mut Mesh, at: f32, size: f32, inward: bool) {
        let base = mesh.vertices.len() as u32;
        for i in 0..8 {
            mesh.vertices.push(std::array::from_fn(|a| at + if i >> a & 1 == 1 { size } else { 0.0 }));
        }
        for [a, b, c, d] in [[0, 2, 3, 1], [4, 5, 7, 6], [0, 1, 5, 4], [2, 6, 7, 3], [0, 4, 6, 2], [1, 3, 7, 5]] {
            for mut t in [[a, b, c], [a, c, d]] {
                if inward {
                    t.swap(1, 2);
                }
                mesh.triangles.push(t.map(|i| base + i));
            }
        }
    }

    #[test]
    fn two_bodies_become_two_parts_and_a_cavity_stays_inside_its_body() {
        let mut mesh = Mesh { vertices: Vec::new(), triangles: Vec::new() };
        cube(&mut mesh, 0.0, 10.0, false);
        cube(&mut mesh, 3.0, 4.0, true);
        cube(&mut mesh, 30.0, 5.0, false);
        let parts = split(&mesh).unwrap();
        assert_eq!(parts.iter().map(|p| p.triangles.len()).collect::<Vec<_>>(), [24, 12]);
        assert_eq!(anchor(&parts[1]), [32.5, 32.5, 30.0]);
    }

    #[test]
    fn one_body_stays_one() {
        let mut mesh = Mesh { vertices: Vec::new(), triangles: Vec::new() };
        cube(&mut mesh, 0.0, 10.0, false);
        assert_eq!(split(&mesh).unwrap().len(), 1);
    }
}
