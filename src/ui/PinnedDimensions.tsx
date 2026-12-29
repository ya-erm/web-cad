import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Vector3 } from 'three';
import { formatNumber, LENGTH_FACTOR } from '../core/expr';
import { uid } from '../core/ids';
import type { LengthUnit, PinnedDimension, SelRef, Vec2, Vec3 } from '../core/types';
import { arrowTriangle, clipOutside, linear, type DimGeom } from '../sketch/dimensions';
import { t } from '../i18n';
import type { BuildResult, MeasureResult } from '../kernel/protocol';
import { activeTab, useDoc } from '../store/docStore';
import { useEditor } from '../store/editorStore';
import { measureSelection } from '../store/measureSelection';
import { getEngine } from '../viewport/engineRef';
import { Icon } from './icons';
import { dimensionOffset } from './dimensionOffset';

type Measurement = Pick<MeasureResult, 'items' | 'lines' | 'points' | 'edgeAnchor' | 'straightEdge' | 'resolvedRefs'>;

export function dimensionPoints(res: Measurement, item: Measurement['items'][number]): Vec3[] | undefined {
  if (item.kind !== 'length') return;
  if (item.line) return res.lines?.find(l => l.key === item.line)?.points;
  if (res.straightEdge && item.label === 'Length') return res.straightEdge;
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
    pins.push({ id: uid('dim'), refs, label, offset: [48, -40 - (pins.length % 5) * 28],
      offsetPixelSize: getEngine()?.cam.pixelSize });
  });
  useEditor.setState({ showDimensions: true });
  useEditor.getState().clearSelection();
}

