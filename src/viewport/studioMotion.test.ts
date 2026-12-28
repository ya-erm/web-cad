import { afterEach, describe, expect, it } from 'vitest';
import { Group, LineSegments, Mesh, OrthographicCamera, Vector3 } from 'three';
import { Engine } from './engine';
import type { BuildResult, PartMesh } from '../kernel/protocol';
import { activeStudio, newDocument, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { startMotion } from '../ui/partPlacement';
import { applyStudioStep, setStudioPivot, SnapGrid, studioMotion } from './studioMotion';

afterEach(() => {
  useDoc.setState({ doc: null, past: [], future: [], saving: false });
  useEditor.setState({ build: null, selection: [], editing: null, activeField: null });
});

describe('Part Studio manipulator', () => {
  function start() {
    useDoc.setState({ doc: newDocument('Test') });
    useEditor.setState({ build: { parts: [{ id: 'a', bbox: [[0, 0, 0], [20, 40, 10]] }] } as BuildResult });
    startMotion('free', ['a']);
    return studioMotion()!;
  }

  it('shows the complete moving part, retains its materials, and restores the original on cancel', () => {
    const initial = start();
    const group = new Group();
    const solid = new Mesh();
    const edges = new LineSegments();
    group.add(solid, edges);
    const engine = Object.assign(Object.create(Engine.prototype) as { syncMotion(): void }, {
      parts: new Map([['a', { group }]]), moving: new Group(), pickParts: new Group(), snapMarker: new Group(),
    });
    for (const copy of [false, true, false]) {
      useEditor.getState().updateDraft((draft) => {
        if (draft.type === 'transform') draft.params.copy = copy;
      });
      applyStudioStep(initial, [5, 0, 0], 0, [1, 0, 0]);
      engine.syncMotion();
      expect(group.visible).toBe(copy);
      const shown: (Mesh | LineSegments)[] = [];
      engine.moving.traverseVisible((o) => { if (o instanceof Mesh || o instanceof LineSegments) shown.push(o); });
      expect(shown).toHaveLength(2);
      expect(shown[0].material).toBe(solid.material);
      expect(shown[1].geometry).toBe(edges.geometry);
      expect(shown[0].getWorldPosition(new Vector3()).x).toBe(5);
    }
    useEditor.getState().cancelEditing();
    engine.syncMotion();
    expect(group.visible).toBe(true);
    expect(engine.moving.children).toHaveLength(0);
  });

  it('rotates around the moved center and keeps the pose while resetting a custom pivot', () => {
    const initial = start();
    expect(initial.from.origin).toEqual([10, 20, 5]);
    applyStudioStep(initial, [2, 3, 4], 0, [0, 0, 1]);
    applyStudioStep(studioMotion()!, [0, 0, 0], Math.PI / 2, [0, 0, 1]);
    const before = studioMotion()!;
    const point = new Vector3(20, 20, 5);
    expect(point.clone().applyMatrix4(before.matrix).distanceTo(new Vector3(12, 33, 9))).toBeLessThan(1e-8);
    setStudioPivot(before, [20, 20, 5]);
    const pinned = studioMotion()!;
    expect(pinned.to.origin).toEqual([12, 33, 9]);
    setStudioPivot(pinned);
    expect(studioMotion()!.matrix.elements).toEqual(before.matrix.elements);
    useEditor.getState().commitEditing();
    expect(activeStudio(useDoc.getState().doc)!.features).toHaveLength(1);
    useDoc.getState().undo();
    expect(activeStudio(useDoc.getState().doc)!.features).toHaveLength(0);
  });

  it('keeps a Y rotation beyond 90 degrees in one field and restores it when dragging back', () => {
    const initial = start();
    applyStudioStep(initial, [0, 0, 0], Math.PI * 0.75, [0, 1, 0]);
    expect(studioMotion()!.params).toMatchObject({ rx: '0 deg', ry: '135 deg', rz: '0 deg' });
    applyStudioStep(initial, [0, 0, 0], 0, [0, 1, 0]);
    expect(studioMotion()!.params.ry).toBe('0 deg');
  });

  it('does not accumulate drag updates or persist a cancelled copy', () => {
    const initial = start();
    applyStudioStep(initial, [1, 0, 0], 0, [1, 0, 0], true);
    applyStudioStep(initial, [2, 0, 0], 0, [1, 0, 0], true);
    expect(studioMotion()!.delta).toEqual([2, 0, 0]);
    expect(studioMotion()!.params.copy).toBe(true);
    useEditor.getState().cancelEditing();
    expect(activeStudio(useDoc.getState().doc)!.features).toHaveLength(0);
  });

  it('snaps across grid cells to the front point, hole center and edge midpoint within 12 px', () => {
    const camera = new OrthographicCamera(-50, 50, 50, -50, 1, 100);
    camera.position.z = 50;
    camera.updateMatrixWorld();
    const part = { vertices: new Float32Array([0, 0, 0]), edges: [
      { closed: true, circleCenter: [-25, 0, 0] }, { center: [25, 0, 0] },
    ], faces: [{ type: 'PLANE', center: [0, 0, 5] }] } as PartMesh;
    const grid = new SnapGrid([part], camera, 100, 100);
    expect(grid.nearest(42, 50)).toEqual([0, 0, 5]);
    expect(grid.nearest(25, 50)).toEqual([-25, 0, 0]);
    expect(grid.nearest(75, 50)).toEqual([25, 0, 0]);
    expect(grid.nearest(50, 63)).toBeUndefined();
  });
});
