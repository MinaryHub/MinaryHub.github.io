// Google Drive (Apps Script 웹 앱)에서 Thinks 글을 수집해 data/thinks.json 및 data/thinks-full.json 으로 저장합니다.
// GitHub Actions 에서 THINKS_FEED_URL (선택: THINKS_FEED_TOKEN) 환경 변수로 실행됩니다.
// 로컬 테스트: THINKS_FEED_URL="https://script.google.com/macros/s/.../exec" node scripts/fetch-thinks.mjs
import { readFile, writeFile, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';

const OUT_INDEX = process.env.THINKS_OUT || 'data/thinks.json';
const OUT_FULL = OUT_INDEX.replace(/[^/]*$/, 'thinks-full.json');
const ASSETS_DIR = process.env.THINKS_ASSETS_DIR || 'data/thinks-assets';

const config = JSON.parse(await readFile('config.json', 'utf8').catch(() => '{}'));
const thinksCfg = config.thinks || {};
const feedUrl = (process.env.THINKS_FEED_URL || thinksCfg.feedUrl || '').trim();
const feedToken = (process.env.THINKS_FEED_TOKEN || '').trim();

const esc = (s) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const MIME_EXT = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/jpg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
};

// ── Frontmatter 파싱 (.md / .txt) ──
function parseFrontmatter(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const m = src.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/);
  if (!m) return { meta: {}, body: src };
  const meta = {};
  for (const line of m[1].split(/\r?\n/)) {
    const kv = line.match(/^([a-zA-Z_-]+)\s*:\s*(.*)$/);
    if (!kv) continue;
    let val = kv[2].trim();
    if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
      val = val.slice(1, -1);
    }
    meta[kv[1].toLowerCase()] = val;
  }
  return { meta, body: m[2] };
}

function parseTags(raw) {
  if (Array.isArray(raw)) return raw.map((t) => String(t).trim()).filter(Boolean);
  if (!raw) return [];
  const cleaned = String(raw).replace(/^\[|\]$/g, '');
  return cleaned
    .split(/[,，]/)
    .map((t) => t.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);
}

function uniqueTags(list) {
  const seen = new Set();
  const out = [];
  for (const t of list) {
    const k = String(t || '').trim();
    if (!k) continue;
    const low = k.toLowerCase();
    if (!seen.has(low)) {
      seen.add(low);
      out.push(k);
    }
  }
  return out;
}

// ── 경량 Markdown → HTML 변환기 (외부 의존성 없음) ──
function renderInlineMd(str) {
  const tokens = [];
  const hold = (html) => {
    const id = `\u0000${tokens.length}\u0000`;
    tokens.push(html);
    return id;
  };
  let s = esc(str);
  // 인라인 코드 먼저 보호
  s = s.replace(/`([^`]+)`/g, (_, code) => hold(`<code>${code}</code>`));
  // 이미지 ![alt](url)
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, alt, url) => {
    const safeUrl = sanitizeUrl(url.replace(/&amp;/g, '&'));
    if (!safeUrl) return alt;
    return hold(`<img src="${esc(safeUrl)}" alt="${alt}" loading="lazy">`);
  });
  // 링크 [label](url)
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const safeUrl = sanitizeUrl(url.replace(/&amp;/g, '&'));
    if (!safeUrl) return label;
    const ext = /^https?:\/\//i.test(safeUrl) ? ' target="_blank" rel="noopener"' : '';
    return hold(`<a href="${esc(safeUrl)}"${ext}>${label}</a>`);
  });
  // 굵게 / 기울임 / 취소선
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(?<!\*)\*([^*]+)\*(?!\*)/g, '<em>$1</em>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  // 토큰 복원
  return s.replace(/\u0000(\d+)\u0000/g, (_, i) => tokens[Number(i)]);
}

function markdownToHtml(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const out = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    // 빈 줄
    if (!line.trim()) {
      i++;
      continue;
    }

    // Fenced code block
    const fence = line.match(/^```([\w-]*)\s*$/);
    if (fence) {
      const lang = fence[1] ? ` class="lang-${esc(fence[1])}"` : '';
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      out.push(`<pre><code${lang}>${esc(buf.join('\n'))}</code></pre>`);
      continue;
    }

    // Horizontal rule
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) {
      out.push('<hr>');
      i++;
      continue;
    }

    // Heading (# ~ ###### → h2 ~ h4 로 매핑하여 본문 h1 중복 방지)
    const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hm) {
      const level = hm[1].length;
      const tag = level <= 2 ? 'h2' : level === 3 ? 'h3' : 'h4';
      out.push(`<${tag}>${renderInlineMd(hm[2])}</${tag}>`);
      i++;
      continue;
    }

    // Blockquote
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${markdownToHtml(qLines.join('\n'))}</blockquote>`);
      continue;
    }

    // GFM Table
    if (
      line.includes('|') &&
      i + 1 < lines.length &&
      /^\s*\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)+\|?\s*$/.test(lines[i + 1])
    ) {
      const splitRow = (r) =>
        r
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|')
          .map((c) => c.trim());
      const head = splitRow(line);
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${head.map((c) => `<th>${renderInlineMd(c)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${bodyRows
        .map((r) => `<tr>${r.map((c) => `<td>${renderInlineMd(c)}</td>`).join('')}</tr>`)
        .join('')}</tbody>`;
      out.push(`<div class="tbl-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }

    // Unordered list
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      out.push(`<ul>${items.map((x) => `<li>${renderInlineMd(x)}</li>`).join('')}</ul>`);
      continue;
    }

    // Ordered list
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      out.push(`<ol>${items.map((x) => `<li>${renderInlineMd(x)}</li>`).join('')}</ol>`);
      continue;
    }

    // Paragraph
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*(?:[-*_]\s*){3,}$/.test(lines[i])
    ) {
      pLines.push(lines[i]);
      i++;
    }
    out.push(`<p>${pLines.map(renderInlineMd).join('<br>')}</p>`);
  }

  return out.join('\n');
}

