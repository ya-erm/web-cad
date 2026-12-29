// Engineering drawing model → 2D primitives (sheet millimetres, Y up, origin bottom-left).

import type { DrawingData, DrawingDimension, DrawingView, Vec2, ViewOrientation } from '../core/types';
import type { Prim2D } from '../export/prim2d';
import type { ProjectedHole, ProjectionResult } from '../kernel/protocol';
import { formatNumber } from '../core/expr';
import { derivedViewLabel } from '../core/drawingViews';
import { textWidth } from '../export/prim2d';
import { t } from '../i18n';

export const SHEETS: Record<DrawingData['sheet'], [number, number]> = {
  A4: [297, 210],
  A3: [420, 297],
  A2: [594, 420],
  A1: [841, 594],
  A0: [1189, 841],
  Letter: [279.4, 215.9],
  Tabloid: [431.8, 279.4],
};

export const STD_SCALES = [10, 5, 4, 2, 1, 1 / 2, 1 / 2.5, 1 / 4, 1 / 5, 1 / 10, 1 / 20, 1 / 25, 1 / 50, 1 / 100, 1 / 200, 1 / 500, 1 / 1000];

/** A number written on the sheet: with the decimal point, or the comma (`comma`: the drawing's choice, ГОСТ 2.307). */
export function sheetNumber(v: number, digits: number, comma = false): string {
  const s = formatNumber(v, digits);
  return comma ? s.replace('.', ',') : s;
}

export function parseViewScale(input: string): number | undefined {
  const match = /^\s*(\d+(?:[.,]\d+)?)\s*(?::\s*(\d+(?:[.,]\d+)?))?\s*$/.exec(input);
  if (!match) return;
  const scale = Number(match[1].replace(',', '.')) / Number(match[2]?.replace(',', '.') ?? 1);
  return scale > 0 && Number.isFinite(scale) && Number.isFinite(1 / scale) ? scale : undefined;
}

export function scaleLabel(s: number, comma = false): string {
  if (s >= 1) return `${sheetNumber(s, 6, comma)}:1`;
  return `1:${sheetNumber(1 / s, 6, comma)}`;
}

export function sheetSize(d: DrawingData): [number, number] {
  const [w, h] = SHEETS[d.sheet];
  return d.landscape ? [w, h] : [h, w];
}

/** Inner frame: 20 mm binding margin on the left, 5 mm elsewhere (ISO 5457 / ГОСТ 2.301). */
export function frameRect(d: DrawingData): { x0: number; y0: number; x1: number; y1: number } {
  const [w, h] = sheetSize(d);
  return { x0: 20, y0: 5, x1: w - 5, y1: h - 5 };
}

export const TITLE_W = 185;
export const TITLE_H = 55;

export function titleBlockLimits(d: DrawingData) {
  const f = frameRect(d);
  return { minWidth: 100, maxWidth: Number((f.x1 - f.x0).toFixed(4)), minHeight: 35, maxHeight: Number((f.y1 - f.y0).toFixed(4)) };
}

export function titleBlockSize(d: DrawingData): [number, number] {
  if (d.titleBlock?.template === 'gost') return [TITLE_W, TITLE_H];
  const limits = titleBlockLimits(d);
  const bounded = (n: number | undefined, fallback: number, min: number, max: number) =>
    Math.min(max, Math.max(min, typeof n === 'number' && Number.isFinite(n) ? n : fallback));
  return [
    bounded(d.titleBlock?.width, TITLE_W, limits.minWidth, limits.maxWidth),
    bounded(d.titleBlock?.height, TITLE_H, limits.minHeight, limits.maxHeight),
  ];
}

export function titleBlockRect(d: DrawingData) {
  const f = frameRect(d);
  const [w, h] = titleBlockSize(d);
  return { x0: f.x1 - w, y0: f.y0, x1: f.x1, y1: f.y0 + h };
}

// Use a conservative estimate for Unicode glyphs absent from Helvetica's metrics.
function labelWidth(text: string, height: number): number {
  return Array.from(text).reduce((w, ch) => w + ((ch.codePointAt(0) ?? 0) > 255 ? height * 0.85 : textWidth(ch, height)), 0);
}

