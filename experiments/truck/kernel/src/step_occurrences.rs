//! Resolve AP214/AP242 rigid product occurrences without losing analytic shells.
//! Geometry is tessellated in product coordinates; the occurrence transform
//! remains attached separately and is applied only to the display positions.
use std::collections::{BTreeMap, BTreeSet};
use truck_modeling::{InnerSpace, Vector3};
use monstertruck_io::step::load::step_p21::ast::{EntityInstance, Name, Parameter, Record};

#[derive(Clone, Copy, Debug)]
pub(super) struct Pose {
    axes: [Vector3; 3],
    origin: Vector3,
}
impl Pose {
    fn identity() -> Self {
        Self { axes: [Vector3::unit_x(), Vector3::unit_y(), Vector3::unit_z()], origin: Vector3::new(0.,0.,0.) }
    }
    fn vector(self, v: Vector3) -> Vector3 { self.axes[0]*v.x + self.axes[1]*v.y + self.axes[2]*v.z }
    fn point(self, v: Vector3) -> Vector3 { self.vector(v) + self.origin }
    fn then(self, inner: Self) -> Self {
        Self { axes: inner.axes.map(|axis| self.vector(axis)), origin: self.point(inner.origin) }
    }
    fn inverse(self) -> Self {
        let [x,y,z] = self.axes;
        let mut p = Self { axes: [Vector3::new(x.x,y.x,z.x), Vector3::new(x.y,y.y,z.y), Vector3::new(x.z,y.z,z.z)], origin: Vector3::new(0.,0.,0.) };
        p.origin = p.vector(-self.origin);
        p
    }
    pub(super) fn apply(self, mesh: &mut [f32]) -> Result<(),String> {
        for p in mesh.chunks_exact_mut(3) {
            let v = self.point(Vector3::new(p[0] as f64,p[1] as f64,p[2] as f64));
            if [v.x,v.y,v.z].iter().any(|x| !x.is_finite() || x.abs() > 1e9) { return Err("Non-finite or unbounded STEP placement".into()); }
            p.copy_from_slice(&[v.x as f32,v.y as f32,v.z as f32]);
        }
        Ok(())
    }
}
type Records<'a> = BTreeMap<u64, &'a Record>;
const INVALID: &str = "Unsupported or inconsistent STEP product placement";
fn args(r: &Record) -> Result<&[Parameter], &'static str> {
    match &r.parameter { Parameter::List(p)=>Ok(p), _=>Err(INVALID) }
}
fn entity(p: &Parameter) -> Result<u64, &'static str> {
    match p { Parameter::Ref(Name::Entity(n))=>Ok(*n), _=>Err(INVALID) }
}
fn reference(r: &Record, i: usize) -> Result<u64, &'static str> {
    args(r)?.get(i).ok_or(INVALID).and_then(entity)
}
fn list_refs(r: &Record, i: usize) -> Result<Vec<u64>, &'static str> {
    match args(r)?.get(i) {
        Some(Parameter::List(items)) => items.iter().map(entity).collect(),
        _ => Err(INVALID),
    }
}
fn record<'a>(rows: &Records<'a>, id: u64, kind: &str) -> Result<&'a Record, &'static str> {
    rows.get(&id).copied().filter(|r| r.name == kind).ok_or(INVALID)
}
fn vector(r: &Record) -> Result<Vector3, &'static str> {
    let Some(Parameter::List(p)) = args(r)?.get(1) else { return Err(INVALID) };
    let num = |value: &Parameter| match value { Parameter::Real(x) => Ok(*x), Parameter::Integer(x) => Ok(*x as f64), _=>Err(INVALID) };
    let [x,y,z] = p.as_slice() else { return Err(INVALID) };
    let v = Vector3::new(num(x)?,num(y)?,num(z)?);
    if [v.x,v.y,v.z].iter().any(|n| !n.is_finite() || n.abs()>1e9) { return Err(INVALID); }
    Ok(v)
}
fn placement(rows: &Records<'_>, id: u64) -> Result<Pose,&'static str> {
    let r = record(rows,id,"AXIS2_PLACEMENT_3D")?;
    let optional = |i, fallback| match args(r)?.get(i) {
        Some(Parameter::NotProvided) | None => Ok(fallback),
        Some(p) => vector(record(rows,entity(p)?,"DIRECTION")?),
    };
    let ident = Pose::identity();
    let z = optional(2, ident.axes[2])?;
    let x = optional(3, if z.x.abs()>0.999*z.magnitude() { ident.axes[1] } else { ident.axes[0] })?;
    if z.magnitude2() < 1e-20 { return Err(INVALID); }
    let z = z.normalize();
    let x = x - z*z.dot(x);
    if x.magnitude2() < 1e-20 { return Err(INVALID); }
    let x = x.normalize();
    Ok(Pose { axes:[x,z.cross(x),z], origin:vector(record(rows,reference(r,1)?,"CARTESIAN_POINT")?)? })
}

/// Returns each selected STEP solid and its transform, including repeated
/// occurrences. No silent flattening of definitions or skipped parents.
pub(super) fn occurrences(entities: &[EntityInstance]) -> Result<Option<Vec<(u64,Pose)>>,&'static str> {
    let rows:Records<'_> = entities.iter().filter_map(|e| match e {
        EntityInstance::Simple {id,record} => Some((*id,record)), _=>None,
    }).collect();
    let transforms = rows.values().filter(|r| r.name=="ITEM_DEFINED_TRANSFORMATION").count();
    if transforms == 0 { return Ok(None); }
    let is_rep = |r:&Record| matches!(r.name.as_str(),"SHAPE_REPRESENTATION"|"ADVANCED_BREP_SHAPE_REPRESENTATION");
    let mut children:BTreeMap<u64,Vec<(u64,Pose)>> = BTreeMap::new();
    let mut child_ids = BTreeSet::new();
    let mut relation_ids = BTreeSet::new();
    for instance in entities {
        if let EntityInstance::Complex {id,subsuper} = instance {
            let Some(f) = subsuper.0.iter().find(|r| r.name=="REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION") else {continue};
            let rr = subsuper.0.iter().find(|r| r.name=="REPRESENTATION_RELATIONSHIP").ok_or(INVALID)?;
            if !subsuper.0.iter().any(|r| r.name=="SHAPE_REPRESENTATION_RELATIONSHIP") {return Err(INVALID);}
            let (child,parent) = (reference(rr,2)?,reference(rr,3)?);
            if child==parent || ![child,parent].iter().all(|id|rows.get(id).is_some_and(|r|is_rep(r))) {return Err(INVALID);}
            let tr = record(&rows,reference(f,0)?,"ITEM_DEFINED_TRANSFORMATION")?;
            let (a,b) = (reference(tr,2)?,reference(tr,3)?);
            // This subset deliberately requires both anchors to be declared in
            // the respective representations; no guessing reversed relationships.
            if !list_refs(rows[&child],1)?.contains(&a) || !list_refs(rows[&parent],1)?.contains(&b) {return Err(INVALID);}
            let p = placement(&rows,b)?.then(placement(&rows,a)?.inverse());
            children.entry(parent).or_default().push((child,p));
            child_ids.insert(child);
            relation_ids.insert(*id);
        }
    }
    let contextual:BTreeSet<_> = rows.values().filter(|r| r.name=="CONTEXT_DEPENDENT_SHAPE_REPRESENTATION")
        .map(|r|reference(r,0)).collect::<Result<_,_>>()?;
    if relation_ids.len()!=transforms || relation_ids!=contextual { return Err(INVALID); }
    fn visit(id:u64, p:Pose, rows:&Records<'_>, children:&BTreeMap<u64,Vec<(u64,Pose)>>,
        path:&mut BTreeSet<u64>, visited:&mut BTreeSet<u64>, result:&mut Vec<(u64,Pose)>) -> Result<(),&'static str> {
        if path.len()>=32 || !path.insert(id) || visited.len()>256 {return Err(INVALID);}
        visited.insert(id);
        for n in list_refs(rows[&id],1)? {
            let r=rows.get(&n).ok_or(INVALID)?;
            match r.name.as_str() {
                "MANIFOLD_SOLID_BREP" => {
                    if result.len()>=128 {return Err(INVALID);}
                    result.push((reference(r,1)?,p));
                }
                "AXIS2_PLACEMENT_3D" => {}
                _ => return Err(INVALID),
            }
        }
        if let Some(sub)=children.get(&id) {
            for &(child,relative) in sub { visit(child,p.then(relative),rows,children,path,visited,result)?; }
        }
        path.remove(&id);
        Ok(())
    }
    let mut result=Vec::new();
    let mut visited=BTreeSet::new();
    for (&id,&r) in &rows {
        if is_rep(r) && !child_ids.contains(&id) {
            visit(id,Pose::identity(),&rows,&children,&mut BTreeSet::new(),&mut visited,&mut result)?;
        }
    }
    let actual:BTreeSet<_>=result.iter().map(|(id,_)|*id).collect();
    let expected:BTreeSet<_>=rows.values().filter(|r|r.name=="MANIFOLD_SOLID_BREP").map(|r|reference(r,1)).collect::<Result<_,_>>()?;
    if result.is_empty() || actual!=expected || !child_ids.is_subset(&visited) || !children.keys().all(|id|visited.contains(id)) {return Err(INVALID);}
    Ok(Some(result))
}


