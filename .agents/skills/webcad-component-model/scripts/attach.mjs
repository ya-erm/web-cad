import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { parseArgs } from 'node:util';

const uuid = '[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}';
const isUuid = new RegExp(`^${uuid}$`, 'i');
const maxAttachmentSize = 20 * 1024 * 1024;
const hash = (bytes) => createHash('sha256').update(bytes).digest('hex');

async function request(url, action, options, accepted = []) {
  let response;
  try {
    response = await fetch(url, { ...options, redirect: 'manual', signal: AbortSignal.timeout(30_000) });
  } catch {
    throw new Error(`${action}: connection failed`);
  }
  if (!response.ok && !accepted.includes(response.status)) {
    throw new Error(`${action}: HTTP ${response.status}`);
  }
  return response;
}

function storageUrl(value, catalog) {
  const url = new URL(value ?? '', catalog);
  if (!/^https:\/\//i.test(value ?? '') || url.origin === catalog || url.username || url.password) {
    throw new Error('Unexpected signed storage address');
  }
  return url;
}

async function localAttachment(path, contentType, replaceId) {
  const name = basename(path);
  const bytes = await readFile(path);
  if (!bytes.length || bytes.length > maxAttachmentSize) throw new Error(`Invalid attachment size for ${name}`);
  if (contentType === 'application/json') {
    const { tabs } = JSON.parse(bytes.toString('utf8'));
    const hasModel = Array.isArray(tabs) && tabs.some((tab) => tab.type === 'partStudio' || tab.type === 'assembly');
    const hasDrawing = hasModel && tabs.some((tab) =>
      tab.type === 'drawing' && tab.drawing?.views?.length && tab.drawing?.dimensions?.length);
    if (!/\.webcad\.json$/i.test(name) || !hasDrawing) {
      throw new Error('Expected a .webcad.json project with a model and a dimensioned drawing');
    }
  } else if (!/\.png$/i.test(name) || !bytes.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    throw new Error('Expected one PNG render');
  }
  return { name, bytes, contentType, replaceId, sha256: hash(bytes) };
}

async function attach(catalog, cardUrl, files, token) {
  const id = cardUrl.pathname.split('/').filter(Boolean).at(-1);
  const endpoint = `${catalog}/api/components/${id}`;
  const auth = { Authorization: `Bearer ${token}` };
  const json = { ...auth, 'Content-Type': 'application/json' };
  const prepared = new Map();

  async function readCard() {
    const response = await request(endpoint, 'Read component card', { headers: auth });
    const card = await response.json();
    const etag = response.headers.get('etag');
    const attachments = card.data?.attachments ?? [];
    if (!etag || card.id !== id || !card.data?.name || !Array.isArray(attachments)) {
      throw new Error('Unexpected component card or missing ETag');
    }
    return { etag, name: card.data.name, attachments };
  }

  function downloadLink(item) {
    const url = new URL(`/api/files/${encodeURIComponent(item.id)}`, catalog);
    url.searchParams.set('name', item.name);
    return url;
  }

  async function verifyBytes(item, file) {
    if (item.size !== file.bytes.length) return false;
    const link = await request(downloadLink(item), 'Get attachment download link', { headers: auth }, [307]);
    const download = link.status === 307
      ? await request(storageUrl(link.headers.get('location'), catalog), 'Download stored attachment')
      : link;
    return hash(Buffer.from(await download.arrayBuffer())) === file.sha256;
  }

  async function upload(file) {
    const response = await request(`${catalog}/api/files`, 'Prepare attachment upload', {
      method: 'POST', headers: json,
      body: JSON.stringify({ name: file.name, size: file.bytes.length, contentType: file.contentType }),
    });
    const { attachment, upload: target } = await response.json();
    if (!isUuid.test(attachment?.id) || attachment.name !== file.name ||
        attachment.size !== file.bytes.length || target?.method !== 'PUT') {
      throw new Error('Unexpected attachment descriptor or upload method');
    }
    const headers = new Headers(target.headers);
    headers.delete('Authorization');
    headers.delete('Cookie');
    headers.set('Content-Length', String(file.bytes.length));
    await request(storageUrl(target.url, catalog), 'Upload attachment bytes', { method: 'PUT', headers, body: file.bytes });
    return attachment;
  }

  for (let attempt = 0; attempt < 3; attempt++) {
    const { etag, attachments } = await readCard();
    const next = [...attachments];
    const expected = [];
    const pending = [];
    for (const file of files) {
      const matches = attachments.filter((item) => item.name === file.name);
      const replacement = attachments.findIndex((item) => item.id === file.replaceId);
      const existing = matches[0];
      if (matches.length > 1 || (existing && replacement >= 0 && existing.id !== file.replaceId)) {
        throw new Error(`Multiple attachments would have the name ${file.name}`);
      }
      if (existing && await verifyBytes(existing, file)) {
        expected.push({ item: existing, file });
        continue;
      }
      if ((existing || file.replaceId) && replacement < 0) {
        throw new Error(`Attachment ${file.name} already differs or its replacement ID is missing`);
      }
      pending.push({ file, replacement });
    }
    if (next.length + pending.filter(({ replacement }) => replacement < 0).length > 30) {
      throw new Error('The card has insufficient attachment slots');
    }
    for (const { file, replacement } of pending) {
      const item = prepared.get(file) ?? await upload(file);
      prepared.set(file, item);
      if (replacement < 0) next.push(item);
      else next[replacement] = item;
      expected.push({ item, file });
    }
    if (pending.length) {
      const response = await request(endpoint, 'Update component attachments', {
        method: 'PATCH', headers: { ...json, 'If-Match': etag },
        body: JSON.stringify({ data: { attachments: next } }),
      }, [409, 412]);
      if (!response.ok) continue;
    }
    const saved = await readCard();
    const verified = [];
    for (const { item, file } of expected) {
      const entry = saved.attachments.find((candidate) => candidate.id === item.id && candidate.name === file.name);
      if (!entry || !await verifyBytes(entry, file)) throw new Error(`Could not verify ${file.name} on the card`);
      verified.push({ name: entry.name, url: downloadLink(entry).href, sha256: file.sha256 });
    }
    return { component: saved.name, card: `${catalog}/components/${id}`, attachments: verified };
  }
  throw new Error('The card kept changing. Read the latest attachment list before retrying');
}

