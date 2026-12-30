// config.json 에 정의된 공개 저장소별 topics · 빈 description · homepage URL 과
// 조직 프로필 README(MinaryHub/.github/profile/README.md)를 일괄 동기화합니다.
// 실행: node scripts/sync-github-topics.mjs [--dry-run]
// 인증: ORG_ADMIN_PAT -> GITHUB_TOKEN -> 로컬 gh auth token 순서
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';

const DRY_RUN = process.argv.includes('--dry-run') || String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const ORG = process.env.ORG || 'MinaryHub';
const cfg = JSON.parse(await readFile('config.json', 'utf8'));
const siteUrl = (cfg.siteUrl || 'https://minary.studio').replace(/\/+$/, '') + '/';
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const validTopic = (t) => /^[a-z0-9][a-z0-9-]{0,49}$/.test(t);

function resolveToken() {
  if (process.env.ORG_ADMIN_PAT) return process.env.ORG_ADMIN_PAT.trim();
  if (process.env.GITHUB_TOKEN) return process.env.GITHUB_TOKEN.trim();
  try {
    return execFileSync('gh', ['auth', 'token'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
  } catch {
    return '';
  }
}

const TOKEN = resolveToken();
if (!TOKEN && !DRY_RUN) {
  throw new Error('Missing GitHub token (set ORG_ADMIN_PAT or GITHUB_TOKEN, or run gh auth login)');
}

async function ghApi(path, opts = {}) {
  const headers = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
    ...(opts.headers || {}),
  };
  const res = await fetch(`https://api.github.com${path}`, { ...opts, headers });
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return {}; } })() : {};
  if (!res.ok) {
    const err = new Error(`GitHub ${path} HTTP ${res.status}: ${data.message || text.slice(0, 120)}`);
    err.status = res.status;
    throw err;
  }
  return data;
}

const truncateDesc = (raw) => {
  const s = String(raw || '').replace(/\s+/g, ' ').trim();
  if (!s) return '';
  return s.length > 220 ? s.slice(0, 217).trimEnd() + '...' : s;
};

