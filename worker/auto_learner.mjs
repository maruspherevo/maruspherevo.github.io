// MaruSphere 24/7 Bot Auto-Learner (GitHub Repos/Files + Free Udemy Coupons -> Approve Tab)
// Zero external npm dependencies (Node 20+ native fetch).
// Never auto-installs anything! Every proposal lands in Approve -> Pending Approval for CEO sign-off.

const SB_URL = (process.env.SUPABASE_URL || 'https://lizbnlifmrsrvgjtlzhw.supabase.co').replace(/\/$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '';
const OWNER_ID = process.env.MARUSPHERE_OWNER_ID || '50e31f28-37f8-4d5b-8914-53a440e4678a';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';

// Specialty bot rotation — one bot per run learns & proposes upgrades for its domain
const BOT_ROTATION = [
  { bot: 'BIM & Revit Specialist',     ghQuery: 'revit bim pyrevit plugin',           udemyTopic: 'revit bim free coupon' },
  { bot: 'MEP & HVAC Engineer',        ghQuery: 'hvac mep calculation engineering',   udemyTopic: 'hvac engineering free coupon' },
  { bot: 'Fire Protection Engineer',   ghQuery: 'fire protection sprinkler nfpa',     udemyTopic: 'fire protection safety free coupon' },
  { bot: 'Structural & CAD Lead',      ghQuery: 'autocad structural engineering',     udemyTopic: 'autocad structural free coupon' },
  { bot: '3D & Rendering Artist',      ghQuery: 'three.js blender architecture 3d',   udemyTopic: 'blender 3d architecture free coupon' },
  { bot: 'AI & Automation Architect',  ghQuery: 'mcp server ai agent automation',     udemyTopic: 'ai automation agent free coupon' },
  { bot: 'Civil & Site Engineer',      ghQuery: 'civil engineering gis drainage',     udemyTopic: 'civil engineering free coupon' },
  { bot: 'Project Mgmt & QS Lead',     ghQuery: 'construction quantity surveying boq',udemyTopic: 'project management construction free coupon' },
  { bot: 'Docs & Spreadsheet Pro',     ghQuery: 'excel automation google apps script',udemyTopic: 'excel automation free coupon' },
  { bot: 'Social & Content Strategist',ghQuery: 'social media automation video',      udemyTopic: 'digital marketing video free coupon' },
];

function pickTodayBot() {
  const dayIndex = Math.floor(Date.now() / 86400000);
  return BOT_ROTATION[dayIndex % BOT_ROTATION.length];
}

async function sbFetch(path, opts = {}) {
  if (!SB_KEY) throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY secret.');
  const res = await fetch(`${SB_URL}/rest/v1/${path}`, {
    ...opts,
    headers: {
      'apikey': SB_KEY,
      'Authorization': `Bearer ${SB_KEY}`,
      'Content-Type': 'application/json',
      ...(opts.headers || {}),
    },
  });
  if (!res.ok) {
    const t = await res.text().catch(() => '');
    throw new Error(`Supabase ${res.status}: ${t.slice(0, 240)}`);
  }
  const ct = res.headers.get('content-type') || '';
  return ct.includes('application/json') ? res.json() : null;
}

async function searchGitHubRepos(query) {
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'MaruSphere-AutoLearner/1.0',
  };
  if (GH_TOKEN) headers['Authorization'] = `Bearer ${GH_TOKEN}`;
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(query)}&sort=updated&per_page=5`;
  try {
    const res = await fetch(url, { headers });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.items || []).map((r) => ({
      name: r.full_name,
      url: r.html_url,
      stars: r.stargazers_count,
      desc: (r.description || '').slice(0, 140),
      updated: (r.updated_at || '').slice(0, 10),
    }));
  } catch {
    return [];
  }
}

async function searchGitHubCodeFiles(query) {
  if (!GH_TOKEN) return []; // GitHub Code Search API requires a token (built into GitHub Actions)
  const headers = {
    'Accept': 'application/vnd.github+json',
    'Authorization': `Bearer ${GH_TOKEN}`,
    'User-Agent': 'MaruSphere-AutoLearner/1.0',
  };
  const url = `https://api.github.com/search/code?q=${encodeURIComponent(query + ' extension:md')}&per_page=4`;
  try {
    const res = await fetch(url, { headers });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.items || []).map((f) => ({
      repo: f.repository?.full_name || '',
      path: f.path,
      url: f.html_url,
    }));
  } catch {
    return [];
  }
}

// Searches public GitHub-hosted Udemy free/100%-off coupon lists (no risky private scraping!)
async function searchPublicUdemyCoupons(topicKeyword) {
  const headers = {
    'Accept': 'application/vnd.github+json',
    'User-Agent': 'MaruSphere-AutoLearner/1.0',
  };
  if (GH_TOKEN) headers['Authorization'] = `Bearer ${GH_TOKEN}`;
  const q = `udemy free coupon 100 off ${topicKeyword.split(' ')[0]}`;
  const url = `https://api.github.com/search/repositories?q=${encodeURIComponent(q)}&sort=updated&per_page=3`;
  try {
    const res = await fetch(url, { headers });
    if (!res.ok) return [];
    const data = await res.json();
    return (data.items || []).map((r) => ({
      name: r.full_name,
      url: r.html_url,
      desc: (r.description || 'Public Udemy free/coupon list').slice(0, 140),
      updated: (r.updated_at || '').slice(0, 10),
    }));
  } catch {
    return [];
  }
}

