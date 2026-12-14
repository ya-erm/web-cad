import { configuredFeatures } from '../../../src/core/config';
import { evaluate, evaluateTypedVariable } from '../../../src/core/expr';
import { defaultParams, makeEvalContext, sketchDims } from '../../../src/core/features';
import { frameFromNormal, offsetFrame, rotateVec, STD_PLANES, toWorld, v3 } from '../../../src/core/math';
import type { BoolOp, CadDocument, Feature, FeatureOf, PartStudioTab, PlaneFrame, SelRef, SkEntity, Vec2, Vec3 } from '../../../src/core/types';
import { computeRegions, findRegion, type ProfileLoop } from '../../../src/sketch/regions';
import { solveSketch } from '../../../src/sketch/solver';
import type { MateResult } from '../../../src/kernel/protocol';
import { treatPrismEdges } from './prismEdges';
import { coaxialThroughCut, capPocket, rectangle, rectThroughCut } from './axialCut';
import { addCapPads } from './capPads';
import { cutAnnulusAtPadTips } from './annularNotches';
import { isolated, joinStampedStem } from './stampedLead';
import { leadSockets } from './leadSockets';
import { attachOnSlab } from './slabAttachment';
import { editParallelPrism, type SlabEdit, type SlabPlan } from './slabBoolean';
import { capChamfers } from './capChamfer';
import { openPrismShell } from './openPrismShell';
import { diskOf, revolveStack, tubeChamfers, unionDisks, type AxisStack } from './axisStack';

type CapOpening = { floor: { from:Vec3; via?:Vec3 }[]; sweep:Vec3; onEnd:boolean };
export type Prism = { loops: { from: Vec3; via?: Vec3 }[][]; sweep: Vec3; tolerance: number; bevel?: { distance:number; start:boolean; end:boolean }; pocket?: CapOpening; slots?: CapOpening[]; csg?: {start:Prism;steps:{tool:Prism;add:boolean}[]}; slab?: {edits:SlabEdit[];plan:SlabPlan}; pads?: { onEnd: boolean; patches: {loop: Prism['loops'][number]; sweep: Vec3}[] }; revolve?: { origin: Vec3; direction: Vec3; radians: number; axisEdge?: boolean } };
export type RevolvedMesh = { contours: Vec2[][]; radial: Vec3; tangent: Vec3; axis: Vec3; origin: Vec3; degrees: number };
export type Tool = { prism: Prism; revolution?: RevolvedMesh };
export type ImportedCut = {kind:'seat'; min:Vec3;max:Vec3} | {kind:'seat_window'; loop:Prism['loops'][number];sweep:Vec3} | { kind:'trim'; min:Vec3; max:Vec3 } | { kind:'bore'; origin:Vec3; radius:number; depth:number };
export type Command =
  | { kind: 'import'; index: number; name: string; data: string; id: string; composite: boolean; cuts?: ImportedCut[] }
  | { kind: 'geometry'; index: number; name: string; id: string; op: BoolOp; tools: Tool[] }
  | { kind: 'boolean'; index: number; name: string; id: string; op: 'union' | 'subtract' | 'intersect'; tools: string[]; targets: string[]; keep: boolean }
  | { kind: 'composite'; index: number; name: string; id: string; members: string[] }
  | { kind: 'transform'; index: number; name: string; id: string; parts: string[]; offset: Vec3; copy: boolean };
export type Issue = { feature: string; reason: string };

/** Recognize exact axis-aligned cutter geometry, not feature names or IDs. */
export function importedCut(tool:Tool,previous:readonly ImportedCut[]):ImportedCut|undefined {
  const p=tool.prism,eps=1e-7;
  if(tool.revolution || p.revolve || p.bevel || p.pocket || p.slots || p.csg || p.slab || p.pads || p.loops.length!==1)return;
  const loop=p.loops[0], [dx,dy,dz]=p.sweep;
  if(Math.abs(dx)<eps&&dy<-eps&&Math.abs(dz)<eps){
    if(previous.length===0&&rectangle(p)){
      const minX=Math.min(...loop.map(e=>e.from[0])),maxX=Math.max(...loop.map(e=>e.from[0]));
      const minZ=Math.min(...loop.map(e=>e.from[2])),maxZ=Math.max(...loop.map(e=>e.from[2]));
      const y=loop[0].from[1];
      if(loop.every(({from},i)=>{
        const q=loop[(i+1)%loop.length].from;
        return (Math.abs(from[0]-q[0])<eps)!==(Math.abs(from[2]-q[2])<eps);
      }))return {kind:'seat',min:[minX,y+dy,minZ],max:[maxX,y,maxZ]};
    }
    if(previous.length===1&&previous[0].kind==='seat'){
      const b=previous[0], y=loop[0].from[1];
      if(y>=b.max[1]-eps&&y+dy<=b.min[1]+eps&&loop.length>=4&&loop.length<=24&&
         loop.flatMap(e=>e.via?[e.from,e.via]:[e.from]).every(q=>
           q[0]>b.min[0]+eps&&q[0]<b.max[0]-eps&&q[2]>b.min[2]+eps&&q[2]<b.max[2]-eps))
        return {kind:'seat_window',loop,sweep:p.sweep};
    }
  }
  if(!previous.length && loop.length===4 && loop.every(e=>!e.via) && Math.abs(dx)<eps && Math.abs(dy)<eps && dz>eps){
    const points=loop.map(e=>e.from);
    const minX=Math.min(...points.map(q=>q[0])),maxX=Math.max(...points.map(q=>q[0]));
    const minY=Math.min(...points.map(q=>q[1])),maxY=Math.max(...points.map(q=>q[1]));
    const z=points[0][2];
    if(maxX-minX<=eps||maxY-minY<=eps||points.some(q=>Math.abs(q[2]-z)>eps))return;
    const corners=points.map(q=>[q[0],q[1]].map((v,i)=>{
      const lo=i?minY:minX,hi=i?maxY:maxX;
      return Math.abs(v-lo)<eps?0:Math.abs(v-hi)<eps?1:-1;
    }));
    if(corners.some(q=>q.includes(-1))||new Set(corners.map(q=>q.join(','))).size!==4 ||
      corners.some((q,i)=>q.filter((v,j)=>v!==corners[(i+1)%4][j]).length!==1))return;
    return {kind:'trim',min:[minX,minY,z],max:[maxX,maxY,z+dz]};
  }
  if(previous.length===1 && previous[0].kind==='trim' && dx>eps && Math.abs(dy)<eps && Math.abs(dz)<eps){
    const d=diskOf(p);
    if(d && d.axis[0]>1-eps && d.bands.length===1){
      return {kind:'bore',origin:d.zero,radius:d.bands[0].radius,depth:dx};
    }
  }
}

