import { expect, test } from 'vitest';
import createManifold from 'manifold-3d';
import { toTriangleSoup } from './meshOps';
import { sectionLoops } from './section';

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
