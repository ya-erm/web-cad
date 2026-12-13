//! Refill a certified stepped planar aperture inside an imported wall.
//! Keep all unrelated STEP faces and their original boundaries.
use monstertruck_modeling::{builder,BoundingBox,Curve,Face,InnerSpace,ParametricSurface3D,
    Point3,Solid,Surface,Vector3,Wire};
use monstertruck_topology::compress::{CompressedFace,CompressedShell};
use serde::Deserialize;
use std::collections::HashSet;
use crate::import_cuts::{carrier,edge_hull};

type Error=Box<dyn std::error::Error>;
type Shell=CompressedShell<Point3,Curve,Surface>;
const EPS:f64=1e-7;
#[derive(Clone,Copy,Deserialize)]
pub(crate) struct WindowEdge { pub from:[f64;3], pub via:Option<[f64;3]> }

#[derive(Clone,Copy)]
struct Limits { low:Point3, high:Point3 }
impl Limits {
    fn new(low:Point3,high:Point3)->Result<Self,Error>{
        if [low.x,low.y,low.z,high.x,high.y,high.z].into_iter().all(f64::is_finite)
            && high.x-low.x>EPS && high.y-low.y>EPS && high.z-low.z>EPS {
            Ok(Self{low,high})
        }else{Err("Invalid aperture patch bounds".into())}
    }
    fn contains_xz(self,p:Point3)->bool {
        p.x>self.low.x+EPS&&p.x<self.high.x-EPS&&p.z>self.low.z+EPS&&p.z<self.high.z-EPS
    }
    fn overlaps_xz(self,b:BoundingBox<Point3>)->bool{
        let l=b.min();let h=b.max();
        l.x<self.high.x+EPS&&h.x>self.low.x-EPS&&l.z<self.high.z+EPS&&h.z>self.low.z-EPS
    }
}
fn y_plane(t:&Shell,f:&CompressedFace<Surface>)->Option<(f64,f64)>{
    if !matches!(f.surface,Surface::Plane(_)){return None;}
    let n=f.surface.normal(0.,0.).y*if f.orientation{1.}else{-1.};
    if n.abs()<1.-EPS{return None;}
    let (i,_)=t.edges.get(f.boundaries.first()?.first()?.index)?.vertices;
    Some((t.vertices[i].y,n))
}
fn straight_quad(t:&Shell, ids:&[usize], y:f64)->Option<Limits>{
    if ids.len()!=4{return None;}
    let vertices=ids.iter().flat_map(|&i|{
        let (a,b)=t.edges[i].vertices;[a,b]
    }).collect::<HashSet<_>>();
    if vertices.len()!=4{return None;}
    let points=vertices.iter().map(|&j|t.vertices[j]).collect::<Vec<_>>();
    let bbox:BoundingBox<Point3>=points.iter().copied().collect();
    let a=bbox.min();let b=bbox.max();
    if b.x-a.x<=EPS||b.z-a.z<=EPS||points.iter().any(|p|(p.y-y).abs()>EPS){return None;}
    if ids.iter().any(|&i|{
        let e=&t.edges[i];let p=t.vertices[e.vertices.0];let q=t.vertices[e.vertices.1];
        !(matches!(carrier(&e.curve),Curve::Line(_)) &&
          (((p.x-q.x).abs()<=EPS)^((p.z-q.z).abs()<=EPS)))
    }){return None;}
    if points.iter().any(|p|!((p.x-a.x).abs()<=EPS||(p.x-b.x).abs()<=EPS)||
        !((p.z-a.z).abs()<=EPS||(p.z-b.z).abs()<=EPS)){return None;}
    Some(Limits{low:a,high:b})
}

