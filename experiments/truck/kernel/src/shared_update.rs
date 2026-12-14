//! Plan a paired shared-edge preview edit without mutating either B-rep face.
//! The caller commits both verified faces together or neither.
use std::collections::{BTreeMap,BTreeSet};
type Position=[f64;3];

#[derive(Clone,Copy)]
pub(super) struct SampleEdit {
    pub old:Position,
    pub new:Position,
}
#[derive(Clone,Copy)]
pub(super) struct Cylinder {
    pub center:Position,
    pub axis:Position,
    pub radius:f64,
}
fn diff(a: Position,b: Position)->Position {std::array::from_fn(|i|a[i]-b[i])}
fn val(x:Position)->bool {x.into_iter().all(f64::is_finite)}
fn dot(a:Position,b:Position)->f64 {(0..3).map(|i|a[i]*b[i]).sum()}
fn cross(a:Position,b:Position)->Position {
    [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]]
}
fn len(x:Position)->f64{x[0].hypot(x[1]).hypot(x[2])}
fn radial(p:Position,c:Cylinder)->Position {
    let v=diff(p,c.center);
    let z=dot(v,c.axis);
    std::array::from_fn(|i|v[i]-z*c.axis[i])
}

/// A triangle's radial upper bound is the largest vertex radius by
/// convexity. A lower bound comes from projecting all vertices onto the
/// bisector of their common short angular arc.
fn on_cylinder(triangle:[Position;3], c:Cylinder, tolerance:f64)->bool {
    let r=triangle.map(|p|radial(p,c));
    let lengths=r.map(len);
    if lengths.iter().any(|x|*x<=0.||*x>c.radius+tolerance) {return false;}
    let reference=r[0].map(|x|x/lengths[0]);
    let angles=r.map(|v|dot(cross(reference,v),c.axis).atan2(dot(reference,v)));
    let lo=angles.into_iter().fold(f64::INFINITY,f64::min);
    let hi=angles.into_iter().fold(f64::NEG_INFINITY,f64::max);
    if hi-lo>=std::f64::consts::PI {return false;}
    let half=(lo+hi)*0.5;
    let v=cross(c.axis,reference);
    let bisector=std::array::from_fn(|i|reference[i]*half.cos()+v[i]*half.sin());
    r.iter().all(|p|dot(*p,bisector)>=c.radius-tolerance)
}

/// Distance range of a projected triangle from its cylinder axis, not
/// just a lower bound along the bisector of its angular bounding arc.
/// The minimum is attained at the origin if covered, otherwise on an edge.
#[derive(Clone,Copy)]
enum Witness { Axis, Vertex(usize), Segment(usize,usize) }
fn cylinder_witness(triangle:[Position;3], c:Cylinder)->(f64,Witness) {
    let r=triangle.map(|p|radial(p,c));
    let edges=[(r[0],r[1]),(r[1],r[2]),(r[2],r[0])];
    let span=dot(cross(diff(r[1],r[0]),diff(r[2],r[0])),c.axis);
    let signed=edges.map(|(a,b)|dot(cross(a,b),c.axis));
    let (min,near)=if span.abs()>1e-14 &&
        (signed.iter().all(|&x|x>=0.)||signed.iter().all(|&x|x<=0.)) {(0.,Witness::Axis)}
    else {edges.iter().enumerate().map(|(i,&(a,b))|{
        let d=diff(b,a);
        let d2=dot(d,d);
        let t=if d2>0. {(-dot(a,d)/d2).clamp(0.,1.)} else {0.};
        let j=(i+1)%3;
        let witness=if t==0. {Witness::Vertex(i)} else if t==1. {Witness::Vertex(j)} else {Witness::Segment(i,j)};
        (len(std::array::from_fn(|k|a[k]+t*d[k])),witness)
    }).min_by(|a,b|a.0.total_cmp(&b.0)).unwrap()};
    let (furthest,max)=r.into_iter().map(len).enumerate().max_by(|a,b|a.1.total_cmp(&b.1)).unwrap();
    let inside=c.radius-min;
    let outside=max-c.radius;
    let (error,witness)=if inside>=outside {(inside,near)} else {(outside,Witness::Vertex(furthest))};
    (error+128.*f64::EPSILON*(1.+c.radius.max(max)),witness)
}
fn cylinder_error(triangle:[Position;3], c:Cylinder)->f64 {cylinder_witness(triangle,c).0}