fn referenced(p:&Parameter, id:u64)->bool {
    match p {
        Parameter::Ref(Name::Entity(n)) => *n==id,
        Parameter::List(ps) => ps.iter().any(|p|referenced(p,id)),
        Parameter::Typed {parameter,..} => referenced(parameter,id),
        _ => false,
    }
}

// Permit mapped items only if their full reference scan ends in drafting
// models (optionally through a style). Never discard a mapped solid occurrence.
pub(super) fn drafting_maps_only(entities:&[EntityInstance])->bool {
    let mut simple=BTreeMap::new();
    let mut groups=Vec::new();
    for e in entities {
        match e {
            EntityInstance::Simple{id,record}=>{simple.insert(*id,record);}
            EntityInstance::Complex{id,subsuper}=>groups.push((*id,&subsuper.0)),
        }
    }
    let users=|id| {
        simple.iter().filter_map(|(&k,r)|
            referenced(&r.parameter,id).then_some((k,r.name.as_str())))
            .chain(groups.iter().filter_map(|(k,recs)|
                recs.iter().any(|r|referenced(&r.parameter,id)).then_some((*k,"complex"))))
            .collect::<Vec<_>>()
    };
    let maps=simple.iter().filter(|(_,r)|r.name=="MAPPED_ITEM").collect::<Vec<_>>();
    if maps.len()>64{return false;}
    maps.into_iter().all(|(&id,_)|{
        let uses=users(id);
        !uses.is_empty() && uses.into_iter().all(|(k,name)|{
            name=="DRAUGHTING_MODEL" ||
              (name=="STYLED_ITEM" && {
                let parents=users(k);
                !parents.is_empty() && parents.iter().all(|(_,n)|*n=="DRAUGHTING_MODEL")
              })
        })
    })
}

