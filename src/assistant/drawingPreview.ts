import type { CadDocument, DrawingTab } from '../core/types';
import { drawSheet, type DrawingSource, type SourceOf } from '../drawing/drawingModel';
import { writeSVG } from '../export/svg';
import { downsample } from './image';

// The agent already projects the views for its report. Keep those results only
// for this proposal and this exact document revision, including configurations.
export function proposalSources(sourceOf: (doc: CadDocument) => SourceOf) {
  const sources = new WeakMap<CadDocument, SourceOf>();
  return (doc: CadDocument): SourceOf => {
    const known = sources.get(doc);
    if (known) return known;
    const projections = new Map<string, ReturnType<DrawingSource['projection']>>();
    const source = sourceOf(doc);
    const cached: SourceOf = (tab, configuration) => {
      const src = source(tab,configuration);
      if (!src) return;
      return { ...src, projection(req) {
        const key = JSON.stringify([tab?.id, configuration, req]);
        const hit = projections.get(key);
        if (hit) return hit;
        const result = src.projection(req);
        projections.set(key,result);
        return result;
      } };
    };
    sources.set(doc,cached);
    return cached;
  };
}

export async function drawingThumbnail(doc: CadDocument, tab: DrawingTab, source: SourceOf) {
  const { width, height, prims } = await drawSheet(doc,tab,source);
  // Keep fine lines visible even on an A0 sheet reduced to the width of the chat.
  const svg = writeSVG(prims,{width,height,background:'#fff',strokeScale:Math.max(1,Math.max(width,height)/400)});
  const url = URL.createObjectURL(new Blob([svg],{type:'image/svg+xml'}));
  try {
    return await downsample(url,[1440,1200,960,720,480,320,240]);
  } finally {
    URL.revokeObjectURL(url);
  }
}
