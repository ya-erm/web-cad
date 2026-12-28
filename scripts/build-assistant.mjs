import { build as bundle } from '../cloud/api/node_modules/esbuild/lib/main.js';
import { build } from 'vite';
import { cp, mkdir } from 'node:fs/promises';
const out = 'temp/assistant-release';
await mkdir(out+'/app',{recursive:true});
await bundle({
  stdin:{contents:"export { S3Client, PutObjectCommand, GetObjectCommand, DeleteObjectCommand } from '@aws-sdk/client-s3';", resolveDir:'cloud/api'},
  bundle:true, minify:true, platform:'node', target:'node22', format:'esm',
  banner:{js:"import {createRequire} from 'node:module'; const require = createRequire(import.meta.url);"},
  outfile:out+'/app/storage-sdk.mjs',
});
for (const name of ['server.mjs','codex.mjs','history.mjs','cloud.mjs','jobs.mjs','answer.json'])
  await cp('assistant/'+name,out+'/app/'+name);
await cp('docs/agent-api.md',out+'/app/agent-api.md');
if (!process.argv.includes('--storage-only')) {
  await build({configFile:false,base:'/',publicDir:false,define:{__APP_VERSION__:'{}'},
    build:{target:'es2022',outDir:out+'/site',rollupOptions:{input:'assistant/worker.html'},chunkSizeWarningLimit:5000}});
}
