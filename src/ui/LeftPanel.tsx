// The panel at the left of a Part Studio or an assembly: two lists one above the other (Features over Parts,
// Instances over Mates). Its right edge is dragged to change its width, the line between the lists to give one of
// them more height; a double-click on either puts the usual size back. Both are remembered in this browser.

import { useEffect, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { clampSplit, clampWidth, DEFAULT_SPLIT, loadSplit, loadWidth, saveSplit, saveWidth, type SplitKind } from './panelSize';
import { useEditor } from '../store/editorStore';
import { drag, dragPanelWidth } from './panelDrag';

export function LeftPanel({ kind, top, bottom }: { kind: SplitKind; top: ReactNode; bottom: ReactNode }) {
  const loading = useEditor((s) => !s.build && s.building && !s.editing);
  const [width, setWidth] = useState(loadWidth);
  const [split, setSplit] = useState(() => loadSplit(kind));
  const [windowWidth, setWindowWidth] = useState(() => window.innerWidth);
  // a width set in a wider window leaves the graphics area room in a narrower one (and comes back when it widens)
  useEffect(() => {
    const onResize = () => setWindowWidth(window.innerWidth);
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const onSplitDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    const above = e.currentTarget.previousElementSibling as HTMLElement | null;
    const below = e.currentTarget.nextElementSibling as HTMLElement | null;
    if (e.button !== 0 || !above || !below) return;
    e.preventDefault();
    const y0 = above.getBoundingClientRect().top;
    const total = above.offsetHeight + below.offsetHeight;
    let last: number | null = null;
    drag(
      e,
      'y',
      (ev) => setSplit((last = clampSplit((ev.clientY - y0) / total, total))),
      () => last != null && saveSplit(kind, last),
    );
  };

  const share = split ?? DEFAULT_SPLIT[kind];
  const style = {
    width: width == null ? undefined : clampWidth(width, windowWidth),
    '--split-top': String(share),
    '--split-bottom': String(Math.round((1 - share) * 1000) / 1000),
  } as CSSProperties;
  return (
    <div className="left-panel" style={style} inert={loading}>
      {top}
      <div
        className="panel-splitter"
        role="separator"
        aria-orientation="horizontal"
        onPointerDown={onSplitDown}
        onDoubleClick={() => {
          saveSplit(kind, null);
          setSplit(null);
        }}
      />
      {bottom}
      <div
        className="panel-resizer"
        role="separator"
        aria-orientation="vertical"
        onPointerDown={e => dragPanelWidth(e, 'left', clampWidth, setWidth, saveWidth)}
        onDoubleClick={() => {
          saveWidth(null);
          setWidth(null);
        }}
      />
    </div>
  );
}
