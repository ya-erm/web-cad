use monstertruck_healing::SplitClosedEdgesAndFaces;
use monstertruck_io::step::load::{Table,step_geometry::{Curve3D,Conic3D,Surface as StepSurface}};
use monstertruck_meshing::tessellation::{MeshedShape,RobustMeshableShape};
use monstertruck_modeling::{builder,primitive,BoundingBox,Curve,Matrix4,Point3,Solid,Surface,Vector3};
use monstertruck_modeling::{BoundedCurve,Cut,InnerSpace,Line,ParametricSurface3D,Transform,Transformed};
use serde::Deserialize;
use monstertruck_topology::compress::{CompressedSolid,CompressedShell,CompressedEdge,CompressedFace};
type RawPacked=CompressedSolid<Point3,Curve3D,StepSurface>;
type Packed=CompressedSolid<Point3,Curve,Surface>;
type ErrBox=Box<dyn std::error::Error>;

fn load_raw(source:&str)->Result<RawPacked,ErrBox>{
    let table=Table::from_step(source)?;
    if table.manifold_solid_brep.len()!=1 {return Err("CSG probe requires one solid".into());}
    Ok(table.to_compressed_solid(table.manifold_solid_brep.values().next().ok_or("no source")?)?)
}

fn heal_raw(mut native:RawPacked)->Result<Solid,ErrBox>{
    if monstertruck_topology::Solid::extract(native.clone()).is_err() {
        native.split_closed_edges_and_faces(0.0001);
    }
    let native=monstertruck_topology::Solid::extract(native)?;
    let shells=native.boundaries().iter().map(|shell| shell.try_mapped(
        |p|Some(*p),
        |c|Curve::try_from(c).ok(),
        |s|Surface::try_from(s).ok(),
    ).ok_or("Could not map exact surfaces")).collect::<Result<Vec<_>,_>>()?;
    Ok(Solid::try_new(shells)?)
}

// Preserve explicit parameter-space trims during seam healing. Some STEP
// cylinders carry a doubled seam wire which the untrimmed healer cannot
// make simple; the trimmed healer has a certified periodic-seam pass.

use monstertruck_io::step::load::{
    convert::StepCompressedTrimmedShell, step_geometry::ElementarySurface,
};

// A cylinder with an inner loop has a full annular strip as its outer domain.
// Some exporters encode its two full rims as a single contour joined by two
// uses of a meridian. A generic split at the opposite meridian can cross the
// inner loop. Instead, remove that *paired* seam before healing. Both actual
// rims, all inner loops and their original face-local trims are retained.
fn unbridge_cylinders_with_holes(shell:&mut StepCompressedTrimmedShell)->usize {
    let mut uses=vec![0usize;shell.edges.len()];
    for e in shell.faces.iter().flat_map(|f|f.boundaries.iter().flatten()) {
        uses[e.index]+=1;
    }
    let mut removed=std::collections::HashSet::new();
    for face in &mut shell.faces {
        if !matches!(&face.surface,StepSurface::ElementarySurface(ElementarySurface::CylindricalSurface(_))) ||
           face.boundaries.len()<2 {continue;}
        let mut candidates=Vec::new();
        for (wi,wire) in face.boundaries.iter().enumerate() {
            if wire.len()!=4 {continue;}
            for i in 0..2 {
                let (a,s1,b,s2)=(&wire[i],&wire[(i+1)%4],&wire[(i+2)%4],&wire[(i+3)%4]);
                if s1.index!=s2.index || s1.orientation==s2.orientation || uses[s1.index]!=2 ||
                   a.index==b.index || uses[a.index]!=2 || uses[b.index]!=2 {continue;}
                let (e1,e2,bridge)=(&shell.edges[a.index],&shell.edges[b.index],&shell.edges[s1.index]);
                let (u,v)=(e1.vertices.0,e2.vertices.0);
                if u==v || e1.vertices.1!=u || e2.vertices.1!=v ||
                   !(bridge.vertices==(u,v) || bridge.vertices==(v,u)) {continue;}
                let leader=|i:usize|match &shell.edges[i].curve {
                    Curve3D::SurfaceCurve(c)=>c.leader(), c=>c,
                };
                let full_circle=|index:usize|match leader(index) {
                    Curve3D::Conic(Conic3D::Ellipse(c))=>{
                        let m=c.transform();
                        let x=m.transform_vector(Vector3::unit_x());
                        let y=m.transform_vector(Vector3::unit_y());
                        let (t0,t1)=leader(index).range_tuple();
                        (x.magnitude()-y.magnitude()).abs()<1e-8 &&
                            x.dot(y).abs()<1e-8 && ((t1-t0).abs()-std::f64::consts::TAU).abs()<1e-8
                    },
                    _=>false,
                };
                if !full_circle(a.index)||!full_circle(b.index)||!matches!(leader(s1.index),Curve3D::Line(_)){
                    continue;
                }
                // An inner loop must not share a seam/rim endpoint.
                if face.boundaries.iter().enumerate().filter(|(k,_)|*k!=wi)
                    .flat_map(|(_,ring)|ring.iter()).any(|e|{
                        let (l,r)=shell.edges[e.index].vertices;
                        l==u || l==v || r==u || r==v
                    }) {continue;}
                candidates.push((wi,i,s1.index));
            }
        }
        if candidates.len()!=1 {continue;}
        let (wi,i,seam)=candidates[0];
        let wire=face.boundaries.remove(wi);
        face.boundaries.insert(wi,vec![wire[(i+2)%4].clone()]);
        face.boundaries.insert(wi,vec![wire[i].clone()]);
        removed.insert(seam);
    }
    if !removed.is_empty() {
        let mut new_indices=vec![usize::MAX;shell.edges.len()];
        for (i,edge) in std::mem::take(&mut shell.edges).into_iter().enumerate() {
            if !removed.contains(&i) {
                new_indices[i]=shell.edges.len();
                shell.edges.push(edge);
            }
        }
        for edge in shell.faces.iter_mut().flat_map(|f|f.boundaries.iter_mut().flatten()) {
            edge.index=new_indices[edge.index];
        }
    }
    removed.len()
}