fn footprint_membership(t:&Shell,f:&CompressedFace<Surface>,ignored:Option<usize>,seat:Limits)->Result<bool,Error>{
    let x=(seat.low.x+seat.high.x)*0.5;let z=(seat.low.z+seat.high.z)*0.5;
    let mut inside=false;
    for (j,wire) in f.boundaries.iter().enumerate(){
        if ignored==Some(j){continue;}
        for ei in wire {
            let e=&t.edges[ei.index];let p=t.vertices[e.vertices.0];let q=t.vertices[e.vertices.1];
            let h=edge_hull(t,ei.index).ok_or("Cannot certify planar aperture boundary")?;
            let b:BoundingBox<Point3>=h.into_iter().collect();
            if seat.overlaps_xz(b){return Err("Patch footprint crosses another planar boundary".into());}
            // Chord replacement is only for the membership predicate:
            // a certified hull disjoint from the query contains both paths.
            if ((p.z>z)!=(q.z>z))&&x<p.x+(q.x-p.x)*(z-p.z)/(q.z-p.z){inside=!inside;}
        }
    }
    Ok(inside)
}

fn winding(t:&Shell,items:impl Iterator<Item=(usize,bool)>)->f64 {
    items.map(|(i,dir)|{
        let e=&t.edges[i];let a=t.vertices[e.vertices.0];let b=t.vertices[e.vertices.1];
        (a.x*b.z-a.z*b.x)*if dir{1.}else{-1.}
    }).sum()
}

