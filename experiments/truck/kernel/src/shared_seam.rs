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

#[cfg(test)]
mod tests {
    use super::*;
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
        let ring=|off|[(0,1),(1,2),(2,0)].into_iter().flat_map(|(a,b)|[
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
