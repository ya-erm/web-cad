//! Conservative displacement bound for a degree-(1,3) polynomial span.
//! Tests only until the approved preview path supplies matched shared edges.
type Xyz = [f64; 3];

#[derive(Clone, Copy)]
pub(super) struct Sample {
    pub u: f64,
    pub t: f64,
    pub mesh: Xyz,
}

#[derive(Clone, Copy)]
pub(super) struct Span {
    // Cubic Bernstein coefficients of both rulings, in the local knot span.
    pub low: [Xyz; 4],
    pub high: [Xyz; 4],
}

/// Enumerate coefficients of four affine factors in barycentric monomials.
/// Flatten the exponents of lambda0 and lambda1; lambda2 is the remainder.
fn product(factors: [[f64; 3]; 4]) -> [[f64; 5]; 5] {
    let mut m = [[0.; 5]; 5];
    m[0][0] = 1.;
    for (n, term) in factors.into_iter().enumerate() {
        let mut next = [[0.; 5]; 5];
        for i in 0..=n {
            for j in 0..=n-i {
                next[i+1][j] += m[i][j]*term[0];
                next[i][j+1] += m[i][j]*term[1];
                next[i][j] += m[i][j]*term[2];
            }
        }
        m = next;
    }
    m
}

fn valid(s: Sample) -> bool {
    (0. ..=1.).contains(&s.u) && (0. ..=1.).contains(&s.t) &&
        s.mesh.into_iter().all(f64::is_finite)
}

/// Bound all continuous surface points minus their barycentrically matching
/// positions in the actual mesh triangle. Caller must clip to a *single*
/// knot span virtually; its mesh coordinates must use the same clipping.
pub(super) fn displacement(span: Span, triangle: [Sample; 3]) -> Option<f64> {
    if !triangle.into_iter().all(valid) ||
        span.low.into_iter().chain(span.high).flatten().any(|v| !v.is_finite()) {return None;}
    // Work in a local origin to keep cancellation small for moved solids.
    let origin=triangle[0].mesh;
    let u=triangle.map(|s|s.u);
    let inv_u=u.map(|x|1.-x);
    let t=triangle.map(|s|s.t);
    let inv_t=t.map(|x|1.-x);
    let mut residual=[[[0.;3];5];5];
    let mut magnitude=0_f64;
    let mut accumulate=|grid:[[f64;5];5],point:Xyz, weight:f64| {
        let p=std::array::from_fn::<_,3,_>(|i|(point[i]-origin[i])*weight);
        magnitude=magnitude.max(p[0].hypot(p[1]).hypot(p[2]));
        for i in 0..=4 {
            for j in 0..=4-i {
                for (d,v) in p.iter().enumerate() {residual[i][j][d]+=grid[i][j]*v;}
            }
        }
    };
    for (idx, choose) in [1.,3.,3.,1.].into_iter().enumerate() {
        let mut factors=[inv_t;4];
        for f in &mut factors[..idx] {*f=t;}
        factors[3]=inv_u;
        accumulate(product(factors),span.low[idx],choose);
        factors[3]=u;
        accumulate(product(factors),span.high[idx],choose);
    }
    // Degree-elevate the affine 3D triangle by multiplying by
    // (lambda0+lambda1+lambda2)^3 before subtracting.
    for (n, v) in triangle.into_iter().enumerate() {
        let mut basis=[0.;3];
        basis[n]=1.;
        accumulate(product([basis,[1.;3],[1.;3],[1.;3]]),v.mesh,-1.);
    }
    let factorial=[1.,1.,2.,6.,24.];
    let mut upper=0_f64;
    for i in 0..=4 {
        for j in 0..=4-i {
            let [x,y,z]=residual[i][j];
            let weight=factorial[i]*factorial[j]*factorial[4-i-j]/24.;
            upper=upper.max(x.hypot(y).hypot(z)*weight);
        }
    }
    let bound=upper+256.*f64::EPSILON*magnitude.max(1.);
    bound.is_finite().then_some(bound)
}

