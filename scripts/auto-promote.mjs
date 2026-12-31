// Minary Studio 홍보 자동화 스크립트 (의존성 0, Node.js 22 내장 API만 사용)
// 모드:
//   --mode=social  신규 릴리스 또는 48개 앱 순환 스포트라이트를 설정된 공식 API 채널로 자동 발행
//   --mode=weekly  GeekNews · Reddit · V2EX · Habr · 동남아 복붙용 주간 브리핑 GitHub Issue 생성
// 옵션:
//   --dry-run      외부 쓰기(SNS 발행, Issue 생성/수정) 없이 생성 결과만 출력
//   --app=<slug>   특정 앱 강제 지정
//   --local        로컬 data/repos.json 우선 사용 (없으면 라이브 fetch)
import crypto from 'node:crypto';
import { readFile } from 'node:fs/promises';

const args = process.argv.slice(2);
const argVal = (prefix) => {
  const hit = args.find((a) => a.startsWith(prefix));
  return hit ? hit.slice(prefix.length).trim() : '';
};

const MODE = (argVal('--mode=') || process.env.PROMO_MODE || 'social').toLowerCase();
const DRY_RUN = args.includes('--dry-run') || String(process.env.DRY_RUN || '').toLowerCase() === 'true';
const TARGET_APP = argVal('--app=') || process.env.TARGET_APP || '';
const ONLY_CHANNELS = (argVal('--channels=') || process.env.ONLY_CHANNELS || '')
  .split(',')
  .map((s) => s.trim().toLowerCase())
  .filter(Boolean);
const USE_LOCAL = args.includes('--local');

const GH_REPO = process.env.GITHUB_REPOSITORY || 'MinaryHub/MinaryHub.github.io';
const GH_TOKEN = process.env.GITHUB_TOKEN || '';
const STATE_LABEL = 'promo-state';
const STATE_TITLE = '[Automation] Promo History State';
const DIGEST_LABEL = 'promo-digest';
const COOLDOWN_MS = 30 * 24 * 60 * 60 * 1000;

const slugOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const cleanLine = (s) => String(s || '').replace(/\s+/g, ' ').trim();
const escHtml = (s) => String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
const truncate = (s, max) => {
  const str = cleanLine(s);
  if (str.length <= max) return str;
  return str.slice(0, Math.max(0, max - 1)).trimEnd() + '…';
};
const withUtm = (url, source) => `${url}${url.includes('?') ? '&' : '?'}utm_source=${encodeURIComponent(source)}`;

// ── 설정 & 데이터 로딩 ────────────────────────────────────────
const cfg = JSON.parse(await readFile('config.json', 'utf8'));
const regional = JSON.parse(await readFile('data-i18n/regional.json', 'utf8').catch(() => '{}'));
const siteUrl = (cfg.siteUrl || 'https://minary.studio').replace(/\/+$/, '') + '/';

