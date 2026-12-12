import init, { build_prism } from './wasm/truck.js';
import type { Prism } from './model';
import wasmUrl from './wasm/truck_bg.wasm?url';

const ready = init({ module_or_path: wasmUrl });
void ready.then(() => self.postMessage({ ready: true }), (error) => self.postMessage({ error: String(error) }));

self.addEventListener('message', async (e: MessageEvent<{ id: number; prisms: Prism[] }>) => {
  try {
    await ready;
    const t = performance.now();
    const parts = e.data.prisms.map((prism) => build_prism(JSON.stringify(prism)));
    const ms = performance.now() - t;
    self.postMessage({ id: e.data.id, parts, ms }, { transfer: parts.map((p) => p.buffer) });
  } catch (error) {
    self.postMessage({ id: e.data.id, error: String(error) });
  }
});
