import { mayTryTrimmed, retainComplete, TruckAttemptError, type ImportPath } from './truckAttempt';
import { independentImports } from './independentImports';
import { unzipSync } from 'fflate';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { decodeProject, readProject } from '../../../src/core/projectFile';
import type { PartStudioTab, ProjectVersion } from '../../../src/core/types';
import { KernelClient } from '../../../src/kernel/client';
import type { PartMesh, MateResult } from '../../../src/kernel/protocol';
import { demo, prepare, timeline, type Command } from './model';
import { assemblySectionCheck, sectionContours, contourDifference } from './section';
import { groupBodies, truckAssembly, type BodyGroup } from './nativeAssembly';
import { modelTabs, Reference, type ModelTab, type ReferenceResult } from './reference';
import './style.css';

const lab = document.querySelector<HTMLElement>('#lab')!;
// Do not filter the native chooser: iOS Files can disable custom extensions
// in an accept list alongside known types. Validate the file after selection.
lab.innerHTML = `
<header><p class="eyebrow">WEBCAD / ЭКСПЕРИМЕНТ</p><h1>Truck vs OpenCascade</h1>
<p>Просмотр деталей и сборок и сравнение геометрических движков. Файлы читаются только в этом браузере и никуда не отправляются.</p></header>
<section class="controls"><label>Файл WebCAD (.webcad или .webcad.json)<input id="file" type="file"></label>
<label>Деталь или сборка<select id="studio"></select></label>
<label id="demo-mode">Пример<select id="sample"><option value="box">Блок</option><option value="hole">Пластина с круглым отверстием</option></select></label>
<label id="demo-depth">Глубина, мм<input id="depth" type="number" min="0.1" max="10000" step="1" value="12"></label>
<label>Режим<select id="mode"><option value="pair">Оба движка</option><option value="ref">Полная модель · OpenCascade</option><option value="brep" selected>Truck B-Rep</option><option value="mesh">Truck + Manifold (по сетке)</option></select></label>
<button id="run">Сравнить</button><button id="survey" class="secondary" hidden>Замерить все вкладки</button><button id="stop-survey" class="secondary" hidden>Остановить</button><button id="reset" class="secondary">Вернуть пример</button></section>
<p id="status" role="status" aria-live="polite"></p><p><a id="save-step" hidden download>Скачать STEP из Truck</a></p><ul id="issues"></ul>
<details id="survey-results" hidden><summary>Замеры вкладок</summary><div class="bench-scroll"><table><thead><tr>
<th scope="col">Вкладка</th><th scope="col">Геометрия</th><th scope="col">Первый кадр</th><th scope="col">Тёплый кадр</th><th scope="col">Результат</th><th scope="col">Truck B-Rep</th>
</tr></thead><tbody id="survey-rows"></tbody></table></div><p>Первые три колонки времени относятся к OpenCascade. Замер на текущем устройстве. Сборки OpenCascade используют уже подготовленные детали из этой серии. Строка открывает обе модели в одном масштабе. Замеры неполной или отличающейся модели не используются для сравнения скорости.</p></details>
<div class="grid">
 <section><h2>OpenCascade <small>C++ / WASM</small></h2><div id="oc-canvas" class="canvas"></div><pre id="oc-stats"></pre></section>
 <section><h2>Truck <small>Rust / WASM</small></h2><div id="truck-canvas" class="canvas"></div><pre id="truck-stats"></pre></section>
</div>
<footer>Геометрия и отрисовка измеряются отдельно. Не сравнивай время из кэша со временем пересборки. Первый кадр включает подготовку мешей в WebGL, загрузку буферов и ожидание завершения команд отрисовки. Тёплый кадр: медиана трёх повторных кадров. Эти замеры не измеряют появление картинки на дисплее. Для замера одной студии в режиме Truck B-Rep: один прогрев на движок, затем медиана пяти пересборок без кэша. Замер от начала подготовки до получения сетки, без запуска WASM и самого кадра; проверки формы не гарантируют совпадение всей топологии.</footer>`;

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const file = byId<HTMLInputElement>('file'), select = byId<HTMLSelectElement>('studio');
const depth = byId<HTMLInputElement>('depth'), sample = byId<HTMLSelectElement>('sample');
const mode = byId<HTMLSelectElement>('mode');
const run = byId<HTMLButtonElement>('run'), reset = byId<HTMLButtonElement>('reset');
const status = byId('status'), issues = byId('issues');
const survey = byId<HTMLButtonElement>('survey'), stopSurvey = byId<HTMLButtonElement>('stop-survey');
const surveyResults=byId<HTMLDetailsElement>('survey-results'), surveyRows=byId('survey-rows');
let stopping=false;
const saveStep = byId<HTMLAnchorElement>('save-step');
let stepUrl: string | undefined;
const ocStats = byId('oc-stats'), truckStats = byId('truck-stats');
let doc = demo(), isDemo = true;
let tabs: ModelTab[] = [], versions: ProjectVersion[] = [];
let reference: Reference | undefined;
function resetReference() { reference?.dispose(); reference=undefined; }
const nativeCache = new Map<string, Promise<{ parts:PartMesh[]; failures:string[]; mates:MateResult[] }>>();
function currentTab() { return tabs.find(t=>t.id===select.value); }
function labelRun() { run.textContent = mode.value === 'pair' ? 'Показать оба' : currentTab()?.type==='assembly' || mode.value==='ref' ? 'Открыть и замерить' : 'Сравнить'; }
function populate() {
  tabs = modelTabs(doc);
  const selectables = (type:ModelTab['type'],name:string) => {
    const g=document.createElement('optgroup');
    g.label=name;
    g.replaceChildren(...tabs.filter(t=>t.type===type).map(t=>new Option(t.name,t.id)));
    return g;
  };
  const groups=[selectables('partStudio','Part Studio'),selectables('assembly','Сборки')];
  select.replaceChildren(...groups.filter(g=>g.children.length));
  select.value=tabs.some(t=>t.id===doc.activeTab)?doc.activeTab:(tabs[0]?.id??'');
  byId('demo-mode').hidden = byId('demo-depth').hidden = !isDemo;
  run.disabled = !tabs.length;
  survey.hidden = isDemo || !tabs.length;
  surveyResults.hidden = true;
  surveyRows.replaceChildren();
  labelRun();
  const p = tabs.filter(t=>t.type==='partStudio').length, a=tabs.length-p;
  status.textContent = tabs.length ? `${doc.name} · Part Studio: ${p} · Сборки: ${a}.` : 'В файле нет деталей или сборок.';
}
function replaceProject() {
  resetReference();
  nativeCache.clear();
  populate();
}
function loadDemo() {
  file.value = '';
  doc = demo(`${depth.value} mm`, sample.value === 'hole');
  versions = [];
  isDemo = true;
  replaceProject();
}
async function openFile(selected: File) {
  if (selected.size > 50 * 1024 * 1024) throw Error('Файл больше 50 МБ; для лаборатории выбери меньшую копию.');
  const bytes = new Uint8Array(await selected.arrayBuffer());
  // Bound total declared expanded bytes before passing an archive to the app's decoder.
  if (bytes[0] === 0x50 && bytes[1] === 0x4b) {
    let size = 0;
    unzipSync(bytes, { filter(entry) {
      size += entry.originalSize;
      if (size > 100 * 1024 * 1024) throw Error('Архив слишком большой после распаковки.');
      return false;
    } });
  }
  const loaded = decodeProject(bytes);
  if (!loaded || !Array.isArray(loaded.tabs) || !loaded.units) throw Error('Некорректный файл WebCAD.');
  const parsed=readProject(loaded,selected.name);
  doc = parsed.doc;
  versions = parsed.versions;
  isDemo = false;
  mode.value = 'pair';
  replaceProject();
}
file.onchange = async () => {
  const selected = file.files?.[0];
  if (!selected) return;
  lock(true);
  try { clear(); await openFile(selected); }
  catch (error) {
    file.value = '';
    status.textContent = 'Не удалось открыть проект. Выбери файл .webcad или .webcad.json. ' + String(error);
  }
  finally { lock(false); }
};
reset.onclick = () => { clear(); loadDemo(); };
sample.onchange = () => { clear(); loadDemo(); };
select.onchange = mode.onchange = () => { clear();labelRun(); };