#[cfg(test)]
// Diagnostic: split a full circular rim at a certified clear meridian, before generic healing.
fn quarter_rim_split(shell: &mut StepCompressedTrimmedShell) -> usize {
    use monstertruck_modeling::ParametricCurve;
    use monstertruck_topology::compress::CompressedEdgeUse;
    use monstertruck_io::step::load::step_geometry::StepParameterCurve;
    const EPS:f64=1e-7;
    fn leader(c:&Curve3D)->&Curve3D {
        match c {Curve3D::SurfaceCurve(c)=>c.leader(),c=>c}
    }
    fn rim(c:&Curve3D)->Option<Point3> {
        let c=leader(c);
        let Curve3D::Conic(Conic3D::Ellipse(e))=c else{return None;};
        let m=e.transform();
        let a=m.transform_vector(Vector3::unit_x());
        let b=m.transform_vector(Vector3::unit_y());
        let (lo,hi)=c.range_tuple();
        ((a.magnitude()-b.magnitude()).abs()<EPS && a.dot(b).abs()<EPS &&
            (hi-lo-std::f64::consts::TAU).abs()<EPS).then(||m.transform_point(Point3::new(0.,0.,0.)))
    }
    fn projections(c:&Curve3D, ends:[Point3;2], origin:Point3, n:Vector3)->Option<(f64,f64)> {
        let c=leader(c);
        let val=|p:Point3|(p-origin).dot(n);
        let [v,w]=ends.map(val);
        let (mut low,mut high)=(v.min(w),v.max(w));
        let mut sample=|t:f64| {
            let v=val(c.subs(t));
            low=low.min(v);high=high.max(v);
        };
        match c {
            Curve3D::Line(_)=>{},
            Curve3D::Conic(Conic3D::Ellipse(e))=>{
                let (lo,hi)=c.range_tuple();
                if !lo.is_finite() || !hi.is_finite() || hi<=lo || hi-lo>=std::f64::consts::PI {return None;}
                sample(lo);sample(hi);
                let m=e.transform();
                let a=m.transform_vector(Vector3::unit_x()).dot(n);
                let b=m.transform_vector(Vector3::unit_y()).dot(n);
                let phase=b.atan2(a);
                let pi=std::f64::consts::PI;
                let k=((lo-phase)/pi).ceil();
                for t in [phase+k*pi,phase+(k+1.)*pi]{
                    if lo<t && t<hi {sample(t);}
                }
            },
            _=>return None,
        }
        (low.is_finite()&&high.is_finite()).then_some((low,high))
    }
    fn closest(trim:&StepParameterCurve,target:Point3)->Option<f64> {
        let (lo,hi)=trim.range_tuple();
        if !lo.is_finite()||!hi.is_finite()||hi<=lo{return None;}
        let f=|t:f64|(trim.subs(t)-target).magnitude2();
        let sample=|i:usize|lo+(hi-lo)*(i as f64)/64.;
        let j=(0..=64).min_by(|&i,&j|f(sample(i)).total_cmp(&f(sample(j))))?;
        if j==0||j==64{return None;}
        let (mut lo,mut hi)=(sample(j-1),sample(j+1));
        for _ in 0..65 {
            let a=(2.*lo+hi)/3.;
            let b=(lo+2.*hi)/3.;
            if f(a)<=f(b){hi=b;}else{lo=a;}
        }
        let t=(lo+hi)*0.5;
        (f(t)<EPS*EPS).then_some(t)
    }
    type PerUse = std::collections::BTreeMap<(usize,usize,usize),f64>;
    let mut plans=std::collections::BTreeMap::<usize,(f64,Point3,PerUse)>::new();
    for face in &shell.faces {
        if !matches!(&face.surface,StepSurface::ElementarySurface(ElementarySurface::CylindricalSurface(_))) ||
            face.boundaries.len()!=3{continue;}
        let rims=face.boundaries.iter().filter(|w|w.len()==1).map(|w|w[0].index).collect::<Vec<_>>();
        let hole=face.boundaries.iter().find(|w|w.len()==4);
        let ([a,b],Some(hole))=(rims.as_slice(),hole) else{continue;};
        if a==b || plans.contains_key(a)||plans.contains_key(b){continue;}
        let [a,b]=[*a,*b];
        let ec=[&shell.edges[a],&shell.edges[b]];
        let [Some(c0),Some(c1)]=ec.map(|e|rim(&e.curve)) else{continue;};
        let centers=[c0,c1];
        let axis=c1-c0;
        if axis.magnitude2()<=EPS*EPS{continue;}
        let old=shell.vertices[ec[0].vertices.0]-c0;
        let old1=shell.vertices[ec[1].vertices.0]-c1;
        if ec.iter().any(|e|e.vertices.0!=e.vertices.1) ||
            old.magnitude2()<=EPS*EPS || (old-old1).magnitude()>EPS || old.dot(axis).abs()>EPS{continue;}
        let bounds=|n:Vector3|{
            hole.iter().map(|edge|{
                let e=&shell.edges[edge.index];
                projections(&e.curve,[shell.vertices[e.vertices.0],shell.vertices[e.vertices.1]],c0,n)
            }).try_fold((f64::INFINITY,f64::NEG_INFINITY), |(lo,hi),b|{
                let (u,v)=b?;Some((lo.min(u),hi.max(v)))
            })
        };
        // The hole is on the half opposite the existing seam, with positive clearance.
        if !bounds(old.normalize()).is_some_and(|(_,hi)|hi< -EPS){continue;}
        let options=|c:&Curve3D,f:f64|{
            let (t0,t1)=c.range_tuple();let t=t0+f*(t1-t0);(t,c.subs(t))
        };
        'choose: for fraction in [0.25,0.75] {
            let (t0,p0)=options(&ec[0].curve,fraction);
            let u=p0-c0;
            if (u.magnitude()-old.magnitude()).abs()>EPS || u.dot(axis).abs()>EPS{continue;}
            let n=axis.cross(u);
            if n.magnitude2()<EPS*EPS || !bounds(n.normalize()).is_some_and(|(lo,hi)|lo>EPS||hi< -EPS){continue;}
            let Some((t1,p1))=[0.25,0.75].into_iter().map(|f|options(&ec[1].curve,f))
                .find(|(_,p)|((*p-centers[1])-u).magnitude()<EPS) else{continue;};
            let mut closed_uses=[PerUse::new(),PerUse::new()];
            for (fi,f) in shell.faces.iter().enumerate(){
                for (wi,w) in f.boundaries.iter().enumerate(){
                    for (ei,e) in w.iter().enumerate(){
                        let side=if e.index==a{0}else if e.index==b{1}else{continue;};
                        let Some(trim)=e.trim_curve.as_ref() else{continue 'choose;};
                        let Some(t)=closest(trim,[p0,p1][side]) else{continue 'choose;};
                        closed_uses[side].insert((fi,wi,ei),t);
                    }
                }
            }
            if closed_uses.iter().any(|u|u.len()!=2){continue;}
            let [u0,u1]=closed_uses;
            plans.insert(a,(t0,p0,u0)); plans.insert(b,(t1,p1,u1));
            break;
        }
    }
    let mut added=std::collections::BTreeMap::new();
    for (&i,(t,p,_)) in &plans {
        let end=shell.edges[i].vertices.1;
        let split=shell.vertices.len();
        shell.vertices.push(*p);
        shell.edges[i].vertices.1=split;
        let tail=shell.edges[i].curve.cut(*t);
        added.insert(i,shell.edges.len());
        shell.edges.push(CompressedEdge{vertices:(split,end),curve:tail});
    }
    for (fi,face) in shell.faces.iter_mut().enumerate() {
        for (wi,wire) in face.boundaries.iter_mut().enumerate(){
            let mut result=Vec::with_capacity(wire.len());
            for (ei,original) in std::mem::take(wire).into_iter().enumerate(){
                let Some(tail)=added.get(&original.index) else {result.push(original);continue;};
                let mut head=original.trim_curve.expect("validated trim storage");
                let p=plans[&original.index].2[&(fi,wi,ei)];
                let second=head.cut(p);
                let indices=if original.orientation{[original.index,*tail]}else{[*tail,original.index]};
                for (index,trim) in indices.into_iter().zip([head,second]){
                    result.push(CompressedEdgeUse{index,orientation:original.orientation,trim_curve:Some(trim)});
                }
            }
            *wire=result;
        }
    }
    added.len()
}

fn heal_trimmed_step(source:&str)->Result<Solid,ErrBox>{
    let table=Table::from_step(source)?;
    if table.manifold_solid_brep.len()!=1{return Err("Expected one STEP seat solid".into());}
    let holder=table.manifold_solid_brep.values().next().ok_or("No STEP seat shape")?;
    let mut detail=table.to_compressed_trimmed_solid(holder)?;
    let (plain,_)=table.to_compressed_solid_reported(holder)?;
    if detail.boundaries.len()!=plain.boundaries.len() ||
       detail.boundaries.iter().zip(&plain.boundaries).any(|(a,b)|a.faces.len()!=b.faces.len()){
        return Err("Not every original STEP face has an explicit-trim representation".into());
    }
    // Inspect remaining true topological repeats after the crate's supported
    // seam pass. Don't move or weld those vertices to get a mesh.
    #[cfg(test)]
    let snapshot=|stage:&str, shape:&monstertruck_topology::compress::CompressedTrimmedSolid<
        Point3,Curve3D,StepSurface,monstertruck_io::step::load::step_geometry::StepParameterCurve
    >| {
        if std::env::var_os("WEBCAD_LOCAL_STEP_DIAGNOSTIC").is_none(){return;}
        for shell in &shape.boundaries {
            let mut repeat_wires=0;
            let mut discontinuous=0;
            let mut incidences=vec![(0u32,0i32);shell.edges.len()];
            for face in &shell.faces {
                for wire in &face.boundaries {
                    let mut starts=std::collections::HashSet::new();
                    let mut prior=None;
                    let mut first=None;
                    let mut repeats=false;
                    for edge in wire {
                        let (a,b)=shell.edges[edge.index].vertices;
                        let (a,b)=if edge.orientation{(a,b)}else{(b,a)};
                        if let Some(p)=prior{if p!=a{discontinuous+=1;}}
                        first.get_or_insert(a);prior=Some(b);
                        if !starts.insert(a){repeats=true;}
                        let uses=&mut incidences[edge.index];
                        uses.0+=1;
                        uses.1+=if edge.orientation==face.orientation{1}else{-1};
                    }
                    if first!=prior{discontinuous+=1;}
                    if repeats{repeat_wires+=1;}
                }
            }
            eprintln!("{stage}: faces={} edges={} vertices={} repeat_wires={repeat_wires} discontinuities={discontinuous} nonpaired_edges={}",
                shell.faces.len(),shell.edges.len(),shell.vertices.len(),
                incidences.iter().filter(|(count,balance)|*count!=2||*balance!=0).count());
        }
    };
    #[cfg(test)]
    snapshot("Raw trim import",&detail);
    let seam_count=detail.boundaries.iter_mut().map(unbridge_cylinders_with_holes).sum::<usize>();
    #[cfg(test)]
    snapshot("After unbridging",&detail);
    #[cfg(test)]
    if std::env::var_os("WEBCAD_LOCAL_QUARTER_RIMS").is_some() {
        let n=detail.boundaries.iter_mut().map(quarter_rim_split).sum::<usize>();
        eprintln!("Certified quarter-rim splits: {n}");
    }
    detail.split_closed_edges_and_faces(0.0001);
    #[cfg(test)]
    snapshot("After split",&detail);
    #[cfg(test)]
    if std::env::var_os("WEBCAD_LOCAL_STEP_INCIDENCE_ONLY").is_some() {
        use monstertruck_modeling::ParametricCurve;
        for (shell_index, shell) in detail.boundaries.iter().enumerate() {
            let mut uses = vec![Vec::new(); shell.edges.len()];
            for (face_index, face) in shell.faces.iter().enumerate() {
                let surface = match &face.surface {
                    StepSurface::ElementarySurface(ElementarySurface::CylindricalSurface(_)) => "cylinder",
                    _ => "other",
                };
                for (wire_index, wire) in face.boundaries.iter().enumerate() {
                    for (edge_index, edge) in wire.iter().enumerate() {
                        uses[edge.index].push((face_index, wire_index, edge_index, edge.orientation == face.orientation, surface));
                    }
                }
            }
            let mut counts = std::collections::BTreeMap::new();
            for (i, uses) in uses.into_iter().enumerate() {
                let forward = uses.iter().filter(|use_| use_.3).count();
                if (uses.len(),forward) == (2,1) { continue; }
                let count = counts.entry((uses.len(), forward)).or_insert(0_u32);
                *count += 1;
                if *count > 128 { continue; }
                let edge = &shell.edges[i];
                let (a,b) = edge.vertices;
                let (t0,t1) = edge.curve.range_tuple();
                let points = [shell.vertices[a],edge.curve.subs((t0+t1)*0.5),shell.vertices[b]];
                eprintln!("bad edge shell={shell_index} edge={i} vertices=({a},{b}) points={:?} uses={uses:?}", points.map(|p| [p.x,p.y,p.z]));
            }
            eprintln!("bad incidence summary shell={shell_index} classes={counts:?}");
        }
        for (shell_index,shell) in detail.boundaries.iter().enumerate() {
            for (face_index,face) in shell.faces.iter().enumerate() {
                let mut vertices=std::collections::BTreeMap::new();
                for (wire_index,wire) in face.boundaries.iter().enumerate() {
                    if wire.is_empty() { eprintln!("empty wire shell={shell_index} face={face_index} wire={wire_index}"); }
                    for edge_use in wire {
                        let edge=&shell.edges[edge_use.index];
                        let vertex=if edge_use.orientation {edge.vertices.0} else {edge.vertices.1};
                        if let Some(prior)=vertices.insert(vertex,wire_index) {
                            if prior!=wire_index {
                                let p=shell.vertices[vertex];
                                eprintln!("shared wire vertex shell={shell_index} face={face_index} wires=({prior},{wire_index}) vertex={vertex} point={:?}",[p.x,p.y,p.z]);
                            }
                        }
                    }
                }
            }
        }
        if std::env::var_os("WEBCAD_LOCAL_PLANAR_REJOIN").is_some() {
            for shell in &mut detail.boundaries {
                let mut uses=vec![0usize; shell.edges.len()];
                for edge in shell.faces.iter().flat_map(|f| f.boundaries.iter().flatten()) {
                    uses[edge.index]+=1;
                }
                let edges=&shell.edges;
                for (fi,face) in shell.faces.iter_mut().enumerate() {
                    if !matches!(&face.surface,StepSurface::ElementarySurface(ElementarySurface::Plane(_))) ||
                        face.boundaries.len()!=2 {continue;}
                    let (a,b)=(&face.boundaries[0],&face.boundaries[1]);
                    let vertex=|e:&monstertruck_topology::compress::CompressedEdgeUse<_>| {
                        let (u,v)=edges[e.index].vertices;
                        if e.orientation {(u,v)} else {(v,u)}
                    };
                    let a_vertices=a.iter().map(|e|vertex(e).0).collect::<std::collections::BTreeSet<_>>();
                    let b_vertices=b.iter().map(|e|vertex(e).0).collect::<std::collections::BTreeSet<_>>();
                    let shared=a_vertices.intersection(&b_vertices).copied().collect::<Vec<_>>();
                    if shared.len()!=2 {continue;}
                    let pairs=a.iter().enumerate().flat_map(|(i,e)|b.iter().enumerate().filter_map(move |(j,f)|
                        (e.index==f.index && e.orientation!=f.orientation).then_some((i,j,e.index)))).collect::<Vec<_>>();
                    eprintln!("planar rejoin candidate face={fi} shared={shared:?} exact_reverse_edges={pairs:?} edges_a={:?} edges_b={:?}",
                        a.iter().map(|e|(e.index,e.orientation)).collect::<Vec<_>>(),
                        b.iter().map(|e|(e.index,e.orientation)).collect::<Vec<_>>());
                    if pairs.len()!=1 || a.len()<2 || b.len()<2 {continue;}
                    let (i,j,idx)=pairs[0];
                    if uses[idx]!=2 || a_vertices.len()!=a.len() || b_vertices.len()!=b.len(){continue;}
                    // Both curves are exactly the same topological edge, with opposite uses.
                    // This discards only an internal planar divider; no tolerance weld.
                    let joined=a[i+1..].iter().chain(&a[..i]).chain(&b[j+1..]).chain(&b[..j]).cloned().collect::<Vec<_>>();
                    let n=joined.len();
                    if n<3 || joined.iter().map(|e|vertex(e).0).collect::<std::collections::BTreeSet<_>>().len()!=n ||
                        (0..n).any(|k|vertex(&joined[k]).1!=vertex(&joined[(k+1)%n]).0) {continue;}
                    face.boundaries=vec![joined];
                    eprintln!("planar rejoin applied face={fi} divider={idx}");
                }
            }
        }
        match monstertruck_topology::trimmed::TrimmedSolid::try_from(detail.clone()) {
            Ok(shape) => {
                for (i,shell) in shape.boundaries().iter().enumerate() {
                    eprintln!("direct trimmed shell {i} validation: {:?}", shell.check_solid_boundary());
                }
                if let Some(request)=std::env::var_os("WEBCAD_LOCAL_SEAT_REQUEST") {
                    let result=(||->Result<(),ErrBox>{
                        let ops:Vec<CutOp>=serde_json::from_slice(&std::fs::read(request)?)?;
                        let (lo,hi,window)=match ops.as_slice(){
                            [CutOp::Seat{min,max}, CutOp::SeatWindow{outline,..}] => (checked(*min)?,checked(*max)?,outline),
                            _=>return Err("Expected local Seat and SeatWindow request".into()),
                        };
                        for shell in shape.boundaries(){shell.check_solid_boundary()?;}
                        let source=shape.erase_trims();
                        for (si,s) in source.compress().boundaries.iter().enumerate(){
                            let mut n=0usize;
                            for (i,e) in s.edges.iter().enumerate(){
                                if let Err(error)=Curve::try_from(&e.curve) {
                                    n+=1;
                                    if n<=30 {
                                        let (a,b)=e.vertices;
                                        let (t0,t1)=e.curve.range_tuple();
                                        let name=match &e.curve {
                                            Curve3D::Line(_)=>"Line",Curve3D::Polyline(_)=>"Polyline",Curve3D::Conic(_)=>"Conic",
                                            Curve3D::BsplineCurve(_)=>"BSpline",Curve3D::ParameterCurve(_)=>"ParameterCurve",
                                            Curve3D::SurfaceCurve(_)=>"SurfaceCurve",Curve3D::IntersectionCurve(_)=>"Intersection",
                                            Curve3D::NurbsCurve(_)=>"Nurbs",
                                        };
                                        let pts=[s.vertices[a],e.curve.subs((t0+t1)*0.5),s.vertices[b]];
                                        eprintln!("Exact edge mapping refused shell={si} edge={i} kind={name} points={:?}: {error}",pts.map(|p|[p.x,p.y,p.z]));
                                    }
                                }
                            }
                            eprintln!("Exact edge mapping refused count shell={si}: {n}");
                            let surfaces=s.faces.iter().enumerate().filter_map(|(i,f)|Surface::try_from(&f.surface).err().map(|e|(i,e.to_string()))).collect::<Vec<_>>();
                            eprintln!("Exact surface mapping refused shell={si}: {surfaces:?}");
                        }
                        let shells=source.boundaries().iter().map(|shell|shell.try_mapped(
                            |p|Some(*p),|c|Curve::try_from(c).ok(),|s|Surface::try_from(s).ok()
                        ).ok_or("Could not map exact test input")).collect::<Result<Vec<_>,_>>()?;
                        let solid=Solid::try_new(shells)?;
                        let edited=crate::seat_wall::replace(&solid,lo,hi,Some(window.as_slice()))?;
                        eprintln!("Exact switch seat and window passed: shells={} faces={}",edited.boundaries().len(),edited.boundaries().iter().map(|s|s.len()).sum::<usize>());
                        Ok(())
                    })();
                    if let Err(e)=result { eprintln!("Exact switch seat and window refused: {e}"); }
                }
            }
            Err(error) => eprintln!("direct trimmed conversion error: {error:?}"),
        }
        return Err("Stopped after the incidence census by request".into());
    }
    let mut residual=Vec::new();
    let mut remaining=0usize;
    for (si,shell) in detail.boundaries.iter().enumerate(){
        for (fi,face) in shell.faces.iter().enumerate(){
            for (wi,wire) in face.boundaries.iter().enumerate(){
                let mut visited=std::collections::HashMap::new();
                for (i,use_) in wire.iter().enumerate(){
                    let (a,b)=shell.edges.get(use_.index).ok_or("Broken healed trim edge reference")?.vertices;
                    let v=if use_.orientation{a}else{b};
                    if let Some(j)=visited.insert(v,i){
                        remaining+=1;
                        if residual.len()<6{
                            let p=shell.vertices[v];
                            let prior=&wire[j];
                            residual.push(format!("{si}:{fi}:{wi} vertex {v} at ({:.3},{:.3},{:.3}), edges {} and {} of {}",p.x,p.y,p.z,prior.index,use_.index,wire.len()));
                        }
                    }
                }
            }
        }
    }
    if remaining>0{return Err(format!("STEP trim-aware healing left {remaining} repeated vertices after separating {seam_count} seams: {}",residual.join("; ")).into());}
    let mapped=monstertruck_healing::extract_healed_trimmed_solid(detail,0.0001)
       .map_err(|e|format!("STEP trim-aware seat healing after separating {seam_count} seams: {e}"))?.erase_trims();
    let shells=mapped.boundaries().iter().map(|shell|shell.try_mapped(
        |p|Some(*p),
        |c|Curve::try_from(c).ok(),
        |s|Surface::try_from(s).ok(),
    ).ok_or("Could not map healed STEP seat geometry")).collect::<Result<Vec<_>,_>>()?;
    Ok(Solid::try_new(shells)?)
}

// Exact narrow case: all material in the cutting slab has an invariant XY section.
// Pull its existing cap faces down; their inner loops and edge incidence survive.
type ConicBoxes=Vec<Vec<Option<[Point3;8]>>>;

fn raw_model(shape:RawPacked)->Result<(Packed,ConicBoxes),ErrBox>{
    let conics=shape.boundaries.iter().map(|s|s.edges.iter().map(|e|conic_box(&e.curve)).collect()).collect();
    let boundaries=shape.boundaries.into_iter().map(|s|{
        let edges=s.edges.into_iter().map(|e|Ok::<_,ErrBox>(CompressedEdge {
            vertices:e.vertices,curve:Curve::try_from(&e.curve).map_err(|e|format!("STEP curve: {e}"))?,
        })).collect::<Result<Vec<_>,_>>()?;
        let faces=s.faces.into_iter().map(|f|Ok::<_,ErrBox>(CompressedFace {
            boundaries:f.boundaries, orientation:f.orientation,
            surface:Surface::try_from(&f.surface).map_err(|e|format!("STEP surface: {e}"))?,
        })).collect::<Result<Vec<_>,_>>()?;
        Ok::<_,ErrBox>(CompressedShell {vertices:s.vertices,edges,faces,
            vertex_stable_ids:s.vertex_stable_ids,edge_stable_ids:s.edge_stable_ids,face_stable_ids:s.face_stable_ids})
    }).collect::<Result<Vec<_>,_>>()?;
    Ok((CompressedSolid{boundaries,id_allocator:shape.id_allocator,attributes:shape.attributes},conics))
}

fn rational_hull(curve:&Curve,points:&mut Vec<Point3>,depth:u8)->Option<()> {
    let before=points.len();
    if monstertruck_modeling::bounding::push_curve_hull(curve,points).is_some() {return Some(());}
    points.truncate(before);
    if depth==0 || !matches!(curve,Curve::NurbsCurve(_)) {return None;}
    let (a,b)=curve.range_tuple();
    if !a.is_finite() || !b.is_finite() || b-a<1e-10 {return None;}
    let mut head=curve.clone();
    let tail=head.cut(a+(b-a)*0.5);
    rational_hull(&head,points,depth-1)?;
    rational_hull(&tail,points,depth-1)
}

// Full analytic ellipse bound, conservative for every trimmed sub-arc.
// Affine image of cos(t), sin(t) along unit X and Y.
fn conic_box(curve:&Curve3D)->Option<[Point3;8]> {
    let c=match curve {
        Curve3D::SurfaceCurve(c)=>c.leader(),
        c=>c,
    };
    let Curve3D::Conic(Conic3D::Ellipse(e))=c else{return None;};
    let m=e.transform();
    let center=m.transform_point(Point3::new(0.,0.,0.));
    let a=m.transform_vector(Vector3::unit_x());
    let b=m.transform_vector(Vector3::unit_y());
    let d=Vector3::new(a.x.hypot(b.x),a.y.hypot(b.y),a.z.hypot(b.z));
    Some(std::array::from_fn(|i| center+Vector3::new(
        if i&1==0 {-d.x} else {d.x}, if i&2==0 {-d.y} else {d.y}, if i&4==0 {-d.z} else {d.z},
    )))
}

fn shorten_packed_tops(mut shape:Packed,conics:&[Vec<Option<[Point3;8]>>],mut raw:Option<RawPacked>,low:Point3,high:Point3)->Result<Solid,ErrBox>{
    let eps=1e-7;
    let top=shape.boundaries.iter().flat_map(|s|s.vertices.iter())
        .map(|p|p.z).fold(f64::NEG_INFINITY,f64::max);
    if !top.is_finite() || low.z+eps>=top || high.z<=top+eps {
        return Err("Tool does not pass through the top of the prismatic slab".into());
    }
    let mut caps=0;
    let tr=Matrix4::from_translation(Vector3::new(0.,0.,low.z-top));
    for (shell_index,shell) in shape.boundaries.iter_mut().enumerate() {
        let mut hulls=Vec::with_capacity(shell.edges.len());
        let on_top=|z:f64|(z-top).abs()<=eps;
        for (index,edge) in shell.edges.iter().enumerate() {
            let mut points=Vec::new();
            // Bound the explicit STEP 3-D carrier. Preserve its attached
            // trims on unchanged and translated cap edges.
            let carrier=match &edge.curve {
                Curve::IntersectionCurve(c)=>c.leader().as_ref(),
                c=>c,
            };
            let hull=match carrier {
                Curve::Line(_) => {
                    points.extend([shell.vertices[edge.vertices.0],shell.vertices[edge.vertices.1]]);
                    Some(())
                }
                c => rational_hull(c,&mut points,8).or_else(||{
                    // Closed OC STEP circles can have nonpositive homogeneous
                    // weights in the imported modeling representation.
                    points.clear();
                    points.extend_from_slice(conics.get(shell_index)?.get(index)?.as_ref()?);
                    Some(())
                }),
            };
            hull.ok_or_else(||format!("Cannot bound edge {index} ({})",curve_kind(carrier)))?;
            if points.is_empty() || points.iter().any(|p|!p.x.is_finite()||!p.y.is_finite()||!p.z.is_finite()) {
                return Err("Invalid edge bound".into());
            }
            let (start,end)=(shell.vertices[edge.vertices.0],shell.vertices[edge.vertices.1]);
            match (on_top(start.z),on_top(end.z)) {
                (true,true) if points.iter().all(|p|on_top(p.z))=> (),
                (false,false) if points.iter().all(|p|p.z<low.z-eps)=> (),
                (true,false)|(false,true) if matches!(carrier,Curve::Line(_)) &&
                      (start.x-end.x).abs()<eps && (start.y-end.y).abs()<eps &&
                      start.z.min(end.z)<low.z-eps=> (),
                _=> return Err(format!(
                    "Uncertified slab edge {index} {} {:?}->{:?}, hull z {:?}",
                    curve_kind(carrier),start,end,points.iter().map(|p|p.z).collect::<Vec<_>>()
                ).into()),
            }
            hulls.push(points);
        }
        for (face_index,face) in shell.faces.iter_mut().enumerate() {
            let ids=face.boundaries.iter().flatten().map(|e|e.index).collect::<Vec<_>>();
            let points=ids.iter().flat_map(|&i|hulls[i].iter()).copied().collect::<Vec<_>>();
            let is_top=points.iter().all(|p|on_top(p.z));
            let has_top=points.iter().any(|p|on_top(p.z));
            let planar=matches!(face.surface,Surface::Plane(_));
            let vertical=if planar {
                face.surface.normal(0.0,0.0).z.abs()<eps
            } else if let Surface::RevolutionSurface(p)=&face.surface {
                let axis=p.transform().transform_vector(p.entity().axis()).normalize();
                let line=p.entity().entity_curve();
                matches!(line,Curve::Line(Line(a,b)) if ((*b-*a).normalize().cross(p.entity().axis())).magnitude()<eps)
                    && axis.cross(Vector3::unit_z()).magnitude()<eps
            } else {false};
            if is_top {
                if !planar || face.surface.normal(0.0,0.0).z.abs()<1.-eps {return Err("Non-planar top".into());}
                face.surface.transform_by(tr);
                if let Some(raw)=&mut raw {raw.boundaries[shell_index].faces[face_index].surface.transform_by(tr);}
                caps+=1;
            } else if has_top {
                if !vertical {return Err("Slab has non-prismatic walls".into());}
            } else {
                let upper=monstertruck_modeling::bounding::certified_surface_bounding_box(&face.surface,Some(&points))
                    .ok_or("Cannot bound a face below the cut")?.max().z;
                if upper>=low.z-eps {return Err(format!("A lower face may reach the cutoff slab: z={upper}").into());}
            }
            if has_top && points.iter().filter(|p|on_top(p.z)).any(|p| p.x<=low.x+eps || p.x>=high.x-eps || p.y<=low.y+eps || p.y>=high.y-eps) {
                return Err("Finite tool does not contain the complete slab footprint".into());
            }
        }
        for (edge_index,edge) in shell.edges.iter_mut().enumerate() {
            let (mut a,mut b)=(shell.vertices[edge.vertices.0],shell.vertices[edge.vertices.1]);
            match (on_top(a.z),on_top(b.z)) {
                (true,true)=>{
                    edge.curve.transform_by(tr);
                    if let Some(raw)=&mut raw {raw.boundaries[shell_index].edges[edge_index].curve.transform_by(tr);}
                },
                (x,y) if x||y=>{
                    if x {a.z=low.z;} if y {b.z=low.z;}
                    edge.curve=Curve::Line(Line(a,b));
                    if let Some(raw)=&mut raw {raw.boundaries[shell_index].edges[edge_index].curve=Curve3D::Line(Line(a,b));}
                },
                _=>(),
            }
        }
        for p in &mut shell.vertices {if on_top(p.z) {p.z=low.z;}}
        if let Some(raw)=&mut raw {raw.boundaries[shell_index].vertices.clone_from(&shell.vertices);}
    }
    if caps==0 {return Err("No planar caps in the prismatic region".into());}
    let result=if let Some(raw)=raw {heal_raw(raw)?} else {
        match Solid::extract(shape.clone()) {
            Ok(model)=>model,
            Err(_)=>{
                shape.split_closed_edges_and_faces(0.0001);
                Solid::extract(shape)?
            }
        }
    };
    Ok(result)
}

fn curve_kind(curve:&Curve)->&'static str {
    match curve {
        Curve::Line(_)=>"line",
        Curve::BsplineCurve(_)=>"spline",
        Curve::NurbsCurve(_)=>"nurbs",
        Curve::IntersectionCurve(_)=>"intersection",
        Curve::ParameterCurve(_)=>"parameter",
    }
}

