/**
 * MinaryHub Thinks — Google Drive → JSON Feed (Google Apps Script)
 *
 * 사용 방법:
 * 1. https://script.google.com 에서 새 프로젝트를 만들고 이 파일 전체를 붙여넣습니다.
 * 2. 아래 FOLDER_ID 에 글을 저장할 Google Drive 폴더 ID를 넣습니다.
 *    (폴더 주소 https://drive.google.com/drive/folders/<여기가_폴더_ID>)
 *    또는 [프로젝트 설정 → 스크립트 속성]에 FOLDER_ID / SECRET_TOKEN 을 등록해도 됩니다.
 * 3. 상단 실행 메뉴에서 `testRun` 함수를 한 번 실행해 Google Drive/Docs 권한을 승인합니다.
 * 4. [배포 → 새 배포 → 유형: 웹 앱]
 *    - 다음 사용자 권한으로 실행: 나(본인 계정)
 *    - 액세스 권한이 있는 사용자: 모든 사용자
 *    → 발급된 웹 앱 URL을 GitHub 저장소 Secrets 의 `THINKS_FEED_URL` 에 등록합니다.
 *      (SECRET_TOKEN 을 설정했다면 GitHub Secrets 의 `THINKS_FEED_TOKEN` 에도 같은 값을 등록)
 *
 * 글 작성 규칙:
 * - Google Docs 문서, Markdown(.md), 텍스트(.txt) 파일을 모두 자동으로 읽습니다.
 * - 파일 이름이 `_`, `.`, `[draft]`, `[초안]`, `draft:` 로 시작하면 초안으로 간주해 공개하지 않습니다.
 * - 1단계 하위 폴더를 만들면 폴더 이름이 자동으로 태그(tag)로 붙습니다.
 *   (언어 코드 폴더 `en`, `ko`, `zh`, `ru`, `es`, `pt` 는 태그 대신 해당 글의 언어로 자동 인식됩니다.)
 * - 다국어 번역본 매칭(선택):
 *   1) 같은 제목 번역: `[en] The Common Brain` 또는 `publish/en/The Common Brain`
 *   2) 다른 제목 번역: `[en][노자 도덕경 해설] Commentary on Tao Te Ching`
 *   3) 문서 첫 줄 지시어: `@lang: es` / `@group: 노자 도덕경 해설` (본문에서 자동 제거)
 * - 문서 맨 앞에 선택적으로 메타데이터를 넣을 수 있습니다 (생략 시 파일명·작성일 자동 사용):
 *     ---
 *     title: 글 제목 (생략 시 파일명)
 *     lang: en (en|ko|zh|ru|es|pt)
 *     group: 원문 제목 또는 공통 그룹 ID (번역본 묶음용)
 *     date: 2026-11-21
 *     tags: 생각, 개발, AI
 *     summary: 목록에 표시할 한 줄 요약
 *     slug: custom-url-slug
 *     draft: false
 *     ---
 */

const FOLDER_ID = '여기에_구글_드라이브_폴더_ID_입력';
const FOLDER_PATH = ''; // 선택: FOLDER_ID 대신 '내 드라이브 기준 경로' (예: '06_개인프로젝트·집필/Publish')
const SECRET_TOKEN = ''; // 선택: 비워 두면 토큰 검사 안 함. 설정 시 글 수집에만 ?token=... 필요
const COMMENTS_SHEET_ID = ''; // 선택: 비워 두면 첫 실행 시 Google Drive에 'MinaryHub Thinks 피드백' 시트를 자동 생성
const AUTO_APPROVE_COMMENTS = true; // true: 즉시 공개(시트에서 hidden 으로 숨김 가능) / false: 승인제(approved 로 변경 시 공개)
const INCLUDE_SUBFOLDERS = true;
const MAX_IMAGE_BYTES = 12 * 1024 * 1024; // 이미지 1장 최대 12MB