/// The Jacobian of (angle, height) projection has the sign of the
/// triangle normal dotted with the point's radial vector. The radial vector
/// is affine on the triangle, so the three strict signs certify the interior.
fn cylinder_projection_sign(points:[Position;3], c:Cylinder)->Option<f64> {
    let [a,b,d]=points;
    let n=cross(diff(b,a),diff(d,a));
    let nlen=len(n);
    if !nlen.is_finite() || nlen<=1e-14 {return None;}
    let signed=points.map(|p|{
        let r=radial(p,c);
        dot(n,r)/(nlen*len(r))
    });
    let positive=signed.into_iter().all(|v|v.is_finite()&&v>1e-8);
    let negative=signed.into_iter().all(|v|v.is_finite()&&v< -1e-8);
    if positive {Some(1.)} else if negative {Some(-1.)} else {None}
}

/// Flip an interior diagonal on an unwrapped cylindrical patch. The caller
/// must supply the two face-local triangles with opposite shared traversal.
/// The four original rim edges keep their directed orientation and vertices.
/// Return no candidate if the quad folds or the new support error is too big.
fn certified_cylinder_flip(
    points:&[Position], tri_a:[usize;3], tri_b:[usize;3], diagonal:[usize;2],
    c:Cylinder,tol:f64,
)->Option<[[usize;3];2]> {
    let edge=|tri:[usize;3],a,b| {
        let i=(0..3).find(|&i|tri[i]==a && tri[(i+1)%3]==b)?;
        Some(tri[(i+2)%3])
    };
    let [a,b]=diagonal;
    let (a,b)=if edge(tri_a,a,b).is_some(){(a,b)}else{(b,a)};
    let u=edge(tri_a,a,b)?;
    let v=edge(tri_b,b,a)?;
    let rim=[u,a,v,b];
    if rim.into_iter().collect::<BTreeSet<_>>().len()!=4 {return None;}
    let to_pos=|i:usize|Some(points.get(i)?.map(|x|f64::from(x as f32)));
    let q=rim.map(to_pos);
    let [w,x,y,z]=q;
    let p=[w?,x?,y?,z?];
    if !p.into_iter().all(val) {return None;}
    let base=radial(p[0],c);
    let uv=p.map(|p|{
        let r=radial(p,c);
        [dot(cross(base,r),c.axis).atan2(dot(base,r)),dot(diff(p,c.center),c.axis)]
    });
    let lo=uv.iter().map(|p|p[0]).fold(f64::INFINITY,f64::min);
    let hi=uv.iter().map(|p|p[0]).fold(f64::NEG_INFINITY,f64::max);
    if hi-lo>std::f64::consts::FRAC_PI_2 {return None;}
    let signs=(0..4).map(|i|{
        let ([x,y],[a,b],[c,d])=(uv[i],uv[(i+1)%4],uv[(i+2)%4]);
        (a-x)*(d-y)-(b-y)*(c-x)
    }).collect::<Vec<_>>();
    if !(signs.iter().all(|&x|x>1e-12)||signs.iter().all(|&x|x< -1e-12)){return None;}
    let emitted=|tri:[usize;3]|tri.map(|i|to_pos(i).unwrap());
    // Establish the intended local sign from both original triangles.
    let baseline=cylinder_projection_sign(emitted(tri_a),c)?;
    if cylinder_projection_sign(emitted(tri_b),c)!=Some(baseline) {return None;}
    let replacement=[[u,a,v],[u,v,b]];
    for tri in replacement {
        let q=emitted(tri);
        if cylinder_projection_sign(q,c)!=Some(baseline) || cylinder_error(q,c)>tol {return None;}
    }
    Some(replacement)
}