// STEP length units belong to a geometric representation context, not to
// every entity in the file. Restrict scaling to uniform metre geometry;
// other units or mixed solid contexts must not be approximated.
pub(super) fn metres_from_brep_contexts(entities:&[EntityInstance])->Result<(),&'static str>{
    let mut simple=BTreeMap::new();
    let mut complex=BTreeMap::new();
    for e in entities {
        match e {
            EntityInstance::Simple{id,record}=>{simple.insert(*id,record);}
            EntityInstance::Complex{id,subsuper}=>{complex.insert(*id,&subsuper.0);}
        }
    }
    let mut accounted=BTreeSet::new();
    let mut ctxs=BTreeSet::new();
    for r in simple.values().filter(|r|r.name=="ADVANCED_BREP_SHAPE_REPRESENTATION") {
        let contents=list_refs(r,1)?;
        for id in contents {
            let item=simple.get(&id).ok_or(INVALID)?;
            match item.name.as_str(){
                "MANIFOLD_SOLID_BREP"=>{if !accounted.insert(id){return Err(INVALID);}},
                "AXIS2_PLACEMENT_3D"=>{},
                _=>return Err(INVALID),
            }
        }
        ctxs.insert(reference(r,2)?);
    }
    if accounted.is_empty() || simple.iter().any(|(i,r)|
        r.name=="BREP_WITH_VOIDS" || (r.name=="MANIFOLD_SOLID_BREP" && !accounted.contains(i))) {
        return Err(INVALID);
    }
    for ctx in ctxs {
        let context=complex.get(&ctx).ok_or(INVALID)?;
        let units=context.iter().find(|r|r.name=="GLOBAL_UNIT_ASSIGNED_CONTEXT").ok_or(INVALID)?;
        let mut length_units=0;
        for id in list_refs(units,0)? {
            let unit=complex.get(&id).ok_or(INVALID)?;
            if !unit.iter().any(|r|r.name=="LENGTH_UNIT"){continue;}
            let si=unit.iter().find(|r|r.name=="SI_UNIT").ok_or(INVALID)?;
            if !matches!(args(si)?,[Parameter::NotProvided,Parameter::Enumeration(s)] if s=="METRE"){
                return Err(INVALID);
            }
            length_units+=1;
        }
        if length_units!=1{return Err(INVALID);}
    }
    Ok(())
}

