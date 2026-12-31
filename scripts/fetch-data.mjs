// MinaryHub 공개 저장소 + 최신 릴리스 정보를 수집해 data/repos.json 으로 저장합니다.
// GitHub Actions 에서 GITHUB_TOKEN 으로 실행됩니다. (로컬: GITHUB_TOKEN=... node scripts/fetch-data.mjs)
import { readFile, writeFile, mkdir, readdir } from 'node:fs/promises';

const ORG = process.env.ORG || 'MinaryHub';
const OUT = process.env.OUT || 'data/repos.json';
const token = process.env.GITHUB_TOKEN;

const config = JSON.parse(await readFile('config.json', 'utf8').catch(() => '{}'));
const publish = Array.isArray(config.publish) ? new Set(config.publish.map((s) => String(s).toLowerCase())) : null;
const hidden = new Set((config.hide || []).map((s) => String(s).toLowerCase()));
const isVisible = (name) => {
  const k = String(name).toLowerCase();
  return publish ? publish.has(k) : !hidden.has(k);
};
const overrides = config.overrides || {};
const order = (config.order || []).map((s) => s.toLowerCase());
const siteUrl = (config.siteUrl || 'https://minary.studio').replace(/\/+$/, '') + '/';
const slugOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const webappUrl = (name) => `${siteUrl}webapps/${slugOf(name)}/`;

