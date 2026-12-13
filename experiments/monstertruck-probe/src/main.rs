mod csg;
use monstertruck_io::step::load::Table;
use monstertruck_meshing::tessellation::{MeshedShape, RobustMeshableShape};

fn go(path: &str) -> Result<(), Box<dyn std::error::Error>> {
    let source = std::fs::read_to_string(path)?;
    let started = std::time::Instant::now();
    let table = Table::from_step(&source)?;
    let mut parsed = table.manifold_solid_brep.iter().collect::<Vec<_>>();
    parsed.sort_by_key(|(id,_)| **id);
    if parsed.is_empty() { return Err("No solid definitions found".into()); }
    let mut vertex_min = [f64::INFINITY; 3];
    let mut vertex_max = [f64::NEG_INFINITY; 3];
    let mut volume = 0.0;
    let mut triangles = 0usize;
    for (&id, holder) in parsed {
        let solid = table.to_compressed_trimmed_solid(holder)?;
        let m = solid.robust_triangulation(0.004);
        let missing = m.boundaries.iter().flat_map(|s| &s.faces).filter(|f| f.surface.is_none()).count();
        if missing != 0 {
            return Err(format!("{missing} unmeshed faces in STEP solid {id}").into());
        }
        let p = m.to_polygon();
        let points = p.positions();
        for t in p.faces().triangle_iter() {
            let [a,b,c] = t.map(|v| points[v.pos]);
            let xyz = [[a.x,a.y,a.z],[b.x,b.y,b.z],[c.x,c.y,c.z]];
            for v in xyz {
                if v.iter().any(|x| !x.is_finite()) {return Err("Nonfinite mesh".into());}
                for j in 0..3 {vertex_min[j] = vertex_min[j].min(v[j]);vertex_max[j] = vertex_max[j].max(v[j]);}
            }
            volume += (a.x*(b.y*c.z-b.z*c.y)+a.y*(b.z*c.x-b.x*c.z)+a.z*(b.x*c.y-b.y*c.x))/6.;
            triangles += 1;
        }
    }
    if triangles == 0 {return Err("Empty mesh".into());}
    // Bounds here are local STEP definitions, NOT assembly occurrence locations.
    println!("triangles={triangles} volume={volume:.6} min={vertex_min:?} max={vertex_max:?} ms={}",started.elapsed().as_millis());
    Ok(())
}
fn main() -> std::process::ExitCode {
    // Match the single-threaded browser work estimate.
    let _ = rayon::ThreadPoolBuilder::new().num_threads(1).build_global();
    let Some(path) = std::env::args().nth(1) else { eprintln!("usage: webcad-step-probe input.step");return std::process::ExitCode::FAILURE; };
    let args=std::env::args().skip(2).collect::<Vec<_>>();
    let result=if args.is_empty(){go(&path)}else{csg::cut(&path,&args)};
    match result {
        Ok(()) => std::process::ExitCode::SUCCESS,
        Err(e) => {eprintln!("{e}");std::process::ExitCode::FAILURE}
    }
}