function plainTextToHtml(text) {
  return String(text || '')
    .replace(/\r\n/g, '\n')
    .split(/\n{2,}/)
    .map((b) => b.trim())
    .filter(Boolean)
    .map((b) => `<p>${esc(b).replace(/\n/g, '<br>')}</p>`)
    .join('\n');
}

// ── HTML 안전화 (스크립트·위험 속성·javascript: URL 차단) ──
function sanitizeUrl(url) {
  const u = String(url || '').trim();
  if (!u) return '';
  if (/^(https?:\/\/|mailto:|thinks\/assets\/|\.?\/)/i.test(u)) return u;
  return '';
}

function sanitizeFontName(font) {
  const f = String(font || '').trim().replace(/\s+/g, ' ');
  if (!f || f.length > 60) return '';
  return /^[a-zA-Z0-9\s\-_가-힣]+$/.test(f) ? f : '';
}

const ALLOWED_TAGS = new Set([
  'p', 'br', 'hr', 'h2', 'h3', 'h4', 'h5', 'h6', 'span',
  'strong', 'b', 'em', 'i', 'u', 's', 'del', 'code', 'pre',
  'ul', 'ol', 'li', 'blockquote', 'a', 'img',
  'table', 'thead', 'tbody', 'tr', 'th', 'td', 'div', 'figure', 'figcaption',
]);

