// window.webcad: the agent API inside the running app, plus the client of the dev-server bridge
// (vite.config.ts) that lets command-line agents call it: `npm run agent -- run ops.json`.

import type { Draft } from 'immer';
import * as agentCloud from './cloud';
import type { CadDocument, ConfigInput, DocTab, DrawingTab, Feature, PartStudioTab } from '../core/types';
import { browserSourceOf } from '../drawing/DrawingEditor';
import { drawSheet, sheetFile } from '../drawing/drawingModel';
import { loadPdfFont } from '../export/pdfFont';
import { t } from '../i18n';
import { summarizeDrawing } from './drawing';
import { addReport, isMain, isVersionOp, mergedSummary, sameName, stretches, takeAll, type AnyOp } from './versions';
import { branchFromVersion, createVersion, currentWorkspace, mergeWorkspace, planMerge, switchWorkspace, useVersions } from '../store/versions';
import { buildDerivedSources, sourceUnits } from '../core/derived';
import { derivableVersions, loadVersionSources, versionDocument } from '../store/versionSources';
import { otherDocuments, sourceDocument } from '../store/linkedSources';
import { linkableStudios, makeLink } from '../core/links';
import { kernel } from '../kernel/client';
import { LENGTH_FACTOR } from '../core/expr';
import { activeAssembly, activeStudio, useDoc, withStudio } from '../store/docStore';
import { useEditor, type ViewCommand } from '../store/editorStore';
import * as db from '../store/persistence';
import { exportProjectFile } from '../store/folderStore';
import { ARCHIVE_EXT, JSON_EXT, PROJECT_MIME } from '../core/projectFile';
import { getEngine } from '../viewport/engineRef';
import { buildStudio } from '../assembly/sources';
import { addSubassemblies, applySolve } from '../assembly/mates';
import { expandAssembly, stepAssemblies } from '../assembly/expand';
import { sourceKey } from '../assembly/compose';
import { AgentError, derivedVariant, findDerivedSource, measureModel, queryModel, runOps, summarize, type AgentKernel } from './runner';
import { animateMate, studioSources, summarizeAssembly } from './assembly';
import { useExplode } from '../assembly/explode';
import { requestRebuild, studioPartMeta } from '../store/rebuild';
import { configuredFeatures } from '../core/config';
import { needsDocument, runDocumentOps, type DocumentHost, type DocumentOp } from './document';
import { documentTabs } from './tabs';
import type { AgentOp, AnimateQuery, AssemblySummary, DrawingSummary, Edges, Faces, ModelSummary, Parts, RunReport, VersionOp, VersionsSummary } from './types';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function waitFor(cond: () => boolean, what: string, ms = 15000) {
  const t0 = Date.now();
  while (!cond()) {
    if (Date.now() - t0 > ms) throw new AgentError(`Timed out waiting for ${what}`);
    await sleep(50);
  }
}