function getConfig_() {
  const props = PropertiesService.getScriptProperties();
  return {
    folderId: (props.getProperty('FOLDER_ID') || FOLDER_ID || '').trim(),
    folderPath: (props.getProperty('FOLDER_PATH') || FOLDER_PATH || '').trim(),
    secretToken: (props.getProperty('SECRET_TOKEN') || SECRET_TOKEN || '').trim(),
    commentsSheetId: (props.getProperty('COMMENTS_SHEET_ID') || COMMENTS_SHEET_ID || '').trim(),
  };
}

function normalizeName_(s) {
  return String(s || '').trim().replace(/[·•∙ㆍ.]/g, '·').replace(/\s+/g, ' ');
}

function resolveFolder_(cfg) {
  if (cfg.folderId && cfg.folderId !== '여기에_구글_드라이브_폴더_ID_입력') {
    return DriveApp.getFolderById(cfg.folderId);
  }
  const parts = String(cfg.folderPath || '').split('/').map(function (s) { return s.trim(); }).filter(Boolean);
  if (!parts.length) throw new Error('FOLDER_ID or FOLDER_PATH is not configured');
  let cur = DriveApp.getRootFolder();
  for (let i = 0; i < parts.length; i++) {
    const target = parts[i];
    const targetNorm = normalizeName_(target);
    let found = null;
    const exact = cur.getFoldersByName(target);
    if (exact.hasNext()) {
      found = exact.next();
    } else {
      const all = cur.getFolders();
      while (all.hasNext()) {
        const f = all.next();
        if (!f.isTrashed() && normalizeName_(f.getName()) === targetNorm) {
          found = f;
          break;
        }
      }
    }
    if (!found) throw new Error('Folder not found: ' + target);
    cur = found;
  }
  return cur;
}

function doGet(e) {
  const cfg = getConfig_();
  const action = (e && e.parameter && e.parameter.action) ? String(e.parameter.action).trim() : '';

  // 공개 댓글 조회 (방문자 브라우저에서 토큰 없이 호출 가능)
  if (action === 'comments') {
    try {
      const slug = (e && e.parameter && e.parameter.slug) ? String(e.parameter.slug).trim() : '';
      if (!slug) return jsonResponse_({ comments: [] });
      return jsonResponse_({ comments: listComments_(cfg, slug) });
    } catch (err) {
      return jsonResponse_({ error: String(err && err.message ? err.message : err) });
    }
  }

  // 글 피드 수집 (GitHub Actions 전용 — SECRET_TOKEN 검증)
  const reqToken = (e && e.parameter && e.parameter.token) ? String(e.parameter.token).trim() : '';
  if (cfg.secretToken && reqToken !== cfg.secretToken) {
    return jsonResponse_({ error: 'Unauthorized' });
  }

  try {
    const folder = resolveFolder_(cfg);
    const posts = collectPosts_(folder);
    return jsonResponse_({
      generatedAt: new Date().toISOString(),
      source: 'google-drive',
      posts: posts,
    });
  } catch (err) {
    return jsonResponse_({ error: String(err && err.message ? err.message : err) });
  }
}

function doPost(e) {
  const cfg = getConfig_();
  try {
    let payload = {};
    if (e && e.postData && e.postData.contents) {
      payload = JSON.parse(e.postData.contents);
    } else if (e && e.parameter) {
      payload = e.parameter;
    }
    return jsonResponse_(addComment_(cfg, payload));
  } catch (err) {
    return jsonResponse_({ ok: false, error: String(err && err.message ? err.message : err) });
  }
}

