import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { loadKernel } from './download';

const url = 'https://cad.test/assets/kernel-1.wasm';
const read = (response: Response) => response.text();
const saved = new Map<string,Response>();
const previous = vi.fn();
const network = vi.fn();
beforeEach(() => {
  saved.clear();
  previous.mockReset();
  network.mockReset().mockImplementation(async () => new Response('abcd'));
  vi.stubGlobal('self', {location:{href:'https://cad.test/sw.js'}});
  vi.stubGlobal('caches', {
    match:previous,
    open: async () => ({
      match: (key:string) => saved.get(key)?.clone(),
      async put(key:string,response:Response) {
        saved.set(key, new Response(await response.arrayBuffer()));
      },
    }),
  });
  vi.stubGlobal('fetch',network);
});
afterEach(()=>vi.unstubAllGlobals());

it('reuses a previous release without a network request and fetches only a changed URL', async () => {
  previous.mockResolvedValueOnce(new Response('old!'));
  await loadKernel('./assets/kernel-1.wasm',4);
  const progress=vi.fn();
  expect(await loadKernel(url,4,read,progress)).toBe('old!');
  expect(progress.mock.calls).toEqual([['initializing']]);
  expect(network).not.toHaveBeenCalled();
  await loadKernel('./assets/kernel-2.wasm',4);
  await loadKernel('./assets/kernel-2.wasm',4);
  expect(network).toHaveBeenCalledExactlyOnceWith('https://cad.test/assets/kernel-2.wasm');
});

it('counts decoded bytes even with compressed Content-Length, then initializes',async()=>{
  const progress=vi.fn();
  network.mockResolvedValueOnce(new Response(new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('a'));
      controller.enqueue(new TextEncoder().encode('bcd'));
      controller.close();
    },
  }),{headers:{'Content-Length':'2','Content-Encoding':'gzip'}}));
  expect(await loadKernel(url,4,read,progress)).toBe('abcd');
  expect(progress.mock.calls).toEqual([[25],[99],['initializing']]);
  expect(saved.has(url)).toBe(true);
});

it('does not persist an interrupted transfer and allows the next attempt',async()=>{
  network.mockResolvedValueOnce(new Response('ab'));
  await expect(loadKernel(url,4)).rejects.toThrow();
  expect(saved.has(url)).toBe(false);
  await loadKernel(url,4);
  expect(network).toHaveBeenCalledTimes(2);
});

it('does not read or write persistent storage for an embed',async()=>{
  saved.set(url,new Response('old!'));
  expect(await loadKernel(url,4,read,undefined,false)).toBe('abcd');
  expect(await saved.get(url)!.text()).toBe('old!');
  expect(previous).not.toHaveBeenCalled();
});

it('uses the network if local storage is blocked, but cannot mark the app available offline',async()=>{
  vi.stubGlobal('caches',undefined);
  expect(await loadKernel(url,4,read)).toBe('abcd');
  await expect(loadKernel(url,4)).rejects.toThrow();
});