function agentKernel(studio: PartStudioTab, doc: CadDocument): AgentKernel {
  // a separate builder key so agent builds never supersede the UI's own rebuilds
  const keyOf = (id: string) => `agent:${id}`;
  const studioKey = keyOf(studio.id);
  const units = doc.units;
  const metaOf = (s: PartStudioTab) => Object.fromEntries(Object.entries(s.parts).map(([id, m]) => [id, { name: m.name, color: m.color, hidden: m.hidden }]));
  const orders = new Map<string,string[]>();
  // Derived parts inherit their source colours, including the automatic palette.
  async function buildSource(s: PartStudioTab, features: Feature[], units: CadDocument['units']) {
    const build = (ids: string[]) => kernel().build(keyOf(s.id), {
      units, features, partMeta:studioPartMeta(s,ids), upTo:features.length, meshless:true,
    });
    const old = orders.get(s.id) ?? [];
    const result = await build(old);
    orders.set(s.id,result.partOrder);
    if (result.partOrder.length !== old.length || result.partOrder.some((id,i) => id !== old[i]))
      await build(result.partOrder);
  }
  return {
    async build(features: Feature[]) {
      await kernel().ready();
      // the Part Studios it derives from first (their own agent builders), the versions among them loaded
      await loadVersionSources(doc, features);
      const fs = await buildDerivedSources(doc, studio.id, features, keyOf, buildSource);
      return kernel().build(studioKey, { units, features: fs, partMeta: metaOf(studio), upTo: fs.length });
    },
    async derivedSource(name, forStudio, names, from) {
      await kernel().ready();
      // a saved version: of this document, or of another one by name
      let versionId: string | undefined;
      const lower = (x: string) => x.toLowerCase();
      const version = from?.version;
      const document = from?.document;
      if (version) {
        const docs = await derivableVersions(doc.id, doc.name);
        const d = document ? (docs.find((x) => x.name === document) ?? docs.find((x) => lower(x.name) === lower(document))) : docs.find((x) => x.docId === doc.id);
        if (!d) throw new AgentError(document ? `No document "${document}" with versions. Documents with versions: ${docs.map((x) => x.name).join(', ') || '(none)'}` : 'This document has no versions');
        const v = d.versions.find((x) => x.name === version) ?? d.versions.find((x) => lower(x.name) === lower(version));
        if (!v) throw new AgentError(`No version "${version}" of ${d.name}. Versions: ${d.versions.map((x) => x.name).join(', ')}`);
        versionId = v.id;
        // with the versions it derives from in turn
        const snap = await versionDocument(v.id);
        if (snap) await loadVersionSources(snap);
      } else if (document) {
        // another document as it is now: its Part Studio copied (the copy goes into the Part Studio with the feature)
        const docs = await otherDocuments(doc.id);
        const d = docs.find((x) => x.name === document) ?? docs.find((x) => lower(x.name) === lower(document));
        if (!d) throw new AgentError(`No other document "${document}". Documents: ${docs.map((x) => x.name).join(', ') || '(none)'}`);
        const src = await sourceDocument(d.id);
        if (!src) throw new AgentError(`The document "${d.name}" is not available`);
        const studios = src.tabs.filter((x): x is PartStudioTab => x.type === 'partStudio');
        const s = studios.find((x) => x.name === name || x.id === name) ?? studios.find((x) => lower(x.name) === lower(name));
        if (!s) throw new AgentError(`No Part Studio "${name}" in ${d.name}. Part Studios: ${studios.map((x) => x.name).join(', ') || '(none)'}`);
        if (!linkableStudios(src, doc.id).includes(s)) throw new AgentError(`"${s.name}" of ${d.name} uses a copy of this document: deriving from it would bring that copy back here`);
        const link = makeLink(src, s.id);
        await loadVersionSources({ tabs: link.tabs });
        versionId = link.id;
        name = s.id;
      }
      const base = findDerivedSource(doc, name, forStudio, versionId);
      // in the configuration chosen for it (its builder: the variant's)
      const { studio: s, configuration } = derivedVariant(base, names, units.length);
      const upTo = s.rollback ?? s.features.length;
      const fs = await buildDerivedSources(doc, s.id, configuredFeatures(s).slice(0, upTo), keyOf, buildSource);
      const res = await kernel().build(keyOf(s.id), { units: sourceUnits(doc, s.id), features: fs, partMeta: metaOf(s), upTo, meshless: true });
      const connectors = s.features.filter((f) => f.type === 'mateConnector').map((f) => ({ id: f.id, name: f.name }));
      const sketches = res.sketches.map((x) => ({ id: x.featureId, name: x.name ?? x.featureId }));
      return { studioId: base.id, name: base.name, parts: res.partList ?? [], connectors, sketches, ...(configuration ? { configuration } : {}) };
    },
    async measure(refs) {
      return (await kernel().measure({ studioKey, refs })).items;
    },
  };
}

/** Part Studios for assemblies are built by the app's own kernel builders (shared with the tabs); the agent's own ops by its key. */
export const browserHost: DocumentHost = {
  kernel: (doc, studio) => agentKernel(studio, doc),
  studio: (doc, studio) => buildStudio(doc, studio),
  // drawings: their views' Part Studios and assemblies built in the worker as the drawing tab builds them
  drawingSource: (doc) => browserSourceOf(doc),
};