type Mesh = { positions: Float32Array; indices?: Uint32Array; normals?: Float32Array; color?: string };
type FrameTimes={first:number;warm:number};
function view(id: string, color: number) {
  const host = byId(id);
  try {
    const renderer = new THREE.WebGLRenderer({ antialias: true });
    renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
    renderer.setClearColor(0x161d29);
    const scene = new THREE.Scene(), model = new THREE.Group();
    const camera = new THREE.PerspectiveCamera(38, 1, 0.01, 1e7);
    camera.position.set(2, -2.6, 1.8);
    camera.up.set(0, 0, 1);
    scene.add(model, new THREE.HemisphereLight(0xffffff, 0x6b8095, 2.4));
    const light = new THREE.DirectionalLight(0xffffff, 2.1);
    light.position.set(2, -1, 4);
    scene.add(light);
    const material = new THREE.MeshStandardMaterial({ color, side: THREE.DoubleSide, roughness: 0.72 });
    host.append(renderer.domElement);
    const controls = new OrbitControls(camera, renderer.domElement);
    const gl=renderer.getContext();
    let fitting=false;
    const draw = () => { if(!fitting)renderer.render(scene, camera); };
    controls.addEventListener('change', draw);
    new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = host;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
      draw();
    }).observe(host);
    const materialByColor = new Map<string,THREE.MeshStandardMaterial>();
    return (parts: Mesh[], shared?: THREE.Box3, measure=false, preserveColor=false):FrameTimes|undefined => {
      const t0=performance.now();
      for (const child of [...model.children]) {
        (child as THREE.Mesh).geometry.dispose();
        model.remove(child);
      }
      for (const part of parts) {
        if (!part.positions.length)continue;
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
        if (part.indices) g.setIndex(new THREE.BufferAttribute(part.indices, 1));
        if (part.normals) g.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3));
        else g.computeVertexNormals();
        let mat=material;
        if(preserveColor&&part.color){
          mat=materialByColor.get(part.color)??material.clone();
          mat.color.set(part.color);
          materialByColor.set(part.color,mat);
        }
        model.add(new THREE.Mesh(g, mat));
      }
      if (shared && !shared.isEmpty()) {
        const c = shared.getCenter(new THREE.Vector3());
        const d = Math.max(shared.getSize(new THREE.Vector3()).length(), 0.01);
        controls.target.copy(c);
        camera.position.copy(c).add(new THREE.Vector3(0.9, -1.2, 0.8).multiplyScalar(d));
        camera.near = d / 1000;
        camera.far = d * 100;
        camera.updateProjectionMatrix();
        fitting=true;
        try {controls.update();} finally {fitting=false;}
      }
      draw();
      if(!measure || !model.children.length || gl.isContextLost())return;
      gl.finish();
      if(gl.isContextLost() || renderer.info.render.triangles===0)return;
      const first=performance.now()-t0, warm=[];
      for(let i=0;i<3;i++){const t=performance.now();draw();gl.finish();warm.push(performance.now()-t);}
      return {first,warm:median(warm)};
    };
  } catch {
    host.textContent = 'WebGL недоступен; численные результаты всё равно появятся ниже.';
    return ():FrameTimes|undefined => undefined;
  }
}
const showOc = view('oc-canvas', 0x85abfb), showTruck = view('truck-canvas', 0x64dfb2);
function clear() {
  if (stepUrl) URL.revokeObjectURL(stepUrl);
  stepUrl = undefined;
  saveStep.hidden = true;
  saveStep.removeAttribute('href');
  issues.replaceChildren();
  ocStats.textContent = truckStats.textContent = '';
  showOc([]);
  showTruck([]);
}
function offerStep(step: string, studio: PartStudioTab, steps: number, total: number) {
  const partial = steps !== total;
  const name = studio.name.replace(/[\\/:*?"<>|\x00-\x1f]+/g, '_') || 'truck-model';
  stepUrl = URL.createObjectURL(new Blob([step], { type: 'application/step' }));
  saveStep.href = stepUrl;
  saveStep.download = `${name}${partial ? `-часть-${steps}-из-${total}` : ''}.step`;
  saveStep.textContent = partial ? `Скачать STEP: только ${steps} из ${total} шагов` : 'Скачать точное тело Truck в STEP';
  saveStep.hidden = false;
}
function lock(busy: boolean) {
  for (const el of [file, select, mode, run, reset, depth, sample, survey]) el.disabled = busy;
  if (!busy) run.disabled = !tabs.length;
}
function note(message: string) { const li = document.createElement('li'); li.textContent = message; issues.append(li); }
function stats(parts: Mesh[]) {
  const box = new THREE.Box3(), point = new THREE.Vector3();
  let tri = 0, volume = 0, area = 0;
  for (const { positions: p, indices: ix } of parts) {
    for (let i = 0; i < p.length; i += 3) box.expandByPoint(point.fromArray(p, i));
    const n = ix?.length ?? p.length / 3;
    tri += n / 3;
    let v = 0;
    const [ox, oy, oz] = p;
    for (let i = 0; i + 2 < n; i += 3) {
      const a = (ix?.[i] ?? i) * 3, b = (ix?.[i+1] ?? i+1) * 3, c = (ix?.[i+2] ?? i+2) * 3;
      const ax = p[a]-ox, ay = p[a+1]-oy, az = p[a+2]-oz;
      const bx = p[b]-ox, by = p[b+1]-oy, bz = p[b+2]-oz;
      const cx = p[c]-ox, cy = p[c+1]-oy, cz = p[c+2]-oz;
      v += (ax*(by*cz-bz*cy) + ay*(bz*cx-bx*cz) + az*(bx*cy-by*cx))/6;
      const ux=bx-ax, uy=by-ay, uz=bz-az, vx=cx-ax, vy=cy-ay, vz=cz-az;
      area += Math.hypot(uy*vz-uz*vy,uz*vx-ux*vz,ux*vy-uy*vx)/2;
    }
    volume += Math.abs(v);
  }
  return { box, tri, volume, area };
}
type WorkerReply = { stage?: string; path?: ImportPath; ready?: true; id?: number; parts?: Float32Array[]; groups?: BodyGroup[]; ms?: number; error?: string; step?: string };
function truckClient(meshOps: boolean) {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const wait = (id?: number, limit = 30_000) => new Promise<WorkerReply>((resolve, reject) => {
    let stage:string|undefined, path:ImportPath|undefined;
    const failure=(description:string)=>new TruckAttemptError(stage?`${description} (${stage})`:description,path);
    const timer = setTimeout(() => { cleanup(); reject(failure(id===undefined?'Тайм-аут запуска Truck':'Тайм-аут построения Truck')); }, limit);
    const cleanup = () => {
      clearTimeout(timer);
      worker.removeEventListener('message', message);
      worker.removeEventListener('error', error);
    };
    const message = (e: MessageEvent<WorkerReply>) => {
      const r = e.data;
      if (r.id !== id) return;
      if(r.stage){stage=r.stage;if(r.path!==undefined)path=r.path;return;}
      cleanup();
      if (r.error) reject(failure(r.error)); else resolve(r);
    };
    const error = (e: ErrorEvent) => { cleanup(); reject(failure(e.message || 'Ошибка воркера Truck')); };
    worker.addEventListener('message', message);
    worker.addEventListener('error', error);
  });
  const ready = wait();
  let id = 0;
  return {
    ready,
    terminate: () => worker.terminate(),
    build: (commands: Command[], trimmed = false) => {
      const promise = wait(++id, 120_000);
      worker.postMessage({ id, type: 'build', commands, meshOps, trimmed });
      return promise;
    },
    step: () => {
      const promise = wait(++id);
      worker.postMessage({ id, type: 'step' });
      return promise;
    },
  };
}
function deadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(Error('Тайм-аут OpenCascade')), ms);
    promise.then(resolve, reject).finally(() => clearTimeout(timer));
  });
}
const median = (samples: number[]) => [...samples].sort((a, b) => a - b)[Math.floor(samples.length / 2)];
const fmt = (n: number, digits = 2) => n.toLocaleString('ru', { maximumFractionDigits: digits, minimumFractionDigits: digits });
function summary(parts: Mesh[], times?: number[]) {
  const s = stats(parts);
  const ms = times?.length ? `${fmt(median(times))} мс (медиана)\n` : '';
  if (!parts.length) return ms + 'Нет тел';
  return ms + `Тел: ${parts.length} · треугольников: ${s.tri}\nГабариты: ${s.box.getSize(new THREE.Vector3()).toArray().map((n) => fmt(n)).join(' × ')} мм\nОбъём по сетке: ≈ ${fmt(s.volume)} мм³`;
}
function frameText(t?:FrameTimes) {
  return t ? `Первый кадр WebGL: ${fmt(t.first)} мс\nТёплый кадр WebGL: ${fmt(t.warm)} мс` : 'Кадр WebGL не замерен';
}
const ms=(n:number)=>`${fmt(n)} мс`;
const brief=(r:ReferenceResult)=> r.wanted!==undefined ? `Видимых экземпляров: ${r.shown} из ${r.wanted}` : `Видимых тел: ${r.parts.length}`;
const warningCount=(r:ReferenceResult)=>r.failures.length+r.missing.length+r.failedMates.length;
function describe(r:ReferenceResult,t?:FrameTimes){
  return `Подготовка геометрии: ${ms(r.prepMs)}${r.cached?' (кэш)':''}\n${brief(r)}\n${frameText(t)}`;
}
function warn(r:ReferenceResult) {
  if (r.missing.length) note(`Не найдены источники экземпляров: ${r.missing.join(', ')}.`);
  if (r.failedMates.length) note(`Не решены сопряжения: ${r.failedMates.join(', ')}.`);
  for (const f of r.failures) note(f);
}
const ref=()=>reference??=new Reference(doc,versions);
function modelBounds(...results: ReferenceResult[]) {
  const box=new THREE.Box3();
  for (const r of results) for (const p of r.parts) for (const v of p.bbox)
    box.expandByPoint(new THREE.Vector3(...v));
  return box;
}
function drawReference(r:ReferenceResult, box=modelBounds(r)) {
  return showOc(r.parts, box, true, true);
}
async function openReference(tab:ModelTab){
  clear();lock(true);
  status.textContent=`${tab.name}: подготовка полной модели в OpenCascade…`;
  try{
    const r=await deadline(ref().build(tab),165_000);
    const frame=drawReference(r);
    ocStats.textContent=describe(r,frame);
    warn(r);
    truckStats.textContent=tab.type==='assembly' ? 'Для сборки Truck выбери режим Truck B-Rep.' : 'Режим просмотра. Для замера Truck выбери режим сравнения.';
    status.textContent=`${tab.name}: ${warningCount(r)?'неполное построение':'открыто'} в OpenCascade.`;
  }catch(e){
    status.textContent=`${tab.name}: не удалось открыть эталонную модель.`;
    note(String(e));
    resetReference();
  }finally{lock(false);}
}
async function buildTruckStudio(tab: PartStudioTab, cache: boolean, wanted?: ReadonlySet<string>) {
  const key = JSON.stringify([tab.id, wanted && [...wanted].sort()]);
  const previous = cache ? nativeCache.get(key) : undefined;
  if (previous) return { ...await previous, cached: true };
  const task = (async () => {
    const features = timeline(tab);
    const check = prepare(features, doc.units, false);
    if (check.issues.length) {
      const issue = check.issues[0];
      throw Error(issue.feature + ': ' + issue.reason);
    }
    if (!check.commands.length) throw Error('Нет твёрдых тел для замера Truck');
    const runCommands = async (commands: typeof check.commands, trimmed=false) => {
      const client = truckClient(false);
      try {
        await client.ready;
        const r = await client.build(commands,trimmed);
        return groupBodies(tab, r.parts ?? [], r.groups ?? []);
      } finally { client.terminate(); }
    };
    async function build(commands: typeof check.commands) {
      try { return await runCommands(commands); }
      catch (error) {
        if (!mayTryTrimmed(error)) throw error;
        // Run the explicit-trim importer in a fresh worker if earlier STEP
        // operations trapped. No stale or Reference-engine data is reused.
        try { return await runCommands(commands,true); }
        catch(fallbackError) { throw Error(String(error)+'; точные STEP-обрезки: '+String(fallbackError)); }
      }
    }
    const independent = independentImports(features, check.commands);
    const failures: string[] = [];
    const parts: Awaited<ReturnType<typeof build>> = [];
    if (independent) {
      // Each independent model owns a worker: a Rust trap cannot invalidate
      // completed siblings or leak half-built parts from the failed one.
      for (const group of independent) {
        if (wanted && !group.some(c => [...wanted].some(id => id.startsWith(c.id + '.')))) continue;
        try { parts.push(...await build(group)); }
        catch(e) { failures.push(group.map(c=>c.name).join(", ") + ': ' + (e instanceof Error ? e.message : String(e))); }
      }
    } else parts.push(...await build(check.commands));
    const ids=new Set(parts.map(p=>p.id));
    return { parts, failures, mates:check.mates.filter(m=>m.owner && ids.has(m.owner)) };
  })();
  if (cache) retainComplete(nativeCache,key,task,result=>result.failures.length===0);
  return { ...await task, cached: false };
}
function drawNative(result: ReferenceResult, box?: THREE.Box3) {
  const meshes = result.parts.map(p => ({ positions: p.positions, color: p.color }));
  return showTruck(meshes, box ?? stats(meshes).box, true, true);
}
async function openTruckAssembly(tab: Extract<ModelTab,{type:'assembly'}>) {
  clear(); lock(true);
  status.textContent = tab.name + ': построение источников в Truck B-Rep…';
  try {
    const r = await truckAssembly(doc, tab, (studio, ids) => buildTruckStudio(studio, true, ids));
    const frame = drawNative(r);
    truckStats.textContent = describe(r, frame);
    warn(r);
    status.textContent = tab.name + (warningCount(r) ? ': неполная сборка в Truck B-Rep.' : ': построено в Truck B-Rep.');
  } catch (e) {
    status.textContent = tab.name + ': ошибка построения Truck.';
    note(String(e));
  } finally { lock(false); }
}
async function buildNativeTab(tab: ModelTab): Promise<ReferenceResult> {
  if (tab.type==='assembly') return truckAssembly(doc, tab, (studio, ids) => buildTruckStudio(studio, true, ids));
  const start=performance.now();
  const r=await buildTruckStudio(tab, true);
  return {...r, parts:r.parts.filter(p=>!p.hidden), prepMs:performance.now()-start,
    missing:[], failedMates:[]};
}
function firstDifference(tab: ModelTab, reference: ReferenceResult, result: ReferenceResult): string | undefined {
    const a=stats(reference.parts), b=stats(result.parts);
    const byId = new Map(result.parts.map(p=>[p.id,p]));
    if (byId.size!==result.parts.length || new Set(reference.parts.map(p=>p.id)).size!==reference.parts.length)
      return 'В сравнении есть повторяющиеся идентификаторы деталей';
    if(!result.parts.length || reference.parts.length!==result.parts.length || a.box.isEmpty() || b.box.isEmpty())
      return 'Результат отличается, время не сравнивается';
    for(const part of reference.parts) {
      const p = byId.get(part.id);
      if(!p) return 'Не совпадают идентификаторы деталей';
      const x=stats([part]), y=stats([p]);
      const size=x.box.getSize(new THREE.Vector3());
      const eps = Math.max(0.02,size.length()*0.002);
      if (x.box.min.distanceTo(y.box.min)>eps || x.box.max.distanceTo(y.box.max)>eps
        || Math.abs(x.volume-y.volume)>Math.max(0.01,x.volume*0.02)
        || Math.abs(x.area-y.area)>Math.max(0.02,x.area*0.02)) return 'Различается геометрия · '+part.name;
      // Check contour locations, not only count. A sampled section is a
      // screening step, not a guarantee about every surface or tolerance.
      const min=x.box.min.toArray(),max=x.box.max.toArray();
      if(tab.type==='assembly'){
        const check=assemblySectionCheck(part,p,min,max,eps);
        if(check==='different')return 'Различаются пробные сечения в сборке · '+part.name;
        if(check==='unverified')return 'Не удалось проверить пробные сечения в сборке · '+part.name;
      } else {
        for(let i=0;i<3;i++){
          const at=min[i]+(max[i]-min[i])*0.487;
          const u=sectionContours(part,i,at),v=sectionContours(p,i,at);
          if(u && v && contourDifference(u,v,eps))return 'Различаются пробные сечения · '+part.name;
        }
      }
    }
}
/** Display only an authored, executable prefix, never as a completed model.
 * It is neither cached nor used as a source for assembly instances. */
