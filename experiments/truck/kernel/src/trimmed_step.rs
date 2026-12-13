//! Exact STEP trim curves can rescue a periodic face where the original
//! reader tries to infer the trim by projecting a 3D edge onto the surface.
use crate::step_occurrences::{self, Pose};
use monstertruck_io::step::load::{convert::StepCompressedTrimmedShell, Table};
use monstertruck_meshing::tessellation::{MeshedShape, RobustMeshableShape};
use std::{collections::BTreeMap, rc::Rc};

pub(super) struct TrimmedImport {
    boundaries: Rc<Vec<StepCompressedTrimmedShell>>,
    placement: Option<Pose>,
}
impl TrimmedImport {
    pub fn display(&self) -> Result<Vec<f32>,String> {
        let mut mesh=Vec::new();
        for shell in self.boundaries.iter() {
            let m=shell.robust_triangulation(0.004);
            if m.faces.iter().any(|f|f.surface.is_none()) {
                return Err("A STEP face with an explicit trim could not be tessellated".into());
            }
            let p=m.to_polygon();
            let triangles=p.faces().triangle_iter();
            if triangles.len()>1_000_000 || mesh.len()+triangles.len()*9>16_777_216 {
                return Err("STEP trimmed display buffer is too large".into());
            }
            for tri in triangles {
                for vertex in tri {
                    let q=p.positions()[vertex.pos];
                    if [q.x,q.y,q.z].iter().any(|x|!x.is_finite()||x.abs()>1e9) {
                        return Err("Non-finite or unbounded STEP vertex".into());
                    }
                    mesh.extend([q.x as f32,q.y as f32,q.z as f32]);
                }
            }
        }
        if mesh.is_empty() {return Err("No complete STEP triangles".into());}
        if let Some(p)=self.placement { p.apply(&mut mesh)?; }
        Ok(mesh)
    }
}

pub(super) fn read(step:&str) -> Result<Vec<TrimmedImport>,String> {
    if step.len()>5_000_000 {return Err("STEP resource exceeds the experimental limit".into());}
    let upper:String=step.chars().filter(|c| !c.is_ascii_whitespace()).collect::<String>().to_ascii_uppercase();
    if !upper.starts_with("ISO-10303-21;") || !upper.contains("SI_UNIT(.MILLI.,.METRE.)")
        || upper.matches(",.METRE.)").count()!=upper.matches("SI_UNIT(.MILLI.,.METRE.)").count()
        || ["MAPPED_ITEM(", "OPEN_SHELL(", "FACETED_BREP(", "SHELL_BASED_SURFACE_MODEL(",
            "CONVERSION_BASED_UNIT('INCH'", "CONVERSION_BASED_UNIT('FOOT'"].iter().any(|s|upper.contains(s)) {
        return Err("Unsupported STEP units, placements or non-solid models".into());
    }
    use truck_stepio::r#in::ruststep::parser;
    let parsed=parser::parse(step).map_err(|_|"Could not parse STEP occurrence metadata")?;
    if parsed.data.len()!=1 {return Err("Expected one STEP data section".into());}
    let rows=&parsed.data[0].entities;
    let definitions=step_occurrences::solid_definitions(rows)?;
    let placement=step_occurrences::occurrences(rows)?;
    if placement.is_some() && upper.contains("BREP_WITH_VOIDS(") {
        return Err("Combined STEP placements and cavity shells are not supported".into());
    }
    let table=Table::from_step(step).map_err(|e|e.to_string())?;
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
            Ok(TrimmedImport{boundaries,placement:Some(pose)})
        }).collect()
    } else {
        Ok(solids.into_values().map(|boundaries|TrimmedImport{boundaries,placement:None}).collect())
    }
}
