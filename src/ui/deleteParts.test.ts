import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { BuildResult } from '../kernel/protocol';
import { vertexSig } from '../kernel/sigs';
import { activeStudio, newDocument, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { deleteParts, deleteSelectedParts } from './deleteParts';

const studio = () => activeStudio(useDoc.getState().doc)!;
const part = (partId: string) => ({ kind: 'part' as const, partId });
const vertex = { kind: 'vertex' as const, partId: 'a', index: 0, sig: vertexSig([0, 0, 0]) };

describe('Part Studio deletion', () => {
  beforeEach(() => {
    useDoc.setState({ doc: newDocument('Model'), past: [], future: [], readOnly: false });
    useEditor.setState({ build: { parts: [{ id: 'a' }, { id: 'b' }] } as BuildResult, selection: [] });
  });
  afterEach(() => {
    useDoc.setState({ doc: null, past: [], future: [], readOnly: false, saving: false });
    useEditor.setState({ build: null, selection: [] });
  });

  it('inserts one feature at rollback and restores the previous history in one undo', () => {
    studio().features.push({ id: 'later', name: 'Delete part 1', type: 'deletePart', params: { parts: [part('b')] } });
    studio().rollback = 0;
    useEditor.setState({ selection: [part('a'), part('b')] });
    expect(deleteSelectedParts()).toBe(true);
    expect(studio().rollback).toBe(1);
    expect(studio().features[0]).toMatchObject({
      type: 'deletePart', name: 'Delete part 2', params: { parts: [part('a'), part('b')] },
    });
    expect(deleteSelectedParts()).toBe(false);
    useDoc.getState().undo();
    expect(studio().features.map((f) => f.id)).toEqual(['later']);
    expect(studio().rollback).toBe(0);
  });

  it('never promotes a subentity or a stale reference to a part', () => {
    useEditor.setState({ selection: [vertex, part('gone')] });
    expect(deleteSelectedParts()).toBe(false);
    expect(studio().features).toEqual([]);
    useEditor.getState().select(part('b'));
    deleteSelectedParts();
    expect(studio().features[0].params).toEqual({ parts: [part('b')] });
  });

  it('keeps the selection when the document is read-only', () => {
    useDoc.setState({ readOnly: true });
    useEditor.setState({ selection: [part('a')] });
    deleteSelectedParts();
    expect(studio().features).toEqual([]);
    expect(useEditor.getState().selection).toEqual([part('a')]);
  });

  it('keeps the menu option to dissolve a composite', () => {
    deleteParts(['a'], true);
    expect(studio().features[0].params).toEqual({ parts: [part('a')], dissolve: true });
  });
});
