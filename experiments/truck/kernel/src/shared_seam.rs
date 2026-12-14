//! Guards for an atomic tessellation-only repair. Identity comes from STEP
//! topology, never from a nearest point or an undirected position hash.
use std::collections::{BTreeMap, BTreeSet};

type Position = [f32; 3];

pub(super) struct EdgeUse<'a> {
    pub face: usize,
    pub edge: usize,
    pub canonical_ends: [usize; 2],
    pub forward: bool,
    /// Positions looked up by ordered source sample ordinal; the order given
    /// here is that of the oriented triangle boundary, not the source curve.
    pub samples: &'a [Position],
}

fn start_end(u: &EdgeUse<'_>) -> [usize; 2] {
    if u.forward { u.canonical_ends } else { [u.canonical_ends[1], u.canonical_ends[0]] }
}

/// Check that each claimed segment actually occurs with the given direction
/// exactly once in the outward-oriented preview of this face. The caller
/// binds its mesh indices to topological sample ordinals before checking.
pub(super) fn oriented_chain(tris: &[[usize; 3]], chain: &[usize]) -> bool {
    if chain.len() < 2 || chain.len() > 1024 || tris.len() > 200_000
        || chain.iter().collect::<BTreeSet<_>>().len() != chain.len() { return false; }
    let mut segments = BTreeMap::new();
    for w in chain.windows(2) {
        segments.insert((w[0].min(w[1]), w[0].max(w[1])), (w[0] < w[1], 0));
    }
    for &[a,b,c] in tris {
        for (u,v) in [(a,b),(b,c),(c,a)] {
            if let Some((forward, count)) = segments.get_mut(&(u.min(v),u.max(v))) {
                if (u<v) != *forward || *count!=0 { return false; }
                *count=1;
            }
        }
    }
    segments.values().all(|(_,count)| *count==1)
}

