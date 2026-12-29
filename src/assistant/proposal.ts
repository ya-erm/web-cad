import { browserHost, webcadApi } from '../agent/browser';
import { runDocumentOps } from '../agent/document';
import { configuredOf, configuredFeatures } from '../core/config';
import { isAssemblyOp } from '../agent/assembly';
import { isDrawingOp } from '../agent/drawing';
import { collectVariables, makeEvalContext, sketchDims } from '../core/features';
import type { CadDocument, SelRef } from '../core/types';
import type { BuildResult } from '../kernel/protocol';
import { solveSketch } from '../sketch/solver';
import { activeStudio, activeTab, newDocument, studioById, useDoc } from '../store/docStore';
import { useEditor, type Editing } from '../store/editorStore';
import { changeDimensions, instructions, validateOps } from './operations';
import { livePlan, needsLiveEditor } from './api';
import { pipePlan } from './pipes';
import { LENGTH_FACTOR } from '../core/expr';
import { tr } from './locale';
import { thumbnail, type Highlight } from './preview';
import { drawingThumbnail, proposalSources } from './drawingPreview';
import { commandEntry, quantity, studioChanges, type Preview } from './changes';
import { tName } from '../i18n';
import { nameCopies } from './naming';

export interface Proposal {
  preview: Preview;
  highlight?: Highlight;
  review?: boolean;
  navigates?: boolean;
  apply(signal: AbortSignal): void | Promise<string | void>;
}

export function verify(doc: CadDocument, editing: Editing | null) {
  const state = useDoc.getState();
  if (state.readOnly || state.doc !== doc || useEditor.getState().editing !== editing) throw Error('stale');
}

export async function prepare(doc: CadDocument, editing: Editing | null, input: unknown[], refs: SelRef[]): Promise<Proposal> {
  verify(doc, editing);
  const steps = instructions(input);
  if (needsLiveEditor(steps)) {
    const plan = livePlan(steps);
    return { ...plan, preview:{ operations:steps.map(commandEntry), parts:[], notice:plan.notice }, apply(signal) {
      verify(doc, editing);
      return plan.execute(signal);
    } };
  }
  if (editing) {
    const draft = editing.draft;
    if (draft.type !== 'sketch' || !useEditor.getState().sketch || input.some(op =>
        !op || typeof op !== 'object' || !('feature' in op) || (op.feature !== draft.id && op.feature !== draft.name)))
      throw Error('draft');
    const sk = changeDimensions(draft.params, input);
    const vars = collectVariables(configuredOf(activeStudio(doc)), editing.index, doc.units);
    const { dims, errors } = sketchDims(sk, makeEvalContext(doc, vars));
    const solved = solveSketch(sk.entities, sk.constraints, dims);
    if (errors.length || !solved.ok) throw Error('conflict');
    const summary = sk.constraints.flatMap((c, i) => c.value !== draft.params.constraints[i].value
      ? [tName(draft.name) + ' · ' + quantity(draft.params.constraints[i].value ?? '') + ' → ' + quantity(c.value ?? '')] : []);
    if (!summary.length) throw Error('unchanged');
    return { preview:{ operations:summary.map(name => ({ name, icon:'dimension', change:'changed' })), parts:[] }, apply() {
      verify(doc, editing);
      useEditor.getState().updateSketch(s => { s.entities = solved.entities; s.constraints = sk.constraints; });
    } };
  }
  const create = steps[0].op === 'create';
  const name = steps[0].name;
  if (create && (typeof name !== 'string' || !name.trim())) throw Error('Expected document name');
  const base = create ? newDocument(String(name)) : doc;
  const tab = activeTab(base)!;
  const pipe = steps.length === 1 && steps[0].op === 'connectPipe'
    ? pipePlan(useEditor.getState().build?.parts ?? [], refs, LENGTH_FACTOR[doc.units.length]) : undefined;
  const ops = pipe?.ops ?? (create && steps.length === 1 ? [] :
    validateOps(tab, create ? steps.slice(1) : steps, create ? [] : refs));
  const builds = new Map<string,BuildResult>();
  const drawingSource = proposalSources(browserHost.drawingSource);
  const properties: { studio:string; part:string }[] = [];
  const { doc: next, report } = await runDocumentOps(base, ops, {
    ...browserHost,
    drawingSource,
    kernel(d, studio) {
      const engine = browserHost.kernel(d, studio);
      return { ...engine, onPartProperties(part) { properties.push({ studio:studio.id,part }); }, async build(features) {
        const result = await engine.build(features);
        builds.set(studio.id, result);
        return result;
      } };
    },
  });
  verify(doc, editing);
  const failed = report.model?.features.find(f => f.status === 'error');
  if (report.error || !report.ok || failed || report.assembly?.mates.some(m => !m.ok))
    throw Error(report.error || failed?.message || report.failed[0]?.error || 'conflict');
  const preview: Preview = { operations:[], parts:[] };
  let highlight: Highlight | undefined;
  let pictured: string | undefined;
  if (create) preview.notice = tr('Новый документ «','New document “') + base.name + tr('»','”');
  const sheet = report.drawing && next.tabs.find(t => t.type==='drawing' && t.name===report.drawing?.name);
  if (sheet?.type==='drawing') {
    preview.drawing = true;
    try {
      preview.image = await drawingThumbnail(next,sheet,drawingSource(next));
    } catch {
      // A failed rasterization should not prevent reviewing the commands.
      preview.notice = [preview.notice, tr('Не удалось показать лист чертежа.', 'Could not display the drawing sheet.')].filter(Boolean).join(' ');
    }
  }
  for (const [id,build] of builds) {
    const studio = studioById(next,id);
    if (!studio) continue;
    const before = studioById(base,id);
    const current = !create && id === doc.activeTab && useEditor.getState().build;
    const original = current || (before?.features.length
      ? await browserHost.kernel(base,before).build(configuredFeatures(before).slice(0,before.rollback ?? undefined)) : undefined);
    nameCopies(before ?? undefined,studio,build.parts,base.units.length);
    const changes = studioChanges(before ?? undefined,studio,original,build,base.units.length);
    preview.operations.push(...changes.operations);
    preview.parts.push(...changes.parts);
    if (!preview.drawing && (id === next.activeTab || (!builds.has(next.activeTab) && !preview.image))) {
      try {
        const result = thumbnail(changes);
        if (result) {
          pictured = id;
          preview.image = result.image;
          highlight = result.highlight;
        }
      } catch { /* WebGL can be unavailable for a second context. */ }
    }
  }
  const deleted = report.removedTabs?.values();
  for (const step of steps) {
    if (step.op === 'deleteTab') {
      preview.operations.push(commandEntry({ ...step,...deleted?.next().value }));
      continue;
    }
    if (step.op === 'create' || step.op === 'studio' || isAssemblyOp(step) || isDrawingOp(step) ||
        ['configure','configuration','hide','part'].includes(step.op)) {
      const entry = commandEntry(step);
      preview.operations.push(entry);
      const target = step.op === 'part' && properties.shift();
      if (target && target.studio === pictured) highlight?.targets.set(entry,[target.part]);
    }
  }
  verify(doc,editing);
  return { preview, highlight, review: create || !!report.removed.length || ops.some(s => s.op.startsWith('delete')), async apply() {
    verify(doc, editing);
    if (create) {
      const id = await useDoc.getState().importDocument(next);
      if (useDoc.getState().doc === doc) await webcadApi.open(id);
      return;
    }
    useDoc.getState().update(d => { d.tabs = next.tabs; d.activeTab = next.activeTab; });
    useEditor.getState().clearSelection();
  } };
}
