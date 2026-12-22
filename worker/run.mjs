// MaruSphere 24/7 Background AI Worker — v1
// Pure Node.js 20+ (zero npm installs required)
// Schedule: Every 30 minutes via GitHub Actions (free tier)
// Zero-Waste Rule: Empty queue = 0 AI tokens spent!

const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const OWNER_USER_ID = process.env.OWNER_USER_ID || '';

// Daily safety caps (override anytime via GitHub Repository Variables/Secrets)
const MAX_AI_CALLS_PER_DAY = Number(process.env.MAX_AI_CALLS_PER_DAY || 20);
const MAX_TASKS_PER_RUN = Number(process.env.MAX_TASKS_PER_RUN || 3);
const MAX_TOKENS_PER_TASK = Number(process.env.MAX_TOKENS_PER_TASK || 900);
const REQUEST_TIMEOUT_MS = 25000;

// All 6 MaruSphere AI Engine slots (empty keys are skipped automatically)
const PROVIDERS = {
  gemini: {
    name: 'Gemini (Free Tier)',
    key: process.env.GOOGLE_API_KEY || '',
    model: process.env.GEMINI_MODEL || 'gemini-3.5-flash-lite',
    dailyCap: Number(process.env.CAP_GEMINI || MAX_AI_CALLS_PER_DAY),
  },
  groq: {
    name: 'Groq (Free Tier)',
    key: process.env.GROQ_API_KEY || '',
    model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
    dailyCap: Number(process.env.CAP_GROQ || MAX_AI_CALLS_PER_DAY),
  },
  openrouter: {
    name: 'OpenRouter (:free Router)',
    key: process.env.OPENROUTER_API_KEY || '',
    model: process.env.OPENROUTER_MODEL || 'openrouter/free',
    dailyCap: Number(process.env.CAP_OPENROUTER || 15),
  },
  openai: {
    name: 'OpenAI / ChatGPT',
    key: process.env.OPENAI_API_KEY || '',
    model: process.env.OPENAI_MODEL || 'gpt-4o-mini',
    dailyCap: Number(process.env.CAP_OPENAI || 10),
  },
  claude: {
    name: 'Anthropic Claude',
    key: process.env.ANTHROPIC_API_KEY || '',
    model: process.env.CLAUDE_MODEL || 'claude-sonnet-4-20250514',
    dailyCap: Number(process.env.CAP_CLAUDE || 10),
  },
  deepseek: {
    name: 'DeepSeek R1 / V3',
    key: process.env.DEEPSEEK_API_KEY || '',
    model: process.env.DEEPSEEK_MODEL || 'deepseek-chat',
    dailyCap: Number(process.env.CAP_DEEPSEEK || 15),
  },
};

// Smart task-to-AI routing priority (falls back automatically if missing or rate-limited)
const ROUTING_TABLE = {
  fast:         ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  routing:      ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  classify:     ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  short:        ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  summary:      ['gemini', 'groq', 'openrouter', 'claude', 'openai', 'deepseek'],
  docs:         ['gemini', 'claude', 'openai', 'openrouter', 'deepseek', 'groq'],
  planning:     ['gemini', 'claude', 'openai', 'deepseek', 'openrouter', 'groq'],
  math:         ['deepseek', 'gemini', 'claude', 'openai', 'groq', 'openrouter'],
  boq:          ['deepseek', 'gemini', 'claude', 'openai', 'groq', 'openrouter'],
  engineering:  ['deepseek', 'gemini', 'claude', 'openai', 'groq', 'openrouter'],
  coding:       ['deepseek', 'claude', 'openai', 'gemini', 'groq', 'openrouter'],
  architecture: ['claude', 'gemini', 'deepseek', 'openai', 'openrouter', 'groq'],
  contract:     ['claude', 'gemini', 'openai', 'deepseek', 'openrouter', 'groq'],
  structured:   ['openai', 'gemini', 'groq', 'deepseek', 'claude', 'openrouter'],
  general:      ['gemini', 'groq', 'openrouter', 'deepseek', 'openai', 'claude'],
};

function getTodayKey() {
  // Pacific Time date aligns with typical Google/API daily quota resets
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

function getManilaStamp() {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    year: 'numeric',
    month: 'short',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: true,
  }).format(new Date()) + ' PHT';
}

function pickProviderOrder(taskType) {
  const key = String(taskType || 'general').toLowerCase().trim();
  return ROUTING_TABLE[key] || ROUTING_TABLE.general;
}