/// Local retriangulation for a cylinder that already exceeds the display
/// budget. Never move a boundary or change positions in this operation.
pub(super) fn flip_failing_cylinder_neighbors(
    original:&[Position], triangles:&[[usize;3]], edits:&[(usize,Position)],
    c:Cylinder,tol:f64,authored:&BTreeMap<(usize,usize),usize>,
)->Result<Vec<[usize;3]>,String> {
    let mut points=original.to_vec();
    let changed:BTreeSet<_>=edits.iter().map(|(i,_)|*i).collect();
    for &(id,p) in edits {*points.get_mut(id).ok_or("Unknown cylinder edit vertex")?=p;}
    let mut candidate=triangles.to_vec();
    let key=|a:usize,b:usize|(a.min(b),a.max(b));
    let mut flipped=BTreeSet::new();
    for _ in 0..=24 {
        let mut neighbors=BTreeMap::<(usize,usize),Vec<usize>>::new();
        for (i,&tri) in candidate.iter().enumerate() {
            if tri.iter().any(|&v|v>=points.len()) {return Err("Unknown cylinder triangle vertex".into());}
            let [a,b,c]=tri;
            for k in [key(a,b),key(b,c),key(c,a)] {
                neighbors.entry(k).or_default().push(i);
            }
        }
        let mut failing=BTreeSet::new();
        for &tri in &candidate {
            if !tri.iter().any(|v|changed.contains(v)) {continue;}
            let pack=tri.map(|v|points[v].map(|x|f64::from(x as f32)));
            let (error,witness)=cylinder_witness(pack,c);
            if error>tol {
                let Witness::Segment(a,b)=witness else {return Err("Uncorrectable fixed endpoint or cylinder axis crossing".into());};
                failing.insert(key(tri[a],tri[b]));
            }
        }
        if failing.is_empty(){return Ok(candidate);}
        let mut applied=false;
        for e in failing {
            if authored.contains_key(&e) || flipped.contains(&e) {continue;}
            let Some([a,b])=neighbors.get(&e).map(Vec::as_slice) else {continue;};
            let Some(new)=certified_cylinder_flip(&points,candidate[*a],candidate[*b],[e.0,e.1],c,tol) else {continue;};
            let diagonal=key(new[0][0],new[0][2]);
            if neighbors.contains_key(&diagonal)||flipped.contains(&diagonal) {continue;}
            candidate[*a]=new[0];candidate[*b]=new[1];
            flipped.extend([e,diagonal]);
            applied=true;
            break;
        }
        if !applied{return Err(format!("No certified convex flip after {} interior diagonal changes",flipped.len()/2));}
    }
    Err("Cylinder preview exceeded flip budget".into())
}

