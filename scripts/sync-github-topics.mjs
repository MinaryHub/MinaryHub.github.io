// config.json 에 정의된 공개 저장소별 topics 와 빈 homepage URL(https://minary.studio/apps/<slug>/)을
// GitHub 저장소에 일괄 반영합니다.
// 실행: node scripts/sync-github-topics.mjs  (gh CLI 인증 또는 GITHUB_TOKEN 사용)
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';

const ORG = process.env.ORG || 'MinaryHub';
const cfg = JSON.parse(await readFile('config.json', 'utf8'));
const siteUrl = (cfg.siteUrl || 'https://minary.studio').replace(/\/+$/, '') + '/';
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const validTopic = (t) => /^[a-z0-9][a-z0-9-]{0,49}$/.test(t);

function ghJson(args, inputObj) {
  const opts = { encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe'] };
  if (inputObj !== undefined) opts.input = JSON.stringify(inputObj);
  return JSON.parse(execFileSync('gh', ['api', ...args], opts));
}

const repos = ghJson([`/orgs/${ORG}/repos?type=public&per_page=100`]);
const pubSet = new Set((cfg.publish || []).map((s) => String(s).toLowerCase()));
const HUB_REPO = `${ORG.toLowerCase()}.github.io`;
const HUB_TOPICS = ['minary-studio', 'open-source', 'desktop-apps', 'web-apps', 'webgl', 'cad', 'simulation', 'hwp'];

let updatedTopics = 0;
let updatedHomepages = 0;
let skipped = 0;

for (const r of repos) {
  if (r.archived || r.fork) continue;
  const low = r.name.toLowerCase();
  const isHub = low === HUB_REPO;
  if (!isHub && !pubSet.has(low)) continue;

  const ov = cfg.overrides?.[r.name] || {};
  const desiredTopics = isHub ? HUB_TOPICS : (ov.topics || []);
  const mergedTopics = [...new Set([...(r.topics || []), ...desiredTopics].map((t) => String(t).toLowerCase().trim()).filter(validTopic))].slice(0, 20);
  const curTopics = (r.topics || []).map((t) => t.toLowerCase());
  const needTopics = mergedTopics.length > 0 && (mergedTopics.length !== curTopics.length || mergedTopics.some((t) => !curTopics.includes(t)));
  const desiredHomepage = isHub ? siteUrl.replace(/\/$/, '') : `${siteUrl}apps/${slugOf(r.name)}/`;
  const needHomepage = !r.homepage && !isHub;

  if (!needTopics && !needHomepage) continue;

  try {
    if (needTopics) {
      ghJson(['-X', 'PUT', `/repos/${ORG}/${r.name}/topics`, '-H', 'Accept: application/vnd.github+json', '--input', '-'], { names: mergedTopics });
      updatedTopics++;
      console.log(`✓ topics   ${ORG}/${r.name}: [${mergedTopics.join(', ')}]`);
    }
    if (needHomepage) {
      ghJson(['-X', 'PATCH', `/repos/${ORG}/${r.name}`, '-H', 'Accept: application/vnd.github+json', '--input', '-'], { homepage: desiredHomepage });
      updatedHomepages++;
      console.log(`✓ homepage ${ORG}/${r.name}: ${desiredHomepage}`);
    }
  } catch (e) {
    skipped++;
    const msg = String(e.stderr || e.message || '').split('\n')[0];
    console.log(`- skipped  ${ORG}/${r.name} (${msg.includes('403') ? 'not attached / 403' : msg})`);
  }
}

console.log(`\nDone: topics updated=${updatedTopics}, homepages updated=${updatedHomepages}, skipped(unattached)=${skipped}`);