// A certified circular through-hole in one flat wall. CSG outside
// the explicitly supported topology is rejected.
fn join_bore_walls(solid:&Solid,o:Point3,r:f64,x0:f64,x1:f64)->Result<Solid,ErrBox>{
    let mut source=solid.compress();
    if source.boundaries.len()!=1 {return Err("Expected one exterior shell".into());}
    let mut liner=builder::extrude::<_,Solid>(
        &builder::try_attach_plane::<Curve,Surface>(vec![
            primitive::circle(Point3::new(x0,o.y+r,o.z),Point3::new(x0,o.y,o.z),Vector3::unit_x(),4)
        ])?,
        Vector3::new(x1-x0,0.,0.),
    ).compress();
    let tube=liner.boundaries.pop().ok_or("Tube missing")?;
    let target=&mut source.boundaries[0];
    let vrt_offset=target.vertices.len();
    let edge_offset=target.edges.len();
    let eps=1e-7;
    let mut ends=[false;2];
    for mut face in tube.faces {
        let mut sides=[true;2];
        for wire in &mut face.boundaries {
            for e in wire {
                let (a,b)=tube.edges[e.index].vertices;
                for (j,x) in [x0,x1].into_iter().enumerate() {
                    sides[j]&=(tube.vertices[a].x-x).abs()<eps && (tube.vertices[b].x-x).abs()<eps;
                }
                e.index+=edge_offset;
            }
        }
        face.orientation=!face.orientation; // use inward-facing cylinder walls
        if let Some(side)=sides.iter().position(|v|*v) {
            let x=[x0,x1][side];
            let matches=find_wall_faces(target,o,r,x,eps);
            if matches.len()!=1 || ends[side] || face.boundaries.len()!=1 {
                return Err(format!("Could not isolate a single supported wall face at x={x}").into());
            }
            ends[side]=true;
            let t=&mut target.faces[matches[0]];
            let mut ring=face.boundaries.pop().ok_or("Tube end has no ring")?;
            if t.orientation!=face.orientation {
                ring.reverse();
                for edge in &mut ring {edge.orientation=!edge.orientation;}
            }
            t.boundaries.push(ring);
        } else {
            target.faces.push(face);
        }
    }
    if ends!=[true,true] {return Err("Tube does not have both planar ends".into());}
    target.vertices.extend(tube.vertices);
    target.edges.extend(tube.edges.into_iter().map(|mut e|{
        e.vertices.0+=vrt_offset;e.vertices.1+=vrt_offset;e
    }));
    // Topology is reconstructed with shared edges, unique closed wires and
    // consistent outward orientation. Keep metadata from the caller separate
    // for this standalone diagnostic.
    target.vertex_stable_ids=None;target.edge_stable_ids=None;target.face_stable_ids=None;
    Ok(Solid::extract(source)?)
}