function wrapText(text: string, width: number, height: number): string[] {
  return text.split('\n').flatMap((paragraph) => {
    const lines: string[] = [];
    let line = '';
    for (const word of paragraph.trim().split(/\s+/)) {
      const next = line ? `${line} ${word}` : word;
      if (labelWidth(next, height) <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      for (const ch of word) {
        if (line && labelWidth(line + ch, height) > width) {
          lines.push(line);
          line = '';
        }
        line += ch;
      }
    }
    return [...lines, line];
  });
}

/** Bounded text shared by the screen and every drawing export. */
function cellText(text: string, x: number, y: number, width: number, height: number, fontSize: number, maxLines = 1, labelSpace = 6, minFont = 2.5, padding = 3): Prim2D[] {
  let h = fontSize;
  const available = width - padding * 2;
  let lines = wrapText(text || '—', available, h);
  while (lines.length > maxLines && h > minFont) {
    h = Math.max(minFont, h - 0.25);
    lines = wrapText(text || '—', available, h);
  }
  if (lines.length > maxLines) {
    lines = lines.slice(0, maxLines);
    let last = lines[maxLines - 1];
    while (last && labelWidth(last + '…', h) > available) last = last.slice(0, -1);
    lines[maxLines - 1] = last + '…';
  }
  const centerY = y + (height - labelSpace) / 2;
  return lines.map((line, i) => ({
    t: 'text', p: [x + width / 2, centerY + ((lines.length - 1) / 2 - i) * h * 1.35],
    text: line, h, align: 'center', vAlign: 'middle', style: 'visible',
  }));
}

export interface ProjectionData extends ProjectionResult {
  key: string;
  /**
   * The point at the view's sheet position when it is not the middle of the bounds: a projected view showing other
   * parts than its parent is centred across its line of projection where the parent is (`alignedProjection`).
   */
  center?: Vec2;
}

/** The point of the view's projection at its sheet position: the middle of its bounds (a detail view: its circle's centre). */
export function viewCenter(v: DrawingView, p: ProjectionData | undefined): Vec2 {
  if (v.detail) return v.detail.c;
  if (p?.center) return p.center;
  if (!p?.bounds) return [0, 0];
  const [lo, hi] = p.bounds;
  return [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2];
}

/** Model (view-local) coordinates → sheet coordinates. */
export function toSheet(v: DrawingView, proj: ProjectionData | undefined, p: Vec2): Vec2 {
  const c = viewCenter(v, proj);
  return [v.x + (p[0] - c[0]) * v.scale, v.y + (p[1] - c[1]) * v.scale];
}

export function toModel(v: DrawingView, proj: ProjectionData | undefined, s: Vec2): Vec2 {
  const c = viewCenter(v, proj);
  return [(s[0] - v.x) / v.scale + c[0], (s[1] - v.y) / v.scale + c[1]];
}

export function viewRect(v: DrawingView, proj: ProjectionData | undefined): { x0: number; y0: number; x1: number; y1: number } {
  if (v.detail) {
    const r = v.detail.r * v.scale + 4;
    return { x0: v.x - r, y0: v.y - r, x1: v.x + r, y1: v.y + r };
  }
  if (!proj?.bounds) return { x0: v.x - 10, y0: v.y - 10, x1: v.x + 10, y1: v.y + 10 };
  const [lo, hi] = proj.bounds;
  const a = toSheet(v, proj, lo);
  const b = toSheet(v, proj, hi);
  const m = 4;
  return { x0: Math.min(a[0], b[0]) - m, y0: Math.min(a[1], b[1]) - m, x1: Math.max(a[0], b[0]) + m, y1: Math.max(a[1], b[1]) + m };
}

export const VIEW_NAMES: Record<ViewOrientation, string> = {
  front: 'Front',
  back: 'Back',
  top: 'Top',
  bottom: 'Bottom',
  left: 'Left',
  right: 'Right',
  iso: 'Isometric',
  dimetric: 'Dimetric',
  trimetric: 'Trimetric',
};

/**
 * A view's lines on the sheet: its edges, centre marks, hatched section faces, the cutting lines and detail circles of
 * the views made from it (`views` — all the drawing's), its label; a detail view — cut to its circle.
 */
export function viewPrims(v: DrawingView, proj: ProjectionData | undefined, views: DrawingView[] = [], comma = false): Prim2D[] {
  if (!proj) return [];
  const out: Prim2D[] = [];
  const strength = (v.partColors ?? 0) / 100;
  if (strength > 0) for (const group of proj.fills ?? []) {
    const color = group.color.replace(/[\da-f]{2}/gi, hex =>
      Math.round(255 + (parseInt(hex, 16) - 255) * strength).toString(16).padStart(2, '0'));
    const rings = group.paths.map(path => path.map(p => toSheet(v, proj, p)));
    out.push({ t: 'fill', color, pts: rings[0], subpaths: rings.slice(1) });
  }
  for (const e of proj.edges) {
    if (e.hidden && !v.showHidden) continue;
    const pts = e.pts.map((p) => toSheet(v, proj, p));
    // a cosmetic thread: thin (hidden ones — dashed as any hidden line)
    const style = e.hidden ? 'hidden' : e.thin ? 'thin' : 'visible';
    if (pts.length === 2) out.push({ t: 'line', a: pts[0], b: pts[1], style });
    else out.push({ t: 'poly', pts, style });
  }
  // centre marks for visible circles
  for (const e of proj.edges) {
    if (!e.circle || e.hidden) continue;
    const full = e.pts.length > 2 && Math.hypot(e.pts[0][0] - e.pts[e.pts.length - 1][0], e.pts[0][1] - e.pts[e.pts.length - 1][1]) < 1e-6;
    if (!full) continue;
    const c = toSheet(v, proj, e.circle.c);
    const r = e.circle.r * v.scale + 2;
    out.push({ t: 'line', a: [c[0] - r, c[1]], b: [c[0] + r, c[1]], style: 'center' });
    out.push({ t: 'line', a: [c[0], c[1] - r], b: [c[0], c[1] + r], style: 'center' });
  }
  // axes: a half section's line between the section and the view
  for (const l of proj.centerLines ?? []) out.push({ t: 'poly', pts: l.map((p) => toSheet(v, proj, p)), style: 'center' });
  // a local section's boundary: a thin freehand line (ГОСТ 2.305)
  for (const b of proj.breaks ?? []) out.push({ t: 'poly', pts: b.map((p) => toSheet(v, proj, p)), closed: true, style: 'thin' });
  // the faces a section cut: hatched at 45°, the next part the other way, then wider (ISO 128-50)
  if (proj.sections?.length) {
    const parts = [...new Set(proj.sections.map((s) => s.partId))];
    for (const s of proj.sections) {
      const i = parts.indexOf(s.partId);
      out.push(...hatchLines(s.edges.map((e) => e.map((p) => toSheet(v, proj, p))), i % 2 ? 135 : 45, HATCH + Math.floor(i / 2) * 0.75));
    }
  }
  // the views made from this one: their cutting lines and circles
  for (const ch of views) {
    if (ch.parent !== v.id || ch.id === v.id) continue;
    if (ch.section) out.push(...cuttingLinePrims(v, proj, ch.section));
    if (ch.detail) out.push(...detailCirclePrims(v, proj, ch.detail));
  }
  const res = v.detail ? clipToCircle(out, [v.x, v.y], v.detail.r * v.scale) : out;
  if (v.detail) res.push({ t: 'circle', c: [v.x, v.y], r: v.detail.r * v.scale, style: 'thin' });
  const label = viewLabel(v, proj, comma);
  if (label) res.push({ t: 'text', p: label.p, text: label.text, h: label.h, align: 'center', style: 'thin' });
  return res;
}

/** A view's label: its own text, or a section's / detail's ("А–А", "Б (4:1)"); centred above the view or where it was dragged. */
export function viewLabel(v: DrawingView, proj: ProjectionData | undefined, comma = false): { text: string; p: Vec2; h: number } | null {
  const derived = derivedViewLabel(v, scaleLabel(v.scale, comma));
  const text = v.label || derived;
  if (!text) return null;
  const r = viewRect(v, proj);
  const [dx, dy] = v.labelOffset ?? [0, 0];
  return { text, p: [(r.x0 + r.x1) / 2 + dx, r.y1 + 3 + dy], h: derived ? LETTER_H : 3.5 };
}

/** Hatch spacing on the sheet, mm. */
const HATCH = 2.5;
/** The letters of sections and details (a size above the dimensions' figures, ГОСТ 2.316). */
const LETTER_H = 5;
/** The thick strokes at the ends of a cutting line (ГОСТ 2.305: 8 … 20 mm), its arrows. */
const STROKE = 8;
const SECTION_ARROW = 7;

/** Parallel lines at `angle`° across the area the closed `loops` bound (even-odd; the loops' polylines in any order). */
export function hatchLines(loops: Vec2[][], angle: number, spacing: number): Prim2D[] {
  const a = (angle * Math.PI) / 180;
  const c = Math.cos(a);
  const s = Math.sin(a);
  // turned so that the hatch runs along x
  const turn = (p: Vec2): Vec2 => [p[0] * c + p[1] * s, -p[0] * s + p[1] * c];
  const back = (q: Vec2): Vec2 => [q[0] * c - q[1] * s, q[0] * s + q[1] * c];
  const segs: [Vec2, Vec2][] = [];
  let lo = Infinity;
  let hi = -Infinity;
  for (const pl of loops)
    for (let i = 0; i + 1 < pl.length; i++) {
      const p = turn(pl[i]);
      const q = turn(pl[i + 1]);
      segs.push([p, q]);
      lo = Math.min(lo, p[1], q[1]);
      hi = Math.max(hi, p[1], q[1]);
    }
  const out: Prim2D[] = [];
  if (!segs.length || !(spacing > 0) || (hi - lo) / spacing > 5000) return out;
  // on one grid for the whole sheet: the faces of a part hatched alike line up
  for (let y = (Math.floor(lo / spacing) + 0.5) * spacing; y < hi; y += spacing) {
    const xs: number[] = [];
    for (const [p, q] of segs)
      if ((p[1] <= y && q[1] > y) || (q[1] <= y && p[1] > y)) xs.push(p[0] + ((y - p[1]) * (q[0] - p[0])) / (q[1] - p[1]));
    xs.sort((m, n) => m - n);
    for (let k = 0; k + 1 < xs.length; k += 2)
      if (xs[k + 1] - xs[k] > 1e-6) out.push({ t: 'line', a: back([xs[k], y]), b: back([xs[k + 1], y]), style: 'thin' });
  }
  return out;
}

/** The part of segment p → q inside the circle: its parameters [t0, t1] (0 … 1), or null. */
function segmentInCircle(p: Vec2, q: Vec2, c: Vec2, r: number): [number, number] | null {
  const d: Vec2 = [q[0] - p[0], q[1] - p[1]];
  const f: Vec2 = [p[0] - c[0], p[1] - c[1]];
  const A = dot(d, d);
  const C = dot(f, f) - r * r;
  if (A < 1e-18) return C <= 0 ? [0, 1] : null;
  const B = 2 * dot(f, d);
  const disc = B * B - 4 * A * C;
  if (disc <= 0) return null;
  const sq = Math.sqrt(disc);
  const t0 = Math.max(0, (-B - sq) / (2 * A));
  const t1 = Math.min(1, (-B + sq) / (2 * A));
  return t1 > t0 ? [t0, t1] : null;
}

/** The pieces of a polyline inside a circle. */
export function clipPolyline(pts: Vec2[], c: Vec2, r: number): Vec2[][] {
  const out: Vec2[][] = [];
  let cur: Vec2[] | null = null;
  const at = (p: Vec2, q: Vec2, t: number): Vec2 => [p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t];
  for (let i = 0; i + 1 < pts.length; i++) {
    const p = pts[i];
    const q = pts[i + 1];
    const iv = segmentInCircle(p, q, c, r);
    if (!iv) {
      if (cur) out.push(cur);
      cur = null;
      continue;
    }
    if (cur && iv[0] === 0) cur.push(at(p, q, iv[1]));
    else {
      if (cur) out.push(cur);
      cur = [at(p, q, iv[0]), at(p, q, iv[1])];
    }
    if (iv[1] < 1) {
      out.push(cur);
      cur = null;
    }
  }
  if (cur) out.push(cur);
  return out;
}

// Clip compound fills against an inscribed polygon. Keep ring parity for holes.
function clipRing(path: Vec2[], c: Vec2, r: number): Vec2[] {
  const sides = 128, limit = r * Math.cos(Math.PI / sides);
  for (let i = 0; i < sides && path.length; i++) {
    const angle = i * 2 * Math.PI / sides, x = Math.cos(angle), y = Math.sin(angle);
    const distance = (p: Vec2) => (p[0] - c[0]) * x + (p[1] - c[1]) * y - limit;
    const next: Vec2[] = [];
    let a = path[path.length - 1], da = distance(a);
    for (const b of path) {
      const db = distance(b);
      if ((da > 0) !== (db > 0)) {
        const t = da / (da - db);
        next.push([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]);
      }
      if (db <= 0) next.push(b);
      a = b;
      da = db;
    }
    path = next;
  }
  return path;
}

/** Primitives cut to a circle (a detail view): lines and polylines clipped, the rest kept when it is inside. */
export function clipToCircle(prims: Prim2D[], c: Vec2, r: number): Prim2D[] {
  const inside = (p: Vec2) => Math.hypot(p[0] - c[0], p[1] - c[1]) <= r;
  const out: Prim2D[] = [];
  for (const p of prims) {
    if (p.t === 'fill' && p.subpaths) {
      const [pts, ...subpaths] = [p.pts, ...p.subpaths].map(path => clipRing(path, c, r)).filter(path => path.length >= 3);
      if (pts) out.push({ ...p, pts, subpaths });
    } else if (p.t === 'line' || p.t === 'poly') {
      const pts = p.t === 'line' ? [p.a, p.b] : p.closed ? [...p.pts, p.pts[0]] : p.pts;
      for (const piece of clipPolyline(pts, c, r))
        out.push(piece.length === 2 ? { t: 'line', a: piece[0], b: piece[1], style: p.style } : { t: 'poly', pts: piece, style: p.style });
    } else if (p.t === 'circle' || p.t === 'arc') {
      if (Math.hypot(p.c[0] - c[0], p.c[1] - c[1]) + p.r <= r) out.push(p);
    } else if (p.t === 'text' ? inside(p.p) : p.t === 'arrow' ? inside(p.tip) : true) out.push(p);
  }
  return out;
}

/**
 * A section view's cutting line on its parent (ГОСТ 2.305 / ISO 128-44): a chain line across the view, thick strokes
 * beyond it, the arrows pointing the way it is seen, the letters at them.
 */
export function cuttingLinePrims(v: DrawingView, proj: ProjectionData | undefined, s: NonNullable<DrawingView['section']>): Prim2D[] {
  const A = toSheet(v, proj, s.a);
  const B = toSheet(v, proj, s.b);
  const u = norm([B[0] - A[0], B[1] - A[1]]);
  const w: Vec2 = [-u[1] * s.side, u[0] * s.side];
  // the line across the view's frame
  const r = viewRect(v, proj);
  let t0 = -Infinity;
  let t1 = Infinity;
  for (const [k, min, max] of [[0, r.x0, r.x1], [1, r.y0, r.y1]] as const) {
    if (Math.abs(u[k]) < 1e-12) continue;
    const ta = (min - A[k]) / u[k];
    const tb = (max - A[k]) / u[k];
    t0 = Math.max(t0, Math.min(ta, tb));
    t1 = Math.min(t1, Math.max(ta, tb));
  }
  if (!(t1 > t0)) {
    t0 = 0;
    t1 = Math.hypot(B[0] - A[0], B[1] - A[1]);
  }
  const rest = (s.steps ?? []).map((q) => toSheet(v, proj, q));
  // an offset section: its own points, the ends carried on along the first segment to the frame
  const inside = (P: Vec2) => P[0] >= r.x0 && P[0] <= r.x1 && P[1] >= r.y0 && P[1] <= r.y1;
  /** How far from P along d to the frame (0 from outside it). */
  const exit = (P: Vec2, d: Vec2) => {
    if (!inside(P)) return 0;
    let t = Infinity;
    for (const [k, min, max] of [[0, r.x0, r.x1], [1, r.y0, r.y1]] as const)
      if (Math.abs(d[k]) > 1e-12) t = Math.min(t, ((d[k] > 0 ? max : min) - P[k]) / d[k]);
    return Number.isFinite(t) ? t : 0;
  };
  const last = rest[rest.length - 1];
  // the end beyond the last point: along the first segment — an aligned section's along its own (its arrow across it)
  const prev = rest.length > 1 ? rest[rest.length - 2] : B;
  const uEnd = s.aligned && last ? norm([last[0] - prev[0], last[1] - prev[1]]) : u;
  const wEnd: Vec2 = [-uEnd[1] * s.side, uEnd[0] * s.side];
  const P0 = rest.length ? add(A, mul(u, -exit(A, mul(u, -1)))) : add(A, mul(u, t0));
  const P1 = rest.length ? add(last, mul(uEnd, exit(last, uEnd))) : add(A, mul(u, t1));
  const line = rest.length ? [P0, A, B, ...rest, P1] : [P0, P1];
  const out: Prim2D[] = [{ t: 'poly', pts: line, style: 'center' }];
  // thick strokes at the bends: an angle along both segments
  for (const P of rest.length ? [B, ...rest.slice(0, -1)] : []) {
    const i = line.indexOf(P);
    for (const Q of [line[i - 1], line[i + 1]]) out.push({ t: 'line', a: P, b: add(P, mul(norm([Q[0] - P[0], Q[1] - P[1]]), Math.min(STROKE / 2, Math.hypot(Q[0] - P[0], Q[1] - P[1])))), style: 'border' });
  }
  for (const [P, out1, wa] of [[P0, mul(u, -1), w], [P1, uEnd, wEnd]] as const) {
    const E = add(P, mul(out1, STROKE));
    out.push({ t: 'line', a: P, b: E, style: 'border' });
    // the arrow 2 mm in from the stroke's outer end, pointing at it; the letter behind the arrow
    const tip = add(E, mul(out1, -2));
    const tail = add(tip, mul(wa, -SECTION_ARROW));
    out.push({ t: 'line', a: tail, b: tip, style: 'thin' });
    out.push({ t: 'arrow', tip, dir: wa, size: 3.5, style: 'thin' });
    out.push({ t: 'text', p: add(tail, mul(wa, -LETTER_H * 0.8)), text: s.letter, h: LETTER_H, align: 'center', vAlign: 'middle', style: 'thin' });
  }
  return out;
}

/** A detail view's circle on its parent with the letter on a leader's shelf (ГОСТ 2.305, 7.4). */
export function detailCirclePrims(v: DrawingView, proj: ProjectionData | undefined, dt: NonNullable<DrawingView['detail']>): Prim2D[] {
  const C = toSheet(v, proj, dt.c);
  const R = dt.r * v.scale;
  const k = Math.SQRT1_2;
  const a: Vec2 = [C[0] + R * k, C[1] + R * k];
  const b: Vec2 = [a[0] + 5, a[1] + 5];
  const w = labelWidth(dt.letter, LETTER_H) + 2;
  return [
    { t: 'circle', c: C, r: R, style: 'thin' },
    { t: 'line', a, b, style: 'thin' },
    { t: 'line', a: b, b: [b[0] + w, b[1]], style: 'thin' },
    { t: 'text', p: [b[0] + w / 2, b[1] + 1], text: dt.letter, h: LETTER_H, align: 'center', style: 'thin' },
  ];
}

const ARROW = 3;
const TEXT_H = 3.5;

/**
 * An angle dimension: its vertex, the two rays of the sector measured — each line towards `b` / `c` (sign 1) or away
 * (−1): as `signs` say, else the sector `toward` points into, else the one between `b` and `c` — and the angle, degrees.
 */
export function angleSector(
  A: Vec2,
  B: Vec2,
  C: Vec2,
  toward?: Vec2,
  signs?: readonly [number, number],
): { r1: Vec2; r2: Vec2; deg: number; signs: [1 | -1, 1 | -1] } | null {
  const u1 = norm([B[0] - A[0], B[1] - A[1]]);
  const u2 = norm([C[0] - A[0], C[1] - A[1]]);
  if (![...u1, ...u2].every(Number.isFinite)) return null;
  const between = (r1: Vec2, r2: Vec2, w: Vec2) => {
    // w inside the angle r1–r2 (less than 180°): on r2's side of r1 and on r1's side of r2
    const c12 = r1[0] * r2[1] - r1[1] * r2[0];
    return (r1[0] * w[1] - r1[1] * w[0]) * c12 >= 0 && (w[0] * r2[1] - w[1] * r2[0]) * c12 >= 0;
  };
  let s: [1 | -1, 1 | -1] = signs ? [signs[0] < 0 ? -1 : 1, signs[1] < 0 ? -1 : 1] : [1, 1];
  if (!signs && toward) {
    const w = norm([toward[0] - A[0], toward[1] - A[1]]);
    if (Number.isFinite(w[0]))
      for (const c of [[1, 1], [-1, 1], [1, -1], [-1, -1]] as const) {
        if (between([u1[0] * c[0], u1[1] * c[0]], [u2[0] * c[1], u2[1] * c[1]], w)) {
          s = [c[0], c[1]];
          break;
        }
      }
  }
  const r1: Vec2 = [u1[0] * s[0], u1[1] * s[0]];
  const r2: Vec2 = [u2[0] * s[1], u2[1] * s[1]];
  const deg = (Math.acos(Math.max(-1, Math.min(1, r1[0] * r2[0] + r1[1] * r2[1]))) * 180) / Math.PI;
  return { r1, r2, deg, signs: s };
}

export function measureDim(d: DrawingDimension): number {
  if (d.kind === 'angle') return d.b && d.c ? (angleSector(d.a, d.b, d.c, undefined, d.sector)?.deg ?? 0) : 0;
  if (d.kind === 'ordinate') return d.b ? Math.abs(d.ordinate === 'y' ? d.b[1] - d.a[1] : d.b[0] - d.a[0]) : 0;
  if (d.kind === 'radius' || d.kind === 'diameter') {
    const r = d.b ? Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]) : 0;
    return d.kind === 'diameter' ? 2 * r : r;
  }
  if (!d.b) return 0;
  if (d.kind === 'horizontal') return Math.abs(d.b[0] - d.a[0]);
  if (d.kind === 'vertical') return Math.abs(d.b[1] - d.a[1]);
  return Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]);
}

