use monstertruck_healing::SplitClosedEdgesAndFaces;
use monstertruck_io::step::load::Table;
use monstertruck_meshing::tessellation::{MeshedShape,RobustMeshableShape};
use monstertruck_modeling::{builder,primitive,BoundingBox,Curve,Matrix4,Point3,Solid,Surface,Vector3};
type ErrBox=Box<dyn std::error::Error>;

fn load(path:&str)->Result<Solid,ErrBox> {
    let source=std::fs::read_to_string(path)?;
    let table=Table::from_step(&source)?;
    if table.manifold_solid_brep.len()!=1 {return Err("CSG probe requires one solid".into());}
    let mut native=table.to_compressed_solid(table.manifold_solid_brep.values().next().ok_or("no source")?)?;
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
    eprintln!("box route={}",if full || force {"half-space"}else{"difference"});
    let model=if full || force {
        monstertruck_solid::clip_half_space_z(&model,Matrix4::from_translation(Vector3::new(0.,0.,-a.z)),false,0.001)?
    } else {
        monstertruck_solid::difference(&model,&tool,0.001)?
    };
    println!("after-box-volume={:.5}",volume(&model)?);
    let o=Point3::new(nums[6],nums[7],nums[8]);
    // The quarter-circle wire retains an analytic circular section.
    let ring=primitive::circle(o+Vector3::new(0.,nums[9],0.),o,Vector3::unit_x(),4);
    let face=builder::try_attach_plane(vec![ring])?;
    let tool:Solid=builder::extrude(&face,Vector3::new(nums[10],0.,0.));
    let model=monstertruck_solid::difference(&model,&tool,0.001)?;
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
    let drilled=monstertruck_solid::difference(&section.solid,&bore,0.001)?;
    near(volume(&drilled)?.abs(),2457.6-48.*std::f64::consts::PI,2.0)?;
    let bounds:BoundingBox<Point3>=[Point3::new(-1.,1.,19.6),Point3::new(20.,11.,26.)].into_iter().collect();
    let finite=monstertruck_solid::difference(&fork,&primitive::cuboid(bounds),0.001)?;
    near(volume(&finite)?.abs(),2760.,0.02)?;
    println!("synthetic two-cap trim, bore and finite-cutter control passed");
    Ok(())
}
