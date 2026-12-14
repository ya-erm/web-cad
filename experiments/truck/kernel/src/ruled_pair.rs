//! Assemble a paired ruled-face display patch. All edits live in private
//! staging vectors until the exact surface, seam and corner gates pass.
use crate::{boundary_collapse::collapse_plane_corner,ruled_candidate,shared_seam,shared_update::{self,Cylinder,Support}};
use monstertruck_io::step::load::{
    convert::StepCompressedTrimmedShell,
    step_geometry::{ElementarySurface,Faces,InnerSpace,ParametricSurface,Point3,
        PolygonMesh,PolylineCurve,StandardAttributes,Surface,Vector3},
};
use monstertruck_topology::compress::CompressedEdge;
use std::collections::{BTreeMap,BTreeSet};

type P=[f64;3];
type Tri=[usize;3];

struct Use {
    id:usize,
    forward:bool,
    ends:[usize;2],
    ids:Vec<usize>,
}
struct Face {
    index:usize,
    points:Vec<P>,
    tris:Vec<Tri>,
    uses:Vec<Use>,
    outward:bool,
}
fn xyz(p:Point3)->P {[p.x,p.y,p.z]}
fn vec(v:Vector3)->P {[v.x,v.y,v.z]}
fn norm(a:P,b:P)->f64 {(a[0]-b[0]).hypot(a[1]-b[1]).hypot(a[2]-b[2])}
fn exact_support(surface:&Surface)->Option<Support> {
    match surface {
        Surface::ElementarySurface(ElementarySurface::Plane(p))=>{
            let center=p.subs(0.,0.);
            let normal=p.uder(0.,0.).cross(p.vder(0.,0.)).normalize();
            Some(Support::Plane{center:xyz(center),normal:vec(normal)})
        },
        Surface::ElementarySurface(ElementarySurface::CylindricalSurface(p))=>{
            let a=p.subs(0.,0.);
            let c=a+(p.subs(std::f64::consts::PI,0.)-a)*0.5;
            let axis=p.vder(0.,0.).normalize();
            Some(Support::Round(Cylinder{center:xyz(c),axis:vec(axis),radius:(a-c).magnitude()}))
        },
        _=>None,
    }
}