export function dimText(d: DrawingDimension, unitFactor: number, comma = false): string {
  if (d.kind === 'angle') return `${sheetNumber(measureDim(d), 2, comma)}°`;
  const v = measureDim(d) / unitFactor;
  const s = sheetNumber(v, 2, comma);
  if (d.kind === 'diameter') return `Ø${s}`;
  if (d.kind === 'radius') return `R${s}`;
  return s;
}

// ---------------------------------------------------------------------------
// Hole callouts (Onshape Hole callout; symbols of ISO 15786 / ASME Y14.5)
// ---------------------------------------------------------------------------

/** A word or a symbol drawn as lines (depth ↧, counterbore ⌴, countersink ⌵: no font has them all, PDF none). */
type CalloutToken = string | { sym: 'depth' | 'cbore' | 'csink' };

/** The hole a callout points at: the one of the view whose centre is its point. */
export function calloutHole(proj: ProjectionData | undefined, a: Vec2): ProjectedHole | undefined {
  return proj?.holes?.find((h) => Math.hypot(h.c[0] - a[0], h.c[1] - a[1]) < 1e-3);
}

/** A callout's lines: "4× M8 ↧16" / "Ø6.8 ↧20", "Ø9 THRU" / "⌴ Ø15 ↧8.6", "⌵ Ø18 × 90°" (`comma`: "Ø6,8"). */
export function calloutLines(h: ProjectedHole, unitFactor: number, translate: (key: string) => string = t, comma = false): CalloutToken[][] {
  const n = (mm: number) => sheetNumber(mm / unitFactor, 2, comma);
  const c = h.callout;
  const count = h.count > 1 ? `${h.count}× ` : '';
  const depth = (mm: number | undefined): CalloutToken[] => (mm === undefined ? [` ${translate('THRU')}`] : [' ', { sym: 'depth' }, n(mm)]);
  const lines: CalloutToken[][] = [];
  if (c.thread) {
    lines.push([count + c.thread.designation, ...(c.thread.depth !== undefined ? [' ', { sym: 'depth' } as CalloutToken, n(c.thread.depth)] : [])]);
    lines.push([`Ø${n(c.diameter)}`, ...depth(c.depth)]);
  } else lines.push([`${count}Ø${n(c.diameter)}`, ...depth(c.depth)]);
  if (c.cbore) lines.push([{ sym: 'cbore' }, ` Ø${n(c.cbore.diameter)} `, { sym: 'depth' }, n(c.cbore.depth)]);
  if (c.csink) lines.push([{ sym: 'csink' }, ` Ø${n(c.csink.diameter)} × ${sheetNumber(c.csink.angle, 1, comma)}°`]);
  return lines;
}

