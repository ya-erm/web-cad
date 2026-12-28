// Shared with the classic offline worker emitted by vite.config.ts. Keep this
// module self-contained. Only the content-hashed WASM URL identifies a version.
export const KERNEL_CACHE = 'webcad-kernel-v1';

export async function loadKernel<T>(
  url: string,
  bytes: number | undefined,
  consume?: (response: Response) => Promise<T>,
  progress?: (stage: number | 'initializing') => void,
  persist = true,
) {
  const key = new URL(url, self.location.href).href;
  const lock = 'webcad-kernel:' + key;
  let channel: BroadcastChannel | undefined;
  async function load() {
    let cache: Cache | undefined;
    if (persist) {
      try {
        cache = await caches.open(KERNEL_CACHE);
        const hit = await cache.match(key, { ignoreVary: true });
        if (hit) {
          progress?.('initializing');
          return consume?.(hit);
        }
        // Migrate an already installed WebCAD without fetching the same WASM again.
        const previous = await caches.match(key, { ignoreVary: true });
        if (previous) {
          if (consume) await cache.put(key, previous.clone()).catch(() => {});
          else await cache.put(key, previous);
          progress?.('initializing');
          return consume?.(previous);
        }
      } catch (error) {
        // An editor can run without persistent storage. Offline installation
        // must fail instead of discarding the previous working installation.
        if (!consume) throw error;
        cache = undefined;
      }
    }

    const response = await fetch(key);
    if (!response.ok || !response.body) throw Error('Kernel download failed: ' + response.status);
    // Fetch delivers decoded bytes. Content-Length can be the gzip size.
    let received = 0, last = -1;
    const stream = response.body.pipeThrough(new TransformStream({
      transform(chunk, controller) {
        received += chunk.byteLength;
        if (bytes) {
          const percent = Math.min(99, Math.floor(100 * received / bytes));
          if (percent !== last) {
            last = percent;
            progress?.(percent);
            channel?.postMessage(percent);
          }
        }
        controller.enqueue(chunk);
      },
      flush() {
        if (bytes && received !== bytes) throw Error('Incomplete geometry kernel');
        progress?.('initializing');
      },
    }));
    const wasm = new Response(stream, { headers: { 'Content-Type': 'application/wasm' } });
    if (!consume) {
      if (!cache) throw Error('Cannot cache geometry kernel');
      await cache.put(key, wasm);
      return;
    }
    const save = cache?.put(key, wasm.clone()).catch(() => {});
    const [result] = await Promise.all([consume(wasm), save]);
    return result;
  }

  if (!persist) return load();
  let locks: LockManager | undefined;
  try {
    locks = navigator.locks;
    if (typeof BroadcastChannel !== 'undefined') {
      channel = new BroadcastChannel(lock);
      if (progress) channel.onmessage = ({ data }) => {
        if (Number.isInteger(data) && data >= 0 && data < 100) progress(data);
      };
    }
  } catch { /* Storage policies can disable coordination even when fetch works. */ }
  try {
    // The installer can be downloading in the background when a document opens.
    return await (locks ? locks.request(lock, load) : load());
  } finally {
    channel?.close();
  }
}
