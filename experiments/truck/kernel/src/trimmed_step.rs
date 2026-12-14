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
    /// Identify whether the current mesher kept the shared edge samples on
    /// either incident face. Diagnostic only; never edits a mesh or sends a body.
    pub fn edge_diagnostics(&self, face_index:usize) -> Result<Vec<f64>,String> {
        let [shell]=self.boundaries.as_slice() else {return Err("Expected one shell for inspection".into())};
        let m=shell.robust_triangulation(0.004/self.millimetres_per_unit);
        if face_index>=196608 {
            if self.millimetres_per_unit!=1. || self.placement.is_some() {
                return Err("Paired ruled replay requires unplaced millimetre geometry".into());
            }
            let patches=crate::ruled_pair::patches(shell,&m.edges,face_index-196608,
                 |i|m.faces.get(i).and_then(|f|f.surface.as_ref()))?;
            let mut out=Vec::new();
            for (id,p) in patches {
                let tris=p.faces().triangle_iter();
                let mut area=0.;
                let mut volume=0.;
                let sign=if m.faces[id].orientation {1.} else {-1.};
                for tri in tris {
                    let [a,b,c]=tri.map(|v| {
                        let p=p.positions()[v.pos];
                        [p.x,p.y,p.z].map(|x|f64::from(x as f32))
                    });
                    let [x,y,z]=std::array::from_fn(|i|b[i]-a[i]);
                    let [u,v,w]=std::array::from_fn(|i|c[i]-a[i]);
                    let normal=[y*w-z*v,z*u-x*w,x*v-y*u];
                    area+=normal[0].hypot(normal[1]).hypot(normal[2])*0.5;
                    volume+=sign*(a[0]*normal[0]+a[1]*normal[1]+a[2]*normal[2])/6.;
                }
                out.extend([id as f64,area,volume]);
            }
            return Ok(out);
        }
        if face_index>=131072 {
            if self.millimetres_per_unit!=1. || self.placement.is_some() {
                return Err("Ruled preview replay requires unplaced millimetre geometry".into());
            }
            return crate::ruled_candidate::replay(shell,&m.edges,face_index-131072);
        }
        if face_index>=65536 {
            // Explicit QA selector. This changes neither body meshes nor edge samples.
            return self.corner_diagnostics(shell,&m,face_index-65536);
        }
        let face=m.faces.get(face_index).ok_or("Unknown face index")?;
        let mm=self.millimetres_per_unit;
        let mut out=Vec::new();
        let indices:std::collections::BTreeSet<_>=face.boundaries.iter().flatten().map(|u|u.index).collect();
        for index in indices {
            let peers:Vec<_>=m.faces.iter().enumerate().filter(|(fi,f)|*fi!=face_index &&
                f.boundaries.iter().flatten().any(|e|e.index==index)).collect();
            let [(neighbor_id,neighbor)]=peers.as_slice() else {return Err("Expected one neighboring face".into())};
            let other=neighbor.surface.as_ref().ok_or("Neighbor has no preview")?;
            let this=face.surface.as_ref().ok_or("Face has no preview")?;
            let edge=m.edges.get(index).ok_or("Unknown shared edge")?;
            if edge.curve.0.len()>1024 ||
                (this.positions().len()+other.positions().len()) * edge.curve.0.len()>30_000_000 {
                return Err("Shared edge inspection exceeds its diagnostic budget".into());
            }
            let nearest=|p:monstertruck_io::step::load::step_geometry::Point3,
                         geom:&monstertruck_io::step::load::step_geometry::PolygonMesh| {
                geom.positions().iter().map(|q|((p.x-q.x).hypot(p.y-q.y)).hypot(p.z-q.z))
                   .fold(f64::INFINITY,f64::min)*mm
            };
            out.extend([index as f64,*neighbor_id as f64,edge.curve.0.len() as f64]);
            for &p in &edge.curve.0 {
                out.extend([p.x*mm,p.y*mm,p.z*mm,nearest(p,this),nearest(p,other)]);
            }
        }
        Ok(out)
    }

    fn corner_diagnostics(
        &self, shell:&StepCompressedTrimmedShell,
        m:&<StepCompressedTrimmedShell as RobustMeshableShape>::MeshedShape, face_index:usize,
    )->Result<Vec<f64>,String> {
        use std::collections::BTreeSet;
        let face=shell.faces.get(face_index).ok_or("Unknown face index")?;
        let mm=self.millimetres_per_unit;
        let mut corners=BTreeSet::new();
        for edge in face.boundaries.iter().flatten() {
            let (a,b)=shell.edges.get(edge.index).ok_or("Unknown edge")?.vertices;
            corners.extend([a,b]);
        }
        if corners.len()>8 || shell.faces.len()>4096 {return Err("Corner trace budget exceeded".into());}
        let mut out=Vec::new();
        for corner in corners {
            let p=shell.vertices[corner];
            for (fi,f) in shell.faces.iter().enumerate() {
                let incident:Vec<_>=f.boundaries.iter().flatten().filter(|use_|{
                    let (a,b)=shell.edges[use_.index].vertices; a==corner || b==corner
                }).collect();
                if incident.is_empty() || fi==face_index {continue;}
                let polygon=m.faces[fi].surface.as_ref().ok_or("Incident face has no preview")?;
                if polygon.positions().len()>30000 || polygon.faces().triangle_iter().len()>60000 {
                    return Err("Corner face exceeds trace budget".into());
                }
                let triangles:Vec<_>=polygon.faces().triangle_iter().map(|tri|tri.map(|v|v.pos)).collect();
                let mut segments=BTreeMap::<(usize,usize),usize>::new();
                for [a,b,c] in triangles.iter().copied() {
                    for (i,j) in [(a,b),(b,c),(c,a)] {
                        *segments.entry((i.min(j),i.max(j))).or_default()+=1;
                    }
                }
                let boundary:Vec<_>=segments.iter().filter(|(_,count)|**count==1).map(|(&e,_)|e).collect();
                let mut endpoint_ids=BTreeSet::new();
                for use_ in incident {
                    let source=&shell.edges[use_.index];
                    let other=if source.vertices.0==corner {source.vertices.1} else {source.vertices.0};
                    let q=shell.vertices[other];
                    let points=&m.edges[use_.index].curve.0;
                    let diff=|a:monstertruck_io::step::load::step_geometry::Point3,
                               b:monstertruck_io::step::load::step_geometry::Point3|
                        (a.x-b.x).hypot(a.y-b.y).hypot(a.z-b.z)*mm;
                    let a=*points.first().ok_or("Empty preview curve")?;
                    let b=*points.last().ok_or("Empty preview curve")?;
                    let direct=diff(a,p)<0.0025 && diff(b,q)<0.0025;
                    let reverse=diff(a,q)<0.0025 && diff(b,p)<0.0025;
                    let seed=if direct!=reverse && points.len()>=3 {
                        Some(points[if direct {1} else {points.len()-2}])
                    } else {None};
                    let mut choices=Vec::new();
                    for &(i,j) in &boundary {
                        let uv=polygon.positions();
                        for (a0,b0) in [(i,j),(j,i)] {
                            let (a,b)=(uv[a0],uv[b0]);
                            let linked=if points.len()==2 && direct!=reverse {diff(b,q)<0.0025}
                                else {seed.is_some_and(|s|diff(b,s)<1e-8)};
                            if diff(a,p)<0.0025 && linked {
                                choices.push([a0 as f64,b0 as f64,a.x*mm,a.y*mm,a.z*mm,diff(a,p)]);
                                endpoint_ids.insert(a0);
                            }
                        }
                    }
                    out.extend([corner as f64,fi as f64,use_.index as f64,points.len() as f64,
                        choices.len() as f64,p.x*mm,p.y*mm,p.z*mm]);
                    out.extend(choices.into_iter().flatten());
                }
                let ids:Vec<_>=endpoint_ids.into_iter().collect();
                for (i,&u) in ids.iter().enumerate() {
                    for &v in &ids[i+1..] {
                        let touching=triangles.iter().filter(|t|t.contains(&u)&&t.contains(&v)).count();
                        out.extend([corner as f64,fi as f64,-1.,u as f64,v as f64,touching as f64,0.,0.]);
                    }
                }
            }
        }
        Ok(out)
    }

    /// One row per original face, ordered as in the compressed shell:
    /// shell, face index, triangle count, area, oriented area vector, signed volume.
    pub fn face_metrics(&self) -> Result<Vec<f64>,String> {
        let mut rows=Vec::new();
        let mm=self.millimetres_per_unit;
        for (shell_index,shell) in self.boundaries.iter().enumerate() {
            let mut m=shell.robust_triangulation(0.004/mm);
            repair_stepped_previews(shell,&mut m,0.004/mm,mm);
            if mm==1. && self.placement.is_none(){repair_ruled_previews(shell,&mut m)?;}
            for (face_index,face) in m.faces.iter().enumerate() {
                let p=face.surface.as_ref().ok_or("Missing tessellated face")?;
                let triangles=p.faces().triangle_iter();
                let count=triangles.len();
                let mut area=0.0;
                let mut flux=[0.;3];
                let mut volume=0.0;
                let orientation=if face.orientation {1.0} else {-1.0};
                for vertices in triangles {
                    let [a,b,c]=vertices.map(|v| {
                        let p=p.positions()[v.pos];
                        [p.x*mm,p.y*mm,p.z*mm]
                    });
                    let [u,v,w]=std::array::from_fn(|i|b[i]-a[i]);
                    let [x,y,z]=std::array::from_fn(|i|c[i]-a[i]);
                    let normal=[v*z-w*y,w*x-u*z,u*y-v*x];
                    area+=normal[0].hypot(normal[1]).hypot(normal[2])*0.5;
                    for i in 0..3 {
                        flux[i]+=normal[i]*0.5*orientation;
                        volume+=a[i]*normal[i]*orientation/6.;
                    }
                }
                rows.extend([shell_index as f64,face_index as f64,count as f64,area,flux[0],flux[1],flux[2],volume]);
            }
        }
        Ok(rows)
    }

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
