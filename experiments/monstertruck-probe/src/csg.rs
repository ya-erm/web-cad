use monstertruck_healing::SplitClosedEdgesAndFaces;
use monstertruck_io::step::load::{Table,step_geometry::{Curve3D,Conic3D,Surface as StepSurface}};
use monstertruck_meshing::tessellation::{MeshedShape,RobustMeshableShape};
use monstertruck_modeling::{builder,primitive,BoundingBox,Curve,Matrix4,Point3,Solid,Surface,Vector3};
use monstertruck_modeling::{BoundedCurve,Cut,InnerSpace,Line,ParametricSurface3D,Transform,Transformed};
use monstertruck_topology::compress::{CompressedSolid,CompressedShell,CompressedEdge,CompressedFace};
type RawPacked=CompressedSolid<Point3,Curve3D,StepSurface>;
type Packed=CompressedSolid<Point3,Curve,Surface>;
type ErrBox=Box<dyn std::error::Error>;

fn load_raw(path:&str)->Result<RawPacked,ErrBox>{
    let source=std::fs::read_to_string(path)?;
    let table=Table::from_step(&source)?;
    if table.manifold_solid_brep.len()!=1 {return Err("CSG probe requires one solid".into());}
    Ok(table.to_compressed_solid(table.manifold_solid_brep.values().next().ok_or("no source")?)?)
}

fn load(path:&str)->Result<Solid,ErrBox> { heal_raw(load_raw(path)?) }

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

fn volume(s:&Solid)->Result<f64,ErrBox>{
    let m=s.robust_triangulation(0.004);
    if m.boundaries().iter().flatten().any(|face|face.surface().is_none()){
        return Err("CSG output could not be tessellated completely".into());
    }
    let p=m.to_polygon();
    Ok(p.faces().triangle_iter().map(|tri|{
        let [a,b,c]=tri.map(|v|p.positions()[v.pos]);
        (a.x*(b.y*c.z-b.z*c.y)+a.y*(b.z*c.x-b.x*c.z)+a.z*(b.x*c.y-b.y*c.x))/6.
    }).sum())
}

pub fn cut(path:&str, args:&[String])->Result<(),ErrBox>{
    if args == ["--two-cap-regression"] { return regression(); }
    if args.len()!=11{return Err("Expected AABB minimum XYZ and maximum XYZ, plus bore X,Y,Z,radius,depth along +X".into());}
    let nums=args.iter().map(|s|s.parse::<f64>()).collect::<Result<Vec<_>,_>>()?;
    if nums.iter().any(|x|!x.is_finite()||x.abs()>1000.) || nums[6..9].len()!=3 || nums[9]<=0. || nums[10]<=0. {return Err("Invalid dimensions".into());}
    let model=load(path)?;
    println!("input-volume={:.5}",volume(&model)?);
    let a=Point3::new(nums[0],nums[1],nums[2]);
    let b=Point3::new(nums[3],nums[4],nums[5]);
    let bounds:BoundingBox<Point3>=[a,b].into_iter().collect();
    let tool:Solid=primitive::cuboid(bounds);
    let bound=monstertruck_modeling::bounding::certified_solid_bounding_box(&model);
    let full=bound.is_some_and(|bb|{
        let lo=bb.min();let hi=bb.max();
        a.x<lo.x && a.y<lo.y && b.x>hi.x && b.y>hi.y && b.z>hi.z
    });
    if let Some(bb)=bound {
        eprintln!("certified min={:?} max={:?}; box covers removed region={full}",bb.min(),bb.max());
    } else {
        eprintln!("uncertifiable faces: {:?}",monstertruck_modeling::bounding::uncertifiable_face_classes(&model));
    }
    // Explicitly opt in only for diagnosis. An uncertified infinite cut is not the requested finite cut.
    let force=std::env::var_os("WEBCAD_DIAG_INFINITE_CLIP").is_some();
    let prismatic=std::env::var_os("WEBCAD_DIAG_PRISMATIC_CLIP").is_some();
    eprintln!("box route={}",if prismatic {"prismatic"}else if full || force {"half-space"}else{"difference"});
    let model=if prismatic {
        let (shape,conics,raw)=if std::env::var_os("WEBCAD_DIAG_POST_HEAL").is_some() {
            (model.compress(),vec![],None)
        } else {
            let raw=load_raw(path)?;
            let (shape,conics)=raw_model(raw.clone())?;
            (shape,conics,Some(raw))
        };
        shorten_packed_tops(shape,&conics,raw,a,b)?
    } else if full || force {
        monstertruck_solid::clip_half_space_z(&model,Matrix4::from_translation(Vector3::new(0.,0.,-a.z)),false,0.001)?
    } else {
        monstertruck_solid::difference(&model,&tool,0.001)?
    };
    println!("after-box-volume={:.5}",volume(&model)?);
    if std::env::var_os("WEBCAD_DIAG_TRIM_ONLY").is_some() {return Ok(());}
    let o=Point3::new(nums[6],nums[7],nums[8]);
    // The quarter-circle wire retains an analytic circular section.
    let ring=primitive::circle(o+Vector3::new(0.,nums[9],0.),o,Vector3::unit_x(),4);
    let face=builder::try_attach_plane(vec![ring])?;
    let tool:Solid=builder::extrude(&face,Vector3::new(nums[10],0.,0.));
    let model=if let Ok(interval)=std::env::var("WEBCAD_DIAG_WALL_INTERVAL") {
        let pair=interval.split(',').map(str::parse::<f64>).collect::<Result<Vec<_>,_>>()?;
        if pair.len()!=2 || !pair.iter().all(|x|x.is_finite()) || !(o.x<pair[0] && pair[0]<pair[1] && pair[1]<o.x+nums[10]) {
            return Err("Wall interval must be wholly inside the cutter".into());
        }
        join_bore_walls(&model,o,nums[9],pair[0],pair[1])?
    } else {
        monstertruck_solid::difference(&model,&tool,0.001).map_err(|e|format!("bore: {e}"))?
    };
    println!("after-bore-volume={:.5}; shells={}",volume(&model)?,model.boundaries().len());
    Ok(())
}