/// Conforming preview-only refinement of an interior cylinder chord.
/// Adds one exact support midpoint to *both* incident triangles, never
/// an authored edge. Validate every generated triangle, even those not
/// incident to any moved shared rim vertex.
pub(super) fn refine_cylinder_neighbors(
    original:&[Position], triangles:&[[usize;3]], edits:&[(usize,Position)],
    c:Cylinder,tol:f64,authored:&BTreeMap<(usize,usize),usize>,
)->Result<(Vec<Position>,Vec<[usize;3]>),String> {
    let mut orig=original.to_vec();
    let mut points=original.to_vec();
    let changed:BTreeSet<_>=edits.iter().map(|(i,_)|*i).collect();
    for &(id,p) in edits {*points.get_mut(id).ok_or("Unknown cylinder edit vertex")?=p;}
    let pack=|v:Position|v.map(|x|f64::from(x as f32));
    let mut tris=triangles.to_vec();
    let mut generated=BTreeSet::new();
    let mut expected=BTreeMap::new();
    let key=|a:usize,b:usize|(a.min(b),a.max(b));
    for split_count in 0..=96 {
        let mut worst:Option<(f64,(usize,usize))>=None;
        for (i,&tri) in tris.iter().enumerate() {
            if tri.iter().any(|&v|v>=points.len()){return Err("Unknown cylinder triangle vertex".into());}
            if !generated.contains(&i) && !tri.iter().any(|v|changed.contains(v)){continue;}
            let after=tri.map(|v|pack(points[v]));
            let old=tri.map(|v|pack(orig[v]));
            let sign=expected.get(&i).copied().or_else(||cylinder_projection_sign(old,c));
            if sign.is_none() || cylinder_projection_sign(after,c)!=sign {
                return Err(format!("Projected cylinder triangle {i} folds"));
            }
            let (error,witness)=cylinder_witness(after,c);
            if error>tol {
                let Witness::Segment(a,b)=witness else {return Err(format!("Fixed cylinder vertex or axis: T{i}"));};
                let k=key(tri[a],tri[b]);
                if authored.contains_key(&k){return Err("Cylinder refinement would change authored rim".into());}
                if worst.is_none_or(|(e,_)|error>e){worst=Some((error,k));}
            }
        }
        let Some((_,(a,b)))=worst else {return Ok((orig,tris));};
        if split_count==96 {break;}
        let sharing=tris.iter().enumerate().filter(|(_,tri)|tri.contains(&a)&&tri.contains(&b))
            .map(|(i,_)|i).collect::<Vec<_>>();
        let &[i,j]=sharing.as_slice() else {return Err(format!("Cylinder edge {a}..{b} not a free interior diagonal"));};
        let orient=|tri:[usize;3]|{
            (0..3).find_map(|k|{
                let (u,v)=(tri[k],tri[(k+1)%3]);
                (key(u,v)==key(a,b)).then_some((u,v,tri[(k+2)%3]))
            })
        };
        let (u,v,w)=orient(tris[i]).ok_or("First cylinder triangle missing diagonal")?;
        let (v2,u2,x)=orient(tris[j]).ok_or("Second cylinder triangle missing diagonal")?;
        if (u,v)!=(u2,v2)||w==x{return Err("Invalid directed cylinder edge".into());}
        let (sa,sb)=(cylinder_projection_sign(tris[i].map(|v|pack(points[v])),c),
                     cylinder_projection_sign(tris[j].map(|v|pack(points[v])),c));
        if sa.is_none()||sa!=sb{return Err("Cylinder edge adjoins a folded triangle".into());}
        let plan=|a:Position,b:Position|->Option<Position>{
            let ax=radial(a,c);let bx=radial(b,c);
            let na=len(ax);let nb=len(bx);
            if !(na>0.&&nb>0.)||dot(ax,bx)<=0. {return None;}
            let toward=std::array::from_fn(|i|ax[i]/na+bx[i]/nb);
            let d=len(toward);
            let h=(dot(diff(a,c.center),c.axis)+dot(diff(b,c.center),c.axis))*0.5;
            (d>0.).then(||std::array::from_fn(|i|c.center[i]+c.axis[i]*h+c.radius*toward[i]/d))
        };
        let m=points.len();
        let mid=plan(points[a],points[b]).ok_or("Cylinder diagonal is not a short arc")?;
        // The new point's target is held fixed thereafter. Subsequent
        // orientation validation compares against the same staged midpoint.
        points.push(mid); orig.push(mid);
        tris[i]=[u,m,w];tris[j]=[v,m,x];
        generated.extend([i,j,tris.len(),tris.len()+1]);
        for k in [i,j,tris.len(),tris.len()+1] {expected.insert(k,sa.unwrap());}
        tris.extend([[m,v,w],[m,u,x]]);
    }
    Err("Cylinder interior refinement exceeded local budget".into())
}