async function loadReposData() {
  if (USE_LOCAL) {
    try {
      return JSON.parse(await readFile('data/repos.json', 'utf8'));
    } catch {
      console.log('ℹ Local data/repos.json not found — fetching live');
    }
  }
  const res = await fetch(`${siteUrl}data/repos.json`, { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error(`Failed to fetch ${siteUrl}data/repos.json (HTTP ${res.status})`);
  return res.json();
}

const reposData = await loadReposData();
const pubSet = new Set((cfg.publish || []).map((s) => String(s).toLowerCase()));
const allRepos = (reposData.repos || []).filter((r) => r?.name && pubSet.has(r.name.toLowerCase()));
if (!allRepos.length) throw new Error('No published apps found in repos.json');

const isWebApp = (r) => {
  const ov = cfg.overrides?.[r.name] || {};
  const tab = ov.tab || r.tab;
  if (tab === 'web') return true;
  if (tab === 'apps') return false;
  if (tab === 'algorithms') return Boolean((ov.web || r.web) && !(r.release?.assets?.length));
  return Boolean((ov.web || r.web) && !(r.release?.assets?.length));
};

const appUrl = (r, lang = 'en') => {
  const prefix = lang === 'en' ? '' : `${lang}/`;
  return `${siteUrl}${prefix}apps/${slugOf(r.name)}/`;
};

const appMeta = (r) => {
  const slug = slugOf(r.name);
  const ov = cfg.overrides?.[r.name] || {};
  const regZh = regional.apps?.[r.name]?.zh || null;
  const regRu = regional.apps?.[r.name]?.ru || null;
  const regEs = regional.apps?.[r.name]?.es || null;
  const regPt = regional.apps?.[r.name]?.pt || null;
  const displayName = ov.displayName || r.displayName || r.name;
  const subtitleEn = cleanLine(ov.subtitleEn || r.subtitleEn || ov.descriptionEn || r.descriptionEn || ov.description || r.description || '');
  const descEn = cleanLine(ov.descriptionEn || r.descriptionEn || ov.description || r.description || subtitleEn || displayName);
  const subtitleKo = cleanLine(ov.subtitleKo || r.subtitleKo || ov.descriptionKo || r.descriptionKo || subtitleEn);
  const descKo = cleanLine(ov.descriptionKo || r.descriptionKo || subtitleKo || descEn);
  const titleRu = regRu?.displayName || displayName;
  const descRu = cleanLine(regRu?.description || regRu?.subtitle || descEn);
  const descZh = cleanLine(regZh?.description || regZh?.subtitle || descEn);
  const titleEs = regEs?.displayName || displayName;
  const descEs = cleanLine(regEs?.description || regEs?.subtitle || descEn);
  const titlePt = regPt?.displayName || displayName;
  const descPt = cleanLine(regPt?.description || regPt?.subtitle || descEn);
  const tag = r.release?.tag || r.version || '';
  const publishedAt = r.release?.publishedAt || r.pushedAt || reposData.generatedAt || new Date().toISOString();
  const web = isWebApp(r);
  const webappUrl = (web || ov.web || r.web) ? `${siteUrl}webapps/${slug}/` : '';
  const topics = [...new Set([...(ov.topics || []), ...(r.topics || [])].map((t) => String(t).toLowerCase().trim()).filter(Boolean))];
  const platforms = [];
  const assets = r.release?.assets || [];
  if (assets.some((a) => /\.(exe|msi|zip)$/i.test(a.name) && /win/i.test(a.name) || /\.exe$|\.msi$/i.test(a.name))) platforms.push('Windows');
  if (assets.some((a) => /\.dmg$|\.pkg$/i.test(a.name) || /mac|darwin/i.test(a.name))) platforms.push('macOS');
  if (assets.some((a) => /\.AppImage$|\.deb$|\.rpm$/i.test(a.name) || /linux/i.test(a.name))) platforms.push('Linux');
  if (assets.some((a) => /\.apk$/i.test(a.name))) platforms.push('Android');
  if (web || r.web) platforms.push('Web');
  return {
    name: r.name, slug, displayName, subtitleEn, descEn, subtitleKo, descKo,
    titleRu, descRu, descZh, titleEs, descEs, titlePt, descPt,
    tag, publishedAt, isWeb: web, webUrl: ov.web || r.web || '', webappUrl,
    topics, platforms: [...new Set(platforms)], raw: r,
  };
};

// ── GitHub Issue 기반 상태 저장소 (main 브랜치 오염 방지) ──────
function emptyState() {
  return { version: 1, lastRunAt: '', lastKind: '', apps: {}, devtoPublished: [], weeklyUsed: [], weeklyAltUsed: [] };
}

async function ghApi(path, opts = {}) {
  const res = await fetch(`https://api.github.com${path}`, {
    ...opts,
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      Authorization: `Bearer ${GH_TOKEN}`,
      ...(opts.body ? { 'Content-Type': 'application/json' } : {}),
      ...(opts.headers || {}),
    },
  });
  const text = await res.text();
  const data = text ? (() => { try { return JSON.parse(text); } catch { return {}; } })() : {};
  if (!res.ok) throw new Error(`GitHub ${path} HTTP ${res.status}: ${data.message || text.slice(0, 120)}`);
  return data;
}

async function ensureLabel(name, color, description) {
  if (!GH_TOKEN || DRY_RUN) return;
  try {
    await ghApi(`/repos/${GH_REPO}/labels`, {
      method: 'POST',
      body: JSON.stringify({ name, color, description }),
    });
  } catch (e) {
    if (!String(e.message).includes('422')) console.warn(`⚠ Label ${name}: ${e.message}`);
  }
}

async function loadState() {
  if (!GH_TOKEN) return { state: emptyState(), issueNumber: null };
  try {
    const issues = await ghApi(`/repos/${GH_REPO}/issues?labels=${encodeURIComponent(STATE_LABEL)}&state=all&per_page=10`);
    const hit = Array.isArray(issues) ? issues.find((i) => i.title === STATE_TITLE) || issues[0] : null;
    if (!hit) return { state: emptyState(), issueNumber: null };
    const m = String(hit.body || '').match(/```json\s*([\s\S]*?)\s*```/);
    if (!m) return { state: emptyState(), issueNumber: hit.number };
    const parsed = JSON.parse(m[1]);
    return {
      state: { ...emptyState(), ...parsed, apps: parsed.apps || {}, devtoPublished: parsed.devtoPublished || [], weeklyUsed: parsed.weeklyUsed || [], weeklyAltUsed: parsed.weeklyAltUsed || [] },
      issueNumber: hit.number,
    };
  } catch (e) {
    console.warn(`⚠ Could not read promo state issue (${e.message}) — using empty state`);
    return { state: emptyState(), issueNumber: null };
  }
}

async function saveState(state, issueNumber) {
  if (!GH_TOKEN || DRY_RUN) return;
  state.lastRunAt = new Date().toISOString();
  const body = `Automated promotion history state (JSON). Do not edit manually.\n\n\`\`\`json\n${JSON.stringify(state, null, 2)}\n\`\`\`\n`;
  await ensureLabel(STATE_LABEL, '0e8a16', 'State storage for automated promotion workflow');
  if (issueNumber) {
    await ghApi(`/repos/${GH_REPO}/issues/${issueNumber}`, {
      method: 'PATCH',
      body: JSON.stringify({ title: STATE_TITLE, body, state: 'open', labels: [STATE_LABEL] }),
    });
  } else {
    await ghApi(`/repos/${GH_REPO}/issues`, {
      method: 'POST',
      body: JSON.stringify({ title: STATE_TITLE, body, labels: [STATE_LABEL] }),
    });
  }
}

// ── 이미지 URL 검증 (OG 카드 -> WebP 썸네일 -> 기본 og.png) ───
async function resolveImageUrl(slug) {
  if (slug === 'hub') return `${siteUrl}og.png`;
  const candidates = [
    `${siteUrl}og/app-${slug}-en.png`,
    `${siteUrl}thumbs/${slug}.webp`,
    `${siteUrl}og.png`,
  ];
  for (const url of candidates) {
    try {
      const r = await fetch(url, { method: 'HEAD' });
      if (r.ok) return url;
    } catch {}
  }
  return `${siteUrl}og.png`;
}

function buildHubMeta() {
  return {
    name: 'MinaryHub.github.io',
    slug: 'hub',
    displayName: 'Minary Studio',
    subtitleEn: '48 free local-first desktop utilities & zero-install 3D WebGL simulators',
    descEn: 'An open catalog of 48 free local-first desktop utilities (Rust 3D CAD, 7-step guided FEA, CFD, thermal, multi-vendor industrial robot emulator, SSH/SFTP client, LAN scanner, DB GUI) and 24 instant browser 3D WebGL simulators (735 submarine cables, cosmic scale, wind tunnel, live ADS-B & AIS globes) — zero ads, zero login, no paywall.',
    subtitleKo: '광고·로그인 없는 무료 데스크톱 유틸리티 & 무설치 3D 웹 시뮬레이터 48종',
    descKo: '광고·로그인·결제 없이 바로 쓰는 무료 데스크톱 유틸리티 24종과 무설치 3D WebGL 시뮬레이터 24종 모음입니다.',
    titleRu: 'Minary Studio — 48 бесплатных программ и 3D веб-симуляторов',
    descRu: 'Каталог из 48 бесплатных локальных утилит (3D CAD, FEA, CFD, SSH/SFTP, сканер LAN) и 24 браузерных 3D WebGL-симуляторов без рекламы и регистрации.',
    descZh: '收录 48 款零广告、免注册的免费本地桌面工具（3D CAD/FEA/CFD、SSH、局域网扫描）与 24 款免安装 3D WebGL 网页仿真器。',
    titleEs: 'Minary Studio — 48 apps gratuitas de escritorio y simuladores 3D web',
    descEs: 'Catálogo gratuito de 48 herramientas locales (CAD 3D, FEA, CFD, SSH/SFTP, escáner LAN) y 24 simuladores 3D WebGL en el navegador sin anuncios ni registro.',
    titlePt: 'Minary Studio — 48 apps gratuitos para PC e simuladores 3D no navegador',
    descPt: 'Catálogo gratuito com 48 utilitários locais (CAD 3D, FEA, CFD, SSH/SFTP, scanner LAN) e 24 simuladores 3D WebGL direto no navegador sem anúncios nem cadastro.',
    tag: '',
    publishedAt: new Date().toISOString(),
    isWeb: true,
    isHub: true,
    webUrl: siteUrl,
    webappUrl: `${siteUrl}web/`,
    topics: ['showdev', 'opensource', 'webdev', 'webgl'],
    platforms: ['WebGL Browser', 'Windows', 'macOS', 'Linux', 'Android'],
    raw: { name: 'hub', release: null },
  };
}

// ── 홍보 대상 앱 선택 ─────────────────────────────────────────
function selectTargetApp(state) {
  const metas = allRepos.map(appMeta);
  if (TARGET_APP) {
    const low = TARGET_APP.toLowerCase();
    if (['hub', 'minary-studio', 'portfolio'].includes(low)) {
      return { app: buildHubMeta(), reason: 'hub' };
    }
    const hit = metas.find((m) => m.name.toLowerCase() === low || m.slug === low);
    if (!hit) throw new Error(`Target app "${TARGET_APP}" not found among published apps`);
    return { app: hit, reason: 'manual' };
  }

  // 우선순위 1: 신규 릴리스 태그가 아직 홍보되지 않은 앱
  const newReleases = metas
    .filter((m) => m.tag && m.raw.release?.tag && state.apps[m.slug]?.lastTag !== m.raw.release.tag)
    .sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt));
  if (newReleases.length) return { app: newReleases[0], reason: 'release' };

  // 우선순위 2: 30일 쿨다운 순환 스포트라이트 (웹/데스크톱 교차)
  const orderIdx = new Map((cfg.order || []).map((n, i) => [String(n).toLowerCase(), i]));
  const ordered = [...metas].sort((a, b) => {
    const ia = orderIdx.has(a.name.toLowerCase()) ? orderIdx.get(a.name.toLowerCase()) : 9999;
    const ib = orderIdx.has(b.name.toLowerCase()) ? orderIdx.get(b.name.toLowerCase()) : 9999;
    return ia !== ib ? ia - ib : a.displayName.localeCompare(b.displayName, 'en');
  });

  const now = Date.now();
  const eligible = ordered.filter((m) => {
    const prev = state.apps[m.slug]?.lastPromotedAt;
    return !prev || (now - new Date(prev).getTime()) > COOLDOWN_MS;
  });
  const pool = eligible.length ? eligible : [...ordered].sort((a, b) => {
    const ta = new Date(state.apps[a.slug]?.lastPromotedAt || 0).getTime();
    const tb = new Date(state.apps[b.slug]?.lastPromotedAt || 0).getTime();
    return ta - tb;
  });
  const preferredWeb = state.lastKind === 'desktop';
  const alt = pool.find((m) => m.isWeb === preferredWeb);
  return { app: alt || pool[0], reason: 'spotlight' };
}

