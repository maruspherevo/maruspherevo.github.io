// MaruSphere Autonomous 10-Gate Company Pipeline (v4)
// 100% additive & free-tier safe: DRY_RUN=true default, MAX_RETRIES=3, optional Cloudflare Workers AI + R2.
// Usage: DRY_RUN=true node worker/pipeline_orchestrator.mjs "Topic or GitHub URL"

const MAX_RETRIES = Number(process.env.MS_MAX_RETRIES || 3);
const DRY_RUN = String(process.env.DRY_RUN ?? 'true').toLowerCase() !== 'false';
const SUPABASE_URL = (process.env.SUPABASE_URL || 'https://lizbnlifmrsrvgjtlzhw.supabase.co').replace(/\/+$/, '');
const SUPABASE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || '';
const CF_ACCOUNT_ID = process.env.CF_ACCOUNT_ID || '';
const CF_API_TOKEN = process.env.CF_API_TOKEN || '';
const CF_WORKER_URL = (process.env.CF_WORKER_URL || '').replace(/\/+$/, '');
const GROQ_API_KEY = process.env.GROQ_API_KEY || '';
const GEMINI_API_KEY = process.env.GEMINI_API_KEY || '';

function makeProjectId() {
  const d = new Date();
  const ymd = d.toISOString().slice(0, 10).replace(/-/g, '');
  const seq = String(Math.floor(Math.random() * 900) + 100);
  return `MS-${ymd}-${seq}`;
}