function getCommentsSheet_(cfg, folder) {
  const props = PropertiesService.getScriptProperties();
  let ss = null;
  if (cfg.commentsSheetId) {
    try {
      ss = SpreadsheetApp.openById(cfg.commentsSheetId);
    } catch (err) {
      ss = null;
    }
  }
  if (!ss) {
    ss = SpreadsheetApp.create('MinaryHub Thinks 피드백');
    props.setProperty('COMMENTS_SHEET_ID', ss.getId());
    // 가능하면 Publish 폴더의 상위 폴더(예: 06_개인프로젝트·집필)로 이동
    try {
      const refFolder = folder || resolveFolder_(cfg);
      const parents = refFolder.getParents();
      if (parents.hasNext()) {
        const parent = parents.next();
        DriveApp.getFileById(ss.getId()).moveTo(parent);
      }
    } catch (err) {}
  }
  let sheet = ss.getSheetByName('comments');
  if (!sheet) {
    sheet = ss.getSheets()[0];
    sheet.setName('comments');
  }
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(['createdAt', 'slug', 'title', 'name', 'type', 'message', 'status', 'page']);
    sheet.setFrozenRows(1);
  }
  return { ss: ss, sheet: sheet };
}

function listComments_(cfg, slug) {
  const targetSlug = String(slug || '').trim();
  const ref = getCommentsSheet_(cfg);
  const sheet = ref.sheet;
  const lastRow = sheet.getLastRow();
  if (lastRow <= 1) return [];
  const rows = sheet.getRange(2, 1, lastRow - 1, 7).getValues();
  const out = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const r = rows[i];
    const rowSlug = String(r[1] || '').trim();
    const status = String(r[6] || '').trim().toLowerCase();
    if (rowSlug !== targetSlug || status !== 'approved') continue;
    const created = r[0] instanceof Date ? r[0].toISOString() : String(r[0] || '');
    out.push({
      createdAt: created,
      name: String(r[3] || '').trim(),
      type: String(r[4] || 'thought').trim(),
      message: String(r[5] || '').trim(),
    });
    if (out.length >= 200) break;
  }
  return out;
}

function safeCell_(v) {
  const s = String(v == null ? '' : v);
  return /^[=+\-@\t\r]/.test(s) ? "'" + s : s;
}

function addComment_(cfg, p) {
  // 허니팟 스팸 봇 차단
  if (String(p.website || '').trim()) {
    return { ok: true, status: 'pending' };
  }
  const slug = String(p.slug || '').trim().slice(0, 120);
  const title = String(p.title || '').trim().slice(0, 200);
  const name = String(p.name || '').trim().slice(0, 40);
  const rawType = String(p.type || 'thought').trim().toLowerCase();
  const type = ['thought', 'question', 'suggestion'].indexOf(rawType) !== -1 ? rawType : 'thought';
  const message = String(p.message || '').trim();
  const page = String(p.page || '').trim().slice(0, 400);

  if (!slug || !message) throw new Error('Message is required');
  if (message.length > 2000) throw new Error('Message is too long');

  const status = AUTO_APPROVE_COMMENTS ? 'approved' : 'pending';
  const createdAt = new Date().toISOString();

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const ref = getCommentsSheet_(cfg);
    ref.sheet.appendRow([
      createdAt,
      safeCell_(slug),
      safeCell_(title),
      safeCell_(name),
      type,
      safeCell_(message),
      status,
      safeCell_(page),
    ]);
  } finally {
    lock.releaseLock();
  }

  return {
    ok: true,
    status: status,
    comment: { createdAt: createdAt, name: name, type: type, message: message },
  };
}

/**
 * 권한 승인 및 동작 확인용 테스트 함수 (Apps Script 편집기에서 직접 실행)
 */
function testRun() {
  const cfg = getConfig_();
  const folder = resolveFolder_(cfg);
  Logger.log('대상 폴더: ' + folder.getName() + ' (ID: ' + folder.getId() + ')');
  const cm = getCommentsSheet_(cfg, folder);
  Logger.log('피드백 시트: ' + cm.ss.getUrl() + ' (ID: ' + cm.ss.getId() + ')');
  const posts = collectPosts_(folder);
  Logger.log('수집된 글 수: ' + posts.length);
  posts.forEach(function (p) {
    Logger.log(
      '- ' + p.title +
      ' (' + p.format +
      ', font=' + (p.font || 'default') +
      ', images=' + (p.images ? p.images.length : 0) +
      ', coverImage=' + (p.coverImage ? 'yes' : 'no') +
      ', tags=' + (p.tags || []).join(',') + ')'
    );
  });
}