async function authoredPrefix(tab: PartStudioTab): Promise<ReferenceResult | undefined> {
  const start=performance.now();
  const features=timeline(tab), plan=prepare(features,doc.units,false);
  if(!plan.issues.length || !plan.commands.length || plan.prefix >= features.length) return;
  const client=truckClient(false);
  try{
    await client.ready;
    const pack=await client.build(plan.commands);
    const parts=groupBodies(tab,pack.parts??[],pack.groups??[]).filter(p=>!p.hidden);
    return { parts, prepMs:performance.now()-start, cached:false, failures:[
      `Показано только начало истории: ${plan.prefix} из ${features.length} шагов.`,
      ...plan.issues.map(i=>i.feature+': '+i.reason),
    ],missing:[],failedMates:[] };
  } finally { client.terminate(); }
}
async function openPair(tab: ModelTab) {
  clear();
  lock(true);
  let oc: ReferenceResult | undefined, truck: ReferenceResult | undefined;
  status.textContent=tab.name+': построение в OpenCascade…';
  try {
    try {
      oc=await deadline(ref().build(tab),165_000);
      ocStats.textContent='Геометрия OpenCascade построена. Ожидается Truck.';
    } catch(e) {
      ocStats.textContent='OpenCascade: '+String(e);
      resetReference();
    }
    status.textContent=tab.name+': построение в Truck B-Rep…';
    try { truck=await buildNativeTab(tab); }
    catch(e) {
      truckStats.textContent='Truck: '+String(e);
      if(tab.type==='partStudio'){
        try { truck=await authoredPrefix(tab); }
        catch(prefixError){ note('Truck: начало модели тоже не построилось: '+String(prefixError)); }
      }
    }
    const box=modelBounds(...[oc,truck].filter((r):r is ReferenceResult=>r!==undefined));
    if (oc) {
      ocStats.textContent=describe(oc,drawReference(oc,box));
      for(const msg of [...oc.failures,...oc.missing,...oc.failedMates]) note('OpenCascade: '+msg);
    }
    if (truck) {
      truckStats.textContent=describe(truck,drawNative(truck,box));
      for(const msg of [...truck.failures,...truck.missing,...truck.failedMates]) note('Truck: '+msg);
    }
    const problem=!oc || !truck || warningCount(oc) || warningCount(truck)
      ? 'Не обе модели построены полностью' : firstDifference(tab,oc,truck);
    status.textContent=tab.name+': '+(problem ? problem+'. Не сравнивай скорость.' : 'обе модели построены и прошли предварительную сверку.');
  } finally { lock(false); }
}
async function surveyTruck(tab:ModelTab,reference:ReferenceResult):Promise<string>{
  try {
    const result=await buildNativeTab(tab);
    if(warningCount(result)) {
      const reason = [...result.failures, ...result.missing, ...result.failedMates];
      return (tab.type === 'assembly' ? brief(result)+' · ' : '')+'Нет полной модели · '+reason.join('; ');
    }
    const problem=firstDifference(tab,reference,result);
    if(problem) return problem;
    const draw=drawNative(result,modelBounds(reference,result));
    return draw ? `Геометрия ${ms(result.prepMs)}${result.cached?' (кэш)':''} · первый ${ms(draw.first)} · тёплый ${ms(draw.warm)}` : 'Построено, кадр не замерен';
  }catch(e){return `Нет полной модели · ${String(e)}`;}
}
function showRow(tab:ModelTab,r?:ReferenceResult,t?:FrameTimes,error?:unknown,truck?:string){
  const row=document.createElement('tr');
  row.dataset.tab=tab.id;
  row.dataset.state=error!==undefined?'error':r&&warningCount(r)?'partial':r?'ok':'waiting';
  const first=document.createElement('th');
  first.scope='row';
  const open=document.createElement('button');
  open.type='button';open.className='secondary bench-link';open.textContent=tab.name;
  open.onclick=()=>{if(run.disabled)return;select.value=tab.id;mode.value='pair';labelRun();void openPair(tab);};
  first.append(open);row.append(first);
  const cells=r?[
    ms(r.prepMs)+(r.cached?' · кэш':''),
    t?ms(t.first):'Нет кадра',t?ms(t.warm):'—',
    brief(r)+(warningCount(r)?` · предупреждений: ${warningCount(r)}`:''),
  ]: ['—','—','—',error!==undefined?String(error):'Ожидает замера'];
  cells.push(truck??'—');
  for(const val of cells){const td=document.createElement('td');td.textContent=val;row.append(td);}
  const old=[...surveyRows.children].find(x=>(x as HTMLElement).dataset.tab===tab.id);
  if(old)old.replaceWith(row);else surveyRows.append(row);
}
stopSurvey.onclick=()=>{stopping=true;stopSurvey.disabled=true;stopSurvey.textContent='Остановка после текущей вкладки…';};
survey.onclick=async()=>{
  if(!tabs.length || isDemo)return;
  clear();lock(true);
  nativeCache.clear();
  resetReference();
  mode.value='pair';labelRun();
  truckStats.textContent='Серия замеров OpenCascade. Truck сравнивается отдельно, без подмены исходных тел.';
  stopping=false;stopSurvey.hidden=false;stopSurvey.disabled=false;stopSurvey.textContent='Остановить';
  surveyResults.hidden=false;surveyResults.open=true;surveyRows.replaceChildren();
  const items=[...tabs];for(const tab of items)showRow(tab);
  let done=0, ok=0;
  try{
    for(const tab of items){
      if(stopping)break;
      select.value=tab.id;
      showTruck([]);
      truckStats.textContent='Ожидает результата';
      status.textContent=`Замер ${done+1} из ${items.length}: ${tab.name} · OpenCascade`;
      await new Promise(r=>setTimeout(r,0));
      try{
        const result=await deadline(ref().build(tab),165_000);
        const frame=drawReference(result);
        showRow(tab,result,frame,undefined,'Проверяется…');
        if(!warningCount(result)&&frame)ok++;
        ocStats.textContent=`${tab.name}\n${describe(result,frame)}`;
        const native=warningCount(result)?'Неполный эталон, нет сравнения':await surveyTruck(tab,result);
        showRow(tab,result,frame,undefined,native);
        truckStats.textContent=native;
      }catch(e){
        showRow(tab,undefined,undefined,e);
        showOc([]);
        ocStats.textContent='';
        resetReference();
      }
      done++;
    }
    status.textContent=`Замерено ${done} из ${items.length}. Полная геометрия и кадр: ${ok}. OpenCascade и Truck показаны отдельно.`;
  }finally{stopSurvey.hidden=true;lock(false);}
};

