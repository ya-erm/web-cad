//! Exact STEP trim curves can rescue a periodic face where the original
//! reader tries to infer the trim by projecting a 3D edge onto the surface.
use crate::step_occurrences::{self, Pose};
use monstertruck_io::step::load::{convert::StepCompressedTrimmedShell, Table};
use monstertruck_meshing::tessellation::{MeshedShape, RobustMeshableShape};
use std::{collections::BTreeMap, rc::Rc};

/// Display-only stages; indices refer to the unmodified imported shell order.
pub(super) struct DisplayStage {
    pub stage: &'static str,
    pub shell: usize,
    pub faces: usize,
    pub triangles: usize,
}

pub(super) struct TrimmedImport {
    boundaries: Rc<Vec<StepCompressedTrimmedShell>>,
    placement: Option<Pose>,
    millimetres_per_unit: f64,
}
fn repair_stepped_previews(shell:&StepCompressedTrimmedShell, m:&mut <StepCompressedTrimmedShell as RobustMeshableShape>::MeshedShape, tolerance:f64, mm:f64) -> usize {
    let mut repaired=0;
    for (i,f) in m.faces.iter_mut().enumerate() {
        if let Some(mesh)=crate::cyl_zipper::stepped_preview(shell,i,&m.edges,tolerance,mm) {
            f.surface=Some(mesh);
            repaired+=1;
        }
    }
    repaired
}
/// At this stage the source STEP is already exact Rust B-Rep. A repair
/// affects a single unplaced millimetre preview shell only, and the complete
/// set of disjoint seam/corner edits is verified before modifying its mesh.
fn repair_ruled_previews(
    shell:&StepCompressedTrimmedShell,
    m:&mut <StepCompressedTrimmedShell as RobustMeshableShape>::MeshedShape,
)->Result<usize,String> {
    let area=|p:&monstertruck_io::step::load::step_geometry::PolygonMesh|{
        p.faces().triangle_iter().map(|tri|{
            let [a,b,c]=tri.map(|v|p.positions()[v.pos]);
            let (x,y,z)=(b.x-a.x,b.y-a.y,b.z-a.z);
            let (u,v,w)=(c.x-a.x,c.y-a.y,c.z-a.z);
            (y*w-z*v).hypot(z*u-x*w).hypot(x*v-y*u)*0.5
        }).sum::<f64>()
    };
    let mut suspects=Vec::new();
    for (i,f) in shell.faces.iter().enumerate() {
        let [rim]=f.boundaries.as_slice() else {continue;};
        if rim.len()!=4 {continue;}
        let Some(old)=m.faces[i].surface.as_ref() else {continue;};
        let Some(s)=crate::ruled_surface::Ruled::from_surface(&f.surface) else {continue;};
        let Some(upper)=s.area_upper() else {continue;};
        // Generous extra margin skips marginal differences due to the
        // legacy approximation and triggers this specialized work only
        // on obviously invalid triangulation.
        if area(old)>upper*1.25 {suspects.push(i);}
    }
    if suspects.len()>8{return Err("Too many suspect ruled previews".into());}
    let mut pending=BTreeMap::new();
    for &i in &suspects {
        let patches=crate::ruled_pair::patches(shell,&m.edges,i,
            |n|m.faces.get(n).and_then(|f|f.surface.as_ref()))?;
        for (f,p) in patches {
            if pending.insert(f,p).is_some() {return Err("Overlapping paired ruled previews".into());}
        }
    }
    for (f,p) in pending {m.faces[f].surface=Some(p);}
    Ok(suspects.len())
}

impl TrimmedImport {
    pub fn display(&self, mut trace: impl FnMut(DisplayStage)) -> Result<Vec<f32>,String> {
        let mut mesh=Vec::new();
        for (index, shell) in self.boundaries.iter().enumerate() {
            let mut mark=|stage,triangles|trace(DisplayStage {stage,shell:index,faces:shell.faces.len(),triangles});
            mark("triangulation:start",0);
            let tol=0.004 / self.millimetres_per_unit;
            let mut m=shell.robust_triangulation(tol);
            let repaired=repair_stepped_previews(shell,&mut m,tol,self.millimetres_per_unit);
            mark("triangulation:end",0);
            if repaired>0 {mark("stepped-patches",repaired);}
            if self.millimetres_per_unit==1. && self.placement.is_none() {
                let ruled=repair_ruled_previews(shell,&mut m)?;
                if ruled>0 {mark("ruled-patches",ruled);}
            }
            if m.faces.iter().any(|f|f.surface.is_none()) {
                return Err("A STEP face with an explicit trim could not be tessellated".into());
            }
            mark("polygon:start",0);
            let p=m.to_polygon();
            let triangles=p.faces().triangle_iter();
            let triangle_count=triangles.len();
            mark("polygon:end",triangle_count);
            if triangles.len()>1_000_000 || mesh.len()+triangles.len()*9>16_777_216 {
                return Err("STEP trimmed display buffer is too large".into());
            }
            mark("packing:start",triangle_count);
            for tri in triangles {
                for vertex in tri {
                    let q=p.positions()[vertex.pos];
                    if [q.x,q.y,q.z].iter().any(|x|!x.is_finite()||x.abs()>1e9) {
                        return Err("Non-finite or unbounded STEP vertex".into());
                    }
                    let mm=self.millimetres_per_unit;
                    if [q.x,q.y,q.z].iter().any(|x| (x*mm).abs()>1e9) {
                        return Err("STEP vertex exceeds millimetre bounds".into());
                    }
                    mesh.extend([(q.x*mm) as f32,(q.y*mm) as f32,(q.z*mm) as f32]);
                }
            }
            mark("packing:end",triangle_count);
        }
        if mesh.is_empty() {return Err("No complete STEP triangles".into());}
        if let Some(p)=self.placement { p.apply(&mut mesh)?; }
        Ok(mesh)
    }
}