function wire(loop: ProfileLoop, frame: PlaneFrame, offset: number) {
  const world = (p: Vec2) => v3.add(toWorld(frame, p), v3.scale(frame.normal, offset));
  return loop.curves.flatMap((c): Prism['loops'][number] => {
    if (c.kind === 'line') return [{ from: world(c.a) }];
    if (c.kind === 'circle') {
      const sign = Math.sign(loop.area);
      const point = (t: number): Vec3 => world([c.c[0] + c.r * Math.cos(t), c.c[1] + c.r * Math.sin(t)]);
      return [0, 1, 2, 3].map((i) => ({ from: point(sign * i * Math.PI / 2), via: point(sign * (i + 0.5) * Math.PI / 2) }));
    }
    if (c.kind !== 'arc') throw Error('поддерживаются только прямые и круговые дуги');
    const start = Math.atan2(c.start[1] - c.c[1], c.start[0] - c.c[0]);
    const end = Math.atan2(c.end[1] - c.c[1], c.end[0] - c.c[0]);
    const tau = 2 * Math.PI;
    const delta = ((end - start) % tau + tau) % tau;
    const mid = start + (c.ccw ? delta : delta - tau) / 2;
    return [{ from: world(c.start), via: world([c.c[0] + c.r * Math.cos(mid), c.c[1] + c.r * Math.sin(mid)]) }];
  });
}

export function timeline(studio: PartStudioTab) {
  return configuredFeatures(studio).slice(0, studio.rollback ?? studio.features.length);
}