function jsonResponse_(obj) {
  return ContentService
    .createTextOutput(JSON.stringify(obj))
    .setMimeType(ContentService.MimeType.JSON);
}

function isDraftName_(name) {
  return /^([_. ]|\[draft\]|\[초안\]|draft:)/i.test(String(name || '').trim());
}

function collectPosts_(root) {
  const posts = [];

  scanFolder_(root, [], posts);

  if (INCLUDE_SUBFOLDERS) {
    const subs = root.getFolders();
    while (subs.hasNext()) {
      const sub = subs.next();
      if (sub.isTrashed() || isDraftName_(sub.getName())) continue;
      scanFolder_(sub, [sub.getName().trim()], posts);
    }
  }

  posts.sort(function (a, b) {
    return new Date(b.publishedAt).getTime() - new Date(a.publishedAt).getTime();
  });
  return posts;
}

function scanFolder_(folder, folderTags, posts) {
  const files = folder.getFiles();
  while (files.hasNext()) {
    const file = files.next();
    if (file.isTrashed()) continue;
    const name = file.getName();
    if (isDraftName_(name)) continue;

    const mime = file.getMimeType();
    const isDoc = mime === MimeType.GOOGLE_DOCS;
    const isMd = /\.(md|markdown)$/i.test(name) || mime === 'text/markdown' || mime === 'text/x-markdown';
    const isTxt = /\.txt$/i.test(name) || mime === MimeType.PLAIN_TEXT;

    if (!isDoc && !isMd && !isTxt) continue;

    try {
      const post = isDoc
        ? readGoogleDoc_(file, folderTags)
        : readTextFile_(file, isMd ? 'markdown' : 'text', folderTags);
      if (post) posts.push(post);
    } catch (err) {
      Logger.log('파일 읽기 실패 (' + name + '): ' + err);
    }
  }
}

function readTextFile_(file, format, folderTags) {
  const fileName = file.getName();
  const baseTitle = fileName.replace(/\.(md|markdown|txt)$/i, '').trim();
  const raw = file.getBlob().getDataAsString('UTF-8');
  return {
    id: file.getId(),
    fileName: fileName,
    title: baseTitle,
    folder: folderTags[0] || '',
    tags: folderTags.slice(),
    publishedAt: file.getDateCreated().toISOString(),
    updatedAt: file.getLastUpdated().toISOString(),
    format: format,
    raw: raw,
  };
}

