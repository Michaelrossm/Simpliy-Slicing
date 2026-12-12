//! Wandschuh des Knotenblechs: Der Ast endet tangential vor der Wand, den Kontakt macht ein schmaler flacher Körper.
//! Er greift nur um eine festgelegte Haftüberlappung ins Teil und wächst je Schicht höchstens um 45 Grad zum Ast hin,
//! sodass jede seiner Lagen auf der darunter liegt. Seine unterste Lage haftet über die ganze Breite an der Wand.
use super::{
    context::{Env, Point},
    field::SolidField,
    meshes::Triangles,
};

/// Haftüberlappung je Bahnbreite. Festgelegt, nicht durch Probedrucke belegt.
const BOND_SHARE: f64 = 0.25;
/// Höhe des Schuhs in mm, davon liegen `DROP` unter dem Astende.
const HEIGHT: f64 = 1.1;
const DROP: f64 = 0.5;
/// Tiefe der untersten Lage je Bahnbreite: gerade noch eine druckbare Schleife, die fast ganz an der Wand haftet.
const FOOT_SHARE: f64 = 1.15;
/// So weit darf die Wand über den Schuh von der senkrechten Ebene abweichen, je Bahnbreite.
const FLAT_SHARE: f64 = 0.2;

#[derive(Clone, Copy, Debug)]
pub struct Shoe {
    /// Fußpunkt auf der Wandfläche (Unterkante, Mitte).
    pub wall: [f64; 3],
    /// Waagerechte Richtung in die Wand.
    pub into: [f64; 2],
    /// So weit reicht die unterste Lage vom Wandfußpunkt zurück.
    pub reach: f64,
    pub half_width: f64,
    pub height: f64,
    pub bond: f64,
}

impl Shoe {
    /// Aus den letzten beiden Punkten eines Knotenblech-Asts; der letzte steht um seinen Radius vor der Wand.
    pub fn of(branch: &[Point], env: Env) -> Option<Shoe> {
        let n = branch.len();
        if n < 2 {
            return None;
        }
        let (a, b) = (branch[n - 2], branch[n - 1]);
        let (dx, dy) = (b[0] - a[0], b[1] - a[1]);
        let long = dx.hypot(dy);
        if long < 1e-6 {
            return None;
        }
        let into = [dx / long, dy / long];
        Some(Shoe {
            // Der Schuh beginnt unter dem Astende: Erst haftet er allein an der Wand, dann kommt der Ast darauf.
            wall: [b[0] + into[0] * b[3], b[1] + into[1] * b[3], b[2] - DROP],
            into,
            reach: (FOOT_SHARE - BOND_SHARE) * env.line_width,
            half_width: env.line_width,
            height: HEIGHT,
            bond: BOND_SHARE * env.line_width,
        })
    }

    fn at(&self, depth: f64, side: f64, up: f64) -> [f64; 3] {
        let [ux, uy] = self.into;
        [self.wall[0] + ux * depth - uy * side, self.wall[1] + uy * depth + ux * side, self.wall[2] + up]
    }

    /// Passt der Schuh an diese Wand: über Breite und Höhe fast eben und senkrecht, und davor frei.
    pub fn fits(&self, field: &SolidField, env: Env) -> bool {
        let flat = FLAT_SHARE * env.line_width;
        let solid = |p: [f64; 3]| field.inside(p[0], p[1], p[2]);
        [-self.half_width, 0.0, self.half_width].iter().all(|&side| {
            [env.layer / 2.0, self.height / 2.0, self.height - env.layer / 2.0]
                .iter()
                .all(|&up| solid(self.at(flat, side, up)) && !solid(self.at(-flat, side, up)))
        })
    }

    /// Acht Ecken wie ein Quader: unten vier, oben vier. Oben reicht er so weit zurück, wie der Ast dort steht.
    pub fn mesh(&self, mesh: &mut Triangles) {
        const FACES: [usize; 36] = [
            0, 2, 1, 0, 3, 2, 4, 5, 6, 4, 6, 7, 0, 1, 5, 0, 5, 4, 1, 2, 6, 1, 6, 5, 2, 3, 7, 2, 7, 6, 3, 0, 4, 3, 4, 7,
        ];
        let (w, h, back) = (self.half_width, self.height, self.reach);
        let corners = [
            self.at(-back, -w, 0.0), self.at(self.bond, -w, 0.0), self.at(self.bond, w, 0.0), self.at(-back, w, 0.0),
            self.at(-back - h, -w, h), self.at(self.bond, -w, h), self.at(self.bond, w, h), self.at(-back - h, w, h),
        ];
        let base = (mesh.vertices.len() / 3) as u32;
        for corner in corners {
            mesh.vertices.extend(corner.map(|v| v as f32));
        }
        mesh.indices.extend(FACES.iter().map(|&i| base + i as u32));
    }
}

#[cfg(test)]
mod tests {
    use super::{super::field::Solid, super::test_support::box_mesh, *};

    fn env() -> Env {
        Env { layer: 0.1, first_layer: 0.2, variable: false, gap: 0.1, bottom_gap: 0.1, xy_gap: 0.3, line_width: 0.6, interfaces: 2.0, spacing: 0.2, contact_gap: 1.4, angle: 0.0, grid: false, loops: false, bottom_layers: 0.0, bottom_pitch: 0.8, raft: false }
    }

    #[test]
    fn the_shoe_reaches_only_the_bond_into_the_wall() {
        // Ast kommt von links, endet 0,72 mm vor der Wand bei x = 10
        let shoe = Shoe::of(&[[5.0, 0.0, 14.0, 0.8], [9.28, 0.0, 10.0, 0.72]], env()).unwrap();
        assert!((shoe.wall[0] - 10.0).abs() < 1e-9 && (shoe.bond - 0.15).abs() < 1e-9);
        let mut mesh = Triangles::default();
        shoe.mesh(&mut mesh);
        let deepest = mesh.vertices.chunks_exact(3).map(|v| f64::from(v[0])).fold(f64::NEG_INFINITY, f64::max);
        assert!((deepest - 10.15).abs() < 1e-5, "{deepest}");
        let (v, i) = box_mesh(&[[4.0, 20.0, 30.0, 12.0, 0.0, 15.0]]);
        let field = SolidField::new(&[Solid { vertices: &v, indices: &i }]);
        assert!(shoe.fits(&field, env()), "senkrechte ebene Wand");
        // Wandkante mitten im Schuh: passt nicht
        let (v, i) = box_mesh(&[[4.0, 0.8, 30.0, 12.0, 0.0, 15.0]]);
        let narrow = SolidField::new(&[Solid { vertices: &v, indices: &i }]);
        assert!(!shoe.fits(&narrow, env()));
    }
}