/** A version op on the open document, through the app's own versions (as the Versions panel does it); a merge — what it brought. */
async function versionOp(op: VersionOp): Promise<VersionsSummary['merged'] | undefined> {
  const doc = useDoc.getState().doc;
  if (!doc) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
  if (useEditor.getState().editing) throw new AgentError('A feature dialog or sketch is open in the app: finish it first or call cancelEdit()');
  const records = await db.listVersions(doc.id);
  // the app's list of them (it may not have been read yet)
  useVersions.setState({ docId: doc.id, versions: records, loaded: true });
  const versions = records.filter((v) => v.kind === 'version');
  const workspaces = records.filter((v) => v.kind === 'workspace');
  const cur = currentWorkspace(doc);
  const workspace = (name: string) => {
    const w = workspaces.find((x) => x.name === name) ?? workspaces.find((x) => sameName(x.name, name) || (isMain(name) && x.id === `${doc.id}:main`));
    if (!w) throw new AgentError(`No other workspace "${name}". Workspaces: ${[cur.name, ...workspaces.map((x) => x.name)].join(', ')}`);
    return w;
  };
  switch (op.op) {
    case 'version': {
      const name = op.name?.trim() ?? '';
      if (name && versions.some((v) => sameName(v.name, name))) throw new AgentError(`There is a version "${name}" already`);
      await createVersion(name, op.description ?? '');
      return undefined;
    }
    case 'branch': {
      const v = versions.find((x) => x.name === op.from) ?? versions.find((x) => sameName(x.name, op.from));
      if (!v) throw new AgentError(`No version "${op.from}". Versions: ${versions.map((x) => x.name).reverse().join(', ') || '(none)'}`);
      const name = op.name?.trim() ?? '';
      if (name && [cur.name, ...workspaces.map((x) => x.name)].some((x) => sameName(x, name))) throw new AgentError(`There is a workspace "${name}" already`);
      await branchFromVersion(v.id, name);
      return undefined;
    }
    case 'workspace':
      if (sameName(cur.name, op.name) || (isMain(op.name) && cur.id === 'main')) return undefined;
      await switchWorkspace(workspace(op.name).id);
      return undefined;
    case 'merge': {
      const w = workspace(op.from);
      const p = await planMerge(w.id);
      if (!p) throw new AgentError(`The workspace "${w.name}" could not be read`);
      await mergeWorkspace(p.source, p.base, p.plan, takeAll(p.plan), !!p.plan.units);
      return mergedSummary(w.name, p.plan);
    }
  }
}

/** The open document's versions (oldest first) and the workspaces it is not in. */
async function versionsSummary(): Promise<VersionsSummary> {
  const doc = useDoc.getState().doc;
  if (!doc) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
  const records = await db.listVersions(doc.id);
  const ws = currentWorkspace(doc);
  const name = (id?: string) => (id ? records.find((v) => v.id === id)?.name : undefined);
  return {
    workspace: ws.name,
    ...(ws.base ? { base: name(ws.base) ?? ws.base } : {}),
    versions: records
      .filter((v) => v.kind === 'version')
      .reverse()
      .map((v) => ({ name: v.name, ...(v.description ? { description: v.description } : {}), created: new Date(v.created).toISOString() })),
    workspaces: records.filter((v) => v.kind === 'workspace').map((v) => ({ name: v.name, ...(v.base ? { base: name(v.base) ?? v.base } : {}) })),
  };
}

/** The open document's active drawing tab, else its first one (none — it has no drawing). */
const drawingOf = (doc: CadDocument | null, active = false): DrawingTab | undefined =>
  (doc?.tabs.find((t) => t.id === doc.activeTab && t.type === 'drawing') ?? (active ? undefined : doc?.tabs.find((t) => t.type === 'drawing'))) as DrawingTab | undefined;

function current(forEdit = false) {
  const doc = useDoc.getState().doc;
  if (!doc) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
  const studio = activeStudio(doc);
  if (!studio) throw new AgentError('The active tab is not a Part Studio');
  if (forEdit && useEditor.getState().editing)
    throw new AgentError('A feature dialog or sketch is open in the app: finish it first or call cancelEdit()');
  return { doc, studio };
}

const toBase64 = (bytes: Uint8Array) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

const VIEWS = ['front', 'back', 'left', 'right', 'top', 'bottom', 'iso', 'dimetric', 'trimetric'] as const;
type ViewName = (typeof VIEWS)[number] | 'fit';

