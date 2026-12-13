//! Tessellate entirely planar, straight-edged STEP shells from their
//! topological trims. No re-projection of 3-D points onto a guessed surface.

use std::collections::BTreeMap;
use truck_modeling::{InnerSpace, Point3, Vector3};
use truck_stepio::r#in::alias::{Conic2D, Conic3D, Curve2D, Curve3D, ElementarySurface, Surface};
use truck_topology::compress::CompressedShell;

type Edge = (usize, usize);
type Triangle = [usize; 3];

fn plane(s: &Surface) -> bool {
    matches!(s,Surface::ElementarySurface(e) if matches!(&**e,ElementarySurface::Plane(_)))
}
fn cylinder(s: &Surface) -> bool {
    matches!(s,Surface::ElementarySurface(e) if matches!(&**e,ElementarySurface::CylindricalSurface(_)))
}
fn straight(c: &Curve3D) -> bool {
    match c {
        Curve3D::Line(_) => true,
        // STEP frequently declares an exact planar line in UV to be the
        // master representation, so it is not a Curve3D::Line after import.
        Curve3D::PCurve(p) => match &**p.curve() {
            Curve2D::Line(l) => plane(p.surface()) ||
                (cylinder(p.surface()) && (l.0.x-l.1.x).abs() <= 1e-10),
            // CAD exporters also represent a degree-one segment with two
            // poles as a B-spline. It is algebraically a line, not an
            // approximation or a license to flatten general splines.
            Curve2D::BSplineCurve(s) if s.degree()==1 && s.control_points().len()==2 => {
                let a=s.control_points()[0];let b=s.control_points()[1];
                plane(p.surface()) || (cylinder(p.surface()) && (a.x-b.x).abs()<=1e-10)
            }
            _ => false,
        },
        _ => false,
    }
}
fn arc(c: &Curve3D) -> bool {
    match c {
        Curve3D::Conic(Conic3D::Ellipse(_)) => true,
        Curve3D::PCurve(p) => match &**p.curve() {
            Curve2D::Conic(Conic2D::Ellipse(_)) => plane(p.surface()),
            Curve2D::Line(l) => cylinder(p.surface()) &&
                (l.0.y-l.1.y).abs() <= 1e-10 &&
                (l.0.x-l.1.x).abs() <= std::f64::consts::TAU + 1e-7,
            _ => false,
        },
        _ => false,
    }
}

fn add_edge(net: &mut BTreeMap<Edge, i32>, a: usize, b: usize, amount: i32) {
    let (u, v, sign) = if a < b { (a, b, 1) } else { (b, a, -1) };
    *net.entry((u, v)).or_default() += sign * amount;
}

