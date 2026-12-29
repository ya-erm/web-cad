import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { LengthUnit } from '../core/types';
import { useEditor } from '../store/editorStore';
import { measureSelection } from '../store/measureSelection';
import { dimensionPoints, pinDimension } from './PinnedDimensions';
import { activeAssembly, activeStudio, activeTab, useDoc } from '../store/docStore';
import type { MeasureResult } from '../kernel/protocol';
import { formatNumber, LENGTH_FACTOR } from '../core/expr';
import { download, exportAssembly, exportParts, safeName, type ExportKind } from './exporting';
import { sourceKey, sourceMesh } from '../assembly/compose';
import { findInstance } from '../assembly/expand';
import { useAssembly } from '../assembly/sources';
import { exportProjectFile } from '../store/folderStore';
import { ARCHIVE_EXT, JSON_EXT, PROJECT_MIME } from '../core/projectFile';
import { useVersions } from '../store/versions';
import { contentHash, versionOfContent, withVersionName } from '../core/versions';
import { Icon, type IconName } from './icons';
import { t } from '../i18n';
import { getEngine } from '../viewport/engineRef';
import { pngSize } from '../export/pngSize';
import { DEFAULT_DENSITY, massKg, partDensity } from '../core/materials';

export function ContextMenu() {
  const menu = useEditor((s) => s.contextMenu);
  const menuRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!menu) return;
    const close = () => useEditor.setState({ contextMenu: null });
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      close();
      menu.keyboardTrigger?.focus();
    };
    if (menu.keyboardTrigger) menuRef.current?.querySelector<HTMLElement>('[tabindex="0"]')?.focus();
    window.addEventListener('pointerdown', close);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', close);
      window.removeEventListener('keydown', onKey);
    };
  }, [menu]);
  if (!menu) return null;
  const activate = (item: (typeof menu.items)[number]) => {
    if (item.disabled) return;
    useEditor.setState({ contextMenu: null });
    menu.keyboardTrigger?.focus();
    item.action?.();
  };
  const x = Math.min(menu.x, window.innerWidth - 220);
  const y = Math.min(menu.y, window.innerHeight - 40 - menu.items.length * 30 - (menu.palette ? (menu.palette.opacity ? 120 : 90) : 0));
  return (
    <div ref={menuRef} className="context-menu" style={{ left: x, top: Math.max(4, y) }} onPointerDown={(e) => e.stopPropagation()}>
      {menu.items.map((it, i) =>
        it.separator ? (
          <div key={i} className="dropdown-sep" />
        ) : (
          <div
            key={i}
            className={'dropdown-item' + (it.disabled ? ' disabled' : '') + (it.danger ? ' danger' : '')}
            role={menu.keyboardTrigger ? 'button' : undefined}
            tabIndex={menu.keyboardTrigger && !it.disabled ? 0 : undefined}
            aria-disabled={menu.keyboardTrigger && it.disabled ? true : undefined}
            onClick={() => activate(it)}
            onKeyDown={(event) => {
              if (!menu.keyboardTrigger || (event.key !== 'Enter' && event.key !== ' ')) return;
              event.preventDefault();
              activate(it);
            }}
          >
            <span className="menu-icon">{it.icon && <Icon name={it.icon as IconName} size={16} />}</span>
            {it.label}
            {it.shortcut && <span className="menu-shortcut">{it.shortcut}</span>}
          </div>
        ),
      )}
      {menu.palette && (
        <>
          <div className="dropdown-sep" />
          <div className="dropdown-label">{t('Change color')}</div>
          <div className="palette">
            {menu.palette.colors.map((c) => (
              <button
                key={c}
                style={{ background: c }}
                title={c}
                onClick={() => {
                  useEditor.setState({ contextMenu: null });
                  menu.palette!.onPick(c);
                }}
              />
            ))}
          </div>
          <label className="palette-custom">
            <input
              type="color"
              defaultValue="#a9bfd6"
              onChange={(e) => menu.palette!.onPick(e.target.value)}
            />
            {t('Custom color…')}
          </label>
          {menu.palette.opacity && <OpacityRow {...menu.palette.opacity} />}
        </>
      )}
    </div>
  );
}