// ── Bluesky UTF-8 바이트 오프셋 facet 생성 ─────────────────────
function buildUrlFacets(text, url) {
  const idx = text.indexOf(url);
  if (idx < 0) return [];
  const enc = new TextEncoder();
  const byteStart = enc.encode(text.slice(0, idx)).length;
  const byteEnd = byteStart + enc.encode(url).length;
  return [{
    index: { byteStart, byteEnd },
    features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }],
  }];
}

// ── X (Twitter) OAuth 1.0a HMAC-SHA1 헤더 생성 (외부 의존성 0) ─
const rfc3986 = (str) =>
  encodeURIComponent(str).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

function buildOAuth1Header({ method, url, apiKey, apiSecret, accessToken, accessSecret }) {
  const oauthParams = {
    oauth_consumer_key: apiKey,
    oauth_nonce: crypto.randomBytes(16).toString('hex'),
    oauth_signature_method: 'HMAC-SHA1',
    oauth_timestamp: String(Math.floor(Date.now() / 1000)),
    oauth_token: accessToken,
    oauth_version: '1.0',
  };
  const paramString = Object.keys(oauthParams)
    .sort()
    .map((k) => `${rfc3986(k)}=${rfc3986(oauthParams[k])}`)
    .join('&');
  const baseString = `${method.toUpperCase()}&${rfc3986(url)}&${rfc3986(paramString)}`;
  const signingKey = `${rfc3986(apiSecret)}&${rfc3986(accessSecret)}`;
  oauthParams.oauth_signature = crypto.createHmac('sha1', signingKey).update(baseString).digest('base64');
  const header = Object.keys(oauthParams)
    .sort()
    .map((k) => `${rfc3986(k)}="${rfc3986(oauthParams[k])}"`)
    .join(', ');
  return `OAuth ${header}`;
}