run.onclick = async () => {
  if (isDemo) {
    if (!Number.isFinite(depth.valueAsNumber) || depth.valueAsNumber < 0.1 || depth.valueAsNumber > 10000) { status.textContent = 'Укажи глубину от 0,1 до 10 000 мм.'; return; }
    loadDemo();
  }
  const studio = currentTab();
  if (!studio) return;
  if (mode.value === 'pair') return openPair(studio);
  if (mode.value === 'ref') return openReference(studio);
  if (studio.type === 'assembly') {
    if (mode.value === 'brep') return openTruckAssembly(studio);
    status.textContent='Сборки доступны в режимах OpenCascade и Truck B-Rep, не в Manifold.'; return;
  }
  clear();
  lock(true);
  status.textContent = 'Инициализация ядер…';
  const meshOps = mode.value === 'mesh';
  let oc: KernelClient | undefined, truck: ReturnType<typeof truckClient> | undefined;
  try {
    const features = timeline(studio);
    const check = prepare(features, doc.units, meshOps);
    if (meshOps && check.commands.some(c => c.kind === 'boolean' || c.kind === 'transform' || c.kind === 'geometry' && (c.op !== 'new' || c.tools.some(t => t.revolution)))) note('Гибрид: Truck строит выдавливания, Manifold выполняет вращения и операции над треугольной сеткой. Это не точная B-Rep и не чистый замер Truck.');
    let supported = check.prefix;
    let commands = check.commands;
    if (check.issues.length) note(check.issues.map(r => `${r.feature}: ${r.reason}.`).join(' '));
    let both = commands.length > 0;
    oc = new KernelClient();
    truck = both ? truckClient(meshOps) : undefined;
    await Promise.all([deadline(oc.ready(), 60_000), truck?.ready]);
    status.textContent = 'Пересборка…';
    let a: PartMesh[] = [], b: Mesh[] = [];
    const at: number[] = [], bt: number[] = [];
    if (truck) {
      try { await truck.build(commands); }
      catch (error) {
        // Recover a verified common prefix instead of showing the full OC model as a Truck result.
        let failure = String(error);
        truck.terminate();
        truck = undefined;
        let lo = 0, hi = commands.length;
        while (lo + 1 < hi) {
          const mid = (lo + hi) >> 1;
          const probe = truckClient(meshOps);
          try { await probe.ready; await probe.build(commands.slice(0, mid)); lo = mid; }
          catch (e) { hi = mid; failure = String(e); }
          finally { probe.terminate(); }
        }
        const blocked = commands[lo];
        note(`Truck остановился на операции ${blocked.index + 1} «${blocked.name}»: ${failure}.`);
        supported = blocked.index;
        commands = commands.slice(0, lo);
        both = lo > 0;
        if (both) { truck = truckClient(meshOps); await truck.ready; await truck.build(commands); }
      }
    }
    let comparable = both;
    const prefix = features.slice(0, supported);
    // Time the same user-visible boundary in both pipelines: start
    // preparing the model -> receive the display mesh in this window.
    // Do not mix a worker-only timer with a wall-clock measurement, or
    // give warm-up advantage to one side. New workspaces bypass OC shape caches;
    // the Truck worker discards its previous Rust model before each build.
    const sampleOC = async (i:number) => {
      const start=performance.now();
      const planned=timeline(studio).slice(0,both?supported:features.length);
      const request={units:doc.units,features:planned,upTo:planned.length,partMeta:{}} as Parameters<KernelClient['build']>[1];
      const r=await deadline(oc!.build(`run-${i}`,request),60_000);
      const elapsed=performance.now()-start;
      a=r.parts;
      if(i>0) at.push(elapsed);
      for(const f of planned){
        const state=r.statuses[f.id];
        if(state && !state.ok) {
          if(i===0 || comparable) note(`OpenCascade / ${f.name}: ${state.error ?? 'ошибка операции'}.`);
          comparable=false;
        }
      }
    };
    const sampleTruck = async (i:number) => {
      if(!truck)return;
      const start=performance.now();
      const planned=prepare(timeline(studio).slice(0,supported),doc.units,meshOps);
      const r=await truck.build(planned.commands);
      const elapsed=performance.now()-start;
      b=meshOps ? (r.parts??[]).map(positions=>({positions}))
        : groupBodies(studio,r.parts??[],r.groups??[]);
      if(i>0) bt.push(elapsed);
    };
    // A worker may have been used above to find the successfully supported
    // history prefix. Destroy it before warm-up so the measured workers both
    // start with one unmeasured rebuild at the same point in the sequence.
    if(truck){
      truck.terminate();
      truck=truckClient(meshOps);
      await truck.ready;
    }
    await sampleOC(0);
    await sampleTruck(0);
    const roughMatch = (left: ReturnType<typeof stats>, right: ReturnType<typeof stats>) => {
      const eps=Math.max(0.02,left.box.getSize(new THREE.Vector3()).length()*0.002);
      return a.length===b.length && !left.box.isEmpty() && !right.box.isEmpty()
        && left.box.min.distanceTo(right.box.min) <= eps && left.box.max.distanceTo(right.box.max) <= eps
        && Math.abs(left.volume-right.volume) <= Math.max(0.01,left.volume*0.02)
        && Math.abs(left.area-right.area) <= Math.max(0.02,left.area*0.02);
    };
    const left = stats(a), right = stats(b);
    if(comparable && !roughMatch(left,right)){
      comparable=false;
      note('Результаты отличаются по телам, габаритам, объёму или площади сетки. Не сравнивай их как эквивалентные.');
    }
    if (comparable && a.length === 1 && b.length === 1) {
      const names = ['X', 'Y', 'Z'];
      const mins = left.box.min.toArray(), maxs = left.box.max.toArray();
      const passed: string[] = [];
      for (let axis = 0; axis < 3; axis++) {
        const commonMin = Math.max(mins[axis], right.box.min.toArray()[axis]);
        const commonMax = Math.min(maxs[axis], right.box.max.toArray()[axis]);
        if (commonMax - commonMin < 0.01) continue;
        for (const fraction of [0.487, 0.439]) {
          const plane = commonMin + fraction * (commonMax - commonMin);
          const al = sectionContours(a[0], axis, plane), bl = sectionContours(b[0], axis, plane);
          if (al === undefined || bl === undefined) continue;
          if (contourDifference(al,bl,Math.max(0.02,left.box.getSize(new THREE.Vector3()).length()*0.002))) {
            comparable = false;
            note(`В сечении ${names[axis]} = ${fmt(plane)} мм отличаются контуры: OpenCascade ${al.length}, Truck ${bl.length}. Замеры скрыты.`);
          } else passed.push(names[axis]);
          break;
        }
      }
      if (comparable && passed.length) note(`Пробные сечения совпали: ${passed.join(', ')}. Это не заменяет проверку размеров.`);
    }
    if(both && comparable && supported===features.length){
      for(let i=1;i<=5;i++){
        if(i%2){await sampleTruck(i);await sampleOC(i);}
        else{await sampleOC(i);await sampleTruck(i);}
        if(!roughMatch(stats(a),stats(b))){
          comparable=false;
          note('Геометрия разошлась при повторной пересборке. Замеры скрыты.');
        }
        if(!comparable)break;
      }
      if(comparable) note('Замер пересборки: один прогрев на движок, медиана пяти повторов. От подготовки модели до получения сетки, кадры отдельно.');
    }
    const frame=stats(a).box.union(stats(b).box);
    const ocFrame=showOc(a,frame,true), truckFrame=showTruck(b,frame,true);
    ocStats.textContent = summary(a, comparable ? at : undefined)+'\n'+frameText(ocFrame);
    truckStats.textContent = both ? summary(b, comparable ? bt : undefined)+'\n'+frameText(truckFrame) : 'Нет сравнимых тел. См. ограничения выше.';
    status.textContent = !both ? 'Truck не построил тело из поддерживаемого начала истории. Слева обычный результат OpenCascade.' :
      supported < features.length ? `В обоих движках построено только начало истории: ${prefix.length} из ${features.length} шагов. Полной совместимости нет.` :
      comparable ? 'Построены обе модели. Можно вращать и приближать каждую.' : 'Модели построены, но численное сравнение не прошло проверку.';
    const exportVerified = commands.every(c => c.kind === 'geometry' && c.tools.every(t => !t.prism.revolve && !t.prism.pocket && !t.prism.slots && !t.prism.slab && !t.prism.csg && !t.prism.pads && !t.prism.bevel));
    if (!meshOps && comparable && truck && !exportVerified) {
      note('Truck хранит тело с поверхностями. Экспорт STEP отключён для вращений, импортированных тел и глухих карманов: обратный импорт пока не гарантирует ту же геометрию.');
    }
    if (!meshOps && comparable && truck && exportVerified) {
      try {
        const { step } = await truck.step();
        if (!step?.startsWith('ISO-10303-21;')) throw Error('Truck не вернул STEP-геометрию.');
        offerStep(step, studio, supported, features.length);
      } catch (e) {
        note(`Модель построена, но экспорт STEP не удался: ${String(e)}`);
      }
    }
  } catch (error) { status.textContent = 'Эксперимент остановился: ' + String(error); }
  finally { oc?.dispose(); truck?.terminate(); lock(false); }
};
loadDemo();
