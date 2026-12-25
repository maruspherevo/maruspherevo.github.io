// MaruSphere Quarterly & Rule-Change Auto-Learning Monitor (100% $0 Free Tier)
// Checks official policy, law, social-media & engineering-standard sources every 3 months (or on demand).
// NEVER auto-approves or auto-installs — always submits [APPROVAL] requests (status: 'pending') for CEO RAMG review!
// Default mode is DRY_RUN=true (prints full report safely without writing to Supabase).

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fetchWithRetry, runWithConcurrency, getZeroCostConfig } from './rate_guard.mjs';

const SB_URL = (process.env.SUPABASE_URL || 'https://lizbnlifmrsrvgjtlzhw.supabase.co').replace(/\/$/, '');
const SB_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY || '';
const OWNER_ID = process.env.OWNER_USER_ID || process.env.MARUSPHERE_OWNER_ID || '50e31f28-37f8-4d5b-8914-53a440e4678a';
const DRIVE_LIBRARY_URL = 'https://drive.google.com/drive/folders/1q6QJPKH0iyA9Lfj4nawWi5uVq3pEV6p1';
const SNAPSHOT_FILE = path.resolve(process.cwd(), 'data', 'rules_snapshot.json');

// 10 Master Compliance & Knowledge Domains tracked every 3 months (or when updated)
const RULE_WATCHLIST = [
  {
    id: 'youtube_policies',
    domain: 'YouTube',
    bots: 'Social Media, Video Editor, Reels Lab',
    focus: 'Monetization, Shorts length/audio, AI content disclosure, copyright & community guidelines',
    url: 'https://support.google.com/youtube/answer/2801939',
  },
  {
    id: 'tiktok_guidelines',
    domain: 'TikTok',
    bots: 'Social Media, Viral Trends, Reels Lab',
    focus: 'Community guidelines, AI-generated content labeling, commercial audio & creator rewards',
    url: 'https://www.tiktok.com/community-guidelines/en',
  },
  {
    id: 'meta_instagram_fb',
    domain: 'Instagram & Facebook (Meta)',
    bots: 'Social Media, Ads & Growth, Copywriter',
    focus: 'Meta Reels originality rules, AI disclosure, advertising policies, page monetization & link limits',
    url: 'https://transparency.meta.com/policies/community-standards/',
  },
  {
    id: 'linkedin_policies',
    domain: 'LinkedIn',
    bots: 'B2B Marketing, CEO Comms, Research',
    focus: 'Professional community policies, automation/scraping limits & AI content guidelines',
    url: 'https://www.linkedin.com/legal/professional-community-policies',
  },
  {
    id: 'x_twitter_rules',
    domain: 'X (Twitter)',
    bots: 'Social Media, Real-Time Trends, News Bot',
    focus: 'Automation & API rules, media copyright, authenticity & monetization policies',
    url: 'https://help.x.com/en/rules-and-policies/x-rules',
  },
  {
    id: 'ph_laws_npc_dpa',
    domain: 'Philippine Data Privacy (NPC RA 10173)',
    bots: 'Legal & Compliance, Security, HR',
    focus: 'Data Privacy Act circulars, consent rules, breach notification & AI processing compliance',
    url: 'https://privacy.gov.ph/',
  },
  {
    id: 'ph_engineering_nbcp',
    domain: 'Philippine Building & Safety Standards',
    bots: 'Structural, Architect, Fire Protection, MEP',
    focus: 'NBCP (PD 1096), Fire Code (RA 9514), DPWH & local permit updates',
    url: 'https://www.dpwh.gov.ph/',
  },
  {
    id: 'iso_bim_nfpa',
    domain: 'International BIM & Engineering Standards',
    bots: 'BIM/Revit Lead, MEP/HVAC, Fire Protection',
    focus: 'ISO 19650 BIM workflows, NFPA, ASHRAE & structural code updates',
    url: 'https://www.iso.org/standard/68078.html',
  },
  {
    id: 'ai_provider_free_tier',
    domain: 'AI Providers & Cloudflare Free Tier',
    bots: 'AI Architect, DevOps, Cost Controller',
    focus: 'Gemini, Groq, OpenRouter & Cloudflare R2 free-tier limits, pricing & terms of service',
    url: 'https://developers.cloudflare.com/r2/pricing/',
  },
  {
    id: 'web_security_owasp',
    domain: 'Web Security & Accessibility (OWASP / W3C)',
    bots: 'Web/Mobile Lead, QA Security, UI/UX',
    focus: 'OWASP Top 10, CSP best practices, WCAG accessibility & browser security updates',
    url: 'https://owasp.org/www-project-top-ten/',
  },
];

function loadSnapshot() {
  try {
    if (!fs.existsSync(SNAPSHOT_FILE)) return {};
    return JSON.parse(fs.readFileSync(SNAPSHOT_FILE, 'utf8'));
  } catch {
    return {};
  }
}

function saveSnapshot(snap) {
  try {
    fs.mkdirSync(path.dirname(SNAPSHOT_FILE), { recursive: true });
    fs.writeFileSync(SNAPSHOT_FILE, JSON.stringify(snap, null, 2), 'utf8');
  } catch (err) {
    console.warn('[quarterly] Could not save snapshot file:', err.message);
  }
}

function hashText(str) {
  return crypto.createHash('sha256').update(str).digest('hex').slice(0, 16);
}