function readGoogleDoc_(file, folderTags) {
  const doc = DocumentApp.openById(file.getId());
  const body = doc.getBody();
  const total = body.getNumChildren();

  // 선택적 frontmatter (맨 앞 '---' ... '---') 파싱 — 이미지가 있는 문단은 건너뛰지 않음
  const meta = {};
  let startIndex = 0;
  let firstNonEmpty = -1;
  for (let i = 0; i < total; i++) {
    const el = body.getChild(i);
    if (el.getType() === DocumentApp.ElementType.PARAGRAPH) {
      const p = el.asParagraph();
      if (hasImages_(p)) break;
      const txt = p.getText().trim();
      if (!txt) continue;
      firstNonEmpty = i;
      break;
    } else {
      break;
    }
  }

  if (firstNonEmpty !== -1 && body.getChild(firstNonEmpty).asParagraph().getText().trim() === '---') {
    let closeIdx = -1;
    const maxScan = Math.min(total, firstNonEmpty + 20);
    for (let i = firstNonEmpty + 1; i < maxScan; i++) {
      const el = body.getChild(i);
      if (el.getType() !== DocumentApp.ElementType.PARAGRAPH) break;
      const line = el.asParagraph().getText().trim();
      if (line === '---') {
        closeIdx = i;
        break;
      }
      const m = line.match(/^([a-zA-Z_-]+)\s*:\s*(.*)$/);
      if (m) {
        meta[m[1].toLowerCase()] = m[2].trim();
      }
    }
    if (closeIdx !== -1) {
      startIndex = closeIdx + 1;
    }
  }

  if (/^(true|yes|1)$/i.test(meta.draft || '')) {
    return null;
  }

  const images = [];
  const htmlParts = [];
  let listStack = []; // [{ tag: 'ul'|'ol', level: number }]
  let codeLines = [];
  const bodyAttrs = body.getAttributes() || {};
  const docDefaultFont = String(bodyAttrs[DocumentApp.Attribute.FONT_FAMILY] || '').trim();
  const fontCtx = { defaultFont: docDefaultFont, counts: {}, used: {} };
  if (docDefaultFont) fontCtx.used[docDefaultFont] = true;

  function flushCode() {
    if (!codeLines.length) return;
    htmlParts.push('<pre><code>' + escHtml_(codeLines.join('\n')) + '</code></pre>');
    codeLines = [];
  }

  function closeLists(targetLevel) {
    while (listStack.length > targetLevel) {
      const top = listStack.pop();
      htmlParts.push('</' + top.tag + '>');
    }
  }

  for (let i = startIndex; i < total; i++) {
    const el = body.getChild(i);
    const type = el.getType();

    if (type === DocumentApp.ElementType.LIST_ITEM) {
      flushCode();
      const item = el.asListItem();
      const level = item.getNestingLevel();
      const tag = isOrderedGlyph_(item.getGlyphType()) ? 'ol' : 'ul';

      while (listStack.length > level + 1) {
        htmlParts.push('</' + listStack.pop().tag + '>');
      }
      if (listStack.length === level + 1 && listStack[level].tag !== tag) {
        htmlParts.push('</' + listStack.pop().tag + '>');
      }
      while (listStack.length <= level) {
        listStack.push({ tag: tag, level: listStack.length });
        htmlParts.push('<' + tag + '>');
      }

      const itemFont = getElementFont_(item) || docDefaultFont;
      const content = renderContainer_(item, images, fontCtx, itemFont);
      if (content) htmlParts.push('<li>' + content + '</li>');
      continue;
    }

    closeLists(0);

    if (type === DocumentApp.ElementType.PARAGRAPH) {
      const p = el.asParagraph();
      const heading = p.getHeading();
      const rawText = p.getText();

      if (heading === DocumentApp.ParagraphHeading.NORMAL && isCodeParagraph_(p)) {
        codeLines.push(rawText);
        continue;
      }

      flushCode();

      const pFont = getElementFont_(p) || docDefaultFont;
      const inner = renderContainer_(p, images, fontCtx, pFont);
      if (!inner || !inner.trim()) continue;

      const hTag = headingToTag_(heading);
      if (hTag) {
        htmlParts.push('<' + hTag + '>' + inner + '</' + hTag + '>');
      } else if (p.getIndentStart && p.getIndentStart() >= 24 && rawText.trim()) {
        htmlParts.push('<blockquote><p>' + inner + '</p></blockquote>');
      } else {
        htmlParts.push('<p>' + inner + '</p>');
      }
    } else if (type === DocumentApp.ElementType.INLINE_IMAGE) {
      flushCode();
      const imgTag = renderImage_(el.asInlineImage(), images);
      if (imgTag) htmlParts.push('<p>' + imgTag + '</p>');
    } else if (type === DocumentApp.ElementType.HORIZONTAL_RULE) {
      flushCode();
      htmlParts.push('<hr>');
    } else if (type === DocumentApp.ElementType.TABLE) {
      flushCode();
      htmlParts.push(renderTable_(el.asTable(), images, fontCtx, docDefaultFont));
    }
  }

  flushCode();
  closeLists(0);

  // 가장 많이 쓰인 본문 폰트를 대표 폰트로 결정하고, 대표 폰트와 같은 중복 span 제거
  let primaryFont = docDefaultFont;
  let maxCount = 0;
  Object.keys(fontCtx.counts).forEach(function (f) {
    if (fontCtx.counts[f] > maxCount) {
      maxCount = fontCtx.counts[f];
      primaryFont = f;
    }
  });
  let finalHtml = htmlParts.join('\n');
  if (primaryFont) {
    const escapedPrimary = escAttr_(primaryFont).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    finalHtml = finalHtml.replace(new RegExp('<span data-font="' + escapedPrimary + '">([\\s\\S]*?)<\\/span>', 'g'), '$1');
  }
  const usedFonts = Object.keys(fontCtx.used);

  const coverImage = images.length ? null : extractFallbackCover_(doc, body, file);

  const metaTags = meta.tags
    ? meta.tags.split(/[,，]/).map(function (s) { return s.trim(); }).filter(Boolean)
    : [];
  const allTags = uniqueTags_(folderTags.concat(metaTags));

  const publishedAt = parseMetaDate_(meta.date) || file.getDateCreated().toISOString();
  const updatedAt = parseMetaDate_(meta.updated) || file.getLastUpdated().toISOString();

  return {
    id: file.getId(),
    fileName: file.getName(),
    title: meta.title || file.getName().trim(),
    folder: folderTags[0] || '',
    lang: meta.lang || meta.language || '',
    group: meta.group || meta.translation_of || meta.work || '',
    slug: meta.slug || '',
    summary: meta.summary || '',
    tags: allTags,
    font: meta.font || primaryFont || '',
    fonts: usedFonts,
    publishedAt: publishedAt,
    updatedAt: updatedAt,
    format: 'html',
    html: finalHtml,
    images: images,
    coverImage: coverImage,
  };
}

