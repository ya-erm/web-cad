//! Experimental subset: exact planar wires -> Truck B-Rep -> display triangles.
use serde::Deserialize;
use truck_meshalgo::tessellation::{MeshableShape, MeshedShape};
use truck_modeling::{builder, InnerSpace, Point3, Rad, Solid, Vector3, Wire};
use truck_stepio::out::{CompleteStepDisplay, StepHeaderDescriptor, StepModels};
use wasm_bindgen::prelude::*;
mod slab;
#[cfg(feature = "step-import")]
use truck_meshalgo::{tessellation::RobustMeshableShape, filters::OptimizingFilter, analyzers::{ShellCondition, Topology}};
#[cfg(feature = "step-import")]
use truck_stepio::r#in::{alias::{Curve3D, Surface}, Table};
#[cfg(feature = "step-import")]
use truck_topology::{compress::{CompressedShell}, Shell, Solid as TopologicalSolid};
#[cfg(feature = "step-import")]
type ImportedShell = (CompressedShell<Point3, Curve3D, Surface>, bool, Option<Vec<f32>>);
#[cfg(feature = "step-import")]
type ImportedSolid = (Vec<ImportedShell>, Option<step_occurrences::Pose>);
#[cfg(feature = "step-import")]
use truck_shapeops::RobustSplitClosedEdgesAndFaces;
#[cfg(feature = "step-import")]
mod planar_step;
#[cfg(feature = "step-import")]
mod step_occurrences;
#[cfg(feature = "step-import")]
mod step_mm;
#[cfg(feature = "step-import")]
mod cyl_zipper;
#[cfg(feature = "step-import")]
mod ruled_certificate;
#[cfg(feature = "step-import")]
mod ruled_projection;
#[cfg(feature = "step-import")]
mod ruled_mesh;
#[cfg(feature = "step-import")]
mod ruled_surface;
#[cfg(feature = "step-import")]
mod ruled_candidate;
#[cfg(feature = "step-import")]
mod shared_update;
#[cfg(feature = "step-import")]
mod shared_seam;
#[cfg(feature = "step-import")]
mod boundary_collapse;
#[cfg(feature = "step-import")]
mod ruled_pair;
#[cfg(feature = "step-import")]
mod trimmed_step;
#[cfg(feature = "step-import")]
mod import_cuts;
#[cfg(feature = "step-import")]
mod seat_wall;

// All edits occur on exact model surfaces; only the final display is tessellated.
#[wasm_bindgen]
pub fn display_import_cuts(step:&str, ops:&str)->Result<Box<[f32]>,JsValue>{
    #[cfg(feature = "step-import")]
    {
        let commands=serde_json::from_str::<Vec<import_cuts::CutOp>>(ops)
            .map_err(|e|JsValue::from_str(&e.to_string()))?;
        let solid=import_cuts::build(step,&commands).map_err(|e|JsValue::from_str(&e.to_string()))?;
        return import_cuts::display(&solid).map(Vec::into_boxed_slice).map_err(|e|JsValue::from_str(&e));
    }
    #[cfg(not(feature = "step-import"))]
    {
        let _=(step,ops);
        Err(JsValue::from_str("STEP input is not included in this build"))
    }
}



#[derive(Clone, Deserialize)]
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
    #[serde(default)]
    pocket: Option<Pocket>,
    #[serde(default)]
    bevel: Option<CapBevel>,
    #[serde(default)]
    pads: Option<CapPads>,
    #[serde(default)]
    slots: Vec<Pocket>,
    #[serde(default)]
    slab: Option<slab::SlabSpec>,
    #[serde(default)]
    csg: Option<Csg>,
}

#[derive(Clone, Copy, Deserialize)]
struct CapBevel { distance:f64, start:bool, end:bool }

/// A round blind opening in one cap, with exact floor and cutter depth.
#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pocket {
    floor: Vec<Segment>,
    sweep: [f64;3],
    on_end: bool,
}


#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CapPads {
    on_end: bool,
    patches: Vec<Pad>,
}

#[derive(Deserialize)]
struct Pad {
    #[serde(rename = "loop")]
    outline: Vec<Segment>,
    sweep: [f64; 3],
}

