// 배포 완료 후 IndexNow(글로벌 · Bing/Bing China · Yandex · 네이버)에 변경 URL을 병렬로 자동 알립니다.
import { readFile, readdir } from 'node:fs/promises';

const cfg = JSON.parse(await readFile('config.json', 'utf8').catch(() => '{}'));
const siteUrl = (cfg.siteUrl || 'https://minary.studio').replace(/\/+$/, '') + '/';
const host = new URL(siteUrl).host;

const ENDPOINTS = [
  { name: 'IndexNow Global', url: 'https://api.indexnow.org/indexnow' },
  { name: 'Bing / Bing China', url: 'https://www.bing.com/indexnow' },
  { name: 'Yandex', url: 'https://yandex.com/indexnow' },
  { name: 'Naver', url: 'https://searchadvisor.naver.com/indexnow' },
];

// 저장소 루트의 32자리 16진수 IndexNow 키 파일 탐색
const files = await readdir('.');
const keyFile = files.find((f) => /^[0-9a-f]{32}\.txt$/i.test(f));
if (!keyFile) {
  console.log('ℹ No IndexNow key file found — skipping');
  process.exit(0);
}
const key = (await readFile(keyFile, 'utf8')).trim();
const keyLocation = `${siteUrl}${keyFile}`;

try {
  const smRes = await fetch(`${siteUrl}sitemap.xml`, { headers: { Accept: 'application/xml' } });
  if (!smRes.ok) throw new Error(`sitemap.xml HTTP ${smRes.status}`);
  const xml = await smRes.text();
  const urlList = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter(Boolean);
  if (!urlList.length) {
    console.log('ℹ No URLs found in sitemap.xml — skipping IndexNow');
    process.exit(0);
  }

  const payload = JSON.stringify({ host, key, keyLocation, urlList });
  const results = await Promise.allSettled(
    ENDPOINTS.map(async (ep) => {
      const res = await fetch(ep.url, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json; charset=utf-8' },
        body: payload,
      });
      const ok = res.ok || res.status === 202;
      const body = ok ? '' : (await res.text().catch(() => '')).slice(0, 160).replace(/\s+/g, ' ').trim();
      return { name: ep.name, status: res.status, ok, body };
    }),
  );

  for (let i = 0; i < results.length; i++) {
    const r = results[i];
    if (r.status === 'fulfilled') {
      const { name, status, ok, body } = r.value;
      if (ok) console.log(`✓ ${name}: notified ${urlList.length} URLs (HTTP ${status})`);
      else console.warn(`⚠ ${name}: HTTP ${status}${body ? ` — ${body}` : ''}`);
    } else {
      console.warn(`⚠ ${ENDPOINTS[i].name}: skipped (${r.reason?.message || r.reason})`);
    }
  }
} catch (err) {
  console.warn(`⚠ IndexNow notify skipped: ${err.message}`);
}