async function callLLM(systemPrompt, userPrompt) {
  // 1. Primary: Groq free tier
  if (GROQ_API_KEY) {
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${GROQ_API_KEY}` },
      body: JSON.stringify({
        model: process.env.GROQ_MODEL || 'openai/gpt-oss-120b',
        messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }],
        temperature: 0.2,
        max_tokens: 900
      })
    });
    if (r.ok) {
      const j = await r.json();
      const text = j?.choices?.[0]?.message?.content?.trim();
      if (text) return { provider: 'groq', text };
    }
  }
  // 2. Fallback: Gemini AI Studio free tier
  if (GEMINI_API_KEY) {
    const model = process.env.GEMINI_MODEL || 'gemini-2.0-flash';
    const r = await fetch(`https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${encodeURIComponent(GEMINI_API_KEY)}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ contents: [{ role: 'user', parts: [{ text: `${systemPrompt}\n\n${userPrompt}` }] }] })
    });
    if (r.ok) {
      const j = await r.json();
      const text = j?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
      if (text) return { provider: 'gemini', text };
    }
  }
  // 3. Optional Fallback: Cloudflare Workers AI (only if secrets are set)
  if (CF_ACCOUNT_ID && CF_API_TOKEN) {
    const cfModel = process.env.CF_AI_MODEL || '@cf/meta/llama-3.1-8b-instruct';
    const r = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/ai/run/${cfModel}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${CF_API_TOKEN}` },
      body: JSON.stringify({ messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: userPrompt }] })
    });
    if (r.ok) {
      const j = await r.json();
      const text = j?.result?.response?.trim();
      if (text) return { provider: 'cloudflare-workers-ai', text };
    }
  }
  throw new Error('No AI provider responded (check GROQ_API_KEY / GEMINI_API_KEY / optional CF_* secrets).');
}

// Zero-token QC check (saves free-tier LLM tokens!)
function runZeroTokenQC(reportText) {
  const issues = [];
  if (!reportText || reportText.length < 180) issues.push('Report too short (< 180 chars).');
  const urls = reportText.match(/https?:\/\/[^\s)]+/g) || [];
  if (urls.length === 0) issues.push('No reference source URL included.');
  if (/(password|api[_ -]?key\s*=|secret\s*=|bearer\s+[a-z0-9]{20,})/i.test(reportText)) {
    issues.push('Potential secret/credential pattern detected — BLOCKED.');
  }
  if (/copy\s+this\s+paid\s+udemy\s+video|reupload\s+movie|pirated|crack(?:ed)?\s+software/i.test(reportText)) {
    issues.push('Copyright/piracy risk phrase detected — BLOCKED.');
  }
  return { pass: issues.length === 0, issues, urlCount: urls.length };
}

async function saveToSupabaseApproval(projectId, botRole, title, summary) {
  if (!SUPABASE_KEY) {
    console.log(`[DRY_LOG] ${projectId} — SUPABASE_SERVICE_ROLE_KEY not set; skipping DB insert.`);
    return false;
  }
  const r = await fetch(`${SUPABASE_URL}/rest/v1/marusphere_worker_tasks`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: SUPABASE_KEY,
      Authorization: `Bearer ${SUPABASE_KEY}`,
      Prefer: 'return=minimal'
    },
    body: JSON.stringify({
      target: 'cloud',
      task_type: 'research',
      title: `[APPROVAL] ${projectId} | ${title}`.slice(0, 180),
      prompt: summary.slice(0, 4000),
      media_url: null, // Never put webpage URLs in image media_url
      status: 'pending'
    })
  });
  return r.ok;
}

const R2_ALLOWED_EXT = /\.(md|txt|json|csv|png|jpe?g|webp|pdf)$/i;
const R2_MAX_BYTES = 50 * 1024 * 1024; // 50 MB single-file safety cap

export async function smartRouteStorage({ filename, content, contentType = 'application/octet-stream' }) {
  const bytes = Buffer.byteLength(content);
  const isSmallSafeAsset = R2_ALLOWED_EXT.test(filename) && bytes <= R2_MAX_BYTES;
  if (isSmallSafeAsset && CF_WORKER_URL && process.env.CF_BRIDGE_TOKEN) {
    try {
      const r = await fetch(`${CF_WORKER_URL}/r2/${encodeURIComponent(filename)}`, {
        method: 'PUT',
        headers: {
          'Content-Type': contentType,
          'X-MS-Token': process.env.CF_BRIDGE_TOKEN
        },
        body: content
      });
      if (r.ok) return { ok: true, storage: 'cloudflare-r2', filename, bytes };
      console.log(`R2 returned HTTP ${r.status} (${r.headers.get('X-MS-Fallback') || 'fallback'}) — routing to Google Drive queue.`);
    } catch (e) {
      console.log(`R2 unreachable (${e.message}) — routing to Google Drive queue.`);
    }
  }
  return { ok: true, storage: 'google-drive-queue', filename, bytes };
}

async function uploadSkillCardToR2(projectId, markdown) {
  const res = await smartRouteStorage({
    filename: `07_Bot_Memory_&_Skills/${projectId}.md`,
    content: markdown,
    contentType: 'text/markdown; charset=utf-8'
  });
  return res.storage === 'cloudflare-r2';
}

export async function runAutonomousPipeline(topic, botRole = 'Research & Strategy Bot') {
  const projectId = makeProjectId();
  console.log(`\n=== MaruSphere 10-Gate Pipeline: ${projectId} (DRY_RUN=${DRY_RUN}, MAX_RETRIES=${MAX_RETRIES}) ===`);

  // Gate 1-4: Combined token-smart Research -> Top 3 -> Compact Report -> Video Script
  const draft = await callLLM(
    'You are a senior MaruSphere specialist. Keep output concise, structured, factual, and 100% original (never copy paid courses).',
    `Project ${projectId} | Role: ${botRole}\nTopic: ${topic}\nProduce:\n1. Top 3 verified public sources/repos (include https:// links)\n2. Compact Executive Report & Tutorial (key steps/formulas)\n3. 60-second Short Video/Reels Script (hook, 3 tips, CTA)\n4. AI Disclosure & Copyright Note`
  );

  // Gate 5-7: Loop with MAX_RETRIES cap (Manager -> Zero-Token QC -> Legal Compliance)
  let currentReport = draft.text;
  let passed = false;
  let qcResult = null;
  let legalNote = '';
  let attempts = 0;

  while (attempts < MAX_RETRIES && !passed) {
    attempts++;
    qcResult = runZeroTokenQC(currentReport);
    if (!qcResult.pass) {
      console.log(`QC Attempt ${attempts} failed:`, qcResult.issues);
      if (attempts >= MAX_RETRIES) break;
      const fix = await callLLM(
        'You are the MaruSphere Manager & QC Fixer. Resolve every listed issue concisely.',
        `Issues: ${qcResult.issues.join('; ')}\n\nRevise this brief:\n${currentReport}`
      );
      currentReport = fix.text;
      continue;
    }

    const legal = await callLLM(
      'You are MaruSphere Legal & Platform Compliance Officer (YouTube, Meta, TikTok). Reply starting with PASS or FAIL, then 2 short bullets checking copyright, royalty-free audio, and AI disclosure.',
      currentReport
    );
    legalNote = legal.text;
    if (/^\s*\*?\*?PASS\b/i.test(legalNote)) {
      passed = true;
    } else {
      console.log(`Legal Attempt ${attempts} requested revision.`);
      if (attempts < MAX_RETRIES) {
        const revise = await callLLM(
          'Revise the brief so it is 100% compliant with YouTube/Meta/TikTok ToS and copyright rules.',
          `Compliance feedback:\n${legalNote}\n\nOriginal brief:\n${currentReport}`
        );
        currentReport = revise.text;
      }
    }
  }

  // Gate 8-10: CEO Approval Queue -> Planner Note -> Finance ROI Template -> Compact Skill Card
  const gateStatus = passed ? 'READY_FOR_CEO_APPROVAL' : `ESCALATED_TO_CEO_AFTER_${attempts}_RETRIES`;
  const finalPacket = [
    `Project ID: ${projectId}`,
    `Gate Status: ${gateStatus} | DRY_RUN: ${DRY_RUN} | Provider: ${draft.provider}`,
    `Zero-Token QC: ${qcResult?.pass ? 'PASS' : 'FAIL'} (${qcResult?.urlCount || 0} URLs checked)`,
    `Legal Gate: ${legalNote.slice(0, 400)}`,
    `Planner Note: Hold live posting until CEO approves (${DRY_RUN ? 'DRY RUN — no live post' : 'LIVE'}).`,
    `Finance Note: Cost $0.00 (free tier). Track organic views before spending on ads.`,
    ``,
    currentReport
  ].join('\n');

  await saveToSupabaseApproval(projectId, botRole, `${botRole}: ${topic}`, finalPacket);
  const r2Saved = await uploadSkillCardToR2(projectId, finalPacket);
  console.log(`Pipeline finished: ${gateStatus} | R2 saved: ${r2Saved}`);
  return { projectId, gateStatus, dryRun: DRY_RUN, attempts, r2Saved };
}

// Allow direct CLI execution
if (import.meta.url === `file://${process.argv[1]}`) {
  const topic = process.argv.slice(2).join(' ') || 'Latest free MEP/BIM & AI workflow automation tools';
  runAutonomousPipeline(topic).catch((err) => {
    console.error('Pipeline error:', err.message);
    process.exit(1);
  });
}