async function gh(path) {
  const res = await fetch(`https://api.github.com${path}`, {
    headers: {
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`${path} → HTTP ${res.status}: ${await res.text()}`);
  return res.json();
}

async function listRepos() {
  const all = [];
  for (let page = 1; ; page++) {
    const batch = await gh(`/orgs/${ORG}/repos?type=public&per_page=100&page=${page}`);
    if (!batch || batch.length === 0) break;
    all.push(...batch);
    if (batch.length < 100) break;
  }
  return all;
}

const SKIP_ASSET = /\.(sha256|sha512|sig|asc|blockmap|ya?ml|txt|json|cer|aab|nupkg)$|^releases(-[\w.-]+)?$|[-._]debug\.apk$|checksums?|sha\d+sums?/i;
const BIN_EXT = /\.(?:apk|exe|msi|msixbundle|msix|appx|dmg|pkg|deb|rpm|AppImage|flatpak|snap|tar\.gz|tar\.xz|tar\.bz2|zip)$/i;
const ALGO_SKIP_ASSET = /\.(sha256|sha512|sig|asc|blockmap|cer)$|^releases(-[\w.-]+)?$|[-._]debug\.apk$|checksums?|sha\d+sums?/i;
const ALGO_BIN_EXT = /\.(?:tgz|whl|wasm|jar|crate|nupkg|h|hpp|js|mjs|cjs|d\.ts|py|rs|apk|exe|msi|msixbundle|msix|appx|dmg|pkg|deb|rpm|AppImage|flatpak|snap|tar\.gz|tar\.xz|tar\.bz2|zip)$/i;
const escRe = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

function extractBodyAssets(repoName, rel, treeSizes = null, isAlgo = false) {
  const body = String(rel?.body || '');
  if (!body || !repoName) return [];
  const skipRe = isAlgo ? ALGO_SKIP_ASSET : SKIP_ASSET;
  const binRe = isAlgo ? ALGO_BIN_EXT : BIN_EXT;
  const orgRe = escRe(ORG);
  const repoRe = escRe(repoName);
  const patterns = [
    new RegExp(`https://github\\.com/${orgRe}/${repoRe}/(?:raw|blob)/([^/\\s)"'>]+)/([^\\s)"'>]+)`, 'gi'),
    new RegExp(`https://raw\\.githubusercontent\\.com/${orgRe}/${repoRe}/([^/\\s)"'>]+)/([^\\s)"'>]+)`, 'gi'),
    new RegExp(`https://github\\.com/${orgRe}/${repoRe}/releases/download/([^/\\s)"'>]+)/([^\\s)"'>]+)`, 'gi'),
  ];
  const seen = new Set();
  const out = [];
  for (let pi = 0; pi < patterns.length; pi++) {
    let m;
    while ((m = patterns[pi].exec(body)) !== null) {
      const ref = m[1];
      const rawPath = m[2].split(/[?#]/)[0];
      let decodedPath = rawPath;
      try { decodedPath = decodeURIComponent(rawPath); } catch {}
      const name = decodedPath.split('/').pop() || '';
      if (!name || !binRe.test(name) || skipRe.test(name)) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      const url = pi === 2
        ? `https://github.com/${ORG}/${repoName}/releases/download/${ref}/${rawPath}`
        : `https://raw.githubusercontent.com/${ORG}/${repoName}/${ref}/${rawPath}`;
      out.push({
        name,
        size: treeSizes?.get(decodedPath) || 0,
        download_count: 0,
        browser_download_url: url,
      });
    }
  }
  return out;
}

const ASSET_PREFIX_MAP = {
  'material-simulator': [/^MatLab-Sim(?=[-_.\d])/i, 'Material-Simulator'],
  NetworkScanner: [/^netscan(?=[-_.\d])/i, 'KetworkScanner'],
};

function formatAssetLabel(repoName, tag, rawName) {
  let name = String(rawName || '');
  const ver = String(tag || '').replace(/^v/i, '').trim();
  const rule = ASSET_PREFIX_MAP[repoName];
  if (rule) name = name.replace(rule[0], rule[1]);
  if (ver) {
    const escVer = ver.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    name = name.replace(new RegExp(`(?<!\\d)v?${escVer}\\.\\d+(?!\\d)`, 'g'), ver);
    name = name.replace(new RegExp(`([-_])v${escVer}(?!\\d)`, 'g'), `$1${ver}`);
    if (!new RegExp(`(?<!\\d)${escVer}(?!\\d)`).test(name)) {
      const extMatch = name.match(/(\.(?:tar\.gz|tar\.xz|tar\.bz2|AppImage|msixbundle|msix|msi|exe|dmg|pkg|deb|rpm|apk|appx|aar|zip))$/i);
      const ext = extMatch ? extMatch[1] : '';
      const stem = ext ? name.slice(0, -ext.length) : name;
      const dashIdx = stem.indexOf('-');
      name = dashIdx > 0 ? `${stem.slice(0, dashIdx)}-${ver}${stem.slice(dashIdx)}${ext}` : `${stem}-${ver}${ext}`;
    }
  }
  return name;
}

function normalizeVer(v) {
  const s = String(v || '').trim();
  if (!s || /^v?0\.0\.0$/i.test(s)) return '';
  return /^\d+\.\d+(?:\.\d+)?$/.test(s) ? `v${s}` : s;
}

async function detectWebVersion(repoFull, o, treePaths) {
  const explicit = normalizeVer(o?.version);
  if (explicit) return explicit;
  if (!repoFull) return '';
  if (!treePaths || treePaths.has('package.json')) {
    try {
      const pkg = await gh(`/repos/${repoFull}/contents/package.json`);
      if (pkg?.content) {
        const v = normalizeVer(JSON.parse(Buffer.from(pkg.content, 'base64').toString('utf8')).version);
        if (v) return v;
      }
    } catch {}
  }
  for (const f of ['index.html', 'public/index.html']) {
    if (treePaths && !treePaths.has(f)) continue;
    try {
      const doc = await gh(`/repos/${repoFull}/contents/${f}`);
      if (!doc?.content) continue;
      const html = Buffer.from(doc.content, 'base64').toString('utf8');
      const m = html.match(/<title[^>]*>[^<]*?\bv(\d+\.\d+(?:\.\d+)?)\b/i);
      if (m) return `v${m[1]}`;
    } catch {}
  }
  return '';
}

// 아이콘·스크린샷: config.overrides → 이 사이트의 screenshots/<저장소>/ → 앱 저장소의 screenshots/, docs/images/ 등
const IMG = /\.(png|jpe?g|webp|gif)$/i;
const SHOT_PATH = /(^|\/)(screenshots?|docs\/(images|img|screenshots?)|\.github\/screenshots?)\/[^/]+$|(^|\/)screenshot[^/]*$/i;
const ICON_GUESS = [/(^|\/)(app[_-]?)?icon(-?(512|256)(x(512|256))?)?\.png$/i, /(^|\/)(app[_-]?)?icon([_-]?(512|256)(x(512|256))?)?\.png$/i, /(^|\/)(app[_-]?)?icon([_-]?(rounded[_-]?)?(1024|512|256)(x(1024|512|256))?)?\.png$/i, /(^|\/)[\w-]+-icon-(512|256)\.png$/i, /(^|\/)logo\.png$/i, /targetsize-256_altform-unplated\.png$/i, /Square310x310Logo\.png$/i, /(^|\/)apple-touch-icon\.png$/i, /mipmap-xxxhdpi\/ic_launcher\.png$/i];
// 언어별 표시 이름·부제·설명 (displayNameEn, subtitleKo, descriptionKo …) — 페이지의 한/영 전환 및 SEO에서 사용
// (featuresEn / featuresKo: 앱 소개 페이지의 '주요 기능' 목록, faqEn / faqKo: 자주 묻는 질문)
const i18nFields = (o) => Object.fromEntries(Object.entries(o || {}).filter(([k]) => /^(displayName|subtitle|description|features|faq)(En|Ko)$/.test(k)));
const raw = (r, p) => `https://raw.githubusercontent.com/${ORG}/${r.name}/${r.default_branch}/${p.split('/').map(encodeURIComponent).join('/')}`;

async function localShots(name) {
  try {
    const dir = `screenshots/${name}`;
    return (await readdir(dir)).filter((f) => IMG.test(f)).sort().map((f) => `${dir}/${encodeURIComponent(f)}`);
  } catch { return []; }
}

// 마지막 대안: README에 넣어 둔 이미지(배지·아이콘 제외)
const BADGE = /shields\.io|badge|badgen|img\.shields|codecov|github\.com\/[^/]+\/[^/]+\/(actions|workflows)|icon|logo/i;
async function readmeImages(r) {
  const md = (await gh(`/repos/${ORG}/${r.name}/readme`))?.content;
  if (!md) return [];
  const text = Buffer.from(md, 'base64').toString('utf8');
  const urls = [...text.matchAll(/!\[[^\]]*\]\(\s*<?([^)\s>]+)>?[^)]*\)|<img[^>]+src=["']([^"']+)["']/gi)].map((m) => m[1] || m[2]);
  return [...new Set(urls)].filter((u) => !BADGE.test(u) && (IMG.test(u.split(/[?#]/)[0]) || /user-attachments|githubusercontent/.test(u)))
    .map((u) => /^https?:/.test(u) ? u.replace(/github\.com\/([^/]+\/[^/]+)\/blob\//, 'raw.githubusercontent.com/$1/') : raw(r, u.replace(/^\.?\//, '')))
    .slice(0, 10);
}

async function repoMedia(r, o) {
  const tree = (await gh(`/repos/${ORG}/${r.name}/git/trees/${r.default_branch}?recursive=1`))?.tree || [];
  const files = tree.filter((f) => f.type === 'blob' && IMG.test(f.path) && !/node_modules|tests?\/|fixtures|goldens/i.test(f.path));
  // https 주소, 이 사이트 안의 파일(screenshots/, icons/)은 그대로, 나머지는 앱 저장소 안의 경로
  const resolve = (p) => (/^https?:|^(screenshots|icons)\//.test(p) ? p : raw(r, p));
  let icon = o.icon ? resolve(o.icon) : null;
  if (!icon) for (const re of ICON_GUESS) {
    const f = files.filter((x) => re.test(x.path) && x.size > 1500).sort((a, b) => a.size - b.size)[0];
    if (f) { icon = raw(r, f.path); break; }
  }
  let screenshots = (o.screenshots || []).map(resolve);
  // 저장소의 언어별 폴더 screenshots/en/, screenshots/ko/ — 페이지가 화면 언어에 맞는 쪽을 쓴다
  const byLang = {};
  const NUM = (a, b) => a.localeCompare(b, 'en', { numeric: true });
  const isMob = (p) => /(?:^|[-_/])(mobile|phone)(?:[-_./]|$)/i.test(p);
  // 폴더 안에 하위 폴더(desktop-1920x1080/, tablet/, android-phone-…/)로 나뉜 경우: 데스크톱 1920x1080 → 데스크톱 → 태블릿 → 가장 많은 묶음 순으로 한 묶음만 쓴다
  const pickSet = (paths) => {
    const flat = paths.filter((p) => !p.includes('/')).filter((p) => !/feature[_-]?graphic|icon/i.test(p));
    if (flat.length) return flat.sort((a, b) => (isMob(a) - isMob(b)) || NUM(a, b));
    const groups = {};
    for (const p of paths) { const g = p.split('/')[0]; (groups[g] ||= []).push(p); }
    const names = Object.keys(groups).filter((g) => groups[g].some((p) => !/feature[_-]?graphic|icon/i.test(p)));
    const best = names.find((g) => /1920x1080/.test(g))
      || names.find((g) => /desktop/i.test(g))
      || names.find((g) => /tablet/i.test(g))
      || names.filter((g) => !/store[_-]?assets/i.test(g)).sort((a, b) => groups[b].length - groups[a].length)[0]
      || names.sort((a, b) => groups[b].length - groups[a].length)[0];
    return best ? groups[best].sort(NUM) : [];
  };
  if (!screenshots.length) {
    const under = files.map((f) => f.path).filter((p) => /^screenshots\//i.test(p)).map((p) => p.slice('screenshots/'.length));
    const langs = ['en', 'ko'];
    for (const l of langs) {
      const own = under.filter((p) => p.toLowerCase().startsWith(l + '/')).map((p) => p.slice(l.length + 1));
      // 영어 폴더가 따로 없으면 screenshots/ 바로 아래(언어 폴더가 아닌 것)를 영어 기본 세트로 본다
      const list = pickSet(l === 'en' && !own.length ? under.filter((p) => !langs.some((x) => p.toLowerCase().startsWith(x + '/'))) : own)
        .slice(0, 10).map((p) => raw(r, `screenshots/${l === 'en' && !own.length ? '' : l + '/'}${p}`));
      if (list.length) byLang[l] = list;
    }
  }
  if (!screenshots.length) screenshots = await localShots(r.name);
  if (!screenshots.length) screenshots = byLang.en || byLang.ko || [];
  if (!screenshots.length) screenshots = files.filter((f) => SHOT_PATH.test(f.path)).map((f) => f.path).sort().slice(0, 10).map((p) => raw(r, p));
  if (!screenshots.length) screenshots = await readmeImages(r);
  // shotsFixed: config에서 직접 고른 목록 → 페이지가 저장소 screenshots/ 폴더를 다시 읽어 바꾸지 않음
  return {
    icon,
    screenshots,
    ...(Object.keys(byLang).length ? { screenshotsByLang: byLang } : {}),
    shotsFixed: !!(o.screenshots || []).length,
    _treePaths: new Set(tree.map((f) => f.path)),
    _treeSizes: new Map(tree.filter((f) => f.type === 'blob').map((f) => [f.path, f.size || 0])),
  };
}

// GitHub의 "Latest" 표시(releases/latest)는 수동 지정·--latest=false 등으로 어긋날 수 있으므로
// 발행일 기준 가장 최근 정식 릴리스를 직접 고른다 (정식이 없으면 최신 프리릴리스)
// 릴리스 전체(최신순). 최신 릴리스 고르기와 버전별 다운로드 통계(data/downloads.json)가 함께 쓴다
async function releasesOf(name) {
  const list = ((await gh(`/repos/${ORG}/${name}/releases?per_page=100`)) || []).filter((x) => !x.draft);
  list.sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
  return list;
}
// 릴리스 본문이 비어 있으면 저장소 CHANGELOG.md의 해당 버전 섹션으로 채운다
// (본문 없는 릴리스가 버전 변경 내용에서 통째로 빠져 최신 버전이 뒤처져 보이는 문제 방지)
async function changelogSections(name, branch, treePaths) {
  const file = ['CHANGELOG.md', 'CHANGELOG', 'docs/CHANGELOG.md'].find((p) => treePaths?.has(p));
  if (!file) return {};
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${ORG}/${name}/${branch}/${file}`);
    if (!res.ok) return {};
    const text = await res.text();
    const sections = {};
    const parts = text.split(/^##\s+/m).slice(1);
    for (const part of parts) {
      const m = part.match(/^\[?v?(\d+(?:\.\d+)+)\]?(?:\s|[-–—]|$)/);
      if (!m) continue;
      const body = part.slice(part.indexOf('\n') + 1).trim();
      if (body) sections[m[1]] = body;
    }
    return sections;
  } catch { return {}; }
}
const PLAT_TAG = /^(v?\d+(?:\.\d+)+)-(?:windows|win|android|macos|mac|osx|linux|ios)$/i;
function pickLatest(list, isAlgo = false) {
  const skipRe = isAlgo ? ALGO_SKIP_ASSET : SKIP_ASSET;
  // 설치 파일이 붙은 정식 릴리스를 우선 (파일 없는 릴리스·빌드 중인 릴리스는 건너뜀)
  const hasFiles = (x) => (x.assets || []).some((a) => !skipRe.test(a.name));
  const best = list.find((x) => !x.prerelease && hasFiles(x)) || list.find((x) => !x.prerelease) || list[0] || null;
  if (!best) return null;
  const m = String(best.tag_name || '').match(PLAT_TAG);
  if (!m) return best;
  const baseTag = m[1];
  const siblings = list.filter((x) => {
    if (!!x.prerelease !== !!best.prerelease) return false;
    const sm = String(x.tag_name || '').match(PLAT_TAG);
    return sm && sm[1].toLowerCase() === baseTag.toLowerCase();
  });
  if (siblings.length < 2) return best;
  const seen = new Set();
  const assets = [];
  for (const s of siblings) {
    for (const a of s.assets || []) {
      if (seen.has(a.name)) continue;
      seen.add(a.name);
      assets.push(a);
    }
  }
  return { ...best, tag_name: baseTag, name: baseTag, assets };
}

function detectAlgoDemoSubdir(treePaths, o) {
  if (typeof o?.demoSubdir === 'string') return o.demoSubdir.replace(/^\/+|\/+$/g, '');
  if (!treePaths) return null;
  const candidates = [
    ['demo/index.html', 'demo'],
    ['examples/demo/index.html', 'examples/demo'],
    ['docs/index.html', 'docs'],
    ['web_build/index.html', 'web_build'],
    ['dist/index.html', 'dist'],
  ];
  for (const [file, dir] of candidates) {
    if (treePaths.has(file)) return dir;
  }
  const hasBundler = ['vite.config.ts', 'vite.config.js', 'vite.config.mjs', 'next.config.js', 'next.config.mjs', 'webpack.config.js']
    .some((f) => treePaths.has(f));
  if (treePaths.has('index.html') && !hasBundler) return '';
  return null;
}

function detectPkgLabel(cmd) {
  const s = String(cmd || '').trim().toLowerCase();
  if (/^npm\b/.test(s)) return 'npm';
  if (/^pnpm\b/.test(s)) return 'pnpm';
  if (/^yarn\b/.test(s)) return 'yarn';
  if (/^bun\b/.test(s)) return 'bun';
  if (/^pip3?\b/.test(s)) return 'pip';
  if (/^uv\b/.test(s)) return 'uv';
  if (/^cargo\b/.test(s)) return 'cargo';
  if (/^go\b/.test(s)) return 'go';
  if (/^dotnet\b/.test(s)) return 'dotnet';
  if (/^vcpkg\b/.test(s)) return 'vcpkg';
  if (/^conan\b/.test(s)) return 'conan';
  return 'CLI';
}

const INSTALL_CMD_RE = /^(?:\$\s*)?((?:npm\s+(?:install|i)|pnpm\s+add|yarn\s+add|bun\s+add|pip3?\s+install|uv\s+add|cargo\s+add|go\s+get|dotnet\s+add\s+package|vcpkg\s+install|conan\s+install)\s+[^\n#]+)/i;

function extractInstallCmds(md, o) {
  if (Array.isArray(o?.installCmds) && o.installCmds.length) {
    return o.installCmds
      .filter((x) => x && (typeof x === 'string' || x.cmd))
      .map((x) => (typeof x === 'string'
        ? { label: detectPkgLabel(x), cmd: x.trim() }
        : { label: String(x.label || detectPkgLabel(x.cmd)).trim(), cmd: String(x.cmd).trim() }))
      .filter((x) => x.cmd)
      .slice(0, 6);
  }
  if (typeof o?.install === 'string' && o.install.trim()) {
    const cmd = o.install.trim();
    return [{ label: detectPkgLabel(cmd), cmd }];
  }
  const src = String(md || '');
  if (!src) return [];
  const seen = new Set();
  const out = [];
  const fenceRe = /```[^\n]*\n([\s\S]*?)```/g;
  let m;
  while ((m = fenceRe.exec(src)) !== null && out.length < 4) {
    for (const line of m[1].split(/\r?\n/)) {
      const hit = line.trim().match(INSTALL_CMD_RE);
      if (!hit) continue;
      const cmd = hit[1].trim();
      const key = cmd.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ label: detectPkgLabel(cmd), cmd });
      if (out.length >= 4) break;
    }
  }
  return out;
}

function cleanAlgoReadme(md, repoName, branch) {
  let text = String(md || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n').trim();
  if (!text) return '';

  // Strip a leading centered hero <p>...</p> or <div>...</div> block before the top # Title heading (within first 20 lines)
  const preLines = text.split('\n');
  const h1Idx = preLines.slice(0, 20).findIndex((l) => /^#\s+/.test(l.trim()));
  if (h1Idx >= 0) {
    const before = preLines.slice(0, h1Idx).join('\n').trim();
    if (!before || /^(?:<(?:p|div|center)\b[^>]*>[\s\S]*?<\/(?:p|div|center)>\s*)+$/i.test(before)) {
      text = preLines.slice(h1Idx + 1).join('\n');
    }
  }

  const rawBase = repoName && branch ? `https://raw.githubusercontent.com/${ORG}/${repoName}/${branch}/` : '';
  const blobBase = repoName && branch ? `https://github.com/${ORG}/${repoName}/blob/${branch}/` : '';
  const treeBase = repoName && branch ? `https://github.com/${ORG}/${repoName}/tree/${branch}/` : '';
  const resolveRel = (base, u) => {
    const clean = String(u || '').trim().replace(/^\.\//, '');
    if (!base || !clean || /^(https?:|mailto:|#|data:)/i.test(clean)) return u;
    return base + clean.replace(/^\/+/, '');
  };

  const BADGE_LINE_RE = /^(?:!\[[^\]]*\]\([^)]*(?:shields\.io|badgen\.net|codecov|actions\/workflows)[^)]*\)|\[!\[[^\]]*\]\([^)]*(?:shields\.io|badgen\.net|badge|codecov|actions\/workflows)[^)]*\)\]\([^)]*\)|<img[^>]+(?:shields\.io|badgen\.net)[^>]*>|\s)+$/i;

  const segments = text.split(/(```[\s\S]*?```)/g);
  for (let si = 0; si < segments.length; si += 2) {
    let seg = segments[si];
    // Convert raw HTML <img> tags into Markdown images (skip badges and small app icons width <= 160)
    seg = seg.replace(/<img\b([^>]*?)\/?>/gi, (_, attrs) => {
      const srcM = attrs.match(/\bsrc\s*=\s*["']([^"']+)["']/i);
      if (!srcM) return '';
      const src = srcM[1].trim();
      if (/shields\.io|badgen\.net|badge|codecov|actions\/workflows/i.test(src)) return '';
      const wM = attrs.match(/\bwidth\s*=\s*["']?(\d+)/i);
      const w = wM ? Number(wM[1]) : 0;
      if (/app[_-]?icon/i.test(src) && w > 0 && w <= 160) return '';
      const altM = attrs.match(/\balt\s*=\s*["']([^"']*)["']/i);
      const alt = altM ? altM[1].trim() : '';
      return `![${alt}](${src})`;
    });
    // Strip layout-only HTML wrapper tags so raw tags never leak as escaped text
    seg = seg.replace(/<\/?(?:p|div|center)(?:\s[^>]*)?>/gi, '');
    seg = seg.replace(/<br\s*\/?>/gi, '\n');
    // Remove badge-only lines
    seg = seg
      .split('\n')
      .filter((ln) => !BADGE_LINE_RE.test(ln.trim()))
      .join('\n');
    // Resolve relative Markdown images and links
    if (rawBase) {
      seg = seg.replace(/!\[([^\]]*)\]\(([^)\s]+)([^)]*)\)/g, (_, alt, u, tail) => `![${alt}](${resolveRel(rawBase, u)}${tail})`);
      seg = seg.replace(/(?<!!)\[([^\]]+)\]\(([^)\s]+)([^)]*)\)/g, (_, lbl, u, tail) => {
        const isDir = /\/$/.test(u.trim());
        return `[${lbl}](${resolveRel(isDir ? treeBase : blobBase, u)}${tail})`;
      });
    }
    segments[si] = seg;
  }

  return segments
    .join('')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function fetchRawFile(repoName, branch, filePath) {
  try {
    const res = await fetch(`https://raw.githubusercontent.com/${ORG}/${repoName}/${branch}/${filePath.split('/').map(encodeURIComponent).join('/')}`);
    if (!res.ok) return '';
    return await res.text();
  } catch { return ''; }
}

async function collectAlgoDocs(repoName, branch, o, treePaths) {
  const findPath = (cands) => {
    if (!treePaths) return null;
    const byLower = new Map([...treePaths].map((p) => [p.toLowerCase(), p]));
    for (const c of cands) {
      const hit = byLower.get(c.toLowerCase());
      if (hit) return hit;
    }
    return null;
  };
  const basePath = findPath(['README.md', 'readme.md']);
  const koPath = findPath(['README.ko.md', 'README_ko.md', 'docs/README.ko.md', 'README.kr.md']);
  const enPath = findPath(['README.en.md', 'README_en.md', 'docs/README.en.md']);
  const [baseMd, koMd, enMd] = await Promise.all([
    basePath && !(o?.usageEn && o?.usageKo) ? fetchRawFile(repoName, branch, basePath) : '',
    koPath && !o?.usageKo ? fetchRawFile(repoName, branch, koPath) : '',
    enPath && !o?.usageEn ? fetchRawFile(repoName, branch, enPath) : '',
  ]);
  const cleanBase = cleanAlgoReadme(baseMd, repoName, branch);
  const cleanKo = cleanAlgoReadme(koMd, repoName, branch);
  const cleanEn = cleanAlgoReadme(enMd, repoName, branch);
  const baseIsKo = /[\uAC00-\uD7A3]/.test(cleanBase.slice(0, 800));
  const usageEn = String(o?.usageEn || cleanEn || (!baseIsKo ? cleanBase : '') || cleanBase || '').trim();
  const usageKo = String(o?.usageKo || cleanKo || (baseIsKo ? cleanBase : '') || '').trim();
  const installCmds = extractInstallCmds(usageEn || usageKo || cleanBase, o);
  if (!installCmds.length && !usageEn && !usageKo) return null;
  return {
    installCmds,
    ...(usageEn ? { usageEn } : {}),
    ...(usageKo ? { usageKo } : {}),
  };
}

const repos = (await listRepos()).filter(
  (r) =>
    !r.private &&
    !r.fork &&
    !r.archived &&
    isVisible(r.name) &&
    r.name.toLowerCase() !== '.github' &&
    r.name.toLowerCase() !== `${ORG.toLowerCase()}.github.io`
);

const result = [];
const downloads = [];   // 앱별·버전별 누적 다운로드 (GitHub 릴리스 파일의 download_count)
const changelogs = {};  // 앱별 버전 변경 내용 (사전 렌더링 전용 data/changelogs.json)
const algos = {};       // 알고리즘 탭용 설치 명령·사용법 마크다운 (사전 렌더링 전용 data/algos.json)
for (const r of repos) {
  const o = overrides[r.name] || {};
  const isAlgo = o.tab === 'algorithms';
  const skipRe = isAlgo ? ALGO_SKIP_ASSET : SKIP_ASSET;
  const branch = o.branch || r.default_branch;
  const { _treePaths, _treeSizes, ...media } = await repoMedia({ ...r, default_branch: branch }, o);
  const all = (await releasesOf(r.name)).map((x) => {
    const hasFiles = (x.assets || []).some((a) => !skipRe.test(a.name));
    if (hasFiles) return x;
    const fallback = extractBodyAssets(r.name, x, _treeSizes, isAlgo);
    return fallback.length ? { ...x, assets: fallback } : x;
  });
  const rel = pickLatest(all, isAlgo);
  if (rel?.assets?.length) {
    for (const a of rel.assets) {
      if (skipRe.test(a.name) || a.size || !a.browser_download_url) continue;
      try {
        const head = await fetch(a.browser_download_url, { method: 'HEAD', redirect: 'follow' });
        const len = Number(head.headers.get('content-length') || 0);
        if (head.ok && len > 0) a.size = len;
      } catch {}
    }
  }
  const webVersion = !rel?.tag_name ? await detectWebVersion(`${ORG}/${r.name}`, o, _treePaths) : '';
  const versions = all.map((x) => {
    const assets = (x.assets || []).filter((a) => !skipRe.test(a.name))
      .map((a) => ({ name: a.name, size: a.size, downloads: a.download_count || 0 }));
    return { tag: x.tag_name, name: x.name || x.tag_name, publishedAt: x.published_at, prerelease: !!x.prerelease,
      url: x.html_url, total: assets.reduce((n, a) => n + a.downloads, 0), assets };
  });
  if (versions.length) downloads.push({ name: r.name, displayName: o.displayName || r.name, url: r.html_url,
    total: versions.reduce((n, v) => n + v.total, 0), releases: versions });
  const sections = all.some((x) => !String(x.body || '').trim())
    ? await changelogSections(r.name, branch, _treePaths)
    : {};
  const notes = all
    .map((x) => ({
      tag: x.tag_name,
      name: x.name || x.tag_name,
      publishedAt: x.published_at,
      prerelease: !!x.prerelease,
      body: String(x.body || '').trim()
        || sections[String(x.tag_name || '').replace(/^v/i, '')] || '',
    }))
    .filter((x) => x.body)
    .slice(0, 15);
  if (notes.length) changelogs[r.name] = notes;
  const algoDoc = (isAlgo || o.usageEn || o.usageKo || o.install || o.installCmds)
    ? await collectAlgoDocs(r.name, branch, o, _treePaths)
    : null;
  if (algoDoc) algos[r.name] = algoDoc;
  result.push({
    name: r.name,
    displayName: o.displayName || r.name,
    description: o.description ?? r.description ?? '',
    url: r.html_url,
    homepage: o.homepage || r.homepage || '',
    ...(() => {
      const rawWeb = o.web || (o.tab === 'web' || isAlgo ? (o.homepage || r.homepage || '') : '');
      if (rawWeb) return { web: webappUrl(r.name), webOrigin: rawWeb };
      const nativeDemoSubdir = isAlgo ? detectAlgoDemoSubdir(_treePaths, o) : null;
      if (nativeDemoSubdir !== null) {
        return { web: webappUrl(r.name), nativeDemoSubdir, ...(o.coi ? { coi: true } : {}) };
      }
      return { web: '' };
    })(),
    tab: o.tab || undefined,
    ...i18nFields(o),
    ...(algoDoc?.installCmds?.[0]?.cmd ? { installCmd: algoDoc.installCmds[0].cmd } : {}),
    ...((algoDoc?.usageEn || algoDoc?.usageKo) ? { hasUsage: true } : {}),
    ...(webVersion ? { version: webVersion } : {}),
    branch,
    category: o.category || undefined,   // schema.org applicationCategory (검색엔진용 앱 소개 페이지)
    language: r.language,
    topics: [...new Set([...(r.topics || []), ...(Array.isArray(o.topics) ? o.topics : [])])],
    stars: r.stargazers_count,
    createdAt: r.created_at,
    pushedAt: r.pushed_at,
    ...media,
    release: rel && {
      tag: rel.tag_name,
      name: rel.name || rel.tag_name,
      url: rel.html_url,
      publishedAt: rel.published_at,
      prerelease: rel.prerelease,
      assets: (rel.assets || [])
        .filter((a) => !skipRe.test(a.name))
        .map((a) => ({
          name: a.name,
          label: formatAssetLabel(r.name, rel.tag_name, a.name),
          size: a.size,
          downloads: a.download_count,
          url: a.browser_download_url,
        })),
    },
  });
}

// config.apps: GitHub 공개 저장소 없이 직접 등록하는 앱 (웹 앱, 비공개 저장소의 앱 등)
for (const a of config.apps || []) {
  if (!a.name || !isVisible(a.name) || result.some((r) => r.name.toLowerCase() === a.name.toLowerCase())) continue;
  const extRepo = a.repo ? await gh(`/repos/${a.repo}`).catch(() => null) : null;
  const extVersion = await detectWebVersion(a.repo || '', a, null);
  let extShots = a.screenshots || [];
  if (!extShots.length && a.repo) {
    const items = await gh(`/repos/${a.repo}/contents/screenshots`).catch(() => null);
    if (Array.isArray(items)) {
      extShots = items
        .filter((f) => f.type === 'file' && /\.(png|jpe?g|webp)$/i.test(f.name) && !/feature-graphic|icon/i.test(f.name))
        .sort((x, y) => x.name.localeCompare(y.name, 'en', { numeric: true }))
        .slice(0, 8)
        .map((f) => f.download_url);
    }
  }
  const extInstallCmds = extractInstallCmds(a.usageEn || a.usageKo || '', a);
  const extUsageEn = String(a.usageEn || '').trim();
  const extUsageKo = String(a.usageKo || '').trim();
  if (a.tab === 'algorithms' || extInstallCmds.length || extUsageEn || extUsageKo) {
    if (extInstallCmds.length || extUsageEn || extUsageKo) {
      algos[a.name] = {
        installCmds: extInstallCmds,
        ...(extUsageEn ? { usageEn: extUsageEn } : {}),
        ...(extUsageKo ? { usageKo: extUsageKo } : {}),
      };
    }
  }
  result.push({
    name: a.name,
    displayName: a.displayName || a.name,
    description: a.description || '',
    url: a.url || a.web || a.homepage || '',
    homepage: a.homepage || a.web || '',
    ...(() => {
      const rawWeb = a.web || '';
      return { web: rawWeb ? webappUrl(a.name) : '', ...(rawWeb ? { webOrigin: rawWeb } : {}) };
    })(),
    tab: a.tab || undefined,
    ...i18nFields(a),
    ...(extInstallCmds[0]?.cmd ? { installCmd: extInstallCmds[0].cmd } : {}),
    ...((extUsageEn || extUsageKo) ? { hasUsage: true } : {}),
    ...(extVersion ? { version: extVersion } : {}),
    repo: a.repo || null,
    category: a.category || undefined,
    language: a.language || extRepo?.language || null,
    topics: a.topics || extRepo?.topics || [],
    stars: null,
    createdAt: a.created ? new Date(a.created).toISOString() : (extRepo?.created_at || null),
    pushedAt: a.updated ? new Date(a.updated).toISOString() : (extRepo?.pushed_at || null),
    external: true,
    icon: a.icon || null,
    screenshots: extShots,
    release: null,
  });
}

result.sort((a, b) => {
  const ia = order.indexOf(a.name.toLowerCase());
  const ib = order.indexOf(b.name.toLowerCase());
  if (ia !== -1 || ib !== -1) return (ia === -1 ? 1e9 : ia) - (ib === -1 ? 1e9 : ib);
  if (!!a.release !== !!b.release) return a.release ? -1 : 1; // 릴리스 있는 것 먼저
  const da = a.release?.publishedAt || a.pushedAt || 0;
  const db = b.release?.publishedAt || b.pushedAt || 0;
  return new Date(db) - new Date(da);
});

const generatedAt = new Date().toISOString();
await mkdir(OUT.split('/').slice(0, -1).join('/') || '.', { recursive: true });
await writeFile(OUT, JSON.stringify({ org: ORG, generatedAt, repos: result }, null, 2));
// 통계 페이지용: 체크섬·업데이트 정보 같은 부가 파일은 사용자가 받은 것이 아니므로 뺀다
const DL_OUT = OUT.replace(/[^/]*$/, 'downloads.json');
await writeFile(DL_OUT, JSON.stringify({ org: ORG, generatedAt, apps: downloads }, null, 2));
const CL_OUT = OUT.replace(/[^/]*$/, 'changelogs.json');
await writeFile(CL_OUT, JSON.stringify({ org: ORG, generatedAt, apps: changelogs }, null, 2));
const ALGO_OUT = OUT.replace(/[^/]*$/, 'algos.json');
await writeFile(ALGO_OUT, JSON.stringify({ org: ORG, generatedAt, apps: algos }, null, 2));
console.log(`✓ ${result.length} repos → ${OUT} (releases: ${result.filter((r) => r.release).length}), downloads → ${DL_OUT}, changelogs (${Object.keys(changelogs).length} apps) → ${CL_OUT}, algos (${Object.keys(algos).length} apps) → ${ALGO_OUT}`);
