import { unzipSync } from 'fflate';
import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { decodeProject } from '../../../src/core/projectFile';
import type { PartStudioTab } from '../../../src/core/types';
import { KernelClient } from '../../../src/kernel/client';
import type { PartMesh } from '../../../src/kernel/protocol';
import { demo, prepare, timeline, type Command } from './model';
import { sectionLoops } from './section';
import './style.css';

const lab = document.querySelector<HTMLElement>('#lab')!;
// Do not filter the native chooser: iOS Files can disable custom extensions
// in an accept list alongside known types. Validate the file after selection.
lab.innerHTML = `
<header><p class="eyebrow">WEBCAD / ЭКСПЕРИМЕНТ</p><h1>Truck vs OpenCascade</h1>
<p>Сравнение двух ядер на одном Part Studio. Файлы читаются только в этом браузере и никуда не отправляются.</p></header>
<section class="controls"><label>Файл WebCAD (.webcad или .webcad.json)<input id="file" type="file"></label>
<label>Part Studio<select id="studio"></select></label>
<label id="demo-mode">Пример<select id="sample"><option value="box">Блок</option><option value="hole">Пластина с круглым отверстием</option></select></label>
<label id="demo-depth">Глубина, мм<input id="depth" type="number" min="0.1" max="10000" step="1" value="12"></label>
<label>Операции над телами<select id="mode"><option value="brep">Truck B-Rep</option><option value="mesh">Truck + Manifold (по сетке)</option></select></label>
<button id="run">Сравнить</button><button id="reset" class="secondary">Вернуть пример</button></section>
<p id="status" role="status" aria-live="polite"></p><p><a id="save-step" hidden download>Скачать STEP из Truck</a></p><ul id="issues"></ul>
<div class="grid">
 <section><h2>OpenCascade <small>C++ / WASM</small></h2><div id="oc-canvas" class="canvas"></div><pre id="oc-stats"></pre></section>
 <section><h2>Truck <small>Rust / WASM</small></h2><div id="truck-canvas" class="canvas"></div><pre id="truck-stats"></pre></section>
</div>
<footer>Габариты и объём не подтверждают совпадение отверстий, кромок и топологии. Замер: медиана 3 пересборок без кэша после прогрева. Не включает загрузку WASM и отрисовку. Время включает подготовку эскизов и сетку; набор выходных данных и алгоритмы сетки у ядер различаются. Это не прогноз скорости всей программы.</footer>`;