const HELP = `WebCAD agent API (window.webcad, or \`npm run agent -- call <method> <json args>\` via the dev server).
Methods:
  cloudStatus() / cloudList()       account/queue status; cloud folders and documents (no credentials or signed URLs)
  cloudUpload(idOrName?, options?)   upload local document; options: folderId, asCopy, explicit revision+modified baseline
  cloudUploadFile(project, options?) import a separate library copy and upload it; options: folderId
  cloudDownload(id)                 readonly project file {fileName,mime,base64}, including named versions
  cloudOpen(id)                     safely cache the cloud document and open it
  cloudSync({enabled?,retry?,waitMs?}) request the normal throttled queue; completed is explicit
  cloudCreateFolder(name,parentId?) create a cloud folder
  documents()                       list documents in this browser
  open(idOrName) / create(name)     open or create a document (shows it in the app)
  state()                           tabs (id, name, type, active, usedBy), features, variables, parts, sketch frames — or, on an
                                    assembly tab, its instances (placement, box) and mates (ok or not); on a drawing
                                    tab, its views (places, sizes), dimensions (values), notes, bill of materials
  run(ops, {atomic?})               apply operations as ONE undo step; atomic (default) = nothing changes if a feature fails;
                                    assemblies: {"op":"assembly"}, insert, place, mate, group, relation… ({"op":"studio"} back);
                                    drawings: {"op":"drawing","of":"Part Studio 1"}, view, section, detail, dimension, note, bom;
                                    delete an unused tab by exact name or id: {"op":"deleteTab","name":"Part Studio 1"};
                                    versions (applied at once, in order): version, branch, workspace, merge
  versions()                        the document's versions, its workspace (branch) and the others
  query({faces|edges|parts})        list matching faces / edges with geometry (to design queries)
  measure({faces|edges|parts})      the measure panel: sizes of one; min / max distance, centre to centre, angle of two
  animate({mate, motion?, from?, to?, frames?})
                                    a mate's motion in frames: where the instances that move are (nothing changes)
  feature(name)                     raw feature JSON
  undo() / redo() / cancelEdit()
  view(name)                        iso | top | front | right | … | fit
  section({plane, offset?, flip?})  section view by top | front | right (null = off)
  screenshot({view?, exploded?, amount?})
                                    PNG data URL of the graphics area (an assembly's exploded view by name, 0…1)
  export(format, drawing?)          stl | step | webcad | webcad-archive; a drawing (by name): pdf | svg | dxf
                                    → { fileName, mime, base64 }
Ops reference with examples: docs/agent-api.md in the WebCAD repository.`;

