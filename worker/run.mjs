// MaruSphere 24/7 Background AI Worker — v2 (Brain-First + Link Evaluator + Image Vision)
// Pure Node.js 24+ (zero npm installs required)
// Schedule: Every 30 minutes via GitHub Actions (free tier)
// Zero-Waste Rule: Empty queue = 0 AI tokens spent!
import { logTokenUsage } from './token_logger.mjs';
const SUPABASE_URL = (process.env.SUPABASE_URL || '').replace(/\/+$/, '');
const SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const OWNER_USER_ID = process.env.OWNER_USER_ID || '';

// Daily safety caps
const MAX_AI_CALLS_PER_DAY = Number(process.env.MAX_AI_CALLS_PER_DAY || 20);
const MAX_TASKS_PER_RUN = Number(process.env.MAX_TASKS_PER_RUN || 3);
const MAX_TOKENS_PER_TASK = Number(process.env.MAX_TOKENS_PER_TASK || 900);
const REQUEST_TIMEOUT_MS = 25000;
const MAX_IMAGE_BYTES = 4 * 1024 * 1024; // 4 MB safety cap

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

// Smart task-to-AI routing priority
const ROUTING_TABLE = {
  fast:          ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  routing:       ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  classify:      ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  short:         ['groq', 'gemini', 'openrouter', 'openai', 'deepseek', 'claude'],
  vision:        ['gemini', 'openai', 'claude', 'openrouter'],
  evaluate_link: ['gemini', 'groq', 'openrouter', 'openai', 'claude', 'deepseek'],
  summary:       ['gemini', 'groq', 'openrouter', 'claude', 'openai', 'deepseek'],
  docs:          ['gemini', 'claude', 'openai', 'openrouter', 'deepseek', 'groq'],
  planning:      ['gemini', 'claude', 'openai', 'deepseek', 'openrouter', 'groq'],
  math:          ['deepseek', 'gemini', 'claude', 'openai', 'groq', 'openrouter'],
  boq:           ['deepseek', 'gemini', 'claude', 'openai', 'groq', 'openrouter'],
  engineering:   ['deepseek', 'gemini', 'claude', 'openai', 'groq', 'openrouter'],
  coding:        ['deepseek', 'claude', 'openai', 'gemini', 'groq', 'openrouter'],
  architecture:  ['claude', 'gemini', 'deepseek', 'openai', 'openrouter', 'groq'],
  contract:      ['claude', 'gemini', 'openai', 'deepseek', 'openrouter', 'groq'],
  structured:    ['openai', 'gemini', 'groq', 'deepseek', 'claude', 'openrouter'],
  general:       ['gemini', 'groq', 'openrouter', 'deepseek', 'openai', 'claude'],
};

function getTodayKey() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Los_Angeles' }).format(new Date());
}

function getManilaStamp() {
  return new Intl.DateTimeFormat('en-PH', {
    timeZone: 'Asia/Manila',
    year: 'numeric', month: 'short', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true,
  }).format(new Date()) + ' PHT';
}

