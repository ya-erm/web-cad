//! Diagnostic replay of the bounded ruled patch from the importer's own
//! directed, ordered edge samples. No production face is replaced here.
use crate::{
    ruled_certificate::Sample, ruled_mesh::{self,SurfaceMesh},
    ruled_projection::{self,Projection}, ruled_surface::Ruled,
};
use monstertruck_io::step::load::{
    convert::StepCompressedTrimmedShell,
    step_geometry::{Point3,PolylineCurve},
};
use monstertruck_topology::compress::CompressedEdge;

type Point = [f64;3];
fn array(p:Point3)->Point {[p.x,p.y,p.z]}
fn minus(a:Point,b:Point)->Point {std::array::from_fn(|i|a[i]-b[i])}
fn norm(v:Point)->f64 {v[0].hypot(v[1]).hypot(v[2])}

pub(super) fn replay(
    shell:&StepCompressedTrimmedShell, shared:&[CompressedEdge<PolylineCurve<Point3>>],
    face_index:usize,
)->Result<Vec<f64>,String> {
    let face=shell.faces.get(face_index).ok_or("Unknown ruled face")?;
    let [wire]=face.boundaries.as_slice() else { return Err("Ruled candidate needs one wire".into()); };
    if wire.len()!=4 {return Err("Ruled candidate needs a four-edge wire".into());}
    let ruled=Ruled::from_surface(&face.surface).ok_or("Unsupported ruled face support")?;
    let start=ruled.spans.first().ok_or("No ruled knot spans")?.start;
    let end=ruled.spans.last().ok_or("No ruled knot spans")?.end;
    let range=end-start;
    let eval=|u,t|ruled.evaluate(u,t).ok_or("Invalid ruled surface evaluation");
    let arms=(0..=16).map(|i| {
        let v=start+range*(i as f64/16.);
        Some(norm(minus(ruled.evaluate(0.,v)?,ruled.evaluate(1.,v)?)))
    }).collect::<Option<Vec<_>>>().ok_or("Could not measure ruled rails")?;
    let u_scale=1.2*arms.into_iter().fold(0.,f64::max);
    let v_scale=1.2*(0..16).map(|i|{
        let v=start+range*(i as f64/16.);
        let w=start+range*((i+1) as f64/16.);
        Some(16./range*norm(minus(ruled.evaluate(0.5,w)?,ruled.evaluate(0.5,v)?)))
    }).collect::<Option<Vec<_>>>().ok_or("Could not measure ruled axis")?
        .into_iter().fold(0.,f64::max);
    let mut rim=Vec::new();
    let mut adjustments=Vec::new();
    let mut first_vertex=None;
    let mut previous_end=None;
    for use_ in wire {
        let edge=shared.get(use_.index).ok_or("Missing sampled edge")?;
        if edge.vertices!=shell.edges.get(use_.index).ok_or("Missing exact edge")?.vertices {
            return Err("STEP and preview edge IDs do not agree".into());
        }
        let (a,b)=edge.vertices;
        if a==b || !(3..=128).contains(&edge.curve.0.len()) {return Err("Unexpected ruled edge sample count".into());}
        let (entry,exit)=if use_.orientation {(a,b)} else {(b,a)};
        if previous_end.is_some_and(|end|end!=entry) {return Err("Open ordered topological rim".into());}
        previous_end=Some(exit);
        first_vertex.get_or_insert(entry);
        let first=array(shell.vertices[entry]);
        let last=array(shell.vertices[exit]);
        let size=edge.curve.0.len();
        let endpoints=[array(edge.curve.0[0]),array(edge.curve.0[size-1])];
        let direct=norm(minus(endpoints[0],first))<=0.0025 && norm(minus(endpoints[1],last))<=0.0025;
        let reverse=norm(minus(endpoints[1],first))<=0.0025 && norm(minus(endpoints[0],last))<=0.0025;
        if direct==reverse {return Err("Cannot associate sampled edge ends with topological vertices".into());}
        for i in 0..size-1 {
            let ordinal=if direct {i} else {size-1-i};
            let mut p=if i==0 {first} else {array(edge.curve.0[ordinal])};
            let Projection::Unique{u,v,distance,..}=ruled_projection::project(
                &ruled.spans,p,0.0044,range/1_048_576.,range/300.,
            ) else {return Err(format!("Uncertified projection on shared edge {} sample {ordinal}",use_.index));};
            if distance>0.00365 {
                let shift=distance-0.00365;
                if i==0 || shift>0.0007 {return Err("Ruled correction exceeds shared rim allowance".into());}
                let delta=minus(eval(u,v)?,p);
                p=std::array::from_fn(|j|p[j]+delta[j]*(shift/distance));
                adjustments.extend([use_.index as f64,ordinal as f64,shift,p[0],p[1],p[2]]);
            }
            rim.push(Sample{u,t:v,mesh:p});
        }
    }
    if first_vertex!=previous_end || rim.iter().zip(rim.iter().cycle().skip(1)).any(|(a,b)|
        (a.u-b.u).abs()>0.20 || (a.t-b.t).abs()>range*0.10) {
        return Err("Ruled edge recovery did not produce one continuous rim".into());
    }
    let SurfaceMesh{points,triangles,displacement}=ruled_mesh::triangulate(
        &ruled.spans,&rim,[u_scale,v_scale],[124,30],0.004,|u,t|ruled.evaluate(u,t),
    ).ok_or("Could not certify the ruled preview grid in final float coordinates")?;
    let area=triangles.iter().map(|tri|{
        let [a,b,c]=tri.map(|i|points[i].map(|x|f64::from(x as f32)));
        let [x,y,z]=minus(b,a);let [u,v,w]=minus(c,a);
        norm([y*w-z*v,z*u-x*w,x*v-y*u])*0.5
    }).sum::<f64>();
    let mut out=vec![rim.len() as f64,triangles.len() as f64,area,displacement,u_scale,v_scale];
    out.extend(adjustments);
    Ok(out)
}
