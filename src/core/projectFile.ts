import { unzipSync, zipSync } from 'fflate';
import type { CadDocument, ProjectVersion } from './types';
import { docId } from './ids';

export const ARCHIVE_EXT = '.webcad';
export const JSON_EXT = '.webcad.json';
export const PROJECT_MIME = 'application/zip';
const MANIFEST = 'project.json';
const PREVIEW = 'preview.webp';
const decoder = new TextDecoder('utf-8', { fatal: true });

type Project = CadDocument & { versions?: ProjectVersion[]; workspaces?: ProjectVersion[]; thumbnail?: string };
type ObjectValue = Record<string, unknown>;

export const projectExtension = (name: string) =>
  name.toLowerCase().endsWith(JSON_EXT) ? JSON_EXT : name.toLowerCase().endsWith(ARCHIVE_EXT) ? ARCHIVE_EXT : undefined;
export const projectTitle = (name: string) => name.replace(/(?:\.webcad(?:\.json)?|\.json)$/i, '');

export function bytesOfBase64(data: string): Uint8Array<ArrayBuffer> {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < bytes.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

export function base64Of(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(binary);
}

export function projectData(doc: CadDocument, versions: ProjectVersion[] = [], thumbnail?: string): Project {
  const named = versions.filter((v) => v.kind !== 'workspace');
  const workspaces = versions.flatMap(({ kind, ...w }) => (kind === 'workspace' ? [w] : []));
  return { ...doc, ...(named.length ? { versions: named } : {}), ...(workspaces.length ? { workspaces } : {}), ...(thumbnail ? { thumbnail } : {}) };
}

export function projectText(doc: CadDocument, versions: ProjectVersion[] = [], thumbnail?: string): string {
  return JSON.stringify(projectData(doc, versions, thumbnail), null, 1);
}

export function readProject(raw: unknown, title: string): { doc: CadDocument; versions: ProjectVersion[]; thumbnail?: string } {
  const { versions, workspaces, thumbnail, ...doc } = (raw ?? {}) as Project;
  if (!raw || typeof raw !== 'object' || !Array.isArray(doc.tabs) || !doc.units) throw new Error('Invalid project file');
  const now = Date.now();
  return {
    doc: { ...doc, id: typeof doc.id === 'string' && doc.id ? doc.id : docId(), name: doc.name || title, created: doc.created ?? now, modified: doc.modified ?? now, version: 1 },
    versions: [...(Array.isArray(versions) ? versions : []), ...(Array.isArray(workspaces) ? workspaces.map((w) => ({ ...w, kind: 'workspace' as const })) : [])],
    ...(typeof thumbnail === 'string' && thumbnail.startsWith('data:image/') ? { thumbnail } : {}),
  };
}

const isArchive = (bytes: Uint8Array) => bytes[0] === 0x50 && bytes[1] === 0x4b;

/** Walk the entire project, including snapshots and embedded source documents. */
function mapAttachments(value: unknown, map: (params: ObjectValue) => ObjectValue): unknown {
  if (Array.isArray(value)) return value.map((v) => mapAttachments(v, map));
  if (!value || typeof value !== 'object') return value;
  const obj = value as ObjectValue;
  if (obj.type === 'import' && obj.params && typeof obj.params === 'object') return { ...obj, params: map(obj.params as ObjectValue) };
  return Object.fromEntries(Object.entries(obj).map(([k, v]) => [k, mapAttachments(v, map)]));
}

export function archiveProject(raw: Project, preview?: Uint8Array): Uint8Array<ArrayBuffer> {
  const { thumbnail, ...project } = raw;
  const files: Record<string, Uint8Array | [Uint8Array, { level: 0 }]> = {};
  const resources = new Map<string, string>();
  const bytes = preview ?? (thumbnail?.startsWith('data:image/webp;base64,') ? bytesOfBase64(thumbnail.split(',')[1]) : undefined);
  if (thumbnail && !bytes) throw new Error('Project preview must be converted to WebP');
  if (bytes) files[PREVIEW] = [bytes, { level: 0 }];
  const document = mapAttachments(project, (params) => {
    const data = params.data;
    if (typeof data !== 'string' || !data || (params.format !== 'step' && params.format !== 'stl')) return params;
    const key = data.replace(/\s+|=+$/g, '');
    let resource = resources.get(key);
    if (!resource) {
      resource = `geometry/${resources.size + 1}.${params.format}`;
      resources.set(key, resource);
      files[resource] = bytesOfBase64(data);
    }
    return { ...params, data: { resource } };
  });
  files[MANIFEST] = new TextEncoder().encode(JSON.stringify({ format: 'webcad', version: 1, document, ...(bytes ? { preview: PREVIEW } : {}) }));
  return new Uint8Array(zipSync(files));
}

/** Decode the archive back to the same in-memory JSON used by legacy documents and the CAD kernel. */
export function decodeProject(bytes: Uint8Array): Project {
  if (!isArchive(bytes)) return JSON.parse(decoder.decode(bytes));
  const files = unzipSync(bytes, { filter: ({ name }) => name === MANIFEST || name === PREVIEW || /^geometry\/\d+\.(step|stl)$/.test(name) });
  if (!files[MANIFEST]) throw new Error('Missing WebCAD project manifest');
  const manifest = JSON.parse(decoder.decode(files[MANIFEST]));
  if (manifest?.format !== 'webcad' || manifest.version !== 1) throw new Error('Unsupported WebCAD project format');
  const decoded = new Map<string, string>();
  const project = mapAttachments(manifest.document, (params) => {
    if (!params.data || typeof params.data !== 'object') return params;
    const { resource } = params.data as ObjectValue;
    if (typeof resource !== 'string' || !/^geometry\/\d+\.(step|stl)$/.test(resource) || !files[resource]) throw new Error('Missing WebCAD project geometry');
    let data = decoded.get(resource);
    if (data === undefined) {
      data = base64Of(files[resource]);
      decoded.set(resource, data);
    }
    return { ...params, data };
  }) as Project;
  if (!project || !Array.isArray(project.tabs) || !project.units) throw new Error('Invalid project file');
  if (manifest.preview !== undefined) {
    if (manifest.preview !== PREVIEW || !files[PREVIEW]) throw new Error('Missing WebCAD project preview');
    project.thumbnail = webpUrl(files[PREVIEW]);
  }
  return project;
}

const webpUrl = (bytes: Uint8Array) => `data:image/webp;base64,${base64Of(bytes)}`;

export function projectPreview(bytes: Uint8Array): string | undefined {
  if (!isArchive(bytes)) {
    const image = decodeProject(bytes)?.thumbnail;
    return typeof image === 'string' && image.startsWith('data:image/') ? image : undefined;
  }
  const image = unzipSync(bytes, { filter: ({ name }) => name === PREVIEW })[PREVIEW];
  return image && webpUrl(image);
}
