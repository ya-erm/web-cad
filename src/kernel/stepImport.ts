import * as R from 'replicad';
import { bodiesOf, fail, type Shape3D } from './geom';
import { topologyOf } from './meshing';

type WrappedShape = Shape3D['wrapped'];
type Location = InstanceType<ReturnType<typeof R.getOC>['TopLoc_Location']>;
type Entity = { id: number; index: number; type: string; args: string[] };
type Body = { shape: Shape3D; name?: string; color?: string; faceColors?: (string | undefined)[] };

function argumentsOf(text: string) {
  const args: string[] = [];
  let start = 0;
  let depth = 0;
  for (const token of text.matchAll(/'(?:[^']|'')*'|[(),]/g)) {
    if (token[0] === '(') depth++;
    else if (token[0] === ')') depth--;
    else if (token[0] === ',' && !depth) {
      args.push(text.slice(start, token.index).trim());
      start = token.index + 1;
    }
  }
  args.push(text.slice(start).trim());
  return args;
}

const refs = (value = '') => [...value.matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
const ref = (value?: string) => refs(value)[0] ?? 0;

function stepString(value = '') {
  if (!value.startsWith("'")) return '';
  return value.slice(1, -1).replace(/''/g, "'")
    .replace(/\\X([24])\\([a-f0-9]+)\\X0\\/gi, (_, kind, hex: string) => {
      const points = hex.match(kind === '2' ? /.{4}/g : /.{8}/g) ?? [];
      return points.map((p) => {
        const code = parseInt(p, 16);
        return code <= 0x10ffff ? String.fromCodePoint(code) : '\ufffd';
      }).join('');
    })
    .replace(/\\X\\([a-f0-9]{2})/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\\\/g, '\\').trim();
}

const BODY_TYPES = new Set(['MANIFOLD_SOLID_BREP', 'BREP_WITH_VOIDS', 'FACETED_BREP', 'SHELL_BASED_SURFACE_MODEL', 'OPEN_SHELL', 'CLOSED_SHELL']);
const OCCURRENCE_TYPES = new Set(['NEXT_ASSEMBLY_USAGE_OCCURRENCE', 'ASSEMBLY_COMPONENT_USAGE', 'QUANTIFIED_ASSEMBLY_COMPONENT_USAGE']);
const STYLE_TYPES = new Set([
  'PRESENTATION_STYLE_ASSIGNMENT', 'PRESENTATION_STYLE_BY_CONTEXT', 'SURFACE_STYLE_USAGE', 'SURFACE_SIDE_STYLE',
  'SURFACE_STYLE_FILL_AREA', 'FILL_AREA_STYLE', 'FILL_AREA_STYLE_COLOUR', 'SURFACE_STYLE_RENDERING',
  'SURFACE_STYLE_RENDERING_WITH_PROPERTIES',
]);
const NAMED_COLORS: Record<string, string> = {
  black: '#000000', white: '#ffffff', red: '#ff0000', green: '#00ff00',
  blue: '#0000ff', yellow: '#ffff00', magenta: '#ff00ff', cyan: '#00ffff',
};

/** Read the presentation and product records from Part 21. Geometry is transferred by OCCT below. */
function entitiesOf(text: string) {
  const entities = new Map<number, Entity>();
  const data = text.replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, (s) => s.startsWith('/*') ? ' ' : s);
  const records = /(?:^|;)\s*(?:#(\d+)\s*=\s*(?:([A-Z_0-9]+)\s*\()?((?:[^;']|'(?:[^']|'')*')*)|DATA\b[^;]*)(?=;)/gi;
  let index = 0;
  for (const [, id, kind, value] of data.matchAll(records)) {
    if (!id) continue;
    index++;
    const type = kind?.toUpperCase() ?? '';
    const keep = BODY_TYPES.has(type) || OCCURRENCE_TYPES.has(type) || STYLE_TYPES.has(type) ||
      /^(?:PRODUCT(?:_DEFINITION(?:_FORMATION(?:_WITH_SPECIFIED_SOURCE)?|_SHAPE)?)?|SHAPE_DEFINITION_REPRESENTATION|(?:OVER_RIDING_|CONTEXT_DEPENDENT_OVER_RIDING_)?STYLED_ITEM|COLOUR_RGB|(?:DRAUGHTING_)?PRE_DEFINED_COLOUR)$/.test(type);
    if (keep) entities.set(Number(id), { id: Number(id), index, type, args: argumentsOf(value.trim().slice(0, -1)) });
    else entities.set(Number(id), { id: Number(id), index, type, args: [] });
  }
  return entities;
}

function colorOf(entities: Map<number, Entity>, id: number, seen: Set<number>): string | undefined {
  const entity = entities.get(id);
  if (!entity || seen.has(id)) return;
  seen.add(id);
  if (entity.type === 'COLOUR_RGB') {
    const rgb = entity.args.slice(1, 4).map(Number);
    if (rgb.length === 3 && rgb.every(Number.isFinite)) {
      return '#' + rgb.map((v) => Math.round(Math.max(0, Math.min(1, v)) * 255).toString(16).padStart(2, '0')).join('');
    }
  }
  if (entity.type.endsWith('PRE_DEFINED_COLOUR')) return NAMED_COLORS[stepString(entity.args[0]).toLowerCase()];
  if (!STYLE_TYPES.has(entity.type)) return;
  for (const next of entity.args.flatMap(refs)) {
    const color = colorOf(entities, next, seen);
    if (color) return color;
  }
}

/** Index underlying OCCT topology independently from its assembly location. */
function shapeLookup<T>(entries: { shape: WrappedShape; value: T }[]) {
  const oc = R.getOC();
  const origin = new oc.TopLoc_Location();
  const hash = (shape: WrappedShape) => {
    const local = shape.Located(origin);
    try { return oc.ReplicadShapeHasher.HashCode(local, 2147483647); }
    finally { local.delete(); }
  };
  const buckets = new Map<number, typeof entries>();
  for (const entry of entries) {
    const key = hash(entry.shape);
    const bucket = buckets.get(key);
    if (bucket) bucket.push(entry);
    else buckets.set(key, [entry]);
  }
  return {
    find: (shape: WrappedShape) => (buckets.get(hash(shape)) ?? [])
      .filter((entry) => entry.shape.IsPartner(shape))
      .map((entry) => entry.value),
    close: () => origin.delete(),
  };
}

function samePlacement(a: WrappedShape, b: WrappedShape) {
  if (a.IsSame(b)) return true;
  const [r, dispose] = R.localGC();
  try {
    const x = r(r(a.Location()).Transformation());
    const y = r(r(b.Location()).Transformation());
    for (let i = 1; i <= 3; i++)
      for (let j = 1; j <= 4; j++)
        if (Math.abs(x.Value(i, j) - y.Value(i, j)) > 1e-8) return false;
    return true;
  } finally { dispose(); }
}

export function readStep(bytes: Uint8Array): { bodies: Body[]; name?: string } {
  const oc = R.getOC();
  const [r, dispose] = R.localGC();
  const file = '/webcad-import.step';
  oc.FS.writeFile(file, bytes);
  try {
    const reader = r(new oc.STEPControl_Reader());
    if (reader.ReadFile(file) !== oc.IFSelect_ReturnStatus.IFSelect_RetDone) fail('Failed to load STEP file');
    const progress = r(new oc.Message_ProgressRange());
    if (!reader.TransferRoots(progress)) fail('Imported file contains no solids');
    const shape = R.cast(r(reader.OneShape())) as Shape3D;
    const bodies: Body[] = bodiesOf(shape).map((shape) => ({ shape }));
    const entities = entitiesOf(new TextDecoder().decode(bytes));
    const model = r(reader.StepModel());
    const shapes = new Map<number, Shape3D>();
    let indices: Map<number, number> | undefined;
    function transfer(id: number) {
      if (shapes.has(id)) return shapes.get(id);
      const entry = entities.get(id);
      if (!entry || entry.index > model.NbEntities()) return;
      try {
        let entity = r(model.Value(indices?.get(id) ?? entry.index));
        if (model.IdentLabel(entity) !== id) {
          indices ??= new Map(Array.from({ length: model.NbEntities() }, (_, i) => {
            const value = model.Value(i + 1);
            try { return [model.IdentLabel(value), i + 1]; }
            finally { value.delete(); }
          }));
          const index = indices.get(id);
          if (index === undefined) return;
          entity = r(model.Value(index));
        }
        if (!reader.TransferEntity(entity, progress)) return;
        const result = r(reader.Shape(reader.NbShapes()));
        if (result.IsNull()) return;
        const shape = R.cast(result) as Shape3D;
        shapes.set(id, shape);
        return shape;
      } catch {
        return undefined;
      }
    }
    const byBody = shapeLookup(bodies.map((b) => ({ shape: b.shape.wrapped, value: b })));
    const named = new Map<Body, number>();
    const colors = new Map<Body, number>();
    const productNames = new Map<number, string>();
    const children = new Set<number>();
    const occurrences = new Map<number, Entity[]>();
    const placedBodies = new Map<number, Set<Body>>();
    const contexts = new Map<number, number>();
    function matchedBodies(shape: Shape3D, placed = false) {
      return bodiesOf(shape).flatMap((part) => {
        const matches = byBody.find(part.wrapped);
        return placed ? matches.filter((body) => samePlacement(body.shape.wrapped, part.wrapped)) : matches;
      });
    }
    function nameBodies(matches: Body[], name: string, priority: number) {
      if (!name) return;
      for (const body of matches) {
        if ((named.get(body) ?? 0) < priority) {
          body.name = name;
          named.set(body, priority);
        }
      }
    }
    function placeOccurrences(product: number, parent: Location | undefined, ancestors: Set<number>) {
      if (ancestors.has(product)) return;
      const path = new Set(ancestors).add(product);
      for (const occurrence of occurrences.get(product) ?? []) {
        const child = ref(occurrence.args[4]);
        const relative = transfer(occurrence.id);
        if (!relative) continue;
        const absolute = parent ? R.cast(r(relative.wrapped.Moved(parent))) as Shape3D : relative;
        const matches = matchedBodies(absolute, true);
        const set = placedBodies.get(occurrence.id) ?? new Set<Body>();
        matches.forEach((b) => set.add(b));
        placedBodies.set(occurrence.id, set);
        if (occurrences.has(child)) placeOccurrences(child, r(absolute.wrapped.Location()), path);
        else nameBodies(matches, stepString(occurrence.args[1]), matches.length === 1 ? 4 : 2);
      }
    }
    try {
      for (const e of entities.values()) {
        if (e.type === 'PRODUCT_DEFINITION') {
          const formation = entities.get(ref(e.args[2]));
          const product = entities.get(ref(formation?.args[2]));
          const name = stepString(product?.args[1]) || stepString(product?.args[0]);
          if (name) productNames.set(e.id, name);
        } else if (OCCURRENCE_TYPES.has(e.type)) {
          const parent = ref(e.args[3]);
          const siblings = occurrences.get(parent);
          if (siblings) siblings.push(e);
          else occurrences.set(parent, [e]);
          children.add(ref(e.args[4]));
        } else if (e.type === 'SHAPE_DEFINITION_REPRESENTATION') {
          const definition = entities.get(ref(e.args[0]));
          const occurrence = entities.get(ref(definition?.args[2]));
          if (occurrence && OCCURRENCE_TYPES.has(occurrence.type)) contexts.set(ref(e.args[1]), occurrence.id);
        }
      }
      for (const e of entities.values()) {
        const name = BODY_TYPES.has(e.type) && stepString(e.args[0]);
        const body = name && transfer(e.id);
        if (body && name) nameBodies(matchedBodies(body), name, 3);
      }
      for (const root of occurrences.keys()) if (!children.has(root)) placeOccurrences(root, undefined, new Set());
      // Leaves get the product definition's name, including instances of the same part with no instance name.
      // An assembly name is used for the combined import rather than for each of its parts.
      for (const [id, name] of productNames) {
        if (occurrences.has(id)) continue;
        const part = transfer(id);
        if (part) nameBodies(matchedBodies(part), name, 1);
      }

      const faceStyles: { shape: WrappedShape; value: { color: string; scope?: Set<Body>; priority: number } }[] = [];
      for (const e of entities.values()) {
        if (!e.type.endsWith('STYLED_ITEM')) continue;
        const styles = refs(e.args[1]);
        const color = styles.map((id) => colorOf(entities, id, new Set())).find(Boolean);
        if (!color) continue;
        const context = styles.map((id) => entities.get(id)).find((style) => style?.type === 'PRESENTATION_STYLE_BY_CONTEXT');
        const occurrence = contexts.get(ref(context?.args[1]));
        const scope = occurrence === undefined ? undefined : placedBodies.get(occurrence);
        if (context && !scope) continue;
        const target = ref(e.args[2]);
        const styled = transfer(target);
        const priority = scope ? 4 : e.type === 'STYLED_ITEM' ? 2 : 3;
        if (styled instanceof R.Face && !BODY_TYPES.has(entities.get(target)?.type ?? '')) {
          faceStyles.push({ shape: styled.wrapped, value: { color, scope, priority } });
          continue;
        }
        const rank = !scope && styled instanceof R.Compound ? 1 : priority;
        const matches = scope ?? (styled ? matchedBodies(styled) : []);
        for (const body of matches) {
          if ((colors.get(body) ?? 0) > rank) continue;
          body.color = color;
          colors.set(body, rank);
        }
      }
      if (faceStyles.length) {
        const byFace = shapeLookup(faceStyles);
        try {
          for (const b of bodies) {
            const faceColors = topologyOf(b.shape).faces.map((f) => {
              const matches = byFace.find(f.wrapped).filter((style) => !style.scope || style.scope.has(b));
              return matches.sort((a, b) => a.priority - b.priority).at(-1)?.color;
            });
            if (faceColors.some(Boolean)) b.faceColors = faceColors;
          }
        } finally { byFace.close(); }
      }
    } finally { byBody.close(); }
    const roots = [...productNames].filter(([id]) => !children.has(id));
    return { bodies, name: roots.length === 1 ? roots[0][1] : undefined };
  } finally {
    oc.FS.unlink(file);
    dispose();
  }
}
