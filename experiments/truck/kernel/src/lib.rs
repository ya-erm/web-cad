//! Experimental subset: exact planar wires -> Truck B-Rep -> display triangles.
use serde::Deserialize;
use truck_meshalgo::tessellation::{MeshableShape, MeshedShape};
use truck_modeling::{builder, InnerSpace, Point3, Rad, Solid, Vector3, Wire};
use truck_stepio::out::{StepDesign, StepDisplay, StepHeaderDescriptor, StepModel};
use truck_assembly::assy::{Assembly, NodeEntity};
use truck_modeling::Matrix4;
use wasm_bindgen::prelude::*;
#[cfg(feature = "step-import")]
use truck_meshalgo::{tessellation::RobustMeshableShape, filters::OptimizingFilter, analyzers::{ShellCondition, Topology}};
#[cfg(feature = "step-import")]
use truck_stepio::r#in::{step_geometry::{Curve3D, Surface}, convert::{ProductShape, StepAssembly}, Table};
#[cfg(feature = "step-import")]
use truck_modeling::{SquareMatrix, Transform};
#[cfg(feature = "step-import")]
use truck_topology::{compress::{CompressedShell, CompressedSolid}, Shell, Solid as TopologicalSolid};
#[cfg(feature = "step-import")]
type StepSolid = CompressedSolid<Point3, Curve3D, Surface>;
#[cfg(feature = "step-import")]
struct ImportedSolid {
    solid: StepSolid,
    periodic: Vec<bool>,
    placement: Matrix4,
}
#[cfg(feature = "step-import")]
use truck_shapeops::RobustSplitClosedEdgesAndFaces;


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
    #[serde(default)]
    revolve: Option<Revolution>,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Revolution {
    origin: [f64; 3],
    direction: [f64; 3],
    radians: f64,
    #[serde(default)]
    axis_edge: bool,
}