function desiredHomepageFor(repo, ov, isHub) {
  if (isHub) return siteUrl.replace(/\/$/, '');
  const slug = slugOf(repo.name);
  if (ov.tab === 'web' || ov.web) return `${siteUrl}webapps/${slug}/`;
  const cur = String(repo.homepage || '').trim();
  const appUrl = `${siteUrl}apps/${slug}/`;
  if (!cur) return appUrl;
  if (/contact\.vercel\.app/i.test(cur)) return appUrl;
  if (/kimserv\.com/i.test(cur)) return appUrl;
  if (/github\.com\/.*\/releases/i.test(cur)) return appUrl;
  if (/^https?:\/\/minary\.studio\//i.test(cur)) return cur;
  if (/^https?:\/\/([^/]+\.vercel\.app|minaryhub\.github\.io\/)/i.test(cur)) return `${siteUrl}webapps/${slug}/`;
  return ov.web || appUrl;
}

function getOverride(name) {
  const ov = cfg.overrides || {};
  return ov[name] || ov[Object.keys(ov).find((k) => k.toLowerCase() === name.toLowerCase())] || {};
}

const HUB_REPO = `${ORG.toLowerCase()}.github.io`;
const HUB_TOPICS = ['minary-studio', 'open-source', 'desktop-apps', 'web-apps', 'webgl', 'cad', 'simulation', 'hwp', 'free'];

const repos = await ghApi(`/orgs/${ORG}/repos?type=public&per_page=100`);
const pubSet = new Set((cfg.publish || []).map((s) => String(s).toLowerCase()));

let updatedTopics = 0;
let updatedMeta = 0;
let skipped = 0;

for (const r of repos) {
  if (r.archived || r.fork) continue;
  const low = r.name.toLowerCase();
  const isHub = low === HUB_REPO;
  if (!isHub && !pubSet.has(low)) continue;

  const ov = getOverride(r.name);
  const curTopics = (r.topics || []).map((t) => t.toLowerCase()).filter(validTopic);
  const desiredTopics = isHub ? HUB_TOPICS : ['minary-studio', 'free', ...(ov.topics || [])];
  const mergedTopics = [...new Set([...curTopics, ...desiredTopics.map((t) => String(t).toLowerCase().trim()).filter(validTopic)])].slice(0, 20);
  const needTopics = mergedTopics.length > 0 && (mergedTopics.length !== curTopics.length || mergedTopics.some((t) => !curTopics.includes(t)));

  const curDesc = String(r.description || '').trim();
  const fallbackDesc = truncateDesc(ov.subtitleEn || ov.description || ov.descriptionKo || ov.subtitleKo || '');
  const needDesc = !isHub && !curDesc && Boolean(fallbackDesc);

  const curHome = String(r.homepage || '').trim();
  const desiredHome = desiredHomepageFor(r, ov, isHub);
  const needHome = !isHub && desiredHome && desiredHome !== curHome;

  if (!needTopics && !needDesc && !needHome) continue;

  if (DRY_RUN) {
    if (needTopics) {
      const added = mergedTopics.filter((t) => !curTopics.includes(t));
      console.log(`[dry-run] topics   ${ORG}/${r.name}: +[${added.join(', ')}] (total ${mergedTopics.length})`);
      updatedTopics++;
    }
    if (needDesc || needHome) {
      console.log(`[dry-run] meta     ${ORG}/${r.name}:${needDesc ? ` desc="${fallbackDesc.slice(0, 60)}..."` : ''}${needHome ? ` home="${desiredHome}"` : ''}`);
      updatedMeta++;
    }
    continue;
  }

  try {
    if (needTopics) {
      await ghApi(`/repos/${ORG}/${r.name}/topics`, {
        method: 'PUT',
        body: JSON.stringify({ names: mergedTopics }),
      });
      updatedTopics++;
      console.log(`✓ topics   ${ORG}/${r.name}: [${mergedTopics.join(', ')}]`);
    }
    if (needDesc || needHome) {
      const patch = {};
      if (needDesc) patch.description = fallbackDesc;
      if (needHome) patch.homepage = desiredHome;
      await ghApi(`/repos/${ORG}/${r.name}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      updatedMeta++;
      console.log(`✓ meta     ${ORG}/${r.name}: ${Object.keys(patch).join(', ')}`);
    }
  } catch (e) {
    skipped++;
    console.log(`- skipped  ${ORG}/${r.name} (${e.status === 403 ? 'no write access / 403' : e.message})`);
  }
}

// ── 조직 프로필 README (MinaryHub/.github/profile/README.md) 멱등 갱신 ──
const orgReadme = `# Minary Studio (${ORG})

**${(cfg.publish || []).length} free desktop utilities & zero-install 3D web simulators** — **Zero Ads · No Login · No Paywall · Built transparently with GitHub Actions.**

🌐 **Official Hub:** [${siteUrl.replace(/\/$/, '')}](${siteUrl})  
🌏 **Languages:** [English](${siteUrl}) · [한국어](${siteUrl}ko/) · [中文](${siteUrl}zh/) · [Русский](${siteUrl}ru/) · [Español](${siteUrl}es/) · [Português](${siteUrl}pt/) · [Tiếng Việt](${siteUrl}vi/alternatives/) · [Bahasa Indonesia](${siteUrl}id/alternatives/)

---

## ⚡ Flagship 3D Web Simulators (No Install)

| App | What it does | Launch |
|---|---|---|
| **Cosmic Scale 3D** | Zoom smoothly from subatomic particles to the observable universe | [Try Free](${siteUrl}apps/cosmic-scale-3d/) |
| **NetPulse Globe 3D** | Explore 735 real submarine fiber optic cables worldwide | [Try Free](${siteUrl}apps/netpulse-globe-3d/) |
| **AeroGlobe 3D** | Live real-time ADS-B aircraft traffic 3D globe | [Try Free](${siteUrl}apps/flight-tracker-3d/) |
| **MarineGlobe 3D** | Real open AIS global ship tracking globe | [Try Free](${siteUrl}apps/global-ship-tracker-3d/) |
| **TerraPulse 3D** | Live earthquakes (USGS), weather & air quality 3D globe | [Try Free](${siteUrl}apps/terra-pulse-3d/) |
| **Wind Tunnel 3D** | Interactive WebGL2 aerodynamics & airflow simulator | [Try Free](${siteUrl}apps/wind-tunnel-3d/) |
| **Room Cooling 3D** | Real-time AC airflow & HVAC cooling simulation | [Try Free](${siteUrl}apps/room-cooling-simulator-3d/) |

## 🛠 Free Desktop Tools (Local-First)

| Category | Apps |
|---|---|
| **CAD / CAE / Robotics** | [Kreate](${siteUrl}apps/kreate/) · [KStruct](${siteUrl}apps/kstruct/) · [KFlow](${siteUrl}apps/kflow/) · [KThermo](${siteUrl}apps/kthermo/) · [RobotEmulator](${siteUrl}apps/robotemulator/) · [ezBoard](${siteUrl}apps/ezboard/) |
| **Docs & Productivity** | [Kite-Writer](${siteUrl}apps/kite-writer/) (HWP/HWPX/DOCX) · [HanEng](${siteUrl}apps/haneng/) · [DeskCue](${siteUrl}apps/deskcue/) · [Curvo](${siteUrl}apps/curvo/) |
| **Dev & Network Ops** | [Kerminal](${siteUrl}apps/kerminal/) (SSH/SFTP/Serial) · [KetworkScanner](${siteUrl}apps/networkscanner/) · [NetEye](${siteUrl}apps/neteye/) · [BangDB Manager](${siteUrl}apps/bangdb-manager/) |

## 🔍 Free Alternatives Comparison Guides

${(cfg.alternatives || []).map((a) => `- [${a.titleEn}](${siteUrl}alternatives/${a.slug}/)`).join('\n')}

---

If you find these tools useful, feel free to share feedback or [support development via GitHub Sponsors](${cfg.sponsorUrl || 'https://github.com/sponsors/MinaryHub'}).
`;

if (DRY_RUN) {
  console.log(`[dry-run] org README: would upsert ${ORG}/.github/profile/README.md (${orgReadme.length} bytes)`);
} else {
  try {
    let sha = '';
    try {
      const existing = await ghApi(`/repos/${ORG}/.github/contents/profile/README.md`);
      sha = existing.sha || '';
      const cur = Buffer.from(String(existing.content || '').replace(/\s+/g, ''), 'base64').toString('utf8');
      if (cur === orgReadme) {
        console.log(`= org README unchanged (${ORG}/.github/profile/README.md)`);
        sha = 'UNCHANGED';
      }
    } catch (e) {
      if (e.status !== 404) throw e;
    }
    if (sha !== 'UNCHANGED') {
      await ghApi(`/repos/${ORG}/.github/contents/profile/README.md`, {
        method: 'PUT',
        body: JSON.stringify({
          message: sha ? `chore: sync ${ORG} org profile README` : `feat: add ${ORG} org profile README`,
          content: Buffer.from(orgReadme, 'utf8').toString('base64'),
          ...(sha ? { sha } : {}),
        }),
      });
      console.log(`✓ org README synced (${ORG}/.github/profile/README.md)`);
    }
  } catch (e) {
    console.log(`- skipped  org README (${e.status === 403 || e.status === 404 ? `HTTP ${e.status}` : e.message})`);
  }
}

console.log(`\nDone${DRY_RUN ? ' (dry-run)' : ''}: repos=${repos.length}, topics=${updatedTopics}, meta=${updatedMeta}, skipped=${skipped}`);