pub(crate) fn replace(solid:&Solid,low:Point3,high:Point3,window:Option<&[WindowEdge]>)->Result<Solid,Error>{
    use monstertruck_modeling::bounding::certified_surface_bounding_box;
    let seat=Limits::new(low,high)?;
    let mut packed=solid.compress();
    if packed.boundaries.len()!=1{return Err("Seating patch needs one exterior STEP shell".into());}
    let t=&mut packed.boundaries[0];
    let mut front_candidates=vec![];
    for(i,f) in t.faces.iter().enumerate(){
        if !y_plane(t,f).is_some_and(|(y,n)|(y-high.y).abs()<EPS&&n>0.){continue;}
        for (j,w) in f.boundaries.iter().enumerate().skip(1) {
            let ids=w.iter().map(|e|e.index).collect::<Vec<_>>();
            if let Some(r)=straight_quad(t,&ids,high.y) {
                if seat.contains_xz(r.low)&&seat.contains_xz(r.high){front_candidates.push((i,j,ids,r));}
            }
        }
    }
    if front_candidates.len()!=1{return Err("No unique contained rectangular front aperture".into());}
    let (front,front_wire,front_e,old)=front_candidates.pop().unwrap();
    let mut removed=HashSet::new();let mut inner_edges=Vec::new();let mut inner_y=None;
    for e in &front_e {
        let mut adjacent=t.faces.iter().enumerate().filter(|(i,f)|*i!=front&&f.boundaries.iter().flatten().any(|x|x.index==*e));
        let (i,f)=adjacent.next().ok_or("Missing old aperture wall")?;
        if adjacent.next().is_some()||!removed.insert(i)||f.boundaries.len()!=1||f.boundaries[0].len()!=4||
           !matches!(f.surface,Surface::Plane(_))||f.surface.normal(0.,0.).y.abs()>EPS{
            return Err("Expected independent straight aperture walls".into());
        }
        for e2 in &f.boundaries[0] {
            let b=&t.edges[e2.index];let p=t.vertices[b.vertices.0];let q=t.vertices[b.vertices.1];
            if !matches!(carrier(&b.curve),Curve::Line(_)){return Err("Nonlinear old aperture wall".into());}
            if (p.y-q.y).abs()<EPS && p.y<high.y-EPS {
                if p.y<low.y+EPS||inner_y.is_some_and(|y:f64|(y-p.y).abs()>EPS){return Err("Aperture does not have one inset cap".into());}
                inner_y=Some(p.y);inner_edges.push(e2.index);
            }
        }
    }
    let y=inner_y.ok_or("No inset wall plane")?;
    let back_rect=straight_quad(t,&inner_edges,y).ok_or("Inset aperture does not form a rectangle")?;
    if (back_rect.low.x-old.low.x).abs()>EPS||(back_rect.low.z-old.low.z).abs()>EPS||
       (back_rect.high.x-old.high.x).abs()>EPS||(back_rect.high.z-old.high.z).abs()>EPS{
       return Err("Old aperture tapers".into());
    }
    let mut back_c=vec![];
    for(i,f) in t.faces.iter().enumerate(){
        if !y_plane(t,f).is_some_and(|(z,n)|(z-y).abs()<EPS&&n<0.){continue;}
        for(j,w) in f.boundaries.iter().enumerate().skip(1){
            if w.len()==4&&w.iter().all(|e|inner_edges.contains(&e.index)){back_c.push((i,j));}
        }
    }
    if back_c.len()!=1 {return Err("No unique planar inset seat".into());}
    let (back,back_wire)=back_c[0];
    if !footprint_membership(t,&t.faces[front],Some(front_wire),seat)?||
       !footprint_membership(t,&t.faces[back],Some(back_wire),seat)?{
        return Err("Patch is not inside both old wall outlines".into());
    }
    // Verify every other face is separated from the replacement patch.
    // A plane may be rejected by its support before any expensive bounds.
    for(i,f) in t.faces.iter().enumerate(){
        if i==front||i==back||removed.contains(&i){continue;}
        if matches!(f.surface,Surface::Plane(_)){
            let n=f.surface.normal(0.,0.);
            let first=f.boundaries.first().and_then(|w|w.first()).ok_or("Empty imported face")?;
            let p=t.vertices[t.edges[first.index].vertices.0];
            let center=low+(high-low)*0.5;
            let span=high-low;
            let extent=0.5*(n.x.abs()*span.x+n.y.abs()*span.y+n.z.abs()*span.z);
            if (center-p).dot(n).abs()>extent+EPS{continue;}
        }
        let hull=f.boundaries.iter().flatten().map(|e|edge_hull(t,e.index)).collect::<Option<Vec<_>>>()
            .ok_or("Cannot certify a nearby STEP face boundary against aperture patch")?;
        let points=hull.into_iter().flatten().collect::<Vec<_>>();
        let bb=certified_surface_bounding_box(&f.surface,Some(&points))
            .ok_or("Cannot certify a STEP face against aperture patch")?;
        if !seat.overlaps_xz(bb)||bb.max().y<low.y-EPS||bb.min().y>high.y+EPS{continue;}
        if y_plane(t,f).is_some_and(|(z,_)|(z-low.y).abs()<EPS||(z-high.y).abs()<EPS) && !footprint_membership(t,f,None,seat)?{
            continue;
        }
        return Err(format!("Other STEP face {i} intersects the aperture patch bounds").into());
    }
    let old_sign=|f:usize,w:usize|winding(t,t.faces[f].boundaries[w].iter().map(|a|(a.index,a.orientation)));
    let (top_sign,back_sign)=(old_sign(front,front_wire),old_sign(back,back_wire));
    if top_sign.abs()<EPS||back_sign.abs()<EPS{return Err("No orientation for old aperture openings".into());}
    // Build the replacement exact pad and optional rounded window as Truck
    // prisms, reuse their rim edges at the shared STEP faces, then extract.
    let pad_points=[[low.x,low.y,low.z],[low.x,low.y,high.z],[high.x,low.y,high.z],[high.x,low.y,low.z]];
    let pad=pad_points.map(|from|WindowEdge{from,via:None});
    let mut new_pad=extend(t,&pad,low.y,y,false)?;
    let sign=|t:&Shell,r:&CompressedFace<Surface>|winding(t,r.boundaries[0].iter().map(|e|(e.index,e.orientation)));
    let new=sign(t,&new_pad.1);
    if new*back_sign<0.{reverse(&mut new_pad.1.boundaries[0],|e|e.orientation=!e.orientation);}
    t.faces[back].boundaries[back_wire]=new_pad.1.boundaries.pop().unwrap();
    if let Some(window)=window {
        if window.len()<4||window.len()>24||window.iter().flat_map(|e|[Some(e.from),e.via]).flatten().any(|p|!old.contains_xz(Point3::from(p))){
            return Err("Rounded replacement window must fit inside the old aperture".into());
        }
        let mut liner=extend(t,window,low.y,high.y,true)?;
        for e in &liner.1.boundaries[0]{
            let h=edge_hull(t,e.index).ok_or("Uncertified curved aperture rim")?;
            if h.into_iter().any(|p|!old.contains_xz(p)){
                return Err("Rounded aperture carrier leaves the old opening".into());
            }
        }
        let new=sign(t,&liner.1);
        if new*top_sign<0.{reverse(&mut liner.1.boundaries[0],|e|e.orientation=!e.orientation);}
        t.faces[front].boundaries[front_wire]=liner.1.boundaries.pop().unwrap();
        let low_sign=sign(t,&new_pad.0);
        if low_sign*sign(t,&liner.0)>0.{reverse(&mut liner.0.boundaries[0],|e|e.orientation=!e.orientation);}
        new_pad.0.boundaries.push(liner.0.boundaries.pop().unwrap());
    }else{t.faces[front].boundaries.remove(front_wire);}
    t.faces.push(new_pad.0);
    t.faces=std::mem::take(&mut t.faces).into_iter().enumerate().filter_map(|(i,f)|(!removed.contains(&i)).then_some(f)).collect();
    t.vertex_stable_ids=None;t.edge_stable_ids=None;t.face_stable_ids=None;
    Ok(Solid::extract(packed)?)
}

