export const defaultTabView = {
  showPlanes: true,
  showConnectors: true,
  showOrigin: true,
  showDimensions: true,
  showDimensionContours: true,
  edgeOpacity: 1,
  showSketches: true,
  perspective: false,
};

export type TabView = typeof defaultTabView;
const keys = Object.keys(defaultTabView) as (keyof TabView)[];

export function tabViewKey(docId: string, tabId: string) {
  return JSON.stringify([docId, tabId]);
}

export function loadTabView(key: string): TabView {
  const view = { ...defaultTabView };
  try {
    const data = JSON.parse(localStorage.getItem('webcad.display.' + key) ?? '{}');
    for (const k of keys) {
      const value = data?.[k];
      if (k === 'edgeOpacity') {
        if (Number.isFinite(value) && value >= 0 && value <= 1) view[k] = value;
      } else if (typeof value === 'boolean') view[k] = value;
    }
  } catch { /* Private browsing or malformed preferences. */ }
  return view;
}

export function saveTabView(key: string, next: TabView, prev: TabView) {
  if (!keys.some(k => next[k] !== prev[k])) return;
  try {
    localStorage.setItem('webcad.display.' + key, JSON.stringify(next, keys));
  } catch { /* Storage can be unavailable. Keep the live settings. */ }
}