function extractTitleAndSnippet(html) {
  const titleMatch = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const title = titleMatch ? titleMatch[1].replace(/\s+/g, ' ').trim().slice(0, 120) : 'Official Page';
  const stripped = html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  // Fingerprint normalized text so pure dynamic timestamps don't cause false positives
  const fingerprint = stripped.slice(0, 6000);
  return { title, fingerprint };
}

async function checkSingleDomain(entry, prevSnap) {
  const res = await fetchWithRetry(entry.url, {
    headers: {
      'User-Agent': 'MaruSphere-RulesMonitor/4.0 (Zero-Cost Compliance Check)',
      'Accept': 'text/html,application/xhtml+xml;q=0.9,*/*;q=0.8',
    },
  }, 2);

  if (!res.ok) {
    return {
      ...entry,
      status: 'unreachable',
      httpStatus: res.status,
      changed: false,
      note: `HTTP ${res.status} — manual check recommended`,
    };
  }

  const raw = await res.text();
  const { title, fingerprint } = extractTitleAndSnippet(raw);
  const newHash = hashText(fingerprint);
  const old = prevSnap[entry.id];
  const isFirst = !old || !old.hash;
  const changed = !isFirst && old.hash !== newHash;

  return {
    ...entry,
    status: changed ? 'changed' : (isFirst ? 'baseline' : 'unchanged'),
    httpStatus: res.status,
    title,
    hash: newHash,
    prevHash: old ? old.hash : null,
    changed,
    checkedAt: new Date().toISOString(),
  };
}

async function submitApprovalRequest(item) {
  const title = `[APPROVAL] Quarterly Rule Update: ${item.domain}`;
  const prompt = [
    `Domain: ${item.domain}`,
    `Affected Bots: ${item.bots}`,
    `Focus: ${item.focus}`,
    `Status: ${item.status.toUpperCase()}`,
    `Official Source: ${item.url}`,
    `Storage Folder: ${DRIVE_LIBRARY_URL}`,
    '',
    'Action Needed: Review the official source above for updated rules, laws, or platform standards. Only click Approve if you authorize MaruSphere bots to refresh their skill notes.',
  ].join('\n');

  const payload = {
    user_id: OWNER_ID,
    title,
    prompt,
    task_type: 'research',
    target: 'cloud',
    status: 'pending', // STRICT: NEVER auto-approved! Waits for CEO RAMG click in Approve tab.
  };

  const res = await fetchWithRetry(`${SB_URL}/rest/v1/marusphere_worker_tasks`, {
    method: 'POST',
    headers: {
      'apikey': SB_KEY,
      'Authorization': `Bearer ${SB_KEY}`,
      'Content-Type': 'application/json',
      'Prefer': 'return=minimal',
    },
    body: JSON.stringify(payload),
  }, 2);

  if (!res.ok) {
    const txt = await res.text().catch(() => '');
    throw new Error(`Supabase insert ${res.status}: ${txt.slice(0, 200)}`);
  }
}

async function main() {
  const cfg = getZeroCostConfig();
  const forceQuarterly = String(process.env.FORCE_QUARTERLY_REPORT || 'false').toLowerCase() === 'true';
  console.log(`=== MaruSphere Quarterly Rules Monitor ($0 Free Tier) ===`);
  console.log(`Mode: ${cfg.dryRun ? 'DRY_RUN (no Supabase writes)' : 'LIVE (submits pending [APPROVAL] requests)'}`);
  console.log(`Concurrency pool: ${cfg.concurrency} (max free cap = 5) | Domains: ${RULE_WATCHLIST.length}`);

  const prevSnap = loadSnapshot();
  const results = await runWithConcurrency(RULE_WATCHLIST, cfg.concurrency, (entry) => checkSingleDomain(entry, prevSnap));

  const nextSnap = { ...prevSnap };
  const toReport = [];

  for (const r of results) {
    if (!r.ok) {
      console.warn(`  [WARN] Check failed: ${r.error}`);
      continue;
    }
    const v = r.value;
    console.log(`  [${v.status.toUpperCase().padEnd(11)}] ${v.domain} (${v.httpStatus}) — ${v.url}`);
    if (v.hash) {
      nextSnap[v.id] = { hash: v.hash, checkedAt: v.checkedAt, url: v.url };
    }
    if (v.changed || (forceQuarterly && v.status !== 'unreachable')) {
      toReport.push(v);
    }
  }

  console.log(`\nSummary: ${toReport.length} domain(s) flagged for Owner review (forceQuarterly=${forceQuarterly}).`);
  console.log(`Storage Folder: ${DRIVE_LIBRARY_URL}`);

  if (cfg.dryRun) {
    console.log('\n[DRY_RUN] Complete! Zero rows written to Supabase. Zero paid API tokens used ($0.00).');
    return;
  }

  if (!SB_KEY) {
    throw new Error('Missing SUPABASE_SERVICE_ROLE_KEY secret for LIVE mode.');
  }

  const capped = toReport.slice(0, cfg.maxTasksPerRun);
  for (const item of capped) {
    await submitApprovalRequest(item);
    console.log(`  [QUEUED PENDING APPROVAL] ${item.domain}`);
  }
  saveSnapshot(nextSnap);
  console.log('\n[LIVE] Done! All requests queued as status="pending" (strictly awaiting CEO RAMG approval).');
}

main().catch((err) => {
  console.error('[quarterly_rules_monitor] Fatal:', err);
  process.exit(1);
});