function sanitizeHtml(html) {
  let s = String(html || '');
  // script/style/iframe 등 위험 블록 통째 제거
  s = s.replace(/<(script|style|iframe|object|embed|form|input|button)\b[^>]*>[\s\S]*?<\/\1>/gi, '');
  s = s.replace(/<(script|style|iframe|object|embed|input|meta|link)\b[^>]*\/?>/gi, '');
  // 허용된 태그와 안전한 속성만 남김
  s = s.replace(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)\b([^>]*)>/g, (_, slash, rawTag, rawAttrs) => {
    const tag = rawTag.toLowerCase();
    if (!ALLOWED_TAGS.has(tag)) return '';
    if (slash) return `</${tag}>`;

    const attrs = [];
    const attrRe = /([a-zA-Z0-9-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
    let m;
    while ((m = attrRe.exec(rawAttrs))) {
      const name = m[1].toLowerCase();
      const val = m[2] ?? m[3] ?? m[4] ?? '';
      if (name.startsWith('on') || name === 'style') continue;
      if (tag === 'a' && name === 'href') {
        const safe = sanitizeUrl(val);
        if (safe) {
          attrs.push(`href="${esc(safe)}"`);
          if (/^https?:\/\//i.test(safe)) attrs.push('target="_blank"', 'rel="noopener"');
        }
      } else if (tag === 'img' && name === 'src') {
        const safe = sanitizeUrl(val);
        if (safe) attrs.push(`src="${esc(safe)}"`);
      } else if (tag === 'img' && (name === 'alt' || name === 'loading' || name === 'data-img-id')) {
        attrs.push(`${name}="${esc(val)}"`);
      } else if (tag === 'span' && name === 'data-font') {
        const safeFont = sanitizeFontName(val);
        if (safeFont) attrs.push(`style="font-family: '${esc(safeFont)}', var(--post-font, inherit)"`);
      } else if (tag === 'div' && name === 'class' && val === 'tbl-wrap') {
        attrs.push('class="tbl-wrap"');
      } else if (tag === 'code' && name === 'class' && /^lang-[a-zA-Z0-9-]+$/.test(val)) {
        attrs.push(`class="${esc(val)}"`);
      }
    }
    if (tag === 'img' && !attrs.some((a) => a.startsWith('loading='))) {
      attrs.push('loading="lazy"');
    }
    return `<${tag}${attrs.length ? ' ' + attrs.join(' ') : ''}>`;
  });
  return s;
}

// ── 다국어 코드 정규화 및 지시어 파싱 (en, ko, zh, ru, es, pt) ──
const THINKS_LANGS = ['en', 'ko', 'zh', 'ru', 'es', 'pt'];
const LANG_ALIASES = {
  en: 'en', eng: 'en', 'en-us': 'en', 'en-gb': 'en', english: 'en',
  ko: 'ko', kor: 'ko', kr: 'ko', 'ko-kr': 'ko', korean: 'ko', '한국어': 'ko', '한글': 'ko',
  zh: 'zh', 'zh-cn': 'zh', 'zh-hans': 'zh', 'zh-tw': 'zh', 'zh-hant': 'zh', cn: 'zh', chn: 'zh', chinese: 'zh', '中文': 'zh', '简体中文': 'zh',
  ru: 'ru', rus: 'ru', 'ru-ru': 'ru', russian: 'ru', 'русский': 'ru',
  es: 'es', esp: 'es', 'es-es': 'es', 'es-mx': 'es', 'es-419': 'es', spanish: 'es', 'español': 'es', espanol: 'es',
  pt: 'pt', por: 'pt', 'pt-br': 'pt', 'pt-pt': 'pt', portuguese: 'pt', 'português': 'pt', portugues: 'pt',
};
const SHORT_LANG_TAGS = {
  en: 'en', 'en-us': 'en', 'en-gb': 'en',
  ko: 'ko', kr: 'ko', 'ko-kr': 'ko',
  zh: 'zh', 'zh-cn': 'zh', 'zh-hans': 'zh', 'zh-tw': 'zh', 'zh-hant': 'zh', cn: 'zh',
  ru: 'ru', 'ru-ru': 'ru',
  es: 'es', 'es-es': 'es', 'es-mx': 'es', 'es-419': 'es',
  pt: 'pt', 'pt-br': 'pt', 'pt-pt': 'pt',
};

function normalizeThinkLang(raw) {
  let s = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
  if (!s) return '';
  s = s.replace(/^lang(?:uage)?\s*:\s*/i, '').trim();
  return LANG_ALIASES[s] || '';
}

function normalizeShortLangTag(raw) {
  const s = String(raw || '').trim().toLowerCase().replace(/_/g, '-');
  if (!s) return '';
  if (/^lang(?:uage)?\s*:\s*/i.test(s)) return normalizeThinkLang(s);
  return SHORT_LANG_TAGS[s] || '';
}

function slugifyKey(raw) {
  return String(raw || '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

function parseTitleDirectives(rawStr, knownLang = '') {
  let s = String(rawStr || '').replace(/\.(md|markdown|txt)$/i, '').trim();
  let lang = '';
  let group = '';

  // 파일명 끝 확장자 스타일 언어 코드 (예: the-common-brain.en)
  const dotLang = s.match(/^(.+)\.([a-z]{2}(?:-[a-z0-9]{2,4})?)$/i);
  if (dotLang && normalizeShortLangTag(dotLang[2])) {
    lang = normalizeShortLangTag(dotLang[2]);
    s = dotLang[1].trim();
  }

  // 명시적 [group:xxx] 어디에 있든 추출
  s = s.replace(/\[\s*(?:group|translation_of|work)\s*:\s*([^\]]+)\]/gi, (_, g) => {
    if (!group) group = String(g || '').trim();
    return ' ';
  }).replace(/\s+/g, ' ').trim();

  // 선행 이중 대괄호: [en][노자 도덕경 해설] 제목 또는 [노자 도덕경 해설][en] 제목
  const dbl = s.match(/^\[([^\]]+)\]\s*\[([^\]]+)\]\s*(.+)$/);
  if (dbl) {
    const l1 = normalizeShortLangTag(dbl[1]);
    const l2 = normalizeShortLangTag(dbl[2]);
    if (l1) {
      lang = lang || l1;
      group = group || dbl[2].trim();
      s = dbl[3].trim();
    } else if (l2) {
      lang = lang || l2;
      group = group || dbl[1].trim();
      s = dbl[3].trim();
    }
  } else {
    // 선행 단일 대괄호/소괄호: [en] 제목, (es) 제목, 또는 언어 폴더 내 [원문제목] 번역제목
    const lead = s.match(/^(?:\[([^\]]+)\]|\(([^)]+)\))\s*(.+)$/);
    if (lead) {
      const tok = (lead[1] || lead[2] || '').trim();
      const l = normalizeShortLangTag(tok);
      if (l) {
        lang = lang || l;
        s = lead[3].trim();
      } else if (knownLang && lead[1]) {
        group = group || tok;
        s = lead[3].trim();
      }
    }
  }

  // 후행 언어 태그: 제목 [en] / 제목 (ru)
  const trail = s.match(/^(.+?)\s+(?:\[([^\]]+)\]|\(([^)]+)\))$/);
  if (trail) {
    const l = normalizeShortLangTag(trail[2] || trail[3] || '');
    if (l) {
      lang = lang || l;
      s = trail[1].trim();
    }
  }

  return { title: s.trim(), lang, group: group.trim() };
}