/** Opacity slider of a part's appearance (Onshape: Edit appearance → opacity), 10…100 %. */
function OpacityRow({ value, onChange }: { value: number; onChange: (v: number) => void }) {
  const [pct, setPct] = useState(Math.round(value * 100));
  return (
    <label className="palette-opacity" title={t('Opacity')}>
      <span>{t('Opacity')}</span>
      <input
        type="range"
        min={10}
        max={100}
        step={5}
        value={pct}
        onChange={(e) => {
          const v = Number(e.target.value);
          setPct(v);
          onChange(v / 100);
        }}
      />
      <span className="palette-opacity-value">{pct}%</span>
    </label>
  );
}

export function Toast() {
  const toast = useEditor((s) => s.toast);
  if (!toast) return null;
  return <div className={'toast' + (toast.kind === 'error' ? ' error' : '')}>{t(toast.text)}</div>;
}

/** A measurement as the panel shows it (a kernel's answer, the embedded viewer's measure of a mesh). */
export type Measured = Omit<MeasureResult, 'type' | 'reqId'>;

/**
 * A measurement's rows: its values in `units` (a distance row picks the segment drawn on the model — the minimum
 * until another is picked, again for each new `selection`) and the centre of mass (marked on the model while under
 * the cursor). `mass` formats a mass row (as the parts' materials have it); `top` and `bottom` — rows of their own.
 */
export function MeasureRows({ res, units, selection, mass, top, bottom, onPin }: { res: Measured; units: LengthUnit; selection: unknown; mass?: (v: number) => string; top?: ReactNode; bottom?: ReactNode; onPin?: (label: string) => void }) {
  // the distance drawn on the model (minimum by default; a click on a row picks another)
  const [shown, setShown] = useState('min');
  useEffect(() => setShown('min'), [selection]);
  useEffect(() => {
    const line = res.lines?.find((l) => l.key === shown) ?? res.lines?.[0];
    getEngine()?.setMeasureLine(line?.points ?? null);
    return () => getEngine()?.setMeasureLine(null);
  }, [res, shown]);
  // the centre of mass is marked on the model while its row is under the cursor
  const [comHover, setComHover] = useState(false);
  useEffect(() => {
    getEngine()?.setMassCenter(comHover && res.centerOfMass ? res.centerOfMass : null);
    return () => getEngine()?.setMassCenter(null);
  }, [comHover, res]);
  const f = LENGTH_FACTOR[units];
  const fmt = (v: number, kind: string) => {
    switch (kind) {
      case 'length':
        return `${formatNumber(v / f, 3)} ${units}`;
      case 'area':
        return `${formatNumber(v / f ** 2, 3)} ${units}²`;
      case 'volume':
        return `${formatNumber(v / f ** 3, 3)} ${units}³`;
      case 'mass':
        return mass ? mass(v) : massText(v / 1000);
      case 'angle':
        return `${formatNumber((v * 180) / Math.PI, 3)}°`;
      default:
        return formatNumber(v, 4);
    }
  };
  return (
    <div className="measure-panel">
      {top}
      {res.items.map((it) => (
        <div
          key={it.label}
          className={'mrow' + (it.line ? ' mline' : '') + (it.line && it.line === shown ? ' active' : '')}
          title={it.line ? t('Show on the model') : undefined}
          onClick={it.line ? () => setShown(it.line!) : undefined}
        >
          <span>{t(it.label)}</span>
          <span>{fmt(it.value, it.kind)}
            {onPin && dimensionPoints(res, it) && <button className="pin-dimension" title={t('Pin dimension')}
              onClick={e => { e.stopPropagation(); onPin(it.label); }}>+</button>}
          </span>
        </div>
      ))}
      {bottom}
      {res.centerOfMass && (
        <div className="mrow mpoint" onMouseEnter={() => setComHover(true)} onMouseLeave={() => setComHover(false)}>
          <span>{t('Center of mass')}</span>
          <span>{res.centerOfMass.map((v) => formatNumber(v / f, 2)).join(', ')}</span>
        </div>
      )}
    </div>
  );
}

