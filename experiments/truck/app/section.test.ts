import { expect, test } from 'vitest';
import createManifold from 'manifold-3d';
import { toTriangleSoup } from './meshOps';
import { sectionLoops, sectionContours, contourDifference, assemblySectionCheck } from './section';

test('a small through-hole changes the contour count even if the volume changes by less than 2%', async () => {
  const m = await createManifold(); m.setup();
  const box = m.Manifold.cube([40,30,12]);
  const blank = m.Manifold.cylinder(16,1,1,64);
  const tool = blank.translate([20,15,-2]);
  const plate = m.Manifold.difference(box,tool);
  try {
    expect((box.volume() - plate.volume())/box.volume()).toBeLessThan(0.02);
    expect(sectionLoops({ positions: toTriangleSoup(box) },2,5.97)).toBe(1);
    expect(sectionLoops({ positions: toTriangleSoup(plate) },2,5.97)).toBe(2);
    expect(sectionLoops({ positions: toTriangleSoup(plate) },2,0)).toBeUndefined();
  } finally { [plate,tool,blank,box].forEach(x=>x.delete()); }
});

test('the same through-hole shifted sideways fails contour alignment', async () => {
  const m = await createManifold(); m.setup();
  const box = m.Manifold.cube([40,40,5]);
  const square = m.Manifold.cube([2,2,7]);
  const first = square.translate([4,4,-1]), second = square.translate([6,4,-1]);
  const a = m.Manifold.difference(box,first), b = m.Manifold.difference(box,second);
  try {
    expect(a.volume()).toBeCloseTo(b.volume(),9);
    const x = sectionContours({positions:toTriangleSoup(a)},2,2.435)!;
    const y = sectionContours({positions:toTriangleSoup(b)},2,2.435)!;
    expect(x.length).toBe(2);
    expect(y.length).toBe(2);
    expect(contourDifference(x,[...x].reverse(),0.05)).toBe(false);
    expect(contourDifference(x,y,0.05)).toBe(true);
  } finally { [a,b,first,second,square,box].forEach(x=>x.delete()); }
});

test('world-space assembly check rejects a rotated offset hole with unchanged bounds and volume',async()=>{
  const m=await createManifold(); m.setup();
  const raw=m.Manifold.cube([40,30,12]);
  const stock=raw.translate([-20,-15,0]);
  const blank=m.Manifold.cylinder(16,1,1,64);
  const bit=blank.translate([10,6,-2]);
  const plate=m.Manifold.difference(stock,bit);
  const wrong=plate.rotate([0,0,180]);
  try {
    for(const key of ["min","max"] as const)wrong.boundingBox()[key].forEach((v,i)=>expect(v).toBeCloseTo(plate.boundingBox()[key][i],8));
    expect(wrong.volume()).toBeCloseTo(plate.volume(),8);
    const a={positions:toTriangleSoup(plate)}, b={positions:toTriangleSoup(wrong)};
    const min=[-20,-15,0],max=[20,15,12];
    expect(assemblySectionCheck(a,a,min,max,0.05)).toBe('match');
    expect(assemblySectionCheck(a,b,min,max,0.05)).toBe('different');
    expect(assemblySectionCheck(a,{positions:new Float32Array()},min,max,0.05)).toBe('unverified');
  } finally { [wrong,plate,bit,blank,stock,raw].forEach(x=>x.delete()); }
});