#[derive(Clone, Copy)]
pub(super) struct KnotSpan {
    pub start: f64,
    pub end: f64,
    pub surface: Span,
}

fn clip(poly:&[Sample], knot:f64, is_lower:bool) -> Vec<Sample> {
    let inside=|p:Sample|if is_lower {p.t>=knot} else {p.t<=knot};
    let mut result=Vec::new();
    if let Some(&last)=poly.last() {
        let mut a=last;
        for &b in poly {
            if inside(a)!=inside(b) {
                let x=(knot-a.t)/(b.t-a.t);
                result.push(Sample{u:(a.u+(b.u-a.u)*x).clamp(0.,1.),t:knot,
                    mesh:std::array::from_fn(|i|a.mesh[i]+(b.mesh[i]-a.mesh[i])*x)});
            }
            if inside(b) {result.push(b);}
            a=b;
        }
    }
    result
}

/// Bound against all crossed knot spans. This clips only the certificate,
/// never cuts a real triangle or resamples its shared mesh boundary.
pub(super) fn over_knots(spans:&[KnotSpan], original:[Sample;3]) -> Option<f64> {
    if original.iter().any(|v|!v.t.is_finite() || !(0. ..=1.).contains(&v.u) ||
        v.mesh.into_iter().any(|x|!x.is_finite())) ||
        spans.is_empty() || spans.iter().any(|v|!v.start.is_finite() || !v.end.is_finite() || v.start>=v.end) ||
        spans.windows(2).any(|s|s[0].end!=s[1].start) {return None;}
    if original.iter().any(|v|v.t<spans.first().unwrap().start || v.t>spans.last().unwrap().end) {return None;}
    let mut bound=None;
    for span in spans {
        let mut poly=clip(&clip(&original,span.start,true),span.end,false);
        if poly.len()<3 {continue;}
        for node in &mut poly {node.t=((node.t-span.start)/(span.end-span.start)).clamp(0.,1.);}
        for i in 1..poly.len()-1 {
            let b=displacement(span.surface,[poly[0],poly[i],poly[i+1]])?;
            bound=Some(bound.map_or(b,|previous:f64|previous.max(b)));
        }
    }
    bound
}

/// Refine only the error certificate, not the output mesh. An inconclusive
/// coefficient bound may become tight on a smaller virtual triangle.
pub(super) fn verified_within(spans:&[KnotSpan], original:[Sample;3], tolerance:f64)->Option<f64> {
    if !tolerance.is_finite() || tolerance<=0. {return None;}
    let midpoint=|a:Sample,b:Sample|Sample {
        u:a.u+(b.u-a.u)*0.5,t:a.t+(b.t-a.t)*0.5,
        mesh:std::array::from_fn(|i|a.mesh[i]+(b.mesh[i]-a.mesh[i])*0.5),
    };
    let mut stack=vec![(original,0)];
    let mut upper=0_f64;
    let mut visits=0;
    while let Some((tri,depth))=stack.pop() {
        visits+=1;
        if visits>512 {return None;}
        let b=over_knots(spans,tri)?;
        if b<=tolerance {
            upper=upper.max(b);
            continue;
        }
        if depth>=7 {return None;}
        let [a,b,c]=tri;
        let (p,q,r)=(midpoint(a,b),midpoint(b,c),midpoint(c,a));
        stack.extend([([a,p,r],depth+1),([p,b,q],depth+1),([r,q,c],depth+1),([p,q,r],depth+1)]);
    }
    Some(upper)
}