fn reverse<T>(ring:&mut[T],invert:impl Fn(&mut T)){
    ring.reverse();for item in ring{invert(item);}
}

fn extend(target:&mut Shell,segments:&[WindowEdge],lo:f64,hi:f64,invert:bool)
    ->Result<(CompressedFace<Surface>,CompressedFace<Surface>),Error>{
    let at=|p:[f64;3]|Point3::new(p[0],lo,p[2]);
    let verts=segments.iter().map(|s|builder::vertex(at(s.from))).collect::<Vec<_>>();
    let wire:Wire=segments.iter().enumerate().map(|(i,s)|{
        let a=&verts[i];let b=&verts[(i+1)%verts.len()];
        match s.via {Some(p)=>builder::circle_arc(a,b,at(p)),None=>builder::line(a,b)}
    }).collect();
    let mut face:Face=builder::try_attach_plane(vec![wire])?;
    if face.oriented_surface().normal(0.,0.).y<0.{face.invert();}
    let part:Solid=builder::extrude(&face,Vector3::new(0.,hi-lo,0.));
    let mut packed=part.compress();let shell=packed.boundaries.pop().ok_or("No seating patch shell")?;
    let offset=target.edges.len();let vox=target.vertices.len();
    let mut end:[Option<CompressedFace<Surface>>;2]=[None,None];
    for mut f in shell.faces{
        let mut on=[true,true];
        for e in f.boundaries.iter_mut().flatten(){
            let(a,b)=shell.edges[e.index].vertices;
            for (j,y) in [lo,hi].into_iter().enumerate(){
                on[j]&=(shell.vertices[a].y-y).abs()<EPS&&(shell.vertices[b].y-y).abs()<EPS;
            }
            e.index+=offset;
        }
        if invert {f.orientation=!f.orientation;}
        if let Some(i)=on.iter().position(|a|*a){
            if end[i].replace(f).is_some(){return Err("Multiple patch cap faces".into());}
        }else{target.faces.push(f);}
    }
    target.vertices.extend(shell.vertices);
    target.edges.extend(shell.edges.into_iter().map(|mut e|{e.vertices.0+=vox;e.vertices.1+=vox;e}));
    Ok((end[0].take().ok_or("No lower patch cap")?,end[1].take().ok_or("No upper patch cap")?))
}