export function prepare(features: Feature[], units: CadDocument['units'], meshOps = false) {
  const ec = makeEvalContext({ units }, {});
  const sketches = new Map<string, { frame: PlaneFrame; regions: ReturnType<typeof computeRegions>; entities: SkEntity[] }>();
  const planes = new Map<string, PlaneFrame>(Object.entries(STD_PLANES));
  const prisms: Prism[] = [];
  const commands: Command[] = [];
  const issues: Issue[] = [];
  const mates: MateResult[] = [];
  let prefix = features.length;
  let priorExtent = 100;
  let stack: AxisStack | undefined;
  const length = (s: string) => evaluate(s, 'length', ec);
  const angle = (s: string) => evaluate(s, 'angle', ec);
  const plane = (ref?: SelRef): PlaneFrame => {
    const frame = ref?.kind === 'plane' ? planes.get(ref.planeId) : undefined;
    if (!frame) throw Error('поддерживаются ссылки на базовые или уже построенные вспомогательные плоскости, не на грани тела');
    return frame;
  };
  function axis(ref?: SelRef): { origin: Vec3; dir: Vec3 } {
    if (ref?.kind === 'plane') { const f = plane(ref); return { origin: f.origin, dir: f.normal }; }
    if (ref?.kind !== 'sketchEntity') throw Error('поддерживаются оси по линии эскиза или нормали плоскости');
    const sk = sketches.get(ref.sketchId);
    const ent = sk?.entities.find((e) => e.id === ref.entityId);
    if (!sk || !ent) throw Error('не найдена ось эскиза');
    const point = (id: string) => {
      const p = sk.entities.find((e) => e.id === id);
      if (p?.type !== 'point') throw Error('не найдена точка оси');
      return toWorld(sk.frame, [p.x, p.y]);
    };
    if (ent.type === 'circle' || ent.type === 'arc') return { origin: point(ent.c), dir: sk.frame.normal };
    if (ent.type !== 'line') throw Error('неподдерживаемая ось эскиза');
    const origin = point(ent.p1);
    const dir = v3.sub(point(ent.p2), origin);
    if (v3.len(dir) < 1e-8) throw Error('нулевая ось');
    return { origin, dir: v3.norm(dir) };
  }
  function profile(ref: SelRef) {
    if (ref.kind !== 'region') throw Error('профиль из грани тела пока не поддерживается');
    const sk = sketches.get(ref.sketchId);
    const region = sk && findRegion(sk.regions, ref.key);
    if (!sk || !region) throw Error('не удалось найти профиль эскиза');
    return { frame: sk.frame, region };
  }
  function prism(ref: SelRef, start: number, end: number): Prism {
    const { frame, region } = profile(ref);
    const depth = end - start;
    const loops = [region.outer, ...region.holes].map((l) => wire(l, frame, start));
    const xs = region.polygon.map((p) => p[0]), ys = region.polygon.map((p) => p[1]);
    const profileSize = Math.hypot(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys));
    const diag = Math.hypot(profileSize, depth);
    if (!Number.isFinite(diag) || Math.abs(depth) < 1e-7 || diag > 1e6 || Math.abs(start) > 1e6)
      throw Error('размер профиля или глубина вне диапазона эксперимента');
    return { loops, sweep: v3.scale(frame.normal, depth), tolerance: Math.max(Math.min(profileSize * 6e-4, 0.025), 1e-4) };
  }
  function addGeometry(index: number, name: string, op: BoolOp, mergeAll: boolean, tools: Tool[]) {
    if(!meshOps && mergeAll && (op==='add'||op==='remove') && tools.length<=6 && tools.length &&
       tools.every(t=>!t.revolution&&!t.prism.csg) && commands.length===1 &&
       commands[0].kind==='geometry' && commands[0].op==='new' && commands[0].tools.length===1 &&
       !commands[0].tools[0].revolution){
      const c=commands[0],base=c.tools[0].prism;
      if((base.slab||base.csg) && (base.csg?.steps.length??0)+tools.length<=16){
        const root=base.csg?.start??base;
        const next={loops:root.loops,sweep:root.sweep,
          tolerance:Math.min(base.tolerance,...tools.map(t=>t.prism.tolerance)),
          csg:{start:root,steps:[...base.csg?.steps??[],...tools.map(({prism})=>({tool:prism,add:op==='add'}))]}};
        commands[0]={...c,index,name,tools:[{prism:next}]};
        const at=prisms.indexOf(base);
        if(at>=0)prisms[at]=next;
        for(const t of tools)for(const l of t.prism.loops)for(const {from,via} of l)
          priorExtent=Math.max(priorExtent,v3.len(from)+v3.len(t.prism.sweep),via?v3.len(via)+v3.len(t.prism.sweep):0);
        stack=undefined;return;
      }
    }
    if (op !== 'new' && !meshOps) throw Error('в Truck B-Rep эта булева операция пока не поддерживается');
    if (op !== 'new' && !mergeAll) throw Error('явная область слияния для выдавливания пока не поддерживается');
    if (!tools.length) throw Error('не выбран профиль');
    for (const t of tools) {
      for (const l of t.prism.loops) for (const { from, via } of l) for (const p of via ? [from, via] : [from]) {
        const origin = t.revolution?.origin ?? t.prism.revolve?.origin;
        const bound = origin ? v3.len(origin) + v3.dist(p, origin) : v3.len(p) + v3.len(t.prism.sweep);
        priorExtent = Math.max(priorExtent, bound);
      }
    }
    commands.push({ kind: 'geometry', index, name, id: features[index].id, op, tools });
    if (op === 'new') prisms.push(...tools.filter(t => !t.revolution).map(t => t.prism));
  }
  function drill(target: Extract<Command,{kind:'geometry'}>, tools: Tool[], index: number, name: string, allowBlind=false) {
    if(target.op!=='new' || target.tools.length!==1 || target.tools[0].revolution ||
       tools.some(t=>t.revolution)) return false;
    const base=target.tools[0].prism;
    const cut=coaxialThroughCut(base,tools.map(t=>t.prism)) ??
      (allowBlind && tools.length===1 ? capPocket(base,tools[0].prism) : undefined);
    if(!cut)return false;
    const at=commands.indexOf(target);
    const i=prisms.indexOf(base);
    if(at<0 || i<0)return false;
    // Keep the original feature/part id. The cut is represented by exact
    // analytic circles in the original extrusion, not a second mesh.
    commands[at]={...target,index,name,tools:[{prism:cut}]};
    prisms[i]=cut;
    stack=undefined;
    return true;
  }
  // For a default-scope cut, plan every affected solid before changing any.
  // Import/transform/composite members are not editable by this fast path.
  function cutIndependentPrisms(tools:Tool[], index:number, name:string):boolean {
    if(!tools.length||tools.some(t=>t.revolution)||!commands.every(c=>
      c.kind==='composite'||c.kind==='geometry'&&c.op==='new'&&c.tools.every(t=>!t.revolution)))return false;
    const steps:{c:Extract<Command,{kind:'geometry'}>;slot:number;at:number;next:Prism}[]=[];
    const consumed=new Set(commands.flatMap(c=>c.kind==='composite'?c.members:[]));
    for(const c of commands)if(c.kind==='geometry'){
      for(const [slot,{prism:base}] of c.tools.entries()){
        const cutters=tools.map(t=>t.prism).filter(p=>!isolated(base,p));
        if(!cutters.length)continue;
        if(consumed.has(`${c.id}.${slot}`))return false;
        const at=prisms.indexOf(base);
        let next=coaxialThroughCut(base,cutters);
        if(!next){
          try {next=editParallelPrism(base,cutters,false);}
          catch {return false;}
        }
        if(!next||at<0)return false;
        steps.push({c,slot,at,next});
      }
    }
    for(const {c,slot,at,next} of steps){
      c.tools[slot]={prism:next};
      c.index=index;c.name=name;prisms[at]=next;
    }
    if(steps.length)stack=undefined;
    return steps.length>0;
  }
  function nativePrisms() {
    const bodies=new Map<string,{c:Extract<Command,{kind:'geometry'}>;tool:Tool;i:number}>();
    for(const c of commands){
      if(c.kind==='geometry'&&c.op==='new')c.tools.forEach((tool,i)=>bodies.set(`${c.id}.${i}`,{c,tool,i}));
      if(c.kind==='composite')for(const member of c.members)bodies.delete(member);
    }
    return bodies;
  }
  for (let i = 0; i < features.length; i++) {
    const f = features[i];
    if (f.suppressed) continue;
    try {
      if (f.type === 'variable') {
        ec.vars[f.params.name] = evaluateTypedVariable(f.params.value, f.params.varType, ec);
      } else if (f.type === 'plane') {
        const p = f.params;
        let frame: PlaneFrame;
        if (p.planeType === 'offset') frame = offsetFrame(plane(p.refs[0]), length(p.offset) * (p.flip ? -1 : 1));
        else if (p.planeType === 'midplane') {
          const a = plane(p.refs[0]), b = plane(p.refs[1]);
          if (Math.abs(v3.dot(a.normal, b.normal)) < 0.999999) throw Error('средняя плоскость требует параллельные опоры');
          frame = offsetFrame(a, v3.dot(v3.sub(b.origin, a.origin), a.normal) / 2);
        } else if (p.planeType === 'lineAngle') {
          const { origin, dir } = axis(p.refs[0]);
          const ref: Vec3 = p.refs[1] ? plane(p.refs[1]).normal : Math.abs(dir[2]) < 0.99 ? [0, 0, 1] : [1, 0, 0];
          let n = v3.sub(ref, v3.scale(dir, v3.dot(ref, dir)));
          if (v3.len(n) < 1e-9) n = frameFromNormal(origin, dir).xDir;
          frame = frameFromNormal(origin, rotateVec(v3.norm(n), dir, angle(p.angle) * (p.flip ? -1 : 1)), dir);
        } else throw Error('поддерживается смещённая, средняя или наклонная плоскость по линии');
        planes.set(f.id, frame);
      } else if (f.type === 'mateConnector') {
        const p = f.params;
        const loc = (ref?: SelRef, inference?: string): PlaneFrame => {
          if(ref?.kind === 'origin')return STD_PLANES.top;
          if(ref?.kind !== 'face')return plane(ref);
          const source=nativePrisms().get(ref.partId);
          const prism=source?.tool.prism;
          const r=prism?.revolve;
          if(!prism || !r?.axisEdge || Math.abs(r.radians-2*Math.PI)>1e-7 || prism.loops.length!==1 ||
             inference && inference!=='default' || ref.sig.type!=='PLANE' || !ref.sig.normal)
            throw Error('поддерживается только опора по плоской круглой крышке тела вращения');
          const ring=prism.loops[0], index=ring.length-2;
          const start=ring[index].from, end=ring[index+1].from;
          const delta=v3.sub(start,end), radius=v3.len(delta), normal=r.direction;
          const max=Math.max(...ring.flatMap(({from,via})=>(via?[from,via]:[from]).map(q=>v3.dot(v3.sub(q,r.origin),normal))));
          const height=v3.dot(v3.sub(end,r.origin),normal), center=v3.add(r.origin,v3.scale(normal,height));
          const area=Math.PI*radius*radius;
          if(radius<=1e-7 || ring[index].via || Math.abs(v3.dot(delta,normal))>1e-7 ||
             Math.abs(height-max)>1e-7 || v3.dist(end,center)>1e-7 ||
             v3.dist(center,ref.sig.center)>1e-5 || v3.dot(normal,ref.sig.normal)<1-1e-7 ||
             Math.abs(area-ref.sig.size)>Math.max(1e-5,area*.003))
            throw Error('закреплённая круглая плоская грань не найдена');
          return frameFromNormal(center,normal);
        };
        if (p.orientFace?.length || p.orientFace2?.length) throw Error('ориентация коннектора по грани пока не поддерживается');
        if (!p.location[0] || p.mode === 'between' && !p.location2?.[0]) throw Error('не задано положение коннектора');
        const base = loc(p.location[0],p.inference);
        const origin = p.mode === 'between' ? v3.lerp(base.origin, loc(p.location2?.[0],p.inference2).origin, 0.5) : base.origin;
        let z = p.primaryAxis[0] ? axis(p.primaryAxis[0]).dir : base.normal;
        const hint = p.secondaryAxis[0] ? axis(p.secondaryAxis[0]).dir : p.primaryAxis[0] || p.location[0]?.kind==='face' ? undefined : base.xDir;
        if (p.flipPrimary) z = v3.neg(z);
        let x = frameFromNormal(origin, z, hint).xDir;
        if (p.reorient === 'x') [z, x] = [x, v3.neg(z)];
        else if (p.reorient === 'y') z = v3.cross(z, x);
        x = v3.norm(rotateVec(x, z, angle(p.rotation)));
        const y = v3.cross(z, x);
        const pos = v3.add(origin, v3.add(v3.scale(x, length(p.dx)), v3.add(v3.scale(y, length(p.dy)), v3.scale(z, length(p.dz)))));
        const frame = { origin: pos, normal: z, xDir: x, yDir: y };
        planes.set(f.id, frame);
        const owner = p.ownerPart?.[0] ?? (p.location[0]?.kind==='face' ? p.location[0] : undefined);
        if (owner?.kind === 'part' || owner?.kind === 'face') mates.push({ featureId: f.id, name: f.name, frame, owner: owner.partId });
      } else if (f.type === 'sketch') {
        const p = f.params;
        const frame = p.plane.kind === 'std' ? planes.get(p.plane.name) : p.plane.kind === 'feature' ? planes.get(p.plane.featureId) : undefined;
        if (!frame) throw Error('не найдена плоскость эскиза или эскиз привязан к грани');
        if (p.patterns?.length || p.entities.some((e) => e.use || !['point', 'line', 'circle', 'arc'].includes(e.type))) {
          // The lab builds solid bodies, not free sketches. An annotation
          // whose downstream features are all suppressed is not a blocker.
          // Keep the rejection if any later live operation mentions this
          // sketch, including an indirect reference through another sketch.
          const referenced = features.slice(i+1).some(later=>
            !later.suppressed && JSON.stringify(later.params).includes(f.id));
          if(!meshOps&&!referenced)continue;
          throw Error('проекции, массивы, сплайны, текст и другие сложные кривые не поддерживаются');
        }
        const { dims, errors } = sketchDims(p, ec);
        if (errors.length) throw Error('не удалось вычислить размер эскиза');
        const solved = p.constraints.length ? solveSketch(p.entities, p.constraints, dims, { analyze: false }) : { entities: p.entities, ok: true };
        if (!solved.ok) throw Error('ограничения эскиза не сошлись');
        sketches.set(f.id, { frame, regions: computeRegions(solved.entities), entities: solved.entities });
      } else if (f.type === 'extrude') {
        const p = f.params;
        if (p.bodyType === 'surface' || p.thin || p.draft) throw Error('тонкие стенки, поверхности и уклон пока не поддерживаются');
        const sign = p.flip ? -1 : 1;
        if ((p.endType === 'throughAll' || p.secondEnd && p.endType2 === 'throughAll')
          && p.op === 'new') throw Error('сквозной режим поддержан только для изменения собственных тел');
        const tools = p.profiles.map((ref): Tool => {
          const { frame } = profile(ref);
          const dir = v3.scale(frame.normal, sign);
          const far = (priorExtent + v3.len(frame.origin) + 1) * 4;
          const toPlane = (ref?: SelRef) => {
            const target = plane(ref);
            const denominator = v3.dot(target.normal, dir);
            if (Math.abs(denominator) < 1e-6) throw Error('целевая плоскость параллельна направлению');
            return v3.dot(v3.sub(target.origin, frame.origin), target.normal) / denominator;
          };
          let start = 0;
          let end: number;
          if (p.endType === 'symmetric') { end = length(p.depth) / 2; start = -end; }
          else {
            end = p.endType === 'blind' ? length(p.depth) : p.endType === 'throughAll' ? far : toPlane(p.upTo[0]);
            if (p.secondEnd) start = p.endType2 === 'blind' ? -length(p.depth2) : p.endType2 === 'throughAll' ? -far : toPlane(p.upTo2[0]);
          }
          const startShift = !p.startOffset ? 0
            : p.startType === 'entity' ? toPlane(p.startEntity?.[0])
            : length(p.startDistance || '0 mm') * (p.startFlip ? -1 : 1);
          if (p.endType !== 'upToFace') end += startShift;
          if (!p.secondEnd || p.endType === 'symmetric' || p.endType2 !== 'upToFace') start += startShift;
          if (!Number.isFinite(start) || !Number.isFinite(end) || Math.abs(start) > 1e6 || Math.abs(end) > 1e6)
            throw Error('недопустимая глубина или смещение');
          return { prism: prism(ref, start * sign, end * sign) };
        });
        if (!meshOps && p.op==='remove' && p.mergeAll) {
          if(commands.length===1 && commands[0].kind==='import' && tools.length===1){
            const prior=commands[0].cuts??[];
            const cut=importedCut(tools[0],prior);
            if(cut&&cut.kind!=='seat'){commands[0].cuts=[...prior,cut];continue;}
          }
          if(commands.length===1 && commands[0].kind==='geometry' && drill(commands[0],tools,i,f.name,true))continue;
          if(commands.length>1&&!p.parts.length&&cutIndependentPrisms(tools,i,f.name))continue;
          if(tools.length===1 && commands.every(c=>c.kind==='geometry'&&c.op==='new')){
            // For a default-scope pocket with multiple live bodies, every
            // other body must be in a disjoint axial slab. Do not ignore a
            // second potential target just because its XY bbox looks small.
            const cutter=tools[0].prism, normal=v3.norm(cutter.sweep);
            const c0=v3.dot(cutter.loops[0][0].from,normal),c1=c0+v3.len(cutter.sweep);
            const candidates: Command[]=[];
            let parallel=true;
            for(const c of commands)if(c.kind==='geometry'){
              for(const t of c.tools){
                const p=t.prism;
                if(t.revolution||p.revolve||v3.len(v3.cross(normal,p.sweep))>1e-7){parallel=false;break;}
                const lo=v3.dot(p.loops[0][0].from,normal),hi=lo+v3.dot(p.sweep,normal);
                if(c1>Math.min(lo,hi)+1e-7&&c0<Math.max(lo,hi)-1e-7)candidates.push(c);
              }
            }
            if(parallel && candidates.length===1 && candidates[0].kind==='geometry' &&
               drill(candidates[0],tools,i,f.name,true))continue;
          }
        }
        if(!meshOps&&p.op==='add'&&p.mergeAll&&commands.length===1&&commands[0].kind==='import'&&tools.length===1){
          const cut=importedCut(tools[0],commands[0].cuts??[]);
          if(cut?.kind==='seat'){commands[0].cuts=[cut];continue;}
        }
        if (!meshOps && p.op === 'add' && p.mergeAll && tools.length === 1 && !tools[0].revolution &&
            commands.every(c => c.kind === 'geometry' && c.op === 'new' && c.tools.every(t => !t.revolution))) {
          const stamp=tools[0].prism;
          const live=[...nativePrisms().values()];
          const candidates=live.filter(({tool})=>!isolated(tool.prism,stamp));
          if(candidates.length===1){
            const {c,tool,i:slot}=candidates[0];
            const joined=joinStampedStem(tool.prism,stamp);
            if(joined){
              const at=prisms.indexOf(tool.prism);
              c.tools[slot]={prism:joined};c.index=i;c.name=f.name;
              if(at>=0)prisms[at]=joined;
              for(const {from} of joined.loops[0])priorExtent=Math.max(priorExtent,v3.len(from)+v3.len(joined.sweep));
              stack=undefined;continue;
            }
          }
        }
        if (!meshOps && p.op === 'add' && p.mergeAll && commands.length === 1 && !tools.some(t => t.revolution)) {
          const a = commands[0];
          const exact = a.kind === 'geometry' && a.op === 'new' && a.tools.length === 1 && !a.tools[0].revolution
            ? addCapPads(a.tools[0].prism, tools.map(t => t.prism)) : undefined;
          if (exact && a.kind === 'geometry') {
            commands[0] = {...a, index: i, name: f.name, tools: [{prism: exact}]};
            prisms[0] = exact;
            for (const pad of exact.pads!.patches)
              for (const {from} of pad.loop) priorExtent = Math.max(priorExtent, v3.len(from) + v3.len(pad.sweep));
            stack = undefined;
            continue;
          }
        }
        if (!meshOps && p.op === 'add' && p.mergeAll && commands.length === 1 && tools.length === 1) {
          const a = commands[0], b = diskOf(tools[0].prism);
          if (a.kind === 'geometry' && a.op === 'new' && a.tools.length === 1 && b) {
            const previous = stack ?? diskOf(a.tools[0].prism);
            const next = previous && unionDisks(previous, b);
            if (next) {
              stack = next;
              const exact = revolveStack(next);
              commands[0] = { ...a, index: i, name: f.name, tools: [{ prism: exact }] };
              prisms[0] = exact;
              priorExtent = Math.max(priorExtent, v3.len(next.zero) + Math.max(...next.bands.map(b => Math.max(Math.abs(b.low), Math.abs(b.high)) + b.radius)));
              continue;
            }
          }
        }
        if(!meshOps && (p.op==='add'||p.op==='remove') && p.mergeAll && commands.length===1 &&
           commands[0].kind==='geometry' && commands[0].op==='new' && commands[0].tools.length===1 &&
           !commands[0].tools[0].revolution && tools.every(t=>!t.revolution)){
          const c=commands[0], base=c.tools[0].prism;
          let edited:Prism|undefined;
          try {
            const t=tools.map(t=>t.prism);
            edited=p.op==='add'?attachOnSlab(base,t):undefined;
            edited??=editParallelPrism(base,t,p.op==='add');
          }
          catch(err){
            if(!(err instanceof Error)||err.message!=='Incompatible slab profile')
              throw Error('точная послойная операция Truck: '+(err instanceof Error?err.message:String(err)));
          }
          if(edited){
            commands[0]={...c,index:i,name:f.name,tools:[{prism:edited}]};
            const at=prisms.indexOf(base);
            if(at>=0)prisms[at]=edited;
            for(const t of tools)for(const l of t.prism.loops)for(const {from,via} of l)
              priorExtent=Math.max(priorExtent,v3.len(from)+v3.len(t.prism.sweep),via?v3.len(via)+v3.len(t.prism.sweep):0);
            stack=undefined;continue;
          }
        }
        addGeometry(i, f.name, p.op, p.mergeAll, tools);
      } else if (f.type === 'revolve') {
        const p = f.params;
        if (p.bodyType === 'surface') throw Error('вращение поверхности пока не поддерживается');
        const ax = axis(p.axis[0]);
        let dir = p.flip ? v3.neg(ax.dir) : ax.dir;
        let sweep = p.revolveType === 'full' ? Math.PI * 2 : angle(p.angle);
        let start = p.revolveType === 'symmetric' ? -sweep / 2 : 0;
        if (p.revolveType === 'two') { const second = angle(p.angle2); start = -second; sweep += second; }
        if (sweep < 0) { dir = v3.neg(dir); sweep = -sweep; start = -start; }
        sweep = Math.min(sweep, Math.PI * 2);
        if (!Number.isFinite(sweep) || sweep < 1e-6) throw Error('недопустимый угол вращения');
        const tools = p.profiles.map((ref): Tool => {
          const { frame, region } = profile(ref);
          if (Math.abs(v3.dot(frame.normal, dir)) > 1e-7 || Math.abs(v3.dot(v3.sub(ax.origin, frame.origin), frame.normal)) > 1e-7)
            throw Error('ось вращения должна лежать в плоскости профиля');
          let radial = v3.norm(v3.cross(frame.normal, dir));
          const input = [region.polygon, ...region.holePolygons];
          const along = (q: Vec2) => v3.sub(toWorld(frame,q), ax.origin);
          const distances = input.flatMap(loop => loop.map(q => v3.dot(along(q), radial)));
          if (distances.some(d => d < -1e-7) && distances.some(d => d > 1e-7)) throw Error('профиль пересекает ось вращения');
          if (distances.some(d => d < -1e-7)) radial = v3.neg(radial);
          if (!meshOps) {
            const onAxis=distances.some(d=>Math.abs(d)<1e-5);
            const turn = (p: Vec3) => v3.add(ax.origin, rotateVec(v3.sub(p, ax.origin), dir, start));
            const pr = prism(ref, 0, 1);
            pr.loops = pr.loops.map(loop => loop.map(s => ({ from: turn(s.from), ...(s.via ? { via: turn(s.via) } : {}) })));
            if(onAxis){
              if(pr.loops.length!==1 || Math.abs(sweep-2*Math.PI)>1e-7)throw Error('поворот по осевой кромке требует полный оборот');
              const ring=pr.loops[0], on=(p:Vec3)=>v3.len(v3.cross(v3.sub(p,ax.origin),dir))<1e-7;
              const axial=ring.map((s,i)=>!s.via&&on(s.from)&&on(ring[(i+1)%ring.length].from)?i:-1).filter(i=>i>=0);
              if(axial.length!==1)throw Error('профиль должен иметь ровно одну замыкающую осевую кромку');
              const n=(axial[0]+1)%ring.length;
              pr.loops=[[...ring.slice(n),...ring.slice(0,n)]];
            }
            pr.revolve = { origin: ax.origin, direction: dir, radians: sweep, ...(onAxis?{axisEdge:true}:{}) };
            return { prism: pr };
          }
          const contours = input.map(loop => loop.map((q): Vec2 => {
            const v = along(q);
            return [Math.max(0, v3.dot(v, radial)), v3.dot(v, dir)];
          }));
          radial = rotateVec(radial, dir, start);
          return { prism: prism(ref, 0, 1), revolution: {
            contours, radial, tangent: v3.cross(dir, radial), axis: dir, origin: ax.origin, degrees: sweep * 180 / Math.PI,
          } };
        });
        addGeometry(i, f.name, p.op, p.mergeAll, tools);
      } else if (f.type === 'hole') {
        const p = f.params;
        if ((p.standard && p.standard !== 'custom') || p.holeType === 'tapped' || !['simple', 'counterbore'].includes(p.style))
          throw Error('поддержаны цилиндрические отверстия и цековки с заданным диаметром, без резьбы и зенковки');
        const through = p.endType === 'throughAll';
        if (!through && Math.abs(angle(p.tipAngle) - Math.PI) > 1e-6) throw Error('глухое отверстие поддерживается только с плоским дном');
        const radius = length(p.diameter) / 2;
        if (!(radius > 1e-6)) throw Error('недопустимый диаметр отверстия');
        const tools = p.points.flatMap((ref): Tool[] => {
          const sk = ref.kind === 'sketchEntity' ? sketches.get(ref.sketchId) : undefined;
          const pt = ref.kind === 'sketchEntity' ? sk?.entities.find(e => e.id === ref.entityId) : undefined;
          if (!sk || pt?.type !== 'point') throw Error('центр отверстия должен быть точкой эскиза');
          const ctr = toWorld(sk.frame, [pt.x, pt.y]);
          const dir = v3.scale(sk.frame.normal, p.flip ? 1 : -1);
          const cylinder = (r: number, depth: number): Tool => {
            if (!(r > 1e-6 && depth > 1e-6 && depth < 1e6)) throw Error('недопустимые размеры отверстия');
            const eps = Math.max(radius * 0.02, 0.01);
            const base = v3.sub(ctr, v3.scale(dir, eps));
            const at = (a: number) => v3.add(base, v3.add(v3.scale(sk.frame.xDir, Math.cos(a) * r), v3.scale(sk.frame.yDir, Math.sin(a) * r)));
            const loop = [0, 1, 2, 3].map((i) => ({ from: at(i * Math.PI / 2), via: at((i + 0.5) * Math.PI / 2) }));
            return { prism: { loops: [loop], sweep: v3.scale(dir, depth + eps), tolerance: Math.max(r * 0.001, 1e-4) } };
          };
          const d = through ? (priorExtent + v3.len(ctr) + 1) * 4 : length(p.depth);
          const result = [cylinder(radius, d)];
          if (p.style === 'counterbore') {
            const r = length(p.cboreDiameter) / 2;
            const h = length(p.cboreDepth);
            if (!(r > radius && h < d)) throw Error('недопустимая цековка');
            result.push(cylinder(r, h));
          }
          return result;
        });
        addGeometry(i, f.name, 'remove', p.scopeAll, tools);
      } else if (f.type === 'shell') {
        const a=commands[0], picking=f.params.faces[0];
        if(meshOps||f.params.outward||f.params.faces.length!==1||picking?.kind!=='face'||
           commands.length!==1||a.kind!=='geometry'||a.op!=='new'||a.tools.length!==1||
           a.tools[0].revolution||picking.partId!==`${a.id}.0`)
          throw Error('поддерживается оболочка одного выпуклого выдавливания с открытой торцевой гранью');
        const result=openPrismShell(a.tools[0].prism,picking,length(f.params.thickness));
        if(!result)throw Error('не удалось точно построить оболочку с выбранной толщиной');
        commands[0]={...a,index:i,name:f.name,tools:[{prism:result}]};
        prisms[0]=result;stack=undefined;
      } else if (f.type === 'fillet' || f.type === 'chamfer') {
        if(!meshOps&&f.type==='chamfer'&&f.params.chamferType==='equal'&&f.params.edges.length){
          const grouped=new Map<string,SelRef[]>();
          for(const e of f.params.edges)if(e.kind==='edge'){
            const l=grouped.get(e.partId)??[];l.push(e);grouped.set(e.partId,l);
          }
          if([...grouped.values()].reduce((n,l)=>n+l.length,0)===f.params.edges.length){
            const bodies=nativePrisms();
            const todo=[...grouped].map(([id,l])=>{
              const source=bodies.get(id);
              const p=source&&!source.tool.revolution?
                capChamfers(source.tool.prism,l,length(f.params.distance)) ??
                tubeChamfers(source.tool.prism,l,id,length(f.params.distance)):undefined;
              return {source,p};
            });
            if(todo.length&&todo.every(x=>x.source&&x.p)){
              for(const {source,p} of todo){
                if(!source||!p)continue;
                const at=prisms.indexOf(source.tool.prism);
                source.c.tools[source.i]={prism:p};
                if(at>=0)prisms[at]=p;
                source.c.index=i;source.c.name=f.name;
              }
              stack=undefined;continue;
            }
          }
        }
        if (!meshOps && commands.length > 1 && f.type === 'fillet' &&
            f.params.filletType !== 'variable' && f.params.crossSection !== 'conic' &&
            f.params.edges.length === 1) {
          const ref=f.params.edges[0];
          if (ref.kind === 'edge' && ref.sig.type === 'CIRCLE') {
            const source=nativePrisms().get(ref.partId);
            const disk=source && !source.tool.revolution && features[source.c.index]?.type === 'extrude'
              ? diskOf(source.tool.prism) : undefined;
            if (source && disk) {
              const result=revolveStack(disk,{refs:[ref],amount:length(f.params.radius),partId:ref.partId,kind:'round'});
              const at=prisms.indexOf(source.tool.prism);
              source.c.tools[source.i]={prism:result};source.c.index=i;source.c.name=f.name;
              if(at>=0)prisms[at]=result;
              stack=undefined;continue;
            }
          }
        }
        if (commands.length !== 1 || commands[0].kind !== 'geometry' || commands[0].op !== 'new'
          || commands[0].tools.length !== 1 || commands[0].tools[0].revolution)
          throw Error('пока поддерживается только обработка рёбер одного простого тела');
        const prior = commands[0];
        if (features[prior.index]?.type !== 'extrude') throw Error('последовательная обработка разных рёбер пока не поддерживается');
        if (f.type === 'fillet' && (f.params.filletType === 'variable' || f.params.crossSection === 'conic'))
          throw Error('переменный радиус и конический профиль не поддерживаются');
        if (f.type === 'chamfer' && f.params.chamferType !== 'equal')
          throw Error('поддерживается только фаска с равными отступами');
        const amount = length(f.type === 'fillet' ? f.params.radius : f.params.distance);
        const partId = `${prior.id}.0`;
        const kind = f.type === 'fillet' ? 'round' : 'chamfer';
        const disk = !meshOps ? stack ?? diskOf(prior.tools[0].prism) : undefined;
        const result = disk && f.params.edges.some(r => r.kind === 'edge' && r.sig.type === 'CIRCLE')
          ? revolveStack(disk, { refs: f.params.edges, amount, partId, kind })
          : treatPrismEdges(prior.tools[0].prism, partId, f.params.edges, amount, kind);
        stack = undefined;
        commands[0] = { ...prior, index: i, name: f.name, tools: [{ prism: result }] };
        prisms[0] = result;
      } else if (f.type === 'import') {
        if (meshOps || f.params.format !== 'step')
          throw Error('STEP доступен только в режиме Truck B-Rep');
        if (!f.params.data || f.params.data.length > 6_666_668) throw Error('STEP пуст или слишком велик для эксперимента');
        commands.push({ kind: 'import', index: i, name: f.name, data: f.params.data, id: f.id, composite: !!f.params.composite });
      } else if(f.type==='compositePart'){
        if(meshOps || !f.params.closed)throw Error('поддерживается только замкнутая композитная деталь Truck B-Rep');
        const live=new Set(nativePrisms().keys());
        for(const c of commands)if(c.kind==='composite'){
          for(const m of c.members)live.delete(m);
          live.add(`${c.id}.0`);
        }
        const consumed=new Set<string>();
        for(const c of commands)if(c.kind==='composite')for(const id of c.members)consumed.add(id);
        const fromImport=(id:string)=>commands.some(c=>{
          if (c.kind!=='import' || !id.startsWith(c.id+'.'))return false;
          const suffix=id.slice(c.id.length+1);
          return c.composite ? suffix==='0' : /^(0|[1-9][0-9]*)$/.test(suffix);
        });
        const members=[...new Set(f.params.parts.map(p=>p.kind==='part'?p.partId:''))];
        if(!members.length || members.some(id=>consumed.has(id) || (!live.has(id) && !fromImport(id))))throw Error('композит требует однозначные построенные детали');
        commands.push({kind:'composite',index:i,id:f.id,name:f.name,members});
      } else if (f.type === 'boolean' || f.type === 'transform') {
        const ids = (rs: SelRef[]) => [...new Set(rs.map(r => {
          if (r.kind !== 'part') throw Error('выбор должен ссылаться на целое тело, не на его грань');
          return r.partId;
        }))];
        if (f.type === 'boolean') {
          const p = f.params;
          const tools = ids(p.tools);
          const targets = ids(p.targets).filter(t => !tools.includes(t));
          if(!meshOps){
            // Preserve explicit target association and all source pads.
            // Never guess the mapping of imported multi-body STEP solids.
            if(p.op==='subtract' && p.keepTools && targets.length && tools.length){
              const bodies=nativePrisms();
              const source=tools.map(id=>bodies.get(id)?.tool);
              const target=targets.map(id=>bodies.get(id));
              if(source.every(t=>t!==undefined) && target.every(t=>t!==undefined)){
                if(target.length===1 && target[0] && drill(target[0].c,source,i,f.name))continue;
                if(source.length===1 && !source[0].revolution && target.length===1 &&
                   target[0] && !target[0].tool.revolution){
                  const t=target[0];
                  const cut=cutAnnulusAtPadTips(t.tool.prism,source[0].prism);
                  if(cut){
                    const at=prisms.indexOf(t.tool.prism);
                    t.c.tools[t.i]={prism:cut};t.c.index=i;t.c.name=f.name;
                    if(at>=0)prisms[at]=cut;
                    stack=undefined;continue;
                  }
                }
                if(target.length===1 && target[0] && !target[0].tool.revolution && source.every(s=>!s.revolution)){
                  const t=target[0];
                  const cut=leadSockets(t.tool.prism,source.map(s=>s.prism));
                  if(cut){
                    const at=prisms.indexOf(t.tool.prism);
                    t.c.tools[t.i]={prism:cut};t.c.index=i;t.c.name=f.name;
                    if(at>=0)prisms[at]=cut;
                    stack=undefined;continue;
                  }
                }
                if(source.every(t=>!t.revolution)){
                  const changed=target.map(t=>t&&!t.tool.revolution?
                    rectThroughCut(t.tool.prism,source.map(x=>x.prism)):undefined);
                  if(changed.every(x=>x!==undefined)){
                    target.forEach((t,j)=>{
                      if(!t)return;
                      const p=changed[j]!;
                      const at=prisms.indexOf(t.tool.prism);
                      t.c.tools[t.i]={prism:p};
                      if(at>=0)prisms[at]=p;
                      t.c.index=i;t.c.name=f.name;
                    });
                    stack=undefined;continue;
                  }
                }
              }
            }
            throw Error('точный вырез Truck пока поддерживает раздельные соосные отверстия на выпуклой призме');
          }
          if (p.op === 'union' || p.op === 'intersect' && !p.keepTools) {
            if (tools.length < 2) throw Error('нужно минимум два тела');
          } else if (!tools.length || !targets.length) throw Error('укажи исходные и целевые тела');
          commands.push({ kind: 'boolean', index: i, name: f.name, id: f.id, op: p.op, tools, targets, keep: p.keepTools });
        } else {
          if(!meshOps) throw Error('эта операция пока поддерживается только в сеточном режиме');
          const p = f.params;
          const parts = ids(p.parts);
          if (!parts.length || p.mode !== 'translateXYZ') throw Error('пока поддержано только смещение XYZ выбранных тел');
          const offset: Vec3 = [length(p.dx), length(p.dy), length(p.dz)];
          if (offset.some(x => !Number.isFinite(x) || Math.abs(x) > 1e6)) throw Error('недопустимое смещение');
          priorExtent += v3.len(offset);
          commands.push({ kind: 'transform', index: i, name: f.name, id: f.id, parts, offset, copy: p.copy });
        }
      } else {
        throw Error(`операция «${f.type}» не поддерживается`);
      }
    } catch (error) {
      prefix = Math.min(prefix, i);
      issues.push({ feature: `${i + 1}. ${f.name}`, reason: String(error instanceof Error ? error.message : error) });
      break;
    }
  }
  return { prefix, prisms, commands, issues, mates };
}

