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

type Measurement = Pick<MeasureResult, 'items' | 'lines' | 'points' | 'edgeAnchor'>;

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
  const path = useRef<SVGPathElement>(null);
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
  const [dx, dy] = drag ?? pin.offset;
  useLayoutEffect(() => {
    const engine = getEngine();
    const el = label.current;
    const line = path.current;
    if (!engine || !el || !line || !points) return;
    const place = () => {
      const w = engine.container.clientWidth, h = engine.container.clientHeight;
      const [a, b = a] = points.map(point => {
        const v = new Vector3(...point).project(engine.cam.camera);
        return { x: (1 + v.x) * w / 2, y: (1 - v.y) * h / 2, z: v.z };
      });
      const hidden = Math.abs(a.z) > 1 || Math.abs(b.z) > 1;
      el.hidden = hidden;
      line.style.display = hidden ? 'none' : '';
      if (hidden) return;
      const x = (a.x + b.x) / 2 + dx, y = (a.y + b.y) / 2 + dy;
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      line.setAttribute('d', points.length === 1 ? `M${a.x} ${a.y}L${x} ${y}` :
        `M${a.x} ${a.y}l${dx} ${dy}L${b.x + dx} ${b.y + dy}L${b.x} ${b.y}`);
    };
    place();
    engine.renderListeners.add(place);
    return () => { engine.renderListeners.delete(place); };
  }, [points, dx, dy]);
  if (result === undefined) return null;
  const prefix = pin.label === 'Diameter' ? '⌀' : pin.label === 'Radius' ? 'R' :
    pin.label.startsWith('Δ') ? pin.label + ' ' : '';
  return <>
    {points && <svg className="dimension-lines"><path ref={path} /></svg>}
    <div className="pinned-dimension" ref={label} title={t(pin.label)}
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
