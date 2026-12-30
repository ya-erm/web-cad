import { useEffect, useRef, useState } from 'react';
import { fitGraphicsMenu } from './fitGraphicsMenu';
import { Engine } from '../viewport/engine';
import { PinnedDimensions } from './PinnedDimensions';
import { getEngine, setEngine } from '../viewport/engineRef';
import { useEditor, type SectionState } from '../store/editorStore';
import { useDoc } from '../store/docStore';
import './placement.css';
import { ContextTools } from '../assembly/ContextTools';
import { formatNumber, LENGTH_FACTOR } from '../core/expr';
import type { Vec3 } from '../core/types';
import { Icon } from './icons';
import { t } from '../i18n';
import { BuildStatus } from './BuildStatus';

const SECTION_PLANES: Record<'top' | 'front' | 'right', { normal: Vec3; label: string }> = {
  top: { normal: [0, 0, 1], label: 'Top' },
  front: { normal: [0, -1, 0], label: 'Front' },
  right: { normal: [1, 0, 0], label: 'Right' },
};

/** Section plane from the current selection (planar face or plane), if any. */
function selectedSectionPlane(): { normal: Vec3; origin: Vec3 } | null {
  const e = getEngine();
  for (const r of useEditor.getState().selection) {
    const p = e?.planeOf(r);
    if (p) return p;
  }
  return null;
}

function startSection() {
  const sel = selectedSectionPlane();
  const s: SectionState = sel
    ? { source: 'face', normal: sel.normal, origin: sel.origin, offset: 0, flip: false }
    : { source: 'front', normal: SECTION_PLANES.front.normal, origin: [0, 0, 0], offset: 0, flip: false };
  useEditor.setState({ section: s });
}

/** The section view on (through the selected face or plane, else Front) or off: its button, Shift+X. */
export function toggleSection() {
  if (useEditor.getState().section) useEditor.setState({ section: null });
  else startSection();
}

/** Onshape-like section view panel: plane, offset (slider + value), side. */
function SectionPanel({ s }: { s: SectionState }) {
  const units = useDoc((d) => d.doc?.units.length ?? 'mm');
  const k = LENGTH_FACTOR[units];
  const set = (patch: Partial<SectionState>) => useEditor.setState({ section: { ...s, ...patch } });
  const [lo, hi] = getEngine()?.extentAlong(s.normal, s.origin) ?? [-50, 50];
  const [text, setText] = useState<string | null>(null);
  const hasSel = useEditor((st) => st.selection.length > 0);
  return (
    <div className="section-panel" onKeyDown={(e) => e.stopPropagation()}>
      <div className="section-head">
        <Icon name="sectionView" size={16} /> {t('Section view')}
        <span className="spacer" />
        <button className="icon-btn" style={{ width: 22, height: 22 }} title={t('Close')} onClick={() => useEditor.setState({ section: null })}>
          <Icon name="close" size={14} />
        </button>
      </div>
      <div className="segmented">
        {(['top', 'front', 'right'] as const).map((p) => (
          <button key={p} className={s.source === p ? 'on' : ''} onClick={() => set({ source: p, normal: SECTION_PLANES[p].normal, origin: [0, 0, 0], offset: 0 })}>
            {t(SECTION_PLANES[p].label)}
          </button>
        ))}
        <button
          className={s.source === 'face' ? 'on' : ''}
          disabled={!hasSel}
          data-tip={t('Select a planar face or a plane first')}
          onClick={() => {
            const p = selectedSectionPlane();
            if (p) set({ source: 'face', normal: p.normal, origin: p.origin, offset: 0 });
            else useEditor.getState().showToast('Select a planar face or a plane first', 'info');
          }}
        >
          {t('Selected')}
        </button>
      </div>
      <div className="section-row">
        <input
          type="range"
          min={Math.min(lo, s.offset)}
          max={Math.max(hi, s.offset)}
          step={(hi - lo) / 400 || 0.1}
          value={s.offset}
          onChange={(e) => set({ offset: Number(e.target.value) })}
        />
        <input
          type="text"
          className="section-offset"
          value={text ?? `${formatNumber(s.offset / k, 3)} ${units}`}
          onFocus={(e) => {
            setText(formatNumber(s.offset / k, 4));
            e.target.select();
          }}
          onChange={(e) => setText(e.target.value)}
          onBlur={() => {
            const v = parseFloat((text ?? '').replace(',', '.'));
            if (Number.isFinite(v)) set({ offset: v * k });
            setText(null);
          }}
          onKeyDown={(e) => {
            if (e.key === 'Enter') (e.target as HTMLInputElement).blur();
          }}
        />
      </div>
      <label className="fd-check">
        <input type="checkbox" checked={s.flip} onChange={(e) => set({ flip: e.target.checked })} />
        {t('Keep the other side')}
      </label>
    </div>
  );
}