async function fetchWithTimeout(url, options = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), REQUEST_TIMEOUT_MS);
  try {
    return await fetch(url, { ...options, signal: ctrl.signal });
  } finally {
    clearTimeout(timer);
  }
}

async function callProvider(providerId, prompt) {
  const p = PROVIDERS[providerId];
  if (!p || !p.key) throw new Error(`${providerId}: missing API key`);

  if (providerId === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.key)}`;
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts: [{ text: prompt }] }],
        generationConfig: { maxOutputTokens: MAX_TOKENS_PER_TASK },
      }),
    });
    if (!res.ok) throw new Error(`gemini HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((x) => x.text || '').join('') || '';
    const tokens = Number(data?.usageMetadata?.totalTokenCount || 0);
    return { text, tokens, model: p.model };
  }

  if (providerId === 'claude') {
    const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-api-key': p.key,
        'anthropic-version': '2023-06-01',
      },
      body: JSON.stringify({
        model: p.model,
        max_tokens: MAX_TOKENS_PER_TASK,
        messages: [{ role: 'user', content: prompt }],
      }),
    });
    if (!res.ok) throw new Error(`claude HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.content?.map((x) => x.text || '').join('') || '';
    const tokens = Number((data?.usage?.input_tokens || 0) + (data?.usage?.output_tokens || 0));
    return { text, tokens, model: p.model };
  }

  // OpenAI-compatible endpoints (Groq, OpenRouter, OpenAI, DeepSeek)
  const endpoints = {
    groq: 'https://api.groq.com/openai/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    openai: 'https://api.openai.com/v1/chat/completions',
    deepseek: 'https://api.deepseek.com/chat/completions',
  };
  const headers = {
    'Content-Type': 'application/json',
    Authorization: `Bearer ${p.key}`,
  };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = 'https://maruspherevo.github.io';
    headers['X-Title'] = 'MaruSphere 24/7 Worker';
  }
  const res = await fetchWithTimeout(endpoints[providerId], {
    method: 'POST',
    headers,
    body: JSON.stringify({
      model: p.model,
      max_tokens: MAX_TOKENS_PER_TASK,
      messages: [{ role: 'user', content: prompt }],
    }),
  });
  if (!res.ok) throw new Error(`${providerId} HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  const tokens = Number(data?.usage?.total_tokens || 0);
  return { text, tokens, model: data?.model || p.model };
}

function sbHeaders(extra = {}) {
  return {
    apikey: SUPABASE_SERVICE_ROLE_KEY,
    Authorization: `Bearer ${SUPABASE_SERVICE_ROLE_KEY}`,
    'Content-Type': 'application/json',
    ...extra,
  };
}

async function sbRequest(path, options = {}) {
  const res = await fetchWithTimeout(`${SUPABASE_URL}/rest/v1/${path}`, {
    ...options,
    headers: sbHeaders(options.headers || {}),
  });
  const raw = await res.text();
  if (!res.ok) {
    const err = new Error(`Supabase HTTP ${res.status}: ${raw.slice(0, 220)}`);
    err.status = res.status;
    err.body = raw;
    throw err;
  }
  return raw ? JSON.parse(raw) : null;
}

async function runWithSmartRouter(task, usageToday) {
  const order = pickProviderOrder(task.task_type);
  const errors = [];

  for (const id of order) {
    const p = PROVIDERS[id];
    if (!p.key) continue;
    const used = Number(usageToday.calls?.[id] || 0);
    if (used >= p.dailyCap) {
      errors.push(`${id}: daily cap (${used}/${p.dailyCap}) reached`);
      continue;
    }
    try {
      console.log(`→ Routing task "${task.id}" (${task.task_type || 'general'}) to ${p.name}...`);
      const out = await callProvider(id, task.prompt);
      usageToday.calls[id] = used + 1;
      usageToday.tokens[id] = Number(usageToday.tokens?.[id] || 0) + out.tokens;
      usageToday.totalCalls = Number(usageToday.totalCalls || 0) + 1;
      usageToday.totalTokens = Number(usageToday.totalTokens || 0) + out.tokens;
      return { provider: id, model: out.model, text: out.text, tokens: out.tokens };
    } catch (e) {
      console.warn(`  Fallback triggered on ${id}: ${e.message}`);
      errors.push(`${id}: ${e.message}`);
    }
  }
  throw new Error(errors.length ? errors.join(' | ') : 'No AI API keys configured yet');
}