function pickProviderOrder(taskType, hasImage = false) {
  if (hasImage) return ROUTING_TABLE.vision;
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

// --- Feature 1: Brain-First Lookup ---
function extractKeywords(text) {
  const stop = new Set(['the','and','for','with','this','that','from','your','have','what','when','where','about','into','please','reply','words','short','need','want','check','online','confirming','marusphere','system','file','link','can','will','are','our','you','how','does','not']);
  const words = String(text || '')
    .replace(/https?:\/\/\S+/gi, ' ')
    .toLowerCase()
    .replace(/[^a-z0-9\s-]/g, ' ')
    .split(/\s+/)
    .filter((w) => w.length >= 3 && !stop.has(w));
  return [...new Set(words)].slice(0, 6);
}

async function searchBrain(queryText) {
  const kws = extractKeywords(queryText);
  if (!kws.length) return [];
  try {
    const rows = await sbRequest(`marusphere_brain?select=item_type,title,url,category,runtime,status,recommendation,summary,skill_instructions,tags&limit=60`) || [];
    const scored = rows.map((r) => {
      const hay = `${r.title || ''} ${r.category || ''} ${r.summary || ''} ${r.skill_instructions || ''} ${(r.tags || []).join(' ')}`.toLowerCase();
      let score = 0;
      for (const kw of kws) if (hay.includes(kw)) score += 1;
      return { row: r, score };
    }).filter((x) => x.score > 0).sort((a, b) => b.score - a.score).slice(0, 5);
    return scored.map((x) => x.row);
  } catch (e) {
    console.warn(`  Brain lookup skipped: ${e.message}`);
    return [];
  }
}

function formatBrainContext(matches) {
  if (!matches.length) return '';
  const lines = matches.map((m, i) => {
    const extra = m.skill_instructions ? ` | Skill: ${m.skill_instructions.slice(0, 180)}` : '';
    return `${i + 1}. [${m.item_type} | ${m.runtime} | ${m.status}] ${m.title}: ${(m.summary || '').slice(0, 160)}${extra}`;
  });
  return `MaruSphere Brain matches (check these FIRST before answering):\n${lines.join('\n')}\n\n`;
}

// --- Feature 2: Image Vision Loader ---
async function loadImageInline(mediaUrl) {
  if (!mediaUrl || !/^https?:\/\//i.test(mediaUrl)) return null;
  const res = await fetchWithTimeout(mediaUrl, { method: 'GET' });
  if (!res.ok) throw new Error(`Image fetch HTTP ${res.status}`);
  const mimeType = (res.headers.get('content-type') || 'image/jpeg').split(';')[0].trim();
  if (!mimeType.startsWith('image/')) { console.log(`Skipping non-image media_url (${mimeType}): ${url}`); return null; }
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > MAX_IMAGE_BYTES) throw new Error(`Image exceeds 4 MB limit (${buf.byteLength} bytes)`);
  return { mimeType, base64: buf.toString('base64') };
}

// --- Feature 3: Smart Link Metadata Fetcher (YouTube, GitHub, Web) ---
function extractFirstUrl(text) {
  const m = String(text || '').match(/https?:\/\/[^\s"'<>]+/i);
  return m ? m[0].replace(/[),.;]+$/, '') : null;
}

function detectSource(url) {
  const u = String(url || '').toLowerCase();
  if (u.includes('youtube.com') || u.includes('youtu.be')) return 'youtube';
  if (u.includes('facebook.com') || u.includes('fb.watch')) return 'facebook';
  if (u.includes('github.com')) return 'github';
  return 'web';
}

function stripHtml(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

async function fetchLinkPreview(url) {
  const source = detectSource(url);
  if (source === 'facebook') {
    return {
      source,
      title: 'Facebook Link (Login-Protected)',
      snippet: 'Facebook blocks automated servers from reading private/login-walled posts. Ask user to paste the caption or screenshot.',
      blocked: true,
    };
  }
  try {
    if (source === 'youtube') {
      const oembed = await fetchWithTimeout(`https://www.youtube.com/oembed?url=${encodeURIComponent(url)}&format=json`);
      if (oembed.ok) {
        const d = await oembed.json();
        return { source, title: d.title || url, snippet: `YouTube video by ${d.author_name || 'Unknown'}. URL: ${url}`, blocked: false };
      }
    }
    if (source === 'github') {
      const gm = url.match(/github\.com\/([^/]+)\/([^/?#]+)/i);
      if (gm) {
        const api = await fetchWithTimeout(`https://api.github.com/repos/${gm[1]}/${gm[2].replace(/\.git$/, '')}`, {
          headers: { 'User-Agent': 'MaruSphere-Worker/2.0' },
        });
        if (api.ok) {
          const d = await api.json();
          return {
            source,
            title: d.full_name || url,
            snippet: `${d.description || 'No description.'} | Language: ${d.language || 'n/a'} | Stars: ${d.stargazers_count ?? 0}`,
            blocked: false,
          };
        }
      }
    }
    const res = await fetchWithTimeout(url, { headers: { 'User-Agent': 'MaruSphere-Worker/2.0' } });
    if (res.ok) {
      const html = await res.text();
      const tm = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
      const title = tm ? stripHtml(tm[1]).slice(0, 140) : url;
      const snippet = stripHtml(html).slice(0, 1200);
      return { source, title, snippet, blocked: false };
    }
  } catch (e) {
    console.warn(`  Link preview fetch failed (${source}): ${e.message}`);
  }
  return { source, title: url, snippet: 'Could not auto-fetch page contents; evaluate from URL and prompt.', blocked: false };
}

function safeParseJsonObject(text) {
  const s = String(text || '').trim();
  const m = s.match(/\{[\s\S]*\}/);
  if (!m) return null;
  try { return JSON.parse(m[0]); } catch { return null; }
}

async function saveEvaluatedLinkToBrain(url, preview, evalObj, fallbackSummary) {
  // Duplicate check by URL
  const existing = await sbRequest(`marusphere_brain?url=eq.${encodeURIComponent(url)}&select=id,title,status,recommendation&limit=1`);
  if (existing && existing.length > 0) {
    return { duplicate: true, existing: existing[0] };
  }
  const validTypes = new Set(['reference', 'skill', 'plugin', 'standard']);
  const validRuntime = new Set(['cloud', 'desktop_bridge', 'both']);
  const validStatus = new Set(['waiting', 'saved', 'done', 'needs_install', 'not_required']);
  const validRec = new Set(['review', 'need_install', 'reference_only', 'skip_duplicate', 'not_needed']);

  const row = {
    owner_id: OWNER_USER_ID,
    item_type: validTypes.has(evalObj?.item_type) ? evalObj.item_type : 'reference',
    title: String(evalObj?.title || preview.title || url).slice(0, 180),
    url,
    source: preview.source || 'web',
    category: String(evalObj?.category || 'general').slice(0, 40),
    runtime: validRuntime.has(evalObj?.runtime) ? evalObj.runtime : 'cloud',
    assigned_bots: Array.isArray(evalObj?.assigned_bots) && evalObj.assigned_bots.length ? evalObj.assigned_bots.slice(0, 6) : ['all'],
    summary: String(evalObj?.summary || fallbackSummary || '').slice(0, 800),
    status: preview.blocked ? 'waiting' : (validStatus.has(evalObj?.status) ? evalObj.status : 'saved'),
    recommendation: preview.blocked ? 'review' : (validRec.has(evalObj?.recommendation) ? evalObj.recommendation : 'reference_only'),
    reason: String(evalObj?.reason || (preview.blocked ? 'Login-walled link: paste caption or screenshot for full evaluation.' : '')).slice(0, 500),
    tags: Array.isArray(evalObj?.tags) ? evalObj.tags.slice(0, 8) : [preview.source],
  };

  await sbRequest('marusphere_brain', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(row),
  });
  return { duplicate: false, row };
}

// --- AI Provider Calls ---
async function callProvider(providerId, prompt, imageObj = null) {
  const p = PROVIDERS[providerId];
  if (!p || !p.key) throw new Error(`${providerId}: missing API key`);

  if (providerId === 'gemini') {
    const parts = [{ text: prompt }];
    if (imageObj) parts.push({ inline_data: { mime_type: imageObj.mimeType, data: imageObj.base64 } });
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(p.model)}:generateContent?key=${encodeURIComponent(p.key)}`;
    const res = await fetchWithTimeout(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ parts }],
        generationConfig: { maxOutputTokens: MAX_TOKENS_PER_TASK },
      }),
    });
    if (!res.ok) throw new Error(`gemini HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.candidates?.[0]?.content?.parts?.map((x) => x.text || '').join('') || '';
    const tokens = Number(data?.usageMetadata?.totalTokenCount || 0);
    return { text, tokens, model: p.model };
  }

  if (imageObj) throw new Error(`${providerId}: skipped for image task (Gemini Vision primary)`);

  if (providerId === 'claude') {
    const res = await fetchWithTimeout('https://api.anthropic.com/v1/messages', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': p.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: p.model, max_tokens: MAX_TOKENS_PER_TASK, messages: [{ role: 'user', content: prompt }] }),
    });
    if (!res.ok) throw new Error(`claude HTTP ${res.status}`);
    const data = await res.json();
    const text = data?.content?.map((x) => x.text || '').join('') || '';
    const tokens = Number((data?.usage?.input_tokens || 0) + (data?.usage?.output_tokens || 0));
    return { text, tokens, model: p.model };
  }

  const endpoints = {
    groq: 'https://api.groq.com/openai/v1/chat/completions',
    openrouter: 'https://openrouter.ai/api/v1/chat/completions',
    openai: 'https://api.openai.com/v1/chat/completions',
    deepseek: 'https://api.deepseek.com/chat/completions',
  };
  const headers = { 'Content-Type': 'application/json', Authorization: `Bearer ${p.key}` };
  if (providerId === 'openrouter') {
    headers['HTTP-Referer'] = 'https://maruspherevo.github.io';
    headers['X-Title'] = 'MaruSphere 24/7 Worker';
  }
  const res = await fetchWithTimeout(endpoints[providerId], {
    method: 'POST',
    headers,
    body: JSON.stringify({ model: p.model, max_tokens: MAX_TOKENS_PER_TASK, messages: [{ role: 'user', content: prompt }] }),
  });
  if (!res.ok) throw new Error(`${providerId} HTTP ${res.status}`);
  const data = await res.json();
  const text = data?.choices?.[0]?.message?.content || '';
  const tokens = Number(data?.usage?.total_tokens || 0);
  return { text, tokens, model: data?.model || p.model };
}

async function runWithSmartRouter(task, usageToday, finalPrompt, imageObj = null) {
  const order = pickProviderOrder(task.task_type, Boolean(imageObj));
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
      console.log(`→ Routing task "${task.id}" (${task.task_type || 'general'}${imageObj ? '+vision' : ''}) to ${p.name}...`);
      const out = await callProvider(id, finalPrompt, imageObj);
      usageToday.calls[id] = used + 1;
      await logTokenUsage({ provider: id, promptTokens: out.tokens || 0, completionTokens: 0 });
      usageToday.tokens[id] = Number(usageToday.tokens?.[id] || 0) + out.tokens;
      usageToday.totalCalls = Number(usageToday.totalCalls || 0) + 1;
      usageToday.totalTokens = Number(usageToday.totalTokens || 0) + out.tokens;
      return { provider: id, model: out.model, text: out.text, tokens: out.tokens };
    } catch (e) {
      console.warn(`  Fallback triggered on ${id}: ${e.message}`);
      errors.push(`${id}: ${e.message}`);
    }
  }
  throw new Error(errors.length ? errors.join(' | ') : 'No compatible AI API keys configured');
}


function detectCategory(text = '') {
  const s = String(text).toLowerCase();
  if (/\b(bluetooth|ble|wifi|wi-fi|mdns|zeroconf|smartwatch|wear\s?os|nearby|p2p)\b/.test(s)) return 'connectivity_iot';
  if (/\b(photobooth|dslrbooth|lumabooth|backdrop|rembg|upscayl|comfyui)\b/.test(s)) return 'photobooth_ai';
  if (/\b(photoshop|lightroom|canva|figma|gimp|darktable|carousel|smugmug|immich|gallery)\b/.test(s)) return 'photo_design';
  if (/\b(premiere|capcut|davinci|ffmpeg|reel|video)\b/.test(s)) return 'video_editing';
  if (/\b(blender|unreal|mixamo|3d|4d|synchro)\b/.test(s)) return '3d_video';
  if (/\b(autocad|revit|navisworks|sketchup|fusion|freecad|librecad|cad|bim|mep|civil)\b/.test(s)) return 'cad_bim';
  if (/\b(nfpa|fire|sprinkler|elite\s?fire|alarm)\b/.test(s)) return 'fire_safety';
  if (/\b(crypto|forex|trading|tradingview|ccxt|currency|btc|fx)\b/.test(s)) return 'trading_fx_crypto';
  if (/\b(flutter|react\s?native|expo|tauri|electron|python|github|vscode|xcode|android|ios|iphone|app\s?dev)\b/.test(s)) return 'programming_apps';
  if (/\b(finance|budget|tax|accounting|boq|openbb|invest|cash\s?flow)\b/.test(s)) return 'finance';
  if (/\b(law|legal|contract|nda|compliance|lawphil|statute)\b/.test(s)) return 'law';
  if (/\b(qr\s?code|segno)\b/.test(s)) return 'qr_delivery';
  if (/\b(office|excel|word|powerpoint|acrobat|pdf|ms\s?project|primavera)\b/.test(s)) return 'office_docs';
  if (/\b(habit|book|summary|leadership|negotiation|self[-\s]?dev|productivity)\b/.test(s)) return 'self_development';
  return 'general';
}

async function saveResearchToBrain(task, resultText) {
  const cleanTitle = String(task.title || task.prompt || 'Research Note')
    .replace(/^\[APPROVED INTERNET RESEARCH[^\]]*\]\s*/i, '')
    .replace(/^Research:\s*/i, '')
    .trim()
    .slice(0, 90);
  const foundUrl = extractFirstUrl(resultText) || extractFirstUrl(task.prompt) || null;
  const cat = detectCategory(`${cleanTitle} ${task.prompt} ${resultText.slice(0, 400)}`);

  // Skip exact title duplicate
  const existing = await sbRequest(
    `marusphere_brain?title=eq.${encodeURIComponent(cleanTitle)}&select=id,title,status&limit=1`
  );
  if (Array.isArray(existing) && existing.length > 0) {
    return { duplicate: true, title: existing[0].title, category: cat };
  }

  const row = {
    owner_id: OWNER_USER_ID || task.owner_id,
    item_type: 'reference',
    title: cleanTitle,
    url: foundUrl,
    category: cat,
    runtime: 'cloud',
    status: 'saved',
    recommendation: 'review',
    summary: String(resultText || '').slice(0, 1800),
    tags: ['research', 'auto_saved', cat, 'pdf_pending'],
  };
  await sbRequest('marusphere_brain', {
    method: 'POST',
    headers: { Prefer: 'return=minimal' },
    body: JSON.stringify(row),
  });
  return { duplicate: false, title: cleanTitle, category: cat, url: foundUrl };
}

