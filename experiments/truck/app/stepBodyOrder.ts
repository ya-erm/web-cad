// Narrow subset where OCCT's root order and Truck's shell order are both the
// source order: one directly represented solid per independent product root.
// No arrangement, shared roots, style-based ordering, or guessed ordinals.
export function directStepBodyOrder(step: string, count: number, draftingMapsVerified = false): boolean {
  if (count < 2) return count === 1;
  const scrubbed = step.replace(/'(?:[^']|'')*'|\/\*[\s\S]*?\*\//g, s => s.startsWith('/*') ? ' ' : "''");
  const rows = new Map<number, { kind: string; text: string }>();
  let prev = 0;
  for (const m of scrubbed.matchAll(/#(\d+)\s*=\s*([A-Z0-9_]+)\s*\(([^;]*)\)\s*;/gi)) {
    const id = Number(m[1]);
    if (!Number.isSafeInteger(id) || id <= prev) return false;
    prev = id;
    rows.set(id, { kind: m[2].toUpperCase(), text: m[3] });
  }
  if (/\b(?:NEXT_ASSEMBLY_USAGE_OCCURRENCE|REPRESENTATION_RELATIONSHIP_WITH_TRANSFORMATION|ITEM_DEFINED_TRANSFORMATION|ASSEMBLY_COMPONENT_USAGE)\s*\(/i.test(scrubbed)) return false;
  if (!draftingMapsVerified && /\bMAPPED_ITEM\s*\(/i.test(scrubbed)) return false;
  const roots = [...rows.values()].filter(r => r.kind === 'SHAPE_DEFINITION_REPRESENTATION');
  const solids = [...rows.values()].filter(r => r.kind === 'MANIFOLD_SOLID_BREP');
  if (roots.length !== count || solids.length !== count) return false;
  const refs=(s:string)=>[...s.matchAll(/#(\d+)/g)].map(m=>Number(m[1]));
  // A non-transforming link may give a product's anchor representation its
  // one B-Rep. Require matching contexts and one-to-one distinct roots.
  const linked=new Map<number,number>();
  const targets=new Set<number>();
  for (const r of rows.values()) if (r.kind==='SHAPE_REPRESENTATION_RELATIONSHIP') {
    const [a,b,...rest]=refs(r.text);
    const from=rows.get(a), to=rows.get(b);
    if (rest.length || from?.kind!=='SHAPE_REPRESENTATION' ||
        to?.kind!=='ADVANCED_BREP_SHAPE_REPRESENTATION' || linked.has(a) || targets.has(b)) return false;
    const [anchor,ctx,...extra]=refs(from.text);
    if (extra.length || !ctx || rows.get(anchor)?.kind!=='AXIS2_PLACEMENT_3D' ||
        refs(to.text).at(-1)!==ctx) return false;
    linked.set(a,b); targets.add(b);
  }
  const consumed=new Set<number>();
  const selected=new Set<number>();
  let previousShell=0;
  for (const {text} of roots) {
    const [definition,rep,...others]=refs(text);
    const alternate=linked.get(rep);
    if (alternate!==undefined) consumed.add(rep);
    const representation=rows.get(alternate ?? rep);
    if (others.length || !definition || rows.get(definition)?.kind !== 'PRODUCT_DEFINITION_SHAPE' ||
        representation?.kind !== 'ADVANCED_BREP_SHAPE_REPRESENTATION') return false;
    const partRefs=refs(representation.text).filter(id=>rows.get(id)?.kind==='MANIFOLD_SOLID_BREP');
    if (partRefs.length!==1 || selected.has(partRefs[0])) return false;
    selected.add(partRefs[0]);
    const [shell,...rest]=refs(rows.get(partRefs[0])!.text);
    if (rest.length || !shell || shell<=previousShell || rows.get(shell)?.kind!=='CLOSED_SHELL') return false;
    previousShell=shell;
  }
  return consumed.size===linked.size;
}