fn face_triangles(points: &[Point3], mut rings: Vec<Vec<usize>>, orientation: bool) -> Option<Vec<Triangle>> {
    if rings.is_empty() || rings.iter().any(|r| r.len() < 3) { return None; }
    // Pick the dominant exact boundary normal so vertical and horizontal
    // faces use the same well-conditioned projection.
    let normal = |ring: &[usize]| {
        let origin = points[ring[0]];
        ring.iter().zip(ring.iter().cycle().skip(1)).fold(Vector3::new(0.,0.,0.),
            |n, (&a, &b)| n + (points[a] - origin).cross(points[b] - origin))
    };
    let outer = (0..rings.len()).max_by(|&a,&b| normal(&rings[a]).magnitude2().total_cmp(&normal(&rings[b]).magnitude2()))?;
    rings.swap(0,outer);
    let n = normal(&rings[0]);
    if n.magnitude2() < 1e-18 || !n.magnitude2().is_finite() { return None; }
    let origin = points[rings[0][0]];
    let unit = n.normalize();
    let mut extent: f64 = 0.;
    for &i in rings.iter().flatten() {
        let p = points[i] - origin;
        if ![p.x,p.y,p.z].iter().all(|x| x.is_finite()) { return None; }
        extent = extent.max(p.magnitude());
    }
    if rings.iter().flatten().any(|&i| unit.dot(points[i] - origin).abs() > 1e-7 * extent.max(1.0)) { return None; }
    let abs = [n.x.abs(),n.y.abs(),n.z.abs()];
    let axis = (0..3).max_by(|&a,&b| abs[a].total_cmp(&abs[b]))?;
    let uv = |index: usize| {
        let p = points[index] - origin;
        match axis { 0 => [p.y,p.z], 1 => [p.z,p.x], _ => [p.x,p.y] }
    };
    let area = |ring: &[usize]| -> f64 {
        ring.iter().zip(ring.iter().cycle().skip(1)).map(|(&a,&b)| {
            let [x,y]=uv(a); let [u,v]=uv(b); x*v-y*u
        }).sum()
    };
    let areas: Vec<_> = rings.iter().map(|r| area(r)).collect();
    let sign = if areas[0] > 0. { 1. } else { -1. };
    if areas[0].abs() < 1e-12 || areas[1..].iter().any(|a| *a * sign >= -1e-12) { return None; }
    let expected_area = areas.iter().sum::<f64>()*sign;
    if expected_area < 1e-12 { return None; }
    let mut vertices = Vec::new();
    let mut coords = Vec::new();
    let mut holes = Vec::new();
    let mut boundary = BTreeMap::new();
    for (j, ring) in rings.iter().enumerate() {
        if j > 0 { holes.push(vertices.len()); }
        for (&a,&b) in ring.iter().zip(ring.iter().cycle().skip(1)) {
            add_edge(&mut boundary,a,b,if orientation { 1 } else { -1 });
            vertices.push(a);
            coords.extend(uv(a));
        }
    }
    let cut = earcutr::earcut(&coords, &holes, 2).ok()?;
    if cut.is_empty() || cut.len() % 3 != 0 { return None; }
    let mut triangles = Vec::new();
    let mut actual_area: f64 = 0.;
    for t in cut.chunks_exact(3) {
        let mut tri = [vertices[t[0]],vertices[t[1]],vertices[t[2]]];
        let [a,b,c]=tri.map(&uv);
        let cross=(b[0]-a[0])*(c[1]-a[1])-(c[0]-a[0])*(b[1]-a[1]);
        if cross.abs() < 1e-15 || !cross.is_finite() { return None; }
        actual_area+=cross.abs();
        if (cross * sign > 0.) != orientation { tri.swap(1,2); }
        for e in 0..3 { add_edge(&mut boundary,tri[e],tri[(e+1)%3],-1); }
        triangles.push(tri);
    }
    // Do not accept a missing hole, a removed boundary vertex, or a fan
    // over a concavity. The caller can use the general tessellator otherwise.
    if (actual_area-expected_area).abs() > (expected_area*1e-9).max(1e-10)
       || boundary.values().any(|&x| x != 0) { return None; }
    Some(triangles)
}