async function main() {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: {
    help: { type: 'boolean' },
    render: { type: 'string' },
    'replace-model': { type: 'string' },
    'replace-render': { type: 'string' },
  } });
  if (values.help) {
    console.log('Usage: node attach.mjs CARD_URL MODEL.webcad.json [--render ISO.png] [--replace-model UUID] [--replace-render UUID]');
    console.log('Environment: COMPONENTS_URL (trusted HTTPS catalog origin), COMPONENTS_TOKEN');
    return;
  }
  if (positionals.length !== 2) throw new Error('Supply a component card URL and a model path. See --help');
  const catalogSetting = process.env.COMPONENTS_URL;
  if (!catalogSetting) throw new Error('Set COMPONENTS_URL to the trusted HTTPS catalog origin');
  const catalogUrl = new URL(catalogSetting);
  if (catalogUrl.protocol !== 'https:' || catalogUrl.username || catalogUrl.password ||
      catalogUrl.pathname !== '/' || catalogUrl.search || catalogUrl.hash) {
    throw new Error('COMPONENTS_URL must be an HTTPS origin without credentials, path, query, or fragment');
  }
  const catalog = catalogUrl.origin;
  const cardUrl = new URL(positionals[0]);
  if (cardUrl.origin !== catalog || cardUrl.username || cardUrl.password ||
      !new RegExp(`^/components/${uuid}/?$`, 'i').test(cardUrl.pathname)) {
    throw new Error('Expected a component card URL on the configured catalog origin');
  }
  const replaceModel = values['replace-model'];
  const replaceRender = values['replace-render'];
  if ([replaceModel, replaceRender].some((id) => id !== undefined && !isUuid.test(id))) {
    throw new Error('Replacement attachment IDs must be UUIDs');
  }
  if (replaceRender && (!values.render || replaceRender === replaceModel)) {
    throw new Error('Render replacement needs a PNG and its own attachment ID');
  }
  const token = process.env.COMPONENTS_TOKEN;
  if (!token) throw new Error('Set COMPONENTS_TOKEN');
  const files = [await localAttachment(positionals[1], 'application/json', replaceModel)];
  if (values.render) files.push(await localAttachment(values.render, 'image/png', replaceRender));
  console.log(JSON.stringify(await attach(catalog, cardUrl, files, token), null, 2));
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
