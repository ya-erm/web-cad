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
    let model=if full {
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
