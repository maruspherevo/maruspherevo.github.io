// MaruSphere Zero-Cost Rate Guard & Controlled Concurrency Pool (Node 20+, 0 npm deps)
// Guarantees $0 free-tier safety: hard-caps parallelism (1..5), handles HTTP 429/503 retries with exponential backoff + jitter.

export const MAX_FREE_CONCURRENCY = 5;

export function getSafeConcurrency(raw) {
  const n = Number(raw ?? process.env.MS_CONCURRENCY ?? 3);
  if (!Number.isFinite(n) || n < 1) return 1;
  return Math.min(MAX_FREE_CONCURRENCY, Math.floor(n));
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * fetchWithRetry: safe HTTP wrapper with automatic 429/503 exponential backoff + jitter.
 * Never burns paid retries; respects Retry-After header when present (capped at 15s).
 */
export async function fetchWithRetry(url, opts = {}, maxRetries = 3) {
  let attempt = 0;
  while (true) {
    try {
      const res = await fetch(url, opts);
      if ((res.status === 429 || res.status === 503 || res.status === 502) && attempt < maxRetries) {
        const ra = Number(res.headers.get('retry-after') || 0);
        const baseMs = ra > 0 ? Math.min(15000, ra * 1000) : (1200 * Math.pow(2, attempt));
        const jitter = Math.floor(Math.random() * 450);
        console.warn(`[rate_guard] HTTP ${res.status} on ${String(url).slice(0, 72)} — retry #${attempt + 1} in ${baseMs + jitter}ms`);
        await sleep(baseMs + jitter);
        attempt++;
        continue;
      }
      return res;
    } catch (err) {
      if (attempt >= maxRetries) throw err;
      const waitMs = 1000 * Math.pow(2, attempt) + Math.floor(Math.random() * 350);
      console.warn(`[rate_guard] Network error (${err.message}) — retry #${attempt + 1} in ${waitMs}ms`);
      await sleep(waitMs);
      attempt++;
    }
  }
}

/**
 * runWithConcurrency: runs an array of jobs through a bounded worker pool (1..5 max).
 * Prevents bursting free-tier Groq/Gemini/OpenRouter/GitHub rate limits.
 */
export async function runWithConcurrency(items, concurrency, workerFn) {
  const limit = getSafeConcurrency(concurrency);
  const results = new Array(items.length);
  let nextIdx = 0;

  async function worker() {
    while (true) {
      const idx = nextIdx++;
      if (idx >= items.length) return;
      try {
        results[idx] = { ok: true, value: await workerFn(items[idx], idx) };
      } catch (err) {
        results[idx] = { ok: false, error: err && err.message ? err.message : String(err) };
      }
    }
  }

  const runners = [];
  for (let i = 0; i < Math.min(limit, items.length); i++) {
    runners.push(worker());
  }
  await Promise.all(runners);
  return results;
}

/**
 * getZeroCostConfig: central $0 budget guardrail flags.
 */
export function getZeroCostConfig() {
  return {
    dryRun: String(process.env.DRY_RUN || 'true').toLowerCase() !== 'false',
    concurrency: getSafeConcurrency(process.env.MS_CONCURRENCY || 3),
    maxTasksPerRun: Math.max(1, Math.min(20, Number(process.env.MAX_TASKS_PER_RUN || 8))),
  };
}