#[derive(Deserialize)]
struct Csg { start:Box<Prism>, steps:Vec<CsgStep> }
#[derive(Deserialize)]
struct CsgStep { tool:Box<Prism>, add:bool }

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
    if let Some(ops)=&input.csg{
        #[cfg(not(feature = "step-import"))]
        {let _=ops;return Err("Transversal Boolean module is not compiled".into());}
        #[cfg(feature = "step-import")]
        {
            if ops.steps.is_empty() || ops.steps.len()>16 || ops.start.csg.is_some() ||
               ops.steps.iter().any(|s|s.tool.csg.is_some()){
                return Err("Unsupported nested transversal Boolean".into());
            }
            let mut body=prism_solid(&ops.start)?;
            for (i,s) in ops.steps.iter().enumerate(){
                let mut tool=prism_solid(&s.tool)?;
                let tolerance=1e-5;
                let result=if s.add {
                    truck_shapeops::or(&body,&tool,tolerance)
                }else{
                    tool.not();
                    truck_shapeops::and(&body,&tool,tolerance)
                }.ok_or_else(||format!("Transversal Boolean {} has no exact result",i+1))?;
                let shells=result.into_boundaries();
                if shells.len()!=1{return Err(format!("Transversal Boolean {} did not keep one shell",i+1));}
                body=Solid::try_new(shells).map_err(|e|format!("Transversal Boolean {}: {e}",i+1))?;
            }
            return Ok(body);
        }
    }
    if let Some(spec)=&input.slab {
        if input.revolve.is_some() || input.bevel.is_some() || input.pocket.is_some() ||
           input.pads.is_some() || !input.slots.is_empty() {
            return Err("Slab definition cannot carry other modifiers".into());
        }
        return slab::build(&spec.plan);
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
    let mut face = builder::try_attach_plane(&wires).map_err(|e| format!("Truck planar face: {e}"))?;
    let sweep = Vector3::from(input.sweep);
    // The wire orientation is initially relative to the sketch, not the
    // direction of the sweep. Make the resulting solid outward for either direction.
    let origin = Point3::from(input.loops[0][0].from);
    let samples: Vec<_> = input.loops[0].iter().flat_map(|s| [Some(s.from), s.via])
        .flatten().map(|p| Point3::from(p) - origin).collect();
    let normal = samples.iter().zip(samples.iter().cycle().skip(1)).fold(Vector3::new(0., 0., 0.), |acc, (a, b)| acc + a.cross(*b));
    if let Some(r) = &input.revolve {
        if input.pads.is_some() || !input.slots.is_empty(){return Err("Cap pads and slots need a straight extrusion".into());}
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
            let ring=&input.loops[0];
            let planar=|seg:usize, tip:Point3| {
                let d=Point3::from(ring[(seg+1)%ring.len()].from)-Point3::from(ring[seg].from);
                (ring[seg].via.is_none() && d.dot(axis).abs()<1e-7).then_some((tip-center).dot(axis))
            };
            let caps=[planar(ring.len()-2,start),planar(0,end)];
            let motion = samples.iter().map(|q| axis.cross(*q + (origin - center)))
                .find(|d| d.magnitude() > 1e-7).ok_or("Degenerate axis profile")?;
            if normal.dot(motion) < 0. { wire = wire.inverse(); }
            let shell = builder::cone(&wire, axis, Rad(std::f64::consts::TAU));
            return plane_axis_caps(shell,center,axis,caps);
        }
        let motion = axis.cross(origin - center);
        if motion.magnitude() < 1e-7 { return Err("A profile touches the axis".into()); }
        if normal.dot(motion) < 0. { face.invert(); }
        return Ok(builder::rsweep(&face, center, axis, Rad(r.radians.min(std::f64::consts::TAU))));
    }
    if normal.dot(sweep) < 0. { face.invert(); }
    if let Some(bevel)=input.bevel {
        if input.pocket.is_some() || input.pads.is_some() || !input.slots.is_empty(){return Err("Pin cap bevel cannot be combined with pockets or pads".into());}
        return bevel_rectangle(input,sweep,bevel);
    }
    let body = builder::tsweep(&face, sweep);
    let mut body = match &input.pocket {
        None => body,
        Some(pocket) => make_cap_pocket(body, input, pocket, origin, sweep)?,
    };
    if input.slots.len()>16 || input.slots.iter().any(|slot| slot.on_end || slot.floor.iter().any(|e| e.via.is_some())){
        return Err("Cap slots require straight cuts from the start cap".into());
    }
    for slot in &input.slots {
        body=make_cap_pocket(body, input, slot, origin, sweep)?;
    }
    match &input.pads {
        None => Ok(body),
        Some(pads) => make_cap_pads(body, input, pads, origin, sweep),
    }
}

// For a planar radial end, retain the shared circular rim left by the
// lateral faces and use its actual planar surface. Cone's sectors meet at
// a singular pole; meshing those sectors as revolved surfaces can cover
// a disk more than once. True nonplanar poles are left unchanged.
fn plane_axis_caps(
    shell: truck_modeling::Shell, origin: Point3, axis: Vector3, caps: [Option<f64>;2],
) -> Result<Solid,String> {
    use truck_modeling::Shell;
    let level=|p:Point3,z:f64| ((p-origin).dot(axis)-z).abs()<1e-7;
    let mut has=[false;2];
    let mut side:Shell=shell.into_iter().filter(|f|{
        for (i,z) in caps.into_iter().enumerate(){
            let Some(z)=z else {continue;};
            let mut verts=f.vertex_iter().peekable();
            if verts.peek().is_some() && verts.all(|v| level(v.point(),z)){
                has[i]=true;
                return false;
            }
        }
        true
    }).collect();
    let mut rims=side.extract_boundaries();
    for (i,z) in caps.into_iter().enumerate(){
        let Some(z)=z else {continue;};
        if !has[i]{continue;}
        let at=rims.iter().position(|w| !w.is_empty() && w.vertex_iter().all(|v| level(v.point(),z)))
            .ok_or("No circular rim for planar revolution cap")?;
        let rim=rims.remove(at).inverse();
        side.push(builder::try_attach_plane(&[rim]).map_err(|e|format!("Planar revolution cap: {e}"))?);
    }
    if !rims.is_empty(){return Err("Unexpected opening in revolved shell".into());}
    // The planar builder checks the replacement rim; all lateral faces are
    // unchanged. The blanket geometric checker descends into revoluted
    // surface parameter inversion, which can overflow at a pole.
    Solid::try_new(vec![side]).map_err(|e|format!("Invalid revolved solid: {e}"))
}

