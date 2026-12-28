import type { CadDocument, Feature, SelRef } from '../core/types';
import { configuredFeatures } from '../core/config';
import { activeTab } from '../store/docStore';
import type { EditorState } from '../store/editorStore';
import { measureSelection } from '../store/measureSelection';
import { useFocus } from './focus';

export interface Focus {
  refs: SelRef[];
  features: string[];
  sketch: string[];
  drawing: { kind: string; id: string } | null;
}

function featureData(f: Feature, detailed: boolean) {
  const { id, name, type, suppressed } = f;
  const params = type === 'import' || type === 'derived' ? undefined
    : type === 'sketch' ? {
      entities: detailed ? f.params.entities.slice(0, 120) : f.params.entities.length,
      constraints: f.params.constraints.filter(c => detailed || c.value !== undefined).slice(0, 120),
    } : Object.fromEntries(Object.entries(f.params).filter(([,v]) => ['string','number','boolean'].includes(typeof v)));
  return { id, name, type, suppressed, params };
}

export async function contextOf(doc: CadDocument, ed: EditorState, focus: Focus) {
  const tab = activeTab(doc)!;
  const build = ed.building || tab.type === 'drawing' ? null : ed.build;
  const refs = focus.refs.map(r => r.kind === 'face'
    ? { ...r, sourceFeature: build?.parts.find(p => p.id === r.partId)?.faceFeatures?.[r.index] } : r);
  const important = new Set([...focus.features, ...refs.flatMap(r => 'sourceFeature' in r && r.sourceFeature ? [r.sourceFeature] : [])]);
  const measurements = build && focus.refs.length && focus.refs.length <= 16 && !ed.editing
    ? await measureSelection(build, tab.id, focus.refs).catch(() => undefined) : undefined;
  const common = {
    document: doc.name, workspace: doc.workspace?.name, units: doc.units, active: tab.name, type: tab.type,
    tabs: doc.tabs.map(({ id, name, type }) => ({ id, name, type })),
    selection: { ...focus, refs }, measurements, geometryUnits: 'mm',
    parts: build?.parts.slice(0, 100).map(({ id, name, bbox }) => ({ id, name, bbox })),
    draft: ed.editing && featureData(ed.editing.draft, true),
  };
  if (tab.type === 'drawing') {
    const { sheet, views, dimensions, notes, balloons, bom } = tab.drawing;
    return { ...common, sheet, views, dimensions, notes, balloons, bom };
  }
  if (tab.type === 'assembly') return { ...common, instances: tab.instances, mates: tab.mates, relations: tab.relations };
  const all = configuredFeatures(tab);
  const features = all.filter((f, i) => important.has(f.id) || i >= all.length - 120 || f.type === 'variable');
  return { ...common, rollback: tab.rollback, omitted: all.length - features.length,
    features: features.map(f => ({ ...featureData(f, important.has(f.id)), status: build?.statuses[f.id] })) };
}

export function currentFocus(ed: EditorState): Focus {
  const { features, drawing } = useFocus.getState();
  return { features, refs: ed.selection, sketch: ed.sketch?.selection ?? [], drawing };
}