// ── 채널별 카피 빌더 ──────────────────────────────────────────
function buildChannelCopy(app, reason, imageUrl) {
  const isHub = Boolean(app.isHub);
  const enBase = isHub ? siteUrl : appUrl(app.raw, 'en');
  const ruBase = isHub ? `${siteUrl}ru/` : (regional.apps?.[app.name]?.ru ? appUrl(app.raw, 'ru') : `${siteUrl}ru/`);
  const zhBase = isHub ? `${siteUrl}zh/` : (regional.apps?.[app.name]?.zh ? appUrl(app.raw, 'zh') : `${siteUrl}zh/`);
  const esBase = isHub ? `${siteUrl}es/` : (regional.apps?.[app.name]?.es ? appUrl(app.raw, 'es') : `${siteUrl}es/`);
  const ptBase = isHub ? `${siteUrl}pt/` : (regional.apps?.[app.name]?.pt ? appUrl(app.raw, 'pt') : `${siteUrl}pt/`);
  const kindBadge = isHub ? '48 Free Desktop & 3D Web Apps' : (app.isWeb ? 'No-Install 3D Web App' : 'Free Desktop App');
  const reasonHead = isHub
    ? 'Minary Studio — 48 Free Desktop Tools & 3D Web Simulators'
    : (reason === 'release' && app.tag ? `New release: ${app.displayName} ${app.tag}` : `Featured: ${app.displayName}`);
  const platText = app.platforms.length ? app.platforms.join(' · ') : (app.isWeb ? 'Browser' : 'Desktop');

  const shortLine = (utm, maxTotal = 260) => {
    const link = withUtm(enBase, utm);
    const tail = `\n\n${kindBadge} · Zero ads · No login\n${link}`;
    const headBudget = Math.max(40, maxTotal - tail.length - 2);
    const head = isHub ? reasonHead : `${reasonHead} — ${app.subtitleEn || app.descEn}`;
    return `${truncate(head, headBudget)}${tail}`;
  };

  const telegramEnUrl = withUtm(enBase, 'telegram');
  const telegramEnCaption = [
    `<b>${escHtml(reasonHead)}</b>`,
    `${escHtml(kindBadge)} · ${escHtml(platText)}`,
    '',
    escHtml(truncate(app.descEn, 450)),
    '',
    `Free · Zero ads · No login`,
    `<a href="${escHtml(telegramEnUrl)}">${escHtml(telegramEnUrl)}</a>`,
  ].join('\n');

  const telegramRuUrl = withUtm(ruBase, 'telegram_ru');
  const telegramRuHead = isHub
    ? app.titleRu
    : (reason === 'release' && app.tag ? `Обновление: ${app.titleRu} ${app.tag}` : `Бесплатный инструмент: ${app.titleRu}`);
  const telegramRuCaption = [
    `<b>${escHtml(telegramRuHead)}</b>`,
    `${escHtml(isHub ? '48 бесплатных программ и 3D веб-приложений' : (app.isWeb ? '3D веб-приложение без установки' : 'Бесплатная программа'))} · ${escHtml(platText)}`,
    '',
    escHtml(truncate(app.descRu, 450)),
    '',
    `Без рекламы и регистрации`,
    `<a href="${escHtml(telegramRuUrl)}">${escHtml(telegramRuUrl)}</a>`,
  ].join('\n');

  const telegramEsUrl = withUtm(esBase, 'telegram_es');
  const telegramEsHead = isHub
    ? app.titleEs
    : (reason === 'release' && app.tag ? `Nueva versión: ${app.titleEs} ${app.tag}` : `Herramienta gratuita: ${app.titleEs}`);
  const telegramEsCaption = [
    `<b>${escHtml(telegramEsHead)}</b>`,
    `${escHtml(isHub ? '48 apps gratuitas de escritorio y web 3D' : (app.isWeb ? 'App web 3D sin instalación' : 'Software gratuito'))} · ${escHtml(platText)}`,
    '',
    escHtml(truncate(app.descEs, 450)),
    '',
    `100% gratis · Sin anuncios ni registro`,
    `<a href="${escHtml(telegramEsUrl)}">${escHtml(telegramEsUrl)}</a>`,
  ].join('\n');

  const telegramPtUrl = withUtm(ptBase, 'telegram_pt');
  const telegramPtHead = isHub
    ? app.titlePt
    : (reason === 'release' && app.tag ? `Nova versão: ${app.titlePt} ${app.tag}` : `Ferramenta gratuita: ${app.titlePt}`);
  const telegramPtCaption = [
    `<b>${escHtml(telegramPtHead)}</b>`,
    `${escHtml(isHub ? '48 apps gratuitos para PC e web 3D' : (app.isWeb ? 'App web 3D sem instalação' : 'Programa gratuito'))} · ${escHtml(platText)}`,
    '',
    escHtml(truncate(app.descPt, 450)),
    '',
    `100% grátis · Sem anúncios nem cadastro`,
    `<a href="${escHtml(telegramPtUrl)}">${escHtml(telegramPtUrl)}</a>`,
  ].join('\n');

  const bskyUrl = withUtm(enBase, 'bluesky');
  const bskyText = shortLine('bluesky', 260);
  const bskyFacets = buildUrlFacets(bskyText, bskyUrl);
  const xText = shortLine('x', 260);
  const mastoHead = `${reasonHead} (${kindBadge} · ${platText})`;
  const mastoTags = ['#minarystudio', '#freeapps', ...app.topics.slice(0, 3).map((t) => '#' + t.replace(/[^a-z0-9_]/gi, '')).filter((h) => h.length > 1)].join(' ');
  const mastoTail = `\n\nZero ads · No login · Free\n${withUtm(enBase, 'mastodon')}\n\n${mastoTags}`;
  const mastoDescBudget = Math.max(60, 480 - mastoHead.length - mastoTail.length - 2);
  const rawMastoText = `${mastoHead}\n\n${truncate(app.descEn, mastoDescBudget)}${mastoTail}`.trim();
  const mastoText = rawMastoText.length > 495 ? truncate(rawMastoText, 495) : rawMastoText;

  const devtoUrl = withUtm(enBase, 'devto');
  const devtoTags = isHub
    ? ['showdev', 'opensource', 'webdev', 'programming']
    : [...new Set(['opensource', ...app.topics.map((t) => t.replace(/[^a-z0-9]/g, '')).filter((t) => t.length >= 2 && t.length <= 20)])].slice(0, 4);
  const devtoKind = kindBadge.replace(/^Free\s+/i, '');
  const devtoTitle = isHub
    ? 'I Built 48 Free Desktop Tools & Zero-Install 3D WebGL Simulators (Zero Ads, No Login)'
    : truncate(
      reason === 'release' && app.tag
        ? `${app.displayName} ${app.tag} — Free ${devtoKind} (No Ads, No Login)`
        : `${app.displayName}: ${truncate(app.subtitleEn || `Free ${devtoKind}`, 65)}`,
      125,
    );
  const devtoWebappUrl = app.webappUrl ? withUtm(app.webappUrl, 'devto') : '';
  const devtoBody = isHub ? [
    `> **[Minary Studio](${devtoUrl})** is a personal catalog of **48 free desktop utilities and browser-instant 3D WebGL simulators** — all with **zero ads, zero sign-up, and no paywall**.`,
    '',
    `![Minary Studio](${imageUrl})`,
    '',
    `## 24 Zero-Install 3D WebGL Simulators (Run Directly in Browser)`,
    '',
    `- **[NetPulse Globe 3D](${withUtm(`${siteUrl}webapps/netpulse-globe-3d/`, 'devto')})** — Explore 735 real submarine fiber optic cables & fault rerouting`,
    `- **[Cosmic Scale 3D](${withUtm(`${siteUrl}webapps/cosmic-scale-3d/`, 'devto')})** — Scroll seamlessly from subatomic particles to the observable universe`,
    `- **[Wind Tunnel 3D](${withUtm(`${siteUrl}webapps/wind-tunnel-3d/`, 'devto')})** — Interactive WebGL2 aerodynamics simulator with custom \`.glb/.gltf/.obj/.stl\` upload`,
    `- **[Room Cooling Simulator 3D](${withUtm(`${siteUrl}webapps/room-cooling-simulator-3d/`, 'devto')})** — Live 3D AC airflow & HVAC cooling simulation`,
    `- **[AeroGlobe 3D](${withUtm(`${siteUrl}webapps/flight-tracker-3d/`, 'devto')})** · **[MarineGlobe 3D](${withUtm(`${siteUrl}webapps/global-ship-tracker-3d/`, 'devto')})** · **[TerraPulse 3D](${withUtm(`${siteUrl}webapps/terra-pulse-3d/`, 'devto')})** — Live ADS-B aircraft, open AIS ships, and USGS earthquakes`,
    '',
    `Browse all 24 browser apps: [${withUtm(`${siteUrl}web/`, 'devto')}](${withUtm(`${siteUrl}web/`, 'devto')})`,
    '',
    `## 24 Free Local-First Desktop Utilities (Rust · Flutter · Go · C++)`,
    '',
    `- **Engineering & CAE:** [Kreate](${withUtm(`${siteUrl}apps/kreate/`, 'devto')}) (3D CAD in Rust/wgpu), [KStruct](${withUtm(`${siteUrl}apps/kstruct/`, 'devto')}) (7-step guided FEA for STEP/STL), [KFlow](${withUtm(`${siteUrl}apps/kflow/`, 'devto')}) (CFD), [KThermo](${withUtm(`${siteUrl}apps/kthermo/`, 'devto')}) (thermal FEA/FVM), [BIM StressSim 3D](${withUtm(`${siteUrl}apps/bim-stress-sim-3d/`, 'devto')}), [RobotEmulator](${withUtm(`${siteUrl}apps/robotemulator/`, 'devto')}) (93 industrial robots across 7 vendors + Modbus TCP / OPC UA)`,
    `- **Dev & Network Ops:** [Kerminal](${withUtm(`${siteUrl}apps/kerminal/`, 'devto')}) (cross-platform SSH/SFTP/serial with no cloud account), [KetworkScanner](${withUtm(`${siteUrl}apps/networkscanner/`, 'devto')}) (clean LAN IP/port scanner), [NetEye](${withUtm(`${siteUrl}apps/neteye/`, 'devto')}) (passive OT/ICS security monitor), [BangDB Manager](${withUtm(`${siteUrl}apps/bangdb-manager/`, 'devto')}) (SQL, MongoDB & Redis GUI)`,
    '',
    `## Free Alternatives Comparison Guides`,
    '',
    `Comparing against commercial tools (ANSYS, SketchUp, PuTTY/Termius, Advanced IP Scanner, Flightradar24, Hancom Office): [${withUtm(`${siteUrl}alternatives/`, 'devto')}](${withUtm(`${siteUrl}alternatives/`, 'devto')})`,
    '',
    `## Multilingual Editions`,
    '',
    `- **Español:** [${withUtm(esBase, 'devto')}](${withUtm(esBase, 'devto')}) — ${app.descEs}`,
    `- **Português:** [${withUtm(ptBase, 'devto')}](${withUtm(ptBase, 'devto')}) — ${app.descPt}`,
    `- **简体中文:** [${withUtm(zhBase, 'devto')}](${withUtm(zhBase, 'devto')}) — ${app.descZh}`,
    `- **Русский:** [${withUtm(ruBase, 'devto')}](${withUtm(ruBase, 'devto')}) — ${app.descRu}`,
    `- **Tiếng Việt / Bahasa Indonesia:** [Free Alternatives (VI)](${withUtm(`${siteUrl}vi/alternatives/`, 'devto')}) · [Alternatif Gratis (ID)](${withUtm(`${siteUrl}id/alternatives/`, 'devto')})`,
    '',
    `Everything is built transparently via GitHub Actions with zero ads and zero mandatory sign-up. There are still plenty of rough edges — honest feedback and bug reports are always welcome!`,
  ].join('\n') : [
    `> **${app.displayName}** is part of [Minary Studio](${withUtm(siteUrl, 'devto')}) — a collection of free desktop utilities and zero-install 3D web simulators with **zero ads, no sign-up, and no paywall**.`,
    '',
    `![${app.displayName}](${imageUrl})`,
    '',
    `## What it does`,
    '',
    app.descEn,
    '',
    `## Quick details`,
    '',
    `- **Category:** ${kindBadge}`,
    app.tag ? `- **Latest version:** \`${app.tag}\`` : null,
    `- **Platforms:** ${platText}`,
    `- **Price:** Free (no ads, no account required)`,
    `- **Try / Download:** [${devtoUrl}](${devtoUrl})`,
    devtoWebappUrl ? `- **Launch in Browser (No Install):** [${devtoWebappUrl}](${devtoWebappUrl})` : null,
    '',
    `## Multilingual Editions`,
    '',
    `- **Español:** [${withUtm(esBase, 'devto')}](${withUtm(esBase, 'devto')}) — ${truncate(app.descEs, 160)}`,
    `- **Português:** [${withUtm(ptBase, 'devto')}](${withUtm(ptBase, 'devto')}) — ${truncate(app.descPt, 160)}`,
    `- **简体中文:** [${withUtm(zhBase, 'devto')}](${withUtm(zhBase, 'devto')}) — ${truncate(app.descZh, 140)}`,
    `- **Русский:** [${withUtm(ruBase, 'devto')}](${withUtm(ruBase, 'devto')}) — ${truncate(app.descRu, 160)}`,
    `- **Tiếng Việt / Bahasa Indonesia:** [Free Alternatives (VI)](${withUtm(`${siteUrl}vi/alternatives/`, 'devto')}) · [Alternatif Gratis (ID)](${withUtm(`${siteUrl}id/alternatives/`, 'devto')})`,
    '',
    `## More free tools`,
    '',
    `Explore all free desktop & 3D web apps at [minary.studio](${withUtm(siteUrl, 'devto')}). Feedback and bug reports are always welcome!`,
  ].filter((l) => l !== null).join('\n');

  const discordPayload = {
    username: 'Minary Studio',
    embeds: [{
      title: reasonHead,
      description: truncate(app.descEn, 400),
      url: withUtm(enBase, 'discord'),
      color: 0x2f5bea,
      image: { url: imageUrl },
      fields: [
        { name: 'Type', value: kindBadge, inline: true },
        { name: 'Version', value: app.tag || 'Live', inline: true },
        { name: 'Platforms', value: platText, inline: true },
      ],
      footer: { text: 'Minary Studio · Free · Zero Ads · No Login' },
      timestamp: new Date().toISOString(),
    }],
  };

  return {
    enBase, ruBase, zhBase, esBase, ptBase, imageUrl, kindBadge, reasonHead, platText,
    telegramEnUrl, telegramEnCaption, telegramRuUrl, telegramRuCaption,
    telegramEsUrl, telegramEsCaption, telegramPtUrl, telegramPtCaption,
    bskyUrl, bskyText, bskyFacets, xText, mastoText,
    devtoTitle, devtoBody, devtoTags, devtoUrl, discordPayload,
  };
}

