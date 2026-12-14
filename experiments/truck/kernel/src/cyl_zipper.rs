//! Certified periodic-strip triangulation in cylinder coordinates.
//! No vertices are created: callers can retain the original shared edge samples.
use std::collections::{BTreeMap, VecDeque};
use std::f64::consts::TAU;

const U_EPS: f64 = 1e-10;
const Z_EPS: f64 = 1e-8;
const MAX_VERTICES: usize = 4096;
const MAX_STATES: usize = 200_000;

#[derive(Clone, Copy, Debug)]
pub(super) struct Uv {
    pub angle: f64,
    pub height: f64,
}
#[derive(Clone, Copy, Debug, Eq, PartialEq)]
pub(super) enum Vertex {
    Low(usize),
    High(usize),
}

type Entry = (Uv, Vertex);
type State = (usize, usize);
type Triangle = [Vertex; 3];

fn ordered_turn(points: &[Uv], first: usize, first_angle: f64, high: bool) -> Option<Vec<Entry>> {
    let n=points.len();
    let mut lifted=first_angle;
    let mut out=Vec::with_capacity(n+1);
    for j in 0..=n {
        let i=(first+j)%n;
        if j>0 {
            let prev=(first+j-1)%n;
            let delta=(points[i].angle-points[prev].angle).rem_euclid(TAU);
            lifted+=if TAU-delta<U_EPS {0.} else {delta};
        }
        let v=if high {Vertex::High(i)} else {Vertex::Low(i)};
        out.push((Uv{angle:lifted,height:points[i].height},v));
    }
    ((lifted-first_angle-TAU).abs()<U_EPS*32.).then_some(out)
}

fn orient(a: Uv,b: Uv,c: Uv) -> f64 {
    (b.angle-a.angle)*(c.height-a.height)-(c.angle-a.angle)*(b.height-a.height)
}

