//! Normalize length coordinates before meshing uniform metre STEP geometry.
//! Explicit UV curves or unknown entities deliberately retain the original path.
use monstertruck_io::step::load::step_p21::ast::{EntityInstance, Name, Parameter, Record};
use std::collections::{BTreeMap, BTreeSet};

fn references(value: &Parameter, output: &mut Vec<u64>) -> Option<()> {
    match value {
        Parameter::Ref(Name::Entity(id)) => output.push(*id),
        Parameter::Ref(_) => return None,
        Parameter::List(values) => {
            for value in values {
                references(value, output)?;
            }
        }
        Parameter::Typed { .. } => return None,
        _ => {}
    }
    Some(())
}

fn scale(value: &mut Parameter) -> Option<()> {
    let source = match value {
        Parameter::Real(x) => *x,
        Parameter::Integer(x) => *x as f64,
        _ => return None,
    };
    let mm = source * 1000.0;
    if !mm.is_finite() || mm.abs() > 1e9 {
        return None;
    }
    *value = Parameter::Real(mm);
    Some(())
}

fn scale_record(record: &Record) -> Option<Option<Parameter>> {
    let Parameter::List(values) = &record.parameter else { return None };
    let mut result;
    match record.name.as_str() {
        "CARTESIAN_POINT" => {
            result = values.clone();
            let Parameter::List(coords) = result.get_mut(1)? else { return None };
            if coords.len() != 3 { return None; }
            for coord in coords { scale(coord)?; }
        }
        "CIRCLE" | "SPHERICAL_SURFACE" | "CYLINDRICAL_SURFACE" | "CONICAL_SURFACE" | "VECTOR" => {
            result = values.clone();
            scale(result.get_mut(2)?)?;
        }
        "TOROIDAL_SURFACE" | "ELLIPSE" => {
            result = values.clone();
            scale(result.get_mut(2)?)?;
            scale(result.get_mut(3)?)?;
        }
        // Directions and incidences are dimensionless. A positive uniform
        // similarity commutes with 3D B-spline evaluation: poles scale, but
        // weights, knots and parameter values are not distances.
        "DIRECTION" | "AXIS2_PLACEMENT_3D" | "VERTEX_POINT" | "EDGE_CURVE" |
        "ORIENTED_EDGE" | "EDGE_LOOP" | "FACE_BOUND" | "FACE_OUTER_BOUND" |
        "ADVANCED_FACE" | "CLOSED_SHELL" | "MANIFOLD_SOLID_BREP" | "LINE" |
        "PLANE" | "B_SPLINE_CURVE_WITH_KNOTS" | "B_SPLINE_SURFACE_WITH_KNOTS" => return Some(None),
        // In particular, do not scale association geometry with 2D
        // PCURVEs, trimmed parameters, placements or mixed contexts.
        _ => return None,
    }
    Some(Some(Parameter::List(result)))
}

/// Call only after every root's length context has been verified as uniform
/// metres and after rejecting transformed occurrences. This mutates the owned
/// parser tree used to build the geometry Table, not the user's STEP or its
/// product metadata. All solid/shell/face/edge ordinals remain unchanged.
pub(super) fn normalize_metre_geometry(entities: &mut [EntityInstance], roots: &[u64]) -> bool {
    let Some(plan) = plan(entities, roots) else { return false };
    for (i, parameter) in plan {
        let EntityInstance::Simple { record, .. } = &mut entities[i] else { unreachable!() };
        record.parameter = parameter;
    }
    true
}

fn plan(entities: &[EntityInstance], roots: &[u64]) -> Option<Vec<(usize, Parameter)>> {
    if roots.is_empty() { return None; }
    let simple: BTreeMap<_,_> = entities.iter().enumerate().filter_map(|(i,e)| {
        match e {
            EntityInstance::Simple { id, record } => Some((*id,(i,record))),
            _ => None,
        }
    }).collect();
    let mut seen = BTreeSet::new();
    let mut pending = roots.to_vec();
    let mut edits = Vec::new();
    while let Some(id) = pending.pop() {
        if !seen.insert(id) { continue; }
        let (i, record) = simple.get(&id)?;
        if let Some(updated) = scale_record(record)? { edits.push((*i,updated)); }
        references(&record.parameter, &mut pending)?;
    }
    Some(edits)
}

#[cfg(test)]
mod tests {
    use super::*;
    use monstertruck_io::step::load::step_p21::parser;

    #[test]
    fn changes_only_reachable_physical_lengths_and_preserves_every_id() {
        let step="ISO-10303-21;HEADER;FILE_DESCRIPTION(('unit test'),'2;1');FILE_NAME('','',(''),(''),'','','');FILE_SCHEMA(('AUTOMOTIVE_DESIGN'));ENDSEC;DATA;
#1=MANIFOLD_SOLID_BREP('',#2);
#2=CLOSED_SHELL('',(#3,#4));
#3=TOROIDAL_SURFACE('',#5,0.012,0.004);
#4=CONICAL_SURFACE('',#5,0.003,0.785);
#5=AXIS2_PLACEMENT_3D('',#6,#7,#7);
#6=CARTESIAN_POINT('',(0.,0.005,-0.002));
#7=DIRECTION('',(1.,0.,0.));
#8=CARTESIAN_POINT('',(0.002,0.001));
ENDSEC;END-ISO-10303-21;";
        let mut ast=parser::parse(step).unwrap();
        let data=&mut ast.data[0].entities;
        assert!(!normalize_metre_geometry(data,&[1,8]));
        let plan=plan(data,&[1]).unwrap();
        assert_eq!(plan.len(),3);
        assert!(normalize_metre_geometry(data,&[1]));
        let saved=|i:usize|match &data[i] {
            EntityInstance::Simple{id,record}=>{assert_eq!(*id,(i+1) as u64);&record.parameter},
            _=>panic!("expected a simple entity"),
        };
        let reals=|i:usize|match saved(i) {
            Parameter::List(values)=>values.iter().filter_map(|x|match x {Parameter::Real(v)=>Some(*v),_=>None}).collect::<Vec<_>>(),
            _=>panic!("expected parameter list"),
        };
        assert_eq!(reals(2),[12.,4.]);
        assert_eq!(reals(3),[3.,0.785]);
        assert!(matches!(saved(5),Parameter::List(a) if matches!(&a[1],Parameter::List(x) if matches!(x.as_slice(),[Parameter::Real(0.),Parameter::Real(5.),Parameter::Real(-2.)]))));
        assert!(matches!(saved(7),Parameter::List(a) if matches!(&a[1],Parameter::List(x) if matches!(x.as_slice(),[Parameter::Real(0.002),Parameter::Real(0.001)]))));
    }
}