/// Solid entity IDs paired with their outer boundary IDs, in boundary order.
pub(super) fn solid_definitions(entities:&[EntityInstance]) -> Result<Vec<(u64,u64)>, &'static str> {
    let mut rows=Vec::new();
    for e in entities {
        if let EntityInstance::Simple{id,record}=e {
            if matches!(record.name.as_str(),"MANIFOLD_SOLID_BREP"|"BREP_WITH_VOIDS") {
                rows.push((*id,reference(record,1)?));
            }
        }
    }
    rows.sort_by_key(|(_,shell)| *shell);
    if rows.is_empty() || rows.len()>128 || rows.windows(2).any(|w|w[0].1==w[1].1) {return Err(INVALID);}
    Ok(rows)
}

/// A solid owns one outer boundary and zero or more oppositely oriented voids.
pub(super) fn void_shells(entities:&[EntityInstance]) -> Result<Option<Vec<Vec<(u64,bool)>>>, &'static str> {
    let rows:Records<'_>=entities.iter().filter_map(|e| match e {
        EntityInstance::Simple{id,record} => Some((*id,record)), _=>None,
    }).collect();
    let wrappers:BTreeSet<_>=rows.iter().filter_map(|(id,r)| (r.name=="ORIENTED_CLOSED_SHELL").then_some(*id)).collect();
    if wrappers.is_empty() && !rows.values().any(|r|r.name=="BREP_WITH_VOIDS") { return Ok(None); }
    let mut used=BTreeSet::new();
    let mut groups=Vec::new();
    for &r in rows.values() {
        if r.name=="MANIFOLD_SOLID_BREP" || r.name=="BREP_WITH_VOIDS" {
            let outer=reference(r,1)?;
            record(&rows,outer,"CLOSED_SHELL")?;
            let mut bounds=vec![(outer,true)];
            if r.name=="BREP_WITH_VOIDS" {
                let children=list_refs(r,2)?;
                if children.is_empty() { return Err(INVALID); }
                for id in children {
                    if !used.insert(id) { return Err(INVALID); }
                    let orientation=record(&rows,id,"ORIENTED_CLOSED_SHELL")?;
                    let shell=reference(orientation,2)?;
                    record(&rows,shell,"CLOSED_SHELL")?;
                    let forward=match args(orientation)?.get(3) {
                        Some(Parameter::Enumeration(v)) if v=="T" => true,
                        Some(Parameter::Enumeration(v)) if v=="F" => false,
                        _ => return Err(INVALID),
                    };
                    bounds.push((shell,forward));
                }
            }
            groups.push(bounds);
        }
    }
    if groups.is_empty() || used!=wrappers {return Err(INVALID);}
    Ok(Some(groups))
}