/// Check the actual emitted values, converted back to f64 for the
/// certificate. This entry point requires unplaced, millimetre output.
pub(super) fn verify_packed_mm(
    spans:&[KnotSpan], original:[Sample;3], emitted:[[f32;3];3], tolerance:f64,
)->Option<f64> {
    let tri=std::array::from_fn(|i|Sample{mesh:emitted[i].map(f64::from),..original[i]});
    verified_within(spans,tri,tolerance)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn triangle()->[Sample;3] {
        [Sample{u:0.,t:0.,mesh:[0.,0.,0.]},Sample{u:1.,t:0.,mesh:[1.,0.,0.]},
         Sample{u:0.,t:1.,mesh:[0.,1.,0.]}]
    }
    #[test]
    fn packed_coordinates_can_fail_after_a_valid_f64_result() {
        let fixed=1000.0000151;
        let span=KnotSpan{start:0.,end:1.,surface:Span{
            low:std::array::from_fn(|i|[fixed,0.,i as f64/3.]),
            high:std::array::from_fn(|i|[fixed,1.,i as f64/3.]),
        }};
        let mut tri=triangle();
        for s in &mut tri {s.mesh=[1000.003997841,s.u,s.t];}
        assert!(verified_within(&[span],tri,0.004).is_some());
        assert_eq!(verify_packed_mm(&[span],tri,tri.map(|s|s.mesh.map(|x|x as f32)),0.004),None);
    }
    #[test]
    fn zero_corner_error_does_not_clear_a_curved_span() {
        // z=.35*t*(1-t)+.2*u*(t^3-t)
        let low_z=[0.,0.35/3.,0.35/3.,0.];
        let high_z=[0.,0.15/3.,-0.05/3.,0.];
        let span=Span {
            low:std::array::from_fn(|i|[0.,i as f64/3.,low_z[i]]),
            high:std::array::from_fn(|i|[1.,i as f64/3.,high_z[i]]),
        };
        let bound=displacement(span,triangle()).unwrap();
        assert!(bound>=0.0539 && bound<0.2,"{bound}");
        assert!(bound>0.004);
    }
    #[test]
    fn exact_plane_and_wrong_shared_vertex() {
        let span=Span {
            low:std::array::from_fn(|i|[0.,i as f64/3.,0.]),
            high:std::array::from_fn(|i|[1.,i as f64/3.,0.]),
        };
        let mut tri=triangle();
        assert!(displacement(span,tri).unwrap()<1e-10);
        tri[0].mesh[2]=0.004186;
        assert!(displacement(span,tri).unwrap()>=0.004186);
        tri[2].t=1.2;
        assert_eq!(displacement(span,tri),None);
    }
    #[test]
    fn checks_knot_crossings_against_the_original_triangle() {
        let polynomial=|off: f64, height: [f64;4]| Span{
            low:std::array::from_fn(|i|[0.,off+i as f64/6.,height[i]]),
            high:std::array::from_fn(|i|[1.,off+i as f64/6.,height[i]]),
        };
        let mut spans=[
            KnotSpan{start:0.,end:0.5,surface:polynomial(0.,[0.;4])},
            KnotSpan{start:0.5,end:1.,surface:polynomial(0.5,[0.;4])},
        ];
        assert!(over_knots(&spans,triangle()).unwrap()<1e-10);
        spans[1].surface=polynomial(0.5,[0.,0.03,0.02,0.]);
        assert!(over_knots(&spans,triangle()).unwrap()>0.004);
        spans[1].start=0.5001;
        assert_eq!(over_knots(&spans,triangle()),None);
    }
    #[test]
    fn subdivision_proves_a_near_limit_triangle_without_new_mesh_vertices() {
        let c=[0.,0.0152/3.,0.0152/3.,0.];
        let span=KnotSpan{start:0.,end:1.,surface:Span{
           low:std::array::from_fn(|i|[0.,i as f64/3.,c[i]]),
           high:std::array::from_fn(|i|[1.,i as f64/3.,c[i]]),
        }};
        let tri=triangle();
        assert!(over_knots(&[span],tri).unwrap()>0.004);
        assert!(verified_within(&[span],tri,0.004).unwrap()<=0.004);
        assert_eq!(verified_within(&[span],tri,0.0037),None);
    }
}
