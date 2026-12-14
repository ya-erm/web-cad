//! Conservative candidate-region search on degree-one ruled spans.
//! Test-only until wired to ordered, shared STEP edge samples.
use crate::ruled_certificate::{KnotSpan, Span};
type Pos=[f64;3];

#[derive(Clone, Copy, Debug, PartialEq)]
pub(super) enum Projection {
    NotWithinTolerance,
    Unverified,
    Ambiguous,
    Unique { u:f64, v:f64, distance:f64, interval:[f64;2] },
}
fn sub(a:Pos,b:Pos)->Pos {std::array::from_fn(|i|a[i]-b[i])}
fn mix(a:Pos,b:Pos,x:f64)->Pos {std::array::from_fn(|i|a[i]+(b[i]-a[i])*x)}
fn norm(x:Pos)->f64 {x[0].hypot(x[1]).hypot(x[2])}
fn dot(a:Pos,b:Pos)->f64 {(0..3).map(|i|a[i]*b[i]).sum()}
fn split(c:[Pos;4])->([Pos;4],[Pos;4]) {
    let a=mix(c[0],c[1],0.5); let b=mix(c[1],c[2],0.5); let d=mix(c[2],c[3],0.5);
    let e=mix(a,b,0.5); let f=mix(b,d,0.5); let m=mix(e,f,0.5);
    ([c[0],a,e,m],[m,f,d,c[3]])
}

/// Cover *all* plausible v coordinates by intervals. Prune only where a
/// conservative lower bound proves the edge point too far away. The returned
/// UV is a verified witness inside one narrow region, not a proof of a
/// unique minimizer. An ordered trim still needs continuity checks.
pub(super) fn project(
    spans:&[KnotSpan], point:Pos, tolerance:f64, leaf_width:f64, component_width:f64,
) -> Projection {
    use Projection::*;
    if spans.is_empty() || spans.len()>64 ||
       !(tolerance.is_finite() && tolerance>0. && leaf_width.is_finite() && leaf_width>0.
          && component_width.is_finite() && component_width>=leaf_width*4.) ||
       point.iter().any(|x|!x.is_finite()) ||
       spans.windows(2).any(|p|p[0].end!=p[1].start) ||
       spans.iter().any(|s|!s.start.is_finite()||!s.end.is_finite()||s.start>=s.end||
            s.surface.low.into_iter().chain(s.surface.high).flatten().any(|x|!x.is_finite()))
    {return Unverified;}
    let eps=256.*f64::EPSILON*spans.iter()
         .flat_map(|s|s.surface.low.into_iter().chain(s.surface.high))
         .chain([point]).map(norm).fold(1_f64,f64::max);
    if eps>tolerance*0.001 {return Unverified;}
    let mut stack=spans.to_vec();
    let mut intervals=Vec::<[f64;2]>::new();
    let mut best:Option<(f64,f64,f64)>=None;
    let mut count=0;
    while let Some(node)=stack.pop() {
        count+=1;
        if count>100_000 {return Unverified;}
        let (a,b)=split(node.surface.low); let (c,d)=split(node.surface.high);
        let x=a[3]; let y=c[3];
        let direction=sub(y,x);
        let len=dot(direction,direction);
        if !len.is_finite() || len<=1e-20 {return Unverified;}
        let u=(dot(sub(point,x),direction)/len).clamp(0.,1.);
        let distance=norm(sub(mix(x,y,u),point));
        // At fixed u, any ruling point moves at most the larger rail bound.
        let rail_radius=|poles:[Pos;4],mid:Pos|poles.into_iter().map(|p|norm(sub(p,mid))).fold(0.,f64::max);
        let radius=rail_radius(node.surface.low,x).max(rail_radius(node.surface.high,y));
        if distance-radius>tolerance+eps {continue;}
        let v=node.start+(node.end-node.start)*0.5;
        if !v.is_finite() || v<=node.start || v>=node.end {return Unverified;}
        if distance<=tolerance-eps && best.is_none_or(|b|distance<b.0) {best=Some((distance,u,v));}
        if node.end-node.start<=leaf_width {
            intervals.push([node.start,node.end]);
        } else {
            stack.push(KnotSpan{start:v,end:node.end,surface:Span{low:b,high:d}});
            stack.push(KnotSpan{start:node.start,end:v,surface:Span{low:a,high:c}});
        }
    }
    if intervals.is_empty() {return NotWithinTolerance;}
    intervals.sort_by(|a,b|a[0].total_cmp(&b[0]));
    let [lo,mut hi]=intervals[0];
    for &[a,b] in &intervals[1..] {
        if a>hi {return Ambiguous;}
        hi=hi.max(b);
    }
    if hi-lo>component_width {return Unverified;}
    match best {
        Some((distance,u,v)) if (lo..=hi).contains(&v) =>Unique{u,v,distance,interval:[lo,hi]},
        _=>Unverified,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn rejects_two_uv_branches_despite_good_distance() {
        // S(u,v)=(u,(v-.2)*(v-.8),.01*(v-.5)).
        let ys=[0.16,0.16-1./3.,0.16-1./3.,0.16];
        let span=KnotSpan{start:0.,end:1.,surface:Span{
           low:std::array::from_fn(|i|[0.,ys[i],0.01*(i as f64/3.-0.5)]),
           high:std::array::from_fn(|i|[1.,ys[i],0.01*(i as f64/3.-0.5)]),
        }};
        assert_eq!(project(&[span],[0.5,0.,0.],0.004,1e-5,0.02),Projection::Ambiguous);
    }
    #[test]
    fn accepts_one_narrow_region_but_not_an_unavoidable_offset() {
        let span=KnotSpan{start:0.,end:1.,surface:Span{
           low:std::array::from_fn(|i|[0.,i as f64/3.,0.]),
           high:std::array::from_fn(|i|[1.,i as f64/3.,0.]),
        }};
        assert!(matches!(project(&[span],[0.5,0.247,0.003],0.004,1e-5,0.02),
            Projection::Unique{u,v,distance,..} if (u-0.5).abs()<1e-10 && (v-0.247).abs()<1e-5 && distance<=0.004));
        assert_eq!(project(&[span],[0.5,0.247,0.004186],0.004,1e-5,0.02),Projection::NotWithinTolerance);
    }
}
