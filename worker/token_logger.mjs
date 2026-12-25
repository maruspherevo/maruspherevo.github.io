// MaruSphere $0 Live Token Logger (zero dependencies)
// Drop into worker/token_logger.mjs and call logTokenUsage() after each AI API reply.

export async function logTokenUsage({ provider, promptTokens = 0, completionTokens = 0 }) {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key || !provider) return false;
  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/rpc/ms_add_token_usage`, {
      method: 'POST',
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        p_provider: String(provider).toLowerCase(),
        p_prompt: Math.max(0, Number(promptTokens) || 0),
        p_completion: Math.max(0, Number(completionTokens) || 0),
      }),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function getTodayTokenUsage() {
  const url = process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) return {};
  const today = new Date().toISOString().slice(0, 10);
  try {
    const res = await fetch(`${url.replace(/\/+$/, '')}/rest/v1/ms_token_ledger?day_utc=eq.${today}&select=provider,total_tokens,calls_count`, {
      headers: { apikey: key, Authorization: `Bearer ${key}` },
    });
    if (!res.ok) return {};
    const rows = await res.json();
    const out = {};
    for (const r of rows) out[r.provider] = { total: Number(r.total_tokens || 0), calls: Number(r.calls_count || 0) };
    return out;
  } catch {
    return {};
  }
}

// Pick the first free provider still safely under its daily cap
export async function pickBestProvider(caps = { gemini: 900000, groq: 180000, openrouter: 45 }) {
  const used = await getTodayTokenUsage();
  for (const [prov, cap] of Object.entries(caps)) {
    const cur = used[prov]?.total || 0;
    if (cur < cap) return prov;
  }
  return 'gemini';
}