export function Viewport() {
  const ref = useRef<HTMLDivElement>(null);
  const kernelReady = useEditor((s) => s.kernelReady);
  const building = useEditor((s) => s.building);
  // shown after a moment (a fast build does not blink it), counted from the build's start: not by a CSS delay,
  // which would start only with the first frame — late on opening, while the 3D view is being set up
  const [slowBuild, setSlowBuild] = useState(false);
  useEffect(() => {
    if (!building) return;
    const id = setTimeout(() => setSlowBuild(true), 150);
    return () => {
      clearTimeout(id);
      setSlowBuild(false);
    };
  }, [building]);
  const touchNavigation = useEditor((s) => s.touchNavigation);
  const sketchActive = useEditor((s) => !!s.sketch);
  const perspective = useEditor((s) => s.perspective);
  const showConnectors = useEditor((s) => s.showConnectors);
  const showOrigin = useEditor((s) => s.showOrigin);
  const showDimensions = useEditor((s) => s.showDimensions);
  const showContours = useEditor(s => s.showDimensionContours);
  const edgeOpacity = useEditor((s) => s.edgeOpacity);
  const section = useEditor((s) => s.section);
  const [menu, setMenu] = useState(false);
  useEffect(() => {
    if (!ref.current) return;
    const engine = new Engine(ref.current);
    setEngine(engine);
    if (import.meta.env.DEV) (window as unknown as { __engine: Engine }).__engine = engine;
    return () => {
      setEngine(null);
      engine.dispose();
    };
  }, []);
  const view = useEditor.getState().view;
  return (
    <>
      <div className="viewport" ref={ref} />
      <PinnedDimensions />
      <ContextTools />
      <div className="view-menu">
        <button className="icon-btn" title={`${t('Zoom to fit')} (F)`} onClick={() => view({ kind: 'fit' })}>
          <Icon name="zoomFit" size={18} />
        </button>
        <button className="icon-btn" title={`${t('View normal to')} (N)`} onClick={() => window.dispatchEvent(new KeyboardEvent('keydown', { code: 'KeyN', key: 'n' }))}>
          <Icon name="viewNormal" size={18} />
        </button>
        <button
          className={'icon-btn' + (section ? ' active' : '')}
          title={`${t('Section view')} (Shift+X)`}
          onClick={toggleSection}
        >
          <Icon name="sectionView" size={18} />
        </button>
        <div className="menu-wrap">
          <button className="icon-btn" title={t('Views')} onClick={() => setMenu(!menu)}>
            <Icon name="cube" size={18} />
          </button>
          {menu && (
            <div ref={fitGraphicsMenu} className="dropdown" onMouseLeave={() => setMenu(false)}>
              <label className="dropdown-item">
                <input type="checkbox" checked={showConnectors} onChange={() => useEditor.setState({ showConnectors: !showConnectors })} />
                {t('Show mate connectors')}
              </label>
              <label className="dropdown-item">
                <input type="checkbox" checked={showOrigin} onChange={() => useEditor.setState({ showOrigin: !showOrigin })} />
                {t('Show origin')}
              </label>
              <label className="dropdown-item">
                <input type="checkbox" checked={showDimensions} onChange={() => useEditor.setState({ showDimensions: !showDimensions })} />
                {t('Show pinned dimensions')}
              </label>
              <label className="dropdown-item">
                <input type="checkbox" checked={showContours} disabled={!showDimensions}
                  onChange={() => useEditor.setState({ showDimensionContours: !showContours })} />
                {t('Show dimension contours')}
              </label>
              <label className="edge-opacity">
                {t('Edge contrast')} <output>{Math.round(edgeOpacity * 100)}%</output>
                <input type="range" min={0} max={100} value={Math.round(edgeOpacity * 100)}
                  onChange={(e) => useEditor.setState({ edgeOpacity: e.target.valueAsNumber / 100 })} />
              </label>
              <div className="dropdown-sep" />
              {(
                [
                  ['front', 'Front', 'Shift+1'],
                  ['back', 'Back', 'Shift+2'],
                  ['left', 'Left', 'Shift+3'],
                  ['right', 'Right', 'Shift+4'],
                  ['top', 'Top', 'Shift+5'],
                  ['bottom', 'Bottom', 'Shift+6'],
                  // the axonometric views apart from the six principal ones
                  ['|', '', ''],
                  ['iso', 'Isometric', ''],
                  ['dimetric', 'Dimetric', ''],
                  ['trimetric', 'Trimetric', ''],
                ] as const
              ).map(([v, label, sc]) =>
                v === '|' ? (
                  <div key="axonometric" className="dropdown-sep" />
                ) : (
                  <div
                    key={v}
                    className="dropdown-item"
                    onClick={() => {
                      view({ kind: 'std', view: v });
                      setMenu(false);
                    }}
                  >
                    {t(label)} <span style={{ marginLeft: 'auto', color: 'var(--text-3)' }}>{sc}</span>
                  </div>
                ),
              )}
              <div className="dropdown-sep" />
              <div
                className="dropdown-item"
                onClick={() => {
                  useEditor.setState({ perspective: !perspective });
                  setMenu(false);
                }}
              >
                {perspective ? '✓ ' : ''}
                {t('Perspective')}
              </div>
              <div
                className="dropdown-item"
                onClick={() => {
                  useEditor.setState({ showPlanes: !useEditor.getState().showPlanes });
                  setMenu(false);
                }}
              >
                {t('Show planes')} <span style={{ marginLeft: 'auto', color: 'var(--text-3)' }}>P</span>
              </div>
              <div
                className="dropdown-item"
                onClick={() => {
                  useEditor.setState({ showSketches: !useEditor.getState().showSketches });
                  setMenu(false);
                }}
              >
                {t('Show sketches')} <span style={{ marginLeft: 'auto', color: 'var(--text-3)' }}>Shift+H</span>
              </div>
            </div>
          )}
        </div>
      </div>
      {touchNavigation && <div className="touch-navigation-hint">
        {t(sketchActive ? '1 finger: pan · 2 fingers: pan / zoom · Tap: draw or select' : '1 finger: rotate · 2 fingers: pan / zoom · Tap: select')}
      </div>}
      {section && <SectionPanel s={section} />}
      {(!kernelReady || (building && slowBuild)) && (
        // one overlay for both: the kernel loaded, its text changes to the build without blinking
        <div className="loading-overlay building">
          <div className="loading-card">
            <BuildStatus />
          </div>
        </div>
      )}
    </>
  );
}
