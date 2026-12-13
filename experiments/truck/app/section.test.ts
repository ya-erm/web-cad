import { expect, test } from 'vitest';
import createManifold from 'manifold-3d';
import { toTriangleSoup } from './meshOps';
import { sectionLoops, sectionContours, contourDifference } from './section';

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