pub(super) fn display(shell: &CompressedShell<Point3, Curve3D, Surface>) -> Option<Vec<f32>> {
    if shell.faces.is_empty() || shell.edges.is_empty()
        || !shell.edges.iter().all(|e| straight(&e.curve))
        || !shell.faces.iter().all(|f| matches!(&f.surface,Surface::ElementarySurface(s)
            if matches!(&**s,ElementarySurface::Plane(_)))) { return None; }
    let mut out = Vec::new();
    let mut incidence = BTreeMap::<Edge,(u32,i32)>::new();
    for face in &shell.faces {
        let rings = face.boundaries.iter().map(|wire| {
            let mut ring = Vec::new();
            let mut end = None;
            for i in wire {
                let (a,b)=shell.edges.get(i.index)?.vertices;
                let (a,b)=if i.orientation { (a,b) } else { (b,a) };
                if a==b || a>=shell.vertices.len() || b>=shell.vertices.len() || end.is_some_and(|x|x!=a) { return None; }
                ring.push(a);
                end=Some(b);
            }
            if end!=ring.first().copied() { return None; }
            Some(ring)
        }).collect::<Option<Vec<_>>>()?;
        for tri in face_triangles(&shell.vertices,rings,face.orientation)? {
            for j in 0..3 {
                let (a,b)=(tri[j],tri[(j+1)%3]);
                let (u,v,sign)=if a<b { (a,b,1) } else { (b,a,-1) };
                let e=incidence.entry((u,v)).or_default(); e.0+=1;e.1+=sign;
                let p=shell.vertices[a];
                out.extend([p.x as f32,p.y as f32,p.z as f32]);
            }
        }
    }
    if out.is_empty() || out.iter().any(|x| !x.is_finite()) || incidence.values().any(|&(count,net)|count!=2 || net!=0) {
        return None;
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn concave_outline_and_inner_hole_keep_the_original_directed_trim() {
        let p=[[0.,0.],[6.,0.],[6.,4.],[4.,4.],[4.,6.],[0.,6.],[1.,1.],[1.,2.],[2.,2.],[2.,1.]]
            .map(|[y,z]|Point3::new(19.,y,z));
        let rings=vec![vec![0,1,2,3,4,5],vec![6,7,8,9]];
        let measure=|orientation| {
            face_triangles(&p,rings.clone(),orientation).unwrap().iter().map(|t| {
                let [a,b,c]=t.map(|i|p[i]);
                (b-a).cross(c-a).x * 0.5
            }).sum::<f64>()
        };
        assert_eq!(measure(true),31.);
        assert_eq!(measure(false),-31.);
    }
}

/// Certified z-prisms: two congruent trimmed caps joined exclusively by
/// vertical planes or cylinders. Use the curves of the trimmed boundaries,
/// not the (unbounded) placement of a STEP cylindrical support surface.
pub(super) fn display_z_prism(shell: &CompressedShell<Point3, Curve3D, Surface>) -> Option<Vec<f32>> {
    use std::collections::BTreeSet;
    use truck_modeling::{BoundedCurve, ParametricCurve};

    let close = |a: f64, b: f64| (a-b).abs() <= 1e-7;
    let same_xy = |a: Point3,b: Point3| close(a.x,b.x) && close(a.y,b.y);
    let length2 = |a: Point3,b: Point3| (a-b).magnitude2();
    if shell.vertices.is_empty() || shell.vertices.iter().any(|p| ![p.x,p.y,p.z].iter().all(|v|v.is_finite())) { return None; }
    let lo=shell.vertices.iter().map(|p|p.z).fold(f64::INFINITY,f64::min);
    let hi=shell.vertices.iter().map(|p|p.z).fold(f64::NEG_INFINITY,f64::max);
    if hi-lo < 1e-6 || shell.vertices.iter().any(|p|!close(p.z,lo)&&!close(p.z,hi)) { return None; }
    let vertex = |i:usize| shell.vertices.get(i).copied();
    let ends = |i:usize| {
        let (a,b)=shell.edges.get(i)?.vertices;
        Some((vertex(a)?,vertex(b)?))
    };
    // Every accepted curve points from the STEP edge's first to its second
    // topological vertex. If that cannot be certified, don't rebuild it.
    let at = |i:usize,t:f64| -> Option<Point3> {
        let e=shell.edges.get(i)?;
        let (a,b)=ends(i)?;
        if straight(&e.curve) { return Some(a+(b-a)*t); }
        if !arc(&e.curve) { return None; }
        let (p,q)=e.curve.range_tuple();
        if !p.is_finite() || !q.is_finite() || q-p < 1e-9 || q-p > std::f64::consts::TAU+1e-6 { return None; }
        let (start,end)=(e.curve.subs(p),e.curve.subs(q));
        if length2(start,a)<=1e-12 && length2(end,b)<=1e-12 {
            Some(e.curve.subs(p+(q-p)*t))
        } else if length2(start,b)<=1e-12 && length2(end,a)<=1e-12 {
            Some(e.curve.subs(q+(p-q)*t))
        } else { None }
    };
    let mut bottom=None;
    let mut top=None;
    let mut sides=Vec::new();
    for face in &shell.faces {
        let Surface::ElementarySurface(s)=&face.surface else { return None };
        if face.boundaries.is_empty(){return None;}
        let mut levels=0;
        for edge in face.boundaries.iter().flatten(){
            let (a,b)=ends(edge.index)?;
            for p in [a,b]{levels|=if close(p.z,lo){1}else{2};}
        }
        match (levels,&**s) {
            (1,ElementarySurface::Plane(_)) => { if bottom.replace(face).is_some(){return None;} }
            (2,ElementarySurface::Plane(_)) => { if top.replace(face).is_some(){return None;} }
            (3,ElementarySurface::Plane(_) | ElementarySurface::CylindricalSurface(_)) => {
                if face.boundaries.len()!=1 || face.boundaries[0].len()!=4 {return None;}
                let mut lower=None; let mut upper=None; let mut vertical=0;
                for edge in &face.boundaries[0]{
                    let i=edge.index;
                    let(a,b)=ends(i)?;
                    if close(a.z,lo)&&close(b.z,lo){if lower.replace(i).is_some(){return None;}}
                    else if close(a.z,hi)&&close(b.z,hi){if upper.replace(i).is_some(){return None;}}
                    else if same_xy(a,b)&&straight(&shell.edges[i].curve){vertical+=1;}
                    else{return None;}
                }
                let (a,b)=(lower?,upper?);
                let linear=straight(&shell.edges[a].curve)&&straight(&shell.edges[b].curve);
                let circular=arc(&shell.edges[a].curve)&&arc(&shell.edges[b].curve);
                if vertical!=2 || (matches!(&**s,ElementarySurface::Plane(_)) && !linear)
                  || (matches!(&**s,ElementarySurface::CylindricalSurface(_)) && !circular) {return None;}
                let matches=|flip:bool| (0..=8).all(|i|{
                    let t=i as f64/8.;
                    at(a,t).zip(at(b,if flip{1.-t}else{t})).is_some_and(|(u,v)| same_xy(u,v)&&close(u.z,lo)&&close(v.z,hi))
                });
                if !matches(false)&&!matches(true){return None;}
                // Both longitudinal lines must really be at the lower arc's
                // endpoints, not at an unrelated shared XY position.
                let(a0,a1)=ends(a)?;
                let(a2,a3)=ends(b)?;
                let mut connects=[0,0];
                for edge in &face.boundaries[0]{
                    let (p,q)=ends(edge.index)?;
                    if close(p.z,q.z){continue;}
                    let(p,q)=if close(p.z,lo){(p,q)}else{(q,p)};
                    if (same_xy(p,a0)||same_xy(p,a1)) && (same_xy(q,a2)||same_xy(q,a3)){
                        if same_xy(p,a0){connects[0]+=1;}else{connects[1]+=1;}
                    }else{return None;}
                }
                if (!same_xy(a0,a1) && connects!=[1,1]) || (same_xy(a0,a1) && connects!=[2,0]){return None;}
                sides.push((a,b));
            }
            _=>return None,
        }
    }
    let(bottom,top)=(bottom?,top?);
    let lower: BTreeSet<_>=bottom.boundaries.iter().flatten().map(|i|i.index).collect();
    let upper: BTreeSet<_>=top.boundaries.iter().flatten().map(|i|i.index).collect();
    if sides.len()!=lower.len()||sides.len()!=upper.len()
       || sides.iter().map(|x|x.0).collect::<BTreeSet<_>>()!=lower
       || sides.iter().map(|x|x.1).collect::<BTreeSet<_>>()!=upper{return None;}
    let mut verts=Vec::new();
    let mut rings=Vec::new();
    for wire in &bottom.boundaries{
        let mut ring=Vec::new();
        let mut started=None;let mut last=None;
        for e in wire{
            let i=e.index;
            let(s,t)=if e.orientation{(0.,1.)}else{(1.,0.)};
            let begin=at(i,s)?;let end=at(i,t)?;
            if last.is_some_and(|v| !same_xy(v,begin)){return None;}
            started.get_or_insert(begin);last=Some(end);
            let mut n=1;
            if !straight(&shell.edges[i].curve){
                for candidate in [4,8,16,32,64,128,256]{
                    n=candidate;
                    let resolved=(0..n).all(|j|{
                        let sample=|j:f64|at(i,s+(t-s)*(j/n as f64));
                        let tuple=sample(j as f64).zip(sample(j as f64+1.)).zip(sample(j as f64+0.5));
                        tuple.is_some_and(|((a,b),mid)| (mid-(a+(b-a)*0.5)).magnitude2()<=0.003_f64.powi(2))
                    });
                    if resolved {break;}
                    if n==256{return None;}
                }
            }
            for j in 0..n{ring.push(verts.len());verts.push(at(i,s+(t-s)*j as f64/n as f64)?);}
        }
        if !started.zip(last).is_some_and(|(a,b)|same_xy(a,b)){return None;}
        rings.push(ring);
    }
    let area=|r:&Vec<usize>|r.iter().zip(r.iter().cycle().skip(1)).map(|(&i,&j)|verts[i].x*verts[j].y-verts[i].y*verts[j].x).sum::<f64>();
    let outer=rings.iter().map(area).max_by(|a,b|a.abs().total_cmp(&b.abs()))?;
    if outer<0.{for r in &mut rings{r.reverse();}}
    let caps=face_triangles(&verts,rings.clone(),true)?;
    let mut out=Vec::new();
    let mut vertex_at=|i:usize, elevated:bool|{
        let p=verts[i];out.extend([p.x as f32,p.y as f32,(if elevated{hi}else{lo}) as f32]);
    };
    for [a,b,c] in caps{
        vertex_at(c,false);vertex_at(b,false);vertex_at(a,false);
        vertex_at(a,true);vertex_at(b,true);vertex_at(c,true);
    }
    for ring in rings{
        for (&a,&b) in ring.iter().zip(ring.iter().cycle().skip(1)){
            vertex_at(a,false);vertex_at(b,false);vertex_at(b,true);
            vertex_at(a,false);vertex_at(b,true);vertex_at(a,true);
        }
    }
    if out.is_empty() || out.iter().any(|x| !x.is_finite()){return None;}
    Some(out)
}