fn prism_solid(input: &Prism) -> Result<Solid, String> {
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
        if segments.iter().any(|s| !s.from.iter().all(|x| x.is_finite()) || s.via.is_some_and(|p| !p.iter().all(|x| x.is_finite()))) {
            return Err("Non-finite profile coordinate".into());
        }
        let vertices: Vec<_> = segments.iter().map(|s| builder::vertex(Point3::from(s.from))).collect();
        let mut edges = Vec::new();
        for (i, segment) in segments.iter().enumerate() {
            let next = (i + 1) % segments.len();
            let a = Point3::from(segment.from);
            let b = Point3::from(segments[next].from);
            let chord = b - a;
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
    let mut face: truck_modeling::Face = builder::try_attach_plane(wires.clone()).map_err(|e| format!("Truck planar face: {e}"))?;
    let sweep = Vector3::from(input.sweep);
    // The wire orientation is initially relative to the sketch, not the
    // direction of the sweep. Make the resulting solid outward for either direction.
    let origin = Point3::from(input.loops[0][0].from);
    let samples: Vec<_> = input.loops[0].iter().flat_map(|s| [Some(s.from), s.via])
        .flatten().map(|p| Point3::from(p) - origin).collect();
    let normal = samples.iter().zip(samples.iter().cycle().skip(1)).fold(Vector3::new(0., 0., 0.), |acc, (a, b)| acc + a.cross(*b));
    if let Some(r) = &input.revolve {
        let axis = Vector3::from(r.direction);
        let center = Point3::from(r.origin);
        if !r.radians.is_finite() || r.radians <= 1e-6 || r.radians > std::f64::consts::TAU + 1e-10
            || !axis.magnitude().is_finite() || (axis.magnitude() - 1.).abs() > 1e-7
            || !r.origin.iter().all(|x| x.is_finite()) {
            return Err("Invalid revolution axis or angle".into());
        }
        if r.axis_edge {
            if wires.len() != 1 || (r.radians - std::f64::consts::TAU).abs() > 1e-10 {
                return Err("An axis-bound profile needs a single loop and a full turn".into());
            }
            let mut wire = wires[0].clone();
            let closing = wire.pop_back().ok_or("Missing axis edge")?;
            let start = closing.back().point();
            let end = closing.front().point();
            if (start - center).cross(axis).magnitude() > 1e-6
                || (end - center).cross(axis).magnitude() > 1e-6
            {
                return Err("The closing edge must lie on the axis".into());
            }
            let motion = samples.iter().map(|q| axis.cross(*q + (origin - center)))
                .find(|d| d.magnitude() > 1e-7).ok_or("Degenerate axis profile")?;
            if normal.dot(motion) < 0. { wire = wire.inverse(); }
            let shell = builder::cone(&wire, axis, Rad(std::f64::consts::TAU), 4);
            return Solid::try_new(vec![shell]).map_err(|e| format!("Invalid revolved solid: {e}"));
        }
        let motion = axis.cross(origin - center);
        if motion.magnitude() < 1e-7 { return Err("A profile touches the axis".into()); }
        if normal.dot(motion) < 0. { face.invert(); }
        return Ok(builder::rsweep(&face, center, axis, Rad(r.radians.min(std::f64::consts::TAU)), 4));
    }
    if normal.dot(sweep) < 0. { face.invert(); }
    Ok(builder::tsweep(&face, sweep))
}

fn solid_mesh(solid: &Solid, tolerance: f64) -> Result<Vec<f32>, String> {
    polygon_positions(solid.triangulation(tolerance).to_polygon())
}

fn polygon_positions(polygons: truck_meshalgo::prelude::PolygonMesh) -> Result<Vec<f32>, String> {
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

fn prism_mesh(input: &Prism) -> Result<Vec<f32>, String> {
    solid_mesh(&prism_solid(input)?, input.tolerance)
}

/// Exact bodies owned by the worker. Tessellation is an output operation, not the model.
#[wasm_bindgen]
pub struct BrepModel {
    parts: Vec<(Solid, f64)>,
    can_export: bool,
    #[cfg(feature = "step-import")]
    imports: Vec<ImportedSolid>,
}

impl BrepModel {
    fn from_prisms(input: Vec<Prism>) -> Result<Self, String> {
        if input.len() > 500 {
            return Err("Too many solid profiles".into());
        }
        let parts = input.iter().map(|p| Ok((prism_solid(p)?, p.tolerance)))
            .collect::<Result<Vec<_>, String>>()?;
        Ok(Self { parts, can_export: input.iter().all(|p| p.revolve.is_none()), #[cfg(feature = "step-import")] imports: Vec::new() })
    }
}

#[wasm_bindgen]
impl BrepModel {
    #[wasm_bindgen(constructor)]
    pub fn new(json: &str) -> Result<BrepModel, JsValue> {
        let input = serde_json::from_str::<Vec<Prism>>(json).map_err(|e| JsValue::from_str(&e.to_string()))?;
        Self::from_prisms(input).map_err(|e| JsValue::from_str(&e))
    }

    pub fn import_step(&mut self, step: &str) -> Result<usize, JsValue> {
        #[cfg(feature = "step-import")]
        {
            let new = imported_solids(step).map_err(|e| JsValue::from_str(&e))?;
            if self.parts.len() + self.imports.len() + new.len() > 500 {
                return Err(JsValue::from_str("Too many solid bodies"));
            }
            let n = new.len();
            self.imports.extend(new);
            self.can_export = false;
            Ok(n)
        }
        #[cfg(not(feature = "step-import"))]
        {
            let _ = step;
            Err(JsValue::from_str("STEP input is not included in this build"))
        }
    }

    pub fn display_meshes(&self) -> Result<Box<[f32]>, JsValue> {
        let mut packed = vec![0.];
        let mut add = |part: Vec<f32>| -> Result<(), JsValue> {
            if part.len() > 16_777_216 || packed.len() + part.len() > 33_554_432 {
                return Err(JsValue::from_str("Display mesh is too large"));
            }
            packed[0] += 1.;
            packed.push(part.len() as f32);
            packed.extend_from_slice(&part);
            Ok(())
        };
        for (solid, tolerance) in &self.parts {
            add(solid_mesh(solid, *tolerance).map_err(|e| JsValue::from_str(&e))?)?;
        }
        #[cfg(feature = "step-import")]
        for body in &self.imports {
            let mut display = Vec::new();
            for (shell, periodic) in body.solid.boundaries.iter().zip(&body.periodic) {
                let mut triangles = step_display(shell, *periodic).map_err(|e| JsValue::from_str(&e))?;
                for p in triangles.chunks_exact_mut(3) {
                    let q = body.placement.transform_point(Point3::new(p[0] as f64, p[1] as f64, p[2] as f64));
                    if !(q.x.is_finite() && q.y.is_finite() && q.z.is_finite()) {
                        return Err(JsValue::from_str("Invalid placed STEP vertices"));
                    }
                    p.copy_from_slice(&[q.x as f32, q.y as f32, q.z as f32]);
                }
                display.extend(triangles);
            }
            add(display)?;
        }
        Ok(packed.into_boxed_slice())
    }

    /// Exports boundary faces, edges and their underlying curves/surfaces.
    /// Does not read the display mesh or depend on the display tolerance.
    pub fn export_step(&self) -> Result<String, JsValue> {
        if !self.can_export {
            return Err(JsValue::from_str("STEP round-trip is not yet verified for revolved or imported bodies"));
        }
        let header = StepHeaderDescriptor {
            file_name: "truck-model.step".to_owned(),
            organization_system: "WebCAD Truck Lab".to_owned(),
            ..Default::default()
        };
        if self.parts.is_empty() { return Err(JsValue::from_str("No exact solid body to export")); }
        let solids: Vec<_> = self.parts.iter().map(|(solid, _)| solid.compress()).collect();
        let mut assembly = Assembly::<_, _, Matrix4, _>::new();
        assembly.create_node(NodeEntity {
            shape: solids.iter().map(StepModel::from).collect::<Vec<_>>(),
            attrs: Default::default(),
        });
        Ok(StepDisplay::new(header, StepDesign::new(assembly)).to_string())
    }
}

#[cfg(feature = "step-import")]
fn step_display(shell: &CompressedShell<Point3, Curve3D, Surface>, check_closed: bool) -> Result<Vec<f32>, String> {
    // Some swept STEP seams triangulate successfully only at a particular
    // chord tolerance. Always require the same topology checks; the compare
    // gate is unchanged and independently checks the resulting dimensions.
    let mut error = String::new();
    for tolerance in [0.004, 0.008, 0.012, 0.025] {
        match step_display_at(shell, check_closed, tolerance) {
            Ok(display) => return Ok(display),
            Err(e) => error = e,
        }
    }
    Err(error)
}
#[cfg(feature = "step-import")]
fn step_display_at(shell: &CompressedShell<Point3, Curve3D, Surface>, check_closed: bool, tolerance: f64) -> Result<Vec<f32>, String> {
    let mesh = shell.robust_triangulation(tolerance);
    if mesh.faces.iter().any(|face| face.surface.is_none()) {
        return Err("A STEP face could not be tessellated completely".into());
    }
    let mut polygon = mesh.to_polygon();
    if check_closed {
        polygon.put_together_same_attrs(0.00001).remove_degenerate_faces().remove_unused_attrs();
        if polygon.shell_condition() != ShellCondition::Closed {
            return Err("Tessellation of exact periodic boundaries is not a closed shell".into());
        }
    }
    polygon_positions(polygon)
}

/// STEP allows a seam edge twice on one periodic face, or a closed curve with
/// one vertex. Truck's editable Wire does not. Verify the untessellated shell
/// incidence before allowing that precise STEP representation as read-only B-Rep.
#[cfg(feature = "step-import")]
fn closed_periodic_shell(shell: &CompressedShell<Point3, Curve3D, Surface>) -> bool {
    if shell.faces.is_empty() || shell.edges.is_empty() ||
        !shell.edges.iter().all(|e| e.vertices.0 < shell.vertices.len() && e.vertices.1 < shell.vertices.len()) {
        return false;
    }
    let mut uses = vec![[None; 2]; shell.edges.len()];
    let mut periodic = shell.edges.iter().any(|e| e.vertices.0 == e.vertices.1);
    for (face_id, face) in shell.faces.iter().enumerate() {
        if face.boundaries.is_empty() { return false; }
        for wire in &face.boundaries {
            if wire.is_empty() { return false; }
            let mut first = None;
            let mut last = None;
            for i in wire {
                let Some(edge) = shell.edges.get(i.index) else { return false };
                let (a,b) = if i.orientation { edge.vertices } else { (edge.vertices.1,edge.vertices.0) };
                if last.is_some_and(|v| v != a) { return false; }
                first.get_or_insert(a);
                last = Some(b);
                let side = usize::from(i.orientation == face.orientation);
                if uses[i.index][side].replace(face_id).is_some() { return false; }
                periodic |= uses[i.index][1-side] == Some(face_id);
            }
            if first != last { return false; }
        }
    }
    if !periodic { return false; }
    let mut adjacency = vec![Vec::new(); shell.faces.len()];
    for pair in uses {
        let [Some(a),Some(b)] = pair else { return false };
        adjacency[a].push(b); adjacency[b].push(a);
    }
    let mut seen = vec![false; shell.faces.len()];
    let mut stack = vec![0];
    while let Some(i) = stack.pop() {
        if std::mem::replace(&mut seen[i], true) { continue; }
        stack.extend(adjacency[i].iter().copied());
    }
    seen.into_iter().all(|x| x)
}

#[cfg(feature = "step-import")]
fn validated_body(solid: StepSolid, placement: Matrix4) -> Result<ImportedSolid, String> {
    if solid.boundaries.is_empty() || solid.boundaries.len() > 64 {
        return Err("Unsupported STEP boundary count".into());
    }
    let mut boundaries = Vec::new();
    let mut periodic = Vec::new();
    for mut shell in solid.boundaries {
        if shell.faces.is_empty() || shell.edges.is_empty() ||
            shell.edges.iter().any(|e| e.vertices.0 >= shell.vertices.len() || e.vertices.1 >= shell.vertices.len()) ||
            shell.faces.iter().any(|f| f.boundaries.is_empty() || f.boundaries.iter().any(|w| w.is_empty() || w.iter().any(|i| i.index >= shell.edges.len()))) {
            return Err("Incomplete STEP face boundaries".into());
        }
        let topology = match Shell::extract(shell.clone()) {
            Ok(t) => t,
            Err(_) => {
                if closed_periodic_shell(&shell) && step_display(&shell, true).is_ok() {
                    boundaries.push(shell);
                    periodic.push(true);
                    continue;
                }
                shell.robust_split_closed_edges_and_faces(0.0001);
                Shell::extract(shell).map_err(|e| format!("Invalid STEP topology after splitting periodic edges: {e}"))?
            }
        };
        let compressed = TopologicalSolid::try_new(vec![topology])
            .map_err(|e| format!("STEP shell is not closed: {e}"))?.compress();
        boundaries.extend(compressed.boundaries);
        periodic.push(false);
    }
    Ok(ImportedSolid { solid: CompressedSolid { boundaries }, periodic, placement })
}

#[cfg(feature = "step-import")]
fn rigid_matrix(m: Matrix4) -> bool {
    let axes = [m.x.truncate(), m.y.truncate(), m.z.truncate()];
    let tol = 1e-6;
    let [a,b,c] = axes;
    let scalars: &[f64; 16] = m.as_ref();
    scalars.iter().all(|x| x.is_finite()) &&
        axes.iter().all(|v| (v.magnitude2() - 1.0).abs() < tol) &&
        a.dot(b).abs() < tol && a.dot(c).abs() < tol && b.dot(c).abs() < tol &&
        (a.cross(b).dot(c) - 1.0).abs() < tol &&
        m.x.w.abs() < tol && m.y.w.abs() < tol && m.z.w.abs() < tol && (m.w.w - 1.0).abs() < tol
}

#[cfg(feature = "step-import")]
fn placed_bodies(assy: &StepAssembly) -> Result<Vec<ImportedSolid>, String> {
    let roots: Vec<_> = assy.top_nodes().collect();
    if roots.len() != 1 { return Err("Ambiguous STEP product roots".into()); }
    let mut stack = vec![(roots[0].index(), Matrix4::identity(), 0)];
    let mut bodies = Vec::new();
    let mut visited = 0;
    while let Some((id, placement, depth)) = stack.pop() {
        visited += 1;
        if depth > 32 || visited > 1500 || !rigid_matrix(placement) {
            return Err("Unsupported STEP occurrence depth, count, or non-rigid placement".into());
        }
        let node = assy.node(id);
        let before = bodies.len();
        for shape in node.shape() {
            match shape {
                ProductShape::Solid(solid) => {
                    if bodies.len() >= 500 { return Err("Too many STEP solid occurrences".into()); }
                    bodies.push(validated_body(solid.clone(), placement)?);
                }
                ProductShape::Matrix(_) => {} // coordinate frames are not bodies
                ProductShape::Shells(_) => return Err("Surface models in STEP products are unsupported".into()),
            }
        }
        if before == bodies.len() && node.is_terminal() {
            return Err("A STEP leaf product has no solid representation".into());
        }
        for edge in node.edges() {
            let transform = Matrix4::try_from(edge.matrix()).map_err(|e| e.to_string())?;
            stack.push((edge.nodes().1, placement * transform, depth + 1));
        }
    }
    if bodies.is_empty() { return Err("Empty STEP product".into()); }
    Ok(bodies)
}

#[cfg(feature = "step-import")]
fn imported_solids(step: &str) -> Result<Vec<ImportedSolid>, String> {
    if step.len() > 5_000_000 { return Err("STEP resource exceeds the experimental limit".into()); }
    let normalized = step.chars().filter(|c| !c.is_ascii_whitespace()).collect::<String>().to_ascii_uppercase();
    if !normalized.starts_with("ISO-10303-21;") || !normalized.contains("DATA;#")
        || !normalized.contains("SI_UNIT(.MILLI.,.METRE.)")
        || normalized.matches(",.METRE.)").count() != normalized.matches("SI_UNIT(.MILLI.,.METRE.)").count()
        || ["MAPPED_ITEM(", "OPEN_SHELL(", "FACETED_BREP(", "SHELL_BASED_SURFACE_MODEL(",
            "CONVERSION_BASED_UNIT('INCH'", "CONVERSION_BASED_UNIT('FOOT'"].iter().any(|x| normalized.contains(x))
    {
        return Err("Supported: millimetre STEP B-Reps without mapped items or open surfaces".into());
    }
    let table = Table::from_step(step).ok_or("Could not parse STEP")?;
    if normalized.contains("NEXT_ASSEMBLY_USAGE_OCCURRENCE(") || normalized.contains("ITEM_DEFINED_TRANSFORMATION(") {
        let occurrences = normalized.matches("NEXT_ASSEMBLY_USAGE_OCCURRENCE(").count();
        if occurrences == 0 || occurrences > 500 || occurrences != table.next_assembly_usage_occurrence.len()
            || normalized.matches("ITEM_DEFINED_TRANSFORMATION(").count() != table.item_defined_transformation.len() {
            return Err("STEP placement graph is incomplete or too large".into());
        }
        let assy = table.step_assy().map_err(|e| e.to_string())?;
        if assy.all_edges().count() != occurrences { return Err("Some STEP occurrences are unrepresented".into()); }
        return placed_bodies(&assy);
    }
    let count = normalized.matches("MANIFOLD_SOLID_BREP(").count() + normalized.matches("BREP_WITH_VOIDS(").count();
    if table.manifold_solid_brep.len() != count || count == 0 || count > 128 {
        return Err("Missing or ambiguous STEP solid records".into());
    }
    let mut solids: Vec<_> = table.manifold_solid_brep.iter().collect();
    solids.sort_by_key(|(id, _)| **id);
    solids.into_iter().map(|(_, record)| {
        let solid = table.to_compressed_solid(record).map_err(|e| format!("Unsupported STEP geometry: {e}"))?;
        validated_body(solid, Matrix4::identity())
    }).collect()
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
        ], sweep: [0.,0.,12.], tolerance: 0.02, revolve: None };
        let mesh = prism_mesh(&input).unwrap();
        assert_eq!(mesh.len(), 12 * 9);
        assert!(mesh.chunks_exact(3).all(|p| p[0] >= 0. && p[0] <= 40. && p[1] >= 0. && p[1] <= 30. && p[2] >= 0. && p[2] <= 12.));
        let volume: f32 = mesh.chunks_exact(9).map(|t| (
            t[0]*(t[4]*t[8]-t[5]*t[7]) + t[1]*(t[5]*t[6]-t[3]*t[8]) + t[2]*(t[3]*t[7]-t[4]*t[6])
        )/6.).sum();
        assert!((volume.abs() - 14400.).abs() < 0.01);
    }
    fn disk(tolerance: f64) -> Prism {
        let circle = |r: f64, sign: f64| (0..4).map(|i| {
            let at = |part: f64| {
                let a = sign * part * std::f64::consts::FRAC_PI_2;
                [r * a.cos(), r * a.sin(), 0.]
            };
            Segment { from: at(i as f64), via: Some(at(i as f64 + 0.5)) }
        }).collect::<Vec<_>>();
        Prism { loops: vec![circle(10., 1.), circle(2., -1.)], sweep: [0.,0.,5.], tolerance, revolve: None }
    }

    #[test]
    fn step_keeps_curved_faces_and_is_independent_of_display_resolution() {
        let a = BrepModel::from_prisms(vec![disk(0.02)]).unwrap();
        let b = BrepModel::from_prisms(vec![disk(0.5)]).unwrap();
        assert_ne!(solid_mesh(&a.parts[0].0, 0.02).unwrap().len(), solid_mesh(&b.parts[0].0, 0.5).unwrap().len());
        let a_step = a.export_step().unwrap();
        let b_step = b.export_step().unwrap();
        assert_eq!(a_step.split("DATA;").nth(1), b_step.split("DATA;").nth(1));
        assert!(a_step.contains("ADVANCED_FACE") || a_step.contains("FACE_SURFACE"));
        assert!(a_step.contains("B_SPLINE_SURFACE_WITH_KNOTS") || a_step.contains("CYLINDRICAL_SURFACE"));
        assert!(a_step.contains("SI_UNIT(.MILLI.,.METRE.)"));
        assert!(!a_step.contains("TRIANGULATED_FACE"));
    }

    #[test]
    fn coaxial_round_retains_a_revolved_surface_and_closed_solid() {
        let r = 3.4;
        let top = 4.5;
        let round = 0.6;
        let mid = round * (1.0 - std::f64::consts::FRAC_1_SQRT_2);
        let outline = [
            ([0.,0.,0.], None), ([4.45,0.,0.], None), ([4.45,0.,0.8], None),
            ([r,0.,0.8], None), ([r,0.,top-round], Some([r-mid,0.,top-mid])),
            ([r-round,0.,top], None), ([0.,0.,top], None),
        ];
        let p = Prism { loops: vec![outline.into_iter().map(|(from,via)| Segment {from,via}).collect()],
            sweep: [0.,0.,1.], tolerance: 0.01, revolve: Some(Revolution {
                origin: [0.,0.,0.], direction: [0.,0.,1.], radians: std::f64::consts::TAU, axis_edge: true,
            }) };
        let model = BrepModel::from_prisms(vec![p]).unwrap();
        assert_eq!(model.parts[0].0.boundaries().len(),1);
        assert!(solid_mesh(&model.parts[0].0,0.01).unwrap().len()>100);
        assert!(model.parts[0].0.face_iter().any(|f| matches!(f.surface(), truck_modeling::Surface::RevolutedCurve(_))));
    }

}

// A/B diagnostic only: a 40 × 30 × 12 block with a transversal 2 × 2 mm cut.
#[cfg(feature = "step-import")]
#[wasm_bindgen]
pub fn probe_boolean() -> Result<Box<[f32]>, JsValue> {
    let prism = |(x,y,z,w,h,d): (f64,f64,f64,f64,f64,f64)| Prism {
        loops: vec![[[x,y,z],[x+w,y,z],[x+w,y+h,z],[x,y+h,z]].into_iter()
            .map(|from| Segment { from, via: None }).collect()],
        sweep: [0.0,0.0,d], tolerance: 0.004, revolve: None,
    };
    let base = prism_solid(&prism((0.,0.,0.,40.,30.,12.))).map_err(|e| JsValue::from_str(&e))?;
    let mut tool = prism_solid(&prism((4.,4.,-2.,2.,2.,16.))).map_err(|e| JsValue::from_str(&e))?;
    tool.not();
    let result = truck_shapeops::and(&base, &tool, 0.0005)
        .ok_or_else(|| JsValue::from_str("No exact result for transversal slot"))?;
    if result.boundaries().len() != 1 || !result.is_geometric_consistent() {
        return Err(JsValue::from_str("The exact candidate did not close one geometrically consistent solid"));
    }
    let mut mesh = result.triangulation(0.004).to_polygon();
    mesh.put_together_same_attrs(0.00001).remove_degenerate_faces().remove_unused_attrs();
    if mesh.shell_condition() != ShellCondition::Closed {
        return Err(JsValue::from_str("The diagnostic cut mesh did not close"));
    }
    let p = polygon_positions(mesh).map_err(|e| JsValue::from_str(&e))?;
    let mut out=vec![1.,p.len() as f32]; out.extend(p);
    Ok(out.into_boxed_slice())
}