/// Only a unique existing *boundary* vertex is eligible. Interior, ambiguous,
/// and unmatched requests refuse rather than infer a neighboring edge.
pub(super) fn plan_neighbor(
    original:&[Position], triangles:&[[usize;3]], edits:&[SampleEdit],
    cylinder:Cylinder, tolerance:f64, max_shift:f64, exact_match:f64,
)->Option<Vec<(usize,Position)>> {
    if original.len()>200_000 || triangles.len()>200_000 || edits.len()>128 ||
       !val(cylinder.center)||!val(cylinder.axis)||(len(cylinder.axis)-1.).abs()>1e-10 ||
       !cylinder.radius.is_finite()||cylinder.radius<=tolerance ||
       !tolerance.is_finite() || !(tolerance>0. && max_shift>0. && max_shift<tolerance &&
        exact_match>0. && exact_match<max_shift) ||
       original.iter().any(|x|!val(*x)) {return None;}
    let mut incidences=BTreeMap::<(usize,usize),usize>::new();
    for [a,b,c] in triangles.iter().copied() {
        if a==b||b==c||a==c||[a,b,c].into_iter().any(|i|i>=original.len()) {return None;}
        for (u,v) in [(a,b),(b,c),(c,a)] {
            let count=incidences.entry((u.min(v),u.max(v))).or_default();
            *count+=1;
            if *count>2 {return None;}
        }
    }
    let boundary:BTreeSet<_>=incidences.into_iter().filter(|(_,count)|*count==1)
        .flat_map(|((a,b),_)|[a,b]).collect();
    let mut changed=BTreeMap::new();
    for ed in edits {
        if !val(ed.old)||!val(ed.new)||len(diff(ed.old,ed.new))>max_shift {return None;}
        let mut hits=boundary.iter().filter(|&&i|len(diff(original[i],ed.old))<=exact_match);
        let id=*hits.next()?;
        if hits.next().is_some()||changed.insert(id,ed.new).is_some() {return None;}
    }
    let normal=|[a,b,c]:[Position;3]|cross(diff(b,a),diff(c,a));
    for triangle in triangles {
        if !triangle.iter().any(|i|changed.contains_key(i)){continue;}
        let old=triangle.map(|i|original[i]);
        let new=triangle.map(|i|changed.get(&i).copied().unwrap_or(original[i]));
        let n=normal(old);let m=normal(new);
        if len(n)<=1e-14||len(m)<=1e-14||dot(n,m)<=0.||!on_cylinder(new,cylinder,tolerance){return None;}
    }
    Some(changed.into_iter().collect())
}

#[derive(Clone,Copy)]
pub(super) enum Support {
    Plane {center:Position,normal:Position},
    Round(Cylinder),
}

