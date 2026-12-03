// Bound storage/network pressure; drain in-flight work before reporting failure.
export async function forEachConcurrent<T>(items: readonly T[], limit: number, work: (item: T) => Promise<void>) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new Error("Invalid concurrency limit");
  let next = 0;
  let failed = false;
  let failure: unknown;
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (!failed && next < items.length) {
      const item = items[next++];
      try { await work(item); }
      catch (error) { if (!failed) { failed = true; failure = error; } }
    }
  }));
  if (failed) throw failure;
}