pub(super) fn carrier(curve:&Curve)->&Curve {
    match curve {Curve::IntersectionCurve(c)=>c.leader().as_ref(),c=>c}
}

pub(super) fn edge_hull(shell:&CompressedShell<Point3,Curve,Surface>, index:usize)->Option<Vec<Point3>> {
    let e=&shell.edges[index];
    let mut points=vec![];
    match carrier(&e.curve) {
        Curve::Line(_)=>points.extend([shell.vertices[e.vertices.0],shell.vertices[e.vertices.1]]),
        c=>rational_hull(c,&mut points,8)?,
    }
    (!points.is_empty() && points.iter().all(|p|p.x.is_finite()&&p.y.is_finite()&&p.z.is_finite())).then_some(points)
}

fn inside_wall(shell:&CompressedShell<Point3,Curve,Surface>,f:&CompressedFace<Surface>,o:Point3,r:f64,eps:f64)->bool {
    let mut parity=false;
    for wire in &f.boundaries {
        for edge in wire {
            let Some(hull)=edge_hull(shell,edge.index) else{return false;};
            let bb:BoundingBox<Point3>=hull.into_iter().collect();
            if bb.min().y<=o.y+r+eps && bb.max().y>=o.y-r-eps && bb.min().z<=o.z+r+eps && bb.max().z>=o.z-r-eps {return false;}
            // The original edge and its chord lie in the same bounded convex
            // region disjoint from the disk. Chord substitution preserves
            // winding at the disk center, including holes in the face.
            let (a,b)=shell.edges[edge.index].vertices;
            let (a,b)=(shell.vertices[a],shell.vertices[b]);
            if (a.z>o.z)!=(b.z>o.z)
                && o.y<a.y+(b.y-a.y)*(o.z-a.z)/(b.z-a.z) {parity=!parity;}
        }
    }
    parity
}