export function MeasurePanel() {
  const readOnly = useDoc(s => s.readOnly);
  const selection = useEditor((s) => s.selection);
  const editing = useEditor((s) => s.editing);
  const build = useEditor((s) => s.build);
  const doc = useDoc((s) => s.doc);
  const studio = activeStudio(doc);
  const tabId = activeTab(doc)?.id;
  const [res, setRes] = useState<MeasureResult | null>(null);
  useEffect(() => {
    setRes(null);
    if (!tabId || !build || editing || !selection.length || selection.length > 200) return;
    // Selecting a whole instance in the assembly opens its placement properties.
    if (build.instances && selection.some((r) => r.kind === 'part')) return;
    let cancelled = false;
    measureSelection(build, tabId, selection)
      .then((r) => !cancelled && setRes(r))
      .catch(() => !cancelled && setRes(null));
    return () => {
      cancelled = true;
    };
  }, [selection, editing, build, tabId]);
  if (!res || !res.items.length || !doc) return null;
  // the kernel gives the mass in g of cm³ (density 1): the part's own density, steel without a material
  const partId = selection[0]?.kind === 'part' ? selection[0].partId : null;
  const mass = (v: number) => massText((v * partDensity(partId ? studio?.parts[partId] : undefined)) / 1000);
  // one part: its material (a click changes it); several: their total mass by their materials
  const onePart = selection.length === 1 && selection[0].kind === 'part' && res.items.some((i) => i.kind === 'mass') ? selection[0].partId : null;
  const meta = onePart ? studio?.parts[onePart] : undefined;
  const totalMass = res.volumes?.reduce((s, x) => s + massKg(x.volume, partDensity(studio?.parts[x.partId])), 0);
  return (
    <MeasureRows
      res={res}
      units={doc.units.length}
      selection={selection}
      mass={mass}
      onPin={readOnly ? undefined : label => pinDimension(selection, label)}
      top={
        onePart && (
          <div className="mrow mline" title={t('Change the material')} onClick={() => useEditor.setState({ materialOpen: { partIds: [onePart] } })}>
            <span>{t('Material')}</span>
            <span>{meta?.material ? `${meta.material} · ${formatNumber(partDensity(meta), 3)} g/cm³` : `${t('No material')} (${formatNumber(DEFAULT_DENSITY, 3)} g/cm³)`}</span>
          </div>
        )
      }
      bottom={
        totalMass !== undefined && (
          <div className="mrow">
            <span>{t('Total mass')}</span>
            <span>{massText(totalMass)}</span>
          </div>
        )
      }
    />
  );
}

/** A mass: grams under a kilogram, kilograms over. */
function massText(kg: number): string {
  return kg < 1 ? `${formatNumber(kg * 1000, 4)} g` : `${formatNumber(kg, 4)} kg`;
}

const RES: Record<string, [number, number]> = {
  coarse: [0.1, 0.5],
  medium: [0.02, 0.25],
  fine: [0.005, 0.1],
};

const EXPORT_PREFS = 'webcad.export';
const EXPORT_KINDS = ['step', 'stl', 'stl-ascii', 'obj', '3mf'] as const;

/** The format, resolution and units of the last export: picked again the next time. */
function exportPrefs(): { kind: ExportKind; res: string; unit: 'mm' | 'in' } {
  let p: { kind?: string; res?: string; unit?: string } = {};
  try {
    p = JSON.parse(localStorage.getItem(EXPORT_PREFS) ?? '{}') ?? {};
  } catch {
    // the defaults
  }
  return {
    kind: EXPORT_KINDS.find((k) => k === p.kind) ?? 'step',
    res: p.res && p.res in RES ? p.res : 'medium',
    unit: p.unit === 'in' ? 'in' : 'mm',
  };
}

type PngBackground = 'view' | 'white' | 'transparent';