async function callAI(prompt) {
  // 1. Gemini (recommended)
  if (process.env.GEMINI_API_KEY) {
    try {
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash-lite:generateContent?key=${process.env.GEMINI_API_KEY}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ contents: [{ parts: [{ text: prompt }] }] }),
        }
      );
      if (r.ok) {
        const d = await r.json();
        const text = d?.candidates?.[0]?.content?.parts?.[0]?.text;
        if (text) return { text, provider: 'gemini', model: 'gemini-2.5-flash-lite' };
      }
    } catch {}
  }
  // 2. Groq (fast backup)
  if (process.env.GROQ_API_KEY) {
    try {
      const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.GROQ_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'openai/gpt-oss-120b',
          messages: [{ role: 'user', content: prompt }],
          max_tokens: 450,
        }),
      });
      if (r.ok) {
        const d = await r.json();
        const text = d?.choices?.[0]?.message?.content;
        if (text) return { text, provider: 'groq', model: 'openai/gpt-oss-120b' };
      }
    } catch {}
  }
  // 3. OpenRouter (free fallback)
  if (process.env.OPENROUTER_API_KEY) {
    try {
      const r = await fetch('https://openrouter.ai/api/v1/chat/completions', {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${process.env.OPENROUTER_API_KEY}`,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model: 'openrouter/free',
          messages: [{ role: 'user', content: prompt }],
        }),
      });
      if (r.ok) {
        const d = await r.json();
        const text = d?.choices?.[0]?.message?.content;
        if (text) return { text, provider: 'openrouter', model: 'openrouter/free' };
      }
    } catch {}
  }
  return null;
}

async function main() {
  const target = pickTodayBot();
  console.log(`[Auto-Learner] Bot turn: ${target.bot}`);

  // 1. Check existing Brain items to avoid duplicate proposals
  const brain = await sbFetch('marusphere_brain?select=title,source_url&limit=200').catch(() => []);
  const existingUrls = new Set((brain || []).map((b) => (b.source_url || '').toLowerCase()).filter(Boolean));

  // 2. Search GitHub repos + code files + public Udemy free/100%-off coupon lists
  const [repos, files, udemyLists] = await Promise.all([
    searchGitHubRepos(target.ghQuery),
    searchGitHubCodeFiles(target.ghQuery),
    searchPublicUdemyCoupons(target.udemyTopic),
  ]);

  const freshRepos = repos.filter((r) => !existingUrls.has(r.url.toLowerCase()));
  const bestRepo = freshRepos[0] || repos[0];
  const bestFile = files[0];
  const bestUdemy = udemyLists[0];

  if (!bestRepo && !bestFile && !bestUdemy) {
    console.log('[Auto-Learner] No fresh items found today. Exiting cleanly.');
    return;
  }

  // 3. Build concise plain-text CEO approval brief
  const facts = [
    `Specialty Bot: ${target.bot}`,
    bestRepo ? `Top GitHub Repo: ${bestRepo.name} (${bestRepo.stars} stars, updated ${bestRepo.updated}) — ${bestRepo.url}\n  ${bestRepo.desc}` : '',
    bestFile ? `GitHub Guide/File: ${bestFile.repo}/${bestFile.path} — ${bestFile.url}` : '',
    bestUdemy ? `Public Udemy Coupon/Free List: ${bestUdemy.name} (updated ${bestUdemy.updated}) — ${bestUdemy.url}` : '',
  ].filter(Boolean).join('\n');

  const aiRes = await callAI(
    `You are the ${target.bot} at MaruSphere.\n` +
    `Write a short, plain-language learning proposal (max 5 sentences, NO markdown ** asterisks) asking the CEO for approval to study and test the best item below.\n` +
    `Include the exact URL(s) and explain in 1 line how it upgrades your specialty. Note clearly that Udemy coupons change quickly and should be verified before enrolling.\n\n${facts}`
  );

  const summary = aiRes?.text || `${target.bot} found fresh resources for review:\n${facts}\n\nApprove this card to add it to our learning queue (zero auto-install without your click).`;

  // 4. Insert as [APPROVAL] pending item -> lands directly in Approve -> Pending Approval!
  const title = `[APPROVAL] ${target.bot}: ${bestRepo ? bestRepo.name : 'Udemy & GitHub Learning'}`;
  await sbFetch('marusphere_worker_tasks', {
    method: 'POST',
    headers: { 'Prefer': 'return=minimal' },
    body: JSON.stringify({
      owner_id: OWNER_ID,
      target: 'cloud',
      task_type: 'research',
      title: title.slice(0, 120),
      prompt: summary,
      status: 'pending',
      media_url: bestRepo ? bestRepo.url : (bestUdemy ? bestUdemy.url : null),
    }),
  });

  console.log(`[Auto-Learner] Posted Pending Approval card: ${title}`);
}

main().catch((err) => {
  console.error('[Auto-Learner] Error:', err.message);
  process.exit(1);
});