export function demo(depth = '12 mm', hole = false): CadDocument {
  const points: Vec2[] = [[0, 0], [40, 0], [40, 30], [0, 30]];
  const entities: SkEntity[] = points.map(([x, y], i) => ({ type: 'point', id: `p${i}`, x, y }));
  const ents = points.map((_, i) => `l${i}`);
  entities.push(...ents.map((id, i): SkEntity => ({ type: 'line', id, p1: `p${i}`, p2: `p${(i + 1) % points.length}` })));
  if (hole) {
    entities.push({ type: 'point', id: 'center', x: 20, y: 15 }, { type: 'circle', id: 'hole', c: 'center', r: 5 });
    ents.push('hole');
  }
  const sketch: FeatureOf<'sketch'> = { id: 'sketch', type: 'sketch', name: 'Эскиз 40 × 30 мм', params: { ...defaultParams('sketch'), entities } };
  const extrusion: FeatureOf<'extrude'> = { id: 'extrude', type: 'extrude', name: 'Выдавливание', params: { ...defaultParams('extrude'), depth, profiles: [{ kind: 'region', sketchId: sketch.id, key: { ents: ents.sort(), pt: [5, 5] } }] } };
  const studio: PartStudioTab = { id: 'demo', type: 'partStudio', name: hole ? 'Пластина с отверстием' : 'Прямоугольный блок', parts: {}, rollback: null, features: [sketch, extrusion] };
  return { id: 'demo', name: 'Тестовый проект', created: 0, modified: 0, units: { length: 'mm', angle: 'deg' }, tabs: [studio], activeTab: studio.id, version: 1 };
}