function getElementFont_(el) {
  try {
    const attrs = el.getAttributes();
    return attrs && attrs[DocumentApp.Attribute.FONT_FAMILY]
      ? String(attrs[DocumentApp.Attribute.FONT_FAMILY]).trim()
      : '';
  } catch (err) {
    return '';
  }
}

function hasImages_(p) {
  if (typeof p.getPositionedImages === 'function' && p.getPositionedImages().length > 0) return true;
  for (let i = 0; i < p.getNumChildren(); i++) {
    if (p.getChild(i).getType() === DocumentApp.ElementType.INLINE_IMAGE) return true;
  }
  return false;
}

function blobToCover_(blob) {
  if (!blob) return null;
  try {
    const bytes = blob.getBytes();
    if (!bytes || !bytes.length || bytes.length > MAX_IMAGE_BYTES) return null;
    return {
      mimeType: blob.getContentType() || 'image/png',
      data: Utilities.base64Encode(bytes),
    };
  } catch (err) {
    return null;
  }
}

function extractFallbackCover_(doc, body, file) {
  // 1) 본문 전체 InlineImage 직접 검색
  try {
    const bodyImgs = body.getImages();
    if (bodyImgs && bodyImgs.length) {
      const c = blobToCover_(bodyImgs[0].getBlob());
      if (c) return c;
    }
  } catch (err) {}

  // 2) 머리글(Header) 이미지 검색
  try {
    const header = doc.getHeader();
    if (header) {
      const hImgs = header.getImages();
      if (hImgs && hImgs.length) {
        const c = blobToCover_(hImgs[0].getBlob());
        if (c) return c;
      }
    }
  } catch (err) {}

  // 3) 다중 탭 문서(Document Tabs)의 첫 번째 이미지 검색
  try {
    if (typeof doc.getTabs === 'function') {
      const tabs = doc.getTabs();
      for (let i = 0; i < tabs.length; i++) {
        const dt = tabs[i].asDocumentTab();
        if (!dt) continue;
        const tb = dt.getBody();
        const tImgs = tb.getImages();
        if (tImgs && tImgs.length) {
          const c = blobToCover_(tImgs[0].getBlob());
          if (c) return c;
        }
        const ps = tb.getParagraphs();
        for (let k = 0; k < ps.length; k++) {
          const pos = ps[k].getPositionedImages();
          if (pos && pos.length) {
            const c = blobToCover_(pos[0].getBlob());
            if (c) return c;
          }
        }
      }
    }
  } catch (err) {}

  // 4) 최종 폴백: Google Drive 첫 페이지 썸네일
  try {
    const thumb = file.getThumbnail();
    if (thumb) {
      const c = blobToCover_(thumb);
      if (c) return c;
    }
  } catch (err) {}

  return null;
}