/** The text of a callout's lines (symbols as ↧ ⌴ ⌵), for lists and tests. */
export const calloutText = (lines: CalloutToken[][]) =>
  lines.map((l) => l.map((x) => (typeof x === 'string' ? x : { depth: '↧', cbore: '⌴', csink: '⌵' }[x.sym])).join('')).join('\n');

const tokenWidth = (x: CalloutToken, h: number) => (typeof x === 'string' ? textWidth(x, h) : h * 0.8);

/** A symbol of `h` high drawn at (x, baseline y) as dimension lines. */
function symbolPrims(sym: 'depth' | 'cbore' | 'csink', x: number, y: number, h: number): Prim2D[] {
  const w = h * 0.8;
  const top = y + h * 0.75;
  const L = (a: Vec2, b: Vec2): Prim2D => ({ t: 'line', a, b, style: 'dimension' });
  if (sym === 'depth') {
    const m = x + w / 2;
    return [L([m, top + h * 0.1], [m, y]), L([m, y], [m - w * 0.3, y + h * 0.35]), L([m, y], [m + w * 0.3, y + h * 0.35]), L([x + w * 0.1, y], [x + w * 0.9, y])];
  }
  if (sym === 'cbore') return [L([x + w * 0.1, top], [x + w * 0.1, y]), L([x + w * 0.1, y], [x + w * 0.9, y]), L([x + w * 0.9, y], [x + w * 0.9, top])];
  return [L([x + w * 0.05, top], [x + w / 2, y]), L([x + w / 2, y], [x + w * 0.95, top])];
}