const byId = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const file = byId<HTMLInputElement>('file'), select = byId<HTMLSelectElement>('studio');
const depth = byId<HTMLInputElement>('depth'), sample = byId<HTMLSelectElement>('sample');
const mode = byId<HTMLSelectElement>('mode');
const run = byId<HTMLButtonElement>('run'), reset = byId<HTMLButtonElement>('reset');
const status = byId('status'), issues = byId('issues');
const saveStep = byId<HTMLAnchorElement>('save-step');
let stepUrl: string | undefined;
const ocStats = byId('oc-stats'), truckStats = byId('truck-stats');
let doc = demo(), isDemo = true;
let studios: PartStudioTab[] = [];
function populate() {
  studios = doc.tabs.filter((tab): tab is PartStudioTab => tab.type === 'partStudio');
  select.replaceChildren(...studios.map((s) => new Option(s.name, s.id)));
  const active = doc.tabs.find((tab) => tab.id === doc.activeTab);
  if (active?.type === 'partStudio') select.value = active.id;
  else {
    // An assembly often lists imported catalog parts first. Prefer a studio
    // with editable geometry so the initial selection can be compared.
    const firstSketch = studios.find((studio) =>
      timeline(studio).find((f) => !f.suppressed && f.type !== 'variable')?.type === 'sketch');
    if (firstSketch) select.value = firstSketch.id;
  }
  byId('demo-mode').hidden = byId('demo-depth').hidden = !isDemo;
  run.disabled = !studios.length;
  status.textContent = studios.length
    ? active?.type === 'assembly'
      ? `${doc.name}: файл открыт. Активная вкладка — сборка «${active.name}». Для сравнения движков выбери отдельную вкладку Part Studio; сборка здесь не перестраивается.`
      : `${doc.name}: ${studios.length} Part Studio. Сборки и чертежи не сравниваются.`
    : 'В файле нет Part Studio.';
}
function loadDemo() {
  file.value = '';
  doc = demo(`${depth.value} mm`, sample.value === 'hole');
  isDemo = true;
  populate();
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
  doc = loaded;
  isDemo = false;
  populate();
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
select.onchange = mode.onchange = clear;

type Mesh = { positions: Float32Array; indices?: Uint32Array; normals?: Float32Array };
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
    const draw = () => renderer.render(scene, camera);
    controls.addEventListener('change', draw);
    new ResizeObserver(() => {
      const { clientWidth: w, clientHeight: h } = host;
      renderer.setSize(w, h);
      camera.aspect = w / Math.max(h, 1);
      camera.updateProjectionMatrix();
      draw();
    }).observe(host);
    return (parts: Mesh[], shared?: THREE.Box3) => {
      for (const child of [...model.children]) {
        (child as THREE.Mesh).geometry.dispose();
        model.remove(child);
      }
      for (const part of parts) {
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.BufferAttribute(part.positions, 3));
        if (part.indices) g.setIndex(new THREE.BufferAttribute(part.indices, 1));
        if (part.normals) g.setAttribute('normal', new THREE.BufferAttribute(part.normals, 3));
        else g.computeVertexNormals();
        model.add(new THREE.Mesh(g, material));
      }
      if (shared && !shared.isEmpty()) {
        const c = shared.getCenter(new THREE.Vector3());
        const d = Math.max(shared.getSize(new THREE.Vector3()).length(), 0.01);
        controls.target.copy(c);
        camera.position.copy(c).add(new THREE.Vector3(0.9, -1.2, 0.8).multiplyScalar(d));
        camera.near = d / 1000;
        camera.far = d * 100;
        camera.updateProjectionMatrix();
        controls.update();
      }
      draw();
    };
  } catch {
    host.textContent = 'WebGL недоступен; численные результаты всё равно появятся ниже.';
    return () => {};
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
  for (const el of [file, select, mode, run, reset, depth, sample]) el.disabled = busy;
  if (!busy) run.disabled = !studios.length;
}
function note(message: string) { const li = document.createElement('li'); li.textContent = message; issues.append(li); }
function stats(parts: Mesh[]) {
  const box = new THREE.Box3(), point = new THREE.Vector3();
  let tri = 0, volume = 0;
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
    }
    volume += Math.abs(v);
  }
  return { box, tri, volume };
}
type WorkerReply = { ready?: true; id?: number; parts?: Float32Array[]; ms?: number; error?: string; step?: string };
function truckClient(meshOps: boolean) {
  const worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  const wait = (id?: number) => new Promise<WorkerReply>((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(Error('Truck не ответил за 30 секунд')); }, 30_000);
    const cleanup = () => {
      clearTimeout(timer);
      worker.removeEventListener('message', message);
      worker.removeEventListener('error', error);
    };
    const message = (e: MessageEvent<WorkerReply>) => {
      const r = e.data;
      if (r.id !== id) return;
      cleanup();
      if (r.error) reject(Error(r.error)); else resolve(r);
    };
    const error = (e: ErrorEvent) => { cleanup(); reject(Error(e.message || 'Ошибка воркера Truck')); };
    worker.addEventListener('message', message);
    worker.addEventListener('error', error);
  });
  const ready = wait();
  let id = 0;
  return {
    ready,
    terminate: () => worker.terminate(),
    build: (commands: Command[]) => {
      const promise = wait(++id);
      worker.postMessage({ id, type: 'build', commands, meshOps });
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
run.onclick = async () => {
  if (isDemo) {
    if (!Number.isFinite(depth.valueAsNumber) || depth.valueAsNumber < 0.1 || depth.valueAsNumber > 10000) { status.textContent = 'Укажи глубину от 0,1 до 10 000 мм.'; return; }
    loadDemo();
  }
  const studio = studios.find((s) => s.id === select.value);
  if (!studio) return;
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
    for (let i = 0; i < (both ? 3 : 1); i++) {
      const ocFeatures = both ? prefix : features;
      const request = { units: doc.units, features: ocFeatures, upTo: ocFeatures.length, partMeta: {} } as Parameters<KernelClient['build']>[1];
      const aResult = await deadline(oc.build(`run-${i}`, request), 60_000);
      a = aResult.parts;
      if (i === 0) {
        for (const f of ocFeatures) {
          const r = aResult.statuses[f.id];
          if (r && !r.ok) { comparable = false; note(`OpenCascade / ${f.name}: ${r.error ?? 'ошибка операции'}.`); }
        }
      }
      if (i || !both) at.push(aResult.timeMs);
      if (truck) {
        const t = performance.now();
        const p = prepare(prefix, doc.units, meshOps);
        const prep = performance.now() - t;
        const r = await truck.build(p.commands);
        b = (r.parts ?? []).map((positions) => ({ positions }));
        bt.push(prep + (r.ms ?? 0));
      }
    }
    // The first OC build warms up its worker; measure one more to keep three timed samples.
    if (both && comparable) {
      const request = { units: doc.units, features: prefix, upTo: prefix.length, partMeta: {} } as Parameters<KernelClient['build']>[1];
      at.push((await deadline(oc.build('run-last', request), 60_000)).timeMs);
    }
    const left = stats(a), right = stats(b);
    const frame = left.box.clone().union(right.box);
    showOc(a, frame); showTruck(b, frame);
    if (comparable && (a.length !== b.length || left.box.isEmpty() || right.box.isEmpty() ||
        left.box.min.distanceTo(right.box.min) > Math.max(0.02, left.box.getSize(new THREE.Vector3()).length() * 0.002) ||
        left.box.max.distanceTo(right.box.max) > Math.max(0.02, left.box.getSize(new THREE.Vector3()).length() * 0.002) ||
        Math.abs(left.volume - right.volume) > Math.max(0.01, left.volume * 0.02))) {
      comparable = false;
      note('Результаты отличаются по телам, габаритам или объёму сетки. Не сравнивай их как эквивалентные.');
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
          const al = sectionLoops(a[0], axis, plane), bl = sectionLoops(b[0], axis, plane);
          if (al === undefined || bl === undefined) continue;
          if (al !== bl) {
            comparable = false;
            note(`В сечении ${names[axis]} = ${fmt(plane)} мм разное число контуров: OpenCascade ${al}, Truck ${bl}. Замеры скрыты.`);
          } else passed.push(names[axis]);
          break;
        }
      }
      if (comparable && passed.length) note(`Число контуров в пробных сечениях совпало: ${passed.join(', ')}. Это не заменяет проверку размеров.`);
    }
    ocStats.textContent = summary(a, comparable ? at : undefined);
    truckStats.textContent = both ? summary(b, comparable ? bt : undefined) : 'Нет сравнимых тел. См. ограничения выше.';
    status.textContent = !both ? 'Truck не построил тело из поддерживаемого начала истории. Слева обычный результат OpenCascade.' :
      supported < features.length ? `В обоих движках построено только начало истории: ${prefix.length} из ${features.length} шагов. Полной совместимости нет.` :
      comparable ? 'Построены обе модели. Можно вращать и приближать каждую.' : 'Модели построены, но численное сравнение не прошло проверку.';
    const exportVerified = commands.every(c => c.kind === 'geometry' && c.tools.every(t => !t.prism.revolve));
    if (!meshOps && comparable && truck && !exportVerified) {
      note('Truck хранит тело с поверхностями. Экспорт STEP отключён для вращений и импортированных тел: обратный импорт пока не гарантирует ту же геометрию.');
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