function renderContainer_(container, images, fontCtx, parentFont) {
  const out = [];
  if (typeof container.getPositionedImages === 'function') {
    const posImgs = container.getPositionedImages();
    for (let k = 0; k < posImgs.length; k++) {
      out.push(renderImage_(posImgs[k], images));
    }
  }
  const count = container.getNumChildren();
  for (let i = 0; i < count; i++) {
    const child = container.getChild(i);
    const type = child.getType();
    if (type === DocumentApp.ElementType.TEXT) {
      out.push(renderText_(child.asText(), fontCtx, parentFont));
    } else if (type === DocumentApp.ElementType.INLINE_IMAGE) {
      out.push(renderImage_(child.asInlineImage(), images));
    } else if (type === DocumentApp.ElementType.HORIZONTAL_RULE) {
      out.push('<hr>');
    }
  }
  return out.join('');
}

function renderText_(textEl, fontCtx, parentFont) {
  const full = textEl.getText();
  if (!full) return '';
  const indices = textEl.getTextAttributeIndices();
  const out = [];

  for (let i = 0; i < indices.length; i++) {
    const start = indices[i];
    const end = (i + 1 < indices.length) ? indices[i + 1] : full.length;
    const slice = full.substring(start, end);
    if (!slice) continue;

    let html = escHtml_(slice).replace(/\r?\n/g, '<br>');
    const runFont = String(textEl.getFontFamily(start) || '').trim();
    const effectiveFont = runFont || parentFont || (fontCtx ? fontCtx.defaultFont : '');
    const isMono = /mono|consolas|courier|menlo|monaco|fira code|source code/i.test(effectiveFont);
    if (fontCtx && effectiveFont && !isMono) {
      fontCtx.used[effectiveFont] = true;
      const len = slice.trim().length;
      if (len > 0) fontCtx.counts[effectiveFont] = (fontCtx.counts[effectiveFont] || 0) + len;
    }

    const bold = textEl.isBold(start);
    const italic = textEl.isItalic(start);
    const strike = textEl.isStrikethrough(start);
    const underline = textEl.isUnderline(start);
    const link = textEl.getLinkUrl(start);

    if (isMono) html = '<code>' + html + '</code>';
    if (bold) html = '<strong>' + html + '</strong>';
    if (italic) html = '<em>' + html + '</em>';
    if (strike) html = '<s>' + html + '</s>';
    if (underline && !link) html = '<u>' + html + '</u>';
    if (link && /^https?:\/\//i.test(link)) {
      html = '<a href="' + escAttr_(link) + '" target="_blank" rel="noopener">' + html + '</a>';
    }
    if (!isMono && effectiveFont) {
      html = '<span data-font="' + escAttr_(effectiveFont) + '">' + html + '</span>';
    }
    out.push(html);
  }
  return out.join('');
}