// ── 6개 무료 공식 API 어댑터 ──────────────────────────────────
async function postTelegram({ token, chatId, caption, imageUrl, buttonUrl, buttonLabel }) {
  const endpoint = `https://api.telegram.org/bot${token}`;
  const markup = { inline_keyboard: [[{ text: buttonLabel, url: buttonUrl }]] };
  let r = await fetch(`${endpoint}/sendPhoto`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ chat_id: chatId, photo: imageUrl, caption, parse_mode: 'HTML', reply_markup: markup }),
  });
  if (!r.ok) {
    r = await fetch(`${endpoint}/sendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ chat_id: chatId, text: caption, parse_mode: 'HTML', reply_markup: markup }),
    });
  }
  const j = await r.json().catch(() => ({}));
  if (!r.ok || !j.ok) throw new Error(j.description || `HTTP ${r.status}`);
  return `message_id=${j.result?.message_id}`;
}

async function postBluesky(app, copy) {
  const pds = (process.env.BLUESKY_PDS || 'https://bsky.social').replace(/\/+$/, '');
  const sRes = await fetch(`${pds}/xrpc/com.atproto.server.createSession`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ identifier: process.env.BLUESKY_HANDLE.trim().replace(/^@/, ''), password: process.env.BLUESKY_APP_PASSWORD.trim() }),
  });
  const sess = await sRes.json().catch(() => ({}));
  if (!sRes.ok || !sess.accessJwt) throw new Error(sess.message || `Auth HTTP ${sRes.status}`);

  let thumbBlob = null;
  try {
    const imgRes = await fetch(copy.imageUrl);
    if (imgRes.ok) {
      const mime = imgRes.headers.get('content-type') || 'image/png';
      const bytes = new Uint8Array(await imgRes.arrayBuffer());
      const up = await fetch(`${pds}/xrpc/com.atproto.repo.uploadBlob`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${sess.accessJwt}`, 'Content-Type': mime },
        body: bytes,
      });
      const upJ = await up.json().catch(() => ({}));
      if (up.ok && upJ.blob) thumbBlob = upJ.blob;
    }
  } catch {}

  const external = {
    uri: copy.bskyUrl,
    title: `${app.displayName} — ${copy.kindBadge}`,
    description: truncate(app.descEn, 200),
    ...(thumbBlob ? { thumb: thumbBlob } : {}),
  };
  const recRes = await fetch(`${pds}/xrpc/com.atproto.repo.createRecord`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${sess.accessJwt}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      repo: sess.did,
      collection: 'app.bsky.feed.post',
      record: {
        $type: 'app.bsky.feed.post',
        text: copy.bskyText,
        facets: copy.bskyFacets,
        embed: { $type: 'app.bsky.embed.external', external },
        createdAt: new Date().toISOString(),
      },
    }),
  });
  const recJ = await recRes.json().catch(() => ({}));
  if (!recRes.ok) throw new Error(recJ.message || `Post HTTP ${recRes.status}`);
  return recJ.uri || 'ok';
}

