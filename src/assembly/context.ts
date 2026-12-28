import { create } from 'zustand';
import { uid } from '../core/ids';
import { frameFromNormal, v3 } from '../core/math';
import type { AssemblyInstance, CadDocument, SelRef, Vec3 } from '../core/types';
import type { PartMesh } from '../kernel/protocol';
import { activeAssembly, activeStudio, newPartStudio, studioById, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { applyDir, instanceName, placeMesh, placementOf, rotationAngles, type Placement } from './compose';
import { findInstance } from './expand';
import { useAssembly } from './sources';

export interface AssemblyContext {
  docId: string;
  assemblyId: string;
  studioId: string;
  create: boolean;
  pendingSketch: boolean;
  placement: Placement;
  surrounding: PartMesh[];
  /** Parts already represented by other instances must not also appear at their source positions. */
  represented: Set<string>;
  visible: boolean;
}

export const useContextEdit = create<{ session: AssemblyContext | null }>(() => ({ session: null }));

export function activeContext(doc: CadDocument | null, session: AssemblyContext | null) {
  return doc && session && doc.id === session.docId && doc.activeTab === session.studioId &&
    doc.tabs.some((tab) => tab.id === session.assemblyId) ? session : null;
}

/** Geometry is a temporary snapshot in studio coordinates, never part of the document or its exports. */
export function inversePlacement({ R, t }: Placement): Placement {
  const inv: Placement = { R: [R[0], R[3], R[6], R[1], R[4], R[7], R[2], R[5], R[8]], t: [0, 0, 0] };
  inv.t = v3.neg(applyDir(inv, t));
  return inv;
}

export function facePlacement(center: Vec3, normal: Vec3): Placement {
  const { xDir, yDir, normal: z } = frameFromNormal(center, normal);
  return { R: [0, 1, 2].flatMap((i) => [xDir[i], yDir[i], z[i]]), t: center };
}

export function startContext(id: string, face?: SelRef) {
  const { doc, update, readOnly } = useDoc.getState();
  const { build, editing, building } = useEditor.getState();
  const asm = activeAssembly(doc);
  if (!doc || !asm || !build || editing || building || readOnly) return;
  const inst = findInstance(asm, useAssembly.getState().sources, id);
  if (!inst || inst.assemblyId) return;
  if (!face && Object.keys(inst.configuration ?? {}).length) return;
  const info = face?.kind === 'face' && face.partId === id ? build.parts.find((p) => p.id === id)?.faces[face.index] : null;
  if (face && (info?.type !== 'PLANE' || !info.normal)) return;
  const placement = info?.normal ? facePlacement(info.center, info.normal) : placementOf(inst);
  const inverse = inversePlacement(placement);
  const studio = face ? newPartStudio(`Part Studio ${doc.tabs.filter((t) => t.type === 'partStudio').length + 1}`) : studioById(doc, inst.studioId);
  if (!studio) return;
  const surrounding = build.parts.filter((p) => !p.hidden && (face || p.id !== id))
    .map((p) => placeMesh(p, inverse, 'context:' + p.id, p.name));
  const represented = new Set(build.instances?.flatMap((i) =>
    i.studioKey === studio.id && i.partId !== inst.partId ? [i.partId] : []));
  if (!face) useEditor.setState({ partToReveal: { docId: doc.id, studioId: studio.id, partId: inst.partId } });
  update((d) => {
    if (face) d.tabs.push(studio);
    d.activeTab = studio.id;
  }, { view: !face });
  useContextEdit.setState({ session: {
    docId: doc.id, studioId: studio.id, assemblyId: asm.id, placement, surrounding, represented, visible: true,
    create: !!face, pendingSketch: !!face,
  } });
}

export function finishContext(insert: boolean) {
  const { doc, update, readOnly } = useDoc.getState();
  const session = activeContext(doc, useContextEdit.getState().session);
  const { build, editing, building } = useEditor.getState();
  if (!session || !activeStudio(doc) || editing || readOnly) return;
  const add = session.create && insert;
  const parts = build?.parts.filter((p) => !p.surface && (!p.composite || p.composite.closed)) ?? [];
  if (add && (building || !parts.length)) return;
  update((d) => {
    const asm = d.tabs.find((t) => t.id === session.assemblyId);
    if (asm?.type !== 'assembly') return;
    if (add) for (const p of parts) {
      const inst: AssemblyInstance = {
        id: uid('in'), name: instanceName(asm, p.name), studioId: session.studioId, partId: p.id,
        position: [...session.placement.t], rotation: rotationAngles(session.placement.R),
      };
      asm.instances.push(inst);
    }
    d.activeTab = asm.id;
  }, { view: !add });
}

// Switching tabs manually, closing a document or undoing the new studio also ends the session.
useDoc.subscribe(({ doc }) => {
  const { session } = useContextEdit.getState();
  if (session && !activeContext(doc, session)) useContextEdit.setState({ session: null });
});
