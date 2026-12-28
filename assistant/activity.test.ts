import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { expect, it } from 'vitest';
import { recordActivity } from './codex.mjs';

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