/// 'uses' contains **all** incidences from the shell of every checked
/// interior seam and of every edge touching a checked corner. Do not populate
/// it by scanning only changed faces. Accept no partially repaired fan.
pub(super) fn paired_seams(uses: &[EdgeUse<'_>], seams: &BTreeSet<usize>, corners: &BTreeSet<usize>) -> bool {
    if uses.len()>8192 || (seams.is_empty() && corners.is_empty()) { return false; }
    let mut edges = BTreeMap::<usize,Vec<&EdgeUse<'_>>>::new();
    for u in uses {
        if !seams.contains(&u.edge) && !u.canonical_ends.iter().any(|v| corners.contains(v)) { continue; }
        if u.canonical_ends[0]==u.canonical_ends[1] || u.samples.len()<2 || u.samples.len()>1024
            || u.samples.iter().flatten().any(|x|!x.is_finite())
            || u.samples.windows(2).any(|p|p[0]==p[1]) { return false; }
        edges.entry(u.edge).or_default().push(u);
    }
    if !seams.iter().all(|e|edges.contains_key(e)) { return false; }
    for uses in edges.values() {
        let [a,b]=uses.as_slice() else { return false; };
        if a.face==b.face || a.forward==b.forward || a.canonical_ends!=b.canonical_ends
            || a.samples.len()!=b.samples.len()
            || !a.samples.iter().zip(b.samples.iter().rev()).all(|(p,q)|p==q) { return false; }
    }
    for &corner in corners {
        let mut final_position=None;
        let mut links=BTreeMap::<usize,[Option<usize>;2]>::new();
        for u in edges.values().flatten() {
            let [from,to]=start_end(u);
            let incidence=if from==corner {Some((0,u.samples.first().unwrap()))}
                else if to==corner {Some((1,u.samples.last().unwrap()))} else {None};
            if let Some((slot,p))=incidence {
                if *final_position.get_or_insert(*p)!=*p {return false;}
                let link=links.entry(u.face).or_default();
                if link[slot].replace(u.edge).is_some() {return false;}
            }
        }
        let mut successor=BTreeMap::new();
        for pair in links.values() {
            let [Some(out),Some(input)]=*pair else {return false;};
            if input==out || successor.insert(input,out).is_some() {return false;}
        }
        let Some(&first)=successor.keys().next() else {return false;};
        let mut node=first;
        let mut visited=BTreeSet::new();
        while visited.insert(node) {
            let Some(&next)=successor.get(&node) else {return false;};
            node=next;
        }
        if node!=first || visited.len()!=successor.len() {return false;}
    }
    true
}

/// Resolve only chains with an exact unique interior sample for every
/// ordinal. Identify the endpoints by directed boundary connectivity.
/// The positional allowance confirms the two resulting corner candidates;
/// it never welds the closest pair of vertices.
pub(super) fn resolve_chain(
    positions:&[[f64;3]], outward:&[[usize;3]], samples:&[[f64;3]],
    topology_ends:[[f64;3];2], endpoint_allowance:f64,
)->Option<Vec<usize>> {
    if !(2..=1024).contains(&samples.len()) || positions.len()>200_000
        || outward.len()>200_000 || !endpoint_allowance.is_finite() || endpoint_allowance<=0.
        || topology_ends.into_iter().chain(samples.iter().copied()).flatten().any(|x|!x.is_finite()) {return None;}
    let mut incidences=BTreeMap::new();
    for &[a,b,c] in outward {
        if a==b || b==c || c==a || [a,b,c].into_iter().any(|i|i>=positions.len()) {return None;}
        for (u,v) in [(a,b),(b,c),(c,a)] {
            let count=incidences.entry((u.min(v),u.max(v))).or_insert((0,u,v));
            count.0+=1;
        }
    }
    let boundary:BTreeMap<_,_>=incidences.into_iter().filter(|(_,r)|r.0==1)
        .map(|(key,(_,u,v))|(key,(u,v))).collect();
    let close=|id:usize,p:[f64;3]|{
        let [a,b,c]=positions[id];
        (a-p[0]).hypot(b-p[1]).hypot(c-p[2])<=endpoint_allowance
    };
    if samples.len()==2 {
        // With no interior samples, the two distinct authoritative endpoint
        // IDs together can identify only one directed boundary segment.
        let mut found=boundary.values().filter(|&&(u,v)|close(u,topology_ends[0])&&close(v,topology_ends[1]));
        let &(a,b)=found.next()?;
        return found.next().is_none().then_some(vec![a,b]);
    }
    let ids:BTreeSet<_>=boundary.values().flat_map(|&(u,v)|[u,v]).collect();
    let mut chain=Vec::new();
    for sample in &samples[1..samples.len()-1] {
        let mut hits=ids.iter().copied().filter(|&i|positions[i]==*sample);
        let id=hits.next()?;
        if hits.next().is_some(){return None;}
        chain.push(id);
    }
    let start=*chain.first()?;
    let end=*chain.last()?;
    let mut before=boundary.values().filter(|&&(_,v)|v==start).map(|&(u,_)|u);
    let mut after=boundary.values().filter(|&&(u,_)|u==end).map(|&(_,v)|v);
    let (a,b)=(before.next()?,after.next()?);
    if before.next().is_some() || after.next().is_some() {return None;}
    if !close(a,topology_ends[0]) || !close(b,topology_ends[1]) {return None;}
    chain.insert(0,a);
    chain.push(b);
    oriented_chain(outward,&chain).then_some(chain)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_interior_ordinals_determine_corner_connectivity() {
        let p=[[0.,0.,0.],[1.,0.,0.],[2.,0.,0.],[3.,0.,0.],[1.,1.,0.],[2.,1.,0.]];
        let tri=[[0,1,4],[1,2,4],[2,5,4],[2,3,5]];
        let ends=[[0.001,0.,0.],[3.001,0.,0.]];
        assert_eq!(resolve_chain(&p,&tri,&p[..4],ends,0.0025),Some(vec![0,1,2,3]));
        assert!(resolve_chain(&p,&tri,&[p[0],p[2],p[1],p[3]],ends,0.0025).is_none());
        assert!(resolve_chain(&p,&tri,&p[..4],[ends[1],ends[0]],0.0025).is_none());
    }
    #[test]
    fn rejects_co_directed_and_subdivided_preview_seams() {
        assert!(oriented_chain(&[[0,1,2],[0,2,3]], &[0,1,2]));
        assert!(!oriented_chain(&[[0,1,2],[0,2,3]], &[2,1,0]));
        assert!(!oriented_chain(&[[0,1,2],[0,1,3]], &[0,1]));
        assert!(!oriented_chain(&[[0,1,2]], &[0,3,1]));
    }
    #[test]
    fn source_edge_ordinals_and_float32_positions_have_to_match() {
        let a=[[0.,0.,0.],[1.,0.2,0.],[2.,0.,0.]];
        let b=[a[2],a[1],a[0]];
        let wrong=[[2.,0.,0.],[1.,0.20001,0.],[0.,0.,0.]];
        let mut uses=[
            EdgeUse{face:0,edge:2,canonical_ends:[0,1],forward:true,samples:&a},
            EdgeUse{face:1,edge:2,canonical_ends:[0,1],forward:false,samples:&b},
        ];
        let seam=[2].into();
        assert!(paired_seams(&uses,&seam,&BTreeSet::new()));
        uses[1].samples=&wrong;
        assert!(!paired_seams(&uses,&seam,&BTreeSet::new()));
        uses[1].samples=&b;
        uses[1].forward=true;
        assert!(!paired_seams(&uses,&seam,&BTreeSet::new()));
    }
    #[test]
    fn each_touched_corner_must_have_one_complete_fan() {
        let f=[[0.,0.,0.],[1.,0.,0.]];
        let r=[f[1],f[0]];
        let ring=|off:usize|[(0_usize,1),(1,2),(2,0)].into_iter().flat_map(|(a,b)|[
            EdgeUse{face:off+a,edge:off+a,canonical_ends:[0,off+a+1],forward:true,samples:&f},
            EdgeUse{face:off+b,edge:off+a,canonical_ends:[0,off+a+1],forward:false,samples:&r},
        ]).collect::<Vec<_>>();
        let mut uses=ring(0);
        let corners=[0].into();
        assert!(paired_seams(&uses,&BTreeSet::new(),&corners));
        assert!(!paired_seams(&uses[..5],&BTreeSet::new(),&corners));
        uses.extend(ring(3));
        assert!(!paired_seams(&uses,&BTreeSet::new(),&corners));
    }
}