fn regression()->Result<(),ErrBox>{
    fn near(actual:f64, expected:f64, tolerance:f64)->Result<(),ErrBox>{
        if (actual-expected).abs()>tolerance || !actual.is_finite() {
            return Err(format!("expected {expected} ± {tolerance}, got {actual}").into());
        }
        Ok(())
    }
    // One exactly swept fork, with two posts sharing a base. No Boolean
    // construction, so neither the fixture nor its reference depends on clipping.
    let profile=[(0.,0.),(30.,0.),(30.,4.),(28.,4.),(28.,25.),(21.,25.),
        (21.,4.),(7.,4.),(7.,25.),(2.,25.),(2.,4.),(0.,4.)];
    let v=profile.map(|(x,z)|builder::vertex(Point3::new(x,2.,z)));
    let ring:monstertruck_modeling::Wire=(0..v.len())
        .map(|i|builder::line(&v[v.len()-1-i],&v[(2*v.len()-2-i)%v.len()])).collect();
    let face:monstertruck_modeling::Face=builder::try_attach_plane(vec![ring])?;
    let fork:Solid=builder::extrude(&face,Vector3::new(0.,8.,0.));
    near(volume(&fork)?.abs(),2976.,0.01)?;
    let exact=shorten_prismatic_tops(&fork,Point3::new(-1.,1.,19.6),Point3::new(31.,11.,26.))?;
    near(volume(&exact)?.abs(),2457.6,0.02)?;
    assert!(shorten_prismatic_tops(&fork,Point3::new(-1.,1.,19.6),Point3::new(20.,11.,26.)).is_err());
    let section=monstertruck_solid::plane_cut(&fork,Matrix4::from_translation(Vector3::new(0.,0.,-19.6)),false,0.001)?;
    let mut caps=vec![];
    for face in &section.section {
        let wires=face.boundaries();
        if wires.len()!=1 {return Err("A post cap must have one simple outer boundary".into());}
        let area=wires[0].edge_iter().try_fold(0.,|area,edge|{
            let a=edge.front().point(); let b=edge.back().point();
            near(a.z,19.6,0.001)?;
            Ok::<_,ErrBox>(area + a.x*b.y - b.x*a.y)
        })?;
        caps.push((0.5_f64*area).abs());
    }
    caps.sort_by(f64::total_cmp);
    println!("synthetic cap areas={caps:?}");
    if caps.len()!=2 {return Err("Expected two disjoint post caps".into());}
    near(caps[0],40.,0.02)?;
    near(caps[1],56.,0.02)?;
    near(volume(&section.solid)?.abs(),2457.6,0.02)?;
    let bore_center=Point3::new(-1.,6.,14.);
    let ring=primitive::circle(bore_center+Vector3::new(0.,2.,0.),bore_center,Vector3::unit_x(),4);
    let face=builder::try_attach_plane(vec![ring])?;
    let bore:Solid=builder::extrude(&face,Vector3::new(32.,0.,0.));
    let drilled=monstertruck_solid::difference(&section.solid,&bore,0.001)
        .map_err(|e| format!("synthetic bore: {e}"))?;
    near(volume(&drilled)?.abs(),2457.6-48.*std::f64::consts::PI,2.0)?;
    let bounds:BoundingBox<Point3>=[Point3::new(-1.,1.,19.6),Point3::new(20.,11.,26.)].into_iter().collect();
    let finite=monstertruck_solid::difference(&fork,&primitive::cuboid(bounds),0.001)
        .map_err(|e| format!("synthetic finite control: {e}"))?;
    near(volume(&finite)?.abs(),2760.,0.02)?;
    println!("synthetic two-cap trim, bore and finite-cutter control passed");
    Ok(())
}

