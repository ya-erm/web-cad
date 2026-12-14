//! Optional preview-only repair of a split corner on one planar face.
//! The caller must prove both input indices are copies of the *same* STEP
//! vertex from two consecutive trim edges. This isn't coordinate welding.
use std::collections::{BTreeMap,BTreeSet};
type Point=[f64;3];

fn cross(a:Point,b:Point)->Point {[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]}
fn sub(a:Point,b:Point)->Point {std::array::from_fn(|i|a[i]-b[i])}
fn dot(a:Point,b:Point)->f64 {(0..3).map(|i|a[i]*b[i]).sum()}
fn len(a:Point)->f64 {a[0].hypot(a[1]).hypot(a[2])}
fn packed(p:Point)->Point {p.map(|x|f64::from(x as f32))}

/// Require the link condition for a *single* manifold boundary edge. Only
/// the triangle incident to the proven artificial corner link may vanish.
/// All other affected triangles keep positive orientation and remain within
/// the exact support after packing. A nonadjacent or disconnected pair
/// needs re-triangulation rather than collapse.
pub(super) fn collapse_plane_corner(
    points:&[Point], triangles:&[[usize;3]], indices:[usize;2], target:Point,
    origin:Point, normal:Point, tolerance:f64, max_move:f64,
)->Option<Vec<[usize;3]>> {
    let [keep,drop]=indices;
    if keep==drop || points.len()>30_000 || triangles.len()>60_000
        || !target.into_iter().chain(origin).chain(normal).all(f64::is_finite)
        || (len(normal)-1.).abs()>1e-10 || !tolerance.is_finite()
        || !(0.<max_move && max_move<tolerance)
        || !indices.iter().all(|&id|points.get(id).is_some_and(|p|len(sub(*p,target))<=max_move))
    {return None;}
    let mut link=[BTreeSet::new(),BTreeSet::new()];
    let mut bridge=None;
    let mut unique=BTreeSet::new();
    let mut uses=BTreeMap::<(usize,usize),(bool,usize)>::new();
    let mut result=Vec::with_capacity(triangles.len());
    for &tri in triangles {
        let [a,b,c]=tri;
        if a==b || b==c || c==a || tri.iter().any(|&id|id>=points.len()) {return None;}
        let touch=indices.map(|id|tri.contains(&id));
        for (i,&id) in indices.iter().enumerate() {
            if touch[i] {link[i].extend(tri.into_iter().filter(|u|*u!=id));}
        }
        if touch==[true,true] {
            let apex=*tri.iter().find(|id|!indices.contains(id))?;
            if bridge.replace(apex).is_some() {return None;}
            continue;
        }
        let adjusted=tri.map(|id|if id==drop {keep} else {id});
        if touch.into_iter().any(|x|x) {
            let [a,b,c]=tri.map(|id|packed(points[id]));
            let old=cross(sub(b,a),sub(c,a));
            let out=adjusted.map(|id|packed(if id==keep {target} else {points[id]}));
            let [a,b,c]=out;
            let stored=cross(sub(b,a),sub(c,a));
            if len(old)<=1e-14 || len(stored)<=1e-14 || dot(old,stored)<=0.
                || !out.into_iter().all(|p|dot(sub(p,origin),normal).abs()<=tolerance) {return None;}
        }
        let mut canonical=adjusted;
        canonical.sort_unstable();
        if !unique.insert(canonical) {return None;}
        let [a,b,c]=adjusted;
        for (u,v) in [(a,b),(b,c),(c,a)] {
            let (dir,count)=uses.entry((u.min(v),u.max(v))).or_insert((u<v,0));
            if *count==2 || (*count==1 && *dir==(u<v)) {return None;}
            *count+=1;
        }
        result.push(adjusted);
    }
    let apex=bridge?;
    if link[0].intersection(&link[1]).copied().collect::<Vec<_>>()!=[apex] {return None;}
    // Require one connected directed link at the result, with two boundary
    // ends. This also rejects two independent fans at the original corner.
    let mut next=BTreeMap::new();
    let mut seen_in=BTreeSet::new();
    for tri in &result {
        if let Some(i)=tri.iter().position(|&id|id==keep) {
            let (a,b)=(tri[(i+1)%3],tri[(i+2)%3]);
            if next.insert(a,b).is_some() || !seen_in.insert(b) {return None;}
        }
    }
    let mut sources=next.keys().filter(|&&id|!seen_in.contains(&id));
    let mut current=*sources.next()?;
    if sources.next().is_some() {return None;}
    let mut count=0;
    while let Some(&v)=next.get(&current) {
        count+=1;
        if count>next.len() {return None;}
        current=v;
    }
    (count==next.len()).then_some(result)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn only_removes_single_proven_corner_link_of_a_manifold_plane() {
        let p=[[0.,0.,0.],[0.001,0.,0.],[1.,0.1,0.],[0.1,1.,0.],[-0.1,0.1,0.]];
        let tri=[[0,1,3],[1,2,3],[0,3,4]];
        let run=|tris:&[[usize;3]],ids,target|collapse_plane_corner(&p,tris,ids,target,
            [0.;3],[0.,0.,1.],0.004,0.0025);
        assert_eq!(run(&tri,[0,1],[0.0005,0.,0.]),Some(vec![[0,2,3],[0,3,4]]));
        assert!(run(&tri,[1,4],[0.0005,0.,0.]).is_none());
        assert!(run(&[[0,1,3],[1,0,4],[1,2,3]],[0,1],[0.0005,0.,0.]).is_none());
        assert!(run(&tri,[0,1],[0.0005,0.,0.0041]).is_none());
    }
}
