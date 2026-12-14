//! Mesh a certified UV rim using its exact caller-provided 3D preview samples.
//! No shared edge positions are chosen or changed here.
use crate::ruled_certificate::{KnotSpan,Sample,verify_packed_mm};
use spade::{ConstrainedDelaunayTriangulation,HasPosition,Point2,Triangulation};
use std::collections::{BTreeMap,BTreeSet};

type Triangle=[usize;3];

struct Indexed {
    uv:Point2<f64>,
    id:usize,
}
impl HasPosition for Indexed {
    type Scalar=f64;
    fn position(&self)->Point2<f64> {self.uv}
}

#[derive(Debug)]
pub(super) struct SurfaceMesh {
    pub points:Vec<[f64;3]>,
    pub triangles:Vec<Triangle>,
    pub displacement:f64,
}

fn edge(a:usize,b:usize)->(usize,usize) {(a.min(b),a.max(b))}
fn width(rim:&[Sample],v:f64)->Option<(f64,f64)> {
    let mut x=[0.;2];
    let mut n=0;
    for (a,b) in rim.iter().zip(rim.iter().cycle().skip(1)) {
        if a.t.min(b.t)<=v && v<a.t.max(b.t) {
            if n==2 {return None;}
            x[n]=a.u+(b.u-a.u)*(v-a.t)/(b.t-a.t);
            n+=1;
        }
    }
    (n==2).then_some((x[0].min(x[1]),x[0].max(x[1])))
}

/// Each requested v row has one open interval inside this rim. More complex
/// trims are refused. Fails closed on crossed constraints, missing/extra edge
/// uses or any triangle whose interior bound exceeds the physical budget.
pub(super) fn triangulate(
    spans:&[KnotSpan], rim:&[Sample], axes:[f64;2], grid:[usize;2], tolerance:f64,
    evaluate:impl Fn(f64,f64)->Option<[f64;3]>,
) -> Option<SurfaceMesh> {
    let [rows,columns]=grid;
    if rim.len()<3 || rim.len()>2048 || !(2..=180).contains(&rows) ||
       !(2..=80).contains(&columns) || !axes.iter().all(|v|v.is_finite()&&*v>0.) ||
       !tolerance.is_finite() || tolerance<=0. ||
       rim.iter().any(|v|!v.u.is_finite()||!v.t.is_finite()||v.mesh.iter().any(|x|!x.is_finite()))
    {return None;}
    let signed_area=rim.iter().zip(rim.iter().cycle().skip(1))
        .map(|(a,b)|a.u*b.t-b.u*a.t).sum::<f64>()*0.5;
    if signed_area.abs()<=1e-14 {return None;}
    let minimum=rim.iter().map(|p|p.t).reduce(f64::min)?;
    let maximum=rim.iter().map(|p|p.t).reduce(f64::max)?;
    let mut surface=rim.to_vec();
    let mut mesh=ConstrainedDelaunayTriangulation::<Indexed>::new();
    let uv=|x:Sample|Point2::new(axes[0]*x.u,axes[1]*(x.t-minimum));
    let mut handles=Vec::new();
    for (i,p) in rim.iter().enumerate() {
        let handle=mesh.insert(Indexed{uv:uv(*p),id:i}).ok()?;
        if mesh.num_vertices()!=i+1 {return None;}
        handles.push(handle);
    }
    let rim_edges:BTreeSet<_>=(0..rim.len()).map(|i|edge(i,(i+1)%rim.len())).collect();
    for i in 0..rim.len() {
        let (a,b)=(handles[i],handles[(i+1)%rim.len()]);
        if !mesh.can_add_constraint(a,b) {return None;}
        mesh.add_constraint(a,b);
        if !mesh.exists_constraint(a,b) {return None;}
    }
    for j in 1..rows {
        let v=minimum+(maximum-minimum)*(j as f64/rows as f64);
        let (a,b)=width(rim,v)?;
        let n=((b-a)*columns as f64).floor() as usize;
        for i in 1..n {
            let u=a+(b-a)*i as f64/n as f64;
            let sample=Sample{u,t:v,mesh:evaluate(u,v)?};
            let id=surface.len();
            mesh.insert(Indexed{uv:uv(sample),id}).ok()?;
            if mesh.num_vertices()!=id+1 {return None;}
            surface.push(sample);
        }
    }
    let mut triangles=Vec::new();
    let mut incidence=BTreeMap::new();
    let mut covered=0.;
    let mut displacement=0_f64;
    for f in mesh.inner_faces() {
        let mut ids=f.vertices().map(|v|v.data().id);
        let [a,b,c]=ids.map(|i|surface[i]);
        let (u,v)=((a.u+b.u+c.u)/3.,(a.t+b.t+c.t)/3.);
        let Some((lo,hi))=width(rim,v) else {continue};
        if u<=lo||u>=hi {continue;}
        let area=((b.u-a.u)*(c.t-a.t)-(c.u-a.u)*(b.t-a.t))*0.5;
        if area.abs()<=1e-15 {return None;}
        if area.signum()!=signed_area.signum(){ids.swap(1,2);}
        for i in 0..3 {
            *incidence.entry(edge(ids[i],ids[(i+1)%3])).or_insert(0_u32)+=1;
        }
        let src=ids.map(|i|surface[i]);
        let measured=verify_packed_mm(spans,src,src.map(|s|s.mesh.map(|x|x as f32)),tolerance)?;
        displacement=displacement.max(measured);
        covered+=area.abs();
        triangles.push(ids);
    }
    if triangles.is_empty() || (covered-signed_area.abs()).abs()>signed_area.abs()*1e-8 ||
       incidence.iter().any(|(e,n)|if rim_edges.contains(e) {*n!=1} else {*n!=2}) ||
       rim_edges.iter().any(|e|!incidence.contains_key(e)) {return None;}
    Some(SurfaceMesh{points:surface.into_iter().map(|s|s.mesh).collect(),triangles,displacement})
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ruled_certificate::Span;
    #[test]
    fn constrained_rim_is_preserved_and_excess_input_offset_refuses() {
        let span=KnotSpan{start:0.,end:1.,surface:Span{
            low:std::array::from_fn(|i|[0.,i as f64/3.,0.]),
            high:std::array::from_fn(|i|[1.,i as f64/3.,0.]),
        }};
        let mut rim=[(0.,0.),(1.,0.),(1.,1.),(0.,1.)]
            .map(|(u,t)|Sample{u,t,mesh:[u,t,0.]});
        let run=|rim:&[Sample]|triangulate(&[span],rim,[1.,1.],[16,8],0.004,
             |u,t|Some([u,t,0.]));
        let m=run(&rim).unwrap();
        assert_eq!(m.points[..4],rim.map(|p|p.mesh));
        assert!(m.displacement<1e-6 && m.triangles.len()>50);
        rim[0].mesh[2]=0.00421;
        assert!(run(&rim).is_none());
    }
}