async function postMastodon(app, copy) {
  let instance = process.env.MASTODON_INSTANCE.trim().replace(/\/+$/, '');
  if (!/^https?:\/\//i.test(instance)) instance = `https://${instance}`;
  const headers = { Authorization: `Bearer ${process.env.MASTODON_ACCESS_TOKEN.trim()}` };
  let mediaIds = [];
  try {
    const imgRes = await fetch(copy.imageUrl);
    if (imgRes.ok) {
      const mime = imgRes.headers.get('content-type') || 'image/png';
      const ext = mime.includes('webp') ? 'webp' : 'png';
      const fd = new FormData();
      fd.append('file', new Blob([await imgRes.arrayBuffer()], { type: mime }), `${app.slug}.${ext}`);
      fd.append('description', `${app.displayName} — ${truncate(app.subtitleEn || app.descEn, 160)}`);
      const mRes = await fetch(`${instance}/api/v2/media`, { method: 'POST', headers, body: fd });
      const mJ = await mRes.json().catch(() => ({}));
      if (mRes.ok && mJ.id) mediaIds = [mJ.id];
    }
  } catch {}

  const res = await fetch(`${instance}/api/v1/statuses`, {
    method: 'POST',
    headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ status: copy.mastoText, ...(mediaIds.length ? { media_ids: mediaIds } : {}) }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
  return j.url || j.id || 'ok';
}

async function postX(copy) {
  const url = 'https://api.x.com/2/tweets';
  const auth = buildOAuth1Header({
    method: 'POST', url,
    apiKey: process.env.X_API_KEY,
    apiSecret: process.env.X_API_SECRET,
    accessToken: process.env.X_ACCESS_TOKEN,
    accessSecret: process.env.X_ACCESS_SECRET,
  });
  const res = await fetch(url, {
    method: 'POST',
    headers: { Authorization: auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: copy.xText }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.detail || j.title || `HTTP ${res.status}`);
  return `tweet_id=${j.data?.id}`;
}

async function postDevto(app, copy) {
  const published = String(process.env.DEVTO_DRAFT || '').toLowerCase() !== 'true';
  const res = await fetch('https://dev.to/api/articles', {
    method: 'POST',
    headers: { 'api-key': process.env.DEVTO_API_KEY, 'Content-Type': 'application/json' },
    body: JSON.stringify({
      article: {
        title: copy.devtoTitle,
        published,
        body_markdown: copy.devtoBody,
        tags: copy.devtoTags,
        canonical_url: copy.enBase,
        main_image: copy.imageUrl,
      },
    }),
  });
  const j = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(j.error || `HTTP ${res.status}`);
  return j.url || `id=${j.id}`;
}

async function postDiscord(copy) {
  const res = await fetch(process.env.DISCORD_WEBHOOK_URL, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(copy.discordPayload),
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return `HTTP ${res.status}`;
}

// ── 모드 1: Social Autopost ───────────────────────────────────
async function runSocial() {
  const { state, issueNumber } = await loadState();
  const { app, reason } = selectTargetApp(state);
  const imageUrl = await resolveImageUrl(app.slug);
  const copy = buildChannelCopy(app, reason, imageUrl);

  console.log(`=== Auto Promote [mode=social${DRY_RUN ? ', DRY_RUN' : ''}] ===`);
  console.log(`Target : ${app.displayName} (${app.name}) [${reason}] ${app.tag || ''}`);
  console.log(`Type   : ${copy.kindBadge} | Platforms: ${copy.platText}`);
  console.log(`Image  : ${imageUrl}`);
  console.log(`X len  : ${copy.xText.length}/280 | Bluesky len: ${copy.bskyText.length}/300 | Mastodon len: ${copy.mastoText.length}/500 | facets: ${JSON.stringify(copy.bskyFacets)}`);
  if (DRY_RUN) {
    console.log('\n--- EN Short (X / Bluesky) ---\n' + copy.xText);
    console.log('\n--- Mastodon ---\n' + copy.mastoText);
    console.log('\n--- Telegram RU ---\n' + copy.telegramRuCaption);
    console.log('\n--- Telegram ES ---\n' + copy.telegramEsCaption);
    console.log('\n--- Telegram PT ---\n' + copy.telegramPtCaption);
    console.log('\n--- Dev.to Title / Tags ---\n' + copy.devtoTitle + ' | ' + copy.devtoTags.join(', '));
  }

  const adapters = [
    {
      name: 'telegram',
      enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_CHAT_ID),
      run: () => postTelegram({
        token: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_CHAT_ID,
        caption: copy.telegramEnCaption,
        imageUrl,
        buttonUrl: copy.telegramEnUrl,
        buttonLabel: app.isHub ? 'Explore All 48 Apps →' : (app.isWeb ? 'Launch 3D App →' : 'Download Free →'),
      }),
    },
    {
      name: 'telegram_ru',
      enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_RU_CHAT_ID),
      run: () => postTelegram({
        token: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_RU_CHAT_ID,
        caption: copy.telegramRuCaption,
        imageUrl,
        buttonUrl: copy.telegramRuUrl,
        buttonLabel: app.isWeb ? 'Открыть бесплатно →' : 'Скачать бесплатно →',
      }),
    },
    {
      name: 'telegram_es',
      enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ES_CHAT_ID),
      run: () => postTelegram({
        token: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_ES_CHAT_ID,
        caption: copy.telegramEsCaption,
        imageUrl,
        buttonUrl: copy.telegramEsUrl,
        buttonLabel: app.isWeb ? 'Abrir gratis →' : 'Descargar gratis →',
      }),
    },
    {
      name: 'telegram_pt',
      enabled: Boolean(process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_PT_CHAT_ID),
      run: () => postTelegram({
        token: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_PT_CHAT_ID,
        caption: copy.telegramPtCaption,
        imageUrl,
        buttonUrl: copy.telegramPtUrl,
        buttonLabel: app.isWeb ? 'Abrir grátis →' : 'Baixar grátis →',
      }),
    },
    {
      name: 'bluesky',
      enabled: Boolean(process.env.BLUESKY_HANDLE && process.env.BLUESKY_APP_PASSWORD),
      run: () => postBluesky(app, copy),
    },
    {
      name: 'mastodon',
      enabled: Boolean(process.env.MASTODON_INSTANCE && process.env.MASTODON_ACCESS_TOKEN),
      run: () => postMastodon(app, copy),
    },
    {
      name: 'x',
      enabled: Boolean(process.env.X_API_KEY && process.env.X_API_SECRET && process.env.X_ACCESS_TOKEN && process.env.X_ACCESS_SECRET),
      run: () => postX(copy),
    },
    {
      name: 'devto',
      enabled: Boolean(process.env.DEVTO_API_KEY),
      skipReason: state.devtoPublished.includes(app.slug) ? 'already published on Dev.to' : '',
      run: () => postDevto(app, copy),
    },
    {
      name: 'discord',
      enabled: Boolean(process.env.DISCORD_WEBHOOK_URL),
      run: () => postDiscord(copy),
    },
  ];

  let okCount = 0;
  for (const ad of adapters) {
    if (ONLY_CHANNELS.length && !ONLY_CHANNELS.includes(ad.name)) {
      console.log(`ℹ ${ad.name}: skipped (filtered by channels=${ONLY_CHANNELS.join(',')})`);
      continue;
    }
    if (!ad.enabled) {
      console.log(`ℹ ${ad.name}: skipped (missing secrets)`);
      continue;
    }
    if (ad.skipReason) {
      console.log(`ℹ ${ad.name}: skipped (${ad.skipReason})`);
      continue;
    }
    if (DRY_RUN) {
      console.log(`✓ ${ad.name}: [dry-run] ready to post`);
      continue;
    }
    try {
      const info = await ad.run();
      okCount++;
      console.log(`✓ ${ad.name}: posted (${info})`);
      if (ad.name === 'devto' && !state.devtoPublished.includes(app.slug)) state.devtoPublished.push(app.slug);
    } catch (e) {
      console.error(`✗ ${ad.name}: failed (${e.message})`);
    }
  }

  if (okCount > 0 && !DRY_RUN) {
    const prev = state.apps[app.slug] || {};
    state.apps[app.slug] = {
      lastPromotedAt: new Date().toISOString(),
      lastTag: app.raw.release?.tag || prev.lastTag || '',
      count: (prev.count || 0) + 1,
    };
    if (!app.isHub) state.lastKind = app.isWeb ? 'web' : 'desktop';
    await saveState(state, issueNumber);
    console.log(`✓ State updated (${okCount} channel(s) posted)`);
  }
}

// ── 모드 2: Weekly Human-Approval Digest Issue ───────────────
function pickSubreddits(app) {
  const t = new Set(app.topics);
  if (app.isWeb && (t.has('3d-globe') || t.has('astronomy') || t.has('webgl') || t.has('submarine-cable'))) return ['InternetIsBeautiful', 'threejs'];
  if (app.isWeb) return ['webdev', 'SideProject'];
  if (t.has('cfd') || t.has('wind-tunnel') || t.has('hvac')) return ['CFD', 'engineering'];
  if (t.has('fea') || t.has('cad') || t.has('robotics') || t.has('industrial-robot')) return ['MechanicalEngineering', 'CAD'];
  if (t.has('ssh-client') || t.has('ip-scanner') || t.has('ot-security') || t.has('database-gui')) return ['selfhosted', 'opensource'];
  return ['SideProject', 'opensource'];
}

async function runWeekly() {
  const { state, issueNumber } = await loadState();
  const metas = allRepos.map(appMeta);
  let target = null;
  if (TARGET_APP) {
    target = metas.find((m) => m.name.toLowerCase() === TARGET_APP.toLowerCase() || m.slug === TARGET_APP.toLowerCase());
  }
  if (!target) {
    const orderIdx = new Map((cfg.order || []).map((n, i) => [String(n).toLowerCase(), i]));
    const ordered = [...metas].sort((a, b) => {
      const ia = orderIdx.has(a.name.toLowerCase()) ? orderIdx.get(a.name.toLowerCase()) : 9999;
      const ib = orderIdx.has(b.name.toLowerCase()) ? orderIdx.get(b.name.toLowerCase()) : 9999;
      return ia !== ib ? ia - ib : a.displayName.localeCompare(b.displayName, 'en');
    });
    target = ordered.find((m) => !state.weeklyUsed.includes(m.slug)) || ordered[0];
    if (!ordered.some((m) => !state.weeklyUsed.includes(m.slug))) state.weeklyUsed = [];
  }

  const alts = cfg.alternatives || [];
  let altGuide = alts.find((a) => !state.weeklyAltUsed.includes(a.slug)) || alts[0] || null;
  if (altGuide && !alts.some((a) => !state.weeklyAltUsed.includes(a.slug))) state.weeklyAltUsed = [];

  const [sub, sub2] = pickSubreddits(target);
  const redditTitle = target.isWeb
    ? `${target.displayName} — ${truncate(target.subtitleEn || target.descEn, 85)} (free, no login)`
    : `${target.displayName}: ${truncate(target.subtitleEn || target.descEn, 85)} (free, no ads)`;
  const redditUrl = withUtm(appUrl(target.raw, 'en'), 'reddit');
  const redditSubmit = sub === 'InternetIsBeautiful'
    ? `https://www.reddit.com/r/${sub}/submit?title=${encodeURIComponent(redditTitle)}&url=${encodeURIComponent(target.webappUrl ? withUtm(target.webappUrl, 'reddit') : redditUrl)}`
    : `https://www.reddit.com/r/${sub}/submit?title=${encodeURIComponent(redditTitle)}`;
  const redditSubmit2 = `https://www.reddit.com/r/${sub2}/submit?title=${encodeURIComponent(redditTitle)}`;

  const hubHnTitle = 'Show HN: Minary Studio – 48 free desktop tools and no-install 3D web simulators';
  const hubHnUrl = withUtm(siteUrl, 'hn');
  const hubHnSubmit = `https://news.ycombinator.com/submitlink?u=${encodeURIComponent(hubHnUrl)}&t=${encodeURIComponent(hubHnTitle)}`;
  const hubRedditTitle = 'I built 48 free desktop & 3D web apps with zero ads, zero login, and no paywall — feedback welcome';
  const hubRedditSide = `https://www.reddit.com/r/SideProject/submit?title=${encodeURIComponent(hubRedditTitle)}`;
  const hubRedditOss = `https://www.reddit.com/r/opensource/submit?title=${encodeURIComponent('Minary Studio: 48 free desktop utilities & zero-install 3D WebGL simulators (built via GitHub Actions)')}`;
  const hubPhUrl = withUtm(siteUrl, 'producthunt');
  const hubIhUrl = withUtm(siteUrl, 'indiehackers');

  const appHnPrefix = `Show HN: ${target.displayName} – `;
  const appHnTitle = `${appHnPrefix}${truncate(target.subtitleEn || target.descEn, Math.max(20, 80 - appHnPrefix.length))}`;
  const appHnUrl = withUtm((target.isWeb && target.webappUrl) ? target.webappUrl : appUrl(target.raw, 'en'), 'hn');
  const appHnSubmit = `https://news.ycombinator.com/submitlink?u=${encodeURIComponent(appHnUrl)}&t=${encodeURIComponent(appHnTitle)}`;
  const altToUrl = withUtm(appUrl(target.raw, 'en'), 'alternativeto');
  const altToTags = [...new Set([...target.topics.slice(0, 5), 'free'])].join(', ');

  const today = new Date().toISOString().slice(0, 10);
  const gnUrl = withUtm(appUrl(target.raw, 'ko'), 'geeknews');
  const zhUrl = withUtm(regional.apps?.[target.name]?.zh ? appUrl(target.raw, 'zh') : `${siteUrl}zh/`, 'v2ex');
  const ruUrl = withUtm(regional.apps?.[target.name]?.ru ? appUrl(target.raw, 'ru') : `${siteUrl}ru/`, 'habr');
  const esBase = regional.apps?.[target.name]?.es ? appUrl(target.raw, 'es') : `${siteUrl}es/`;
  const ptBase = regional.apps?.[target.name]?.pt ? appUrl(target.raw, 'pt') : `${siteUrl}pt/`;
  const esUrlMeneame = withUtm(esBase, 'meneame');
  const esUrlReddit = withUtm(esBase, 'reddit_es');
  const ptUrlTabnews = withUtm(ptBase, 'tabnews');
  const ptUrlReddit = withUtm(ptBase, 'reddit_br');
  const esTitle = `${target.titleEs} — ${truncate(regional.apps?.[target.name]?.es?.subtitle || target.descEs, 85)} (gratis, sin registro)`;
  const ptTitle = `${target.titlePt} — ${truncate(regional.apps?.[target.name]?.pt?.subtitle || target.descPt, 85)} (grátis, sem cadastro)`;
  const viUrl = withUtm(altGuide ? `${siteUrl}vi/alternatives/${altGuide.slug}/` : `${siteUrl}vi/alternatives/`, 'fb_vn');
  const idUrl = withUtm(altGuide ? `${siteUrl}id/alternatives/${altGuide.slug}/` : `${siteUrl}id/alternatives/`, 'fb_id');
  const imgUrl = await resolveImageUrl(target.slug);

  const issueTitle = `[주간 홍보 브리핑] ${today} — ${target.displayName}`;
  const body = [
    `자동 스팸 차단을 피하기 위해 **주간 추천 앱 1종${altGuide ? ' + 무료 대안 가이드 1종' : ''}**의 영미권·다국어 커뮤니티 복붙 초안을 자동 생성했습니다.`,
    `첨부 권장 이미지: \`${imgUrl}\``,
    target.webappUrl ? `브라우저 바로 체험 URL: ${target.webappUrl}` : '',
    '',
    '## 0. 🇺🇸🇬🇧 영미권 48개 전체 포트폴리오 허브 런칭 (`minary.studio` — 미홍보 채널에 3~5일 간격 1회씩)',
    `- [ ] **Hacker News (\`Show HN:\` 허브):** \`${hubHnTitle}\``,
    `  - **URL:** ${hubHnUrl}`,
    `  - [Show HN 프리필 제출 열기](${hubHnSubmit}) · 권장 시간: **화~목 22:00~24:00 KST** (미 동부 08:00~10:00 ET / 영국 13:00~15:00 GMT)`,
    `- [ ] **Reddit 48개 허브:** [r/SideProject 글쓰기](${hubRedditSide}) (${withUtm(siteUrl, 'reddit_sideproject')}) · [r/opensource 글쓰기](${hubRedditOss}) (${withUtm(siteUrl, 'reddit_opensource')})`,
    `- [ ] **Product Hunt & Indie Hackers:** Tagline \`48 free desktop tools & zero-install 3D WebGL simulators\``,
    `  - [Product Hunt 등록 열기](https://www.producthunt.com/posts/new) (${hubPhUrl}, 권장: **화~목 17:01 KST** = 미 서부 00:01 PT 리셋 직후) · [Indie Hackers 글쓰기](https://www.indiehackers.com/new-post) (${hubIhUrl})`,
    '',
    `## 1. 🇺🇸🇬🇧 이번 주 앱 영미권 집중 홍보 — ${target.displayName}`,
    `- [ ] **Hacker News (\`Show HN:\` 단일 앱):** \`${appHnTitle}\``,
    `  - **URL:** ${appHnUrl} · [Show HN 프리필 제출 열기](${appHnSubmit})`,
    `  > Hi HN! I built ${target.displayName} (${target.isWeb ? 'zero-install 3D web app' : `free local desktop app for ${target.platforms.join(', ') || 'Desktop'}`}) as part of Minary Studio (${withUtm(siteUrl, 'hn')}). ${truncate(target.descEn, 240)} Zero ads, zero login, no paywall — honest technical & UX feedback is very welcome!`,
    `- [ ] **Reddit (\`r/${sub}\` · 보조 \`r/${sub2}\`):** \`${redditTitle}\``,
    `  - **URL:** ${redditUrl}`,
    `  - [r/${sub} 프리필 글쓰기 열기](${redditSubmit}) · [r/${sub2} 프리필 글쓰기 열기](${redditSubmit2})`,
    `  > Free, zero ads, zero login (${target.platforms.join(', ') || 'Browser'}). ${truncate(target.descEn, 260)} Feedback welcome!`,
    `- [ ] **AlternativeTo.net & SaaSHub (영구 구글 검색 유입):** [AlternativeTo 등록](https://alternativeto.net/manage-apps/) · [SaaSHub 등록](https://www.saashub.com/services/submit)`,
    `  - **Name:** \`${target.displayName}\` | **URL:** ${altToUrl}`,
    `  - **Tagline:** \`${truncate(target.subtitleEn || target.descEn, 110)}\``,
    `  - **Tags:** \`${altToTags}\``,
    `  > ${truncate(target.descEn, 280)}`,
    '',
    '## 2. 🇰🇷 GeekNews (`Show GN:`)',
    `- [ ] **제목:** \`Show GN: ${target.displayName} — ${truncate(target.subtitleKo || target.descKo, 70)}\``,
    `- **URL:** ${gnUrl}`,
    `- [글쓰기 바로 열기](https://news.hada.io/write)`,
    `> ${truncate(target.descKo, 300)} 광고·로그인·구독 없이 무료로 사용할 수 있습니다. 개선 의견 남겨 주시면 반영하겠습니다.`,
    '',
    '## 3. 🇪🇸 스페인어권 (`Menéame` · `r/programacion` — `/es/`)',
    `- [ ] **Título:** \`${esTitle}\``,
    `- **URL (Menéame):** ${esUrlMeneame}`,
    `- **URL (Reddit):** ${esUrlReddit}`,
    `- [Menéame 제출 열기](https://www.meneame.net/submit.php?url=${encodeURIComponent(esUrlMeneame)}) · [r/programacion 글쓰기 열기](https://www.reddit.com/r/programacion/submit?title=${encodeURIComponent(esTitle)})`,
    `> ${truncate(target.descEs, 260)}`,
    '',
    '## 4. 🇧🇷 포르투갈어·브라질권 (`TabNews.com.br` · `r/brdev` — `/pt/`)',
    `- [ ] **Título:** \`${ptTitle}\``,
    `- **URL (TabNews):** ${ptUrlTabnews}`,
    `- **URL (Reddit):** ${ptUrlReddit}`,
    `- [TabNews 글쓰기 열기](https://www.tabnews.com.br/publicar) · [r/brdev 글쓰기 열기](https://www.reddit.com/r/brdev/submit?title=${encodeURIComponent(ptTitle)})`,
    `> ${truncate(target.descPt, 260)}`,
    '',
    '## 5. 🇨🇳 중국 (`V2EX / 知乎` — `/zh/`)',
    `- [ ] **URL:** ${zhUrl}`,
    `- [V2EX 分享创造 열기](https://www.v2ex.com/new/share)`,
    `> ${truncate(target.descZh, 240)}（免费、无广告、免注册）`,
    '',
    '## 6. 🇰🇿 중앙아 / 러시아어권 (`Habr / Telegram` — `/ru/`)',
    `- [ ] **URL:** ${ruUrl}`,
    `- [Telegram 1클릭 공유](https://t.me/share/url?url=${encodeURIComponent(ruUrl)}&text=${encodeURIComponent(`${target.titleRu} — ${truncate(target.descRu, 160)}`)})`,
    `> ${truncate(target.descRu, 260)}`,
    '',
    '## 7. 🇻🇳🇮🇩 동남아 (`베트남 / 인도네시아` — `/vi/` · `/id/`)',
    `- [ ] **베트남 (\`/vi/\`):** ${viUrl}`,
    `- [ ] **인도네시아 (\`/id/\`):** ${idUrl}`,
    altGuide ? `- **이번 주 가이드:** ${altGuide.titleEn} (\`${altGuide.slug}\`)` : '',
  ].filter(Boolean).join('\n');

  console.log(`=== Auto Promote [mode=weekly${DRY_RUN ? ', DRY_RUN' : ''}] ===`);
  console.log(`Issue Title: ${issueTitle}`);
  console.log(`App: ${target.displayName} | Alt: ${altGuide?.slug || 'none'} | Subreddits: r/${sub}, r/${sub2} | HN len: ${appHnTitle.length}/80`);

  if (DRY_RUN) {
    console.log('\n' + body);
    return;
  }
  if (!GH_TOKEN) {
    console.warn('ℹ GITHUB_TOKEN not set — printing digest without creating issue:\n');
    console.log(body);
    return;
  }

  await ensureLabel(DIGEST_LABEL, '1d76db', 'Weekly human-approved promotion digest');
  const created = await ghApi(`/repos/${GH_REPO}/issues`, {
    method: 'POST',
    body: JSON.stringify({ title: issueTitle, body, labels: [DIGEST_LABEL] }),
  });
  console.log(`✓ Created weekly digest issue: ${created.html_url}`);

  if (process.env.TELEGRAM_BOT_TOKEN && process.env.TELEGRAM_ADMIN_CHAT_ID) {
    try {
      await postTelegram({
        token: process.env.TELEGRAM_BOT_TOKEN,
        chatId: process.env.TELEGRAM_ADMIN_CHAT_ID,
        caption: `<b>${escHtml(issueTitle)}</b>\n이번 주 복붙 홍보 초안이 준비되었습니다.\n<a href="${escHtml(created.html_url)}">GitHub Issue 열기 →</a>`,
        imageUrl: imgUrl,
        buttonUrl: created.html_url,
        buttonLabel: '브리핑 열기 →',
      });
      console.log('✓ Telegram admin DM notified');
    } catch (e) {
      console.warn(`⚠ Telegram admin DM failed: ${e.message}`);
    }
  }

  if (!state.weeklyUsed.includes(target.slug)) state.weeklyUsed.push(target.slug);
  if (altGuide && !state.weeklyAltUsed.includes(altGuide.slug)) state.weeklyAltUsed.push(altGuide.slug);
  await saveState(state, issueNumber);
}

if (MODE === 'weekly') await runWeekly();
else if (MODE === 'social') await runSocial();
else throw new Error(`Unknown mode "${MODE}" (expected social or weekly)`);