function extractTagDirectives(rawTags, folderField = '') {
  let lang = normalizeShortLangTag(folderField);
  let group = '';
  const cleanTags = [];
  for (const tag of parseTags(rawTags)) {
    const lm = tag.match(/^lang(?:uage)?\s*:\s*(.+)$/i);
    if (lm) {
      const nl = normalizeThinkLang(lm[1]);
      if (nl) lang = nl;
      continue;
    }
    const gm = tag.match(/^(?:group|translation_of|work)\s*:\s*(.+)$/i);
    if (gm) {
      if (gm[1].trim()) group = gm[1].trim();
      continue;
    }
    const shortLang = normalizeShortLangTag(tag);
    if (shortLang) {
      if (!lang) lang = shortLang;
      continue;
    }
    cleanTags.push(tag);
  }
  return { tags: uniqueTags(cleanTags), lang, group };
}

function decodeBasicEntities(s) {
  return String(s || '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function extractLeadingHtmlMeta(rawHtml) {
  const meta = {};
  let rest = String(rawHtml || '');
  const directiveRe = /^@(lang|language|group|translation_of|work|slug|title|summary|tags|date|updated|draft)\s*:\s*(.+)$/i;

  while (true) {
    const m = rest.match(/^\s*<p\b[^>]*>([\s\S]*?)<\/p>/i);
    if (!m) break;
    const rawInner = m[1];
    if (/<img\b/i.test(rawInner)) break;
    const lines = rawInner
      .split(/<br\s*\/?>/i)
      .map((line) => decodeBasicEntities(line.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
      .filter(Boolean);
    if (!lines.length) break;
    const parsed = [];
    let allMatch = true;
    for (const line of lines) {
      const dm = line.match(directiveRe);
      if (!dm) {
        allMatch = false;
        break;
      }
      parsed.push([dm[1].toLowerCase(), dm[2].trim()]);
    }
    if (!allMatch) break;
    for (const [k, v] of parsed) meta[k] = v;
    rest = rest.slice(m[0].length);
  }
  return { meta, html: rest.trimStart() };
}

// ── 슬러그·요약·읽기 시간 계산 ──
function makeSlug(raw, fallbackId, used, postLang = '') {
  let base = slugifyKey(raw);
  if (!base) {
    base = 'post-' + String(fallbackId || Date.now().toString(36)).replace(/[^a-zA-Z0-9]/g, '').slice(0, 8).toLowerCase();
  }
  let slug = base;
  if (used.has(slug)) {
    if (postLang && !used.has(`${base}-${postLang}`)) {
      slug = `${base}-${postLang}`;
    } else {
      let n = 2;
      while (used.has(slug)) {
        slug = `${base}-${n++}`;
      }
    }
  }
  used.add(slug);
  return slug;
}

function htmlToPlainText(html) {
  return String(html || '')
    .replace(/<pre[\s\S]*?<\/pre>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/\s+/g, ' ')
    .trim();
}

function clipText(str, max = 165) {
  const s = String(str || '').replace(/\s+/g, ' ').trim();
  if (s.length <= max) return s;
  return s.slice(0, max - 1).replace(/\s+\S*$/, '') + '…';
}

function countCjkAndWords(text) {
  const s = String(text || '');
  const cjk = (s.match(/[\uAC00-\uD7A3\u3040-\u30FF\u4E00-\u9FFF]/g) || []).length;
  const nonCjk = s.replace(/[\uAC00-\uD7A3\u3040-\u30FF\u4E00-\u9FFF]/g, ' ');
  const words = (nonCjk.match(/[\p{L}\p{N}]+/gu) || []).length;
  return { cjk, words };
}

function estimateReadingMinutes(text) {
  // 한글/CJK 글자 수(분당 ~420자) + 비CJK 단어 수(분당 ~220단어)
  const { cjk, words } = countCjkAndWords(text);
  const mins = cjk / 420 + words / 220;
  return Math.max(1, Math.round(mins));
}

function countWords(text) {
  const { cjk, words } = countCjkAndWords(text);
  return cjk + words;
}

function estimatePageCount(text) {
  // 단행본(A5) 표준 분량 기준: 한글/CJK 공백 제외 ~650자/쪽 + 비CJK ~275단어/쪽
  const { cjk, words } = countCjkAndWords(text);
  return Math.max(1, Math.round(cjk / 650 + words / 275));
}

function detectPostLang(text, explicit) {
  const exp = normalizeThinkLang(explicit);
  if (exp) return exp;
  const s = String(text || '');
  const hangul = (s.match(/[\uAC00-\uD7A3]/g) || []).length;
  const hanzi = (s.match(/[\u4E00-\u9FFF]/g) || []).length;
  const cyrillic = (s.match(/[\u0400-\u04FF]/g) || []).length;
  const latin = (s.match(/[A-Za-z\u00C0-\u024F]/g) || []).length;

  // 한글 우선 판별 (한자 인용이 많은 한국어 고전 해설서가 zh로 오분류되지 않도록)
  if (hangul >= 20 || (hangul > 0 && hangul / Math.max(1, hangul + latin + cyrillic) >= 0.15)) return 'ko';
  if (cyrillic >= 15 || (cyrillic > 0 && cyrillic / Math.max(1, cyrillic + latin) >= 0.2)) return 'ru';
  if (hanzi >= 10 && hanzi / Math.max(1, hanzi + latin + cyrillic) >= 0.15) return 'zh';

  // 라틴 문자권: 포르투갈어 vs 스페인어 vs 영어 휴리스틱
  const low = s.toLowerCase();
  const ptUniqueChars = (low.match(/[ãõ]/g) || []).length;
  const ptStrongWords = (low.match(/(?:^|[^\p{L}])(?:não|são|você|vocês|então|também|através|estão|pelos|pelas|nosso|nossa|[\p{L}]+ç(?:ão|ões))(?=$|[^\p{L}])/gu) || []).length;
  const ptCommonWords = (low.match(/(?:^|[^\p{L}])(?:está|uma|para|como|mais|com|por|dos|das)(?=$|[^\p{L}])/gu) || []).length;
  const ptScore = ptUniqueChars * 3 + ptStrongWords * 3 + ptCommonWords;

  const esUniqueChars = (low.match(/[¿¡ñ]/g) || []).length;
  const esStrongWords = (low.match(/(?:^|[^\p{L}])(?:los|las|del|pero|más|también|están|sobre|entre|hacia|desde|según|nosotros|[\p{L}]+ci(?:ón|ones))(?=$|[^\p{L}])/gu) || []).length;
  const esCommonWords = (low.match(/(?:^|[^\p{L}])(?:una|está|para|como|con|por|sus|este|esta)(?=$|[^\p{L}])/gu) || []).length;
  const esScore = esUniqueChars * 3 + esStrongWords * 3 + esCommonWords;

  const enScore = (low.match(/\b(?:the|and|that|with|from|this|which|their|would|about|there|into|have|been|will)\b/g) || []).length;

  if (ptScore >= 5 && ptScore > esScore && ptScore > enScore * 1.5) return 'pt';
  if (esScore >= 5 && esScore >= ptScore && esScore > enScore * 1.5) return 'es';
  return 'en';
}

function parseDateIso(val, fallback) {
  if (!val) return fallback;
  const d = new Date(val);
  return Number.isNaN(d.getTime()) ? fallback : d.toISOString();
}

// ── 피드 가져오기 ──
async function fetchDriveFeed() {
  if (!feedUrl) return { configured: false, posts: [] };
  const url = new URL(feedUrl);
  if (feedToken) url.searchParams.set('token', feedToken);
  const res = await fetch(url.href, {
    headers: { Accept: 'application/json' },
    redirect: 'follow',
  });
  if (!res.ok) throw new Error(`Apps Script HTTP ${res.status}`);
  const text = await res.text();
  let json;
  try {
    json = JSON.parse(text);
  } catch {
    throw new Error('Apps Script returned non-JSON (check Web App access is set to "Anyone")');
  }
  if (json.error) throw new Error(`Apps Script error: ${json.error}`);
  return { configured: true, posts: Array.isArray(json.posts) ? json.posts : [] };
}

async function main() {
  const generatedAt = new Date().toISOString();
  let drivePosts = [];
  let configured = false;

  if (feedUrl) {
    try {
      const fetched = await fetchDriveFeed();
      configured = fetched.configured;
      drivePosts = fetched.posts;
    } catch (err) {
      console.warn(`⚠ Thinks feed fetch failed (${err.message}) — continuing with fallback/empty list`);
    }
  } else {
    console.log('ℹ THINKS_FEED_URL not set — skipping Google Drive fetch');
  }

  // config.json 의 thinkers.posts(선택적 정적/테스트 글)와 합침
  const configPosts = Array.isArray(thinksCfg.posts) ? thinksCfg.posts : [];
  const combinedRaw = [...drivePosts, ...configPosts];

  await rm(ASSETS_DIR, { recursive: true, force: true });

  // Pass 1: 메타·언어·그룹 지시어 파싱 (슬러그 할당 전)
  const parsedEntries = [];
  for (const item of combinedRaw) {
    if (!item) continue;
    const format = item.format || (item.html ? 'html' : item.markdown ? 'markdown' : 'text');
    const folderField = String(item.folder || item.path || '').split('/').filter(Boolean)[0] || '';
    const tagInfo = extractTagDirectives(item.tags, folderField);
    const knownLangFromMeta = normalizeThinkLang(item.lang || item.language) || tagInfo.lang;

    const fileDir = parseTitleDirectives(item.fileName || '', knownLangFromMeta);
    const titleDir = parseTitleDirectives(item.title || item.fileName || '', knownLangFromMeta || fileDir.lang);

    let title = titleDir.title;
    let summary = String(item.summary || '').trim();
    let tags = tagInfo.tags;
    let customSlug = String(item.slug || '').trim();
    let explicitLang = normalizeThinkLang(item.lang || item.language) || titleDir.lang || fileDir.lang || tagInfo.lang;
    let explicitGroup = String(item.group || item.translation_of || item.work || '').trim()
      || titleDir.group || fileDir.group || tagInfo.group;
    let publishedAt = parseDateIso(item.publishedAt || item.date, generatedAt);
    let updatedAt = parseDateIso(item.updatedAt || item.updated, publishedAt);
    let html = '';

    if (format === 'html') {
      const { meta, html: strippedHtml } = extractLeadingHtmlMeta(item.html || '');
      if (/^(true|yes|1)$/i.test(meta.draft || '')) continue;
      if (meta.title) title = parseTitleDirectives(meta.title, explicitLang).title || meta.title;
      if (meta.summary) summary = meta.summary;
      if (meta.slug) customSlug = meta.slug;
      if (meta.date) publishedAt = parseDateIso(meta.date, publishedAt);
      if (meta.updated) updatedAt = parseDateIso(meta.updated, updatedAt);
      if (meta.tags) {
        const extraTagInfo = extractTagDirectives(meta.tags);
        tags = uniqueTags([...tags, ...extraTagInfo.tags]);
        if (!explicitLang && extraTagInfo.lang) explicitLang = extraTagInfo.lang;
        if (!explicitGroup && extraTagInfo.group) explicitGroup = extraTagInfo.group;
      }
      const metaLang = normalizeThinkLang(meta.lang || meta.language);
      if (metaLang) explicitLang = metaLang;
      const metaGroup = String(meta.group || meta.translation_of || meta.work || '').trim();
      if (metaGroup) explicitGroup = metaGroup;
      html = strippedHtml;
    } else if (format === 'markdown') {
      const { meta, body } = parseFrontmatter(item.raw ?? item.markdown ?? item.body ?? '');
      if (/^(true|yes|1)$/i.test(meta.draft || '')) continue;
      if (meta.title) title = meta.title;
      if (meta.summary) summary = meta.summary;
      if (meta.slug) customSlug = meta.slug;
      if (meta.date) publishedAt = parseDateIso(meta.date, publishedAt);
      if (meta.updated) updatedAt = parseDateIso(meta.updated, updatedAt);
      if (meta.tags) {
        const extraTagInfo = extractTagDirectives(meta.tags);
        tags = uniqueTags([...tags, ...extraTagInfo.tags]);
        if (!explicitLang && extraTagInfo.lang) explicitLang = extraTagInfo.lang;
        if (!explicitGroup && extraTagInfo.group) explicitGroup = extraTagInfo.group;
      }
      const metaLang = normalizeThinkLang(meta.lang || meta.language);
      if (metaLang) explicitLang = metaLang;
      const metaGroup = String(meta.group || meta.translation_of || meta.work || '').trim();
      if (metaGroup) explicitGroup = metaGroup;
      html = markdownToHtml(body);
    } else {
      const { meta, body } = parseFrontmatter(item.raw ?? item.body ?? '');
      if (/^(true|yes|1)$/i.test(meta.draft || '')) continue;
      if (meta.title) title = meta.title;
      if (meta.summary) summary = meta.summary;
      if (meta.slug) customSlug = meta.slug;
      if (meta.date) publishedAt = parseDateIso(meta.date, publishedAt);
      if (meta.updated) updatedAt = parseDateIso(meta.updated, updatedAt);
      if (meta.tags) {
        const extraTagInfo = extractTagDirectives(meta.tags);
        tags = uniqueTags([...tags, ...extraTagInfo.tags]);
        if (!explicitLang && extraTagInfo.lang) explicitLang = extraTagInfo.lang;
        if (!explicitGroup && extraTagInfo.group) explicitGroup = extraTagInfo.group;
      }
      const metaLang = normalizeThinkLang(meta.lang || meta.language);
      if (metaLang) explicitLang = metaLang;
      const metaGroup = String(meta.group || meta.translation_of || meta.work || '').trim();
      if (metaGroup) explicitGroup = metaGroup;
      html = plainTextToHtml(body);
    }

    if (!title) continue;
    const prePlain = htmlToPlainText(html);
    const postLang = detectPostLang(`${title} ${prePlain}`, explicitLang);
    const cleanFileNameBase = fileDir.title;
    const rawGroupKey = slugifyKey(explicitGroup || customSlug || cleanFileNameBase || title)
      || slugifyKey(item.id || '');

    parsedEntries.push({
      item,
      title,
      summary,
      tags: uniqueTags(tags),
      customSlug,
      postLang,
      rawGroupKey,
      publishedAt,
      updatedAt,
      html,
    });
  }

  // 오래된 기존 글의 퍼머링크(slug)를 우선 보존하기 위해 publishedAt 오름차순으로 slug 배정
  const usedSlugs = new Set();
  const slugOrder = [...parsedEntries].sort((a, b) =>
    (new Date(a.publishedAt) - new Date(b.publishedAt))
    || String(a.item.id || '').localeCompare(String(b.item.id || ''))
  );
  for (const entry of slugOrder) {
    entry.slug = makeSlug(entry.customSlug || entry.title, entry.item.id, usedSlugs, entry.postLang);
  }

  // Pass 2: 확정된 slug 기준으로 이미지 추출·HTML 안전화·통계 계산
  const fullPosts = [];
  for (const entry of parsedEntries) {
    const { item, slug, title, summary, tags, postLang, rawGroupKey, publishedAt, updatedAt } = entry;
    let html = entry.html;

    // Google Docs 내장 이미지(base64)를 정적 파일로 추출
    const savedImages = [];
    if (Array.isArray(item.images) && item.images.length) {
      const postAssetDir = path.join(ASSETS_DIR, slug);
      await mkdir(postAssetDir, { recursive: true });
      for (let idx = 0; idx < item.images.length; idx++) {
        const img = item.images[idx];
        if (!img?.data) continue;
        const ext = MIME_EXT[String(img.mimeType || '').toLowerCase()] || 'png';
        const fileName = `img-${idx + 1}.${ext}`;
        const buf = Buffer.from(img.data, 'base64');
        await writeFile(path.join(postAssetDir, fileName), buf);
        const relPath = `thinks/assets/${encodeURIComponent(slug)}/${fileName}`;
        savedImages.push({ id: img.id || `img-${idx}`, src: relPath });
      }
      for (const sImg of savedImages) {
        const re = new RegExp(`data-img-id=["']${sImg.id.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}["']`, 'g');
        html = html.replace(re, `src="${sImg.src}"`);
      }
    }

    // 별도 표지 이미지(item.coverImage: 배치 이미지/머리글/Drive 첫 페이지 썸네일 등 폴백) 저장
    let savedCover = '';
    if (item.coverImage?.data) {
      const postAssetDir = path.join(ASSETS_DIR, slug);
      await mkdir(postAssetDir, { recursive: true });
      const ext = MIME_EXT[String(item.coverImage.mimeType || '').toLowerCase()] || 'png';
      const fileName = `cover.${ext}`;
      await writeFile(path.join(postAssetDir, fileName), Buffer.from(item.coverImage.data, 'base64'));
      savedCover = `thinks/assets/${encodeURIComponent(slug)}/${fileName}`;
    }

    // 남아 있는 미치환 data-img-id 이미지 태그 정리 + HTML 안전화
    html = html.replace(/<img\b[^>]*data-img-id=[^>]*>/gi, '');
    html = sanitizeHtml(html);

    const plain = htmlToPlainText(html);
    const excerpt = summary || clipText(plain, 165);
    const readingMinutes = estimateReadingMinutes(plain);
    const wordCount = countWords(plain);
    const explicitPages = Number(item.pageCount || item.pages || 0);
    const pageCount = explicitPages > 0 ? Math.round(explicitPages) : estimatePageCount(plain);
    const primaryFont = sanitizeFontName(item.font);
    const rawFonts = Array.isArray(item.fonts) ? item.fonts : [];
    const fonts = [...new Set([primaryFont, ...rawFonts.map(sanitizeFontName)].filter(Boolean))];

    // 첫 번째 이미지를 커버/공유 미리보기용으로 추출
    const firstImgMatch = html.match(/<img\b[^>]*\bsrc="([^"]+)"/i);
    const cover = item.cover || savedImages[0]?.src || savedCover || firstImgMatch?.[1] || '';

    fullPosts.push({
      id: item.id || slug,
      slug,
      group: rawGroupKey || slug,
      title,
      lang: postLang,
      excerpt,
      tags,
      font: primaryFont,
      fonts,
      publishedAt,
      updatedAt,
      readingMinutes,
      pageCount,
      wordCount,
      cover,
      html,
      searchText: [title, ...tags, excerpt, plain.slice(0, 600)].filter(Boolean).join(' ').toLowerCase(),
    });
  }

  // 번역 그룹 매핑 (동일 언어 중복 충돌 시 별도 그룹으로 분리해 글이 가려지지 않도록 보호)
  const chronoPosts = [...fullPosts].sort((a, b) =>
    (new Date(a.publishedAt) - new Date(b.publishedAt))
    || String(a.id || '').localeCompare(String(b.id || ''))
  );
  const groupLangMap = new Map();
  for (const p of chronoPosts) {
    let gKey = p.group || p.slug;
    let langMap = groupLangMap.get(gKey);
    if (!langMap) {
      langMap = new Map();
      groupLangMap.set(gKey, langMap);
    }
    if (langMap.has(p.lang)) {
      gKey = p.slug;
      p.group = gKey;
      langMap = new Map([[p.lang, p.slug]]);
      groupLangMap.set(gKey, langMap);
    } else {
      p.group = gKey;
      langMap.set(p.lang, p.slug);
    }
  }
  for (const p of fullPosts) {
    const langMap = groupLangMap.get(p.group) || new Map([[p.lang, p.slug]]);
    const translations = {};
    for (const l of THINKS_LANGS) {
      if (langMap.has(l)) translations[l] = langMap.get(l);
    }
    for (const [l, sl] of langMap.entries()) {
      if (!(l in translations)) translations[l] = sl;
    }
    p.translations = translations;
  }

  fullPosts.sort((a, b) => new Date(b.publishedAt) - new Date(a.publishedAt) || new Date(b.updatedAt) - new Date(a.updatedAt));

  const indexPosts = fullPosts.map(({ html: _html, ...meta }) => meta);

  await mkdir(path.dirname(OUT_INDEX) || '.', { recursive: true });
  await writeFile(OUT_INDEX, JSON.stringify({ generatedAt, configured, posts: indexPosts }, null, 2));
  await writeFile(OUT_FULL, JSON.stringify({ generatedAt, configured, posts: fullPosts }, null, 2));

  const coverCount = fullPosts.filter((p) => p.cover).length;
  const allFonts = [...new Set(fullPosts.flatMap((p) => p.fonts || []))];
  const groupCount = new Set(fullPosts.map((p) => p.group)).size;
  const langsSummary = [...new Set(fullPosts.map((p) => p.lang))].join(',');
  console.log(`✓ ${fullPosts.length} thinks posts (${groupCount} works, langs: ${langsSummary || 'none'}, covers: ${coverCount}${allFonts.length ? `, fonts: ${allFonts.join(', ')}` : ''}) → ${OUT_INDEX} & ${OUT_FULL}`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
