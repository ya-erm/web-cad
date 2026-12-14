//! Bridge exact nonrational STEP ruled faces to the testable mesh machinery.
use crate::ruled_certificate::{KnotSpan,Span};
use monstertruck_io::step::load::step_geometry::{ParametricSurface,Point3,Surface};

pub(super) struct Ruled<'a> {
    surface:&'a Surface,
    u:[f64;2],
    pub spans:Vec<KnotSpan>,
}
fn point(p:Point3)->[f64;3] {[p.x,p.y,p.z]}

impl<'a> Ruled<'a> {
    /// Limited to a two-rail polynomial patch. Rational, nonclamped or
    /// periodic representation may require a different certificate.
    pub fn from_surface(surface:&'a Surface)->Option<Self> {
        let Surface::BsplineSurface(s)=surface else {return None;};
        if s.degrees()!=(1,3) || s.control_points().len()!=2 || !s.is_clamped() ||
            surface.period_u().is_some() || surface.period_v().is_some() {return None;}
        let u=[s.knot_u(0),s.knot_u(s.knot_vector_u().len().checked_sub(1)?)];
        if u.iter().any(|v|!v.is_finite()) || u[0]>=u[1] {return None;}
        let n=s.knot_vector_v().len();
        let mut knots=Vec::<f64>::new();
        for i in 0..n {
            let k=s.knot_v(i);
            if !k.is_finite() || knots.last().is_some_and(|p|k<*p) {return None;}
            if i>=3 && k==s.knot_v(i-3) && k!=s.knot_v(0) && k!=s.knot_v(n-1) {return None;}
            if knots.last()!=Some(&k) {knots.push(k);}
        }
        if !(2..=64).contains(&knots.len()) {return None;}
        let rows_at=|v1:f64,v2:f64,ru:f64|->Option<[[f64;3];4]> {
            let [a,b,c,d]=[0.,1./3.,2./3.,1.].map(|t|point(surface.subs(ru,v1+(v2-v1)*t)));
            if a.into_iter().chain(b).chain(c).chain(d).any(|x|!x.is_finite()) {return None;}
            let p=std::array::from_fn(|j| {
                let r1=27.*(b[j]-a[j])-(d[j]-a[j]);
                let r2=27.*(c[j]-a[j])-8.*(d[j]-a[j]);
                a[j]+(2.*r1-r2)/18.
            });
            let q=std::array::from_fn(|j| {
                let r1=27.*(b[j]-a[j])-(d[j]-a[j]);
                let r2=27.*(c[j]-a[j])-8.*(d[j]-a[j]);
                a[j]+(2.*r2-r1)/18.
            });
            Some([a,p,q,d])
        };
        let mut spans=Vec::new();
        for w in knots.windows(2) {
            let (start,end)=(w[0],w[1]);
            spans.push(KnotSpan{start,end,surface:Span{low:rows_at(start,end,u[0])?,high:rows_at(start,end,u[1])?}});
        }
        Some(Self{surface,u,spans})
    }

    /// Full rectangular support area is bounded by the Bernstein hulls of
    /// the area derivative on each span. Any valid single trim has no more
    /// area than its full support. This detects a severely folded old preview
    /// without relying on filename, entity number, or a reference CAD mesh.
    pub fn area_upper(&self) -> Option<f64> {
        let sub=|a:[f64;3],b:[f64;3]|std::array::from_fn(|i|a[i]-b[i]);
        let mut total=0.;
        for knot in &self.spans {
            let span=knot.surface;
            let mut max=0_f64;
            for k in 0..4 {
                let [a,b,c]=sub(span.high[k],span.low[k]);
                for rail in [span.low,span.high] {
                    for j in 0..3 {
                        let [x,y,z]=sub(rail[j+1],rail[j]);
                        max=max.max(3.*(b*z-c*y).hypot(c*x-a*z).hypot(a*y-b*x));
                    }
                }
            }
            total+=max;
        }
        (total.is_finite()&&total>0.).then_some(total*(1.+512.*f64::EPSILON))
    }

    pub fn evaluate(&self,u:f64,v:f64)->Option<[f64;3]> {
        if !(0. ..=1.).contains(&u) || !(self.spans.first()?.start..=self.spans.last()?.end).contains(&v) {
            return None;
        }
        let p=point(self.surface.subs(self.u[0]+u*(self.u[1]-self.u[0]),v));
        p.into_iter().all(f64::is_finite).then_some(p)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use monstertruck_io::step::load::step_geometry::{BsplineSurface,KnotVector};
    #[test]
    fn exact_unit_plane_area_bound() {
        let poles=(0..2).map(|i|(0..4).map(|j|
            Point3::new(i as f64, j as f64/3.,0.)).collect()).collect();
        let plane=Surface::BsplineSurface(BsplineSurface::new((KnotVector::bezier_knot(1),KnotVector::bezier_knot(3)),poles));
        let b=Ruled::from_surface(&plane).unwrap().area_upper().unwrap();
        assert!((1. ..1.000000001).contains(&b));
    }
    #[test]
    fn bounded_bernstein_spans_match_the_exact_surface_evaluation() {
        let poles=(0..2).map(|i|(0..4).map(|j|
            Point3::new(i as f64, j as f64, (i*j*j) as f64*0.1)).collect()).collect();
        let source=Surface::BsplineSurface(BsplineSurface::new((KnotVector::bezier_knot(1),KnotVector::bezier_knot(3)),poles));
        let adapter=Ruled::from_surface(&source).unwrap();
        let [span]=adapter.spans.as_slice() else {panic!("expected one knot span")};
        for u in [0.,0.07,0.5,1.] {
            for v in [0.,0.16,0.43,0.95,1.] {
                let expected=adapter.evaluate(u,v).unwrap();
                let t:f64=v;
                let coefficients=[(1.-t).powi(3),3.*t*(1.-t).powi(2),3.*t*t*(1.-t),t.powi(3)];
                for k in 0..3 {
                    let actual=(0..4).map(|i|coefficients[i]*((1.-u)*span.surface.low[i][k]+u*span.surface.high[i][k])).sum::<f64>();
                    assert!((actual-expected[k]).abs()<1e-10);
                }
            }
        }
    }
}
