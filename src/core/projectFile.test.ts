import { expect, it } from 'vitest';
import { unzipSync, zipSync } from 'fflate';
import { emptyDocument } from '../agent/headless';
import { archiveProject, base64Of, decodeProject, projectData, projectPreview, projectText, readProject } from './projectFile';
import type { AssemblyTab, DrawingTab, PartStudioTab, ProjectVersion } from './types';

const bytes = (s: string) => new TextEncoder().encode(s);
const source = base64Of(bytes('ISO-10303-21;\nDATA;\nENDSEC;\nEND-ISO-10303-21;\n'));
const webp = Uint8Array.from(atob('UklGRiIAAABXRUJQVlA4IBYAAAAwAQCdASoBAAEADsD+JaQAA3AAAAAA'), (c) => c.charCodeAt(0));
const thumb = `data:image/webp;base64,${base64Of(webp)}`;

function project() {
  const doc = emptyDocument('Reducer');
  const studio = doc.tabs[0] as PartStudioTab;
  const feature = { type: 'import' as const, id: 'step', name: 'Board', params: { fileName: 'board.step', format: 'step' as const, data: source, composite: true } };
  studio.features.push(feature, { ...feature, id: 'step-copy', params: { ...feature.params, fileName: 'pcb.stp' } });
  studio.links = [{ id: 'copy', docId: 'original', docName: 'Original', copied: 1, units: doc.units, tabs: [{ ...studio, id: 'other', links: undefined }] }];
  const assembly: AssemblyTab = {
    type: 'assembly', id: 'asm', name: 'Board assembly',
    instances: [{ id: 'board', name: 'Board', partId: 'step.0', studioId: studio.id, position: [1, 2, 3], rotation: [0, 0, 90], fixed: true }],
    mates: [],
  };
  const drawing: DrawingTab = {
    type: 'drawing', id: 'dwg', name: 'Board drawing',
    drawing: { title: 'Board', views: [], dimensions: [], notes: [] },
  } as DrawingTab;
  doc.tabs.push(assembly, drawing);
  doc.activeTab = assembly.id;
  const snapshot = { id: 'v1', name: 'V1', created: 5, tabs: doc.tabs, units: doc.units, activeTab: studio.id };
  const versions: ProjectVersion[] = [snapshot, { ...snapshot, id: 'branch', kind: 'workspace', base: 'v1' }];
  return { doc, versions };
}

it('round trips the whole project, extracting one resource shared by features, links, versions and workspaces', () => {
  const { doc, versions } = project();
  const legacy = projectText(doc, versions, thumb);
  const archived = archiveProject(projectData(doc, versions, thumb));
  const entries = unzipSync(archived);
  expect(Object.keys(entries).sort()).toEqual(['geometry/1.step', 'preview.webp', 'project.json']);
  const manifest = new TextDecoder().decode(entries['project.json']);
  expect(JSON.parse(manifest)).toMatchObject({ format: 'webcad', version: 1, preview: 'preview.webp' });
  expect(manifest).not.toContain(source);
  expect(manifest.match(/"resource":"geometry\/1.step"/g)).toHaveLength(12);
  expect(entries['preview.webp']).toEqual(webp);
  expect(projectPreview(archived)).toBe(thumb);
  expect(projectPreview(bytes(legacy))).toBe(thumb);
  const opened = decodeProject(archived);
  expect(JSON.stringify(opened)).toBe(JSON.stringify(JSON.parse(legacy)));
  expect(readProject(opened, 'Project')).toEqual({ doc: JSON.parse(JSON.stringify(doc)), versions: JSON.parse(JSON.stringify(versions)), thumbnail: thumb });
  expect(decodeProject(bytes(legacy))).toEqual(opened);
});

it('supports projects without a preview and reports missing geometry or unsupported archive versions', () => {
  const { doc } = project();
  const archived = archiveProject(doc);
  expect(projectPreview(archived)).toBeUndefined();
  const entries = unzipSync(archived);
  const manifest = JSON.parse(new TextDecoder().decode(entries['project.json']));
  expect(() => decodeProject(zipSync({ 'project.json': entries['project.json'] }))).toThrow('Missing WebCAD project geometry');
  expect(() => decodeProject(zipSync({ ...entries, 'project.json': bytes(JSON.stringify({ ...manifest, version: 2 })) }))).toThrow('Unsupported WebCAD project format');
});