function usePngPreview(active: boolean, background: PngBackground) {
  const build = useEditor(s => active && !s.building ? s.build : null);
  const [attempt, retry] = useState(0);
  const [input, setInput] = useState<{ axis: 'width' | 'height'; value: string } | null>(null);
  const [preview, setPreview] = useState<{ size?: ReturnType<typeof pngSize>; blob?: Blob; url?: string; failed?: boolean }>({});
  useLayoutEffect(() => {
    if (!active || !build) {
      setPreview({});
      if (!active) setInput(null);
      return;
    }
    const engine = getEngine();
    if (!engine) {
      setPreview({ failed: true });
      return;
    }
    const canvas = engine.renderer.domElement;
    const gl = engine.renderer.getContext();
    const maxSide = Math.min(gl.getParameter(gl.MAX_RENDERBUFFER_SIZE), engine.renderer.capabilities.maxTextureSize);
    let sourceWidth = 0, sourceHeight = 0;
    let generation = 0;
    let timer: number;
    let url: string | undefined;
    const update = () => {
      // A higher-resolution render temporarily resizes the buffer and restores it synchronously.
      if (canvas.width === sourceWidth && canvas.height === sourceHeight) return;
      sourceWidth = canvas.width;
      sourceHeight = canvas.height;
      const current = ++generation;
      const size = pngSize(sourceWidth, sourceHeight, input?.value ?? null, maxSide, input?.axis);
      setPreview({ size });
      window.clearTimeout(timer);
      const { width, height } = size;
      if (!width || !height) return;
      timer = window.setTimeout(async () => {
        try {
          const blob = await engine.exportPng(background, width, height);
          if (current !== generation) return;
          if (url) URL.revokeObjectURL(url);
          url = URL.createObjectURL(blob);
          setPreview({ size, blob, url });
        } catch {
          if (current === generation) setPreview({ size, failed: true });
        }
      }, input === null ? 100 : 250);
    };
    update();
    const observer = new MutationObserver(update);
    observer.observe(canvas, { attributeFilter: ['width', 'height'] });
    return () => {
      generation++;
      observer.disconnect();
      window.clearTimeout(timer);
      if (url) URL.revokeObjectURL(url);
    };
  }, [active, build, background, attempt, input]);
  return { ...preview, input, setInput, retry: () => retry(n => n + 1) };
}