pub(super) fn read(step:&str) -> Result<Vec<TrimmedImport>,String> {
    if step.len()>5_000_000 {return Err("STEP resource exceeds the experimental limit".into());}
    let upper:String=step.chars().filter(|c| !c.is_ascii_whitespace()).collect::<String>().to_ascii_uppercase();
    let legacy_mm=upper.contains("SI_UNIT(.MILLI.,.METRE.)")
        && upper.matches(",.METRE.)").count()==upper.matches("SI_UNIT(.MILLI.,.METRE.)").count();
    if !upper.starts_with("ISO-10303-21;") ||
        ["OPEN_SHELL(", "FACETED_BREP(", "SHELL_BASED_SURFACE_MODEL(",
         "CONVERSION_BASED_UNIT("].iter().any(|s|upper.contains(s)) {
        return Err("Unsupported STEP units, placements or non-solid models".into());
    }
    use monstertruck_io::step::load::step_p21::parser;
    let mut parsed=parser::parse(step).map_err(|_|"Could not parse STEP occurrence metadata")?;
    if parsed.data.len()!=1 {return Err("Expected one STEP data section".into());}
    let rows=&parsed.data[0].entities;
    if upper.contains("MAPPED_ITEM(") && !step_occurrences::drafting_maps_only(rows) {
        return Err("Unsupported mapped solid placement".into());
    }
    let millimetres_per_unit=if legacy_mm {1.0} else {
        if upper.contains("ITEM_DEFINED_TRANSFORMATION(") || upper.contains("CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(") {
            return Err("STEP metre placements need context conversion".into());
        }
        step_occurrences::metres_from_brep_contexts(rows).map_err(|_|"Unsupported STEP solid length contexts")?;
        1000.0
    };
    let definitions=step_occurrences::solid_definitions(rows)?;
    let placement=step_occurrences::occurrences(rows)?;
    if placement.is_some() && upper.contains("BREP_WITH_VOIDS(") {
        return Err("Combined STEP placements and cavity shells are not supported".into());
    }
    let millimetres_per_unit = if millimetres_per_unit == 1000.0 && placement.is_none()
        && crate::step_mm::normalize_metre_geometry(&mut parsed.data[0].entities,
            &definitions.iter().map(|(solid,_)|*solid).collect::<Vec<_>>()) {
        1.0
    } else { millimetres_per_unit };
    let table=Table::from_data_section(&parsed.data[0]);
    if table.manifold_solid_brep.len()!=definitions.len() {
        return Err("STEP analytic solid definitions do not agree".into());
    }
    let mut solids=BTreeMap::new();
    for (id,shell) in definitions {
        let holder=table.manifold_solid_brep.get(&id).ok_or("Missing analytic solid")?;
        // Require both trim-faithful and reported topologies to account for
        // every original face. Reporting notices about nongeometry do not
        // permit a missing face, loop or solid to be ignored.
        let detailed=table.to_compressed_trimmed_solid(holder).map_err(|e|e.to_string())?;
        let (accounted,_) = table.to_compressed_solid_reported(holder).map_err(|e|e.to_string())?;
        if detailed.boundaries.is_empty() || detailed.boundaries.len()!=accounted.boundaries.len()
            || detailed.boundaries.iter().zip(accounted.boundaries).any(|(a,b)|
                a.faces.is_empty() || a.faces.len()!=b.faces.len() ||
                a.faces.iter().zip(b.faces).any(|(x,y)| x.boundaries.len()!=y.boundaries.len())) {
            return Err("Some STEP trim boundaries could not be matched".into());
        }
        solids.insert(shell,Rc::new(detailed.boundaries));
    }
    if let Some(positions)=placement {
        positions.into_iter().map(|(shell,pose)|{
            let boundaries=solids.get(&shell).ok_or("Unknown placed STEP solid")?.clone();
            Ok(TrimmedImport{boundaries,placement:Some(pose),millimetres_per_unit})
        }).collect()
    } else {
        Ok(solids.into_values().map(|boundaries|TrimmedImport{boundaries,placement:None,millimetres_per_unit}).collect())
    }
}
