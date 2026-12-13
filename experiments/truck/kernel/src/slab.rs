//! Exact planar arrangement faces stitched across horizontal slabs.
use serde::Deserialize;
use std::collections::HashMap;
use truck_modeling::{builder, Edge, Face, InnerSpace, Point3, Shell, Solid, Vector3, Vertex, Wire};

#[derive(Deserialize)]
pub struct SlabSpec {pub plan:Plan}
#[derive(Deserialize)]
pub struct Plan {
    normal:[f64;3], levels:Vec<f64>, points:Vec<[f64;3]>, edges:Vec<EdgeSpec>,
    walls:Vec<Wall>, faces:Vec<Cap>,
}
#[derive(Deserialize)]
struct EdgeSpec {nodes:[usize;2], via:Option<[f64;3]>}
#[derive(Deserialize)]
struct Wall {layer:usize, edge:i32}
#[derive(Deserialize)]
struct Cap {level:usize, up:bool, wires:Vec<Vec<i32>>}

struct Topology<'a>{
    plan:&'a Plan, normal:Vector3,
    nodes:HashMap<(usize,usize),Vertex>,
    horiz:HashMap<(usize,usize),Edge>,
    vert:HashMap<(usize,usize),Edge>,
}
impl Topology<'_>{
    fn vertex(&mut self,level:usize,node:usize)->Result<Vertex,String>{
        let z=*self.plan.levels.get(level).ok_or("Invalid slab level")?;
        let p=Point3::from(*self.plan.points.get(node).ok_or("Invalid slab vertex")?)+self.normal*z;
        if ![p.x,p.y,p.z].into_iter().all(f64::is_finite){return Err("Non-finite slab vertex".into());}
        Ok(self.nodes.entry((level,node)).or_insert_with(||builder::vertex(p)).clone())
    }
    fn rim(&mut self,level:usize,id:i32)->Result<Edge,String>{
        let i=(id.unsigned_abs() as usize).checked_sub(1).ok_or("Undirected slab edge")?;
        if let Some(e)=self.horiz.get(&(level,i)){return Ok(if id<0{e.inverse()}else{e.clone()});}
        let EdgeSpec{nodes:[a,b],via}=*self.plan.edges.get(i).ok_or("Invalid planar edge index")?;
        let a=self.vertex(level,a)?;
        let b=self.vertex(level,b)?;
        let chord=b.point()-a.point();
        if chord.magnitude2()<1e-14{return Err("Degenerate planar edge".into());}
        let e=if let Some(via)=via{
            let p=Point3::from(via)+self.normal*self.plan.levels[level];
            if ![p.x,p.y,p.z].into_iter().all(f64::is_finite) || chord.cross(p-a.point()).magnitude2()<1e-18{
                return Err("Degenerate planar arc".into());
            }
            builder::circle_arc(&a,&b,p)
        }else{builder::line(&a,&b)};
        self.horiz.insert((level,i),e.clone());
        Ok(if id<0{e.inverse()}else{e})
    }
    fn vertical(&mut self,layer:usize,node:usize)->Result<Edge,String>{
        if let Some(e)=self.vert.get(&(layer,node)){return Ok(e.clone());}
        let a=self.vertex(layer,node)?;
        let b=self.vertex(layer.checked_add(1).ok_or("Invalid slab layer")?,node)?;
        let e=builder::line(&a,&b);
        self.vert.insert((layer,node),e.clone());
        Ok(e)
    }
}
pub fn build(plan:&Plan)->Result<Solid,String>{
    let normal=Vector3::from(plan.normal);
    if !normal.magnitude().is_finite() || (normal.magnitude()-1.).abs()>1e-7 ||
       plan.levels.len()<2 || plan.levels.len()>48 ||
       plan.levels.iter().any(|v|!v.is_finite()) ||
       plan.levels.windows(2).any(|v|v[1]-v[0]<1e-7) ||
       plan.points.len()>1000 || plan.edges.len()>800 || plan.faces.len()+plan.walls.len()>8000 {
        return Err("Invalid slab graph".into());
    }
    let mut topo=Topology{plan,normal,nodes:HashMap::new(),horiz:HashMap::new(),vert:HashMap::new()};
    let mut faces=Vec::new();
    for w in &plan.walls{
        let i=(w.edge.unsigned_abs() as usize).checked_sub(1).ok_or("Missing slab wall edge")?;
        let [a,b]=plan.edges.get(i).ok_or("Invalid slab wall edge")?.nodes;
        let base=topo.rim(w.layer,(i+1) as i32)?;
        let cap=topo.rim(w.layer.checked_add(1).ok_or("Invalid slab wall layer")?,(i+1) as i32)?;
        let e_b=topo.vertical(w.layer,b)?;
        let e_a=topo.vertical(w.layer,a)?;
        let swept:Face=builder::tsweep(&base,normal*(plan.levels[w.layer+1]-plan.levels[w.layer]));
        let wire=Wire::from(vec![base,e_b,cap.inverse(),e_a.inverse()]);
        let f=Face::try_new(vec![wire],swept.oriented_surface()).map_err(|e|format!("Slab wall: {e}"))?;
        faces.push(if w.edge<0{f.inverse()}else{f});
    }
    for cap in &plan.faces{
        let wires=cap.wires.iter().map(|edges|{
            let wire=edges.iter().map(|i|topo.rim(cap.level,*i)).collect::<Result<Vec<_>,_>>()?;
            let w=Wire::from(wire);
            Ok(if cap.up{w}else{w.inverse()})
        }).collect::<Result<Vec<_>,String>>()?;
        faces.push(builder::try_attach_plane(&wires).map_err(|e|format!("Planar slab cap: {e}"))?);
    }
    Solid::try_new(vec![faces.into_iter().collect::<Shell>()]).map_err(|e|format!("Not one closed slab solid: {e}"))
}
