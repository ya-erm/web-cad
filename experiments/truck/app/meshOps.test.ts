import { expect, test } from 'vitest';
import createManifold from 'manifold-3d';
import { combine, fromTriangleSoup, toTriangleSoup } from './meshOps';

test('closed mesh, touching union, through hole, intersection and open-mesh rejection', async () => {
  const m = await createManifold();
  m.setup();
  const cube = m.Manifold.cube([10, 10, 2]);
  const shifted = cube.translate([10, 0, 0]);
  const rebuilt = fromTriangleSoup(m, toTriangleSoup(cube));
  const joined = combine(m, rebuilt, shifted, 'add');
  const bore0 = m.Manifold.cylinder(4, 1, 1, 128);
  const bore = bore0.translate([5, 5, -1]);
  const plate = combine(m, joined, bore, 'remove');
  const intersection = combine(m, joined, bore, 'intersect');
  try {
    expect(joined.volume()).toBeCloseTo(400, 5);
    expect(plate.volume()).toBeCloseTo(400 - 2 * Math.PI, 2);
    expect(intersection.volume()).toBeCloseTo(2 * Math.PI, 2);
    // Make sure a small hole was actually removed; extents and coarse volume would miss it.
    const empty = m.Manifold.intersection(plate, intersection);
    try { expect(empty.volume()).toBeCloseTo(0, 6); } finally { empty.delete(); }
    expect(() => fromTriangleSoup(m, toTriangleSoup(cube).slice(9))).toThrow('не замкнута');
  } finally { [intersection, plate, bore, bore0, joined, rebuilt, shifted, cube].forEach(x => x.delete()); }
});

test('revolves a closed contour touching the axis in a translated frame', async () => {
  const m = await createManifold();
  m.setup();
  const { revolveMesh } = await import('./meshOps');
  const shape = revolveMesh(m, { contours: [[[0,0],[2,0],[2,5],[0,5]]], radial: [0,0,1], tangent: [0,-1,0], axis: [1,0,0], origin: [10,20,30], degrees: 360 });
  try {
    expect(shape.volume()).toBeCloseTo(20 * Math.PI, 0);
    expect(shape.boundingBox().min).toEqual([10,18,28]);
    expect(shape.boundingBox().max).toEqual([15,22,32]);
  } finally { shape.delete(); }
});