fn bevel_rectangle(input:&Prism, sweep:Vector3, bevel:CapBevel) -> Result<Solid,String> {
    use truck_modeling::{Face,Shell};
    if input.loops.len()!=1||input.loops[0].len()!=4||input.loops[0].iter().any(|e|e.via.is_some()){
        return Err("Pin cap bevel requires a straight rectangle".into());
    }
    let depth=sweep.magnitude();
    let axis=sweep/depth;
    let d=bevel.distance;
    if !d.is_finite()||d<=1e-7||(!bevel.start&&!bevel.end)||
       d*((bevel.start as u8+bevel.end as u8) as f64)>=depth-1e-7{
        return Err("Invalid pin bevel depth".into());
    }
    let mut outline:Vec<_>=input.loops[0].iter().map(|s|Point3::from(s.from)).collect();
    if (outline[1]-outline[0]).cross(outline[2]-outline[1]).dot(axis)<0.{outline.reverse();}
    let mut small=Vec::new();
    for i in 0..4 {
        let p=outline[i];
        let a=outline[(i+3)%4]-p;
        let b=outline[(i+1)%4]-p;
        if a.magnitude()<=2.*d||b.magnitude()<=2.*d||
           a.dot(axis).abs()>1e-7||b.dot(axis).abs()>1e-7||a.normalize().dot(b.normalize()).abs()>1e-7{
            return Err("Bevel needs four orthogonal edges and a positive end cap".into());
        }
        small.push(p+d*(a.normalize()+b.normalize()));
    }
    let mut sections=vec![(0.,if bevel.start{&small}else{&outline})];
    if bevel.start {sections.push((d,&outline));}
    if bevel.end {sections.push((depth-d,&outline));}
    sections.push((depth,if bevel.end{&small}else{&outline}));
    let vertices:Vec<_>=sections.iter().map(|(z,r)|r.iter().map(|p|builder::vertex(*p+axis**z)).collect::<Vec<_>>()).collect();
    let rings:Vec<_>=vertices.iter().map(|r|(0..4).map(|i|builder::line(&r[i],&r[(i+1)%4])).collect::<Vec<_>>()).collect();
    let face=|w:Wire|builder::try_attach_plane(&[w]).map_err(|e|e.to_string());
    let mut faces:Vec<Face>=vec![face(Wire::from(rings[0].clone()).inverse())?];
    for j in 0..vertices.len()-1 {
        let uprights:Vec<_>=(0..4).map(|i|builder::line(&vertices[j][i],&vertices[j+1][i])).collect();
        for i in 0..4{
            faces.push(face(Wire::from(vec![rings[j][i].clone(),uprights[(i+1)%4].clone(),
                rings[j+1][i].inverse(),uprights[i].inverse()]))?);
        }
    }
    faces.push(face(Wire::from(rings.last().unwrap().clone()))?);
    let solid=Solid::try_new(vec![faces.into_iter().collect::<Shell>()]).map_err(|e|format!("Invalid pin bevel: {e}"))?;
    if !solid.is_geometric_consistent(){return Err("Pin bevel is not geometrically consistent".into());}
    Ok(solid)
}

fn cap_index(shell: &truck_modeling::Shell, origin: Point3, axis: Vector3, cap: f64) -> Option<usize> {
    let mut ids=shell.iter().enumerate().filter(|(_,face)| {
        let mut verts=face.vertex_iter().peekable();
        verts.peek().is_some() && verts.all(|v| ((v.point()-origin).dot(axis)-cap).abs()<1e-7)
    }).map(|(i,_)|i);
    let id=ids.next()?;
    if ids.next().is_some(){None}else{Some(id)}
}

fn make_cap_pocket(body: Solid, input: &Prism, pocket: &Pocket, origin: Point3, sweep: Vector3) -> Result<Solid,String> {
    use truck_modeling::{Face,Shell};
    if pocket.floor.len()!=4 || pocket.floor.iter().any(|e| e.via.is_some()!=pocket.floor[0].via.is_some()) {
        return Err("A blind pocket needs four authored arcs or edges".into());
    }
    let depth=sweep.magnitude();
    let axis=sweep/depth;
    let floor=(Point3::from(pocket.floor[0].from)-origin).dot(axis);
    let cutter=Vector3::from(pocket.sweep);
    let cap=if pocket.on_end{depth}else{0.};
    if !floor.is_finite() || floor<=1e-7 || floor>=depth-1e-7 ||
        !(cutter.dot(axis)+floor-cap).abs().is_finite() ||
        (cutter.dot(axis)+floor-cap).abs()>1e-7 ||
        cutter.cross(axis).magnitude()>1e-7 {
        return Err("Pocket must end at one cap and have a strictly internal floor".into());
    }
    let tool=prism_solid(&Prism{loops:vec![pocket.floor.clone()],sweep:pocket.sweep,
        tolerance:input.tolerance,revolve:None,pocket:None,pads:None,slab:None,csg:None,slots:vec![],bevel:None})?;
    let mut outer=body.into_boundaries();
    let mut inner=tool.into_boundaries();
    if outer.len()!=1||inner.len()!=1{return Err("Pocket needs one base shell and one tool shell".into());}
    let mut outer=outer.pop().unwrap();
    let mut inner=inner.pop().unwrap();
    let outer_i=cap_index(&outer,origin,axis,cap).ok_or("Could not resolve base cap")?;
    let inner_i=cap_index(&inner,origin,axis,cap).ok_or("Could not resolve pocket mouth")?;
    let mut cap_wires=outer.remove(outer_i).boundaries();
    let inner_wires=inner.remove(inner_i).boundaries();
    if inner_wires.len()!=1{return Err("Pocket mouth must be one closed wire".into());}
    cap_wires.extend(inner_wires.into_iter().map(|w|w.inverse()));
    let cap_face=builder::try_attach_plane(&cap_wires).map_err(|e|e.to_string())?;
    let shell:Shell=outer.into_iter().chain(inner.into_iter().map(|f:Face|f.inverse()))
        .chain(std::iter::once(cap_face)).collect();
    let solid=Solid::try_new(vec![shell]).map_err(|e|format!("Invalid pocket topology: {e}"))?;
    if !solid.is_geometric_consistent(){return Err("Pocket faces are not geometrically consistent".into());}
    Ok(solid)
}