async function main() {
  const enabledProviders = Object.entries(PROVIDERS)
    .filter(([, p]) => Boolean(p.key))
    .map(([id]) => id);

  console.log(`=== MaruSphere 24/7 Worker (${getManilaStamp()}) ===`);
  console.log(`Configured AI providers (${enabledProviders.length}/6): ${enabledProviders.join(', ') || 'none yet'}`);

  if (process.argv.includes('--dry-run')) {
    console.log('Dry-run routing check:', {
      fast: pickProviderOrder('fast'),
      math: pickProviderOrder('math'),
      summary: pickProviderOrder('summary'),
      architecture: pickProviderOrder('architecture'),
    });
    console.log('Dry-run OK.');
    return;
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.log('Supabase secrets missing (SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY). Worker heartbeat skipped cleanly.');
    return;
  }

  const today = getTodayKey();
  let statusRow = null;

  try {
    const rows = await sbRequest(`marusphere_worker_status?id=eq.main&select=*`);
    statusRow = rows?.[0] || null;
  } catch (e) {
    if (e.status === 404 || String(e.body || '').includes('PGRST205')) {
      console.log('Setup notice: Run supabase/step11_worker_tables.sql in Supabase SQL Editor first.');
      return;
    }
    throw e;
  }

  let usageToday = statusRow?.daily_usage || { date: today, calls: {}, tokens: {}, totalCalls: 0, totalTokens: 0 };
  if (usageToday.date !== today) {
    usageToday = { date: today, calls: {}, tokens: {}, totalCalls: 0, totalTokens: 0 };
  }

  // Pull ONLY cloud tasks (future desktop_bridge tasks stay untouched for PC)
  const pending = await sbRequest(
    `marusphere_worker_tasks?status=eq.pending&target=eq.cloud&order=created_at.asc&limit=${MAX_TASKS_PER_RUN}&select=*`
  ) || [];

  let processed = 0;
  let failed = 0;

  if (pending.length === 0) {
    console.log('Queue empty — 0 AI tokens used! Recording Worker Online heartbeat.');
  } else {
    console.log(`Found ${pending.length} pending cloud task(s).`);
    for (const task of pending) {
      if (usageToday.totalCalls >= MAX_AI_CALLS_PER_DAY) {
        console.log(`Global daily safety cap reached (${usageToday.totalCalls}/${MAX_AI_CALLS_PER_DAY}). Remaining tasks wait until midnight PT reset.`);
        break;
      }
      try {
        await sbRequest(`marusphere_worker_tasks?id=eq.${encodeURIComponent(task.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'running', updated_at: new Date().toISOString() }),
        });

        const result = await runWithSmartRouter(task, usageToday);

        await sbRequest(`marusphere_worker_tasks?id=eq.${encodeURIComponent(task.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'done',
            provider_used: result.provider,
            model_used: result.model,
            result_text: result.text,
            tokens_used: result.tokens,
            error_text: null,
            completed_at: new Date().toISOString(),
            updated_at: new Date().toISOString(),
          }),
        });
        processed++;
        console.log(`  ✓ Done via ${result.provider} (${result.model}) — ${result.tokens} tokens`);
      } catch (e) {
        failed++;
        await sbRequest(`marusphere_worker_tasks?id=eq.${encodeURIComponent(task.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'failed',
            error_text: String(e.message || e).slice(0, 500),
            updated_at: new Date().toISOString(),
          }),
        });
        console.warn(`  ✗ Task "${task.id}" failed: ${e.message}`);
      }
    }
  }

  // Upsert live heartbeat + daily usage counter into Supabase
  await sbRequest(`marusphere_worker_status?on_conflict=id`, {
    method: 'POST',
    headers: { Prefer: 'resolution=merge-duplicates,return=minimal' },
    body: JSON.stringify({
      id: 'main',
      owner_id: OWNER_USER_ID || null,
      status: 'online',
      last_heartbeat: new Date().toISOString(),
      last_heartbeat_pht: getManilaStamp(),
      active_providers: enabledProviders,
      pending_count: Math.max(0, pending.length - processed),
      last_run_processed: processed,
      last_run_failed: failed,
      daily_usage: usageToday,
      updated_at: new Date().toISOString(),
    }),
  });

  console.log(`Heartbeat saved! Today's AI calls: ${usageToday.totalCalls}/${MAX_AI_CALLS_PER_DAY} | Tokens: ${usageToday.totalTokens}`);
}

main().catch((err) => {
  console.error('Worker fatal error:', err.message || err);
  process.exit(1);
});