/**
 * A hole callout: a leader with an arrow at the hole's outer circle, a shelf at `textPos` and the lines above it
 * (to its right or, placed left of the hole, to its left).
 */
function calloutPrims(d: DrawingDimension, v: DrawingView, proj: ProjectionData | undefined, unitFactor: number, translate: (key: string) => string, comma: boolean): Prim2D[] {
  const A = toSheet(v, proj, d.a);
  const T = d.textPos ?? [A[0] + 15, A[1] + 15];
  const hole = calloutHole(proj, d.a);
  const lines: CalloutToken[][] = hole ? calloutLines(hole, unitFactor, translate, comma) : [['?']];
  const r = (hole?.r ?? 0) * v.scale;
  const u = norm([T[0] - A[0], T[1] - A[1]]);
  // the arrow: on the hole's outer circle (seen end-on) or at its mouth's edge on the text's side (seen from the side)
  let P: Vec2 = [A[0] + u[0] * r, A[1] + u[1] * r];
  if (hole?.side) {
    const across: Vec2 = [-hole.side.dir[1], hole.side.dir[0]];
    const s = dot([T[0] - A[0], T[1] - A[1]], across) >= 0 ? r : -r;
    P = [A[0] + across[0] * s, A[1] + across[1] * s];
  }
  const toP = norm([P[0] - T[0], P[1] - T[1]]);
  const h = TEXT_H;
  const widths = lines.map((l) => l.reduce((w, x) => w + tokenWidth(x, h), 0));
  const W = Math.max(...widths) + 2;
  const right = T[0] >= A[0];
  const out: Prim2D[] = [
    { t: 'line', a: P, b: T, style: 'dimension' },
    { t: 'arrow', tip: P, dir: Number.isFinite(toP[0]) ? toP : [-u[0], -u[1]], size: ARROW, style: 'dimension' },
    { t: 'line', a: T, b: [T[0] + (right ? W : -W), T[1]], style: 'dimension' },
  ];
  lines.forEach((line, i) => {
    let x = right ? T[0] + 1 : T[0] - 1 - widths[i];
    const y = T[1] + 1 + (lines.length - 1 - i) * h * 1.5;
    // words in a row as one text: placed one by one at the estimated widths, a wider font would swallow the spaces
    const runs = line.reduce<CalloutToken[]>((acc, tok) => {
      const last = acc[acc.length - 1];
      if (typeof tok === 'string' && typeof last === 'string') acc[acc.length - 1] = last + tok;
      else acc.push(tok);
      return acc;
    }, []);
    for (const tok of runs) {
      if (typeof tok === 'string') {
        // spaces as a shift (SVG drops a text's leading and trailing ones)
        const text = tok.trim();
        const lead = textWidth(tok.slice(0, tok.length - tok.trimStart().length), h);
        if (text) out.push({ t: 'text', p: [x + lead, y], text, h, style: 'dimension' });
      }
      else out.push(...symbolPrims(tok.sym, x, y, h));
      x += tokenWidth(tok, h);
    }
  });
  return out;
}

/**
 * An angle dimension: an arc about where the lines cross, through `textPos`, in the sector it is in; arrows at its ends,
 * extension lines from the lines out to the arc, the angle in degrees outside its middle.
 */
function anglePrims(d: DrawingDimension, v: DrawingView, proj: ProjectionData | undefined, comma: boolean): Prim2D[] {
  if (!d.b || !d.c) return [];
  const A = toSheet(v, proj, d.a);
  const B = toSheet(v, proj, d.b);
  const C = toSheet(v, proj, d.c);
  const T = d.textPos ?? add(A, mul(norm(add(norm([B[0] - A[0], B[1] - A[1]]), norm([C[0] - A[0], C[1] - A[1]]))), 15));
  // the sector chosen when it was placed (or dragged); without one — the one the text is in
  const s = angleSector(A, B, C, T, d.sector);
  if (!s) return [];
  const R = Math.max(Math.hypot(T[0] - A[0], T[1] - A[1]), 4);
  // CCW from the first ray to the second, the short way
  let a0 = Math.atan2(s.r1[1], s.r1[0]);
  let a1 = Math.atan2(s.r2[1], s.r2[0]);
  let sweep = a1 - a0;
  while (sweep <= -Math.PI) sweep += 2 * Math.PI;
  while (sweep > Math.PI) sweep -= 2 * Math.PI;
  if (sweep < 0) {
    [a0, a1] = [a1, a0];
    sweep = -sweep;
  }
  a1 = a0 + sweep;
  const at = (ang: number, r: number): Vec2 => [A[0] + r * Math.cos(ang), A[1] + r * Math.sin(ang)];
  const out: Prim2D[] = [{ t: 'arc', c: A, r: R, a0, a1, style: 'dimension' }];
  // extension lines: where a line does not reach the arc (on its side of the vertex)
  for (const [P, r] of [[B, s.r1], [C, s.r2]] as const) {
    const reach = Math.max(0, (P[0] - A[0]) * r[0] + (P[1] - A[1]) * r[1]);
    if (R > reach + 0.5) out.push({ t: 'line', a: add(A, mul(r, reach + (reach > 0 ? 1.5 : 0.5))), b: add(A, mul(r, R + 2)), style: 'dimension' });
  }
  out.push({ t: 'arrow', tip: at(a0, R), dir: [Math.sin(a0), -Math.cos(a0)], size: ARROW, style: 'dimension' });
  out.push({ t: 'arrow', tip: at(a1, R), dir: [-Math.sin(a1), Math.cos(a1)], size: ARROW, style: 'dimension' });
  // the value along the arc's middle, read from below or the right
  const am = a0 + sweep / 2;
  let ang = am - Math.PI / 2;
  while (ang > Math.PI / 2 + 1e-6) ang -= Math.PI;
  while (ang < -Math.PI / 2 + 1e-6) ang += Math.PI;
  const up: Vec2 = [-Math.sin(ang), Math.cos(ang)];
  out.push({ t: 'text', p: add(at(am, R), mul(up, 1)), text: `${sheetNumber(s.deg, 2, comma)}°`, h: TEXT_H, angle: ang, align: 'center', style: 'dimension' });
  return out;
}

/** A linear dimension's direction across its line (sheet): up for a horizontal one, left for a vertical, to the left of A → B else. */
export function dimNormal(kind: DrawingDimension['kind'], A: Vec2, B: Vec2): Vec2 {
  const axis: Vec2 = kind === 'horizontal' ? [1, 0] : kind === 'vertical' ? [0, 1] : norm([B[0] - A[0], B[1] - A[1]]);
  return [-axis[1], axis[0]];
}

