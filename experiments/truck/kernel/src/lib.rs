//! Experimental subset: exact planar wires -> Truck B-Rep -> display triangles.
use serde::Deserialize;
use truck_meshalgo::tessellation::{MeshableShape, MeshedShape};
use truck_modeling::{builder, Point3, Vector3, Wire};
use wasm_bindgen::prelude::*;

#[derive(Deserialize)]
struct Segment {
    from: [f64; 3],
    via: Option<[f64; 3]>,
}
#[derive(Deserialize)]
struct Prism {
    loops: Vec<Vec<Segment>>,
    sweep: [f64; 3],
    tolerance: f64,
}

fn prism_mesh(input: &Prism) -> Result<Vec<f32>, String> {
    if !input.tolerance.is_finite() || input.tolerance < 1e-4
        || input.sweep.iter().any(|x| !x.is_finite())
        || input.sweep.iter().all(|x| x.abs() < 1e-7)
        || input.loops.is_empty() || input.loops.len() > 100
    {
        return Err("Bad prism parameters".into());
    }
    let mut wires = Vec::new();
    for segments in &input.loops {
        if !(2..=2048).contains(&segments.len()) {
            return Err("Unsupported loop size".into());
        }
        let vertices: Vec<_> = segments.iter().map(|s| builder::vertex(Point3::from(s.from))).collect();
        let mut edges = Vec::new();
        for (i, segment) in segments.iter().enumerate() {
            let next = (i + 1) % segments.len();
            let a = Point3::from(segment.from);
            let b = Point3::from(segments[next].from);
            let chord = b - a;
            use truck_modeling::InnerSpace;
            if chord.magnitude2() < 1e-14 {
                return Err("Degenerate edge".into());
            }
            edges.push(match segment.via {
                Some(via) => {
                    if chord.cross(Point3::from(via) - a).magnitude2() < 1e-18 {
                        return Err("Degenerate arc".into());
                    }
                    builder::circle_arc(&vertices[i], &vertices[next], Point3::from(via))
                }
                None => builder::line(&vertices[i], &vertices[next]),
            });
        }
        wires.push(Wire::from(edges));
    }
    let face = builder::try_attach_plane(&wires).map_err(|e| format!("Truck planar face: {e}"))?;
    let solid = builder::tsweep(&face, Vector3::from(input.sweep));
    let polygons = solid.triangulation(input.tolerance).to_polygon();
    let mut result = Vec::new();
    for face in polygons.face_iter() {
        for i in 1..face.len().saturating_sub(1) {
            for v in [face[0], face[i], face[i + 1]] {
                let p = polygons.positions()[v.pos];
                result.extend([p.x as f32, p.y as f32, p.z as f32]);
            }
        }
    }
    if result.is_empty() || result.iter().any(|p| !p.is_finite()) {
        return Err("Truck tessellation did not produce a valid mesh".into());
    }
    Ok(result)
}

#[wasm_bindgen]
pub fn build_prism(json: &str) -> Result<Box<[f32]>, JsValue> {
    let input: Prism = serde_json::from_str(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
    prism_mesh(&input).map(Vec::into_boxed_slice).map_err(|e| JsValue::from_str(&e))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rectangle_volume_and_bounds() {
        let input = Prism { loops: vec![
            [[0.,0.,0.],[40.,0.,0.],[40.,30.,0.],[0.,30.,0.]].into_iter().map(|from| Segment {from, via: None}).collect(),
        ], sweep: [0.,0.,12.], tolerance: 0.02 };
        let mesh = prism_mesh(&input).unwrap();
        assert_eq!(mesh.len(), 12 * 9);
        assert!(mesh.chunks_exact(3).all(|p| p[0] >= 0. && p[0] <= 40. && p[1] >= 0. && p[1] <= 30. && p[2] >= 0. && p[2] <= 12.));
        let volume: f32 = mesh.chunks_exact(9).map(|t| (
            t[0]*(t[4]*t[8]-t[5]*t[7]) + t[1]*(t[5]*t[6]-t[3]*t[8]) + t[2]*(t[3]*t[7]-t[4]*t[6])
        )/6.).sum();
        assert!((volume.abs() - 14400.).abs() < 0.01);
    }
}