export const webcadApi = {
  version: 1,

  ...agentCloud,
  cloudUpload(idOrName: string | null = null, options: agentCloud.CloudUploadOptions = {}) {
    return agentCloud.cloudUpload(idOrName ?? undefined, options);
  },
  async cloudOpen(id: string) {
    if (useEditor.getState().editing) throw new AgentError('Finish the feature dialog or sketch before opening a cloud document.');
    const result = await agentCloud.cloudOpen(id);
    location.hash = `#/doc/${result.localId}`;
    await waitFor(() => useDoc.getState().doc?.id === result.localId, 'the cloud document to open');
    return result;
  },

  help(): string {
    return HELP;
  },

  async documents() {
    return (await db.listDocuments()).filter((d) => !d.trashed).map((d) => ({ id: d.id, name: d.name, modified: new Date(d.modified).toISOString() }));
  },

  async open(idOrName: string) {
    const docs = (await db.listDocuments()).filter((d) => !d.trashed);
    const d = docs.find((x) => x.id === idOrName) ?? docs.find((x) => x.name === idOrName) ?? docs.find((x) => x.name.toLowerCase() === idOrName.toLowerCase());
    if (!d) throw new AgentError(`No document "${idOrName}". Documents: ${docs.map((x) => x.name).join(', ') || '(none)'}`);
    useEditor.getState().cancelEditing();
    location.hash = `#/doc/${d.id}`;
    await waitFor(() => useDoc.getState().doc?.id === d.id, 'the document to open');
    return { id: d.id, name: d.name };
  },

  async create(name = 'Agent model') {
    const id = await useDoc.getState().createDocument(name);
    location.hash = `#/doc/${id}`;
    await waitFor(() => useDoc.getState().doc?.id === id, 'the new document to open');
    return { id, name };
  },

  async state(): Promise<(ModelSummary | { assembly: AssemblySummary } | { drawing: DrawingSummary }) & { document: { id: string; name: string }; tab: string; tabs:ReturnType<typeof documentTabs> }> {
    const doc = useDoc.getState().doc;
    if (!doc) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
    const info = { document:{ id:doc.id, name:doc.name }, tabs:documentTabs(doc) };
    const dw = drawingOf(doc, true);
    // a drawing tab: its views (places, sizes), dimensions (values), notes, bill of materials
    if (dw) return { ...info, tab:dw.name, drawing: await summarizeDrawing(doc, dw, browserSourceOf(doc)) };
    const asm = activeAssembly(doc);
    if (asm) {
      // an assembly tab: its instances, mates and whether they hold
      const src = addSubassemblies(doc.tabs, asm, await studioSources(doc, browserHost));
      return { ...info, tab:asm.name, assembly: summarizeAssembly(doc, asm, src, applySolve(structuredClone(asm), src)) };
    }
    const { doc: d, studio } = current();
    return { ...info, tab:studio.name, ...(await summarize(studio, d.units, agentKernel(studio, d))) };
  },

  async run(ops: AnyOp[], opts: { atomic?: boolean } = {}): Promise<RunReport> {
    if (!Array.isArray(ops)) throw new AgentError('ops must be an array of operations');
    if (useDoc.getState().readOnly) throw new AgentError('A version of the document is open for viewing in the app: return to the workspace first');
    if (ops.some(isVersionOp)) {
      // the document's ops in stretches between version ops (applied at once, in order: the app's versions and workspaces)
      const out: RunReport = { ok: true, added: [], changed: [], removed: [], failed: [], applied: false };
      let merged: VersionsSummary['merged'];
      for (const s of stretches(ops)) {
        if ('op' in s) {
          try {
            merged = (await versionOp(s.op)) ?? merged;
            out.applied = true;
          } catch (e) {
            return { ...out, ok: false, error: `op #${s.at} (${s.op.op}): ${e instanceof Error ? e.message : String(e)}` };
          }
          continue;
        }
        const r = await webcadApi.run(s.ops, opts);
        addReport(out, r, s.at);
        if (r.applied) out.applied = true;
        if (r.error || !r.ok) return out;
      }
      out.versions = { ...(await versionsSummary()), ...(merged ? { merged } : {}) };
      return out;
    }
    const docOps = ops as DocumentOp[];
    if (needsDocument(docOps)) {
      // assemblies, drawings, several tabs: the whole document, as one undo step
      const doc = useDoc.getState().doc;
      if (!doc) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
      if (useEditor.getState().editing) throw new AgentError('A feature dialog or sketch is open in the app: finish it first or call cancelEdit()');
      const { doc: next, report } = await runDocumentOps(doc, docOps, browserHost);
      if (!report.error && (report.ok || opts.atomic === false)) {
        useDoc.getState().update((d) => {
          d.tabs = next.tabs as Draft<DocTab>[];
          d.activeTab = next.activeTab;
        });
        report.applied = true;
      }
      return report;
    }
    const { doc, studio } = current(true);
    const { studio: next, report } = await runOps(studio, doc.units, ops as AgentOp[], agentKernel(studio, doc));
    if (!report.error && (report.ok || opts.atomic === false)) {
      useDoc.getState().update((d) =>
        withStudio(d, (s) => {
          s.features = next.features as Draft<Feature>[];
          s.rollback = next.rollback;
          s.parts = next.parts;
          if (next.folders) s.folders = next.folders;
          s.hidden = next.hidden;
          s.configuration = next.configuration as Draft<ConfigInput>[] | undefined;
          s.configChoice = next.configChoice;
        }),
      );
      report.applied = true;
    }
    return report;
  },

  /** The open document's versions (oldest first), the workspace it is in and the others. */
  versions(): Promise<VersionsSummary> {
    return versionsSummary();
  },

  async query(q: { faces?: Faces; edges?: Edges; parts?: Parts }) {
    const { doc, studio } = current();
    return queryModel(studio, doc.units, agentKernel(studio, doc), q);
  },

  async measure(q: { faces?: Faces; edges?: Edges; parts?: Parts }) {
    const { doc, studio } = current();
    return measureModel(studio, doc.units, agentKernel(studio, doc), q);
  },

  /** A mate's motion in frames (Onshape Animate): where the instances that move are at each; nothing changes. */
  async animate(q: AnimateQuery) {
    const doc = useDoc.getState().doc;
    if (!doc) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
    return animateMate(doc, browserHost, q);
  },

  feature(name: string): Feature {
    const { studio } = current();
    const f = studio.features.find((x) => x.name === name || x.id === name);
    if (!f) throw new AgentError(`No feature "${name}"`);
    return f;
  },

  undo() {
    useDoc.getState().undo();
    return true;
  },

  redo() {
    useDoc.getState().redo();
    return true;
  },

  cancelEdit() {
    useEditor.getState().cancelEditing();
    return true;
  },

  async view(name: ViewName = 'iso') {
    const cmd: ViewCommand = name === 'fit' ? { kind: 'fit' } : { kind: 'std', view: name };
    if (name !== 'fit' && !VIEWS.includes(name)) throw new AgentError(`Unknown view "${name}": ${VIEWS.join(', ')}, fit`);
    useEditor.getState().view(cmd);
    await sleep(700); // camera animation
    return true;
  },

  /** Section view: plane top | front | right (offset in document units, flip = keep the other side); null turns it off. */
  section(opts: { plane: 'top' | 'front' | 'right'; offset?: number; flip?: boolean } | null) {
    const { doc } = current();
    if (!opts) {
      useEditor.setState({ section: null });
      return true;
    }
    const normals: Record<string, [number, number, number]> = { top: [0, 0, 1], front: [0, -1, 0], right: [1, 0, 0] };
    if (!normals[opts.plane]) throw new AgentError('plane: top | front | right');
    const off = (opts.offset ?? 0) * LENGTH_FACTOR[doc.units.length];
    useEditor.setState({ section: { source: opts.plane, normal: normals[opts.plane], origin: [0, 0, 0], offset: off, flip: !!opts.flip } });
    return true;
  },

  async screenshot(opts: { view?: ViewName; exploded?: string; amount?: number } = {}) {
    // any tab with a graphics area: a Part Studio or an assembly
    const doc = useDoc.getState().doc;
    if (!doc) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
    // wait for the app's own rebuild of the latest edit
    await waitFor(() => !useEditor.getState().building, 'the model to rebuild', 30000);
    // an exploded view of the open assembly, shown for the picture (then as it was)
    const was = useExplode.getState();
    if (opts.exploded !== undefined) {
      const asm = activeAssembly(doc);
      const v = asm?.explodedViews?.find((x) => x.name === opts.exploded) ?? asm?.explodedViews?.find((x) => x.name.toLowerCase() === opts.exploded!.toLowerCase());
      if (!asm || !v) throw new AgentError(asm ? `No exploded view "${opts.exploded}". Exploded views: ${(asm.explodedViews ?? []).map((x) => x.name).join(', ') || '(none)'}` : 'Open an assembly tab first');
      const before = useEditor.getState().build;
      useExplode.setState({ assembly: asm.id, view: v.id, amount: Math.min(1, Math.max(0, opts.amount ?? 1)), pending: null });
      await waitFor(() => useEditor.getState().build !== before, 'the exploded view', 10000);
    }
    try {
      if (opts.view) await webcadApi.view(opts.view);
      const e = getEngine();
      if (!e) throw new AgentError('The graphics area is not visible');
      return e.snapshot();
    } finally {
      if (opts.exploded !== undefined) {
        if (was.view) useExplode.setState({ assembly: was.assembly, view: was.view, amount: was.amount, pending: null });
        else {
          useExplode.setState({ assembly: null, view: null, amount: 1, pending: null });
          requestRebuild();
        }
      }
    }
  },

  async export(format: 'stl' | 'step' | 'webcad' | 'webcad-archive' | 'pdf' | 'svg' | 'dxf' = 'stl', drawing?: string) {
    const open = useDoc.getState().doc;
    if (!open) throw new AgentError('No document is open: call open(idOrName) or create(name) first');
    const safe = open.name.replace(/[^\p{L}\p{N}._ -]+/gu, '_');
    if (format === 'webcad' || format === 'webcad-archive') {
      // the project file with the document's versions and its picture (of the model as the app has built it)
      await waitFor(() => !useEditor.getState().building, 'the model to rebuild', 30000);
      const fileName = `${safe}${format === 'webcad-archive' ? ARCHIVE_EXT : JSON_EXT}`;
      const file = await exportProjectFile(useDoc.getState().doc ?? open, fileName);
      const bytes = typeof file === 'string' ? new TextEncoder().encode(file) : file;
      return { fileName, mime: format === 'webcad-archive' ? PROJECT_MIME : 'application/json', base64: toBase64(bytes) };
    }
    if (format === 'pdf' || format === 'svg' || format === 'dxf') {
      // a drawing: the one named, the active one, else the first
      const dw = drawing !== undefined ? (open.tabs.find((t) => t.type === 'drawing' && (t.name === drawing || t.name.toLowerCase() === drawing.toLowerCase())) as DrawingTab | undefined) : drawingOf(open);
      if (!dw) throw new AgentError(drawing !== undefined ? `No drawing "${drawing}"` : 'The document has no drawing: make one with {"op":"drawing"}');
      // Cyrillic and the like in a PDF: in the embedded font (without it — its service labels in English)
      const font = format === 'pdf' ? await loadPdfFont().catch(() => undefined) : undefined;
      const sheet = await drawSheet(open, dw, browserSourceOf(open), format === 'pdf' && !font ? (key) => key : t);
      const file = sheetFile(sheet, format, dw.drawing.title || dw.name, font);
      const bytes = typeof file.data === 'string' ? new TextEncoder().encode(file.data) : file.data;
      return { fileName: `${safe} — ${dw.name}.${file.ext}`, mime: file.mime, base64: toBase64(bytes) };
    }
    if (format !== 'stl' && format !== 'step') throw new AgentError('format: stl | step | webcad | webcad-archive | pdf | svg | dxf');
    const asm = activeAssembly(open);
    if (asm) {
      // the assembly (STEP: with its product tree), every Part Studio built by the app's kernel
      const src = addSubassemblies(open.tabs, asm, await studioSources(open, browserHost));
      const shown = asm.instances.filter((i) => !i.hidden);
      const res = await kernel().exportFile(
        format === 'step'
          ? { studioKey: '', format, partIds: [], assemblies: stepAssemblies(asm.name, shown, src) }
          : {
              studioKey: '',
              format,
              partIds: [],
              instances: expandAssembly({ ...asm, instances: shown }, src).instances.map((i) => ({ studioKey: sourceKey(i), partId: i.partId, name: i.name, position: i.position, rotation: i.rotation })),
              tolerance: 0.01,
              angularTolerance: 0.2,
            },
      );
      return { fileName: `${safe} — ${asm.name}.${format}`, mime: res.mime, base64: toBase64(res.data) };
    }
    const { doc, studio } = current();
    const k = agentKernel(studio, doc);
    await k.build(configuredFeatures(studio).slice(0, studio.rollback ?? studio.features.length));
    const res = await kernel().exportFile({ studioKey: `agent:${studio.id}`, format, partIds: [], tolerance: 0.01, angularTolerance: 0.2 });
    return { fileName: `${safe}.${format}`, mime: res.mime, base64: toBase64(res.data) };
  },
};

