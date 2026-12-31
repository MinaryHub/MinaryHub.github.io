// GitHub Pages에서 iframe 차단(X-Frame-Options: SAMEORIGIN) 또는 COOP/COEP가 필요한
// 정적 웹 앱 3종을 빌드 시점에 _site/webapps/<slug>/ 으로 네이티브 번들링합니다.
//   --cache-key : 3개 저장소의 최신 커밋 SHA 기반 캐시 키 출력
import { execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import { cp, mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const ORG = process.env.ORG || 'MinaryHub';
const CACHE_DIR = '.webapps-cache';
const OUT_DIR = '_site/webapps';
const CACHE_KEY_ONLY = process.argv.includes('--cache-key');
const TOKEN = (process.env.GITHUB_TOKEN || '').trim();

const NATIVE_APPS = [
  { repo: 'wind-tunnel-3d', slug: 'wind-tunnel-3d', subdir: '', coi: false },
  { repo: 'relativity-cosmos', slug: 'relativity-cosmos', subdir: '', coi: false },
  { repo: 'intersection-simulator-3d', slug: 'intersection-simulator-3d', subdir: 'web_build', coi: true },
];

const EXCLUDE_ROOT = new Set(['.git', '.github', '.gitignore', 'README.md', 'vercel.json', 'screenshots']);

const COI_SW_JS = `/* Cross-Origin Isolation Service Worker (COOP/COEP for Godot 4 WASM on GitHub Pages) */
if (typeof window === 'undefined') {
  self.addEventListener('install', () => self.skipWaiting());
  self.addEventListener('activate', (e) => e.waitUntil(self.clients.claim()));
  self.addEventListener('fetch', (e) => {
    const req = e.request;
    if (req.cache === 'only-if-cached' && req.mode !== 'same-origin') return;
    if (new URL(req.url).origin !== self.location.origin) return;
    e.respondWith(
      fetch(req).then((res) => {
        if (res.status === 0) return res;
        const headers = new Headers(res.headers);
        headers.set('Cross-Origin-Opener-Policy', 'same-origin');
        headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
        headers.set('Cross-Origin-Resource-Policy', 'same-origin');
        const noBody = res.status === 101 || res.status === 204 || res.status === 205 || res.status === 304;
        return new Response(noBody ? null : res.body, {
          status: res.status,
          statusText: res.statusText,
          headers,
        });
      }).catch((err) => {
        console.error('[coi-sw] fetch failed:', err);
        throw err;
      })
    );
  });
} else {
  (() => {
    if (window.crossOriginIsolated || !window.isSecureContext || !('serviceWorker' in navigator)) return;
    const key = 'coi-reloaded:' + location.pathname;
    if (sessionStorage.getItem(key)) return;
    navigator.serviceWorker.register('./coi-sw.js', { scope: './' }).then((reg) => {
      const reloadOnce = () => {
        if (sessionStorage.getItem(key)) return;
        sessionStorage.setItem(key, '1');
        location.reload();
      };
      if (navigator.serviceWorker.controller) {
        reloadOnce();
        return;
      }
      navigator.serviceWorker.addEventListener('controllerchange', reloadOnce, { once: true });
      const worker = reg.installing || reg.waiting || reg.active;
      if (worker) {
        if (worker.state === 'activated') {
          reloadOnce();
        } else {
          worker.addEventListener('statechange', () => {
            if (worker.state === 'activated') reloadOnce();
          });
        }
      }
    }).catch((err) => console.warn('[coi-sw] register failed:', err));
  })();
}
`;

function ghHeaders(extra = {}) {
  return {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    'User-Agent': 'minary-studio-fetch-webapps',
    ...(TOKEN ? { Authorization: `Bearer ${TOKEN}` } : {}),
    ...extra,
  };
}

async function fetchJson(url) {
  let res = await fetch(url, { headers: ghHeaders() });
  if (!res.ok && TOKEN && (res.status === 401 || res.status === 403 || res.status === 404)) {
    res = await fetch(url, { headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'minary-studio-fetch-webapps' } });
  }
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.json();
}

async function getHeadSha(repo) {
  const arr = await fetchJson(`https://api.github.com/repos/${ORG}/${repo}/commits?per_page=1`);
  return Array.isArray(arr) && arr[0]?.sha ? String(arr[0].sha) : 'unknown';
}

async function downloadTarball(repo, destFile) {
  const url = `https://api.github.com/repos/${ORG}/${repo}/tarball`;
  let res = await fetch(url, { headers: ghHeaders({ Accept: '*/*' }), redirect: 'follow' });
  if (!res.ok && TOKEN && (res.status === 401 || res.status === 403 || res.status === 404)) {
    res = await fetch(url, { headers: { 'User-Agent': 'minary-studio-fetch-webapps' }, redirect: 'follow' });
  }
  if (!res.ok) throw new Error(`Tarball HTTP ${res.status} for ${ORG}/${repo}`);
  await writeFile(destFile, Buffer.from(await res.arrayBuffer()));
}

async function injectCoi(dir) {
  await writeFile(join(dir, 'coi-sw.js'), COI_SW_JS, 'utf8');
  const idxPath = join(dir, 'index.html');
  let html = await readFile(idxPath, 'utf8');
  if (!/coi-sw\.js/i.test(html)) {
    if (/<head[^>]*>/i.test(html)) {
      html = html.replace(/(<head[^>]*>)/i, '$1\n<script src="./coi-sw.js"></script>');
    } else {
      html = `<script src="./coi-sw.js"></script>\n${html}`;
    }
    await writeFile(idxPath, html, 'utf8');
  }
}

const slugOf = (name) => String(name || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

async function loadAllNativeApps() {
  const list = [...NATIVE_APPS];
  const seen = new Set(list.map((a) => a.slug));
  try {
    const raw = JSON.parse(await readFile('data/repos.json', 'utf8'));
    for (const r of raw.repos || []) {
      if (r?.tab !== 'algorithms' || typeof r.nativeDemoSubdir !== 'string' || r.external || !r.name) continue;
      const slug = slugOf(r.name);
      if (!slug || seen.has(slug)) continue;
      seen.add(slug);
      list.push({ repo: r.name, slug, subdir: r.nativeDemoSubdir, coi: Boolean(r.coi) });
    }
  } catch {}
  return list;
}

async function main() {
  const allNativeApps = await loadAllNativeApps();
  const shas = [];
  for (const app of allNativeApps) {
    try {
      const sha = await getHeadSha(app.repo);
      shas.push({ ...app, sha });
    } catch (e) {
      if (CACHE_KEY_ONLY) {
        shas.push({ ...app, sha: 'err' });
      } else {
        throw e;
      }
    }
  }

  if (CACHE_KEY_ONLY) {
    const raw = shas.map((x) => `${x.slug}:${x.sha}`).join('|');
    const hash = crypto.createHash('sha256').update(`v1|${raw}`).digest('hex').slice(0, 16);
    console.log(hash);
    return;
  }

  await mkdir(CACHE_DIR, { recursive: true });
  await mkdir(OUT_DIR, { recursive: true });

  for (const app of shas) {
    const appCache = join(CACHE_DIR, app.slug);
    const appOut = join(OUT_DIR, app.slug);
    const shaFile = join(appCache, '.sha');
    const cachedSha = await readFile(shaFile, 'utf8').then((s) => s.trim()).catch(() => '');

    if (cachedSha && cachedSha === app.sha) {
      await rm(appOut, { recursive: true, force: true });
      await cp(appCache, appOut, {
        recursive: true,
        filter: (src) => !src.endsWith('/.sha'),
      });
      if (app.coi) await injectCoi(appOut);
      console.log(`✓ webapps/${app.slug}: restored from cache (${app.sha.slice(0, 7)})`);
      continue;
    }

    const tmp = await mkdtemp(join(tmpdir(), `minary-webapp-${app.slug}-`));
    try {
      const tarPath = join(tmp, 'repo.tar.gz');
      const extractDir = join(tmp, 'extract');
      await mkdir(extractDir, { recursive: true });
      await downloadTarball(app.repo, tarPath);
      execFileSync('tar', ['-xzf', tarPath, '-C', extractDir]);
      const entries = await readdir(extractDir);
      const topDir = entries.find((e) => !e.startsWith('.'));
      if (!topDir) throw new Error(`Empty tarball for ${app.repo}`);
      const srcRoot = app.subdir ? join(extractDir, topDir, app.subdir) : join(extractDir, topDir);

      await rm(appCache, { recursive: true, force: true });
      await mkdir(appCache, { recursive: true });
      const items = await readdir(srcRoot);
      for (const item of items) {
        if (!app.subdir && EXCLUDE_ROOT.has(item)) continue;
        if (item === '.gdignore') continue;
        await cp(join(srcRoot, item), join(appCache, item), { recursive: true });
      }
      if (app.coi) await injectCoi(appCache);
      await writeFile(shaFile, app.sha + '\n', 'utf8');

      await rm(appOut, { recursive: true, force: true });
      await cp(appCache, appOut, {
        recursive: true,
        filter: (src) => !src.endsWith('/.sha'),
      });
      console.log(`✓ webapps/${app.slug}: bundled fresh (${app.sha.slice(0, 7)}${app.coi ? ' + coi-sw.js' : ''})`);
    } finally {
      await rm(tmp, { recursive: true, force: true });
    }
  }
}

await main();
