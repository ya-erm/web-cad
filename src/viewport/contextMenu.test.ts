import { afterEach, describe, expect, it } from 'vitest';
import { Engine } from './engine';
import type { AssemblyInstance, SelRef } from '../core/types';
import { vertexSig } from '../kernel/sigs';
import { activeAssembly, activeStudio, newAssemblyTab, newDocument, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { t } from '../i18n';

function hideFromViewport(partId: string) {
  const ref: SelRef = { kind: 'vertex', partId, index: 0, sig: vertexSig([0, 0, 0]) };
  // Exercise the real viewport menu without creating a WebGL renderer.
  const engine = Object.assign(Object.create(Engine.prototype) as { onContextMenu(event: MouseEvent): void }, {
    localPos: () => ({ x: 0, y: 0 }),
    pickRef: () => ref,
    sketchEditor: { active: false },
  });
  engine.onContextMenu({ clientX: 0, clientY: 0 } as MouseEvent);
  const action = useEditor.getState().contextMenu?.items.find((item) => item.label === t('Hide'))?.action;
  expect(action).toBeTypeOf('function');
  action?.();
}

afterEach(() => {
  useDoc.setState({ doc: null, readOnly: false });
  useEditor.setState({ contextMenu: null, selection: [] });
});

describe('viewport context menu visibility', () => {
  it('hides only the picked instance when the same part is inserted twice', () => {
    const doc = newDocument('Model');
    const studio = activeStudio(doc)!;
    const asm = newAssemblyTab();
    const instance: AssemblyInstance = { id: 'a', name: 'A', studioId: studio.id, partId: 'body', position: [0, 0, 0], rotation: [0, 0, 0] };
    asm.instances = [instance, { ...instance, id: 'b' }];
    doc.tabs.push(asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc, readOnly: true });

    hideFromViewport('a');

    const updated = useDoc.getState().doc;
    expect(activeAssembly(updated)?.instances.map((part) => !!part.hidden)).toEqual([true, false]);
    expect(updated?.tabs[0]).toBe(studio);
  });

  it('hides the owning sub-assembly occurrence when picking nested geometry', () => {
    const doc = newDocument('Model');
    const asm = newAssemblyTab();
    const sub = newAssemblyTab();
    const instance: AssemblyInstance = { id: 'outer', name: 'Sub', studioId: sub.id, assemblyId: sub.id, partId: '', position: [0, 0, 0], rotation: [0, 0, 0] };
    asm.instances = [instance, { ...instance, id: 'other' }];
    doc.tabs.push(sub, asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc, readOnly: true });

    hideFromViewport('outer/inner/body');

    const updated = useDoc.getState().doc;
    expect(activeAssembly(updated)?.instances.map((part) => !!part.hidden)).toEqual([true, false]);
    expect(updated?.tabs[1]).toBe(sub);
  });

  it('keeps the existing Part Studio hide action', () => {
    const doc = newDocument('Model');
    activeStudio(doc)!.parts.body = { color: '#123456' };
    useDoc.setState({ doc, readOnly: true });

    hideFromViewport('body');

    expect(activeStudio(useDoc.getState().doc)?.parts.body).toEqual({ color: '#123456', hidden: true });
  });
});