fn wall_x(shell:&CompressedShell<Point3,Curve,Surface>,f:&CompressedFace<Surface>,eps:f64)->Option<(f64,f64)> {
    if !matches!(f.surface,Surface::Plane(_)) {return None;}
    let normal=f.surface.normal(0.,0.).x * if f.orientation {1.} else {-1.};
    if normal.abs()<1.-eps {return None;}
    let edge=shell.edges.get(f.boundaries.first()?.first()?.index)?;
    Some((shell.vertices[edge.vertices.0].x,normal))
}

fn find_wall_faces(shell:&CompressedShell<Point3,Curve,Surface>,o:Point3,r:f64,x:f64,eps:f64)->Vec<usize> {
    shell.faces.iter().enumerate().filter_map(|(i,f)|{
        let (plane,_)=wall_x(shell,f,eps)?;
        ((x-plane).abs()<eps && inside_wall(shell,f,o,r,eps)).then_some(i)
    }).collect()
}

fn drill(solid:&Solid,o:Point3,r:f64,depth:f64)->Result<Solid,ErrBox>{
    use monstertruck_modeling::bounding::certified_surface_bounding_box;
    let model=solid.compress();
    if model.boundaries.len()!=1 {return Err("Bore requires one exterior shell".into());}
    let shell=&model.boundaries[0];
    let eps=1e-7;
    let mut hits=vec![];
    for f in &shell.faces {
        let hull=f.boundaries.iter().flatten().map(|e|edge_hull(shell,e.index)).collect::<Option<Vec<_>>>()
            .ok_or("Cannot certify bore footprint against a boundary edge")?;
        let hull=hull.into_iter().flatten().collect::<Vec<_>>();
        let b=certified_surface_bounding_box(&f.surface,Some(&hull)).ok_or("Cannot certify bore footprint against a face")?;
        let a=b.min();let b=b.max();
        if b.x<o.x-eps || a.x>o.x+depth+eps || b.y<o.y-r-eps || a.y>o.y+r+eps || b.z<o.z-r-eps || a.z>o.z+r+eps {continue;}
        let (x,normal)=wall_x(shell,f,eps).ok_or("Bore may meet a nonparallel face")?;
        if x<=o.x+eps || x>=o.x+depth-eps || !inside_wall(shell,f,o,r,eps) {
            return Err("Bore is not isolated inside two flat wall faces".into());
        }
        hits.push((x,normal));
    }
    hits.sort_by(|a,b|a.0.total_cmp(&b.0));
    if hits.len()!=2 || hits[0].1>=0. || hits[1].1<=0. {
        return Err("Bore does not enter and leave one flat wall".into());
    }
    join_bore_walls(solid,o,r,hits[0].0,hits[1].0)
}

