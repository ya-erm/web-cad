import { afterEach, describe, expect, it } from 'vitest';
import { Engine } from './engine';
import type { AssemblyInstance, SelRef } from '../core/types';
import { vertexSig } from '../kernel/sigs';
import { activeAssembly, activeStudio, newAssemblyTab, newDocument, newPartStudio, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { useAssembly } from '../assembly/sources';
import { findInstance } from '../assembly/expand';
import { t } from '../i18n';

function viewportMenu(partId: string | null) {
  const ref: SelRef | null = partId === null ? null : { kind: 'vertex', partId, index: 0, sig: vertexSig([0, 0, 0]) };
  // Exercise the real viewport menu without creating a WebGL renderer.
  const engine = Object.assign(Object.create(Engine.prototype) as { onContextMenu(event: MouseEvent): void }, {
    localPos: () => ({ x: 0, y: 0 }),
    pickRef: () => ref,
    sketchEditor: { active: false },
  });
  engine.onContextMenu({ clientX: 0, clientY: 0 } as MouseEvent);
  return useEditor.getState().contextMenu?.items ?? [];
}

function hideFromViewport(partId: string) {
  const action = viewportMenu(partId).find((item) => item.label === t('Hide'))?.action;
  expect(action).toBeTypeOf('function');
  action?.();
}

afterEach(() => {
  useDoc.setState({ doc: null, readOnly: false });
  useEditor.setState({ contextMenu: null, exportOpen: null, partToReveal: null, selection: [] });
  useAssembly.setState({ sources: new Map() });
});

describe('viewport placement commands', () => {
  it('retains a group on right click and offers merging only for multiple selected parts', () => {
    useDoc.setState({ doc: newDocument('Parts') });
    const selection: SelRef[] = [{ kind: 'part', partId: 'a' }, { kind: 'part', partId: 'b' }];
    useEditor.setState({ selection });
    expect(viewportMenu('b').map((item) => item.label)).toEqual(expect.arrayContaining(
      ['Move and rotate', 'Copy part', 'Align faces', 'Merge parts'].map((key) => t(key)),
    ));
    expect(useEditor.getState().selection).toEqual(selection);
    expect(viewportMenu('other').some((item) => item.label === t('Merge parts'))).toBe(false);
    useDoc.setState({ readOnly: true });
    expect(viewportMenu('a').some((item) => item.label === t('Copy part'))).toBe(false);
  });
});

describe('viewport context menu export', () => {
  it('resolves a flattened instance selected for export', () => {
    const doc = newDocument('Model');
    const asm = newAssemblyTab();
    const instance: AssemblyInstance = { id: 'former-sub/leaf', name: 'Leaf', studioId: activeStudio(doc)!.id, partId: 'body', position: [0, 0, 0], rotation: [0, 0, 0] };
    asm.instances = [instance];
    doc.tabs.push(asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc, readOnly: true });

    viewportMenu(instance.id).find((item) => item.label === t('Export part model'))?.action?.();

    expect(useEditor.getState().exportOpen).toEqual({ instanceId: instance.id });
    expect(findInstance(asm, useAssembly.getState().sources, instance.id)).toBe(instance);
  });

  it('passes the picked leaf path to the part model export dialog', () => {
    const doc = newDocument('Model');
    const sub = newAssemblyTab('Sub-assembly');
    const asm = newAssemblyTab();
    sub.instances = [{ id: 'leaf', name: 'Leaf', studioId: activeStudio(doc)!.id, partId: 'body', position: [0, 0, 0], rotation: [0, 0, 0] }];
    asm.instances = [{ id: 'outer', name: 'Sub', studioId: sub.id, assemblyId: sub.id, partId: '', position: [0, 0, 0], rotation: [0, 0, 0] }];
    doc.tabs.push(sub, asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc, readOnly: true });

    const exportItem = viewportMenu('outer/leaf').find((item) => item.label === t('Export part model'));
    expect(exportItem?.action).toBeTypeOf('function');
    exportItem?.action?.();

    expect(useEditor.getState().exportOpen).toEqual({ instanceId: 'outer/leaf' });
  });

  it('opens the Part Studio export for the part under the cursor', () => {
    useDoc.setState({ doc: newDocument('Model'), readOnly: true });
    useEditor.setState({ selection: [{ kind: 'part', partId: 'other' }] });

    const items = viewportMenu('body');
    const exportItem = items.find((item) => item.label === t('Export part'));
    expect(exportItem?.action).toBeTypeOf('function');
    exportItem?.action?.();

    expect(useEditor.getState().exportOpen).toEqual({ partIds: ['body'] });
    expect(items.some((item) => item.label === t('Export part model'))).toBe(false);
  });

  it('does not offer part export when right-clicking empty space', () => {
    useDoc.setState({ doc: newDocument('Model'), readOnly: true });

    expect(viewportMenu(null).some((item) => item.label === t('Export part'))).toBe(false);
  });
});