/// Lower ring has exactly two vertical jumps between horizontal arcs. The
/// upper ring has constant height. Both sample rings run in increasing angle.
/// Returns CCW triangles in (angle,height), or None rather than alter a rim.
pub(super) fn zip_band(low: &[Uv], high: &[Uv], radius: f64, chord_error: f64) -> Option<Vec<Triangle>> {
    if low.len()<4 || high.len()<3 || low.len()+high.len()>MAX_VERTICES ||
       !radius.is_finite() || !chord_error.is_finite() || !(radius>chord_error && chord_error>0.) ||
       low.iter().chain(high).any(|p|!p.angle.is_finite()||!p.height.is_finite()) {return None;}
    let cap=high[0].height;
    if high.iter().any(|p|(p.height-cap).abs()>Z_EPS) ||
       low.iter().any(|p|cap-p.height<=Z_EPS) {return None;}
    let angular_limit=2.*(1.-chord_error/radius).acos();
    if !(angular_limit>U_EPS) {return None;}
    let high_low=low.iter().map(|p|p.height).reduce(f64::max)?;
    // Start the artificial seam away from either vertical edge, on the high
    // plateau so that the initial diagonal cannot cross the lower boundary.
    let first=(0..low.len()).find(|&i| {
        let before=(i+low.len()-1)%low.len();
        let after=(i+1)%low.len();
        [i,before,after].into_iter().all(|j|(low[j].height-high_low).abs()<=Z_EPS)
    })?;
    let start=low[first].angle.rem_euclid(TAU);
    let (top_first,delta)=high.iter().enumerate().map(|(i,p)|(i,(start-p.angle).rem_euclid(TAU)))
        .min_by(|a,b|a.1.total_cmp(&b.1))?;
    let lo=ordered_turn(low,first,start,false)?;
    let hi=ordered_turn(high,top_first,start-delta,true)?;
    let mut vertical:Option<(f64,f64)>=None;
    let mut jumps=0;
    let mut bands=Vec::<(f64,f64,f64)>::new();
    for pair in lo.windows(2) {
        let (a,b)=(pair[0].0,pair[1].0);
        let width=b.angle-a.angle;
        let rise=(b.height-a.height).abs();
        if width<=U_EPS {
            if rise<=Z_EPS {return None;}
            let direction=(b.height-a.height).signum();
            if let Some((prev_angle,prev_direction))=vertical {
                if (prev_angle-a.angle).abs()>U_EPS || prev_direction!=direction {return None;}
            } else {
                jumps+=1;
                vertical=Some((a.angle,direction));
            }
        } else {
            vertical=None;
            if rise>Z_EPS || width>angular_limit {return None;}
            let last=bands.last_mut();
            if let Some(last)=last.filter(|last|(last.2-a.height).abs()<=Z_EPS) {last.1=b.angle;}
            else {bands.push((a.angle,b.angle,a.height));}
        }
    }
    if jumps!=2 || bands.len()!=3 ||
       hi.windows(2).any(|p| {let w=p[1].0.angle-p[0].0.angle; w<=U_EPS||w>angular_limit}) {return None;}
    let visible=|a:Uv,b:Uv| {
        let du=b.angle-a.angle;
        if du.abs()>angular_limit {return false;}
        if du.abs()<=U_EPS {return true;}
        let (left,right)=(a.angle.min(b.angle),a.angle.max(b.angle));
        for &(from,to,height) in &bands {
            for turn in [-TAU,0.,TAU] {
                let x=(from+turn).max(left);
                let y=(to+turn).min(right);
                if y-x>U_EPS {
                    let z=|t:f64|a.height+(b.height-a.height)*(t-a.angle)/du;
                    if z(x).min(z(y))<height-Z_EPS {return false;}
                }
            }
        }
        true
    };
    if !visible(lo[0].0,hi[0].0) {return None;}
    let end=(low.len(),high.len());
    let mut parent=BTreeMap::<State,(State,Triangle,f64)>::new();
    let mut open=VecDeque::from([(0,0)]);
    while let Some((i,j))=open.pop_front() {
        if (i,j)==end {break;}
        let a=lo[i]; let b=hi[j];
        for (next,new_tri) in [
            ((i+1,j),lo.get(i+1).map(|p|[a,*p,b])),
            ((i,j+1),hi.get(j+1).map(|p|[a,*p,b])),
        ] {
            let Some(t)=new_tri else {continue};
            if parent.contains_key(&next) || !visible(lo[next.0].0,hi[next.1].0) {continue;}
            let angles=t.map(|p|p.0.angle);
            let span=angles.iter().copied().reduce(f64::max)?-angles.iter().copied().reduce(f64::min)?;
            if span>angular_limit {continue;}
            let orientation=orient(t[0].0,t[1].0,t[2].0);
            // Do not skip zero-area triangles: a collapsed seam can hide a
            // T-junction even when the remaining unsigned area appears right.
            if orientation<=1e-12 {continue;}
            parent.insert(next,((i,j),t.map(|p|p.1),orientation*0.5));
            if parent.len()>MAX_STATES {return None;}
            open.push_back(next);
        }
    }
    let mut current=end;
    let mut result=Vec::with_capacity(low.len()+high.len());
    let mut covered=0.;
    while current!=(0,0) {
        let &(prev,tri,area)=parent.get(&current)?;
        current=prev;
        result.push(tri);
        covered+=area;
    }
    let wanted:f64=bands.iter().map(|&(a,b,z)|(b-a)*(cap-z)).sum();
    if (covered-wanted).abs()>1e-9*wanted.max(1.) {return None;}
    result.reverse();
    Some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::BTreeMap;
    use std::f64::consts::PI;

    fn fixture(phase:f64,n:usize) -> (Vec<Uv>,Vec<Uv>) {
        let mut upper=vec![];
        let mut lower=vec![];
        for j in 0..=n/2 {
            lower.push(Uv{angle:TAU*j as f64/n as f64,height:8.});
        }
        for j in n/2..=n {
            lower.push(Uv{angle:TAU*j as f64/n as f64,height:0.});
        }
        for j in 0..n+5 {
            upper.push(Uv{angle:phase+TAU*j as f64/(n+5) as f64,height:16.});
        }
        (lower,upper)
    }

    #[test]
    fn zipper_preserves_shared_rims_and_certifies_new_diagonals() {
        for phase in [0.,0.013,1.249,PI] {
            let (low,high)=fixture(phase,96);
            let tris=zip_band(&low,&high,4.,0.004).unwrap();
            assert_eq!(tris.len(),low.len()+high.len());
            let mut incidence=BTreeMap::new();
            let mut area=0.;
            for tri in tris {
                let n=|v:Vertex|match v {Vertex::Low(j)=>j,Vertex::High(j)=>j+low.len()};
                let p=|v:Vertex|match v {Vertex::Low(j)=>low[j],Vertex::High(j)=>high[j]};
                let uv=tri.map(p);
                for i in 0..3 {
                    let a=n(tri[i]);let b=n(tri[(i+1)%3]);
                    let span=(uv[i].angle-uv[(i+1)%3].angle).rem_euclid(TAU);
                    let sagitta=4.*(1.-(span.min(TAU-span)*0.5).cos());
                    assert!(sagitta<=0.004);
                    *incidence.entry((a.min(b),a.max(b))).or_insert(0)+=1;
                }
                let [a,b,c]=uv.map(|v|[4.*v.angle.cos(),4.*v.angle.sin(),v.height]);
                let [u,v,w]=std::array::from_fn(|i|b[i]-a[i]);
                let [x,y,z]=std::array::from_fn(|i|c[i]-a[i]);
                area+=(v*z-w*y).hypot(w*x-u*z).hypot(u*y-v*x)*0.5;
            }
            for (offset,n) in [(0,low.len()),(low.len(),high.len())] {
                for j in 0..n {
                    let a=j+offset;
                    let b=(j+1)%n+offset;
                    assert_eq!(incidence.remove(&(a.min(b),a.max(b))),Some(1));
                }
            }
            assert!(incidence.values().all(|n|*n==2));
            assert!((area-96.*PI).abs()<0.5);
        }
    }
    #[test]
    fn coarse_rim_or_wrong_height_is_not_rewritten() {
        let (mut low,high)=fixture(0.13,32);
        assert!(zip_band(&low,&high,4.,0.004).is_none());
        let (_,high)=fixture(0.13,96);
        low[0].height=16.1;
        assert!(zip_band(&low,&high,4.,0.004).is_none());
    }
}

