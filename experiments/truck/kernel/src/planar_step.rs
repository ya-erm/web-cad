//! Tessellate entirely planar, straight-edged STEP shells from their
//! topological trims. No re-projection of 3-D points onto a guessed surface.

use std::collections::BTreeMap;
use truck_modeling::{InnerSpace, Point3, Vector3};
use truck_stepio::r#in::alias::{Curve3D, ElementarySurface, Surface};
use truck_topology::compress::CompressedShell;

type Edge = (usize, usize);
type Triangle = [usize; 3];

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
    let expected_area = areas.iter().sum::<f64>().abs();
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
        || !shell.edges.iter().all(|e| matches!(e.curve,Curve3D::Line(_)))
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
