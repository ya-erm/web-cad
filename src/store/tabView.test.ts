import { afterEach, expect, it, vi } from 'vitest';
import { defaultTabView, loadTabView, saveTabView, tabViewKey } from './tabView';

afterEach(() => { vi.unstubAllGlobals(); });

it('isolates display preferences by document and tab and only saves display fields', () => {
  const data = new Map<string, string>();
  vi.stubGlobal('localStorage', { getItem: data.get.bind(data), setItem: data.set.bind(data) });
  const key = tabViewKey('a', 'rig');
  const state = { ...defaultTabView, edgeOpacity: 0, showConnectors: false, perspective: true };
  const editor = { ...state, selection: ['private'] };
  saveTabView(key, editor, defaultTabView);
  expect(loadTabView(key)).toEqual(state);
  expect(JSON.parse([...data.values()][0])).toEqual(state);
  expect(loadTabView(tabViewKey('b', 'rig'))).toEqual(defaultTabView);
  expect(loadTabView(tabViewKey('a', 'studio'))).toEqual(defaultTabView);
  saveTabView('unused', editor, state);
  expect(data.size).toBe(1);
});

it('ignores invalid or unavailable preferences and keeps contours on by default', () => {
  vi.stubGlobal('localStorage', { getItem: () => '{"edgeOpacity":2,"showConnectors":"off","showPlanes":false}' });
  expect(loadTabView('a')).toEqual({ ...defaultTabView, showPlanes: false });
  vi.stubGlobal('localStorage', { getItem: () => { throw new Error('blocked'); } });
  expect(loadTabView('a').showDimensionContours).toBe(true);
});
