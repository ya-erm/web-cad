import { browserHost, webcadApi } from '../agent/browser';
import { runDocumentOps } from '../agent/document';
import { configuredOf } from '../core/config';
import { collectVariables, makeEvalContext, sketchDims } from '../core/features';
import type { CadDocument, SelRef } from '../core/types';
import type { BuildResult } from '../kernel/protocol';
import { solveSketch } from '../sketch/solver';
import { activeStudio, activeTab, newDocument, useDoc } from '../store/docStore';
import { useEditor, type Editing } from '../store/editorStore';
import { changeDimensions, instructions, validateOps } from './operations';
import { livePlan, needsLiveEditor } from './api';
import { pipePlan } from './pipes';
import { LENGTH_FACTOR } from '../core/expr';
import { tr } from './locale';
import { thumbnail } from './preview';

export interface Proposal {
  summary: string[];
  image?: string;
  review?: boolean;
  navigates?: boolean;
  ops?: unknown[];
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
    return { ...plan, apply(signal) {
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
      ? [draft.name + ' · ' + draft.params.constraints[i].value + ' → ' + c.value] : []);
    if (!summary.length) throw Error('unchanged');
    return { summary, apply() {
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
  const output: { build?: BuildResult } = {};
  const { doc: next, report } = await runDocumentOps(base, ops, {
    ...browserHost,
    kernel(d, studio) {
      const engine = browserHost.kernel(d, studio);
      return { ...engine, async build(features) {
        const result = await engine.build(features);
        output.build = result;
        return result;
      } };
    },
  });
  verify(doc, editing);
  const failed = report.model?.features.find(f => f.status === 'error');
  if (report.error || !report.ok || failed || report.assembly?.mates.some(m => !m.ok))
    throw Error(report.error || failed?.message || report.failed[0]?.error || 'conflict');
  const summary = [...report.added.map(n => '+ ' + n), ...report.changed.map(n => 'Δ ' + n), ...report.removed.map(n => '− ' + n)];
  if (create) summary.unshift(tr('Новый документ «','New document “') + base.name + tr('»','”'));
  if (next.activeTab !== base.activeTab) summary.push('→ ' + activeTab(next)?.name);
  for (const p of report.model?.parts.slice(0, 6) ?? []) summary.push(p.name + ' · ' + p.size.join(' × ') + ' ' + base.units.length);
  let image;
  if (output.build) {
    try { image = thumbnail(output.build.parts); } catch { /* WebGL can be unavailable for a second context. */ }
  }
  return { summary, image, ops: pipe?.ops, review: create || !!report.removed.length || ops.some(s => s.op.startsWith('delete')), async apply() {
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