#[cfg(test)]
mod tests {
    use super::*;
    fn parse(lines:&str)->Vec<EntityInstance> {
        use monstertruck_io::step::load::step_p21::parser;
        let head="ISO-10303-21;HEADER;FILE_DESCRIPTION(('test'),'2;1');FILE_NAME('test','2026-12-13',('test'),('test'),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;";
        parser::parse(&format!("{head}{lines}ENDSEC;END-ISO-10303-21;")).unwrap().data.remove(0).entities
    }
    const PLACED:&str="
        #1=CARTESIAN_POINT('',(2.,3.,0.));
        #2=CARTESIAN_POINT('',(10.,20.,0.));
        #3=DIRECTION('',(0.,1.,0.));
        #4=AXIS2_PLACEMENT_3D('',#1,$,$);
        #5=AXIS2_PLACEMENT_3D('',#2,$,#3);
        #6=MANIFOLD_SOLID_BREP('',#20);
        #7=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#4,#6),#99);
        #8=SHAPE_REPRESENTATION('',(#5),#99);
        #9=ITEM_DEFINED_TRANSFORMATION('','',#4,#5);
        #10=(REPRESENTATION_RELATIONSHIP('','',#7,#8) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#9) SHAPE_REPRESENTATION_RELATIONSHIP());
        #11=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#10,#98);";
    #[test]
    fn pmi_metadata_accepts_doubled_apostrophes_and_empty_lists() {
        let rows=parse("#1=DESCRIPTIVE_REPRESENTATION_ITEM('drawing''s label',''); #2=PRESENTATION_LAYER_ASSIGNMENT('layer','',());");
        assert_eq!(rows.len(),2);
    }
    #[test]
    fn metres_are_checked_on_solid_contexts_not_drawing_contexts() {
        let rows="
            #1=MANIFOLD_SOLID_BREP('',#20);
            #2=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#1),#4);
            #3=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT($,.METRE.));
            #4=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#3)) REPRESENTATION_CONTEXT('',''));
            #5=(LENGTH_UNIT() NAMED_UNIT(*) SI_UNIT(.MILLI.,.METRE.));
            #6=(GEOMETRIC_REPRESENTATION_CONTEXT(3) GLOBAL_UNIT_ASSIGNED_CONTEXT((#5)) REPRESENTATION_CONTEXT('',''));
            #7=MAPPED_ITEM('',#11,#12);
            #8=STYLED_ITEM('',(#13),#7);
            #9=DRAUGHTING_MODEL('',(#7,#8),#6);";
        assert!(metres_from_brep_contexts(&parse(rows)).is_ok());
        assert!(drafting_maps_only(&parse(rows)));
        assert!(metres_from_brep_contexts(&parse(&rows.replace("(#1),#4", "(#1),#6"))).is_err());
        assert!(!drafting_maps_only(&parse(&rows.replace("DRAUGHTING_MODEL", "SHAPE_REPRESENTATION"))));
        let bad=format!("{rows} #10=ADVANCED_BREP_SHAPE_REPRESENTATION('',(#7),#6);");
        assert!(!drafting_maps_only(&parse(&bad)));
    }
    #[test]
    fn placement_respects_two_nonidentical_coordinate_frames() {
        let o=occurrences(&parse(PLACED)).unwrap().unwrap();
        assert_eq!(o.len(),1);
        assert_eq!(o[0].0,20);
        let mut mesh=[2.,3.,0., 4.,3.,0., 2.,4.,0.];
        o[0].1.apply(&mut mesh).unwrap();
        assert_eq!(mesh,[10.,20.,0.,10.,22.,0.,9.,20.,0.]);
    }
    #[test]
    fn repeated_nested_occurrences_keep_all_locations_and_reject_unknown_frames() {
        let rows=format!("{PLACED}
          #12=CARTESIAN_POINT('',(1.,0.,0.));
          #13=AXIS2_PLACEMENT_3D('',#12,$,$);
          #14=SHAPE_REPRESENTATION('',(#5,#13),#99);
          #15=ITEM_DEFINED_TRANSFORMATION('','',#5,#13);
          #16=ITEM_DEFINED_TRANSFORMATION('','',#5,#5);
          #17=(REPRESENTATION_RELATIONSHIP('','',#8,#14) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#15) SHAPE_REPRESENTATION_RELATIONSHIP());
          #18=(REPRESENTATION_RELATIONSHIP('','',#8,#14) REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION(#16) SHAPE_REPRESENTATION_RELATIONSHIP());
          #19=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#17,#98);
          #22=CONTEXT_DEPENDENT_SHAPE_REPRESENTATION(#18,#98);");
        let result=occurrences(&parse(&rows)).unwrap().unwrap();
        assert_eq!(result.len(),2);
        assert_eq!(result[0].1.point(Vector3::new(2.,3.,0.)),Vector3::new(1.,0.,0.));
        assert_eq!(result[1].1.point(Vector3::new(2.,3.,0.)),Vector3::new(10.,20.,0.));
        assert!(occurrences(&parse(&rows.replace("#4,#5);","#13,#5);"))).is_err());
        assert!(occurrences(&parse(&rows.replace("#8,#14)","#14,#8)"))).is_err());
    }
    #[test]
    fn cavities_are_grouped_with_outer_solid_and_keep_orientation() {
        let step="
#1=CLOSED_SHELL('',(#21));
#2=CLOSED_SHELL('',(#22));
#3=ORIENTED_CLOSED_SHELL('',*,#2,.F.);
#4=BREP_WITH_VOIDS('',#1,(#3));
";
        assert_eq!(void_shells(&parse(step)).unwrap().unwrap(),vec![vec![(1,true),(2,false)]]);
        assert!(void_shells(&parse(&step.replace("(#3)","(#3,#3)"))).is_err());
    }
}