/** Where a linear dimension's line is across it (sheet, along `dimNormal`): `offset` past the farther point, or the nearer. */
export function dimLevel(kind: DrawingDimension['kind'], A: Vec2, B: Vec2, offset: number): number {
  const n = dimNormal(kind, A, B);
  return offset >= 0 ? Math.max(dot(A, n), dot(B, n)) + offset : Math.min(dot(A, n), dot(B, n)) + offset;
}

/** The offset that puts a linear dimension's line at `level` (sheet, along `dimNormal`). */
export function offsetForLevel(kind: DrawingDimension['kind'], A: Vec2, B: Vec2, level: number): number {
  const n = dimNormal(kind, A, B);
  const hi = Math.max(dot(A, n), dot(B, n));
  const lo = Math.min(dot(A, n), dot(B, n));
  return level >= hi ? level - hi : level <= lo ? level - lo : level - hi;
}

/** How far a centre line goes past what it is the axis of, sheet mm (ISO 128: a little beyond the outline). */
const AXIS_OVER = 3;

/** The axis between two parallel lines (view coordinates): along them, midway, over the length both span; none if not parallel. */
export function centerlineOf(l1: [Vec2, Vec2], l2: [Vec2, Vec2]): [Vec2, Vec2] | null {
  const u = norm([l1[1][0] - l1[0][0], l1[1][1] - l1[0][1]]);
  const u2 = norm([l2[1][0] - l2[0][0], l2[1][1] - l2[0][1]]);
  if (![...u, ...u2].every(Number.isFinite) || Math.abs(u[0] * u2[1] - u[1] * u2[0]) > 1e-3) return null;
  const n: Vec2 = [-u[1], u[0]];
  const mid = (dot(l1[0], n) + dot(l2[0], n)) / 2;
  const ts = [l1[0], l1[1], l2[0], l2[1]].map((p) => dot(p, u));
  const at = (t: number): Vec2 => add(mul(u, t), mul(n, mid));
  return [at(Math.min(...ts)), at(Math.max(...ts))];
}

/** A centre line between two lines, or a circle's centre mark: chain lines a little past the outline. */
function axisPrims(d: DrawingDimension, v: DrawingView, proj: ProjectionData | undefined): Prim2D[] {
  if (d.kind === 'centermark') {
    if (!d.b) return [];
    const c = toSheet(v, proj, d.a);
    const r = Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1]) * v.scale + AXIS_OVER;
    return [
      { t: 'line', a: [c[0] - r, c[1]], b: [c[0] + r, c[1]], style: 'center' },
      { t: 'line', a: [c[0], c[1] - r], b: [c[0], c[1] + r], style: 'center' },
    ];
  }
  const axis = d.b && d.c && d.d ? centerlineOf([d.a, d.b], [d.c, d.d]) : null;
  if (!axis) return [];
  const [p, q] = axis.map((x) => toSheet(v, proj, x));
  const u = norm([q[0] - p[0], q[1] - p[1]]);
  if (!Number.isFinite(u[0])) return [];
  return [{ t: 'line', a: add(p, mul(u, -AXIS_OVER)), b: add(q, mul(u, AXIS_OVER)), style: 'center' }];
}

/**
 * An ordinate dimension (ISO 129-1): a thin line from the point across the measured axis out to the line of values
 * (`textPos`), the value written on along it — upright for X (the line runs up or down), level for Y.
 */
function ordinatePrims(d: DrawingDimension, v: DrawingView, proj: ProjectionData | undefined, unitFactor: number, comma: boolean): Prim2D[] {
  if (!d.b) return [];
  const B = toSheet(v, proj, d.b);
  const x = d.ordinate !== 'y';
  const T = d.textPos ?? (x ? [B[0], B[1] + 10] : [B[0] + 10, B[1]]);
  // along the line, from the point (a gap) to the line of values
  const to = x ? T[1] - B[1] : T[0] - B[0];
  const sgn = to < 0 ? -1 : 1;
  const gap = 1.5;
  const end: Vec2 = x ? [B[0], T[1]] : [T[0], B[1]];
  const out: Prim2D[] = [];
  if (Math.abs(to) > gap) out.push({ t: 'line', a: x ? [B[0], B[1] + sgn * gap] : [B[0] + sgn * gap, B[1]], b: end, style: 'dimension' });
  const text = sheetNumber(measureDim(d) / unitFactor, 2, comma);
  // the value on past the line's end, centred on it
  const p: Vec2 = x ? [end[0] + TEXT_H * 0.35, end[1] + sgn * 1] : [end[0] + sgn * 1, end[1] - TEXT_H * 0.35];
  out.push({ t: 'text', p, text, h: TEXT_H, ...(x ? { angle: Math.PI / 2 } : {}), align: sgn > 0 ? 'left' : 'right', style: 'dimension' });
  return out;
}

/** Dimension primitives in sheet coordinates. For radius/diameter `a` is the centre and `b` a point on the circle. */
export function dimPrims(
  d: DrawingDimension,
  v: DrawingView,
  proj: ProjectionData | undefined,
  unitFactor: number,
  translate: (key: string) => string = t,
  comma = false,
): Prim2D[] {
  if (d.kind === 'hole') return calloutPrims(d, v, proj, unitFactor, translate, comma);
  if (d.kind === 'angle') return anglePrims(d, v, proj, comma);
  if (d.kind === 'ordinate') return ordinatePrims(d, v, proj, unitFactor, comma);
  if (d.kind === 'centerline' || d.kind === 'centermark') return axisPrims(d, v, proj);
  const out: Prim2D[] = [];
  const A = toSheet(v, proj, d.a);
  const text = dimText(d, unitFactor, comma);
  if (d.kind === 'radius' || d.kind === 'diameter') {
    if (!d.b) return out;
    const B = toSheet(v, proj, d.b);
    const r = Math.hypot(B[0] - A[0], B[1] - A[1]);
    const T: Vec2 = d.textPos ?? [A[0] + r * 1.4, A[1] + r * 1.1];
    const u = norm([T[0] - A[0], T[1] - A[1]]);
    const P: Vec2 = [A[0] + u[0] * r, A[1] + u[1] * r];
    const outside = Math.hypot(T[0] - A[0], T[1] - A[1]) > r;
    // a diameter: inside — across it, the arrows from the centre to the circle; outside — only the outer part, from
    // the text to the circle with one arrow
    const start: Vec2 = d.kind === 'radius' ? A : outside ? P : [A[0] - u[0] * r, A[1] - u[1] * r];
    out.push({ t: 'line', a: start, b: outside ? T : P, style: 'dimension' });
    out.push({ t: 'arrow', tip: P, dir: outside ? [-u[0], -u[1]] : u, size: ARROW, style: 'dimension' });
    if (d.kind === 'diameter' && !outside) out.push({ t: 'arrow', tip: start, dir: [-u[0], -u[1]], size: ARROW, style: 'dimension' });
    // shoulder + text
    const right = T[0] >= A[0];
    const tw = text.length * TEXT_H * 0.6 + 2;
    const end: Vec2 = [T[0] + (right ? tw : -tw), T[1]];
    out.push({ t: 'line', a: T, b: end, style: 'dimension' });
    out.push({ t: 'text', p: [(T[0] + end[0]) / 2, T[1] + 1], text, h: TEXT_H, align: 'center', style: 'dimension' });
    return out;
  }
  if (!d.b) return out;
  const B = toSheet(v, proj, d.b);
  let axis: Vec2 = d.kind === 'horizontal' ? [1, 0] : d.kind === 'vertical' ? [0, 1] : norm([B[0] - A[0], B[1] - A[1]]);
  if (!Number.isFinite(axis[0])) axis = [1, 0];
  const n: Vec2 = [-axis[1], axis[0]];
  const off = d.offset;
  // dimension line position: offset from the farther point along n
  const base = Math.max(dot(A, n), dot(B, n));
  const baseMin = Math.min(dot(A, n), dot(B, n));
  const level = off >= 0 ? base + off : baseMin + off;
  const PA: Vec2 = add(A, mul(n, level - dot(A, n)));
  const PB: Vec2 = add(B, mul(n, level - dot(B, n)));
  const gap = 1.5;
  const ext = 2;
  const sgn = Math.sign(off) || 1;
  out.push({ t: 'line', a: add(A, mul(n, sgn * gap)), b: add(PA, mul(n, sgn * ext)), style: 'dimension' });
  out.push({ t: 'line', a: add(B, mul(n, sgn * gap)), b: add(PB, mul(n, sgn * ext)), style: 'dimension' });
  out.push({ t: 'line', a: PA, b: PB, style: 'dimension' });
  const u = norm([PB[0] - PA[0], PB[1] - PA[1]]);
  out.push({ t: 'arrow', tip: PA, dir: [-u[0], -u[1]], size: ARROW, style: 'dimension' });
  out.push({ t: 'arrow', tip: PB, dir: u, size: ARROW, style: 'dimension' });
  const mid: Vec2 = [(PA[0] + PB[0]) / 2, (PA[1] + PB[1]) / 2];
  let ang = Math.atan2(u[1], u[0]);
  if (ang > Math.PI / 2 + 1e-6) ang -= Math.PI;
  if (ang < -Math.PI / 2 + 1e-6) ang += Math.PI;
  const tn: Vec2 = [-Math.sin(ang), Math.cos(ang)];
  out.push({ t: 'text', p: add(mid, mul(tn, 1)), text, h: TEXT_H, angle: ang, align: 'center', style: 'dimension' });
  return out;
}