#[derive(Clone, Deserialize)]
#[serde(tag="kind",rename_all="snake_case")]
pub(super) enum CutOp {
    Trim { min:[f64;3], max:[f64;3] },
    Bore { origin:[f64;3], radius:f64, depth:f64 },
    Seat { min:[f64;3], max:[f64;3] },
    SeatWindow { #[serde(rename="loop")] outline:Vec<crate::seat_wall::WindowEdge>, sweep:[f64;3] },
}

fn checked(q:[f64;3])->Result<Point3,ErrBox>{
    if !q.iter().all(|x|x.is_finite()&&x.abs()<1e6) {return Err("Invalid tool point".into());}
    Ok(Point3::new(q[0],q[1],q[2]))
}

pub(super) fn build(step:&str, ops:&[CutOp])->Result<Solid,ErrBox>{
    if step.len()>5_000_000 || ops.is_empty() || ops.len()>2 {return Err("Unsupported STEP or edit count".into());}
    let upper:String=step.chars().filter(|c|!c.is_ascii_whitespace()).collect::<String>().to_ascii_uppercase();
    if !upper.starts_with("ISO-10303-21;") || !upper.contains("SI_UNIT(.MILLI.,.METRE.)")
        || upper.matches(",.METRE.)").count()!=upper.matches("SI_UNIT(.MILLI.,.METRE.)").count()
        || ["ITEM_DEFINED_TRANSFORMATION(", "MAPPED_ITEM(", "OPEN_SHELL(", "FACETED_BREP(",
            "BREP_WITH_VOIDS(", "SHELL_BASED_SURFACE_MODEL("].iter().any(|k|upper.contains(k)) {
        return Err("Imported cuts require one unplaced millimetre STEP solid".into());
    }
    if let CutOp::Seat{min,max}=ops[0]{
        let low=checked(min)?;let high=checked(max)?;
        let outline=match ops.get(1){
            Some(CutOp::SeatWindow{outline,sweep})=>{
                let d=Vector3::from(*sweep);
                if !d.magnitude().is_finite()||d.x.abs()>1e-7||d.z.abs()>1e-7||d.y>=-1e-7||
                   outline.iter().flat_map(|e|[Some(e.from),e.via]).flatten().any(|p|
                       !p.iter().all(|x|x.is_finite()&&x.abs()<1e6)||p[1]<high.y-1e-7||p[1]+d.y>low.y+1e-7){
                    return Err("Seat window does not cross the complete patch".into());
                }
                Some(outline.as_slice())
            }
            None=>None,
            _=>return Err("Expected rounded seat window".into()),
        };
        return crate::seat_wall::replace(&heal_trimmed_step(step)?,low,high,outline);
    }
    let raw=load_raw(step)?;
    let (profile,conics)=raw_model(raw.clone())?;
    let CutOp::Trim{min,max}=ops[0] else{return Err("Expected axial top trim as first operation".into());};
    let lo=checked(min)?;let hi=checked(max)?;
    if !(lo.x<hi.x && lo.y<hi.y && lo.z<hi.z) {return Err("Invalid trim extents".into());}
    let solid=shorten_packed_tops(profile,&conics,Some(raw),lo,hi)?;
    if let Some(op)=ops.get(1) {
        let CutOp::Bore{origin,radius,depth}=*op else{return Err("Expected circular bore as second operation".into());};
        if !radius.is_finite()||!depth.is_finite()||radius<=0.||radius>=1e6||depth<=0.||depth>=1e6 {
            return Err("Invalid bore dimensions".into());
        }
        drill(&solid,checked(origin)?,radius,depth)
    } else {Ok(solid)}
}

pub(super) fn display(solid:&Solid)->Result<Vec<f32>,String>{
    let m=solid.robust_triangulation(0.004);
    if m.boundaries().iter().flatten().any(|f|f.surface().is_none()){
        return Err("Could not tessellate every edited B-Rep face".into());
    }
    let p=m.to_polygon();
    let mut out=vec![];
    for t in p.faces().triangle_iter(){
        if out.len()>16_777_207{return Err("Edited STEP mesh exceeds limits".into());}
        for v in t {
            let q=p.positions()[v.pos];
            if [q.x,q.y,q.z].iter().any(|x|!x.is_finite()||x.abs()>1e9){return Err("Nonfinite edited STEP vertex".into());}
            out.extend([q.x as f32,q.y as f32,q.z as f32]);
        }
    }
    if out.is_empty(){return Err("Empty edited STEP mesh".into());}
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    #[ignore = "operator-supplied local STEP diagnostic; no fixture required by CI"]
    fn inspect_local_trimmed_step() {
        let path=std::env::var_os("WEBCAD_LOCAL_STEP_DIAGNOSTIC").expect("supply a local STEP fixture");
        let text=std::fs::read_to_string(path).expect("read local STEP");
        if std::env::var_os("WEBCAD_LOCAL_STEP_PARSE_ONLY").is_some() {
            match truck_stepio::r#in::ruststep::parser::parse(&text) {
                Ok(p)=>eprintln!("STEP parse accepted: {} sections",p.data.len()),
                Err(e)=>eprintln!("STEP parse refused: {}",e.to_string().chars().take(500).collect::<String>()),
            }
            return;
        }
        match heal_trimmed_step(&text) {
            Ok(shape)=>eprintln!("Topology extraction succeeded: {} shells",shape.boundaries().len()),
            Err(e)=>eprintln!("Topology extraction refused: {e}"),
        }
    }
    fn volume(s:&Solid)->f64{
        let p=s.robust_triangulation(0.002).to_polygon();
        p.faces().triangle_iter().map(|t|{
            let [a,b,c]=t.map(|v|p.positions()[v.pos]);
            (a.x*(b.y*c.z-b.z*c.y)+a.y*(b.z*c.x-b.x*c.z)+a.z*(b.x*c.y-b.y*c.x))/6.
        }).sum::<f64>().abs()
    }