function changePin(id: string, change: Partial<Pick<PinnedDimension, 'offset' | 'offsetPixelSize' | 'showContour'>> | null) {
  useDoc.getState().update(d => {
    const tab = activeTab(d);
    if (!tab || tab.type === 'drawing') return;
    const pins = tab.pinnedDimensions;
    const i = pins?.findIndex(p => p.id === id) ?? -1;
    if (!pins || i < 0) return;
    if (change) Object.assign(pins[i], change);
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
  const displayedOffset = useRef(pin.offset);
  const overlay = useRef<SVGSVGElement>(null);
  const leaders = useRef<SVGPathElement>(null);
  const arrows = useRef<SVGPathElement>(null);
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
  const showContours = useEditor(s => s.showDimensionContours) && pin.showContour !== false;
  const section = useEditor(s => s.section);
  const hasPoints = !!points;
  useEffect(() => {
    if (showContours && hasPoints) return getEngine()?.showDimensionContours(build.parts, refs);
  }, [showContours, hasPoints, build, refs, section]);
  const sources = refs.flatMap(r => {
    if (r.kind !== 'face' && r.kind !== 'edge') return [];
    const part = build.parts.find(p => p.id === r.partId);
    return part ? [part.name + ' · ' + t(r.kind === 'face' ? 'Face' : 'Edge') + ' ' + (r.index + 1)] : [];
  });
  useEffect(() => () => {
    const editor = useEditor.getState();
    if (editor.hoverList === refs) editor.setListHover(null);
  }, [refs]);
  const prefix = pin.label === 'Diameter' ? '⌀' : pin.label === 'Radius' ? 'R' :
    pin.label.startsWith('Δ') ? pin.label + ' ' : '';
  const text = item && points ? prefix + formatNumber(item.value / LENGTH_FACTOR[units], 3) + ' ' + units : t('Missing reference');
  useLayoutEffect(() => {
    const engine = getEngine();
    const el = label.current;
    const svg = overlay.current;
    if (!engine || !el || !svg || !points || !anchors) return;
    const halfWidth = el.offsetWidth / 2 + 3;
    const place = (image?: CanvasRenderingContext2D) => {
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
      displayedOffset.current = drag ?? dimensionOffset(pin, engine.cam.pixelSize);
      const [dx, dy] = displayedOffset.current;
      const x = (a.x + b.x) / 2 + dx, y = (a.y + b.y) / 2 + dy;
      el.style.left = x + 'px';
      el.style.top = y + 'px';
      first.current?.setAttribute('transform', `translate(${a.x} ${a.y})`);
      second.current?.setAttribute('transform', `translate(${end.x} ${end.y})`);
      const length = Math.hypot(b.x - a.x, b.y - a.y);
      const geom: DimGeom = length > 1
        ? linear([a.x, a.y], [b.x, b.y], [(b.x - a.x) / length, (b.y - a.y) / length], [x, y], 1, [end.x, end.y])
        : { segs: [a.x, a.y, x, y], arrows: [{ tip: [a.x, a.y], dir: [a.x - x, a.y - y] }], label: [x, y] };
      if (length <= 1 && Math.hypot(end.x - a.x, end.y - a.y) > 1) {
        geom.segs.push(end.x, end.y, x, y);
        geom.arrows.push({ tip: [end.x, end.y], dir: [end.x - x, end.y - y] });
      }
      const gap: Vec2[] = [[x - halfWidth, y - 9], [x + halfWidth, y - 9], [x + halfWidth, y + 9], [x - halfWidth, y + 9]];
      let path = '';
      const s = geom.segs;
      for (let i = 0; i < s.length; i += 4) {
        for (const [p, q] of clipOutside([s[i], s[i + 1]], [s[i + 2], s[i + 3]], gap)) path += `M${p}L${q}`;
      }
      leaders.current?.setAttribute('d', path);
      const tips = geom.arrows.map(({ tip, dir }) => {
        const t = arrowTriangle(tip, dir, 11);
        return `M${t[0]} ${t[1]}L${t[3]} ${t[4]}L${t[6]} ${t[7]}Z`;
      }).join('');
      arrows.current?.setAttribute('d', tips);
      if (image) {
        image.save();
        image.fillStyle = image.strokeStyle = '#1b1f23';
        image.shadowColor = 'white';
        image.shadowBlur = 2;
        image.stroke(new Path2D(path));
        image.fill(new Path2D(tips));
        const outlined = svg.classList.contains('with-contours');
        image.strokeStyle = outlined ? '#006b92' : 'white';
        image.lineWidth = outlined ? 1.8 : 1.25;
        for (const p of points.length === 2 ? [a, end] : [a]) {
          image.beginPath();
          image.arc(p.x, p.y, outlined ? 3.5 : 2.5, 0, Math.PI * 2);
          if (!outlined) image.fill();
          image.stroke();
        }
        const style = getComputedStyle(el);
        image.font = style.fontWeight + ' ' + style.fontSize + ' ' + style.fontFamily;
        image.textAlign = 'center';
        image.textBaseline = 'middle';
        image.strokeStyle = 'rgba(255,255,255,0.85)';
        image.lineWidth = 2;
        image.strokeText(text, x, y);
        image.fillText(text, x, y);
        image.restore();
      }
    };
    place();
    engine.renderListeners.add(place);
    return () => { engine.renderListeners.delete(place); };
  }, [points, anchors, pin, drag, units, text]);
  if (result === undefined) return null;
  return <>
    {points && <svg ref={overlay} className={'dimension-lines' + (showContours && sources.length ? ' with-contours' : '')} aria-hidden="true">
      <path ref={leaders} />
      <path ref={arrows} fill="currentColor" stroke="none" />
      <circle ref={first} r="3.5" />
      {points.length === 2 && <circle ref={second} r="3.5" />}
    </svg>}
    <div className="pinned-dimension dim-label" ref={label} data-tip={sources.length ? t(pin.label) + ' · ' + sources.join(' ↔ ') : t(pin.label)}
      onPointerEnter={() => { if (points) useEditor.getState().setListHover(refs); }}
      onPointerLeave={() => {
        const editor = useEditor.getState();
        if (editor.hoverList === refs) editor.setListHover(null);
      }}
      style={points ? undefined : { left: 100, top: 24 + index * 28 }}
      onPointerDown={e => {
        if (readOnly || !points || e.button !== 0) return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const [dx, dy] = displayedOffset.current;
        start.current = [e.clientX - dx, e.clientY - dy];
      }}
      onPointerMove={e => {
        if (start.current) setDrag([e.clientX - start.current[0], e.clientY - start.current[1]]);
      }}
      onPointerUp={e => {
        if (start.current && drag) changePin(pin.id, {
          offset: [e.clientX - start.current[0], e.clientY - start.current[1]],
          offsetPixelSize: getEngine()?.cam.pixelSize,
        });
        start.current = null;
        setDrag(undefined);
      }}
      onPointerCancel={() => { start.current = null; setDrag(undefined); }}>
      {text}
      {!readOnly && <span className="dimension-actions" onPointerDown={e => e.stopPropagation()}>
        {sources.length > 0 && <button title={t(pin.showContour === false ? 'Show this contour' : 'Hide this contour')}
          aria-pressed={pin.showContour !== false}
          onClick={() => changePin(pin.id, { showContour: pin.showContour === false })}>
          <Icon name={pin.showContour === false ? 'eyeOff' : 'eye'} size={15} />
        </button>}
        <button title={t('Remove dimension')} onClick={() => changePin(pin.id, null)}>×</button>
      </span>}
    </div>
  </>;
}