type TitleExtra = { scale: string; units: string; date: string };

function customTitlePrims(d: DrawingData, extra: TitleExtra, translate: (key: string) => string): Prim2D[] {
  const out: Prim2D[] = [];
  const x0 = 0, y0 = 0, x1 = TITLE_W, y1 = TITLE_H;
  out.push({ t: 'poly', pts: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]], closed: true, style: 'border' });
  out.push({ t: 'line', a: [x0 + 130, y0], b: [x0 + 130, y1], style: 'border' });
  for (const dy of [18, 30]) out.push({ t: 'line', a: [x0, y0 + dy], b: [x1, y0 + dy], style: 'thin' });
  out.push({ t: 'line', a: [x0 + 85, y0], b: [x0 + 85, y0 + 18], style: 'thin' });
  out.push({ t: 'line', a: [x0 + 157.5, y0 + 30], b: [x0 + 157.5, y1], style: 'thin' });
  const cell = (x: number, y: number, cw: number, ch: number, label: string, value: string, font = 3.5, lines = 1) => {
    out.push({ t: 'text', p: [x0 + x + 2, y0 + y + ch - 3.5], text: translate(label), h: 2.3, style: 'thin' });
    out.push(...cellText(value, x0 + x, y0 + y, cw, ch, font, lines));
  };
  cell(0, 30, 130, 25, 'Title', d.title || translate('Untitled drawing'), 5, 3);
  cell(0, 18, 130, 12, 'Designation', d.designation ?? '', 4);
  cell(0, 0, 85, 18, 'Author', d.author, 3.5, 2);
  cell(85, 0, 45, 18, 'Date', extra.date);
  cell(130, 30, 27.5, 25, 'Scale', extra.scale, 4);
  cell(157.5, 30, 27.5, 25, 'Format', d.sheet, 4);
  cell(130, 18, 55, 12, 'Units', extra.units);
  cell(130, 0, 55, 18, 'Projection', (d.projection ?? 'first') === 'first' ? 'ISO E · 1' : 'ISO A · 3', 3.5);
  return out;
}

/** ГОСТ Р 2.104-2023, appendix Б, form 1: the main 185 × 55 mm table. */
function gostTitlePrims(d: DrawingData, extra: TitleExtra, translate: (key: string) => string): Prim2D[] {
  const out: Prim2D[] = [{ t: 'poly', pts: [[0, 0], [185, 0], [185, 55], [0, 55]], closed: true, style: 'border' }];
  const fields = d.titleBlock;
  const line = (x0: number, y0: number, x1: number, y1: number, thin = false) =>
    out.push({ t: 'line', a: [x0, y0], b: [x1, y1], style: thin ? 'thin' : 'border' });
  const text = (value: string | undefined, x: number, y: number, w: number, h: number, font = 2.5, lines = 1) => {
    if (value?.trim()) out.push(...cellText(value, x, y, w, h, font, lines, 0, 1.2, 0.6));
  };
  line(65, 0, 65, 55);
  for (const x of [17, 40, 55]) line(x, 0, x, 55, true);
  line(7, 30, 7, 55, true);
  for (let y = 5; y < 55; y += 5) line(0, y, 65, y, true);
  line(65, 40, 185, 40);
  line(175, 40, 175, 55);
  line(175, 50, 185, 50, true);
  line(65, 15, 185, 15);
  line(135, 0, 135, 40);
  line(135, 20, 185, 20);
  line(135, 35, 185, 35, true);
  for (const x of [150, 167]) line(x, 20, x, 40);
  for (const x of [140, 145]) line(x, 20, x, 35, true);
  line(155, 15, 155, 20, true);
  // Change register: four empty rows above the heading, and signature rows below.
  const changes: [number, number, string][] = [[0, 7, 'Change'], [7, 10, 'Sheet'], [17, 23, 'Document no.'], [40, 15, 'Signature'], [55, 10, 'Date']];
  for (const [x, w, label] of changes) text(translate(label), x, 30, w, 5, 2);
  const people: [number, string, string | undefined][] = [
    [25, 'Developed', d.author], [20, 'Checked', fields?.checkedBy], [15, 'Tech. control', fields?.technicalControl],
    [5, 'Standards check', fields?.standardsControl], [0, 'Approved', fields?.approvedBy],
  ];
  for (const [y, label, person] of people) {
    text(translate(label), 0, y, 17, 5, 2);
    text(person, 17, y, 23, 5, 2.5);
  }
  text(extra.date, 55, 25, 10, 5, 1.5);
  text(d.designation, 65, 40, 110, 15, 5);
  text(translate('Version'), 175, 50, 10, 5, 2);
  text(fields?.revision, 175, 40, 10, 10, 3.5);
  text(d.title || translate('Untitled drawing'), 65, 15, 70, 25, 4.5, 3);
  text(fields?.material, 65, 0, 70, 15, 3.5, 2);
  text(translate('Letter'), 135, 35, 15, 5, 2.5);
  text(translate('Mass'), 150, 35, 17, 5, 2.5);
  text(translate('Scale'), 167, 35, 18, 5, 2.5);
  for (let i = 0; i < 3; i++) text(fields?.letter?.[i], 135 + 5 * i, 20, 5, 15, 3.5);
  text(fields?.mass, 150, 20, 17, 15, 3.5);
  text(extra.scale, 167, 20, 18, 15, 3.5);
  text(`${translate('Sheet')} 1`, 135, 15, 20, 5, 2);
  text(`${translate('Sheets')} 1`, 155, 15, 30, 5, 2);
  text(fields?.organization, 135, 0, 50, 15, 3.5, 2);
  return out;
}

