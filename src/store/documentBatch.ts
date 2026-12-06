/** Run writes in order and keep the result of each one so a failure does not stop the rest. */
export async function settleDocumentBatch<T>(items: readonly T[], action: (item: T) => Promise<unknown>) {
  const results: PromiseSettledResult<unknown>[] = [];
  for (const item of items) {
    try {
      await action(item);
      results.push({ status: 'fulfilled', value: undefined });
    } catch (reason) {
      results.push({ status: 'rejected', reason });
    }
  }
  return results;
}