describe('viewport context menu editing', () => {
  it('opens the source Part Studio and targets the picked part inside a sub-assembly', () => {
    const doc = newDocument('Model');
    const studio = newPartStudio('Source');
    studio.configChoice = { size: 'default' };
    const sub = newAssemblyTab('Sub-assembly');
    const asm = newAssemblyTab();
    sub.instances = [{ id: 'leaf', name: 'Leaf', studioId: studio.id, partId: 'body', position: [0, 0, 0], rotation: [0, 0, 0], configuration: { size: 'large' } }];
    asm.instances = [{ id: 'outer', name: 'Sub', studioId: sub.id, assemblyId: sub.id, partId: '', position: [0, 0, 0], rotation: [0, 0, 0] }];
    doc.tabs.push(studio, sub, asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc, readOnly: true });
    useAssembly.setState({ sources: new Map([[sub.id, { assembly: sub, parts: new Map(), mates: [] }]]) });

    const edit = viewportMenu('outer/leaf').find((item) => item.label === t('Edit part'));
    expect(edit?.action).toBeTypeOf('function');
    edit?.action?.();

    expect(activeStudio(useDoc.getState().doc)).toBe(studio);
    expect(useEditor.getState().partToReveal).toEqual({ docId: doc.id, studioId: studio.id, partId: 'body' });
  });

  it('disables the action if the source Part Studio is missing', () => {
    const doc = newDocument('Model');
    const asm = newAssemblyTab();
    asm.instances = [{ id: 'leaf', name: 'Leaf', studioId: 'missing', partId: 'body', position: [0, 0, 0], rotation: [0, 0, 0] }];
    doc.tabs.push(asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc });

    const edit = viewportMenu('leaf').find((item) => item.label === t('Edit part'));
    expect(edit?.disabled).toBe(true);
    expect(edit?.action).toBeUndefined();
  });
});

describe('viewport context menu visibility', () => {
  it('hides only the picked instance when the same part is inserted twice', () => {
    const doc = newDocument('Model');
    const studio = activeStudio(doc)!;
    const asm = newAssemblyTab();
    const instance: AssemblyInstance = { id: 'former-sub/leaf', name: 'A', studioId: studio.id, partId: 'body', position: [0, 0, 0], rotation: [0, 0, 0] };
    asm.instances = [instance, { ...instance, id: 'b' }];
    doc.tabs.push(asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc, readOnly: true });

    hideFromViewport(instance.id);

    const updated = useDoc.getState().doc;
    expect(activeAssembly(updated)?.instances.map((part) => !!part.hidden)).toEqual([true, false]);
    expect(updated?.tabs[0]).toBe(studio);
  });

  it('hides the owning sub-assembly occurrence when picking nested geometry', () => {
    const doc = newDocument('Model');
    const asm = newAssemblyTab();
    const sub = newAssemblyTab();
    const instance: AssemblyInstance = { id: 'group/outer', name: 'Sub', studioId: sub.id, assemblyId: sub.id, partId: '', position: [0, 0, 0], rotation: [0, 0, 0] };
    asm.instances = [instance, { ...instance, id: 'other' }];
    doc.tabs.push(sub, asm);
    doc.activeTab = asm.id;
    useDoc.setState({ doc, readOnly: true });

    hideFromViewport('group/outer/inner/body');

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