/// 'old' reads the original mesh only. The caller installs none or all of
/// the returned patches. No writes to the original shell or its edge curves.
pub(super) fn patches<'a>(
    shell:&StepCompressedTrimmedShell, shared:&[CompressedEdge<PolylineCurve<Point3>>],
    root:usize, old:impl Fn(usize)->Option<&'a PolygonMesh>,
)->Result<Vec<(usize,PolygonMesh)>,String> {
    let candidate=ruled_candidate::propose(shell,shared,root)?;
    let root_face=shell.faces.get(root).ok_or("Unknown ruled face")?;
    let root_edges:BTreeSet<_>=candidate.chains.iter().map(|u|u.edge).collect();
    let corners:BTreeSet<_>=candidate.chains.iter().flat_map(|u|u.corner_ids).collect();
    let mut desired=BTreeMap::<(usize,usize),P>::new();
    let mut staged=Vec::new();
    let mut main=Face{index:root,points:candidate.mesh.points,tris:candidate.mesh.triangles,
        uses:Vec::new(),outward:root_face.orientation};
    let [wire]=root_face.boundaries.as_slice() else { return Err("Unexpected ruled face wire".into()); };
    for (u,s) in candidate.chains.into_iter().zip(wire) {
        if u.edge!=s.index {return Err("Ruled candidate changed edge identity".into());}
        let (a,b)=shared[u.edge].vertices;
        for i in 1..u.ordinals.len()-1 {
            let p=main.points[u.mesh_indices[i]];
            if norm(p,xyz(shared[u.edge].curve.0[u.ordinals[i]]))>0.0007 {return Err("Excess ruled interior adjustment".into());}
            desired.insert((u.edge,u.ordinals[i]),p);
        }
        main.uses.push(Use{id:u.edge,forward:s.orientation,ends:[a,b],ids:u.mesh_indices});
    }
    staged.push(main);
    for (fi,face) in shell.faces.iter().enumerate() {
        if fi==root {continue;}
        let involved=face.boundaries.iter().flatten().filter(|u|{
            let (a,b)=shared[u.index].vertices;
            root_edges.contains(&u.index)||corners.contains(&a)||corners.contains(&b)
        }).collect::<Vec<_>>();
        if involved.is_empty(){continue;}
        if staged.len()>16 {return Err("Too many affected ruled seam faces".into());}
        let shape=old(fi).ok_or("Missing adjacent preview")?;
        let support=exact_support(&face.surface).ok_or_else(||format!("Unsupported seam neighbor {fi}"))?;
        let mut plan=Face{index:fi,points:shape.positions().iter().copied().map(xyz).collect(),
            tris:shape.faces().triangle_iter().map(|t|t.map(|v|v.pos)).collect(),uses:Vec::new(),outward:face.orientation};
        let mut edits=BTreeMap::<usize,P>::new();
        let mut vertex_uses=BTreeMap::<usize,BTreeSet<usize>>::new();
        for use_ in involved {
            let ed=&shared[use_.index];
            let (a,b)=ed.vertices;
            if a==b || ed.curve.0.len()<2 || ed.curve.0.len()>128 {return Err("Invalid shared trim chain".into());}
            let (from,to)=if use_.orientation {(a,b)} else {(b,a)};
            let ends=[xyz(shell.vertices[from]),xyz(shell.vertices[to])];
            let n=ed.curve.0.len();
            let raw=[xyz(ed.curve.0[0]),xyz(ed.curve.0[n-1])];
            let forward=norm(ends[0],raw[0])<0.0025&&norm(ends[1],raw[1])<0.0025;
            let reverse=norm(ends[0],raw[1])<0.0025&&norm(ends[1],raw[0])<0.0025;
            if forward==reverse {return Err(format!("Ambiguous edge endpoint order {}:{fi}",use_.index));}
            let order=(0..n).map(|i|if forward {i} else {n-1-i}).collect::<Vec<_>>();
            let samples=order.iter().map(|&i|xyz(ed.curve.0[i])).collect::<Vec<_>>();
            let ids=shared_seam::resolve_chain(&plan.points,&plan.tris,&samples,ends,0.0025)
                .ok_or_else(||format!("No matching directed polygon chain {}:{fi}",use_.index))?;
            for (i,&id) in ids.iter().enumerate() {
                let v=if i==0 {Some(from)} else if i==n-1 {Some(to)} else {None};
                if let Some(v)=v {
                    if corners.contains(&v) {
                        vertex_uses.entry(v).or_default().insert(id);
                    }
                } else if let Some(&p)=desired.get(&(use_.index,order[i])) {
                    if norm(p,plan.points[id])>0.0007 {return Err("Cannot apply shared interior correction".into());}
                    if p!=plan.points[id] && edits.insert(id,p).is_some_and(|q|q!=p) {return Err("Duplicate conflicting seam edit".into());}
                }
            }
            plan.uses.push(Use{id:use_.index,forward:use_.orientation,ends:[a,b],ids});
        }
        // Only a proved adjacent split-plane corner is eligible for collapse.
        // Perform it first, checking its complete old/new triangle fan, so
        // later mapped edits validate against the staged mesh.
        for (v,uses) in vertex_uses {
            let ids=uses.into_iter().collect::<Vec<_>>();
            let target=xyz(shell.vertices[v]);
            match ids.as_slice() {
                &[id]=>{
                    if plan.points[id]!=target&&edits.insert(id,target).is_some_and(|p|p!=target){
                        return Err("Corner mapping conflicts with interior edit".into());}
                },
                &[a,b]=>{
                    let Support::Plane{center,normal}=support else {return Err("Nonplanar split preview corner".into());};
                    if edits.contains_key(&a)||edits.contains_key(&b) {return Err("Corner collapse intersects edited sample".into());}
                    plan.tris=collapse_plane_corner(&plan.points,&plan.tris,[a,b],target,center,normal,0.004,0.0025)
                        .ok_or_else(||format!("Split planar corner could not be collapsed: {fi}:{v}"))?;
                    plan.points[a]=target;
                    for u in &mut plan.uses {
                        for i in &mut u.ids {if *i==b {*i=a;}}
                    }
                },
                _=>return Err("Corner assigned too many mesh indices".into()),
            };
        }
        if !edits.is_empty() {
            let edits=edits.into_iter().collect::<Vec<_>>();
            let authored=plan.uses.iter().flat_map(|u|u.ids.windows(2).map(move |w|
                ((w[0].min(w[1]),w[0].max(w[1])),u.id))).collect();
            let verify=|points:&[P],tri:&[[usize;3]]|shared_update::plan_indexed(
                points,tri,&edits,support,0.004,0.0025,&authored);
            let verified=match verify(&plan.points,&plan.tris) {
                Ok(edits)=>edits,
                Err(why)=>{
                    let Support::Round(c)=support else {return Err(format!("Adjacent preview face {fi}: {why}"));};
                    let flipped=shared_update::flip_failing_cylinder_neighbors(
                        &plan.points,&plan.tris,&edits,c,0.004,&authored);
                    let (p,t)=match flipped {
                        Ok(t)=>(plan.points.clone(),t),
                        Err(_)=>shared_update::refine_cylinder_neighbors(
                            &plan.points,&plan.tris,&edits,c,0.004,&authored)
                            .map_err(|e|format!("Adjacent preview face {fi}: {e}; {why}"))?,
                    };
                    let checked=verify(&p,&t).map_err(|e|format!("Retessellated face {fi}: {e}"))?;
                    plan.points=p;
                    plan.tris=t;
                    checked
                },
            };
            for (i,p) in verified {plan.points[i]=p;}
        }
        staged.push(plan);
    }
    let mut metadata=Vec::new();
    let mut points=Vec::new();
    for face in &staged {
        let outward=face.tris.iter().map(|&[a,b,c]|if face.outward {[a,b,c]} else {[a,c,b]}).collect::<Vec<_>>();
        for u in &face.uses {
            let mut ids=u.ids.clone();
            if !face.outward{ids.reverse();}
            if !shared_seam::oriented_chain(&outward,&ids){
                return Err(format!("Wrong preview seam direction or boundary: {}:{}",face.index,u.id));}
            points.push(ids.into_iter().map(|i|face.points[i].map(|x|x as f32)).collect::<Vec<_>>());
            metadata.push((face.index,u.id,u.ends,face.outward==u.forward));
        }
    }
    let uses=metadata.into_iter().zip(&points).map(|((face,edge,canonical_ends,forward),samples)|
        shared_seam::EdgeUse{face,edge,canonical_ends,forward,samples}).collect::<Vec<_>>();
    if !shared_seam::paired_seams(&uses,&root_edges,&corners){return Err("Edited seam or full corner fan did not pair".into());}
    Ok(staged.into_iter().map(|face|{
        let mut faces=Faces::default();
        for tri in face.tris {faces.push(tri);}
        let positions=face.points.into_iter().map(|[x,y,z]|Point3::new(x,y,z)).collect();
        (face.index,PolygonMesh::new(StandardAttributes{positions,..Default::default()},faces))
    }).collect())
}