// The planner certifies containment and separation of the pad profiles.
// Use the exact pad shell's bottom wire as a hole in the old cap; this
// shares edge identities with the new side faces, not just coordinates.
fn make_cap_pads(body: Solid, input: &Prism, pads: &CapPads, origin: Point3, sweep: Vector3) -> Result<Solid, String> {
    use truck_modeling::Shell;
    if pads.patches.is_empty() || pads.patches.len() > 64 || input.pocket.as_ref().is_some_and(|p| p.on_end == pads.on_end) {
        return Err("Invalid cap pad group".into());
    }
    let depth=sweep.magnitude();
    let axis=sweep/depth;
    let cap=if pads.on_end {depth} else {0.};
    let mut shells=body.into_boundaries();
    if shells.len()!=1 {return Err("Cap pads require one base shell".into());}
    let mut outer=shells.pop().unwrap();
    let index=cap_index(&outer,origin,axis,cap).ok_or("Could not resolve cap for pads")?;
    let mut wires=outer.remove(index).boundaries();
    if wires.len()!=1 {return Err("Pad cap already has openings".into());}
    let mut extension=Vec::new();
    for patch in &pads.patches {
        let d=Vector3::from(patch.sweep);
        if !d.magnitude().is_finite() || d.cross(axis).magnitude()>1e-7 ||
            d.dot(axis)*(if pads.on_end {1.} else {-1.})<=1e-7 ||
            patch.outline.len()!=4 || patch.outline.iter().any(|e| e.via.is_some() ||
                ((Point3::from(e.from)-origin).dot(axis)-cap).abs()>1e-7) {
            return Err("A straight pad must start on its cap and sweep outward".into());
        }
        let mut pad_shells=prism_solid(&Prism {loops:vec![patch.outline.clone()],sweep:patch.sweep,
            tolerance:input.tolerance,revolve:None,pocket:None,pads:None,slab:None,csg:None,slots:vec![],bevel:None})?.into_boundaries();
        if pad_shells.len()!=1 {return Err("Cap pad must have one shell".into());}
        let mut pad=pad_shells.pop().unwrap();
        let index=cap_index(&pad,origin,axis,cap).ok_or("Could not resolve pad base")?;
        let mut foot=pad.remove(index).boundaries();
        if foot.len()!=1 {return Err("Pad base must have one closed wire".into());}
        // Its bottom points towards the base solid, the same direction as
        // a hole wire on the original outward cap.
        wires.push(foot.pop().unwrap());
        extension.extend(pad);
    }
    let cap_face=builder::try_attach_plane(&wires).map_err(|e|e.to_string())?;
    let shell: Shell = outer.into_iter().chain(extension).chain(std::iter::once(cap_face)).collect();
    let solid=Solid::try_new(vec![shell]).map_err(|e|format!("Invalid cap pad topology: {e}"))?;
    if !solid.is_geometric_consistent() {return Err("Cap pad faces are not geometrically consistent".into());}
    Ok(solid)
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
    #[cfg(feature = "step-import")]
    trimmed_imports: Vec<trimmed_step::TrimmedImport>,
}