/// This variant consumes indices already associated with specific source
/// edge ordinals or a proved incident vertex fan. It never searches by
/// proximity and checks final emitted float coordinates of all new triangles.
pub(super) fn plan_indexed(
    original:&[Position], triangles:&[[usize;3]], edits:&[(usize,Position)],
    support:Support, tolerance:f64, corner_allowance:f64,
    authored:&BTreeMap<(usize,usize),usize>,
)->Result<Vec<(usize,Position)>,String> {
    if original.len()>200_000 || triangles.len()>200_000 || edits.is_empty() || edits.len()>128
        || !tolerance.is_finite() || !(0.<corner_allowance && corner_allowance<tolerance)
        || original.iter().any(|&p|!val(p)) {return Err("Invalid shared triangle or edit".into());}
    match &support {
        Support::Plane{center,normal} if !val(*center)||!val(*normal)||(len(*normal)-1.).abs()>1e-10=>return Err("Invalid exact support".into()),
        Support::Round(c) if !val(c.center)||!val(c.axis)||(len(c.axis)-1.).abs()>1e-10 ||
            !c.radius.is_finite() || c.radius<=tolerance=>return Err("Invalid exact support".into()),
        _=>{},
    }
    let mut changed=BTreeMap::new();
    for &(id,p) in edits {
        if !val(p) || len(diff(*original.get(id).ok_or("Unknown preview vertex")?,p))>corner_allowance ||
            changed.insert(id,p).is_some() {return Err("Invalid shared triangle or edit".into());}
    }
    let packed=|p:Position|p.map(|x|f64::from(x as f32));
    let normal=|[a,b,c]:[Position;3]|cross(diff(b,a),diff(c,a));
    let mut affected=BTreeSet::new();
    let mut refusals=Vec::new();
    let key=|a:usize,b:usize|(a.min(b),a.max(b));
    let mut counts=BTreeMap::new();
    for &[a,b,c] in triangles {
        for k in [key(a,b),key(b,c),key(c,a)] {
            *counts.entry(k).or_insert(0_u32)+=1;
        }
    }
    for (i,tri) in triangles.iter().copied().enumerate() {
        if tri.iter().any(|&id|id>=original.len()) {return Err("Invalid shared triangle or edit".into());}
        if !tri.iter().any(|id|changed.contains_key(id)) {continue;}
        let old=tri.map(|id|packed(original[id]));
        let new=tri.map(|id|packed(changed.get(&id).copied().unwrap_or(original[id])));
        let n=normal(old);let m=normal(new);
        if !new.into_iter().all(val) || len(n)<=1e-14 || len(m)<=1e-14 || dot(n,m)<=0. {
            return Err(format!("Triangle {i} loses orientation or degenerates"));
        }
        let error=|triangle:[Position;3]|match support {
            Support::Plane{center,normal}=>triangle.into_iter().map(|p|dot(diff(p,center),normal).abs()).fold(0.,f64::max),
            Support::Round(c)=>cylinder_error(triangle,c),
        };
        let departure=error(new);
        if !departure.is_finite() || departure>tolerance {
            let witness=if let Support::Round(c)=support {
                match cylinder_witness(new,c).1 {
                    Witness::Axis=>"projection contains axis".into(),
                    Witness::Vertex(j)=>format!("endpoint {}",tri[j]),
                    Witness::Segment(a,b)=>{
                        let e=key(tri[a],tri[b]);
                        let class=match (authored.get(&e),counts.get(&e)) {
                            (Some(id),_)=>format!("authored rim sample edge {id}"),
                            (None,Some(1))=>"other fixed preview rim".into(),
                            (None,Some(2))=>"interior diagonal".into(),
                            _=>"invalid edge incidence".into(),
                        };
                        format!("segment {}..{} ({class})",e.0,e.1)
                    },
                }
            } else {"planar support".into()};
            if refusals.len()<24 {refusals.push(format!(
                "T{i} {witness}: old {:.8}, new {:.8} mm",error(old),departure));}
        }
        affected.extend(tri.into_iter().filter(|id|changed.contains_key(id)));
    }
    if !refusals.is_empty() {return Err(refusals.join("; "));}
    (affected.len()==changed.len()).then(||changed.into_iter().collect()).ok_or_else(||"Edit has no adjacent triangle".into())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn small_radial_error_is_not_a_certificate_against_a_projected_fold() {
        let c=Cylinder{center:[0.;3],axis:[0.,0.,1.],radius:4.};
        let p=|theta:f64,height:f64,r:f64|[r*theta.cos(),r*theta.sin(),height].map(|x|f64::from(x as f32));
        let mesh=[p(-0.02,0.,4.),p(0.,1.,4.0002),p(0.02,2.00001,4.)];
        assert!(cylinder_error(mesh,c)<0.004);
        assert!(cylinder_projection_sign(mesh,c).is_none());
        let ordinary=[p(-0.02,0.,4.),p(0.02,0.,4.),p(0.02,1.,4.)];
        assert_eq!(cylinder_projection_sign(ordinary,c),Some(1.));
        assert_eq!(cylinder_projection_sign([ordinary[1],ordinary[0],ordinary[2]],c),Some(-1.));
    }
    #[test]
    fn distinguishes_failing_interior_and_fixed_chords() {
        let c=Cylinder{center:[0.;3],axis:[0.,0.,1.],radius:4.};
        let p=|theta:f64,z:f64|[4.*theta.cos(),4.*theta.sin(),z];
        let f=[p(-0.065,0.),p(0.,-1.),p(0.065,0.),p(0.,1.)];
        let (old,w)=cylinder_witness([f[0],f[1],f[2]],c);
        assert!(old>0.004 && matches!(w,Witness::Segment(2,0)));
        let old_tris=[[0,1,2],[0,2,3]];
        let edits=[(0,f[0])];
        let flip=flip_failing_cylinder_neighbors(&f,&old_tris,&edits,c,0.004,&BTreeMap::new()).unwrap();
        assert_eq!(flip,[[1,2,3],[1,3,0]]);
        let (refined, split)=refine_cylinder_neighbors(&f,&old_tris,&edits,c,0.004,&BTreeMap::new()).unwrap();
        assert_eq!(&refined[..4],&f);
        assert!(refined.len()>4 && split.len()>2);
        assert!(split.iter().all(|tri|cylinder_error(tri.map(|i|refined[i]),c)<=0.004));
        let mut locked=BTreeMap::new();locked.insert((0,2),42);
        assert!(flip_failing_cylinder_neighbors(&f,&old_tris,&edits,c,0.004,&locked).is_err());
        assert!(cylinder_error([f[0],f[1],f[3]],c)<0.004 &&
                cylinder_error([f[1],f[2],f[3]],c)<0.004);
        let shifted=[p(-0.06,0.),p(0.06,0.),p(0.,1.)];
        assert!(matches!(cylinder_witness(shifted,c).1,Witness::Segment(0,1)));
        assert!(cylinder_error(shifted,c)>0.004);
    }
    #[test]
    fn exact_cylinder_distance_checks_interior_not_only_vertices() {
        let c=Cylinder{center:[0.;3],axis:[0.,0.,1.],radius:10.};
        let same=[[10.,0.,0.],[10.,0.,1.],[10.,0.,3.]];
        assert!(cylinder_error(same,c)<1e-10);
        let rim=[[10.,0.,0.],[0.,10.,0.],[-10.,0.,0.]];
        assert!((cylinder_error(rim,c)-10.).abs()<1e-10);
        let w=0.03_f64;
        let arc=[[10.,0.,0.],[10.*w.cos(),10.*w.sin(),0.],[10.,0.,1.]];
        assert!((cylinder_error(arc,c)-10.*(1.-(w*0.5).cos())).abs()<1e-10);
    }
    #[test]
    fn checks_indexed_plane_repairs_after_packing() {
        let c=Support::Plane{center:[1000.0000151,0.,0.],normal:[1.,0.,0.]};
        let pos=[[1000.0039,0.,0.],[1000.0039,1.,0.],[1000.0039,0.,1.]];
        let good=[(0,[1000.0038,0.,0.])];
        let bad=[(0,[1000.003997841,0.,0.])];
        assert_eq!(plan_indexed(&pos,&[[0,1,2]],&good,c,0.004,0.0025,&BTreeMap::new()),Ok(good.to_vec()));
        assert!(plan_indexed(&pos,&[[0,1,2]],&bad,c,0.004,0.0025,&BTreeMap::new()).is_err());
        assert!(plan_indexed(&pos,&[],&good,c,0.004,0.0025,&BTreeMap::new()).is_err());
    }
    #[test]
    fn restricts_shared_edits_to_matched_safe_neighbor_vertices() {
        let c=Cylinder{center:[0.;3],axis:[0.,0.,1.],radius:14.};
        let p=|u:f64,z:f64|[14.*u.cos(),14.*u.sin(),z];
        let pos=[p(0.,0.),p(0.03,0.),p(0.,1.),p(0.03,1.)];
        let tris=[[0,1,2],[1,3,2]];
        let good=[SampleEdit{old:pos[0],new:[13.9996,0.,0.]}];
        assert_eq!(plan_neighbor(&pos,&tris,&good,c,0.004,0.0007,0.000001),Some(vec![(0,good[0].new)]));
        assert!(plan_neighbor(&pos,&[[0,1,3],[1,2,3],[2,0,3]],
            &[SampleEdit{old:pos[3],new:pos[3]}],c,0.004,0.0007,0.000001).is_none());
        let long=[p(0.,0.),p(0.12,0.),p(0.,1.),p(0.12,1.)];
        assert!(plan_neighbor(&long,&tris,&good,c,0.004,0.0007,0.000001).is_none());
    }
}