/** Table only, positioned on the sheet. Used by both the live preview and exports. */
export function titleBlockContent(d: DrawingData, extra: TitleExtra, translate: (key: string) => string = t): Prim2D[] {
  const rect = titleBlockRect(d);
  const [w, h] = titleBlockSize(d);
  const sx = w / TITLE_W, sy = h / TITLE_H;
  const pt = (p: Vec2): Vec2 => [rect.x0 + p[0] * sx, rect.y0 + p[1] * sy];
  const local = d.titleBlock?.template === 'gost' ? gostTitlePrims(d, extra, translate) : customTitlePrims(d, extra, translate);
  return local.map((p) => {
    if (p.t === 'line') return { ...p, a: pt(p.a), b: pt(p.b) };
    if (p.t === 'poly') return { ...p, pts: p.pts.map(pt) };
    if (p.t === 'text') return { ...p, p: pt(p.p), h: p.h * Math.min(sx, sy) };
    return p;
  });
}

export function titleBlockPrims(d: DrawingData, extra: TitleExtra, translate: (key: string) => string = t): Prim2D[] {
  const [w, h] = sheetSize(d);
  const f = frameRect(d);
  return [
    { t: 'poly', pts: [[0, 0], [w, 0], [w, h], [0, h]], closed: true, style: 'thin' },
    { t: 'poly', pts: [[f.x0, f.y0], [f.x1, f.y0], [f.x1, f.y1], [f.x0, f.y1]], closed: true, style: 'border' },
    ...titleBlockContent(d, extra, translate),
  ];
}

export function notePrims(d: DrawingData): Prim2D[] {
  return d.notes.flatMap((n) =>
    n.text.split('\n').map((line, i) => ({ t: 'text' as const, p: [n.x, n.y - i * n.height * 1.5] as Vec2, text: line, h: n.height, style: 'visible' as const })),
  );
}

// ---------------------------------------------------------------- bill of materials, item numbers

/** A row of a drawing's BOM table. */
export interface BomTableRow {
  item: string;
  partNumber: string;
  name: string;
  quantity: number;
  material: string;
}

/** The table's columns (ГОСТ 2.106 order) and their widths on the sheet: 185 mm in all, as wide as the title block. */
export const BOM_TABLE_COLUMNS: { key: keyof BomTableRow; label: string; w: number }[] = [
  { key: 'item', label: 'Item', w: 15 },
  { key: 'partNumber', label: 'Part number', w: 50 },
  { key: 'name', label: 'Part name', w: 70 },
  { key: 'quantity', label: 'Qty.', w: 15 },
  { key: 'material', label: 'Material', w: 35 },
];
const BOM_HEAD_H = 10;
const BOM_ROW_H = 8;

/** A BOM table's rectangle on the sheet: its bottom right corner at `at`, as tall as its `rows` and header. */
export function bomTableRect(at: { x: number; y: number }, rows: number) {
  const w = BOM_TABLE_COLUMNS.reduce((s, c) => s + c.w, 0);
  return { x0: at.x - w, y0: at.y, x1: at.x, y1: at.y + BOM_HEAD_H + rows * BOM_ROW_H };
}

/** A BOM table: the header on top, item 1 under it; `translate` — the header's words. */
export function bomTablePrims(at: { x: number; y: number }, rows: BomTableRow[], translate: (key: string) => string = t): Prim2D[] {
  const r = bomTableRect(at, rows.length);
  const head = r.y1 - BOM_HEAD_H;
  const prims: Prim2D[] = [
    { t: 'poly', pts: [[r.x0, r.y0], [r.x1, r.y0], [r.x1, r.y1], [r.x0, r.y1]], closed: true, style: 'border' },
    { t: 'line', a: [r.x0, head], b: [r.x1, head], style: 'border' },
  ];
  for (let i = 1; i < rows.length; i++) prims.push({ t: 'line', a: [r.x0, head - i * BOM_ROW_H], b: [r.x1, head - i * BOM_ROW_H], style: 'thin' });
  let x = r.x0;
  for (const c of BOM_TABLE_COLUMNS) {
    if (x > r.x0) prims.push({ t: 'line', a: [x, r.y0], b: [x, r.y1], style: 'border' });
    prims.push(...cellText(translate(c.label), x, head, c.w, BOM_HEAD_H, 3.5, 2, 0, 2, 1));
    rows.forEach((row, i) => {
      const v = String(row[c.key]);
      if (v) prims.push(...cellText(v, x, head - (i + 1) * BOM_ROW_H, c.w, BOM_ROW_H, 3.5, 1, 0, 2, 1));
    });
    x += c.w;
  }
  return prims;
}

/** An item number's height: a size larger than the dimensions' (ГОСТ 2.316: 5 against 3.5). */
export const ITEM_H = 5;

/** An item number's shelf: from where it starts (`at`) away from the dot, as long as the number. */
export function balloonShelf(dot: Vec2, at: Vec2, item: string): [Vec2, Vec2] {
  const w = Math.max(textWidth(item, ITEM_H) + 2, 6);
  return [at, [at[0] + (at[0] >= dot[0] ? w : -w), at[1]]];
}

/** An item number (ГОСТ 2.109): a leader from a dot on the part to the shelf, the number above the shelf. */
export function balloonPrims(dot: Vec2, at: Vec2, item: string): Prim2D[] {
  const [a, b] = balloonShelf(dot, at, item);
  const r = 0.5;
  const disc = Array.from({ length: 12 }, (_, i): Vec2 => [dot[0] + r * Math.cos((i * Math.PI) / 6), dot[1] + r * Math.sin((i * Math.PI) / 6)]);
  return [
    { t: 'fill', pts: disc, color: '#000000', style: 'thin' },
    { t: 'line', a: dot, b: a, style: 'thin' },
    { t: 'line', a, b, style: 'thin' },
    { t: 'text', p: [(a[0] + b[0]) / 2, a[1] + 1], text: item, h: ITEM_H, align: 'center', vAlign: 'baseline', style: 'visible' },
  ];
}

/** Choose a standard scale so that the given model extent fits into the target size. */
export function chooseScale(modelW: number, modelH: number, availW: number, availH: number): number {
  for (const s of STD_SCALES) if (modelW * s <= availW && modelH * s <= availH) return s;
  return STD_SCALES[STD_SCALES.length - 1];
}

/** Orientation of a projected child view placed in direction `dir` from a parent front-like view. */
export function projectedOrientation(parent: ViewOrientation, dir: 'up' | 'down' | 'left' | 'right', projection: 'first' | 'third'): ViewOrientation | null {
  // Seen-from direction for third angle: placing a view above shows the top.
  const third: Partial<Record<ViewOrientation, Record<string, ViewOrientation>>> = {
    front: { up: 'top', down: 'bottom', left: 'left', right: 'right' },
    back: { up: 'top', down: 'bottom', left: 'right', right: 'left' },
    right: { up: 'top', down: 'bottom', left: 'front', right: 'back' },
    left: { up: 'top', down: 'bottom', left: 'back', right: 'front' },
    top: { up: 'back', down: 'front', left: 'left', right: 'right' },
    bottom: { up: 'front', down: 'back', left: 'left', right: 'right' },
  };
  const flip: Record<string, 'up' | 'down' | 'left' | 'right'> = { up: 'down', down: 'up', left: 'right', right: 'left' };
  const t = third[parent];
  if (!t) return null;
  return t[projection === 'third' ? dir : flip[dir]] ?? null;
}

function add(a: Vec2, b: Vec2): Vec2 {
  return [a[0] + b[0], a[1] + b[1]];
}
function mul(a: Vec2, s: number): Vec2 {
  return [a[0] * s, a[1] * s];
}
function dot(a: Vec2, b: Vec2) {
  return a[0] * b[0] + a[1] * b[1];
}
function norm(a: Vec2): Vec2 {
  const l = Math.hypot(a[0], a[1]) || 1;
  return [a[0] / l, a[1] / l];
}
