import { afterEach, describe, expect, it } from 'vitest';
import { v3 } from '../core/math';
import type { Vec3 } from '../core/types';
import type { BuildResult } from '../kernel/protocol';
import { activeAssembly, activeStudio, newAssemblyTab, newDocument, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { applyDir, applyPoint, placementOf, rotationAngles } from './compose';
import { facePlacement, finishContext, inversePlacement, startContext, useContextEdit } from './context';

afterEach(() => {
  useDoc.setState({ doc: null, past: [], future: [], saving: false });
  useEditor.setState({ build: null, partToReveal: null });
});

describe('assembly context', () => {
  it('uses the actual assembly coordinates for inclined work planes and their inverse', () => {
    const n = v3.norm([2, -3, 4]);
    const p = facePlacement([10, 20, -50], n);
    const placement = placementOf({ position: p.t, rotation: rotationAngles(p.R) });
    expect(v3.dist(applyDir(placement, [0, 0, 1]), n)).toBeLessThan(1e-9);
    const point: Vec3 = [42, -5, 100];
    expect(v3.dist(applyPoint(placement, applyPoint(inversePlacement(p), point)), point)).toBeLessThan(1e-8);
  });

  function start() {
    const doc = newDocument('Test');
    const asm = newAssemblyTab();
    asm.instances.push({ id: 'box', name: 'Box', studioId: doc.activeTab, partId: 'p', position: [0, 0, 0], rotation: [0, 0, 0] });
    doc.tabs.push(asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc });
    const face = { type: 'PLANE', center: [3, 7, 15], normal: [1, 0, 0] };
    useEditor.setState({ build: { parts: [{ id: 'box', hidden: true, faces: [face] }] } as BuildResult });
    startContext('box', { kind: 'face', partId: 'box', index: 0, sig: { type: 'PLANE', center: [3, 7, 15], size: 30 } });
    return asm.id;
  }

  it('inserts the new solids once and leaves auxiliary surfaces out', () => {
    const id = start();
    const studioId = activeStudio(useDoc.getState().doc)!.id;
    useEditor.setState({ build: { parts: [{ id: 'new' }, { id: 'surface', surface: true }] } as BuildResult });
    finishContext(true);
    finishContext(true);
    const asm = activeAssembly(useDoc.getState().doc)!;
    expect(asm.id).toBe(id);
    expect(asm.instances).toHaveLength(2);
    expect(asm.instances[1]).toMatchObject({ studioId, partId: 'new', position: [3, 7, 15] });
    expect(useContextEdit.getState().session).toBeNull();
    useDoc.getState().undo();
    expect(activeAssembly(useDoc.getState().doc)!.instances).toHaveLength(1);
  });

  it('undoing creation leaves a valid assembly tab and clears the work plane', () => {
    const asm = start();
    expect(useContextEdit.getState().session?.pendingSketch).toBe(true);
    useDoc.getState().undo();
    expect(useDoc.getState().doc!.activeTab).toBe(asm);
    expect(useContextEdit.getState().session).toBeNull();
  });
});
