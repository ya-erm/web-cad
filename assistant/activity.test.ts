import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { recordActivity } from './codex.mjs';

it('writes a single-line document title on all outcomes and omits missing or sensitive names', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-title-'));
  try {
    const file = join(dir, 'events');
    const outcomes = ['completed', 'timeout', 'cancelled', 'failed'];
    for (const status of outcomes)
      await recordActivity(123, status, { input_tokens: 7 }, file, '  Сборка\r\nтруб\t\u2028Ø24  ');
    await recordActivity(456, 'completed', undefined, file, '🔩'.repeat(121));
    for (const name of [null, '   ', { id:'private' }, 'doc-20261018-143512-k3f9',
      'Проект 1c08b9ed-7704-47b8-9ec7-a876c3930970', 'API_KEY=private', 'Bearer private',
      'https://example.test/?key=private', 'sk-example-test'])
      await recordActivity(789, 'failed', undefined, file, name);
    const lines = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(lines).toHaveLength(14);
    outcomes.forEach((status,i) => expect(lines[i]).toMatchObject({
      status, title:'Сборка труб Ø24', usage:{input_tokens:7},
    }));
    expect(lines[4].title).toBe('🔩'.repeat(120));
    for (const row of lines.slice(5)) expect(row).not.toHaveProperty('title');
  } finally {
    rmSync(dir, { recursive:true, force:true });
  }
});

it('keeps only numeric counters and records cancellation without assuming zero usage', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'assistant-activity-'));
  try {
    const file = join(dir, 'events');
    await recordActivity(123, 'completed', { input_tokens: 9, cached_input_tokens: 5,
      output_tokens: 2, reasoning_output_tokens: -1, other: 'private' }, file);
    await recordActivity(456, 'cancelled', undefined, file);
    const [a, b] = readFileSync(file, 'utf8').trim().split('\n').map(line => JSON.parse(line));
    expect(a).toEqual({ id: expect.stringMatching(/^[a-f0-9]{32}$/), start_ms: 123,
      end_ms: expect.any(Number), status: 'completed', usage: { input_tokens: 9, cached_input_tokens: 5, output_tokens: 2 } });
    expect(b.id).not.toBe(a.id);
    expect(b).toMatchObject({ start_ms: 456, status: 'cancelled', usage: null });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
