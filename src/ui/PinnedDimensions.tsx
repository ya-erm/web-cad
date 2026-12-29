import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { formatNumber, LENGTH_FACTOR } from '../core/expr';
import { uid } from '../core/ids';
import type { LengthUnit, PinnedDimension, SelRef, Vec3 } from '../core/types';
import { t } from '../i18n';
import type { BuildResult, MeasureResult } from '../kernel/protocol';
import { activeTab, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { measureSelection } from '../store/measureSelection';
import { getEngine } from '../viewport/engineRef';

type Measurement = Pick<MeasureResult, 'items' | 'lines' | 'points' | 'edgeAnchor' | 'resolvedRefs'>;

export function dimensionPoints(res: Measurement, item: Measurement['items'][number]): Vec3[] | undefined {
  if (item.kind !== 'length') return;
  if (item.line) return res.lines?.find(l => l.key === item.line)?.points;
  if (res.edgeAnchor) return [res.edgeAnchor];
  const axis = ['ΔX', 'ΔY', 'ΔZ'].indexOf(item.label);
  if (axis >= 0 && res.points) {
    const end: Vec3 = [...res.points[0]];
    end[axis] = res.points[1][axis];
    return [res.points[0], end];
  }
}

export function pinDimension(refs: SelRef[], label: string) {
  useDoc.getState().update(d => {
    const tab = activeTab(d);
    if (!tab || tab.type === 'drawing') return;
    const pins = tab.pinnedDimensions ??= [];
    if (pins.some(p => p.label === label && JSON.stringify(p.refs) === JSON.stringify(refs))) return;
    pins.push({ id: uid('dim'), refs, label, offset: [48, -40 - (pins.length % 5) * 28] });
  });
  useEditor.setState({ showDimensions: true });
  useEditor.getState().clearSelection();
}

function changePin(id: string, offset?: [number, number]) {
  useDoc.getState().update(d => {
    const tab = activeTab(d);
    if (!tab || tab.type === 'drawing') return;
    const pins = tab.pinnedDimensions;
    const i = pins?.findIndex(p => p.id === id) ?? -1;
    if (!pins || i < 0) return;
    if (offset) pins[i].offset = offset;
    else pins.splice(i, 1);
  });
}

export function PinnedDimensions() {
  const doc = useDoc(s => s.doc);
  const tab = activeTab(doc);
  const build = useEditor(s => s.build);
  const visible = useEditor(s => s.showDimensions && !s.sketch && !s.editing);
  if (!visible || !build || !doc || !tab || tab.type === 'drawing') return null;
  return tab.pinnedDimensions?.map((pin, index) =>
    <Dimension key={pin.id} {...{ pin, index, build }} tabId={tab.id} units={doc.units.length} />);
}

function Dimension({ pin, index, build, tabId, units }: {
  pin: PinnedDimension; index: number; build: BuildResult; tabId: string; units: LengthUnit;
}) {
  const [result, setResult] = useState<Measurement | null>();
  const [drag, setDrag] = useState<[number, number]>();
  const start = useRef<[number, number] | null>(null);
  const overlay = useRef<SVGSVGElement>(null);
  const leaders = useRef<SVGPathElement>(null);
  const span = useRef<SVGPathElement>(null);
  const first = useRef<SVGCircleElement>(null);
  const second = useRef<SVGCircleElement>(null);
  const label = useRef<HTMLDivElement>(null);
  const readOnly = useDoc(s => s.readOnly);
  useEffect(() => {
    let current = true;
    setResult(undefined);
    measureSelection(build, tabId, pin.refs).then(
      res => { if (current) setResult(res); },
      () => { if (current) setResult(null); },
    );
    return () => { current = false; };
  }, [build, tabId, pin.refs]);
  const item = result?.items.find(i => i.label === pin.label);
  const points = result && item && dimensionPoints(result, item);
  // The span is axis-aligned for ΔX/Y/Z, but both leaders must reach the original geometry.
  const anchors = pin.label.startsWith('Δ') ? result?.points : points;
  const refs = result?.resolvedRefs ?? pin.refs;
  useEffect(() => () => {
    const editor = useEditor.getState();
    if (editor.hoverList === refs) editor.setListHover(null);
  }, [refs]);
  const [dx, dy] = drag ?? pin.offset;
  useLayoutEffect(() => {
    const engine = getEngine();
    const el = label.current;
    const svg = overlay.current;
    if (!engine || !el || !svg || !points || !anchors) return;
    const place = () => {
      const w = engine.container.clientWidth, h = engine.container.clientHeight;
      const project = (point: Vec3) => {
        const v = new Vector3(...point).project(engine.cam.camera);
        return { x: (1 + v.x) * w / 2, y: (1 - v.y) * h / 2, z: v.z };
      };
      const [a, b = a] = points.map(project);
      const end = anchors === points ? b : project(anchors[1]);
      const hidden = [a, b, end].some(p => Math.abs(p.z) > 1);
      el.hidden = hidden;
      svg.style.display = hidden ? 'none' : '';
      if (hidden) return;
      const x = (a.x + b.x) / 2 + dx, y = (a.y + b.y) / 2 + dy;
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      first.current?.setAttribute('transform', `translate(${a.x} ${a.y})`);
      second.current?.setAttribute('transform', `translate(${end.x} ${end.y})`);
      const left = `${a.x + dx} ${a.y + dy}`, right = `${b.x + dx} ${b.y + dy}`;
      leaders.current?.setAttribute('d', `M${a.x} ${a.y}L${left}` +
        (points.length === 2 ? `M${end.x} ${end.y}L${right}` : ''));
      span.current?.setAttribute('d', `M${left}L${right}`);
    };
    place();
    engine.renderListeners.add(place);
    return () => { engine.renderListeners.delete(place); };
  }, [points, anchors, dx, dy]);
  if (result === undefined) return null;
  const prefix = pin.label === 'Diameter' ? '⌀' : pin.label === 'Radius' ? 'R' :
    pin.label.startsWith('Δ') ? pin.label + ' ' : '';
  return <>
    {points && <svg ref={overlay} className="dimension-lines" aria-hidden="true">
      <path ref={leaders} strokeDasharray={points.length === 2 ? '5 3' : undefined} />
      {points.length === 2 && <path ref={span} />}
      <circle ref={first} r="3.5" />
      {points.length === 2 && <circle ref={second} r="3.5" />}
    </svg>}
    <div className="pinned-dimension" ref={label} title={t(pin.label)}
      onPointerEnter={() => { if (points) useEditor.getState().setListHover(refs); }}
      onPointerLeave={() => {
        const editor = useEditor.getState();
        if (editor.hoverList === refs) editor.setListHover(null);
      }}
      style={points ? undefined : { left: 100, top: 24 + index * 28 }}
      onPointerDown={e => {
        if (readOnly || !points || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        start.current = [e.clientX - dx, e.clientY - dy];
      }}
      onPointerMove={e => {
        if (start.current) setDrag([e.clientX - start.current[0], e.clientY - start.current[1]]);
      }}
      onPointerUp={e => {
        if (start.current) changePin(pin.id, [e.clientX - start.current[0], e.clientY - start.current[1]]);
        start.current = null;
        setDrag(undefined);
      }}
      onPointerCancel={() => { start.current = null; setDrag(undefined); }}>
      {item && points ? prefix + formatNumber(item.value / LENGTH_FACTOR[units], 3) + ' ' + units : t('Missing reference')}
      {!readOnly && <button title={t('Remove dimension')} onPointerDown={e => e.stopPropagation()}
        onClick={() => changePin(pin.id)}>×</button>}
    </div>
  </>;
}
