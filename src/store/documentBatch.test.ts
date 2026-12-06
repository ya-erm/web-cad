import { describe, expect, it, vi } from 'vitest';
import { settleDocumentBatch } from './documentBatch';

describe('document batch', () => {
  it('continues past a failed write and reports results in selection order', async () => {
    const calls: string[] = [];
    const error = new Error('Permission denied');
    const results = await settleDocumentBatch(['one', 'two', 'three'], async (item) => {
      calls.push(`start ${item}`);
      await Promise.resolve();
      if (item === 'two') throw error;
      calls.push(`finish ${item}`);
    });
    expect(calls).toEqual(['start one', 'finish one', 'start two', 'start three', 'finish three']);
    expect(results).toEqual([
      { status: 'fulfilled', value: undefined },
      { status: 'rejected', reason: error },
      { status: 'fulfilled', value: undefined },
    ]);
  });

  it('makes no writes for an empty selection', async () => {
    const write = vi.fn();
    expect(await settleDocumentBatch([], write)).toEqual([]);
    expect(write).not.toHaveBeenCalled();
  });
});