// Exact narrow case: all material in the cutting slab has an invariant XY section.
// Pull its existing cap faces down; their inner loops and edge incidence survive.
fn shorten_prismatic_tops(solid:&Solid,low:Point3,high:Point3)->Result<Solid,ErrBox>{
    shorten_packed_tops(solid.compress(),&[],None,low,high)
}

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
            // Diagnostic only: use the explicit STEP 3-D carrier where the
            // trim-aware wrapper cannot certify a bound. Keep the wrapper on
            // unchanged edges. This is not sufficient certification for a
            // general STEP file whose declared pcurve disagrees with the carrier.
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
    eprintln!("certified {caps} planar caps before STEP closed-wire healing");
    let result=if let Some(raw)=raw {heal_raw(raw)?} else {
        match Solid::extract(shape.clone()) {
            Ok(model)=>model,
            Err(_)=>{
                shape.split_closed_edges_and_faces(0.0001);
                Solid::extract(shape)?
            }
        }
    };
    println!("shortened exact prismatic slab: caps={caps}; z={top} -> {}",low.z);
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

// Diagnostic for a circular through-hole in one independently verified flat
// wall. The caller supplies measured analytic boundary planes. Do not use
// this as a generic Boolean or infer wall membership from bounding boxes alone.
fn join_bore_walls(solid:&Solid,o:Point3,r:f64,x0:f64,x1:f64)->Result<Solid,ErrBox>{
    use monstertruck_modeling::bounding::push_curve_hull;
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
            let mut matches=Vec::new();
            for (i,f) in target.faces.iter().enumerate() {
                if !matches!(f.surface,Surface::Plane(_)) || f.surface.normal(0.,0.).x.abs()<1.-eps {continue;}
                let mut total=Vec::new();
                let ok=f.boundaries.iter().flatten().all(|entry|{
                    let edge=&target.edges[entry.index];
                    let a=target.vertices[edge.vertices.0];let b=target.vertices[edge.vertices.1];
                    if (a.x-x).abs()>eps || (b.x-x).abs()>eps {return false;}
                    let c=match &edge.curve {Curve::IntersectionCurve(c)=>c.leader().as_ref(),c=>c};
                    let mut hull=vec![];
                    if push_curve_hull(c,&mut hull).is_none() {return false;}
                    let bb:BoundingBox<Point3>=hull.iter().copied().collect();
                    if bb.min().y<=o.y+r && bb.max().y>=o.y-r && bb.min().z<=o.z+r && bb.max().z>=o.z-r {return false;}
                    total.extend(hull);
                    true
                });
                if ok && !total.is_empty(){
                    let bb:BoundingBox<Point3>=total.into_iter().collect();
                    if bb.min().y<o.y-r && bb.max().y>o.y+r && bb.min().z<o.z-r && bb.max().z>o.z+r {
                        matches.push(i);
                    }
                }
            }
            if matches.len()!=1 || ends[side] || face.boundaries.len()!=1 {
                return Err(format!("Could not isolate a single supported wall face at x={x}; candidates={matches:?}").into());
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