function renderImage_(imgEl, images) {
  try {
    const blob = imgEl.getBlob();
    const bytes = blob.getBytes();
    if (!bytes || bytes.length > MAX_IMAGE_BYTES) return '';
    const mime = blob.getContentType() || 'image/png';
    const altDesc = typeof imgEl.getAltDescription === 'function' ? imgEl.getAltDescription() : '';
    const altTitle = typeof imgEl.getAltTitle === 'function' ? imgEl.getAltTitle() : '';
    const alt = (altDesc || altTitle || '').trim();
    const id = 'img-' + images.length;
    images.push({
      id: id,
      mimeType: mime,
      data: Utilities.base64Encode(bytes),
      alt: alt,
    });
    return '<img data-img-id="' + id + '" alt="' + escAttr_(alt) + '" loading="lazy">';
  } catch (err) {
    return '';
  }
}

function renderTable_(table, images, fontCtx, defaultFont) {
  const rows = table.getNumRows();
  if (!rows) return '';
  const parts = ['<div class="tbl-wrap"><table>'];
  for (let r = 0; r < rows; r++) {
    const row = table.getRow(r);
    const cells = row.getNumCells();
    const isHead = r === 0 && rows > 1;
    if (r === 0) parts.push(isHead ? '<thead>' : '<tbody>');
    if (r === 1 && rows > 1) parts.push('<tbody>');
    parts.push('<tr>');
    for (let c = 0; c < cells; c++) {
      const cell = row.getCell(c);
      const cellParts = [];
      for (let k = 0; k < cell.getNumChildren(); k++) {
        const ch = cell.getChild(k);
        if (ch.getType() === DocumentApp.ElementType.PARAGRAPH) {
          const cp = ch.asParagraph();
          const s = renderContainer_(cp, images, fontCtx, getElementFont_(cp) || defaultFont);
          if (s) cellParts.push(s);
        }
      }
      const tag = isHead ? 'th' : 'td';
      parts.push('<' + tag + '>' + cellParts.join('<br>') + '</' + tag + '>');
    }
    parts.push('</tr>');
    if (isHead) parts.push('</thead>');
  }
  parts.push('</tbody></table></div>');
  return parts.join('');
}

function isCodeParagraph_(p) {
  if (p.getNumChildren() !== 1) return false;
  const ch = p.getChild(0);
  if (ch.getType() !== DocumentApp.ElementType.TEXT) return false;
  const t = ch.asText();
  const txt = t.getText();
  if (!txt || !txt.trim()) return false;
  const font = t.getFontFamily(0) || '';
  return /mono|consolas|courier|menlo|monaco|fira code|source code/i.test(font);
}

function headingToTag_(heading) {
  switch (heading) {
    case DocumentApp.ParagraphHeading.TITLE:
    case DocumentApp.ParagraphHeading.HEADING1:
    case DocumentApp.ParagraphHeading.HEADING2:
      return 'h2';
    case DocumentApp.ParagraphHeading.SUBTITLE:
    case DocumentApp.ParagraphHeading.HEADING3:
      return 'h3';
    case DocumentApp.ParagraphHeading.HEADING4:
    case DocumentApp.ParagraphHeading.HEADING5:
    case DocumentApp.ParagraphHeading.HEADING6:
      return 'h4';
    default:
      return '';
  }
}

function isOrderedGlyph_(glyph) {
  return glyph === DocumentApp.GlyphType.NUMBER ||
    glyph === DocumentApp.GlyphType.LATIN_UPPER ||
    glyph === DocumentApp.GlyphType.LATIN_LOWER ||
    glyph === DocumentApp.GlyphType.ROMAN_UPPER ||
    glyph === DocumentApp.GlyphType.ROMAN_LOWER;
}

function parseMetaDate_(str) {
  if (!str) return '';
  const d = new Date(str);
  return isNaN(d.getTime()) ? '' : d.toISOString();
}

function uniqueTags_(list) {
  const seen = {};
  const out = [];
  list.forEach(function (t) {
    const k = String(t || '').trim();
    if (!k) return;
    const low = k.toLowerCase();
    if (!seen[low]) {
      seen[low] = true;
      out.push(k);
    }
  });
  return out;
}

function escHtml_(s) {
  return String(s || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escAttr_(s) {
  return escHtml_(s).replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}
