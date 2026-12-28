import { chromium } from 'playwright-core';
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { resolve, extname } from 'node:path';
const dir = resolve(process.env.WEBCAD_SITE || '/site');
const mime = {'.html':'text/html','.js':'text/javascript','.css':'text/css','.wasm':'application/wasm','.woff':'font/woff'};
const origin = 'https://geometry.invalid';
let busy = false;

async function geometry(input) {
  const browser = await chromium.launch({args:['--enable-unsafe-swiftshader','--disable-dev-shm-usage'],
    ...(process.env.LOCAL_CHROME ? {channel:'chrome'} : {})});
  const timer = setTimeout(()=>void browser.close(),75000);
  try {
    const page = await browser.newPage({serviceWorkers:'block'});
    await page.route('**/*', async route => {
      const url = new URL(route.request().url());
      const file = resolve(dir,'.'+url.pathname);
      if (url.origin !== origin || !file.startsWith(dir+'/')) return route.abort();
      try { await route.fulfill({body:await readFile(file),contentType:mime[extname(file)] || 'application/octet-stream'}); }
      catch { await route.abort(); }
    });
    await page.goto(origin+'/assistant/worker.html');
    await page.waitForFunction(()=>typeof window.geometry === 'function');
    return await page.evaluate(async value=>{
      try { return await window.geometry(value); }
      catch(e) { return {error:String(e.message || 'geometry').slice(0,600)}; }
    },input);
  } finally { clearTimeout(timer); await browser.close(); }
}
createServer(async(req,res)=>{
  if (req.method==='GET' && req.url==='/health') return res.end('OK');
  if (req.method!=='POST' || req.url!=='/' || busy) { res.writeHead(409);return res.end(); }
  busy = true;
  try {
    const parts = [];
    let size = 0;
    for await (const chunk of req) {
      if ((size+=chunk.length)>40*1024*1024) throw Error('size');
      parts.push(chunk);
    }
    const result = await geometry(JSON.parse(Buffer.concat(parts)));
    res.setHeader('Content-Type','application/json');
    res.end(JSON.stringify(result));
  } catch (e) { console.error('Geometry failure',e.name);res.writeHead(503);res.end(); }
  finally { busy=false; }
}).listen(4181,process.env.LOCAL_CHROME ? '127.0.0.1' : '0.0.0.0');