    #[test]
    fn stepped_seat_refills_a_smaller_window_in_an_existing_wall() {
        let rect=|w:f64,h:f64| {
            let v=[[-w,0.,-h],[-w,0.,h],[w,0.,h],[w,0.,-h]].map(|p|builder::vertex(Point3::from(p)));
            (0..4).map(|i|builder::line(&v[i],&v[(i+1)%4])).collect::<monstertruck_modeling::Wire>()
        };
        let wall:Solid=builder::extrude(
            &builder::try_attach_plane::<Curve,Surface>(vec![rect(5.,4.),rect(2.,2.).inverse()]).unwrap(),
            Vector3::new(0.,2.,0.),
        );
        let window=[[-1.,2.1,-1.],[-1.,2.1,1.],[1.,2.1,1.],[1.,2.1,-1.]]
            .map(|from|crate::seat_wall::WindowEdge{from,via:None});
        let result=crate::seat_wall::replace(&wall,Point3::new(-3.,-1.,-3.),Point3::new(3.,2.,3.),Some(&window)).unwrap();
        assert!((volume(&result)-184.).abs()<1e-6);
    }

    #[test]
    fn drills_through_one_wall_and_keeps_exact_shell(){
        let bounds:BoundingBox<Point3>=[Point3::new(0.,0.,0.),Point3::new(3.,20.,14.)].into_iter().collect();
        let wall:Solid=primitive::cuboid(bounds);
        let center=Point3::new(-1.,9.,6.);
        let bored=drill(&wall,center,2.,5.).unwrap();
        assert_eq!(bored.boundaries().len(),1);
        assert!((volume(&bored)-(840.-12.*std::f64::consts::PI)).abs()<0.08);
        assert!(drill(&wall,center,2.,2.).is_err());
        assert!(drill(&wall,Point3::new(-1.,0.5,6.),2.,5.).is_err());
    }

    #[test]
    fn trim_keeps_two_cap_faces_and_rejects_partial_cutter(){
        let profile=[(0.,0.),(30.,0.),(30.,4.),(28.,4.),(28.,25.),(21.,25.),
            (21.,4.),(7.,4.),(7.,25.),(2.,25.),(2.,4.),(0.,4.)];
        let v=profile.map(|(x,z)|builder::vertex(Point3::new(x,2.,z)));
        let ring:monstertruck_modeling::Wire=(0..v.len())
            .map(|i|builder::line(&v[v.len()-1-i],&v[(2*v.len()-2-i)%v.len()])).collect();
        let face:monstertruck_modeling::Face=builder::try_attach_plane(vec![ring]).unwrap();
        let fork:Solid=builder::extrude(&face,Vector3::new(0.,8.,0.));
        let a=Point3::new(-1.,1.,19.6);
        let trimmed=shorten_packed_tops(fork.compress(),&[],None,a,Point3::new(31.,11.,26.)).unwrap();
        assert!((volume(&trimmed)-2457.6).abs()<0.02);
        assert!(shorten_packed_tops(fork.compress(),&[],None,a,Point3::new(20.,11.,26.)).is_err());
    }
}
