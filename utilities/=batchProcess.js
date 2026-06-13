'use strict';

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function mapLimited(items, worker, concurrency) {
  const list = Array.isArray(items) ? items : [];
  const results = new Array(list.length);
  let cursor = 0;

  async function runWorker() {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      results[index] = await worker(list[index], index);
    }
  }

  const workers = Array.from(
    { length: Math.min(Math.max(1, concurrency), list.length) },
    runWorker,
  );

  await Promise.all(workers);
  return results;
}

async function processInBatches(items, worker, options = {}) {
  const list = Array.isArray(items) ? items : [];
  if (list.length === 0) return [];

  const batchSize = Math.max(1, Number(options.batchSize || list.length || 1));
  const concurrency = Math.max(1, Number(options.concurrency || options.maxConcurrent || batchSize));
  const delayMs = Math.max(0, Number(options.delayMs || 0));
  const onBatchComplete = typeof options.onBatchComplete === 'function' ? options.onBatchComplete : null;
  const results = [];

  for (let start = 0; start < list.length; start += batchSize) {
    const batch = list.slice(start, start + batchSize);
    const batchResults = await mapLimited(
      batch,
      (item, localIndex) => worker(item, start + localIndex),
      Math.min(concurrency, batch.length),
    );

    results.push(...batchResults);

    if (onBatchComplete) {
      await onBatchComplete({
        batchStart: start,
        batchEnd: Math.min(start + batch.length, list.length),
        total: list.length,
        batchSize: batch.length,
        concurrency: Math.min(concurrency, batch.length),
        results: batchResults,
      });
    }

    if (delayMs > 0 && start + batchSize < list.length) {
      await sleep(delayMs);
    }
  }

  return results;
}

async function processSequential(items, worker, options = {}) {
  const list = Array.isArray(items) ? items : [];
  const initialDelayMs = Math.max(0, Number(options.initialDelayMs || 0));
  const minDelayMs = Math.max(0, Number(options.minDelayMs ?? initialDelayMs));
  const maxDelayMs = Math.max(minDelayMs, Number(options.maxDelayMs ?? Math.max(minDelayMs, 10_000)));
  const getDelayMs = typeof options.getDelayMs === 'function' ? options.getDelayMs : null;
  const stopOnResult = typeof options.stopOnResult === 'function' ? options.stopOnResult : null;
  const onItemComplete = typeof options.onItemComplete === 'function' ? options.onItemComplete : null;

  let currentDelayMs = initialDelayMs;
  const results = [];

  for (let index = 0; index < list.length; index += 1) {
    const item = list[index];
    let result;
    let error = null;

    try {
      result = await worker(item, index);
      results.push(result);
    } catch (err) {
      error = err;
      throw err;
    } finally {
      if (onItemComplete) {
        await onItemComplete({
          index,
          total: list.length,
          item,
          result,
          error,
          currentDelayMs,
        });
      }
    }

    if (stopOnResult && stopOnResult({ index, item, result, total: list.length }) === true) {
      break;
    }

    if (index < list.length - 1) {
      if (getDelayMs) {
        const nextDelay = Number(getDelayMs({
          index,
          item,
          result,
          total: list.length,
          currentDelayMs,
        }));
        if (Number.isFinite(nextDelay)) {
          currentDelayMs = Math.max(minDelayMs, Math.min(maxDelayMs, nextDelay));
        }
      }

      if (currentDelayMs > 0) {
        await sleep(currentDelayMs);
      }
    }
  }

  return results;
}

module.exports = {
  processInBatches,
  processSequential,
  mapLimited,
};