type Api = typeof webcadApi;

declare global {
  interface Window {
    webcad: Api;
  }
}

/** Expose window.webcad and, when served by the WebCAD dev / preview server, answer bridge calls. */
export function installAgentApi() {
  window.webcad = webcadApi;
  void bridgeLoop();
}

/** Short id of this browser tab for the bridge (kept across reloads of the tab). */
function tabId(): string {
  const KEY = 'webcad.agentTab';
  let id = sessionStorage.getItem(KEY);
  if (!id) {
    id = `t${Math.random().toString(36).slice(2, 6)}`;
    sessionStorage.setItem(KEY, id);
  }
  return id;
}

async function bridgeLoop() {
  const base = new URL('__webcad/', document.baseURI);
  const tab = tabId();
  const post = (path: string, body?: unknown) =>
    fetch(new URL(path, base), {
      method: 'POST',
      headers: { 'x-webcad': 'app', 'content-type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  try {
    const r = await post('status');
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return; // static hosting: no bridge
  } catch {
    return;
  }
  for (;;) {
    try {
      const r = await post('poll', { tab, document: useDoc.getState().doc?.name ?? null });
      if (r.status === 204) continue;
      if (!r.ok) {
        await sleep(3000);
        continue;
      }
      const job = (await r.json()) as { id: string; method: string; args?: unknown[] };
      let reply: { id: string; result?: unknown; error?: string };
      try {
        const fn = (webcadApi as Record<string, unknown>)[job.method];
        if (typeof fn !== 'function') throw new AgentError(`Unknown method "${job.method}". ${HELP}`);
        reply = { id: job.id, result: await (fn as (...a: unknown[]) => unknown).apply(webcadApi, job.args ?? []) };
      } catch (e) {
        reply = { id: job.id, error: e instanceof Error ? e.message : String(e) };
      }
      await post('reply', reply);
    } catch {
      await sleep(3000);
    }
  }
}
