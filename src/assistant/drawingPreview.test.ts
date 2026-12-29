import { expect, it, vi } from 'vitest';
import { runDrawingOps } from '../agent/drawing';
import { emptyDocument } from '../agent/headless';
import type { ProjectionResult } from '../kernel/protocol';
import { drawingThumbnail, proposalSources } from './drawingPreview';
import { downsample } from './image';

// Inspect the actual SVG passed to the browser's JPEG encoder.
vi.mock('./image', () => ({ downsample: vi.fn(async (url: string) => (await fetch(url)).text()) }));

it('previews a proposed assembly sheet with its views, title block and notes before applying', async () => {
  const doc = emptyDocument('Rig');
  doc.activeTab = 'rig';
  doc.tabs.push({ id:'rig', type:'assembly', name:'Assembly 1', instances:[] });
  const projection = vi.fn(async ():Promise<ProjectionResult> => ({
    type:'projection', reqId:1, bounds:[[0,0],[40,20]], edges:[{hidden:false,pts:[[0,0],[40,20]]}],
  }));
  const drawingSource = proposalSources(() => tab => tab?.id==='rig' ?
    {projection, viewRefs:vi.fn(), viewAnchor:vi.fn()} : undefined);
  const {doc:next, report} = await runDrawingOps(doc,[
    {op:'drawing', name:'Assembly drawing', sheet:'A2', template:'gost', title:'Фланец'},
    {op:'view', of:'Assembly 1', orientation:'iso', at:[320,220], scale:2},
    {op:'view', of:'Assembly 1', orientation:'front', at:[120,180], scale:1},
    {op:'note', text:'Допуск < 1 мм', at:[40,30]},
  ], {drawingSource,studio:vi.fn()});
  expect(report.ok).toBe(true);
  expect(doc.tabs).toHaveLength(2);
  const sheet = next.tabs.find(t => t.id===next.activeTab);
  if (sheet?.type!=='drawing') throw Error('Missing sheet');
  const svg = await drawingThumbnail(next,sheet,drawingSource(next));
  expect(svg).toContain('width="594mm" height="420mm"');
  expect(svg).toContain('Фланец');
  expect(svg).toContain('Допуск &lt; 1 мм');
  expect(svg).toContain('x1="280" y1="200" x2="360" y2="240"');
  expect(projection).toHaveBeenCalledTimes(2);
  const url = vi.mocked(downsample).mock.calls[0][0];
  await expect(fetch(url)).rejects.toThrow();
  const copy = structuredClone(next);
  await drawingThumbnail(copy,sheet,drawingSource(copy));
  expect(projection).toHaveBeenCalledTimes(4);
});