impl BrepModel {
    fn from_prisms(input: Vec<Prism>) -> Result<Self, String> {
        if input.len() > 500 {
            return Err("Too many solid profiles".into());
        }
        let parts = input.iter().map(|p| Ok((prism_solid(p)?, p.tolerance)))
            .collect::<Result<Vec<_>, String>>()?;
        Ok(Self { parts, can_export: input.iter().all(|p| p.revolve.is_none() && p.pocket.is_none() && p.pads.is_none() && p.slab.is_none() && p.csg.is_none() && p.slots.is_empty() && p.bevel.is_none()), #[cfg(feature = "step-import")] imports: Vec::new(), #[cfg(feature = "step-import")] trimmed_imports: Vec::new() })
    }
}

#[cfg(feature = "step-import")]
#[wasm_bindgen]
extern "C" {
    #[wasm_bindgen(typescript_type = "(stage: string, solid: number, shell: number, faces: number, triangles: number) => void")]
    pub type TrimDisplayTrace;

    #[wasm_bindgen(method, js_name = call)]
    fn record(this: &TrimDisplayTrace, receiver: &JsValue, stage: &str, solid: usize, shell: usize, faces: usize, triangles: usize);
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

    pub fn import_trimmed_step(&mut self, step: &str) -> Result<usize, JsValue> {
        #[cfg(feature = "step-import")]
        {
            let new = trimmed_step::read(step).map_err(|e| JsValue::from_str(&e))?;
            let n = new.len();
            if self.parts.len() + self.imports.len() + self.trimmed_imports.len()+n > 500 {
                return Err(JsValue::from_str("Too many solid bodies"));
            }
            self.trimmed_imports.extend(new);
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
        #[cfg(feature = "step-import")]
        { self.pack_display(None) }
        #[cfg(not(feature = "step-import"))]
        { self.pack_display() }
    }

    /// Diagnostic entry point; tracing must not change the mesh or any IDs.
    #[cfg(feature = "step-import")]
    pub fn display_meshes_traced(&self, trace: &TrimDisplayTrace) -> Result<Box<[f32]>, JsValue> {
        self.pack_display(Some(trace))
    }

    /// Inspect a single original trimmed STEP solid without presenting a partial build as complete.
    #[cfg(feature = "step-import")]
    pub fn inspect_trimmed_solid(&self, solid: usize, trace: &TrimDisplayTrace) -> Result<usize, JsValue> {
        let model = self.trimmed_imports.get(solid)
            .ok_or_else(|| JsValue::from_str("No trimmed STEP solid at that index"))?;
        let mesh = model.display(|event| {
            trace.record(&JsValue::UNDEFINED, event.stage, solid, event.shell, event.faces, event.triangles);
        }).map_err(|e| JsValue::from_str(&e))?;
        Ok(mesh.len() / 9)
    }

    #[cfg(feature = "step-import")]
    pub fn inspect_trimmed_faces(&self, solid: usize) -> Result<Box<[f64]>, JsValue> {
        self.trimmed_imports.get(solid)
            .ok_or_else(|| JsValue::from_str("No trimmed STEP solid at that index"))?
            .face_metrics().map(Vec::into_boxed_slice).map_err(|e| JsValue::from_str(&e))
    }

    #[cfg(feature = "step-import")]
    pub fn inspect_trimmed_edges(&self, solid: usize, face: usize) -> Result<Box<[f64]>, JsValue> {
        self.trimmed_imports.get(solid)
            .ok_or_else(|| JsValue::from_str("No trimmed STEP solid at that index"))?
            .edge_diagnostics(face).map(Vec::into_boxed_slice).map_err(|e| JsValue::from_str(&e))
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
        let models: StepModels<'_, _, _, _> = solids.iter().collect();
        Ok(CompleteStepDisplay::new(models, header).to_string())
    }
}

impl BrepModel {
    fn pack_display(&self, #[cfg(feature = "step-import")] trace: Option<&TrimDisplayTrace>) -> Result<Box<[f32]>, JsValue> {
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
        for (boundaries, pose) in &self.imports {
            let mut combined = Vec::new();
            for (shell, periodic, exact_spatial_preview) in boundaries {
                let mesh=match exact_spatial_preview {
                    Some(mesh)=>mesh.clone(),
                    None=>step_display(shell, *periodic).map_err(|e| JsValue::from_str(&e))?,
                };
                if combined.len() + mesh.len() > 16_777_216 {
                    return Err(JsValue::from_str("Display mesh is too large"));
                }
                combined.extend(mesh);
            }
            if let Some(pose) = pose { pose.apply(&mut combined).map_err(|e| JsValue::from_str(&e))?; }
            add(combined)?;
        }
        #[cfg(feature = "step-import")]
        for (solid, model) in self.trimmed_imports.iter().enumerate() {
            add(model.display(|event| {
                if let Some(trace) = trace {
                    trace.record(&JsValue::UNDEFINED, event.stage, solid, event.shell, event.faces, event.triangles);
                }
            }).map_err(|e| JsValue::from_str(&e))?)?;
        }
        Ok(packed.into_boxed_slice())
    }
}

#[cfg(feature = "step-import")]
fn step_display(shell: &CompressedShell<Point3, Curve3D, Surface>, check_closed: bool) -> Result<Vec<f32>, String> {
    if let Some(positions) = planar_step::display(shell).or_else(|| planar_step::display_z_prism(shell)) { return Ok(positions); }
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
fn imported_solids(step: &str) -> Result<Vec<ImportedSolid>, String> {
    if step.len() > 5_000_000 { return Err("STEP resource exceeds the experimental limit".into()); }
    let normalized = step.chars().filter(|c| !c.is_ascii_whitespace()).collect::<String>().to_ascii_uppercase();
    // Never quietly drop product transforms, void shells, or switch measurement units.
    if !normalized.starts_with("ISO-10303-21;") || !normalized.contains("DATA;#")
        || !normalized.contains("SI_UNIT(.MILLI.,.METRE.)")
        || normalized.matches(",.METRE.)").count() != normalized.matches("SI_UNIT(.MILLI.,.METRE.)").count()
        || ["MAPPED_ITEM(", "OPEN_SHELL(",
            "FACETED_BREP(", "SHELL_BASED_SURFACE_MODEL(",
            "CONVERSION_BASED_UNIT('INCH'", "CONVERSION_BASED_UNIT('FOOT'"].iter().any(|x| normalized.contains(x))
    {
        return Err("Supported: millimetre STEP solids with explicit boundary shells and rigid placements".into());
    }
    use truck_stepio::r#in::ruststep::{ast::{EntityInstance, Parameter}, parser};
    let mut parsed=parser::parse(step).map_err(|_| "Could not parse STEP")?;
    if parsed.data.len()!=1 { return Err("Expected exactly one STEP data section".into()); }
    // Keep using the older geometry table here, but use the same schema-neutral
    // Part 21 metadata parser as the trim-aware path when placements/cavities
    // need checking. Simple, unplaced solids do not need a second parse.
    let (occurrences,cavities)=if ["ITEM_DEFINED_TRANSFORMATION(", "BREP_WITH_VOIDS(",
        "ORIENTED_CLOSED_SHELL("].iter().any(|key|normalized.contains(key)) {
        let p=monstertruck_io::step::load::step_p21::parser::parse(step)
            .map_err(|_|"Could not parse STEP placement metadata")?;
        if p.data.len()!=1 {return Err("Expected exactly one STEP metadata section".into());}
        (step_occurrences::occurrences(&p.data[0].entities)?,step_occurrences::void_shells(&p.data[0].entities)?)
    }else{(None,None)};
    if occurrences.is_some() && cavities.is_some() {
        return Err("Combined STEP placements and cavity shells are not yet supported".into());
    }
    let table=Table::from_data_section(&parsed.data[0]);
    // STEP stores both the 3-D curve and a curve on each adjacent surface.
    // An over-long curve on the untrimmed cylinder must not dictate a
    // planar plate's height. The alternate table uses the explicitly
    // authored 3-D curves, only for the restrictive prism certification.
    // Keep the original Truck B-Rep and its orientation as authoritative.
    let alternate = if normalized.contains("CYLINDRICAL_SURFACE(")
        && !["TOROIDAL_SURFACE(", "CONICAL_SURFACE(", "SPHERICAL_SURFACE(", "B_SPLINE_SURFACE_", "SURFACE_OF_REVOLUTION("]
            .iter().any(|p|normalized.contains(p))
    {
        for instance in &mut parsed.data[0].entities {
            if let EntityInstance::Simple {record,..}=instance {
                if matches!(record.name.as_str(),"SURFACE_CURVE" | "SEAM_CURVE") {
                    if let Parameter::List(params)=&mut record.parameter {
                        if let Some(Parameter::Enumeration(representation))=params.last_mut() {
                            *representation="CURVE_3D".to_string();
                        }
                    }
                }
            }
        }
        Some(Table::from_data_section(&parsed.data[0]))
    } else { None };
    if table.shell.is_empty() || table.shell.len() > 128 {
        return Err("STEP must have explicit closed boundary shells".into());
    }
    let mut shells = std::collections::BTreeMap::new();
    for (id, raw) in &table.shell {
        let mut shell: CompressedShell<Point3, Curve3D, Surface> = table.to_compressed_shell(raw)
            .map_err(|e| format!("Unsupported STEP geometry: {e}"))?;
        if shell.faces.len() != raw.cfs_faces.len() { return Err("Some STEP faces were not imported".into()); }
        let spatial_preview=alternate.as_ref().and_then(|alt| {
            let s=alt.to_compressed_shell(alt.shell.get(id)?).ok()?;
            if s.faces.len()!=raw.cfs_faces.len() { return None; }
            planar_step::display_z_prism(&s)
        });
        let topology = match Shell::extract(shell.clone()) {
            Ok(t) => t,
            Err(_) => {
                // Preserve a closed STEP periodic shell before the editable
                // topology splitter, which cannot always split toroidal seams.
                if closed_periodic_shell(&shell) && (spatial_preview.is_some() || step_display(&shell, true).is_ok()) {
                    shells.insert(*id, (shell,true,spatial_preview));
                    continue;
                }
                shell.robust_split_closed_edges_and_faces(0.0001);
                Shell::extract(shell).map_err(|e| format!("Invalid STEP topology after splitting periodic edges: {e}"))?
            }
        };
        let solid = TopologicalSolid::try_new(vec![topology]).map_err(|e| format!("STEP shell is not a closed solid: {e}"))?;
        let mut boundaries=solid.compress().boundaries;
        shells.insert(*id, (boundaries.pop().ok_or("Missing STEP boundary")?,false,spatial_preview));
    }
    if let Some(instances)=occurrences {
        let ids:std::collections::BTreeSet<_> = instances.iter().map(|x|x.0).collect();
        if !ids.iter().copied().eq(shells.keys().copied()) {return Err("Some placed STEP shells were not recognized".into());}
        return instances.into_iter().map(|(id,pose)| Ok((vec![shells[&id].clone()],Some(pose)))).collect();
    }
    if let Some(groups)=cavities {
        let mut result = Vec::new();
        for group in groups {
            let mut boundaries = Vec::new();
            for (id,forward) in group {
                let (mut shell,periodic,mut preview)=shells.remove(&id).ok_or("Missing or shared STEP cavity boundary")?;
                if !forward {
                    for face in &mut shell.faces { face.orientation = !face.orientation; }
                    if let Some(mesh)=&mut preview {
                        for tri in mesh.chunks_exact_mut(9) {
                            for i in 0..3 { tri.swap(i+3,i+6); }
                        }
                    }
                }
                boundaries.push((shell,periodic,preview));
            }
            result.push((boundaries,None));
        }
        if !shells.is_empty() { return Err("Unreferenced STEP cavity boundaries".into()); }
        return Ok(result);
    }
    let solid_count = normalized.matches("MANIFOLD_SOLID_BREP(").count();
    if shells.len()!=solid_count { return Err("STEP must have one closed shell per solid".into()); }
    Ok(shells.into_values().map(|shell|(vec![shell],None)).collect())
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
    fn exact_pin_caps_and_pocket_create_closed_solids() {
        let rect=||[[0.,0.,0.],[8.,0.,0.],[8.,6.,0.],[0.,6.,0.]].into_iter()
            .map(|from|Segment{from,via:None}).collect::<Vec<_>>();
        let volume=|s:Solid|{
            let p=solid_mesh(&s,0.001).unwrap();
            p.chunks_exact(9).map(|t|{
                let a=Vector3::new(t[0] as f64,t[1] as f64,t[2] as f64);
                let b=Vector3::new(t[3] as f64,t[4] as f64,t[5] as f64);
                let c=Vector3::new(t[6] as f64,t[7] as f64,t[8] as f64);
                a.dot(b.cross(c))/6.
            }).sum::<f64>().abs()
        };
        let bevel=Prism {loops:vec![rect()],sweep:[0.,0.,4.],tolerance:0.001,revolve:None,pocket:None,pads:None,slab:None,csg:None,slots:vec![],
            bevel:Some(CapBevel {distance:0.2,start:true,end:true})};
        let expected=48.*3.6+0.4*(48.-14.*0.2+4.*0.2*0.2/3.);
        assert!((volume(prism_solid(&bevel).unwrap())-expected).abs()<1e-4);
        let at=|i:f64|[3.+(i*std::f64::consts::FRAC_PI_2).cos(),3.+(i*std::f64::consts::FRAC_PI_2).sin(),3.5];
        let loops=(0..4).map(|i|Segment{from:at(i as f64),via:Some(at(i as f64+0.5))}).collect();
        let pocket=Prism {loops:vec![rect()],sweep:[0.,0.,4.],tolerance:0.001,revolve:None,pads:None,slab:None,csg:None,slots:vec![],bevel:None,
            pocket:Some(Pocket{floor:loops,sweep:[0.,0.,0.5],on_end:true})};
        assert!((volume(prism_solid(&pocket).unwrap())-(192.-0.5*std::f64::consts::PI)).abs()<0.01);
    }

    #[test]
    fn rectangle_volume_and_bounds() {
        let input = Prism { loops: vec![
            [[0.,0.,0.],[40.,0.,0.],[40.,30.,0.],[0.,30.,0.]].into_iter().map(|from| Segment {from, via: None}).collect(),
        ], sweep: [0.,0.,12.], tolerance: 0.02, revolve: None, pocket: None, pads:None,slab:None,csg:None,slots:vec![],bevel:None };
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
        Prism { loops: vec![circle(10., 1.), circle(2., -1.)], sweep: [0.,0.,5.], tolerance, revolve: None, pocket: None, pads:None,slab:None,csg:None,slots:vec![],bevel:None }
    }

    #[test]
    fn cap_pads_and_opposite_pocket_share_closed_topology() {
        let rect = |x:f64,y:f64,w:f64,z:f64| [[x,y,z],[x+w,y,z],[x+w,y+w,z],[x,y+w,z]].into_iter()
            .map(|from| Segment{from,via:None}).collect::<Vec<_>>();
        for on_end in [false,true] {
            let cap=if on_end {3.} else {0.};
            let floor=if on_end {0.5f64} else {2.5};
            let dir=if on_end {1.} else {-1.};
            let circle=(0..4).map(|i| {
                let point=|f:f64| [(f*std::f64::consts::FRAC_PI_2).cos(),(f*std::f64::consts::FRAC_PI_2).sin(),floor];
                Segment{from:point(i as f64),via:Some(point(i as f64+0.5))}
            }).collect();
            let input=Prism {
                loops:vec![rect(-4.,-4.,8.,0.)], sweep:[0.,0.,3.], tolerance:0.001, revolve:None, bevel:None,
                pocket:Some(Pocket{floor:circle,sweep:[0.,0.,-0.5*dir],on_end:!on_end}),
                slab:None,csg:None,slots:vec![],
                pads:Some(CapPads{on_end,patches:vec![
                    Pad{outline:rect(-3.,-3.,1.,cap),sweep:[0.,0.,0.4*dir]},
                    Pad{outline:rect(2.,2.,1.,cap),sweep:[0.,0.,0.6*dir]},
                ]}),
            };
            let model=BrepModel::from_prisms(vec![input]).unwrap();
            assert!(!model.can_export);
            let s=&model.parts[0].0;
            assert!(s.is_geometric_consistent());
            let mesh=solid_mesh(s,0.001).unwrap();
            let volume=mesh.chunks_exact(9).map(|a| {
                let t:Vec<f64>=a.iter().copied().map(f64::from).collect();
                (t[0]*(t[4]*t[8]-t[5]*t[7])+t[1]*(t[5]*t[6]-t[3]*t[8])+t[2]*(t[3]*t[7]-t[4]*t[6]))/6.
            }).sum::<f64>();
            assert!((volume-(193.-std::f64::consts::PI/2.)).abs()<0.01, "signed volume {volume}");
        }
    }

    #[test]
    fn two_rectangular_slots_share_one_cap_without_internal_faces() {
        let rect=|x:f64,y:f64,w:f64,z:f64| [[x,y,z],[x+w,y,z],[x+w,y+w,z],[x,y+w,z]].into_iter()
            .map(|from| Segment{from,via:None}).collect::<Vec<_>>();
        let input=Prism{loops:vec![rect(0.,0.,6.,0.)],sweep:[0.,0.,2.],tolerance:0.001,
            revolve:None,pocket:None,pads:None,bevel:None,slab:None,csg:None,slots:vec![
                Pocket{floor:rect(1.,1.,1.,0.5),sweep:[0.,0.,-0.5],on_end:false},
                Pocket{floor:rect(4.,4.,1.,0.25),sweep:[0.,0.,-0.25],on_end:false},
            ]};
        let solid=prism_solid(&input).unwrap();
        assert!(solid.is_geometric_consistent());
        let mesh=solid_mesh(&solid,0.001).unwrap();
        let mut area=0.;
        let mut volume=0.;
        for q in mesh.chunks_exact(9){
            let p=|i|Vector3::new(q[i] as f64,q[i+1] as f64,q[i+2] as f64);
            let (a,b,c)=(p(0),p(3),p(6));
            area+=(b-a).cross(c-a).magnitude()/2.;
            volume+=a.dot(b.cross(c))/6.;
        }
        assert!((area-123.).abs()<1e-6,"area {area}");
        assert!((volume-71.25).abs()<1e-6,"signed volume {volume}");
    }

    #[test]
    fn parallel_slabs_share_rims_and_preserve_a_blind_floor() {
        let input:Prism=serde_json::from_str(include_str!("../tests/parallel-slabs.json")).unwrap();
        let solid=prism_solid(&input).unwrap();
        let mut area=0.;
        let mut volume=0.;
        for q in solid_mesh(&solid,0.001).unwrap().chunks_exact(9){
            let p=|i|Vector3::new(q[i] as f64,q[i+1] as f64,q[i+2] as f64);
            let (a,b,c)=(p(0),p(3),p(6));
            area+=(b-a).cross(c-a).magnitude()/2.;
            volume+=a.dot(b.cross(c))/6.;
        }
        let pi=std::f64::consts::PI;
        assert!((area-(124.+12.8*pi)).abs()<0.06,"area {area}");
        assert!((volume-(48.+5.8*pi)).abs()<0.06,"volume {volume}");
    }

    #[test]
    fn perpendicular_rail_fuses_without_internal_contact_faces() {
        let input:Prism=serde_json::from_str(include_str!("../tests/slab-attachment.json")).unwrap();
        let solid=prism_solid(&input).unwrap();
        let mut area=0.;
        let mut volume=0.;
        for q in solid_mesh(&solid,0.001).unwrap().chunks_exact(9){
            let p=|i|Vector3::new(q[i] as f64,q[i+1] as f64,q[i+2] as f64);
            let (a,b,c)=(p(0),p(3),p(6));
            area+=(b-a).cross(c-a).magnitude()/2.;
            volume+=a.dot(b.cross(c))/6.;
        }
        let pi=std::f64::consts::PI;
        assert!((area-(127.9+12.8*pi)).abs()<0.06,"area {area}");
        assert!((volume-(48.65+5.8*pi)).abs()<0.06,"volume {volume}");
    }

    #[cfg(feature = "step-import")]
    #[test]
    fn exact_transverse_cut_keeps_one_closed_body() {
        let p=|points:Vec<[f64;3]>,z:f64|Prism{
            loops:vec![points.into_iter().map(|from|Segment{from,via:None}).collect()],
            sweep:[0.,0.,z],tolerance:0.001,revolve:None,pocket:None,pads:None,slab:None,csg:None,bevel:None,slots:vec![],
        };
        let mut stock=p(vec![[0.,0.,0.],[4.,0.,0.],[4.,4.,0.],[0.,4.,0.]],2.);
        let blank=p(vec![[0.,0.,0.],[4.,0.,0.],[4.,4.,0.],[0.,4.,0.]],2.);
        let cutter=p(vec![[-1.,-1.,-0.5],[2.,-1.,-0.5],[-1.,2.,-0.5]],3.);
        stock.csg=Some(Csg{start:Box::new(blank),steps:vec![CsgStep{tool:Box::new(cutter),add:false}]});
        let out=prism_solid(&stock).unwrap();
        let volume=solid_mesh(&out,0.001).unwrap().chunks_exact(9).map(|q|{
            let p=|i|Vector3::new(q[i] as f64,q[i+1] as f64,q[i+2] as f64);
            p(0).dot(p(3).cross(p(6)))/6.
        }).sum::<f64>();
        assert!((volume-31.).abs()<0.01,"volume {volume}");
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
            sweep: [0.,0.,1.], tolerance: 0.01, pocket: None, pads:None,slab:None,csg:None,slots:vec![],bevel:None, revolve: Some(Revolution {
                origin: [0.,0.,0.], direction: [0.,0.,1.], radians: std::f64::consts::TAU, axis_edge: true,
            }) };
        let model = BrepModel::from_prisms(vec![p]).unwrap();
        assert_eq!(model.parts[0].0.boundaries().len(),1);
        assert!(solid_mesh(&model.parts[0].0,0.01).unwrap().len()>100);
        assert!(model.parts[0].0.face_iter().any(|f| matches!(f.surface(), truck_modeling::Surface::RevolutedCurve(_))));
    }

    #[test]
    fn rounded_revolution_uses_one_planar_disk_at_each_end() {
        let (r,f,low,high)=(2.,0.3,4.,7.);
        let mid=f*(1.-std::f64::consts::FRAC_1_SQRT_2);
        let outline=[
            ([0.,0.,low],None),([r,0.,low],None),([r,0.,high-f],Some([r-mid,0.,high-mid])),
            ([r-f,0.,high],None),([0.,0.,high],None),
        ];
        let input=Prism{loops:vec![outline.into_iter().map(|(from,via)|Segment{from,via}).collect()],
            sweep:[0.,0.,1.],tolerance:0.001,pocket:None,pads:None,slab:None,csg:None,slots:vec![],bevel:None,
            revolve:Some(Revolution{origin:[0.,0.,low],direction:[0.,0.,1.],radians:std::f64::consts::TAU,axis_edge:true})};
        let solid=prism_solid(&input).unwrap();
        assert_eq!(solid.face_iter().filter(|face| matches!(face.surface(),truck_modeling::Surface::Plane(_))).count(),2);
        let mut area=0.;
        let mut volume=0.;
        for q in solid_mesh(&solid,0.001).unwrap().chunks_exact(9){
            let p=|i|Vector3::new(q[i] as f64,q[i+1] as f64,q[i+2] as f64);
            let (a,b,c)=(p(0),p(3),p(6));
            area+=(b-a).cross(c-a).magnitude()/2.;
            volume+=a.dot(b.cross(c))/6.;
        }
        let pi=std::f64::consts::PI;
        let s=r-f;
        let h=high-low-f;
        let expected_area=pi*(r*r+s*s)+2.*pi*r*h+2.*pi*f*(s*pi/2.+f);
        let expected_volume=pi*(r*r*h+s*s*f+s*pi*f*f/2.+2.*f*f*f/3.);
        assert!((area-expected_area).abs()<0.06,"area {area} expected {expected_area}");
        assert!((volume-expected_volume).abs()<0.06,"volume {volume} expected {expected_volume}");
    }

    #[cfg(feature = "step-import")]
    #[test]
    fn imported_cavity_subtracts_its_volume_and_stays_one_body() {
        let cube = |a:f64,b:f64| Prism {
            loops:vec![[[a,a,a],[b,a,a],[b,b,a],[a,b,a]].into_iter()
                .map(|from| Segment {from,via:None}).collect()],
            sweep:[0.,0.,b-a],tolerance:0.01,revolve:None,pocket:None,pads:None,slab:None,csg:None,slots:vec![],bevel:None,
        };
        let outer=prism_solid(&cube(0.,10.)).unwrap().into_boundaries().remove(0);
        let inner=prism_solid(&cube(2.,4.)).unwrap().into_boundaries().remove(0);
        let model=BrepModel {parts:vec![(Solid::new(vec![outer,inner]),0.01)],can_export:true,imports:vec![],trimmed_imports:vec![]};
        let mut step=model.export_step().unwrap();
        assert!(step.contains("ORIENTED_CLOSED_SHELL"));
        step=step.lines().map(|line| if line.contains("ORIENTED_CLOSED_SHELL") {
            line.replace(".T.",".F.")
        } else {line.to_owned()}).collect::<Vec<_>>().join("\n");
        let imported=imported_solids(&step).unwrap();
        assert_eq!(imported.len(),1);
        assert_eq!(imported[0].0.len(),2);
        let volume=|mesh:&[f32]| mesh.chunks_exact(9).map(|t|(
            t[0]*(t[4]*t[8]-t[5]*t[7])+t[1]*(t[5]*t[6]-t[3]*t[8])+t[2]*(t[3]*t[7]-t[4]*t[6])
        )/6.).sum::<f32>();
        let v=imported[0].0.iter().map(|(shell,periodic,_)|volume(&step_display(shell,*periodic).unwrap())).sum::<f32>();
        assert!((v.abs()-992.).abs()<0.01, "signed volume: {v}");
    }

    #[cfg(feature = "step-import")]
    #[test]
    fn explicit_trim_import_reads_analytic_round_hole_and_meshes_a_solid() {
        let original = BrepModel::from_prisms(vec![disk(0.01)]).unwrap();
        let solid = trimmed_step::read(&original.export_step().unwrap()).unwrap();
        assert_eq!(solid.len(),1);
        let mut events=Vec::new();
        let mesh=solid[0].display(|e|events.push((e.stage,e.shell,e.faces,e.triangles))).unwrap();
        assert_eq!(mesh,solid[0].display(|_|{}).unwrap());
        assert_eq!(events.iter().map(|e|e.0).collect::<Vec<_>>(),[
            "triangulation:start","triangulation:end","polygon:start","polygon:end","packing:start","packing:end",
        ]);
        assert!(events.iter().all(|e|e.1==0 && e.2>0));
        assert_eq!(events.last().unwrap().3,mesh.len()/9);
        assert!(mesh.len()>36 && mesh.len()%9==0);
        let volume=mesh.chunks_exact(9).map(|t|(
            t[0]*(t[4]*t[8]-t[5]*t[7])+t[1]*(t[5]*t[6]-t[3]*t[8])+t[2]*(t[3]*t[7]-t[4]*t[6])
        )/6.).sum::<f32>().abs();
        assert!((volume-480.*std::f32::consts::PI).abs()<4., "volume {volume}");
    }

}