use monstertruck_io::step::load::{
    convert::StepCompressedTrimmedShell,
    step_geometry::{Conic3D, Curve3D, ElementarySurface, Faces, InnerSpace, ParametricSurface,
        Point3, PolygonMesh, StandardAttributes, Surface, Transform, Vector3},
};
use monstertruck_topology::compress::CompressedEdge;
use monstertruck_io::step::load::step_geometry::PolylineCurve;

/// Install a display-only patch for the exact stepped circular band. The
/// tessellated shared edges and the B-rep face itself are never modified.
pub(super) fn stepped_preview(
    shell: &StepCompressedTrimmedShell,
    face_index: usize,
    shared: &[CompressedEdge<PolylineCurve<Point3>>],
    tolerance: f64,
    mm: f64,
) -> Option<PolygonMesh> {
    let face=shell.faces.get(face_index)?;
    let Surface::ElementarySurface(ElementarySurface::CylindricalSurface(cylinder))=&face.surface else {
        return None;
    };
    let [a,b]=face.boundaries.as_slice() else {return None;};
    let (ring,steps)=match (a.len(),b.len()) {(1,4)=>(a,b),(4,1)=>(b,a),_=>return None};
    if !matches!(shell.edges.get(ring[0].index)?.curve,Curve3D::Conic(Conic3D::Ellipse(_))) {return None;}
    let eps=1e-6/mm;
    let start=cylinder.subs(0.,0.);
    let center=start+(cylinder.subs(std::f64::consts::PI,0.)-start)*0.5;
    let r=(start-center).magnitude();
    let axis=cylinder.vder(0.,0.).normalize();
    let x=(start-center).normalize();
    let y=axis.cross(x);
    if !r.is_finite() || !(r>3.*tolerance) || (y.magnitude2()-1.).abs()>1e-8 {return None;}
    let coordinates=|p:Point3| {
        let q=p-center;
        let (u,v,z)=(q.dot(x),q.dot(y),q.dot(axis));
        ((u.hypot(v)-r).abs()<=eps).then_some(Uv{angle:v.atan2(u),height:z})
    };
    let mut category_count=[0;2];
    let loops=[ring,steps].map(|wire| {
        let mut points=Vec::<Point3>::new();
        for edge_use in wire {
            let analytic=shell.edges.get(edge_use.index)?;
            let mesh=shared.get(edge_use.index)?;
            if analytic.vertices!=mesh.vertices {return None;}
            let [p,q]=[mesh.vertices.0,mesh.vertices.1].map(|n|shell.vertices[n]);
            let (a,b)=(coordinates(p)?,coordinates(q)?);
            match &analytic.curve {
                Curve3D::Line(_) if wire.len()==4 => {
                    let v=q-p;
                    if v.cross(axis).magnitude()>eps || (a.height-b.height).abs()<=eps {return None;}
                    category_count[0]+=1;
                },
                Curve3D::Conic(Conic3D::Ellipse(circle)) => {
                    let m=circle.transform();
                    let c=m.transform_point(Point3::new(0.,0.,0.));
                    let u=m.transform_vector(Vector3::unit_x());
                    let v=m.transform_vector(Vector3::unit_y());
                    if (c-center).cross(axis).magnitude()>eps || (u.magnitude()-r).abs()>eps ||
                        (v.magnitude()-r).abs()>eps || u.dot(v).abs()>eps*r ||
                        u.dot(axis).abs()>eps || v.dot(axis).abs()>eps || (a.height-b.height).abs()>eps {return None;}
                    if (mesh.vertices.0==mesh.vertices.1)!=(wire.len()==1) {return None;}
                    if wire.len()==4 {category_count[1]+=1;}
                },
                _=>return None,
            };
            let mut poly=mesh.curve.0.clone();
            if poly.len()<2 {return None;}
            let direct=(poly[0]-p).magnitude()<=eps && (*poly.last()?-q).magnitude()<=eps;
            let reverse=(poly[0]-q).magnitude()<=eps && (*poly.last()?-p).magnitude()<=eps;
            if !direct && !reverse {return None;}
            if edge_use.orientation!=direct {poly.reverse();}
            if let Some(last)=points.last() {
                if (*last-poly[0]).magnitude()>eps {return None;}
                points.pop();
            }
            points.extend(poly);
        }
        if (*points.first()?-*points.last()?).magnitude()>eps {return None;}
        points.pop();
        let uv=points.iter().map(|&p|coordinates(p)).collect::<Option<Vec<_>>>()?;
        let winding=uv.iter().zip(uv.iter().cycle().skip(1)).map(|(a,b)| {
            let delta=(b.angle-a.angle+std::f64::consts::PI).rem_euclid(TAU)-std::f64::consts::PI;
            delta
        }).sum::<f64>()/TAU;
        if (winding.abs()-1.).abs()>1e-8 {return None;}
        Some((points,uv,winding>0.))
    });
    if category_count!=[2,2] {return None;}
    let [a,b]=loops;
    let (mut ring_points,mut ring_uv,ring_increasing)=a?;
    let (mut step_points,mut step_uv,step_increasing)=b?;
    if ring_increasing==step_increasing {return None;}
    // Work in increasing height from the stepped ring toward the flat rim.
    let rim=ring_uv.first()?.height;
    if ring_uv.iter().any(|u|(u.height-rim).abs()>eps) {return None;}
    let direction=if step_uv.iter().all(|u|u.height<rim-eps) {1.}
        else if step_uv.iter().all(|u|u.height>rim+eps) {-1.} else {return None;};
    for p in ring_uv.iter_mut().chain(&mut step_uv) {p.height*=direction;}
    if !ring_increasing {ring_points.reverse();ring_uv.reverse();}
    if !step_increasing {step_points.reverse();step_uv.reverse();}
    let tris=zip_band(&step_uv,&ring_uv,r,tolerance)?;
    let n=step_points.len();
    let mut faces=Faces::default();
    for tri in tris {
        let mut ids=tri.map(|v|match v {Vertex::Low(i)=>i,Vertex::High(i)=>i+n});
        // zip_band follows the stepped rim in positive angular direction.
        // Match the source face-local orientation; to_polygon will apply the
        // compressed shell's separate face/shell orientation flag.
        if !step_increasing {ids.swap(1,2);}
        faces.push(ids);
    }
    step_points.extend(ring_points);
    Some(PolygonMesh::new(StandardAttributes{positions:step_points,..Default::default()},faces))
}