export function ExportDialog() {
  const open = useEditor((s) => s.exportOpen);
  const build = useEditor((s) => s.build);
  const building = useEditor((s) => s.building);
  const sources = useAssembly((s) => s.sources);
  const doc = useDoc((s) => s.doc);
  const studio = activeStudio(doc);
  const asm = activeAssembly(doc);
  const [kind, setKind] = useState<ExportKind>(() => exportPrefs().kind);
  const [res, setRes] = useState(() => exportPrefs().res);
  const [unit, setUnit] = useState<'mm' | 'in'>(() => exportPrefs().unit);
  const [busy, setBusy] = useState(false);
  // the "WebCAD project" tab, chosen for this opening of the dialog only: it opens on the geometry
  const [projectFor, setProjectFor] = useState<object | null>(null);
  const [pngFor, setPngFor] = useState<object | null>(null);
  const [background, setBackground] = useState<PngBackground>('view');
  const png = !!open && pngFor === open && projectFor !== open && !!(studio || asm);
  const preview = usePngPreview(png, background);
  const [projectFormat, setProjectFormat] = useState<typeof ARCHIVE_EXT | typeof JSON_EXT>(ARCHIVE_EXT);
  if (!open || !doc) return null;
  const close = () => useEditor.setState({ exportOpen: null });
  const instanceId = 'instanceId' in open ? open.instanceId : undefined;
  const instance = asm && instanceId ? findInstance(asm, sources, instanceId) : undefined;
  const sourcePart = instance && !instance.assemblyId ? sourceMesh(sources, instance) : undefined;
  const partIds = 'partIds' in open ? open.partIds : [];
  const assemblyToExport = instanceId ? null : asm;
  // an assembly exports its instances (the selected ones, else the shown ones) where they stand
  const instances = assemblyToExport?.instances.filter((i) => (partIds.length ? partIds.includes(i.id) : !i.hidden)) ?? [];
  const parts = instanceId
    ? (sourcePart ? [sourcePart] : [])
    : asm ? instances : (build?.parts ?? []).filter((p) => (partIds.length ? partIds.includes(p.id) : !p.hidden));
  // the whole document for WebCAD (tabs, feature history), not geometry for other programs
  const project = !instanceId && (projectFor === open || (!studio && !asm));
  const canExport = png ? !!preview.blob && !building : project || (parts.length > 0 && (!instanceId || (!!build && !building)));
  const run = async () => {
    if (!canExport) return;
    if (png) {
      if (!preview.blob) return;
      download(preview.blob, safeName(doc.name + ' — ' + activeTab(doc)?.name) + '.png', 'image/png');
      close();
      return;
    }
    if (project) {
      setBusy(true);
      try {
        const name = `${safeName(doc.name)}${projectFormat}`;
        download(await exportProjectFile(doc, name), name, projectFormat === ARCHIVE_EXT ? PROJECT_MIME : 'application/json');
        close();
      } catch (e) {
        useEditor.getState().showToast(String((e as Error).message ?? e), 'error');
      } finally {
        setBusy(false);
      }
      return;
    }
    try {
      localStorage.setItem(EXPORT_PREFS, JSON.stringify({ kind, res, unit }));
    } catch {
      // not remembered
    }
    setBusy(true);
    try {
      const [tol, ang] = RES[res];
      // with the version the document is ("Part v3"): the one being viewed, or the workspace unchanged since it
      const { versions, viewing } = useVersions.getState();
      const version = viewing?.version.kind === 'version' ? viewing.version : versionOfContent(versions, contentHash(doc));
      const name = withVersionName(parts.length === 1 ? parts[0].name : asm ? `${doc.name} — ${asm.name}` : doc.name, version?.name);
      const opts = { tolerance: tol, angularTolerance: ang, unit, baseName: name };
      if (instance && sourcePart) await exportParts(sourceKey(instance), [instance.partId], kind, opts);
      else if (assemblyToExport) await exportAssembly(assemblyToExport, sources, instances.map((i) => i.id), kind, opts);
      else if (studio) await exportParts(studio.id, parts.map((p) => p.id), kind, opts);
      close();
    } catch (e) {
      useEditor.getState().showToast(String((e as Error).message ?? e), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="modal-backdrop" onPointerDown={close}>
      <div className="modal" onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <Icon name="export" /> &nbsp;{project ? t('Export project') : instanceId ? t('Export part model') : asm ? t('Export assembly') : t('Export parts')}
          <span className="spacer" />
          <button className="icon-btn" onClick={close}>
            <Icon name="close" size={18} />
          </button>
        </div>
        <div className="modal-body">
          {/* what goes out: geometry for other programs or the document itself for WebCAD */}
          {!instanceId && (studio || asm) && <div className="segmented export-what">
            <button className={project || png ? '' : 'on'} onClick={() => { setProjectFor(null); setPngFor(null); }}>
              <Icon name={asm ? 'assembly' : 'partItem'} size={16} /> {asm ? t('Assembly') : t('Parts')}
            </button>
            <button className={png ? 'on' : ''} onClick={() => { setProjectFor(null); setPngFor(open); }}>
              <Icon name="image" size={16} /> PNG
            </button>
            <button className={project ? 'on' : ''} onClick={() => setProjectFor(open)}>
              <Icon name="document" size={16} /> WebCAD
            </button>
          </div>}
          {png ? <>
            <div className="fd-row png-size-row">
              <label htmlFor="png-width">{t('Size')}</label>
              <div className="fd-control png-size">
                {(['width', 'height'] as const).map(axis => {
                  const input = preview.input;
                  const edited = input?.axis === axis;
                  const invalid = edited && preview.size?.[axis] === null;
                  const label = t(axis === 'width' ? 'Width' : 'Height');
                  return <div key={axis} className="png-field">
                    {axis === 'height' && <span aria-hidden="true">×</span>}
                    <input id={'png-' + axis} type="text" inputMode="numeric" autoComplete="off"
                      aria-label={label} title={label} value={edited ? input.value : preview.size?.[axis] ?? ''}
                      onFocus={e => e.target.select()} onChange={e => preview.setInput({ axis, value: e.target.value })}
                      aria-invalid={invalid} className={invalid ? 'invalid' : ''} />
                  </div>;
                })}
                <span>{t('px')}</span>
                <button className="icon-btn" disabled={preview.input === null} title={t('Restore original size')}
                  onClick={() => preview.setInput(null)}><Icon name="undo" size={16} /></button>
              </div>
            </div>
            <div className="fd-row">
              <label>{t('Background')}</label>
              <div className="fd-control">
                <div className="segmented" style={{ flex: 1 }}>
                  {(['view', 'white', 'transparent'] as const).map(bg =>
                    <button key={bg} className={background === bg ? 'on' : ''} onClick={() => setBackground(bg)}>
                      {t(bg === 'view' ? 'As shown' : bg === 'white' ? 'White' : 'Transparent')}
                    </button>)}
                </div>
              </div>
            </div>
            <div className="png-preview" style={preview.size?.height && !preview.failed ? {
              aspectRatio: `${preview.size.width} / ${preview.size.height}`,
              width: `min(100%, calc(clamp(120px, 36dvh, 260px) * ${preview.size.width / preview.size.height}))`,
            } : undefined}>
              {preview.size?.height === null ? <span role="alert">{t('Enter a whole number from 1 to')} {preview.size.maxInput} {t('px')}</span> :
                preview.url ? <img src={preview.url} alt={t('PNG preview')} className={background} /> :
                preview.failed ? <>{t('Could not create PNG')} <button className="btn" onClick={preview.retry}>{t('Try again')}</button></> :
                <span className="spinner" role="status" aria-label={t('Loading…')} />}
            </div>
          </> : project ? (
            <>
              <div className="fd-row">
                <label>{t('Format')}</label>
                <div className="fd-control">
                  <select value={projectFormat} onChange={(e) => setProjectFormat(e.target.value as typeof projectFormat)}>
                    <option value={ARCHIVE_EXT}>{t('WebCAD project (.webcad)')}</option>
                    <option value={JSON_EXT}>{t('WebCAD project (.webcad.json)')}</option>
                  </select>
                </div>
              </div>
              <div className="fd-hint">{t('The whole document — every tab with its feature history — to open again in WebCAD (Import project).')}</div>
            </>
          ) : (
            <div className="fd-row">
              <label>{t('Format')}</label>
              <div className="fd-control">
                <select value={kind} onChange={(e) => setKind(e.target.value as ExportKind)}>
                  <option value="step">STEP (.step)</option>
                  <option value="stl">STL binary (.stl)</option>
                  <option value="stl-ascii">STL ASCII (.stl)</option>
                  <option value="obj">OBJ (.obj)</option>
                  <option value="3mf">3MF (.3mf)</option>
                </select>
              </div>
            </div>
          )}
          {kind !== 'step' && !project && !png && (
            <div className="fd-row">
              <label>{t('Resolution')}</label>
              <div className="fd-control">
                <div className="segmented" style={{ flex: 1 }}>
                  {['coarse', 'medium', 'fine'].map((r) => (
                    <button key={r} className={res === r ? 'on' : ''} onClick={() => setRes(r)}>
                      {t(r[0].toUpperCase() + r.slice(1))}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          )}
          {!project && !png && (
            <>
              <div className="fd-row">
                <label>{t('Units')}</label>
                <div className="fd-control">
                  <select value={unit} onChange={(e) => setUnit(e.target.value as 'mm' | 'in')}>
                    <option value="mm">mm</option>
                    <option value="in">inch</option>
                  </select>
                </div>
              </div>
              <div style={{ color: 'var(--text-2)' }}>
                {assemblyToExport ? t('Instances') : t('Parts')}: {parts.map((p) => p.name).join(', ') || '—'}
              </div>
            </>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn" onClick={close}>
            {t('Cancel')}
          </button>
          <button className="btn primary" disabled={busy || !canExport} onClick={run}>
            {busy ? <div className="spinner" /> : <Icon name="download" size={16} />} {t('Export')}
          </button>
        </div>
      </div>
    </div>
  );
}