async function main() {
  const enabledProviders = Object.entries(PROVIDERS).filter(([, p]) => Boolean(p.key)).map(([id]) => id);
  console.log(`=== MaruSphere 24/7 Worker v3 (${getManilaStamp()}) ===`);
  console.log(`Configured AI providers (${enabledProviders.length}/6): ${enabledProviders.join(', ') || 'none yet'}`);

  if (process.argv.includes('--dry-run')) {
    console.log('Dry-run routing check:', {
      fast: pickProviderOrder('fast'),
      summary: pickProviderOrder('summary'),
      evaluate_link: pickProviderOrder('evaluate_link'),
      vision: pickProviderOrder('vision', true),
    });
    console.log('Dry-run v3 OK.');
    return;
  }

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    console.log('Supabase secrets missing. Heartbeat skipped cleanly.');
    return;
  }

  const today = getTodayKey();
  const rows = await sbRequest(`marusphere_worker_status?id=eq.main&select=*`);
  const statusRow = rows?.[0] || null;
  let usageToday = statusRow?.daily_usage || { date: today, calls: {}, tokens: {}, totalCalls: 0, totalTokens: 0 };
  if (usageToday.date !== today) usageToday = { date: today, calls: {}, tokens: {}, totalCalls: 0, totalTokens: 0 };

  const pending = await sbRequest(
    `marusphere_worker_tasks?status=eq.pending&target=eq.cloud&order=created_at.asc&limit=${MAX_TASKS_PER_RUN}&select=*`
  ) || [];

  let processed = 0, failed = 0;

  if (pending.length === 0) {
    console.log('Queue empty — 0 AI tokens used! Recording Worker Online heartbeat.');
  } else {
    console.log(`Found ${pending.length} pending cloud task(s).`);
    for (const task of pending) {
      if (usageToday.totalCalls >= MAX_AI_CALLS_PER_DAY) {
        console.log(`Global daily safety cap reached (${usageToday.totalCalls}/${MAX_AI_CALLS_PER_DAY}).`);
        break;
      }
      try {
        await sbRequest(`marusphere_worker_tasks?id=eq.${encodeURIComponent(task.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({ status: 'running', updated_at: new Date().toISOString() }),
        });

        // 1. Check Brain FIRST (zero AI tokens!)
        const brainMatches = await searchBrain(task.prompt);
        const brainCtx = formatBrainContext(brainMatches);
        if (brainMatches.length) console.log(`  Brain-First: found ${brainMatches.length} matching item(s).`);

        // 2. Load optional image for Gemini Vision
        let imageObj = null;
        if (task.media_url && /^https?:\/\//i.test(task.media_url)) {
          try { imageObj = await loadImageInline(task.media_url); } catch (e) { console.log('Skipping media_url:', e.message); }
        }

        // 3. Auto Link Evaluator mode
        const taskType = String(task.task_type || 'general').toLowerCase();
        const urlInPrompt = extractFirstUrl(task.prompt);
        let finalPrompt = `${brainCtx}${task.prompt}`;
        let linkPreview = null;

        if (taskType === 'evaluate_link' && urlInPrompt) {
          linkPreview = await fetchLinkPreview(urlInPrompt);
          if (linkPreview.blocked) {
            const saved = await saveEvaluatedLinkToBrain(urlInPrompt, linkPreview, null, linkPreview.snippet);
            await sbRequest(`marusphere_worker_tasks?id=eq.${encodeURIComponent(task.id)}`, {
              method: 'PATCH',
              body: JSON.stringify({
                status: 'done',
                provider_used: 'brain_router',
                model_used: 'no-token-guard',
                result_text: saved.duplicate
                  ? `Already saved in Brain: "${saved.existing.title}" (${saved.existing.status} / ${saved.existing.recommendation}).`
                  : `Saved as Waiting (0 AI tokens spent): ${linkPreview.snippet}`,
                tokens_used: 0,
                error_text: null,
                completed_at: new Date().toISOString(),
                updated_at: new Date().toISOString(),
              }),
            });
            processed++;
            console.log(`  ✓ Blocked/login-walled link saved as waiting (0 tokens spent)`);
            continue;
          }
          finalPrompt = `${brainCtx}Evaluate this link for MaruSphere (virtual engineering/AI/BIM company, Android-first + future Windows PC bridge).\nURL: ${urlInPrompt}\nSource: ${linkPreview.source}\nTitle: ${linkPreview.title}\nPreview: ${linkPreview.snippet}\n\nReturn ONLY a JSON object with keys: title, item_type (reference|skill|plugin|standard), category, runtime (cloud|desktop_bridge|both), assigned_bots (array of short bot ids), summary (2 concise sentences), status (saved|needs_install|not_required), recommendation (need_install|reference_only|skip_duplicate|not_needed), reason (1 concise sentence explaining why we need it or should skip it), tags (array up to 5 words).`;
        }

        const result = await runWithSmartRouter(task, usageToday, finalPrompt, imageObj);
        let outputText = result.text;

        if (taskType === 'evaluate_link' && urlInPrompt && linkPreview) {
          const parsed = safeParseJsonObject(result.text);
          const saved = await saveEvaluatedLinkToBrain(urlInPrompt, linkPreview, parsed, result.text);
          outputText = saved.duplicate
            ? `Already in Brain: "${saved.existing.title}" (${saved.existing.status} / ${saved.existing.recommendation}).`
            : `Saved to Brain: "${saved.row.title}" | Status: ${saved.row.status} | Recommendation: ${saved.row.recommendation} | Reason: ${saved.row.reason}`;
        } else if (
          taskType === 'research' ||
          /\[APPROVED INTERNET RESEARCH/i.test(String(task.prompt || ''))
        ) {
          try {
            const savedRes = await saveResearchToBrain(task, outputText);
            outputText += savedRes.duplicate
              ? `\n\n📚 Already saved in Brain: "${savedRes.title}" (${savedRes.category})`
              : `\n\n📚 Auto-Saved to Brain: "${savedRes.title}" | Category: ${savedRes.category} | Status: saved (queued for Drive PDF Librarian)` + (savedRes.url ? ` | Source: ${savedRes.url}` : '');
          } catch (saveErr) {
            outputText += `\n\n⚠️ Could not auto-save to Brain: ${saveErr.message}`;
          }
        }

        await sbRequest(`marusphere_worker_tasks?id=eq.${encodeURIComponent(task.id)}`, {
          method: 'PATCH',
          body: JSON.stringify({
            status: 'done',
            provider_used: result.provider,
            model_used: result.model,
            result_text: outputText,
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
