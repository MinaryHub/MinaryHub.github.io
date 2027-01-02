// 검색엔진용 사전 렌더링: config.json + data/repos.json + data/thinks-full.json 을 읽어 정적 페이지를 만듭니다.
// (JS를 실행하지 않는 크롤러도 내용을 읽을 수 있게, 언어·앱·글마다 주소가 따로 있게)
//
//   /                   영어 첫 페이지(Apps)   /ko/                   한국어 첫 페이지(Apps)
//   /thinks/            영어 Thinks 탭         /ko/thinks/            한국어 Thinks 탭
//   /apps/<앱>/         영어 앱 소개 페이지    /ko/apps/<앱>/         한국어 앱 소개 페이지
//   /thinks/<글>/       영어 글 읽기 페이지    /ko/thinks/<글>/       한국어 글 읽기 페이지
//
// 페이지마다 제목·설명·canonical·hreflang·OG·구조화 데이터(JSON-LD)를 따로 넣고, sitemap.xml / robots.txt 를 만듭니다.
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';

const SITE_DIR = process.env.SITE_DIR || '_site';
const cfg = JSON.parse(await readFile('config.json', 'utf8').catch(() => '{}'));
const data = JSON.parse(await readFile('data/repos.json', 'utf8').catch(() => '{"repos":[]}'));
const changelogs = JSON.parse(await readFile('data/changelogs.json', 'utf8').catch(() => '{"apps":{}}')).apps || {};
const algosRaw = JSON.parse(await readFile('data/algos.json', 'utf8').catch(() => '{"apps":{}}'));
const algos = algosRaw.apps || {};
const thinksFull = JSON.parse(await readFile('data/thinks-full.json', 'utf8').catch(() => '{"posts":[]}'));
const indexSrc = await readFile(`${SITE_DIR}/index.html`, 'utf8');

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const ld = (o) => `<script type="application/ld+json">${JSON.stringify(o).replace(/</g, '\\u003c')}</script>`;
const siteUrl = (cfg.siteUrl || 'https://minary.studio').replace(/\/+$/, '') + '/';
const title = cfg.title || 'Minary Studio';
const sponsorUrl = cfg.sponsorUrl || 'https://github.com/sponsors/MinaryHub';
const SHOW_APP_GITHUB_LINK = false;
const repos = data.repos || [];
const posts = thinksFull.posts || [];
// 알고리즘 탭(tab === 'algorithms'), 웹 탭(설치 파일 없이 웹 링크만), 데스크톱/모바일 Apps 탭
const isAlgoApp = (r) => r.tab === 'algorithms';
const isWebApp = (r) => r.tab === 'algorithms' ? false : r.tab === 'web' ? true : r.tab === 'apps' ? false : !!r.web && !(r.release?.assets?.length);
const isDesktopApp = (r) => !isAlgoApp(r) && !isWebApp(r);
const dlRepos = repos.filter(isDesktopApp);
const webRepos = repos.filter(isWebApp);
const algoRepos = repos.filter(isAlgoApp);
function computeRecency(list, nowMs = Date.now()) {
  const DAY = 86400000, MAX_TAB = 6;
  const map = new Map();
  for (const pred of [isDesktopApp, isWebApp, isAlgoApp]) {
    const group = list.filter(pred);
    const newOnes = group
      .filter((r) => {
        if (!r.createdAt) return false;
        const age = (nowMs - new Date(r.createdAt).getTime()) / DAY;
        return age >= -1 && age <= 7;
      })
      .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
      .slice(0, MAX_TAB);
    for (const r of newOnes) map.set(r.name, 'new');
    const slots = MAX_TAB - newOnes.length;
    if (slots <= 0) continue;
    const rest = group
      .filter((r) => !map.has(r.name))
      .map((r) => {
        const tStr = r.release?.publishedAt || r.pushedAt;
        const ts = tStr ? new Date(tStr).getTime() : 0;
        return { r, ts, age: ts ? (nowMs - ts) / DAY : Infinity };
      })
      .filter((x) => x.age >= -1)
      .sort((a, b) => b.ts - a.ts);
    const within3d = rest.filter((x) => x.age <= 3);
    const picked = within3d.length >= 2
      ? within3d.slice(0, slots)
      : rest.filter((x) => x.age <= 7).slice(0, Math.min(3, slots));
    for (const x of picked) map.set(x.r.name, 'upd');
  }
  return map;
}
const recencyMap = computeRecency(repos, data.generatedAt ? new Date(data.generatedAt).getTime() : Date.now());
const regional = JSON.parse(await readFile('data-i18n/regional.json', 'utf8').catch(() => '{}'));
const LANGS = ['en', 'ko'];
const HUB_LANGS = ['en', 'ko', 'zh', 'ru', 'es', 'pt'];
const ALT_LANGS = ['en', 'ko', 'zh', 'ru', 'es', 'pt', 'vi', 'id'];
const HREFLANG = { en: 'en', ko: 'ko', zh: 'zh-Hans', ru: 'ru', es: 'es', pt: 'pt', vi: 'vi', id: 'id' };
const LOCALE = { en: 'en_US', ko: 'ko_KR', zh: 'zh_CN', ru: 'ru_RU', es: 'es_ES', pt: 'pt_BR', vi: 'vi_VN', id: 'id_ID' };
const INTL_LOCALE = { en: 'en-US', ko: 'ko-KR', zh: 'zh-CN', ru: 'ru-RU', es: 'es-ES', pt: 'pt-BR', vi: 'vi-VN', id: 'id-ID' };
const LANG_LABEL = { en: 'EN', ko: '한국어', zh: '中文', ru: 'RU', es: 'ES', pt: 'PT', vi: 'VI', id: 'ID' };
const LANG_FULL = { en: 'English', ko: '한국어', zh: '简体中文', ru: 'Русский', es: 'Español', pt: 'Português', vi: 'Tiếng Việt', id: 'Bahasa Indonesia' };
const FONTS_URL = 'https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@500;600;700&family=Noto+Sans+KR:wght@400;500;700&family=JetBrains+Mono:wght@400;600&display=swap';
const FONTS_LINK_HTML = `<link rel="preconnect" href="https://fonts.googleapis.com">
<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
<link rel="stylesheet" href="${FONTS_URL}" media="print" onload="this.media='all'">
<noscript><link rel="stylesheet" href="${FONTS_URL}"></noscript>`;

const hubHome = (lang) => (HUB_LANGS.includes(lang) ? home(lang) : '');
const hubWeb = (lang) => `${hubHome(lang)}web/`;
const hubAlgo = (lang) => `${hubHome(lang)}algorithms/`;
const hubCol = (lang) => `${hubHome(lang)}collections/`;
const UI_MSG = {
  en: {
    wipNote: 'These apps are still a work in progress. Your feedback and suggestions help make them better with every update.',
    wipBtn: 'Send feedback →',
    appWipNote: 'This app is still a work in progress. Your feedback and suggestions help make it better with every update.',
    sponsor: 'Sponsor', contact: 'Contact', share: '🔗 Share', viewAll: 'View all →', altChip: 'Free Alternatives →',
    details: 'Details', launch: 'Launch ↗', download: 'Download',
    quickCmp: 'Quick Comparison', colApp: 'App', colFeat: 'Highlights', colAction: 'Action',
    moreCols: 'More collections', moreAlts: 'More free alternatives',
    colHubTitle: 'Curated App Collections',
    colHubPageTitle: 'Curated Collections of Free Apps & 3D Simulators',
    colHubDesc: 'Browse Minary Studio apps grouped by topic: 3D science simulators, free engineering CAD/CAE/CFD tools, live 3D globes, developer & network tools, creative studios, and productivity utilities.',
    altHubTitle: 'Free Alternatives to Paid Software',
    altHubPageTitle: 'Free Alternatives to Paid Software',
    altHubDesc: 'Compare free alternatives to Hancom HWP, SketchUp/Fusion 360, ANSYS/SimScale, PuTTY/Termius, Advanced IP Scanner, and Flightradar24.',
    freeBadge: (n) => `📦 ${n} apps`,
    altFreeBadge: (n) => `📦 ${n} alternatives`,
    webBadge: (n) => `🌐 ${n} in browser`, dlBadge: (n) => `⬇ ${n} desktop/mobile`,
    exploreCol: (n) => `Explore ${n} free apps →`, compareAlt: (n) => `Compare ${n} free apps →`,
    browseCols: (n) => `Browse ${n} App Collections →`, browseAlts: (n) => `Browse ${n} Free Alternative Guides →`,
    cmpTitle: (t, vs) => `Side-by-Side Comparison: ${t} vs ${vs}`, criteria: 'Criteria',
    recNew: '✦ NEW', recUpd: 'UPDATED', theme: 'Theme: Auto day/night (click to switch)',
  },
  ko: {
    wipNote: '이곳의 앱들은 아직 부족한 점이 많습니다. 사용하시면서 느낀 불편이나 소중한 의견을 남겨 주시면 꾸준히 개선해 나가겠습니다.',
    wipBtn: '의견 남기기 →',
    appWipNote: '이 앱은 아직 부족한 점이 많습니다. 사용하시면서 느낀 불편이나 소중한 의견을 남겨 주시면 꾸준히 개선해 나가겠습니다.',
    sponsor: '후원하기', contact: '문의하기', share: '🔗 공유', viewAll: '전체 보기 →', altChip: '무료 대안 비교 →',
    details: '자세히 보기', launch: '실행 ↗', download: '다운로드',
    quickCmp: '한눈에 비교하기', colApp: '앱', colFeat: '핵심 특징', colAction: '바로가기',
    moreCols: '다른 주제별 모음', moreAlts: '다른 무료 대안 비교',
    colHubTitle: '주제별 무료 앱 모음',
    colHubPageTitle: '주제별 무료 앱·3D 시뮬레이터 모음',
    colHubDesc: '과학·우주 3D 시뮬레이터, 무료 CAD/CAE/CFD 공학 도구, 실시간 지구본, 개발자·네트워크 유틸리티, 창작·게임, Windows 생산성 도구까지 주제별로 묶어 탐색하세요.',
    altHubTitle: '무료 대안 비교 가이드',
    altHubPageTitle: '무료 대안 비교 — 유료 상용 툴 대신 쓰는 Minary Studio',
    altHubDesc: '한컴오피스 한글(HWP), SketchUp, ANSYS, PuTTY·Termius, Advanced IP Scanner, Flightradar24 대신 바로 쓰는 무료 대안을 비교하세요.',
    freeBadge: (n) => `📦 총 ${n}개 앱`,
    altFreeBadge: (n) => `📦 대안 앱 ${n}종`,
    webBadge: (n) => `🌐 브라우저 즉시 실행 ${n}종`, dlBadge: (n) => `⬇ 설치형 앱 ${n}종`,
    exploreCol: (n) => `무료 앱 ${n}종 보기 →`, compareAlt: (n) => `비교표 & 대안 앱 ${n}종 보기 →`,
    browseCols: (n) => `주제별 무료 앱 모음 ${n}종 보기 →`, browseAlts: (n) => `무료 대안 비교 가이드 ${n}종 보기 →`,
    cmpTitle: (t, vs) => `한눈에 비교: ${t} vs ${vs}`, criteria: '비교 항목',
    recNew: '✦ 신규', recUpd: '최근 업데이트', theme: '낮/밤 자동 테마 (클릭하여 전환)',
  },
  zh: {
    wipNote: '这些应用仍在持续完善中，欢迎留下您的意见和建议帮助我们不断改进。',
    wipBtn: '提交反馈 →',
    appWipNote: '此应用仍在持续完善中，欢迎留下您的意见和建议帮助我们不断改进。',
    sponsor: '赞助', contact: '联系我们', share: '🔗 分享', viewAll: '查看全部 →', altChip: '免费替代方案 →',
    details: '查看详情', launch: '立即启动 ↗', download: '下载',
    quickCmp: '快速对比', colApp: '应用', colFeat: '核心亮点', colAction: '操作',
    moreCols: '更多精选合集', moreAlts: '更多免费替代方案',
    colHubTitle: '精选免费应用合集',
    colHubPageTitle: '精选免费应用与 3D 模拟器合集',
    colHubDesc: '按主题浏览 Minary Studio 免费应用：3D 科学模拟器、CAD/CAE/CFD 工程工具、实时 3D 地球仪、开发者与网络工具、创意游戏与效率工具。',
    altHubTitle: '付费软件免费替代方案对比',
    altHubPageTitle: '付费软件免费替代方案 — Minary Studio',
    altHubDesc: '对比 Hancom HWP、SketchUp/Fusion 360、ANSYS/SimScale、PuTTY/Termius、Advanced IP Scanner 与 Flightradar24 的免费替代方案。',
    freeBadge: (n) => `📦 共 ${n} 款应用`,
    altFreeBadge: (n) => `📦 ${n} 款替代应用`,
    webBadge: (n) => `🌐 浏览器直接运行 ${n} 款`, dlBadge: (n) => `⬇ 桌面/移动应用 ${n} 款`,
    exploreCol: (n) => `浏览 ${n} 款免费应用 →`, compareAlt: (n) => `查看对比表与 ${n} 款替代应用 →`,
    browseCols: (n) => `浏览 ${n} 个精选合集 →`, browseAlts: (n) => `浏览 ${n} 份免费替代方案 →`,
    cmpTitle: (t, vs) => `对比一览：${t} vs ${vs}`, criteria: '对比项目',
    recNew: '✦ 新增', recUpd: '已更新', theme: '日/夜自动主题（点击切换）',
  },
  ru: {
    wipNote: 'Эти приложения постоянно дорабатываются. Ваши отзывы и идеи помогают делать их лучше.',
    wipBtn: 'Оставить отзыв →',
    appWipNote: 'Это приложение постоянно дорабатывается. Ваши отзывы и идеи помогают делать его лучше.',
    sponsor: 'Поддержать', contact: 'Связаться', share: '🔗 Поделиться', viewAll: 'Смотреть все →', altChip: 'Бесплатные аналоги →',
    details: 'Подробнее', launch: 'Открыть ↗', download: 'Скачать',
    quickCmp: 'Краткое сравнение', colApp: 'Приложение', colFeat: 'Особенности', colAction: 'Действие',
    moreCols: 'Другие подборки', moreAlts: 'Другие бесплатные аналоги',
    colHubTitle: 'Подборки бесплатных приложений',
    colHubPageTitle: 'Подборки бесплатных программ и 3D-симуляторов',
    colHubDesc: 'Подборки Minary Studio по темам: 3D-симуляторы науки, CAD/CAE/CFD инженерия, живые 3D-глобусы, инструменты разработчика и сети, творчество и утилиты.',
    altHubTitle: 'Бесплатные аналоги платных программ',
    altHubPageTitle: 'Бесплатные аналоги платного ПО — Minary Studio',
    altHubDesc: 'Сравните бесплатные альтернативы Hancom HWP, SketchUp/Fusion 360, ANSYS/SimScale, PuTTY/Termius, Advanced IP Scanner и Flightradar24.',
    freeBadge: (n) => `📦 ${n} прил.`,
    altFreeBadge: (n) => `📦 ${n} аналогов`,
    webBadge: (n) => `🌐 В браузере: ${n}`, dlBadge: (n) => `⬇ Программы: ${n}`,
    exploreCol: (n) => `Смотреть ${n} бесплатных прил. →`, compareAlt: (n) => `Сравнить ${n} бесплатных аналога →`,
    browseCols: (n) => `Смотреть ${n} подборок →`, browseAlts: (n) => `Смотреть ${n} сравнений аналогов →`,
    cmpTitle: (t, vs) => `Сравнение: ${t} vs ${vs}`, criteria: 'Критерий',
    recNew: '✦ НОВОЕ', recUpd: 'ОБНОВЛЕНО', theme: 'Автотема день/ночь (нажмите для смены)',
  },
  vi: {
    wipNote: 'Các ứng dụng này đang tiếp tục được hoàn thiện. Rất mong nhận được góp ý của bạn.',
    wipBtn: 'Gửi góp ý →', appWipNote: 'Ứng dụng này đang tiếp tục được hoàn thiện.',
    sponsor: 'Ủng hộ', contact: 'Liên hệ', share: '🔗 Chia sẻ', viewAll: 'Xem tất cả →', altChip: 'Thay thế miễn phí →',
    details: 'Chi tiết', launch: 'Mở ngay ↗', download: 'Tải xuống',
    quickCmp: 'So sánh nhanh', colApp: 'Ứng dụng', colFeat: 'Nổi bật', colAction: 'Thao tác',
    moreCols: 'Bộ sưu tập khác', moreAlts: 'So sánh thay thế miễn phí khác',
    colHubTitle: 'Bộ sưu tập ứng dụng miễn phí', colHubPageTitle: 'Bộ sưu tập ứng dụng miễn phí', colHubDesc: '',
    altHubTitle: 'Phần mềm thay thế miễn phí',
    altHubPageTitle: 'Phần mềm thay thế miễn phí — Minary Studio',
    altHubDesc: 'So sánh giải pháp thay thế miễn phí cho Hancom HWP, SketchUp/Fusion 360, ANSYS/SimScale, PuTTY/Termius, Advanced IP Scanner và Flightradar24.',
    freeBadge: (n) => `📦 ${n} ứng dụng`,
    altFreeBadge: (n) => `📦 ${n} lựa chọn`,
    webBadge: (n) => `🌐 Trình duyệt: ${n}`, dlBadge: (n) => `⬇ Máy tính/Di động: ${n}`,
    exploreCol: (n) => `Xem ${n} ứng dụng →`, compareAlt: (n) => `Xem bảng so sánh & ${n} ứng dụng →`,
    browseCols: (n) => `Xem ${n} bộ sưu tập →`, browseAlts: (n) => `Xem ${n} hướng dẫn thay thế →`,
    cmpTitle: (t, vs) => `So sánh: ${t} vs ${vs}`, criteria: 'Tiêu chí',
    recNew: '✦ MỚI', recUpd: 'CẬP NHẬT', theme: 'Giao diện tự động ngày/đêm (nhấn để đổi)',
  },
  id: {
    wipNote: 'Aplikasi ini terus dikembangkan. Masukan Anda sangat membantu perbaikan berikutnya.',
    wipBtn: 'Kirim masukan →', appWipNote: 'Aplikasi ini terus dikembangkan.',
    sponsor: 'Dukung', contact: 'Kontak', share: '🔗 Bagikan', viewAll: 'Lihat semua →', altChip: 'Alternatif Gratis →',
    details: 'Detail', launch: 'Buka ↗', download: 'Unduh',
    quickCmp: 'Perbandingan Cepat', colApp: 'Aplikasi', colFeat: 'Fitur Utama', colAction: 'Aksi',
    moreCols: 'Koleksi lainnya', moreAlts: 'Alternatif gratis lainnya',
    colHubTitle: 'Koleksi Aplikasi Gratis', colHubPageTitle: 'Koleksi Aplikasi Gratis', colHubDesc: '',
    altHubTitle: 'Alternatif Gratis Software Berbayar',
    altHubPageTitle: 'Alternatif Gratis Software Berbayar — Minary Studio',
    altHubDesc: 'Bandingkan alternatif gratis untuk Hancom HWP, SketchUp/Fusion 360, ANSYS/SimScale, PuTTY/Termius, Advanced IP Scanner, dan Flightradar24.',
    freeBadge: (n) => `📦 ${n} aplikasi`,
    altFreeBadge: (n) => `📦 ${n} alternatif`,
    webBadge: (n) => `🌐 Browser: ${n}`, dlBadge: (n) => `⬇ Desktop/Mobile: ${n}`,
    exploreCol: (n) => `Lihat ${n} aplikasi →`, compareAlt: (n) => `Bandingkan ${n} aplikasi gratis →`,
    browseCols: (n) => `Lihat ${n} koleksi →`, browseAlts: (n) => `Lihat ${n} panduan alternatif →`,
    cmpTitle: (t, vs) => `Perbandingan: ${t} vs ${vs}`, criteria: 'Kriteria',
    recNew: '✦ BARU', recUpd: 'DIPERBARUI', theme: 'Tema otomatis siang/malam (klik untuk ganti)',
  },
  es: {
    wipNote: 'Estas aplicaciones siguen en desarrollo continuo. Tus comentarios y sugerencias ayudan a mejorarlas con cada actualización.',
    wipBtn: 'Enviar comentarios →',
    appWipNote: 'Esta aplicación sigue en desarrollo continuo. Tus comentarios y sugerencias ayudan a mejorarla con cada actualización.',
    sponsor: 'Patrocinar', contact: 'Contacto', share: '🔗 Compartir', viewAll: 'Ver todo →', altChip: 'Alternativas gratis →',
    details: 'Detalles', launch: 'Abrir ↗', download: 'Descargar',
    quickCmp: 'Comparación rápida', colApp: 'App', colFeat: 'Destacado', colAction: 'Acción',
    moreCols: 'Más colecciones', moreAlts: 'Más alternativas gratuitas',
    colHubTitle: 'Colecciones de apps gratuitas',
    colHubPageTitle: 'Colecciones de software gratuito y simuladores 3D',
    colHubDesc: 'Explora aplicaciones gratuitas de Minary Studio por tema: simuladores científicos 3D, ingeniería CAD/CAE/CFD, globos 3D en vivo, herramientas de red y desarrollador, estudios creativos y utilidades.',
    altHubTitle: 'Alternativas gratuitas a software de pago',
    altHubPageTitle: 'Alternativas gratuitas a software de pago — Minary Studio',
    altHubDesc: 'Compara alternativas gratuitas para Hancom HWP, SketchUp/Fusion 360, ANSYS/SimScale, PuTTY/Termius, Advanced IP Scanner y Flightradar24.',
    freeBadge: (n) => `📦 ${n} apps`,
    altFreeBadge: (n) => `📦 ${n} alternativas`,
    webBadge: (n) => `🌐 ${n} en navegador`, dlBadge: (n) => `⬇ ${n} escritorio/móvil`,
    exploreCol: (n) => `Explorar ${n} apps gratis →`, compareAlt: (n) => `Comparar ${n} apps gratis →`,
    browseCols: (n) => `Ver ${n} colecciones de apps →`, browseAlts: (n) => `Ver ${n} guías de alternativas →`,
    cmpTitle: (t, vs) => `Comparativa: ${t} vs ${vs}`, criteria: 'Criterio',
    recNew: '✦ NUEVO', recUpd: 'ACTUALIZADO', theme: 'Tema automático día/noche (clic para cambiar)',
  },
  pt: {
    wipNote: 'Estes aplicativos estão em evolução contínua. Seu feedback e sugestões ajudam a melhorá-los a cada atualização.',
    wipBtn: 'Enviar feedback →',
    appWipNote: 'Este aplicativo está em evolução contínua. Seu feedback e sugestões ajudam a melhorá-lo a cada atualização.',
    sponsor: 'Apoiar', contact: 'Contato', share: '🔗 Compartilhar', viewAll: 'Ver tudo →', altChip: 'Alternativas grátis →',
    details: 'Detalhes', launch: 'Abrir ↗', download: 'Baixar',
    quickCmp: 'Comparação rápida', colApp: 'App', colFeat: 'Destaques', colAction: 'Ação',
    moreCols: 'Mais coleções', moreAlts: 'Mais alternativas gratuitas',
    colHubTitle: 'Coleções de aplicativos gratuitos',
    colHubPageTitle: 'Coleções de programas gratuitos e simuladores 3D',
    colHubDesc: 'Explore aplicativos gratuitos do Minary Studio por tema: simuladores científicos 3D, engenharia CAD/CAE/CFD, globos 3D ao vivo, ferramentas de rede e dev, estúdios criativos e utilitários.',
    altHubTitle: 'Alternativas gratuitas a softwares pagos',
    altHubPageTitle: 'Alternativas gratuitas a softwares pagos — Minary Studio',
    altHubDesc: 'Compare alternativas gratuitas para Hancom HWP, SketchUp/Fusion 360, ANSYS/SimScale, PuTTY/Termius, Advanced IP Scanner e Flightradar24.',
    freeBadge: (n) => `📦 ${n} apps`,
    altFreeBadge: (n) => `📦 ${n} alternativas`,
    webBadge: (n) => `🌐 ${n} no navegador`, dlBadge: (n) => `⬇ ${n} PC/mobile`,
    exploreCol: (n) => `Explorar ${n} apps grátis →`, compareAlt: (n) => `Comparar ${n} apps grátis →`,
    browseCols: (n) => `Ver ${n} coleções de apps →`, browseAlts: (n) => `Ver ${n} guias de alternativas →`,
    cmpTitle: (t, vs) => `Comparativo: ${t} vs ${vs}`, criteria: 'Critério',
    recNew: '✦ NOVO', recUpd: 'ATUALIZADO', theme: 'Tema automático dia/noite (clique para alternar)',
  },
};
const ui = (lang) => UI_MSG[lang] || UI_MSG.en;

const langSwHtml = (alt, lang, idAttr = '') => {
  const entries = Object.entries(alt || {});
  const curLbl = LANG_LABEL[lang] || String(lang || 'EN').toUpperCase();
  return `<nav class="lang-sw"${idAttr ? ` id="${idAttr}"` : ''} aria-label="Language"><details class="lang-dd"><summary class="lang-btn"><svg class="lang-ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M3 12h18M12 3a14.5 14.5 0 0 1 0 18 14.5 14.5 0 0 1 0-18"/></svg><span class="lang-cur">${esc(curLbl)}</span><svg class="lang-caret" viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="m3 4.5 3 3 3-3"/></svg></summary><div class="lang-menu">${entries.map(([l, href]) =>
    `<a href="${esc(href)}" data-lang="${esc(l)}" lang="${esc(HREFLANG[l] || l)}" hreflang="${esc(HREFLANG[l] || l)}"${l === lang ? ' aria-current="page"' : ''}><span>${esc(LANG_FULL[l] || LANG_LABEL[l] || l.toUpperCase())}</span><span class="lang-code">${esc(LANG_LABEL[l] || l.toUpperCase())}</span></a>`
  ).join('')}</div></details></nav>`;
};

// 언어별 값: descriptionEn / descriptionKo / regional.json (zh/ru/vi/id -> en 폴백)
const regAppOf = (r, lang) => (r && regional.apps?.[r.name]?.[lang]) || null;
const loc = (o, k, lang) => {
  if (!o) return '';
  if (lang === 'en' || lang === 'ko') return o[k + (lang === 'en' ? 'En' : 'Ko')] || o[k] || '';
  if (o.name && regional.apps?.[o.name]?.[lang]?.[k]) return regional.apps[o.name][lang][k];
  if (o.slug && regional.alternatives?.[o.slug]?.[lang]?.[k]) return regional.alternatives[o.slug][lang][k];
  if (o.slug && regional.collections?.[o.slug]?.[lang]?.[k]) return regional.collections[o.slug][lang][k];
  return o[k + 'En'] || o[k] || '';
};
const siteLoc = (k, lang) => regional.site?.[lang]?.[k] || loc(cfg, k, lang);
const nameOf = (r, lang) => regAppOf(r, lang)?.displayName || loc(r, 'displayName', lang) || r.name;
const slugOf = (name) => name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');
const abs = (u) => (!u ? '' : /^https?:/.test(u) ? u : siteUrl + u.replace(/^\.?\//, ''));
const home = (lang) => (lang === 'en' ? '' : `${lang}/`);
const appHasLang = (r, lang) => lang === 'en' || lang === 'ko' || Boolean(regAppOf(r, lang));
const appPath = (r, lang) => `${appHasLang(r, lang) ? home(lang) : ''}apps/${slugOf(r.name)}/`;
const thinksHome = (lang) => `${hubHome(lang)}thinks/`;
const webHome = (lang) => `${home(lang)}web/`;
const algoHome = (lang) => `${home(lang)}algorithms/`;
const postPathDisk = (p, lang) => `${home(lang)}thinks/${p.slug}/`;
const postPathUrl = (p, lang) => `${home(lang)}thinks/${encodeURIComponent(p.slug)}/`;
const collections = Array.isArray(cfg.collections) ? cfg.collections.filter((c) => c && c.slug && Array.isArray(c.apps)) : [];
const colHome = (lang) => `${home(lang)}collections/`;
const colPath = (c, lang) => `${home(lang)}collections/${c.slug}/`;
const alternatives = Array.isArray(cfg.alternatives) ? cfg.alternatives.filter((a) => a && a.slug && Array.isArray(a.apps)) : [];
const altHome = (lang) => `${home(lang)}alternatives/`;
const altPath = (a, lang) => `${home(lang)}alternatives/${a.slug}/`;
const repoByName = new Map(repos.map((r) => [r.name.toLowerCase(), r]));
const collectionsByApp = new Map();
for (const c of collections) {
  for (const n of c.apps) {
    const k = String(n).toLowerCase();
    if (!collectionsByApp.has(k)) collectionsByApp.set(k, []);
    collectionsByApp.get(k).push(c);
  }
}
const alternativesByApp = new Map();
for (const a of alternatives) {
  for (const n of a.apps) {
    const k = String(n).toLowerCase();
    if (!alternativesByApp.has(k)) alternativesByApp.set(k, []);
    alternativesByApp.get(k).push(a);
  }
}
const thumbFor = (r, lang) => {
  const s = slugOf(r.name);
  if (existsSync(`${SITE_DIR}/thumbs/${s}-${lang}.webp`)) return `thumbs/${s}-${lang}.webp`;
  if (existsSync(`${SITE_DIR}/thumbs/${s}.webp`)) return `thumbs/${s}.webp`;
  return '';
};
// Unify all web app launch URLs under https://minary.studio/webapps/<slug>/ while preserving upstream webOrigin
const webappPath = (r) => `webapps/${slugOf(r.name)}/`;
const webappFullUrl = (r) => `${siteUrl}${webappPath(r)}`;
for (const r of repos) {
  if (!r.web) continue;
  const pubUrl = webappFullUrl(r);
  if (!r.webOrigin && r.web !== pubUrl && typeof r.nativeDemoSubdir !== 'string') r.webOrigin = r.web;
  r.web = pubUrl;
}
// Emit slim catalog index JSON for index.html (strips build-time features/faq arrays, attaches local WebP thumbs & zh/ru/es/pt metadata)
const slimRepos = repos.map((r) => {
  const { featuresEn, featuresKo, faqEn, faqKo, ...rest } = r;
  const regExtra = {};
  for (const [lc, suf] of [['zh', 'Zh'], ['ru', 'Ru'], ['es', 'Es'], ['pt', 'Pt']]) {
    const reg = regAppOf(r, lc);
    if (!reg) continue;
    if (reg.displayName) regExtra['displayName' + suf] = reg.displayName;
    if (reg.subtitle) regExtra['subtitle' + suf] = reg.subtitle;
    if (reg.description) regExtra['description' + suf] = reg.description;
  }
  const s = slugOf(r.name);
  const sharedThumb = existsSync(`${SITE_DIR}/thumbs/${s}.webp`) ? `thumbs/${s}.webp` : '';
  if (sharedThumb) {
    return { ...rest, ...regExtra, thumb: sharedThumb };
  }
  const tEn = existsSync(`${SITE_DIR}/thumbs/${s}-en.webp`) ? `thumbs/${s}-en.webp` : '';
  const tKo = existsSync(`${SITE_DIR}/thumbs/${s}-ko.webp`) ? `thumbs/${s}-ko.webp` : '';
  if (tEn || tKo) {
    return { ...rest, ...regExtra, thumbByLang: { ...(tEn ? { en: tEn } : {}), ...(tKo ? { ko: tKo } : {}) } };
  }
  return { ...rest, ...regExtra };
});
await mkdir(`${SITE_DIR}/data`, { recursive: true });
await writeFile(
  `${SITE_DIR}/data/repos.json`,
  JSON.stringify({ ...data, repos }),
);
await writeFile(
  `${SITE_DIR}/data/repos-index.json`,
  JSON.stringify({ org: data.org, generatedAt: data.generatedAt, repos: slimRepos }),
);
await writeFile(
  `${SITE_DIR}/data/algos.json`,
  JSON.stringify({ org: algosRaw.org || data.org, generatedAt: algosRaw.generatedAt || data.generatedAt, apps: algos }),
);
// Compact regional metadata for client-side zh/ru header & collection strip
const clientRegional = {
  site: regional.site || {},
  collections: Object.fromEntries(Object.entries(regional.collections || {}).map(([slug, langs]) => [
    slug,
    Object.fromEntries(Object.entries(langs).map(([l, v]) => [l, v.title || ''])),
  ])),
};
await writeFile(`${SITE_DIR}/data/regional.json`, JSON.stringify(clientRegional));

const clip = (s, n = 158) => (s.length > n ? s.slice(0, n - 1).replace(/\s+\S*$/, '') + '…' : s);
const fmtDate = (d, lang) => (d ? new Date(d).toLocaleDateString(INTL_LOCALE[lang] || 'en-US', { year: 'numeric', month: 'short', day: 'numeric' }) : '');
const fmtSize = (b) => (!b ? '' : b >= 1 << 30 ? (b / (1 << 30)).toFixed(1) + ' GB' : b >= 1 << 20 ? (b / (1 << 20)).toFixed(1) + ' MB' : Math.max(1, Math.round(b / 1024)) + ' KB');

// 언어별 스크린샷 폴더(screenshots/en, /ko)가 있으면 그 언어 것을
const shotsFor = (r, lang) => r.screenshotsByLang?.[lang] || r.screenshots || [];
// 앱 소개 페이지의 '주요 기능' 목록: 그 언어 값, 없으면 다른 언어 값
const featuresFor = (r, lang) => (lang === 'en' ? r.featuresEn || r.featuresKo : r.featuresKo || r.featuresEn) || [];
const osOfAsset = (name) => {
  const n = name.toLowerCase();
  if (/\.apk$|android/.test(n)) return 'Android';
  if (/mac|darwin|osx|\.dmg$|\.pkg$/.test(n)) return 'macOS';   // before Windows: "darwin" contains "win"
  if (/win|\.exe$|\.msi$|\.msix|\.appx/.test(n)) return 'Windows';
  if (/linux|\.appimage$|\.deb$|\.rpm$|\.flatpak$|\.snap$/.test(n)) return 'Linux';
  return '';
};
const osList = (r) => {
  const s = [...new Set((r.release?.assets || []).map((a) => osOfAsset(a.name)).filter(Boolean))];
  if (r.web) s.push('Web');
  return s;
};

const T = {
  en: {
    headline: loc(cfg, 'headline', 'en') || 'Free desktop & web apps',
    projects: 'Projects', allApps: 'All apps', run: 'Run in browser', noInstall: 'No install',
    features: 'Features', shots: 'Screenshots', downloads: 'Downloads', noBuild: 'No public build yet.',
    latest: (tag, d) => `Latest release ${tag} · ${d}`, updated: (d) => `Updated ${d}`, more: 'More apps',
    platforms: 'Platforms', shotAlt: (n, i) => `${n} screenshot ${i}`, dl: (v) => `Download ${v}`,
    kind: (r) => (isAlgoApp(r) ? 'Algorithm library & interactive demo'
      : r.category === 'GameApplication' ? (r.web ? 'Free browser game' : 'Free game')
      : r.release?.assets?.length ? `Free download for ${osList(r).filter((o) => o !== 'Web').join(', ')}` : r.web ? 'Free web app' : 'Open-source app'),
    thinks: 'Thinks', web: 'Web', algorithms: 'Algorithms', allPosts: 'All posts', readMin: (m) => `${m} min read`,
    pages: (n) => `~${Number(n).toLocaleString('en-US')} page${n === 1 ? '' : 's'}`,
    postUpdated: (d) => `Updated ${d}`, prevPost: 'Previous', nextPost: 'Next', morePosts: 'More posts',
    backToThinks: '← Back to Thinks', toc: 'Contents',
    changelog: 'Release notes', latestBadge: 'Latest', olderReleases: (n) => `Show ${n} older release${n === 1 ? '' : 's'}`,
    faq: 'Frequently Asked Questions', collections: 'Collections', alternatives: 'Alternatives',
    liveDemo: 'Live Demo', openDemoTab: 'Open in new tab', fullscreen: 'Fullscreen', exitFullscreen: 'Exit fullscreen', reloadDemo: 'Reload',
    installCmdTitle: 'Quick Install', libDownloads: 'Library & Release Files', usageTitle: 'Usage & Code Examples',
    copyBtn: 'Copy', copiedBtn: '✓ Copied',
  },
  ko: {
    headline: loc(cfg, 'headline', 'ko') || '무료 데스크톱·웹 앱',
    projects: '프로젝트', allApps: '전체 앱', run: '웹에서 바로 실행', noInstall: '설치 없음',
    features: '주요 기능', shots: '스크린샷', downloads: '다운로드', noBuild: '아직 공개된 빌드가 없습니다.',
    latest: (tag, d) => `최신 릴리스 ${tag} · ${d}`, updated: (d) => `최근 업데이트 ${d}`, more: '관련 앱',
    platforms: '지원 환경', shotAlt: (n, i) => `${n} 스크린샷 ${i}`, dl: (v) => `${v} 다운로드`,
    kind: (r) => (isAlgoApp(r) ? '알고리즘 라이브러리 · 인터랙티브 데모'
      : r.category === 'GameApplication' ? (r.web ? '무료 웹 게임' : '무료 게임')
      : r.release?.assets?.length ? `${osList(r).filter((o) => o !== 'Web').join('·')} 무료 다운로드` : r.web ? '무료 웹 앱' : '오픈소스 앱'),
    thinks: 'Thinks', web: '웹', algorithms: '알고리즘', allPosts: '전체 글', readMin: (m) => `약 ${m}분`,
    pages: (n) => `약 ${Number(n).toLocaleString('ko-KR')}쪽`,
    postUpdated: (d) => `${d} 수정`, prevPost: '이전 글', nextPost: '다음 글', morePosts: '다른 글',
    backToThinks: '← Thinks 목록으로', toc: '목차',
    changelog: '버전 변경 내용', latestBadge: '최신', olderReleases: (n) => `이전 버전 ${n}개 더 보기`,
    faq: '자주 묻는 질문', collections: '주제별 모음', alternatives: '무료 대안',
    liveDemo: '라이브 데모', openDemoTab: '새 탭에서 열기', fullscreen: '전체 화면', exitFullscreen: '전체 화면 닫기', reloadDemo: '새로고침',
    installCmdTitle: '빠른 설치', libDownloads: '라이브러리 · 릴리스 파일', usageTitle: '사용법 · 코드 예제',
    copyBtn: '복사', copiedBtn: '✓ 복사됨',
  },
  zh: {
    headline: siteLoc('headline', 'zh') || '免费桌面应用与3D网页模拟器',
    projects: '项目', allApps: '全部应用', run: '浏览器直接运行', noInstall: '无需安装',
    features: '主要功能', shots: '截图预览', downloads: '下载', noBuild: '暂无公开构建。',
    latest: (tag, d) => `最新版本 ${tag} · ${d}`, updated: (d) => `更新于 ${d}`, more: '相关应用',
    platforms: '支持平台', shotAlt: (n, i) => `${n} 截图 ${i}`, dl: (v) => `下载 ${v}`,
    kind: (r) => (isAlgoApp(r) ? '算法库与交互演示'
      : r.category === 'GameApplication' ? (r.web ? '免费网页游戏' : '免费游戏')
      : r.release?.assets?.length ? `${osList(r).filter((o) => o !== 'Web').join(' / ')} 免费下载` : r.web ? '免费网页应用' : '开源应用'),
    thinks: 'Thinks', web: '网页应用', algorithms: '算法', allPosts: '全部文章', readMin: (m) => `约 ${m} 分钟`,
    pages: (n) => `约 ${Number(n).toLocaleString('zh-CN')} 页`,
    postUpdated: (d) => `${d} 更新`, prevPost: '上一篇', nextPost: '下一篇', morePosts: '更多文章',
    backToThinks: '← 返回 Thinks', toc: '目录',
    changelog: '更新日志', latestBadge: '最新', olderReleases: (n) => `展开其余 ${n} 个旧版本`,
    faq: '常见问题', collections: '精选合集', alternatives: '免费替代',
    liveDemo: '在线演示', openDemoTab: '新标签页打开', fullscreen: '全屏', exitFullscreen: '退出全屏', reloadDemo: '重新加载',
    installCmdTitle: '快速安装', libDownloads: '算法库与发行文件', usageTitle: '使用指南与代码示例',
    copyBtn: '复制', copiedBtn: '✓ 已复制',
  },
  ru: {
    headline: siteLoc('headline', 'ru') || 'Бесплатные программы и 3D веб-симуляторы',
    projects: 'Проекты', allApps: 'Все приложения', run: 'Открыть в браузере', noInstall: 'Без установки',
    features: 'Возможности', shots: 'Скриншоты', downloads: 'Скачать', noBuild: 'Публичных сборок пока нет.',
    latest: (tag, d) => `Последний релиз ${tag} · ${d}`, updated: (d) => `Обновлено ${d}`, more: 'Похожие приложения',
    platforms: 'Платформы', shotAlt: (n, i) => `${n} скриншот ${i}`, dl: (v) => `Скачать ${v}`,
    kind: (r) => (isAlgoApp(r) ? 'Библиотека алгоритмов и интерактивное демо'
      : r.category === 'GameApplication' ? (r.web ? 'Бесплатная веб-игра' : 'Бесплатная игра')
      : r.release?.assets?.length ? `Бесплатно для ${osList(r).filter((o) => o !== 'Web').join(', ')}` : r.web ? 'Бесплатное веб-приложение' : 'Open-source'),
    thinks: 'Thinks', web: 'Веб', algorithms: 'Алгоритмы', allPosts: 'Все статьи', readMin: (m) => `~${m} мин`,
    pages: (n) => `~${Number(n).toLocaleString('ru-RU')} стр.`,
    postUpdated: (d) => `Обновлено ${d}`, prevPost: 'Назад', nextPost: 'Далее', morePosts: 'Другие статьи',
    backToThinks: '← К Thinks', toc: 'Содержание',
    changelog: 'История версий', latestBadge: 'Последняя', olderReleases: (n) => `Показать старые релизы (${n})`,
    faq: 'Частые вопросы', collections: 'Подборки', alternatives: 'Аналоги',
    liveDemo: 'Интерактивное демо', openDemoTab: 'В новой вкладке', fullscreen: 'На весь экран', exitFullscreen: 'Выйти', reloadDemo: 'Обновить',
    installCmdTitle: 'Быстрая установка', libDownloads: 'Библиотека и файлы релиза', usageTitle: 'Использование и примеры кода',
    copyBtn: 'Копировать', copiedBtn: '✓ Скопировано',
  },
  vi: {
    headline: 'Ứng dụng miễn phí & mô phỏng 3D',
    projects: 'Dự án', allApps: 'Tất cả ứng dụng', run: 'Chạy trên trình duyệt', noInstall: 'Không cài đặt',
    features: 'Tính năng', shots: 'Ảnh chụp', downloads: 'Tải xuống', noBuild: 'Chưa có bản dựng công khai.',
    latest: (tag, d) => `Bản mới ${tag} · ${d}`, updated: (d) => `Cập nhật ${d}`, more: 'Ứng dụng khác',
    platforms: 'Nền tảng', shotAlt: (n, i) => `${n} ảnh ${i}`, dl: (v) => `Tải ${v}`,
    kind: (r) => (isAlgoApp(r) ? 'Thư viện thuật toán & bản demo'
      : r.category === 'GameApplication' ? 'Trò chơi miễn phí' : r.release?.assets?.length ? `Miễn phí cho ${osList(r).filter((o) => o !== 'Web').join(', ')}` : r.web ? 'Web app miễn phí' : 'Mã nguồn mở'),
    thinks: 'Thinks', web: 'Web', algorithms: 'Thuật toán', allPosts: 'Tất cả bài viết', readMin: (m) => `${m} phút đọc`,
    pages: (n) => `~${n} trang`, postUpdated: (d) => `Cập nhật ${d}`, prevPost: 'Trước', nextPost: 'Sau', morePosts: 'Bài viết khác',
    backToThinks: '← Về Thinks', toc: 'Mục lục', changelog: 'Ghi chú phát hành', latestBadge: 'Mới nhất', olderReleases: (n) => `Xem ${n} bản cũ`,
    faq: 'Câu hỏi thường gặp', collections: 'Bộ sưu tập', alternatives: 'Thay thế miễn phí',
    liveDemo: 'Demo trực tiếp', openDemoTab: 'Mở tab mới', fullscreen: 'Toàn màn hình', exitFullscreen: 'Thoát toàn màn hình', reloadDemo: 'Tải lại',
    installCmdTitle: 'Cài đặt nhanh', libDownloads: 'Thư viện & Tệp phát hành', usageTitle: 'Hướng dẫn & Mã mẫu',
    copyBtn: 'Sao chép', copiedBtn: '✓ Đã chép',
  },
  id: {
    headline: 'Aplikasi gratis & simulator 3D',
    projects: 'Proyek', allApps: 'Semua aplikasi', run: 'Buka di browser', noInstall: 'Tanpa instalasi',
    features: 'Fitur', shots: 'Tangkapan layar', downloads: 'Unduh', noBuild: 'Belum ada build publik.',
    latest: (tag, d) => `Rilis terbaru ${tag} · ${d}`, updated: (d) => `Diperbarui ${d}`, more: 'Aplikasi lainnya',
    platforms: 'Platform', shotAlt: (n, i) => `${n} tangkapan layar ${i}`, dl: (v) => `Unduh ${v}`,
    kind: (r) => (isAlgoApp(r) ? 'Pustaka algoritma & demo interaktif'
      : r.category === 'GameApplication' ? 'Game gratis' : r.release?.assets?.length ? `Gratis untuk ${osList(r).filter((o) => o !== 'Web').join(', ')}` : r.web ? 'Web app gratis' : 'Sumber terbuka'),
    thinks: 'Thinks', web: 'Web', algorithms: 'Algoritma', allPosts: 'Semua artikel', readMin: (m) => `${m} mnt baca`,
    pages: (n) => `~${n} hal`, postUpdated: (d) => `Diperbarui ${d}`, prevPost: 'Sebelumnya', nextPost: 'Berikutnya', morePosts: 'Artikel lain',
    backToThinks: '← Kembali ke Thinks', toc: 'Daftar isi', changelog: 'Catatan rilis', latestBadge: 'Terbaru', olderReleases: (n) => `Lihat ${n} versi lama`,
    faq: 'Pertanyaan Umum', collections: 'Koleksi', alternatives: 'Alternatif Gratis',
    liveDemo: 'Demo Langsung', openDemoTab: 'Buka tab baru', fullscreen: 'Layar penuh', exitFullscreen: 'Keluar layar penuh', reloadDemo: 'Muat ulang',
    installCmdTitle: 'Instalasi Cepat', libDownloads: 'Pustaka & Berkas Rilis', usageTitle: 'Panduan & Contoh Kode',
    copyBtn: 'Salin', copiedBtn: '✓ Disalin',
  },
  es: {
    headline: siteLoc('headline', 'es') || 'Software de escritorio gratuito y simuladores web 3D',
    projects: 'Proyectos', allApps: 'Todas las apps', run: 'Abrir en navegador', noInstall: 'Sin instalación',
    features: 'Características', shots: 'Capturas', downloads: 'Descargas', noBuild: 'Aún no hay compilación pública.',
    latest: (tag, d) => `Última versión ${tag} · ${d}`, updated: (d) => `Actualizado el ${d}`, more: 'Más apps',
    platforms: 'Plataformas', shotAlt: (n, i) => `${n} captura ${i}`, dl: (v) => `Descargar ${v}`,
    kind: (r) => (isAlgoApp(r) ? 'Librería de algoritmos y demo interactiva'
      : r.category === 'GameApplication' ? (r.web ? 'Juego web gratis' : 'Juego gratis')
      : r.release?.assets?.length ? `Descarga gratis para ${osList(r).filter((o) => o !== 'Web').join(', ')}` : r.web ? 'App web gratis' : 'App de código abierto'),
    thinks: 'Thinks', web: 'Web', algorithms: 'Algoritmos', allPosts: 'Todos los artículos', readMin: (m) => `${m} min de lectura`,
    pages: (n) => `~${Number(n).toLocaleString('es-ES')} pág.`,
    postUpdated: (d) => `Actualizado el ${d}`, prevPost: 'Anterior', nextPost: 'Siguiente', morePosts: 'Más artículos',
    backToThinks: '← Volver a Thinks', toc: 'Contenido',
    changelog: 'Notas de versión', latestBadge: 'Última', olderReleases: (n) => `Mostrar ${n} versión${n === 1 ? '' : 'es'} anterior${n === 1 ? '' : 'es'}`,
    faq: 'Preguntas frecuentes', collections: 'Colecciones', alternatives: 'Alternativas',
    liveDemo: 'Demo en vivo', openDemoTab: 'Abrir en nueva pestaña', fullscreen: 'Pantalla completa', exitFullscreen: 'Salir', reloadDemo: 'Recargar',
    installCmdTitle: 'Instalación rápida', libDownloads: 'Librería y archivos de versión', usageTitle: 'Uso y ejemplos de código',
    copyBtn: 'Copiar', copiedBtn: '✓ Copiado',
  },
  pt: {
    headline: siteLoc('headline', 'pt') || 'Programas gratuitos para PC e simuladores web 3D',
    projects: 'Projetos', allApps: 'Todos os apps', run: 'Abrir no navegador', noInstall: 'Sem instalação',
    features: 'Recursos', shots: 'Capturas de tela', downloads: 'Downloads', noBuild: 'Ainda sem compilação pública.',
    latest: (tag, d) => `Última versão ${tag} · ${d}`, updated: (d) => `Atualizado em ${d}`, more: 'Mais apps',
    platforms: 'Plataformas', shotAlt: (n, i) => `${n} captura ${i}`, dl: (v) => `Baixar ${v}`,
    kind: (r) => (isAlgoApp(r) ? 'Biblioteca de algoritmos e demo interativa'
      : r.category === 'GameApplication' ? (r.web ? 'Jogo web grátis' : 'Jogo grátis')
      : r.release?.assets?.length ? `Download grátis para ${osList(r).filter((o) => o !== 'Web').join(', ')}` : r.web ? 'App web grátis' : 'App open-source'),
    thinks: 'Thinks', web: 'Web', algorithms: 'Algoritmos', allPosts: 'Todos os artigos', readMin: (m) => `${m} min de leitura`,
    pages: (n) => `~${Number(n).toLocaleString('pt-BR')} pág.`,
    postUpdated: (d) => `Atualizado em ${d}`, prevPost: 'Anterior', nextPost: 'Próximo', morePosts: 'Mais artigos',
    backToThinks: '← Voltar ao Thinks', toc: 'Sumário',
    changelog: 'Notas da versão', latestBadge: 'Recente', olderReleases: (n) => `Mostrar ${n} versão${n === 1 ? '' : 'es'} anterior${n === 1 ? '' : 'es'}`,
    faq: 'Perguntas frequentes', collections: 'Coleções', alternatives: 'Alternativas',
    liveDemo: 'Demo ao vivo', openDemoTab: 'Abrir em nova aba', fullscreen: 'Tela cheia', exitFullscreen: 'Sair', reloadDemo: 'Recarregar',
    installCmdTitle: 'Instalação rápida', libDownloads: 'Biblioteca e arquivos de versão', usageTitle: 'Uso e exemplos de código',
    copyBtn: 'Copiar', copiedBtn: '✓ Copiado',
  },
};

// Google asks for an organization logo of at least 112 px: apple-touch-icon.png (180 px PNG) provides an opaque high-res icon alongside logo.webp (256 px)
const org = { '@type': 'Organization', '@id': siteUrl + '#org', name: title, alternateName: cfg.alternateNames || undefined, url: siteUrl, logo: siteUrl + 'apple-touch-icon.png', sameAs: ['https://github.com/MinaryHub'] };
// name / alternateName feed the "site name" Google shows above the result
const website = { '@type': 'WebSite', '@id': siteUrl + '#website', name: title, alternateName: cfg.alternateNames || undefined, url: siteUrl, inLanguage: ALT_LANGS.map((l) => HREFLANG[l] || l), publisher: { '@id': siteUrl + '#org' } };

const postLangOf = (p) => {
  if (HUB_LANGS.includes(p?.lang)) return p.lang;
  const sample = `${p?.title || ''} ${p?.excerpt || ''}`;
  if (/[\uAC00-\uD7A3]/.test(sample)) return 'ko';
  if (/[\u0400-\u04FF]/.test(sample)) return 'ru';
  if (/[\u4E00-\u9FFF]/.test(sample)) return 'zh';
  return 'en';
};
const postCanonicalPath = (p) => postPathUrl(p, postLangOf(p));

// 번역 그룹 매핑 (최신순 그룹 순서를 유지하면서 언어별 대표 번역본 선택)
const postBySlug = new Map(posts.map((p) => [p.slug, p]));
const postGroups = new Map();
for (const p of posts) {
  const gKey = p.group || p.slug;
  const pLang = postLangOf(p);
  let g = postGroups.get(gKey);
  if (!g) {
    g = { key: gKey, editionsByLang: {}, list: [] };
    postGroups.set(gKey, g);
  }
  if (!g.editionsByLang[pLang]) g.editionsByLang[pLang] = p;
  g.list.push(p);
}
const pickEditionForLang = (groupObj, targetLang) =>
  groupObj.editionsByLang[targetLang]
  || groupObj.editionsByLang.en
  || groupObj.editionsByLang.ko
  || groupObj.list[0];
const postsForLang = (targetLang) => [...postGroups.values()].map((g) => pickEditionForLang(g, targetLang));

const appLd = (r, lang) => {
  const subtitle = loc(r, 'subtitle', lang);
  const kw = [subtitle, ...(r.topics || [])].filter(Boolean).join(', ');
  const firstAsset = r.release?.assets?.[0];
  const latestNote = (changelogs[r.name] || [])[0];
  const releaseNotes = latestNote?.body
    ? clip(latestNote.body.replace(/[#*`>\[\]()_-]+/g, ' ').replace(/\s+/g, ' ').trim(), 280)
    : undefined;
  return {
    '@type': 'SoftwareApplication',
    '@id': siteUrl + appPath(r, 'en') + '#app',
    name: nameOf(r, lang),
    alternateName: LANGS.map((l) => nameOf(r, l)).find((n) => n !== nameOf(r, lang)),
    description: loc(r, 'description', lang) || undefined,
    keywords: kw || undefined,
    url: siteUrl + appPath(r, lang),
    sameAs: [r.url, r.web].filter((u) => u && u !== siteUrl + appPath(r, lang)),
    applicationCategory: r.category || 'UtilitiesApplication',
    operatingSystem: osList(r).join(', ') || undefined,
    softwareVersion: r.release?.tag || r.version || undefined,
    releaseNotes,
    fileSize: firstAsset?.size ? fmtSize(firstAsset.size) : undefined,
    datePublished: r.release?.publishedAt || undefined,
    dateModified: r.release?.publishedAt || r.pushedAt || undefined,
    downloadUrl: r.release?.url || undefined,
    installUrl: r.web || undefined,
    image: abs(r.icon) || undefined,
    featureList: featuresFor(r, lang).length ? featuresFor(r, lang) : undefined,
    screenshot: shotsFor(r, lang).slice(0, 5).map(abs),
    author: { '@id': siteUrl + '#org' },
    publisher: { '@id': siteUrl + '#org' },
    inLanguage: lang,
    isAccessibleForFree: true,
    mainEntityOfPage: siteUrl + appPath(r, lang),
    offers: { '@type': 'Offer', price: '0', priceCurrency: 'USD', availability: 'https://schema.org/InStock' },
  };
};

// 공통 <head>: 제목·설명·canonical·hreflang·RSS·OG·트위터
function headTags({
  lang, path, canonicalPath = path, pageTitle, desc, image, type = 'website', alt,
  robots = 'index, follow, max-image-preview:large', includeHreflang = true, keywords = '', extraMeta = [],
}) {
  const url = siteUrl + path;
  const canonicalUrl = siteUrl + canonicalPath;
  const v = cfg.verification || {};
  const xDefaultHref = alt ? (alt.en !== undefined ? alt.en : Object.values(alt)[0]) : undefined;
  return [
    `<title>${esc(pageTitle)}</title>`,
    `<meta name="description" content="${esc(desc)}">`,
    keywords && `<meta name="keywords" content="${esc(keywords)}">`,
    `<meta name="robots" content="${esc(robots)}">`,
    `<link rel="canonical" href="${esc(canonicalUrl)}">`,
    ...(includeHreflang && alt ? [
      ...Object.entries(alt).map(([l, href]) => `<link rel="alternate" hreflang="${HREFLANG[l] || l}" href="${esc(siteUrl + href)}">`),
      xDefaultHref !== undefined && `<link rel="alternate" hreflang="x-default" href="${esc(siteUrl + xDefaultHref)}">`,
    ] : []),
    `<link rel="alternate" type="application/rss+xml" title="${esc(title)} RSS" href="${esc(siteUrl)}rss.xml">`,
    ...(lang === 'en' ? [`<link rel="alternate" type="application/rss+xml" title="${esc(title)} RSS (EN)" href="${esc(siteUrl)}rss-en.xml">`] : []),
    ...(lang === 'ko' ? [`<link rel="alternate" type="application/rss+xml" title="${esc(title)} RSS (KO)" href="${esc(siteUrl)}ko/rss.xml">`] : []),
    ...(lang === 'zh' ? [`<link rel="alternate" type="application/rss+xml" title="${esc(title)} RSS (ZH)" href="${esc(siteUrl)}zh/rss.xml">`] : []),
    ...(lang === 'ru' ? [`<link rel="alternate" type="application/rss+xml" title="${esc(title)} RSS (RU)" href="${esc(siteUrl)}ru/rss.xml">`] : []),
    ...(lang === 'es' ? [`<link rel="alternate" type="application/rss+xml" title="${esc(title)} RSS (ES)" href="${esc(siteUrl)}es/rss.xml">`] : []),
    ...(lang === 'pt' ? [`<link rel="alternate" type="application/rss+xml" title="${esc(title)} RSS (PT)" href="${esc(siteUrl)}pt/rss.xml">`] : []),
    `<link rel="sitemap" type="application/xml" href="${esc(siteUrl)}sitemap.xml">`,
    `<meta property="og:type" content="${type}">`,
    `<meta property="og:site_name" content="${esc(title)}">`,
    `<meta property="og:title" content="${esc(pageTitle)}">`,
    `<meta property="og:description" content="${esc(desc)}">`,
    `<meta property="og:url" content="${esc(canonicalUrl)}">`,
    `<meta property="og:image" content="${esc(image)}">`,
    (image === ogImage || /\/og\/[^/]+\.png(\?|$)/i.test(image)) && `<meta property="og:image:type" content="image/png">`,
    (image === ogImage || /\/og\/[^/]+\.png(\?|$)/i.test(image)) && `<meta property="og:image:width" content="1200">`,
    (image === ogImage || /\/og\/[^/]+\.png(\?|$)/i.test(image)) && `<meta property="og:image:height" content="630">`,
    `<meta property="og:image:alt" content="${esc(pageTitle)}">`,
    `<meta property="og:locale" content="${LOCALE[lang]}">`,
    ...(includeHreflang && alt ? Object.keys(alt).filter((l) => l !== lang && LOCALE[l]).map((l) => `<meta property="og:locale:alternate" content="${LOCALE[l]}">`) : []),
    ...extraMeta,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${esc(pageTitle)}">`,
    `<meta name="twitter:description" content="${esc(desc)}">`,
    `<meta name="twitter:image" content="${esc(image)}">`,
    `<meta name="twitter:image:alt" content="${esc(pageTitle)}">`,
    `<meta name="theme-color" content="#f7f7f5" media="(prefers-color-scheme: light)">`,
    `<meta name="theme-color" content="#111113" media="(prefers-color-scheme: dark)">`,
    ...(Array.isArray(v.google) ? v.google : [v.google]).filter(Boolean).map((c) => `<meta name="google-site-verification" content="${esc(c)}">`),
    ...(Array.isArray(v.naver) ? v.naver : [v.naver]).filter(Boolean).map((c) => `<meta name="naver-site-verification" content="${esc(c)}">`),
    ...(Array.isArray(v.bing) ? v.bing : [v.bing]).filter(Boolean).map((c) => `<meta name="msvalidate.01" content="${esc(c)}">`),
    ...(Array.isArray(v.yandex) ? v.yandex : [v.yandex]).filter(Boolean).map((c) => `<meta name="yandex-verification" content="${esc(c)}">`),
    ...(Array.isArray(v.baidu) ? v.baidu : [v.baidu]).filter(Boolean).map((c) => `<meta name="baidu-site-verification" content="${esc(c)}">`),
  ].filter(Boolean).join('\n');
}
// 하위 폴더 페이지가 사이트 루트 기준 상대 경로(logo.webp, screenshots/…)를 그대로 쓰도록
const baseFor = (path) => (path ? '../'.repeat(path.split('/').filter(Boolean).length) : '');

const pages = [];   // sitemap: { alt: {en, ko}, singleLang?, lastmod, priority, images }
const ogImage = siteUrl + (cfg.ogImage || 'og.png');
const generated = (data.generatedAt || new Date().toISOString()).slice(0, 10);
const thinksGenerated = (thinksFull.generatedAt || data.generatedAt || new Date().toISOString()).slice(0, 10);
const maxDate = (dates, fallback) => {
  const valid = dates.filter(Boolean).map((d) => String(d).slice(0, 10)).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d)).sort();
  return valid.length ? valid[valid.length - 1] : fallback;
};
const appsLastmod = maxDate(dlRepos.map((r) => r.release?.publishedAt || r.pushedAt), generated);
const webLastmod = maxDate(webRepos.map((r) => r.release?.publishedAt || r.pushedAt), generated);
const algoLastmod = maxDate(algoRepos.map((r) => r.release?.publishedAt || r.pushedAt), generated);
const thinksLastmod = maxDate(posts.map((p) => p.updatedAt || p.publishedAt), thinksGenerated);
const siteKeywords = Array.isArray(cfg.keywords) ? cfg.keywords.join(', ') : '';
const commentsApi = (process.env.THINKS_COMMENTS_URL || cfg.thinks?.commentsApi || '').trim();
// 배포마다 바뀌는 버전 — 브라우저가 예전 contact.js를 캐시에서 쓰지 않게
const ver = Date.now().toString(36);

const tabPathFor = (lang, tab) => (tab === 'thinks' ? thinksHome(lang) : tab === 'algorithms' ? algoHome(lang) : tab === 'web' ? webHome(lang) : home(lang)) || './';
// 크롤러(JS 미실행)도 현재 언어·탭에 맞는 정확한 내부 링크를 따라가도록 정적 네비게이션 주소 보정
function syncHubChrome(html, lang, tab) {
  const m = ui(lang);
  const colStripHtml = (collections.length || alternatives.length)
    ? `<nav class="col-strip" id="colStrip" aria-label="${esc(T[lang].collections)}"${tab === 'thinks' ? ' hidden' : ''}><span class="col-strip-lbl">${esc(T[lang].collections)}</span>${collections.map((c) => `<a class="col-chip" href="${esc(colPath(c, lang))}" data-col="${esc(c.slug)}">${esc(loc(c, 'title', lang))}</a>`).join('')}${collections.length ? `<a class="col-chip all" href="${esc(colHome(lang))}" data-col-all>${esc(m.viewAll)}</a>` : ''}${alternatives.length ? `<a class="col-chip alt" href="${esc(altHome(lang))}">⚖️ ${esc(m.altChip)}</a>` : ''}</nav>`
    : '';
  const swLangs = HUB_LANGS;
  const swAlt = Object.fromEntries(swLangs.map((l) => [l, tabPathFor(l, tab)]));
  return html
    .replace('href="./" role="tab" id="tabApps"', `href="${esc(home(lang) || './')}" role="tab" id="tabApps"`)
    .replace('href="web/" role="tab" id="tabWeb"', `href="${esc(webHome(lang))}" role="tab" id="tabWeb"`)
    .replace('href="algorithms/" role="tab" id="tabAlgorithms"', `href="${esc(algoHome(lang))}" role="tab" id="tabAlgorithms"`)
    .replace('href="thinks/" role="tab" id="tabThinks"', `href="${esc(thinksHome(lang))}" role="tab" id="tabThinks"`)
    .replace('<span id="tabWebLbl">Web</span>', `<span id="tabWebLbl">${esc(T[lang].web)}</span>`)
    .replace('<span id="tabAlgorithmsLbl">Algorithms</span>', `<span id="tabAlgorithmsLbl">${esc(T[lang].algorithms)}</span>`)
    .replace(
      /<nav class="col-strip" id="colStrip"[\s\S]*?<\/nav>/,
      colStripHtml
    )
    .replace(
      /<p class="wip-note" id="wipNote">[\s\S]*?<\/p>/,
      `<p class="wip-note" id="wipNote"${tab === 'thinks' ? ' hidden' : ''}><span id="wipText">${esc(m.wipNote)}</span> <button type="button" class="wip-btn" id="wipBtn" data-contact data-contact-custom>${esc(m.wipBtn)}</button></p>`
    )
    .replace(
      /<nav class="lang-sw" id="langSw" aria-label="Language">[\s\S]*?<\/nav>/,
      langSwHtml(swAlt, lang, 'langSw')
    )
    .replace('aria-label="Toggle color theme" title="Toggle theme"', `aria-label="${esc(m.theme)}" title="${esc(m.theme)}"`);
}

const appsStaticList = (lang, items = dlRepos, heading = '', loadingId = 'loading') => {
  if (!items.length) return '';
  const list = items.map((r) => {
    const sub = loc(r, 'subtitle', lang);
    const d = loc(r, 'description', lang);
    const tail = [sub, d].filter(Boolean).join(': ');
    return `<li><a href="${esc(appPath(r, lang))}"><strong>${esc(nameOf(r, lang))}</strong></a>${tail ? ` — ${esc(tail)}` : ''}</li>`;
  }).join('');
  const h2 = heading || (lang === 'ko' ? `${title} 무료 데스크톱 프로그램 · 프로젝트` : `${title} Free Desktop Software & Projects`);
  return `<div class="state" id="${loadingId}"><h2 style="font-size:16px;margin:0 0 8px">${esc(h2)}</h2><ul style="text-align:left;margin:0;padding-left:20px">${list}</ul></div>`;
};

const hubThinksHeading = {
  en: `${title} Thinks — Essays, Technical Notes & Books`,
  ko: `${title} Thinks — 기술 에세이 · 단행본 아카이브`,
  zh: `${title} Thinks — 技术随笔与在线书籍档案`,
  ru: `${title} Thinks — Эссе, технические заметки и книги`,
  es: `${title} Thinks — Ensayos, notas técnicas y libros`,
  pt: `${title} Thinks — Ensaios, notas técnicas e livros`,
};
const thinksStaticList = (lang) => {
  const langPosts = postsForLang(lang);
  if (!langPosts.length) return '';
  const list = langPosts.map((p) => {
    const href = postLangOf(p) === lang ? postPathUrl(p, lang) : postCanonicalPath(p);
    return `<li><a href="${esc(href)}"><strong>${esc(p.title)}</strong></a>${p.excerpt ? ` — ${esc(p.excerpt)}` : ''}</li>`;
  }).join('');
  const h2 = hubThinksHeading[lang] || hubThinksHeading.en;
  return `<div class="state" id="thinksLoading"><h2 style="font-size:16px;margin:0 0 8px">${esc(h2)}</h2><ul style="text-align:left;margin:0;padding-left:20px">${list}</ul></div>`;
};

// ── 첫 페이지 (en /, ko /ko/, zh /zh/, ru /ru/) — Apps 탭 기본 ──
const hubAppsAlt = Object.fromEntries(HUB_LANGS.map((l) => [l, home(l)]));
const hubAppsHeading = {
  en: `Free Desktop Software, CAD/CAE & Engineering Tools — ${title}`,
  ko: `무료 데스크톱 프로그램 · CAD/CAE · 유틸리티 다운로드 — ${title}`,
  zh: `免费桌面软件、CAD/CAE/CFD 工程工具下载 — ${title}`,
  ru: `Бесплатные программы, CAD/CAE/CFD и утилиты — ${title}`,
  es: `Software gratuito para PC, CAD/CAE/CFD y utilidades — ${title}`,
  pt: `Programas gratuitos para PC, CAD/CAE/CFD e utilitários — ${title}`,
};
for (const lang of HUB_LANGS) {
  const t = T[lang], path = home(lang);
  const tagline = siteLoc('tagline', lang);
  const pageTitle = `${title} · ${t.headline}`;
  const desc = clip(tagline || `${title} — ${t.headline}`);
  const graph = [org, website, {
    '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: desc, inLanguage: HREFLANG[lang] || lang,
    isPartOf: { '@id': siteUrl + '#website' },
    mainEntity: { '@type': 'ItemList', itemListElement: dlRepos.map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: siteUrl + appPath(r, lang), name: nameOf(r, lang) })) },
  }];
  let html = indexSrc
    .replace(/<html lang="[^"]*"/, `<html lang="${HREFLANG[lang] || lang}" data-lang="${lang}" data-tab="apps" data-prerendered="1"`)
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">${baseFor(path) ? `\n<base href="${baseFor(path)}">` : ''}`)
    .replace(/<title>[\s\S]*?<\/title>\s*(<meta name="description"[^>]*>)?/,
      headTags({ lang, path, pageTitle, desc, image: ogImage, alt: hubAppsAlt, keywords: siteKeywords }) + '\n' + ld({ '@context': 'https://schema.org', '@graph': graph }))
    .replace('<script src="contact.js" defer>', `<script src="contact.js?v=${ver}" defer>`)
    .replace(/(<h1 id="title">)[\s\S]*?(<\/h1>)/, `$1${esc(title)}$2`)
    .replace(/(<p class="tagline" id="tagline">)[\s\S]*?(<\/p>)/, `$1${esc(tagline)}$2`);
  html = syncHubChrome(html, lang, 'apps');
  if (dlRepos.length) html = html.replace(/<div class="state" id="loading">[^<]*<\/div>/, appsStaticList(lang, dlRepos, hubAppsHeading[lang] || hubAppsHeading.en, 'loading'));
  await mkdir(`${SITE_DIR}/${path}`, { recursive: true });
  await writeFile(`${SITE_DIR}/${path}index.html`, html);
}
pages.push({ alt: hubAppsAlt, lastmod: appsLastmod, priority: '1.0' });

// ── Thinks 탭 첫 페이지 (en /thinks/, ko /ko/thinks/, zh /zh/thinks/, ru /ru/thinks/, es /es/thinks/, pt /pt/thinks/) ──
const hubThinksAlt = Object.fromEntries(HUB_LANGS.map((l) => [l, thinksHome(l)]));
const hubThinksTitle = {
  en: `Thinks — Essays, Technical Notes & Books | ${title}`,
  ko: `Thinks — 기술 에세이·생각·단행본 아카이브 | ${title}`,
  zh: `Thinks — 技术随笔、思考与在线书籍 | ${title}`,
  ru: `Thinks — Эссе, технические заметки и книги | ${title}`,
  es: `Thinks — Ensayos, notas técnicas y libros | ${title}`,
  pt: `Thinks — Ensaios, notas técnicas e livros | ${title}`,
};
const hubThinksKeywords = {
  en: `${title}, MinaryHub, Thinks, essays, AI, books, software engineering, archive`,
  ko: `${title}, MinaryHub, Thinks, 기술 에세이, AI, 단행본, 소프트웨어 개발, 아카이브`,
  zh: `${title}, MinaryHub, Thinks, 技术随笔, AI, 人工智能, 在线书籍, 软件工程`,
  ru: `${title}, MinaryHub, Thinks, эссе, ИИ, книги, разработка ПО, архив`,
  es: `${title}, MinaryHub, Thinks, ensayos, IA, libros, ingeniería de software, archivo`,
  pt: `${title}, MinaryHub, Thinks, ensaios, IA, livros, engenharia de software, arquivo`,
};
for (const lang of HUB_LANGS) {
  const path = thinksHome(lang);
  const tagline = (lang === 'en' || lang === 'ko' ? loc(cfg.thinks, 'tagline', lang) : '') || siteLoc('tagline', lang);
  const pageTitle = hubThinksTitle[lang] || hubThinksTitle.en;
  const desc = clip({
    en: `${tagline ? tagline + ' — ' : ''}Read essays, technical notes, and long-form books on AI and software directly in the browser on ${title} Thinks.`,
    ko: `${tagline ? tagline + ' — ' : ''}AI·소프트웨어·개발에 대한 에세이와 단행본을 웹에서 바로 읽을 수 있는 ${title} Thinks 아카이브입니다.`,
    zh: `${tagline ? tagline + ' — ' : ''}在 ${title} Thinks 浏览器中直接阅读关于人工智能、软件工程与思想的深度随笔与长篇书籍。`,
    ru: `${tagline ? tagline + ' — ' : ''}Читайте эссе, технические заметки и книги об ИИ и разработке ПО прямо в браузере в архиве ${title} Thinks.`,
    es: `${tagline ? tagline + ' — ' : ''}Lee ensayos, notas técnicas y libros sobre IA y software directamente en el navegador en ${title} Thinks.`,
    pt: `${tagline ? tagline + ' — ' : ''}Leia ensaios, notas técnicas e livros sobre IA e software diretamente no navegador no ${title} Thinks.`,
  }[lang] || '');
  const thinksKeywords = hubThinksKeywords[lang] || hubThinksKeywords.en;
  const langPosts = postsForLang(lang);
  const graph = [org, website, {
    '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: desc, inLanguage: HREFLANG[lang] || lang,
    isPartOf: { '@id': siteUrl + '#website' },
    mainEntity: { '@type': 'ItemList', itemListElement: langPosts.map((p, i) => ({ '@type': 'ListItem', position: i + 1, url: siteUrl + (postLangOf(p) === lang ? postPathUrl(p, lang) : postCanonicalPath(p)), name: p.title })) },
  }];
  let html = indexSrc
    .replace(/<html lang="[^"]*"/, `<html lang="${HREFLANG[lang] || lang}" data-lang="${lang}" data-tab="thinks" data-prerendered="1"`)
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<base href="${baseFor(path)}">`)
    .replace(/<title>[\s\S]*?<\/title>\s*(<meta name="description"[^>]*>)?/,
      headTags({ lang, path, pageTitle, desc, image: ogImage, alt: hubThinksAlt, keywords: thinksKeywords }) + '\n' + ld({ '@context': 'https://schema.org', '@graph': graph }))
    .replace('<script src="contact.js" defer>', `<script src="contact.js?v=${ver}" defer>`)
    .replace(/(<h1 id="title">)[\s\S]*?(<\/h1>)/, `$1${esc(title)}$2`)
    .replace(/(<p class="tagline" id="tagline">)[\s\S]*?(<\/p>)/, `$1${esc(tagline)}$2`)
    .replace('id="tabApps" data-tab="apps" aria-controls="panelApps" aria-selected="true"',
      'id="tabApps" data-tab="apps" aria-controls="panelApps" aria-selected="false"')
    .replace('id="tabThinks" data-tab="thinks" aria-controls="panelThinks" aria-selected="false"',
      'id="tabThinks" data-tab="thinks" aria-controls="panelThinks" aria-selected="true"')
    .replace('<section id="panelApps" role="tabpanel" aria-labelledby="tabApps">',
      '<section id="panelApps" role="tabpanel" aria-labelledby="tabApps" hidden>')
    .replace('<section id="panelThinks" role="tabpanel" aria-labelledby="tabThinks" hidden>',
      '<section id="panelThinks" role="tabpanel" aria-labelledby="tabThinks">');
  html = syncHubChrome(html, lang, 'thinks');
  if (langPosts.length) html = html.replace(/<div class="state" id="thinksLoading">[^<]*<\/div>/, thinksStaticList(lang));
  await mkdir(`${SITE_DIR}/${path}`, { recursive: true });
  await writeFile(`${SITE_DIR}/${path}index.html`, html);
}
pages.push({ alt: hubThinksAlt, lastmod: thinksLastmod, priority: '0.9' });

// ── Web 탭 첫 페이지 (en /web/, ko /ko/web/, zh /zh/web/, ru /ru/web/, es /es/web/, pt /pt/web/) ──
const hubWebAlt = Object.fromEntries(HUB_LANGS.map((l) => [l, webHome(l)]));
const hubWebTitle = {
  en: `Free Browser & 3D Web Apps (No Install) | ${title}`,
  ko: `무료 3D 웹 앱 · 시뮬레이션 모음 (설치 없음) | ${title}`,
  zh: `免费免安装 3D 网页应用与模拟器合集 | ${title}`,
  ru: `Бесплатные 3D веб-приложения и симуляторы без установки | ${title}`,
  es: `Apps web 3D y simuladores gratis sin instalar | ${title}`,
  pt: `Apps web 3D e simuladores grátis sem instalação | ${title}`,
};
const hubWebHeading = {
  en: 'Free No-Install 3D Web Apps & Interactive Simulations',
  ko: '설치 없이 바로 실행하는 무료 3D 웹 앱 · 시뮬레이터',
  zh: '无需安装、浏览器即开即用的免费 3D 网页应用与模拟器',
  ru: 'Бесплатные 3D веб-приложения и симуляторы прямо в браузере',
  es: 'Apps web 3D gratuitas y simuladores interactivos en el navegador',
  pt: 'Apps web 3D gratuitos e simuladores interativos direto no navegador',
};
for (const lang of HUB_LANGS) {
  const t = T[lang], path = webHome(lang);
  const tagline = siteLoc('tagline', lang);
  const pageTitle = hubWebTitle[lang] || hubWebTitle.en;
  const webNames = webRepos.slice(0, 5).map((r) => nameOf(r, lang)).join(', ');
  const desc = clip({
    en: `Free interactive web apps and 3D simulations you can run right in your browser with no install${webNames ? ` — including ${webNames}` : ''}.`,
    ko: `설치 없이 브라우저에서 바로 실행하는 무료 웹 앱 모음${webNames ? ` — ${webNames} 등` : ''}. PC와 모바일에서 바로 사용할 수 있습니다.`,
    zh: `无需安装、浏览器即开即用的免费 3D 网页应用与模拟器${webNames ? ` — 包含 ${webNames} 等` : ''}，支持电脑与手机。`,
    ru: `Бесплатные интерактивные веб-приложения и 3D-симуляторы без установки${webNames ? ` — включая ${webNames}` : ''}.`,
    es: `Aplicaciones web interactivas y simuladores 3D gratuitos para usar directamente en el navegador sin instalación${webNames ? ` — incluyendo ${webNames}` : ''}.`,
    pt: `Aplicativos web interativos e simuladores 3D gratuitos para rodar direto no navegador sem instalação${webNames ? ` — incluindo ${webNames}` : ''}.`,
  }[lang] || '');
  const webKeywords = lang === 'ko'
    ? `${title}, MinaryHub, 무료 웹 앱, 3D 시뮬레이션, 풍동 실험, 실시간 지구본, 브라우저 앱, 설치 없음`
    : lang === 'zh'
    ? `${title}, 免费网页应用, 3D模拟器, 在线风洞, 实时地球仪, 免安装`
    : lang === 'ru'
    ? `${title}, бесплатные веб-приложения, 3D симуляторы, аэродинамическая труба, 3D глобус`
    : lang === 'es'
    ? `${title}, apps web 3D gratis, simuladores online, túnel de viento 3D, globo 3D en vivo, sin instalación`
    : lang === 'pt'
    ? `${title}, apps web 3D grátis, simuladores online, túnel de vento 3D, globo 3D ao vivo, sem instalação`
    : `${title}, MinaryHub, free web apps, 3D simulations, wind tunnel CFD, live 3D globe, browser apps, no install`;
  const graph = [org, website, {
    '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: desc, inLanguage: HREFLANG[lang] || lang,
    isPartOf: { '@id': siteUrl + '#website' },
    mainEntity: { '@type': 'ItemList', itemListElement: webRepos.map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: siteUrl + appPath(r, lang), name: nameOf(r, lang) })) },
  }];
  let html = indexSrc
    .replace(/<html lang="[^"]*"/, `<html lang="${HREFLANG[lang] || lang}" data-lang="${lang}" data-tab="web" data-prerendered="1"`)
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<base href="${baseFor(path)}">`)
    .replace(/<title>[\s\S]*?<\/title>\s*(<meta name="description"[^>]*>)?/,
      headTags({ lang, path, pageTitle, desc, image: ogImage, alt: hubWebAlt, keywords: webKeywords }) + '\n' + ld({ '@context': 'https://schema.org', '@graph': graph }))
    .replace('<script src="contact.js" defer>', `<script src="contact.js?v=${ver}" defer>`)
    .replace(/(<h1 id="title">)[\s\S]*?(<\/h1>)/, `$1${esc(title)}$2`)
    .replace(/(<p class="tagline" id="tagline">)[\s\S]*?(<\/p>)/, `$1${esc(tagline)}$2`)
    .replace('id="tabApps" data-tab="apps" aria-controls="panelApps" aria-selected="true"',
      'id="tabApps" data-tab="apps" aria-controls="panelApps" aria-selected="false"')
    .replace('id="tabWeb" data-tab="web" aria-controls="panelWeb" aria-selected="false"',
      'id="tabWeb" data-tab="web" aria-controls="panelWeb" aria-selected="true"')
    .replace('<section id="panelApps" role="tabpanel" aria-labelledby="tabApps">',
      '<section id="panelApps" role="tabpanel" aria-labelledby="tabApps" hidden>')
    .replace('<section id="panelWeb" role="tabpanel" aria-labelledby="tabWeb" hidden>',
      '<section id="panelWeb" role="tabpanel" aria-labelledby="tabWeb">');
  html = syncHubChrome(html, lang, 'web');
  if (webRepos.length) html = html.replace(/<div class="state" id="webLoading">[^<]*<\/div>/, appsStaticList(lang, webRepos, hubWebHeading[lang] || hubWebHeading.en, 'webLoading'));
  await mkdir(`${SITE_DIR}/${path}`, { recursive: true });
  await writeFile(`${SITE_DIR}/${path}index.html`, html);
}
if (webRepos.length) pages.push({ alt: hubWebAlt, lastmod: webLastmod, priority: '0.9' });

// ── Algorithms 탭 첫 페이지 (en /algorithms/, ko /ko/algorithms/, zh /zh/algorithms/, ru /ru/algorithms/, es /es/algorithms/, pt /pt/algorithms/) ──
const hubAlgoAlt = Object.fromEntries(HUB_LANGS.map((l) => [l, algoHome(l)]));
const hubAlgoTitle = {
  en: `Algorithm Libraries, Live Demos & Usage Guides | ${title}`,
  ko: `알고리즘 라이브러리 · 인터랙티브 데모 · 사용법 | ${title}`,
  zh: `算法库、在线交互演示与使用指南 | ${title}`,
  ru: `Библиотеки алгоритмов, интерактивные демо и примеры кода | ${title}`,
  es: `Librerías de algoritmos, demos en vivo y guías de uso | ${title}`,
  pt: `Bibliotecas de algoritmos, demos ao vivo e guias de uso | ${title}`,
};
const hubAlgoHeading = {
  en: 'Algorithm Libraries, Interactive Demos & Usage Guides',
  ko: '알고리즘 라이브러리 · 인터랙티브 데모 · 사용법 모음',
  zh: '算法库、浏览器交互演示与使用指南',
  ru: 'Библиотеки алгоритмов, интерактивные демо и руководства',
  es: 'Librerías de algoritmos, demos interactivas y guías de uso',
  pt: 'Bibliotecas de algoritmos, demos interativas e guias de uso',
};
const hubAlgoEmpty = {
  en: { title: 'Algorithm Libraries & Demos Coming Soon', desc: 'Algorithm libraries, interactive browser demos, and copy-paste usage guides will be published here.', p1: '📦 Library', p2: '▶ Live Demo', p3: '📖 Usage & Code' },
  ko: { title: '알고리즘 라이브러리 · 데모 준비 중', desc: '직접 구현한 알고리즘 라이브러리, 브라우저 인터랙티브 데모, 바로 복사해 쓰는 사용법과 코드 예제가 이곳에 순차적으로 업로드됩니다.', p1: '📦 라이브러리', p2: '▶ 라이브 데모', p3: '📖 사용법 · 코드' },
  zh: { title: '算法库与交互演示即将上线', desc: '算法库下载、浏览器交互演示与示例代码使用指南将陆续发布于此。', p1: '📦 算法库', p2: '▶ 在线演示', p3: '📖 用法与代码' },
  ru: { title: 'Библиотеки алгоритмов и демо скоро появятся', desc: 'Здесь будут публиковаться библиотеки алгоритмов, интерактивные браузерные демо и руководства с примерами кода.', p1: '📦 Библиотека', p2: '▶ Демо', p3: '📖 Примеры кода' },
  es: { title: 'Librerías de algoritmos y demos próximamente', desc: 'Aquí se publicarán librerías de algoritmos, demos interactivas en el navegador y guías con ejemplos de código.', p1: '📦 Librería', p2: '▶ Demo en vivo', p3: '📖 Uso y código' },
  pt: { title: 'Bibliotecas de algoritmos e demos em breve', desc: 'Bibliotecas de algoritmos, demos interativas no navegador e guias com exemplos de código serão publicados aqui.', p1: '📦 Biblioteca', p2: '▶ Demo ao vivo', p3: '📖 Uso e código' },
};
for (const lang of HUB_LANGS) {
  const path = algoHome(lang);
  const tagline = siteLoc('tagline', lang);
  const pageTitle = hubAlgoTitle[lang] || hubAlgoTitle.en;
  const algoNames = algoRepos.slice(0, 5).map((r) => nameOf(r, lang)).join(', ');
  const desc = clip({
    en: `Open-source algorithm libraries with interactive browser demos, install commands, and code usage guides${algoNames ? ` — including ${algoNames}` : ''}.`,
    ko: `알고리즘 라이브러리 다운로드, 브라우저 인터랙티브 데모, 바로 따라 쓰는 코드 사용법 아카이브${algoNames ? ` — ${algoNames} 등` : ''}.`,
    zh: `开源算法库、浏览器交互演示、安装命令与代码示例使用指南${algoNames ? ` — 包含 ${algoNames} 等` : ''}。`,
    ru: `Библиотеки алгоритмов с интерактивными демо в браузере, командами установки и примерами кода${algoNames ? ` — включая ${algoNames}` : ''}.`,
    es: `Librerías de algoritmos de código abierto con demos interactivas en el navegador, instalación y ejemplos de código${algoNames ? ` — incluyendo ${algoNames}` : ''}.`,
    pt: `Bibliotecas de algoritmos open-source com demos interativas no navegador, comandos de instalação e exemplos de código${algoNames ? ` — incluindo ${algoNames}` : ''}.`,
  }[lang] || '');
  const algoKeywords = lang === 'ko'
    ? `${title}, MinaryHub, 알고리즘, 알고리즘 라이브러리, 인터랙티브 데모, 알고리즘 사용법, 코드 예제`
    : lang === 'zh'
    ? `${title}, 算法库, 算法演示, 交互式演示, 使用指南, 代码示例`
    : lang === 'ru'
    ? `${title}, алгоритмы, библиотеки алгоритмов, интерактивное демо, примеры кода`
    : lang === 'es'
    ? `${title}, algoritmos, librerías de algoritmos, demo interactiva, guía de uso, ejemplos de código`
    : lang === 'pt'
    ? `${title}, algoritmos, bibliotecas de algoritmos, demo interativa, guia de uso, exemplos de código`
    : `${title}, MinaryHub, algorithms, algorithm library, interactive demo, usage guide, code examples`;
  const graph = [org, website, {
    '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: desc, inLanguage: HREFLANG[lang] || lang,
    isPartOf: { '@id': siteUrl + '#website' },
    mainEntity: { '@type': 'ItemList', itemListElement: algoRepos.map((r, i) => ({ '@type': 'ListItem', position: i + 1, url: siteUrl + appPath(r, lang), name: nameOf(r, lang) })) },
  }];
  const robots = algoRepos.length ? 'index, follow, max-image-preview:large' : 'noindex, follow';
  let html = indexSrc
    .replace(/<html lang="[^"]*"/, `<html lang="${HREFLANG[lang] || lang}" data-lang="${lang}" data-tab="algorithms" data-prerendered="1"`)
    .replace('<meta charset="utf-8">', `<meta charset="utf-8">\n<base href="${baseFor(path)}">`)
    .replace(/<title>[\s\S]*?<\/title>\s*(<meta name="description"[^>]*>)?/,
      headTags({ lang, path, pageTitle, desc, image: ogImage, alt: hubAlgoAlt, robots, keywords: algoKeywords }) + '\n' + ld({ '@context': 'https://schema.org', '@graph': graph }))
    .replace('<script src="contact.js" defer>', `<script src="contact.js?v=${ver}" defer>`)
    .replace(/(<h1 id="title">)[\s\S]*?(<\/h1>)/, `$1${esc(title)}$2`)
    .replace(/(<p class="tagline" id="tagline">)[\s\S]*?(<\/p>)/, `$1${esc(tagline)}$2`)
    .replace('id="tabApps" data-tab="apps" aria-controls="panelApps" aria-selected="true"',
      'id="tabApps" data-tab="apps" aria-controls="panelApps" aria-selected="false"')
    .replace('id="tabAlgorithms" data-tab="algorithms" aria-controls="panelAlgorithms" aria-selected="false"',
      'id="tabAlgorithms" data-tab="algorithms" aria-controls="panelAlgorithms" aria-selected="true"')
    .replace('<section id="panelApps" role="tabpanel" aria-labelledby="tabApps">',
      '<section id="panelApps" role="tabpanel" aria-labelledby="tabApps" hidden>')
    .replace('<section id="panelAlgorithms" role="tabpanel" aria-labelledby="tabAlgorithms" hidden>',
      '<section id="panelAlgorithms" role="tabpanel" aria-labelledby="tabAlgorithms">');
  html = syncHubChrome(html, lang, 'algorithms');
  if (algoRepos.length) {
    html = html.replace(/<div class="state" id="algoLoading">[^<]*<\/div>/, appsStaticList(lang, algoRepos, hubAlgoHeading[lang] || hubAlgoHeading.en, 'algoLoading'));
  } else {
    const em = hubAlgoEmpty[lang] || hubAlgoEmpty.en;
    const emptyBlock = `<div class="state" id="algoLoading"><div class="algo-empty"><div class="algo-empty-ico" aria-hidden="true"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><polyline points="16 18 22 12 16 6"/><polyline points="8 6 2 12 8 18"/></svg></div><h2>${esc(em.title)}</h2><p>${esc(em.desc)}</p><div class="algo-empty-pills"><span>${esc(em.p1)}</span><span>${esc(em.p2)}</span><span>${esc(em.p3)}</span></div></div></div>`;
    html = html.replace(/<div class="state" id="algoLoading">[^<]*<\/div>/, emptyBlock);
  }
  await mkdir(`${SITE_DIR}/${path}`, { recursive: true });
  await writeFile(`${SITE_DIR}/${path}index.html`, html);
}
if (algoRepos.length) pages.push({ alt: hubAlgoAlt, lastmod: algoLastmod, priority: '0.9' });

// ── 앱 소개 페이지 ──
const style = (indexSrc.match(/<style>([\s\S]*?)<\/style>/) || [])[1] || '';
const THEME_INIT_SCRIPT = `<script>(function(){var K='mh-theme-pref';function slot(d){d=d||new Date();var h=d.getHours(),n=h<6||h>=18,b=h<6?new Date(d.getFullYear(),d.getMonth(),d.getDate()-1):d;return{t:n?'dark':'light',s:b.getFullYear()+'-'+(b.getMonth()+1)+'-'+b.getDate()+'-'+(n?'n':'d')};}function paint(t){var prev=document.documentElement.dataset.theme;document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t;var mc=document.querySelectorAll('meta[name="theme-color"]'),col=t==='dark'?'#0f1115':'#f6f6f3';for(var i=0;i<mc.length;i++){if(i>0&&mc[i].parentNode)mc[i].parentNode.removeChild(mc[i]);else{mc[i].removeAttribute('media');mc[i].setAttribute('content',col);}}if(prev&&prev!==t){try{window.dispatchEvent(new CustomEvent('mh:theme',{detail:t}));}catch(e){}}}function apply(d){var c=slot(d),t=c.t;try{localStorage.removeItem('mh-theme');var r=JSON.parse(localStorage.getItem(K)||'null');if(r&&r.s===c.s&&(r.t==='light'||r.t==='dark'))t=r.t;else if(r)localStorage.removeItem(K);}catch(e){}paint(t);return t;}function toggle(d){var c=slot(d),cur=document.documentElement.dataset.theme||c.t,nx=cur==='dark'?'light':'dark';try{if(nx===c.t)localStorage.removeItem(K);else localStorage.setItem(K,JSON.stringify({t:nx,s:c.s}));}catch(e){}paint(nx);return nx;}apply();window.__mhTheme={slot:slot,apply:apply,toggle:toggle};setInterval(function(){apply();},60000);document.addEventListener('visibilitychange',function(){if(!document.hidden)apply();});window.addEventListener('storage',function(e){if(e.key===K)apply();});})();</script>`;
const THEME_BTN_HTML = (lang) => { const lbl = esc(ui(lang).theme); return `<button type="button" class="theme-btn" id="themeBtn" aria-label="${lbl}" title="${lbl}"><svg class="ico-moon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79z"/></svg><svg class="ico-sun" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="4"/><path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41"/></svg></button>`; };
const APP_CSS = `
  .top { display: flex; align-items: center; gap: 12px; padding: 24px 0 10px; }
  .top .home { display: flex; align-items: center; gap: 10px; text-decoration: none; font-weight: 700; font-size: 17px; }
  .top .logo { width: 32px; height: 32px; }
  .top-nav { display: flex; align-items: center; gap: 4px; margin-left: 8px; }
  .top-nav a { font-size: 14px; font-weight: 500; color: var(--muted); text-decoration: none;
    padding: 5px 10px; border-radius: 8px; transition: color .18s, background .18s; white-space: nowrap; }
  .top-nav a:hover { color: var(--text); background: var(--surface-2); }
  .top-nav a[aria-current="section"] { color: var(--text); font-weight: 700; }
  .top-r { margin-left: auto; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; justify-content: flex-end; max-width: 100%; }
  .top-r .lang-sw { margin-left: 0; }
  .crumbs { font-size: 13px; color: var(--muted); margin: 10px 0 20px; }
  .crumbs a { color: var(--accent); text-decoration: none; }
  .app-head { display: flex; gap: 18px; align-items: center; }
  .app-head > div { min-width: 0; flex: 1; }
  .app-head .app-ico { width: 76px; height: 76px; border-radius: 18px; }
  .app-head .app-ico.ph { font-size: 32px; }
  .app-head h1 { font-size: clamp(25px, 3.6vw, 32px); margin: 0; letter-spacing: -.025em; display: flex; align-items: center; gap: 10px; flex-wrap: wrap; overflow-wrap: anywhere; }
  .app-head .rec-badge { font-size: 11.5px; padding: 3px 9px; }
  .kind { color: var(--muted); margin: 4px 0 0; font-size: 14.5px; }
  .lead { font-size: 16.5px; line-height: 1.68; margin: 18px 0 20px; max-width: 780px; color: var(--text); }
  .actions { display: flex; flex-wrap: wrap; gap: 10px; margin: 0 0 8px; align-items: center; }
  .actions .btn { display: inline-flex; padding: 11px 16px; font-size: 14px; }
  .facts { color: var(--muted); font-size: 13px; margin: 10px 0 0; }
  .features { margin: 0; padding: 0; list-style: none; display: grid; grid-template-columns: repeat(auto-fit, minmax(290px, 1fr)); gap: 12px; }
  .features li { background: var(--surface); border: 1px solid var(--border); border-radius: 13px; padding: 14px 16px;
    font-size: 14.5px; line-height: 1.6; color: var(--muted); box-shadow: var(--shadow); min-width: 0; overflow-wrap: anywhere; }
  .features li strong { color: var(--text); display: block; margin-bottom: 3px; font-size: 14.5px; }
  .app h2 { font-size: 19px; margin: 36px 0 14px; letter-spacing: -.015em; }
  .app .wip-note { margin: 32px 0 8px; }
  .gallery { display: grid; grid-template-columns: repeat(auto-fill, minmax(280px, 1fr)); gap: 12px; }
  .gallery a { display: block; border-radius: 12px; overflow: hidden; border: 1px solid var(--border);
    background: var(--surface-2); aspect-ratio: 16 / 10; cursor: zoom-in; box-shadow: var(--shadow);
    transition: border-color .16s, transform .18s; }
  .gallery a:hover { border-color: var(--accent); transform: translateY(-2px); }
  .gallery img { width: 100%; height: 100%; object-fit: cover; object-position: top; display: block; }
  .gallery img.portrait { object-fit: contain; object-position: center; background: var(--surface-2); }
  .files { list-style: none; margin: 0; padding: 0; display: grid; grid-template-columns: minmax(0, 1fr); gap: 8px; max-width: 680px; }
  .files > li { min-width: 0; }
  .files li.rec-file .btn { border-color: var(--accent); background: var(--accent-soft); }
  .rec-tag { display: inline-flex; align-items: center; font-size: 11px; font-weight: 700; padding: 2px 7px; border-radius: 999px;
    background: var(--accent); color: var(--accent-ink); margin-right: 6px; white-space: nowrap; }
  .changelog { display: grid; gap: 10px; max-width: 780px; }
  .rel-note { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; overflow: hidden; }
  .rel-note > summary { cursor: pointer; padding: 12px 16px; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; list-style: none; }
  .rel-note > summary::-webkit-details-marker { display: none; }
  .rel-note > summary::before { content: "▸"; color: var(--muted); font-size: 12px; width: 12px; }
  .rel-note[open] > summary::before { content: "▾"; }
  .rel-tag { font: 600 14px "JetBrains Mono", monospace; color: var(--text); }
  .rel-badge { font-size: 11px; font-weight: 600; padding: 2px 8px; border-radius: 999px; background: var(--accent-soft); color: var(--accent); }
  .rel-badge.pre { background: var(--surface-2); color: #c98a12; }
  .rel-date { margin-left: auto; font-size: 12.5px; color: var(--muted); }
  .rel-note-body { padding: 4px 16px 16px 36px; border-top: 1px solid var(--border); font-size: 14.5px; line-height: 1.65; color: var(--text); }
  .rel-note-body h3, .rel-note-body h4 { font-size: 14px; font-weight: 600; margin: 14px 0 6px; color: var(--text); }
  .rel-note-body h3:first-child, .rel-note-body h4:first-child { margin-top: 8px; }
  .rel-note-body p { margin: 8px 0; }
  .rel-note-body ul { margin: 6px 0 8px; padding-left: 18px; display: grid; gap: 5px; }
  .rel-note-body ul ul { margin: 4px 0 2px; }
  .rel-note-body li::marker { color: var(--muted); }
  .rel-note-body code { font: 12.5px "JetBrains Mono", monospace; background: var(--surface-2); padding: 1px 5px; border-radius: 5px; }
  .rel-note-body a { color: var(--accent); text-decoration: none; }
  .rel-note-body a:hover { text-decoration: underline; }
  .rel-more > summary { cursor: pointer; font-size: 13.5px; color: var(--accent); padding: 6px 2px; list-style: none; }
  .rel-more > summary::-webkit-details-marker { display: none; }
  .rel-more[open] > summary { margin-bottom: 10px; }
  .rel-more-list { display: grid; gap: 10px; }
  .others { display: grid; grid-template-columns: repeat(auto-fill, minmax(220px, 1fr)); gap: 10px; list-style: none; padding: 0; margin: 0 0 36px; }
  .others > li { min-width: 0; }
  .others a { display: flex; align-items: center; gap: 10px; padding: 11px 13px; border: 1px solid var(--border); border-radius: 12px;
    background: var(--surface); text-decoration: none; font-size: 13.5px; box-shadow: var(--shadow);
    transition: border-color .15s, transform .15s; min-width: 0; }
  .others a:hover { border-color: var(--accent); transform: translateY(-1px); }
  .others img, .others .o-ph { width: 32px; height: 32px; border-radius: 8px; flex: none; object-fit: contain; background: var(--surface-2); }
  .others .o-ph { display: grid; place-items: center; font-weight: 700; color: var(--muted); font-size: 14px; }
  .others .o-txt { min-width: 0; flex: 1; }
  .others .o-nm { display: block; font-weight: 600; color: var(--text); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .others .o-sub { display: block; font-size: 12px; color: var(--muted); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .provenance { display: inline-flex; align-items: center; gap: 6px; font-size: 12.5px; color: var(--ok);
    background: var(--ok-soft); border: 1px solid color-mix(in srgb, var(--ok) 25%, var(--border)); border-radius: 999px; padding: 4px 12px; margin: 12px 0 0; }
  .install-guide { max-width: 680px; margin-top: 10px; }
  .share-act { cursor: pointer; font: inherit; color: var(--text); }
  .share-act.ok, .read-btn.ok { color: var(--ok); border-color: var(--ok); }
  .facts .dcount { margin-left: 8px; vertical-align: middle; }
  /* Algorithm Detail: Install Commands, Interactive Demo Sandbox & Usage Guide */
  .install-box { display: grid; gap: 8px; max-width: 780px; }
  .install-row { display: flex; align-items: center; gap: 10px; padding: 10px 14px; border-radius: 12px;
    background: var(--surface); border: 1px solid var(--border); box-shadow: var(--shadow); min-width: 0; }
  .install-lbl { font: 700 11px "JetBrains Mono", monospace; padding: 2px 8px; border-radius: 6px;
    background: var(--accent-soft); color: var(--accent); flex: none; text-transform: uppercase; }
  .install-row code { font: 13.5px "JetBrains Mono", monospace; color: var(--text); overflow-x: auto;
    white-space: nowrap; min-width: 0; flex: 1; scrollbar-width: none; }
  .install-row code::-webkit-scrollbar { display: none; }
  .copy-btn { flex: none; font: 600 12px "Plus Jakarta Sans", "Noto Sans KR", sans-serif; padding: 5px 11px;
    border-radius: 8px; border: 1px solid var(--border); background: var(--surface-2); color: var(--text);
    cursor: pointer; white-space: nowrap; transition: border-color .15s, color .15s, background .15s; }
  .copy-btn:hover { border-color: var(--accent); color: var(--accent); }
  .copy-btn.ok { border-color: var(--ok); color: var(--ok); background: var(--ok-soft); }
  .demo-stage { background: var(--surface); border: 1px solid var(--border); border-radius: 16px;
    overflow: hidden; box-shadow: var(--shadow); margin: 12px 0 8px; }
  .demo-stage.is-fs { position: fixed; inset: 0; z-index: 90; margin: 0; border-radius: 0; border: 0;
    display: flex; flex-direction: column; background: var(--bg); }
  .demo-bar { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    padding: 10px 14px; background: var(--surface-2); border-bottom: 1px solid var(--border); }
  .demo-ttl { display: inline-flex; align-items: center; gap: 8px; font-size: 13.5px; font-weight: 700; min-width: 0; }
  .demo-dot { width: 8px; height: 8px; border-radius: 50%; background: var(--ok); flex: none; }
  .demo-ctrls { display: flex; align-items: center; gap: 6px; flex-wrap: wrap; }
  .demo-btn { display: inline-flex; align-items: center; gap: 5px; font: inherit; font-size: 12.5px; font-weight: 600;
    padding: 5px 11px; border-radius: 8px; border: 1px solid var(--border); background: var(--surface);
    color: var(--text); text-decoration: none; cursor: pointer; white-space: nowrap; transition: border-color .15s, color .15s; }
  .demo-btn:hover { border-color: var(--accent); color: var(--accent); }
  .demo-frame-wrap { position: relative; width: 100%; aspect-ratio: 16 / 10; min-height: 360px; background: #0b0e18; }
  .demo-stage.is-fs .demo-frame-wrap { flex: 1; aspect-ratio: auto; min-height: 0; height: auto; }
  .demo-frame-wrap iframe { width: 100%; height: 100%; border: 0; display: block; background: #0b0e18; }
  .algo-usage { max-width: 820px; }
  .algo-usage .prose img { cursor: default; }
  .algo-usage .prose td img { margin: 4px auto; width: 100%; min-width: 180px; }
  .algo-usage .code-blk { margin: 1.25em 0; border: 1px solid var(--border); border-radius: 12px; overflow: hidden; background: var(--surface-2); }
  .algo-usage .code-bar { display: flex; align-items: center; justify-content: space-between; gap: 8px; padding: 6px 12px;
    border-bottom: 1px solid var(--border); font: 600 11.5px "JetBrains Mono", monospace; color: var(--muted);
    background: color-mix(in srgb, var(--surface) 60%, var(--surface-2)); }
  .algo-usage .code-blk pre { margin: 0; border: 0; border-radius: 0; padding: 14px 16px; }
  .algo-usage .code-copy { font: 600 11.5px "Plus Jakarta Sans", "Noto Sans KR", sans-serif; padding: 3px 9px;
    border-radius: 6px; border: 1px solid var(--border); background: var(--surface); color: var(--text); cursor: pointer; }
  .algo-usage .code-copy:hover { border-color: var(--accent); color: var(--accent); }
  .algo-usage .code-copy.ok { border-color: var(--ok); color: var(--ok); background: var(--ok-soft); }
  @media (max-width: 680px) {
    .top { flex-wrap: wrap; padding: 14px 0 8px; gap: 8px; }
    .top .home { font-size: 16px; gap: 8px; }
    .top .logo { width: 28px; height: 28px; }
    .top-r { gap: 6px; }
    .top-nav { order: 3; flex: 1 0 calc(100% + 40px); margin: 4px -20px 0; padding: 6px 20px 4px;
      border-top: 1px solid var(--border); border-bottom: 1px solid var(--border); gap: 4px;
      overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; }
    .top-nav::-webkit-scrollbar { display: none; }
    .top-nav a { flex: 1 0 auto; text-align: center; padding: 8px 8px; min-height: 38px;
      display: inline-flex; align-items: center; justify-content: center; font-size: 13px; white-space: nowrap; }
  }
  @media (max-width: 640px) {
    .top-nav { flex: 1 0 calc(100% + 28px); margin: 4px -14px 0; padding: 6px 14px 4px; max-width: calc(100% + 28px); }
    .crumbs { margin: 10px 0 14px; font-size: 12.5px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .app-head { gap: 13px; align-items: flex-start; }
    .app-head .app-ico { width: 60px; height: 60px; border-radius: 14px; }
    .app-head .app-ico.ph { font-size: 26px; }
    .app-head h1 { font-size: 22px; gap: 7px; }
    .kind { font-size: 13.5px; }
    .lead { font-size: 15px; line-height: 1.65; margin: 14px 0 16px; }
    .actions { gap: 8px; }
    .actions .btn { min-height: 44px; padding: 10px 14px; font-size: 14px; flex: 1 1 auto; justify-content: center; min-width: 0; max-width: 100%; }
    .actions .btn.primary { flex: 1 1 100%; min-height: 46px; font-size: 15px; }
    .app h2 { font-size: 17.5px; margin: 28px 0 12px; }
    .demo-frame-wrap { aspect-ratio: 4 / 3; min-height: 280px; }
    .demo-bar { padding: 8px 10px; }
    .demo-btn { min-height: 34px; padding: 5px 9px; font-size: 12px; }
    .install-row { padding: 9px 11px; gap: 8px; }
    .gallery { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: 10px;
      margin: 0 -14px; padding: 0 14px 4px; scrollbar-width: none;
      -webkit-overflow-scrolling: touch; overscroll-behavior-x: contain; }
    .gallery::-webkit-scrollbar { display: none; }
    .gallery a { flex: 0 0 85%; scroll-snap-align: start; }
    .gallery a:only-child { flex: 0 0 100%; }
    .features { grid-template-columns: minmax(0, 1fr); gap: 10px; }
    .features li { padding: 12px 14px; font-size: 14px; }
    .files .btn { min-height: 44px; width: 100%; }
    .rel-note > summary { padding: 12px 14px; }
    .rel-note-body { padding: 6px 14px 14px 16px; font-size: 14px; overflow-wrap: anywhere; }
    .others { grid-template-columns: minmax(0, 1fr); gap: 8px; margin-bottom: 24px; }
    .others a { padding: 11px 12px; min-height: 52px; }
    .provenance { font-size: 12px; white-space: normal; line-height: 1.4; border-radius: 12px; padding: 6px 12px; }
  }
  .col-pills { display: flex; flex-wrap: wrap; gap: 8px; margin: 14px 0 0; }
  .col-pill { display: inline-flex; align-items: center; gap: 6px; padding: 5px 12px; border-radius: 999px;
    font-size: 12.5px; font-weight: 600; text-decoration: none; color: var(--accent);
    background: var(--accent-soft); border: 1px solid color-mix(in srgb, var(--accent) 26%, var(--border));
    transition: background .15s, color .15s; }
  .col-pill:hover { background: var(--accent); color: var(--accent-ink); }
`;
const COL_CSS = `
  .col-hero { margin: 8px 0 22px; }
  .col-hero h1 { font-size: clamp(25px, 3.6vw, 34px); margin: 0; letter-spacing: -.025em; line-height: 1.25; }
  .col-hero .lead { margin: 12px 0 14px; }
  .col-meta { display: flex; flex-wrap: wrap; gap: 8px; align-items: center; }
  .col-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(300px, 1fr)); gap: 16px; margin: 0 0 28px; }
  .col-card { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
    overflow: hidden; display: flex; flex-direction: column; box-shadow: var(--shadow); min-width: 0;
    transition: border-color .16s, transform .18s; }
  @media (hover: hover) { .col-card:hover { border-color: var(--accent); transform: translateY(-2px); } }
  .col-thumb { display: block; aspect-ratio: 16 / 10; background: var(--surface-2); border-bottom: 1px solid var(--border); overflow: hidden; }
  .col-thumb img { width: 100%; height: 100%; object-fit: cover; object-position: top; display: block; }
  .col-thumb-ph { display: grid; place-items: center; height: 100%; color: var(--muted); font-size: 36px; font-weight: 700; }
  .col-cbody { padding: 14px 16px; display: flex; flex-direction: column; gap: 8px; flex: 1; min-width: 0; }
  .col-ctop { display: flex; align-items: center; gap: 10px; min-width: 0; }
  .col-ctop img, .col-ctop .o-ph { width: 38px; height: 38px; border-radius: 9px; flex: none; object-fit: contain; background: var(--surface-2); border: 1px solid var(--border); }
  .col-ctop .o-ph { display: grid; place-items: center; font-weight: 700; color: var(--muted); font-size: 16px; }
  .col-cttl { min-width: 0; flex: 1; }
  .col-cttl h3 { font-size: 16px; margin: 0; line-height: 1.3; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .col-cttl h3 a { text-decoration: none; }
  .col-cttl h3 a:hover { color: var(--accent); }
  .col-cttl p { font-size: 12px; color: var(--muted); margin: 2px 0 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .col-cdesc { font-size: 13.5px; color: var(--muted); line-height: 1.55; margin: 0;
    display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; }
  .col-cacts { display: flex; gap: 8px; margin-top: auto; padding-top: 4px; flex-wrap: wrap; }
  .col-cacts .btn { flex: 1; justify-content: center; padding: 8px 12px; font-size: 13px; min-height: 38px; }
  .col-hub-grid { display: grid; grid-template-columns: repeat(auto-fill, minmax(310px, 1fr)); gap: 16px; margin: 0 0 36px; }
  .col-hub-card { display: flex; flex-direction: column; text-decoration: none; background: var(--surface);
    border: 1px solid var(--border); border-radius: var(--radius); overflow: hidden; box-shadow: var(--shadow); min-width: 0;
    transition: border-color .16s, transform .18s; }
  @media (hover: hover) { .col-hub-card:hover { border-color: var(--accent); transform: translateY(-2px); } }
  .col-hub-body { padding: 16px; display: flex; flex-direction: column; gap: 7px; flex: 1; }
  .col-hub-body h2 { font-size: 17px; margin: 0; line-height: 1.35; }
  .col-hub-body p { font-size: 13.5px; color: var(--muted); margin: 0; line-height: 1.55; }
  .col-hub-cnt { font-size: 12px; font-weight: 600; color: var(--accent); margin-top: auto; padding-top: 6px; }
  .col-tbl-wrap { overflow-x: auto; border: 1px solid var(--border); border-radius: 14px; background: var(--surface);
    box-shadow: var(--shadow); margin: 0 0 10px; -webkit-overflow-scrolling: touch; }
  .col-tbl { width: 100%; border-collapse: collapse; font-size: 13.5px; min-width: 560px; }
  .col-tbl th, .col-tbl td { padding: 11px 14px; border-bottom: 1px solid var(--border); text-align: left; vertical-align: middle; }
  .col-tbl th { background: var(--surface-2); font-size: 12px; font-weight: 600; color: var(--muted); }
  .col-tbl tr:last-child td { border-bottom: 0; }
  .col-tbl a { color: var(--accent); text-decoration: none; font-weight: 600; }
  .col-tbl a:hover { text-decoration: underline; }
  .col-links { display: flex; flex-wrap: wrap; gap: 8px; margin: 0 0 36px; }
  @media (max-width: 640px) {
    .col-grid, .col-hub-grid { grid-template-columns: minmax(0, 1fr); gap: 13px; }
    .col-cacts .btn { min-height: 42px; }
  }
`;
const ALT_CSS = `
  .alt-vs { display: inline-flex; align-items: center; gap: 6px; padding: 4px 11px; border-radius: 999px;
    font-size: 12px; font-weight: 700; color: var(--new); background: var(--new-soft);
    border: 1px solid color-mix(in srgb, var(--new) 30%, var(--border)); margin-bottom: 10px; max-width: 100%; }
  .alt-win { color: var(--ok); font-weight: 600; background: color-mix(in srgb, var(--ok-soft) 55%, transparent); }
  .alt-tbl th.alt-col-ms { color: var(--ok); }
  .alt-tbl td { vertical-align: top; line-height: 1.5; }
  .alt-tbl td:first-child { font-weight: 600; color: var(--text); white-space: nowrap; }
  .col-pill.alt-link { color: var(--new); background: var(--new-soft); border-color: color-mix(in srgb, var(--new) 28%, var(--border)); }
  .col-pill.alt-link:hover { background: var(--new); color: #fff; }
  @media (max-width: 640px) {
    .top-nav { overflow-x: auto; scrollbar-width: none; -webkit-overflow-scrolling: touch; gap: 2px; max-width: calc(100% + 28px); }
    .top-nav::-webkit-scrollbar { display: none; }
    .top-nav a { flex: 1 0 auto; white-space: nowrap; font-size: 12.5px; padding: 8px 6px; }
  }
`;
// 방문·다운로드 통계(첫 페이지와 같은 방식)와, 기억한 언어가 이 페이지와 다르면 그 언어 페이지로 이동
const appScript = (lang, alt, liveRepo = null, webAppName = null, thinkTrack = null) => `<script>
(() => {
  const S = 'https://minaryhub-star.vercel.app/api/track';
  let saved = '';
  const ALT = ${JSON.stringify(alt || {})};
  try {
    saved = localStorage.getItem('mh-lang') || '';
    if (saved && saved !== '${lang}' && Object.prototype.hasOwnProperty.call(ALT, saved) && !/[?&]lang=/.test(location.search)) {
      location.replace(new URL(ALT[saved] || './', document.baseURI).href + location.hash);
      return;
    }
  } catch {}
  document.querySelectorAll('.lang-sw a').forEach((a) => a.addEventListener('click', () => { a.closest('details')?.removeAttribute('open'); try { localStorage.setItem('mh-lang', a.dataset.lang); } catch {} }));
  document.addEventListener('click', (e) => { document.querySelectorAll('.lang-dd[open]').forEach((d) => { if (!d.contains(e.target)) d.open = false; }); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') document.querySelectorAll('.lang-dd[open]').forEach((d) => { d.open = false; }); });
  const BOT_UA = /\\b(bot|crawler|spider|slurp|yeti|daumoa|lighthouse|headlesschrome|phantomjs|playwright|puppeteer|bingpreview|google-inspectiontool|googleother|facebookexternalhit|kakaotalk-scrap|whatsapp|telegrambot|slackbot|discordbot|bytespider|gptbot|claudebot|perplexitybot|applebot|semrushbot|ahrefsbot|dotbot|petalbot|yandexbot|bingbot|googlebot)\\b|googlebot|bingbot|yandex|headless/i;
  let vid = null, isBot = !!navigator.webdriver || BOT_UA.test(navigator.userAgent || ''), off = isBot;
  try {
    const nt = new URLSearchParams(location.search).get('notrack');
    if (nt === '1') localStorage.setItem('mh-notrack', '1'); else if (nt === '0') localStorage.removeItem('mh-notrack');
    off = off || localStorage.getItem('mh-notrack') === '1'; vid = localStorage.getItem('mh-vid');
    if (!vid) { vid = crypto.randomUUID ? crypto.randomUUID() : Date.now().toString(36) + Math.random().toString(36).slice(2); localStorage.setItem('mh-vid', vid); } } catch {}
  if ('${lang}' === 'en' && !isBot && !saved) {
    try {
      const dis = sessionStorage.getItem('mh-ko-dismiss');
      const prefs = navigator.languages || [navigator.language || ''];
      const wrap = document.querySelector('.wrap');
      let pick = null;
      if (ALT.ko && prefs.some((l) => /^ko\\b/i.test(l))) pick = { code: 'ko', msg: '한국어 페이지로 보시겠어요?', cta: '한국어로 보기 →', close: '닫기' };
      else if (ALT.zh && prefs.some((l) => /^zh\\b/i.test(l))) pick = { code: 'zh', msg: '切换到简体中文页面？', cta: '前往中文版 →', close: '关闭' };
      else if (ALT.ru && prefs.some((l) => /^(ru|kk|uz|ky|tg|be)\\b/i.test(l))) pick = { code: 'ru', msg: 'Открыть страницу на русском?', cta: 'Перейти на русский →', close: 'Закрыть' };
      else if (ALT.es && prefs.some((l) => /^es\\b/i.test(l))) pick = { code: 'es', msg: '¿Ver esta página en español?', cta: 'Ver en español →', close: 'Cerrar' };
      else if (ALT.pt && prefs.some((l) => /^pt\\b/i.test(l))) pick = { code: 'pt', msg: 'Ver esta página em português?', cta: 'Ver em português →', close: 'Fechar' };
      if (!dis && pick && wrap) {
        const b = document.createElement('div');
        b.className = 'lang-banner';
        b.setAttribute('data-nosnippet', '');
        b.innerHTML = '<span>' + pick.msg + '</span><span class="lb-acts"><a class="lb-go" href="' + ALT[pick.code] + '">' + pick.cta + '</a><button type="button" class="lb-x2" aria-label="' + pick.close + '">×</button></span>';
        b.querySelector('.lb-go').onclick = () => { try { localStorage.setItem('mh-lang', pick.code); } catch {} };
        b.querySelector('.lb-x2').onclick = () => { try { sessionStorage.setItem('mh-ko-dismiss', '1'); } catch {} b.remove(); };
        wrap.prepend(b);
      }
    } catch {}
  }
  if (location.hash === '#install-guide') {
    const ig = document.getElementById('install-guide');
    if (ig) ig.open = true;
  }
  const getRef = () => {
    try {
      const u = new URLSearchParams(location.search).get('utm_source');
      if (u) return String(u).toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 60) || 'utm';
      if (document.referrer) {
        const h = new URL(document.referrer).hostname.replace(/^www\\./, '').toLowerCase();
        if (h && h !== location.hostname.replace(/^www\\./, '').toLowerCase() && h !== 'minary.studio' && h !== 'minaryhub.github.io') return h.slice(0, 80);
      }
    } catch {}
    return 'direct';
  };
  const track = (ev) => { if (off) return false; const b = JSON.stringify({ ...ev, vid });
    try { if (navigator.sendBeacon && navigator.sendBeacon(S, new Blob([b], { type: 'text/plain' }))) return true; } catch {}
    fetch(S, { method: 'POST', body: b, keepalive: true, headers: { 'Content-Type': 'text/plain' } }).catch(() => {}); return true; };
  track({ type: 'visit', ref: getRef(), path: (location.pathname || '/').slice(0, 80) });${thinkTrack ? `
  (() => {
    const tk = ${JSON.stringify(`mh-th:${thinkTrack.slug}:${thinkTrack.part}`)};
    let seen = false;
    try { seen = sessionStorage.getItem(tk) === '1'; if (!seen) sessionStorage.setItem(tk, '1'); } catch {}
    if (!seen) track({ type: 'download', app: ${JSON.stringify(`think:${thinkTrack.slug}`)}, file: ${JSON.stringify(thinkTrack.part)} });
  })();` : ''}${webAppName ? `
  const WF = /^(web|웹 앱 실행|open the web app)$/i;
  let webClickN = null;
  const paintWebClick = (n) => {
    const el = document.getElementById('webClickBadge');
    if (!el || n == null) return;
    webClickN = n;
    const fmt = Number(n).toLocaleString('${lang === 'ko' ? 'ko-KR' : 'en-US'}');
    const tip = ${lang === 'ko' ? "`웹 앱 실행 클릭 ${fmt}회`" : "`${fmt} web app launch${fmt === '1' ? '' : 'es'}`"};
    el.hidden = false;
    el.textContent = '▶ ' + fmt;
    el.title = tip;
    el.setAttribute('aria-label', tip);
  };
  (() => {
    const WN = ${JSON.stringify(webAppName)};
    const ac = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const tm = ac ? setTimeout(() => ac.abort(), 6000) : null;
    fetch('https://minaryhub-star.vercel.app/api/stats?days=365', ac ? { signal: ac.signal } : undefined)
      .then((r) => (r.ok ? r.json() : null))
      .catch(() => null)
      .finally(() => { if (tm) clearTimeout(tm); })
      .then((s) => {
        if (!s || !Array.isArray(s.apps)) return;
        const rec = s.apps.find((a) => a && a.app === WN);
        const cnt = (rec?.files || []).filter((f) => WF.test(f.file)).reduce((sum, f) => sum + (Number(f.n) || 0), 0);
        paintWebClick(cnt);
      });
  })();` : ''}${liveRepo ? `
  if (!isBot) (async () => {
    const RN = ${JSON.stringify(liveRepo.name)}, CT = ${JSON.stringify(liveRepo.tag)}, CP = ${JSON.stringify(liveRepo.publishedAt)}, CA = ${Number(liveRepo.assetsCount) || 0};
    const SKIP = /\\.(sha256|sha512|sig|asc|blockmap|ya?ml|txt|json|cer|aab|nupkg)$|^releases(-[\\w.-]+)?$|[-._]debug\\.apk$|checksums?|sha\\d+sums?/i;
    const PM = { 'material-simulator': [/^MatLab-Sim(?=[-_.\x5cd])/i, 'Material-Simulator'], NetworkScanner: [/^netscan(?=[-_.\x5cd])/i, 'KetworkScanner'] };
    const fmtLbl = (repo, tag, raw) => {
      let n = String(raw || ''), v = String(tag || '').replace(/^v/i, '').trim();
      if (PM[repo]) n = n.replace(PM[repo][0], PM[repo][1]);
      if (v) {
        const ev = v.replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
        n = n.replace(new RegExp('(?<!\\\\d)v?' + ev + '\\\\.\\\\d+(?!\\\\d)', 'g'), v);
        n = n.replace(new RegExp('([-_])v' + ev + '(?!\\\\d)', 'g'), '$1' + v);
        if (!new RegExp('(?<!\\\\d)' + ev + '(?!\\\\d)').test(n)) {
          const em = n.match(/(\\.(?:tar\\.gz|tar\\.xz|tar\\.bz2|AppImage|msixbundle|msix|msi|exe|dmg|pkg|deb|rpm|apk|appx|aar|zip))$/i);
          const ext = em ? em[1] : '', stem = ext ? n.slice(0, -ext.length) : n, di = stem.indexOf('-');
          n = di > 0 ? stem.slice(0, di) + '-' + v + stem.slice(di) + ext : stem + '-' + v + ext;
        }
      }
      return n;
    };
    const escH = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const fmtS = (b) => !b ? '' : b >= 1<<30 ? (b/(1<<30)).toFixed(1)+' GB' : b >= 1<<20 ? (b/(1<<20)).toFixed(1)+' MB' : Math.max(1, Math.round(b/1024))+' KB';
    const BIN = /\\.(?:apk|exe|msi|msixbundle|msix|appx|dmg|pkg|deb|rpm|AppImage|flatpak|snap|tar\\.gz|tar\\.xz|tar\\.bz2|zip)$/i;
    const escRe = (s) => String(s).replace(/[.*+?^\${}()|[\\]\\\\]/g, '\\\\$&');
    const bodyAssets = (rel) => {
      const body = String(rel?.body || ''); if (!body) return [];
      const rr = escRe(RN);
      const ps = [
        new RegExp('https://github\\\\.com/MinaryHub/' + rr + '/(?:raw|blob)/([^/\\\\s)"\\x27>]+)/([^\\\\s)"\\x27>]+)', 'gi'),
        new RegExp('https://raw\\\\.githubusercontent\\\\.com/MinaryHub/' + rr + '/([^/\\\\s)"\\x27>]+)/([^\\\\s)"\\x27>]+)', 'gi'),
        new RegExp('https://github\\\\.com/MinaryHub/' + rr + '/releases/download/([^/\\\\s)"\\x27>]+)/([^\\\\s)"\\x27>]+)', 'gi'),
      ];
      const seen = new Set(), out = [];
      for (let pi = 0; pi < ps.length; pi++) {
        let m;
        while ((m = ps[pi].exec(body)) !== null) {
          const ref = m[1], rp = m[2].split(/[?#]/)[0];
          let dp = rp; try { dp = decodeURIComponent(rp); } catch {}
          const nm = dp.split('/').pop() || '';
          if (!nm || !BIN.test(nm) || SKIP.test(nm) || seen.has(nm.toLowerCase())) continue;
          seen.add(nm.toLowerCase());
          const url = pi === 2 ? 'https://github.com/MinaryHub/' + RN + '/releases/download/' + ref + '/' + rp : 'https://raw.githubusercontent.com/MinaryHub/' + RN + '/' + ref + '/' + rp;
          out.push({ name: nm, size: 0, browser_download_url: url });
        }
      }
      return out;
    };
    const osOf = (n) => { n = n.toLowerCase(); if (/\\.apk$|android/.test(n)) return 'Android'; if (/mac|darwin|osx|\\.dmg$|\\.pkg$/.test(n)) return 'macOS'; if (/win|\\.exe$|\\.msi$|\\.msix|\\.appx/.test(n)) return 'Windows'; if (/linux|\\.appimage$|\\.deb$|\\.rpm$|\\.flatpak$|\\.snap$/.test(n)) return 'Linux'; return ''; };
    let live = null;
    try { const hub = JSON.parse(localStorage.getItem('mh-live-rel-v1')); if (hub && Date.now() - hub.t < 5*60*1000 && hub.d?.[RN]) live = hub.d[RN]; } catch {}
    if (!live) {
      const AK = 'mh-app-rel-v1:' + RN;
      try { const c = JSON.parse(localStorage.getItem(AK)); if (c && Date.now() - c.t < 5*60*1000) live = c.d; } catch {}
      if (!live) {
        try {
          if (Date.now() < Number(localStorage.getItem('mh-gh-rl-until') || 0)) return;
          const r = await fetch('https://api.github.com/repos/MinaryHub/' + encodeURIComponent(RN) + '/releases?per_page=10', { headers: { Accept: 'application/vnd.github+json' } });
          if ((r.status === 403 || r.status === 429) && r.headers.get('x-ratelimit-remaining') === '0') {
            try { localStorage.setItem('mh-gh-rl-until', String(Number(r.headers.get('x-ratelimit-reset')) * 1000 || (Date.now() + 20*60*1000))); } catch {}
            return;
          }
          if (!r.ok) return;
          const list = ((await r.json()) || []).filter((x) => !x.draft).sort((a, b) => new Date(b.published_at) - new Date(a.published_at));
          const hasF = (x) => (x.assets || []).some((a) => !SKIP.test(a.name)) || bodyAssets(x).length > 0;
          const PT = /^(v?\\d+(?:\\.\\d+)+)-(?:windows|win|android|macos|mac|osx|linux|ios)$/i;
          let pick = list.find((x) => !x.prerelease && hasF(x)) || list.find((x) => !x.prerelease) || list[0];
          if (pick) {
            const pm = String(pick.tag_name || '').match(PT);
            if (pm) {
              const bt = pm[1], sibs = list.filter((x) => !!x.prerelease === !!pick.prerelease && (String(x.tag_name || '').match(PT)?.[1] || '').toLowerCase() === bt.toLowerCase());
              if (sibs.length >= 2) {
                const seen = new Set(), allA = [];
                for (const s of sibs) for (const a of s.assets || []) if (!seen.has(a.name)) { seen.add(a.name); allA.push(a); }
                pick = { ...pick, tag_name: bt, assets: allA };
              }
            }
            const validA = (pick.assets || []).filter((a) => !SKIP.test(a.name));
            const finalA = validA.length ? validA : bodyAssets(pick);
            live = { tag: pick.tag_name, publishedAt: pick.published_at, assets: finalA.map((a) => ({ name: a.name, label: fmtLbl(RN, pick.tag_name, a.name), size: a.size, url: a.browser_download_url })) };
          }
          try { localStorage.setItem(AK, JSON.stringify({ t: Date.now(), d: live })); } catch {}
        } catch { return; }
      }
    }
    if (!live || !live.tag || !live.assets?.length || (live.tag === CT && live.assets.length === CA)) return;
    if (CP && live.publishedAt && new Date(live.publishedAt) < new Date(CP)) return;
    const dlCta = document.querySelector('.actions a.btn[href$="#downloads"] .l');
    if (dlCta) dlCta.textContent = '${lang}' === 'ko' ? live.tag + ' 다운로드' : 'Download ' + live.tag;
    const itemsHtml = live.assets.map((a) => { const lb = a.label || fmtLbl(RN, live.tag, a.name); return '<li><a class="btn" href="' + escH(a.url) + '" data-app="' + escH(RN) + '" data-file="' + escH(a.name) + '" title="' + escH(lb) + '" rel="nofollow"><span class="l"><span class="fname">' + escH(lb) + '</span></span><span class="sz">' + escH([osOf(a.name), fmtS(a.size)].filter(Boolean).join(' · ')) + '</span></a></li>'; }).join('');
    const dlH2 = document.getElementById('downloads');
    if (dlH2) dlH2.textContent = ('${lang}' === 'ko' ? '다운로드 · ' : 'Downloads · ') + live.tag;
    const ul = document.querySelector('ul.files');
    if (ul) ul.innerHTML = itemsHtml;
    else {
      const nr = document.querySelector('p.norel');
      if (nr) nr.outerHTML = '<h2 id="downloads">' + escH(('${lang}' === 'ko' ? '다운로드 · ' : 'Downloads · ') + live.tag) + '</h2><ul class="files">' + itemsHtml + '</ul>';
    }
    const factsEl = document.querySelector('.facts');
    if (factsEl && live.publishedAt) {
      const ds = new Date(live.publishedAt).toLocaleDateString('${lang === 'en' ? 'en-US' : 'ko-KR'}', { year: 'numeric', month: 'short', day: 'numeric' });
      const head = '${lang}' === 'ko' ? '최신 릴리스 ' + live.tag + ' · ' + ds : 'Latest release ' + live.tag + ' · ' + ds;
      const parts = factsEl.textContent.split(' · ');
      const rest = CT ? parts.slice(2) : (/^(Latest release|최신 릴리스|Updated|최근 업데이트)/.test(parts[0]) ? parts.slice(1) : parts);
      factsEl.textContent = [head, ...rest].join(' · ');
    }
    const h1 = document.querySelector('.app-head h1');
    if (h1 && !h1.querySelector('.rec-badge')) {
      h1.insertAdjacentHTML('beforeend', '<span class="rec-badge upd"><span class="rec-dot" aria-hidden="true"></span>${lang === 'ko' ? '최근 업데이트' : 'UPDATED'}</span>');
    }
    syncOsDl();
  })();` : ''}
  const tBtn = document.getElementById('themeBtn');
  if (tBtn) {
    tBtn.addEventListener('click', () => {
      if (window.__mhTheme) window.__mhTheme.toggle();
    });
  }
  const syncOsDl = () => {
    const ul = document.querySelector('ul.files');
    if (!ul) return;
    const ua = navigator.userAgent.toLowerCase(), pl = (navigator.userAgentData?.platform || navigator.platform || '').toLowerCase();
    const uOS = /android/.test(ua) ? 'android' : (/win/.test(pl) || /windows/.test(ua)) ? 'win' : (/mac/.test(pl) || /mac os/.test(ua)) ? (/iphone|ipad/.test(ua) ? 'other' : 'mac') : (/linux/.test(pl) || /linux/.test(ua)) ? 'linux' : 'other';
    if (uOS === 'other') return;
    const cls = (n) => {
      n = n.toLowerCase();
      const os = /\\.apk$|android/.test(n) ? 'android' : /mac|darwin|osx|\\.dmg$|\\.pkg$/.test(n) ? 'mac' : /win|windows|\\.exe$|\\.msi$|\\.msix|\\.appx/.test(n) ? 'win' : /linux|\\.appimage$|\\.deb$|\\.rpm$|\\.flatpak$|\\.snap$/.test(n) ? 'linux' : 'other';
      const arch = /arm64|aarch64/.test(n) ? 'arm64' : /x64|amd64|x86_64/.test(n) ? 'x64' : /universal/.test(n) ? 'universal' : '';
      return { os, arch };
    };
    const osLbl = { win: 'Windows', mac: 'macOS', linux: 'Linux', android: 'Android' }[uOS] || '';
    const links = [...ul.querySelectorAll('a.btn[data-file]')];
    if (!links.length) return;
    const scored = links.map((a) => {
      const fn = a.dataset.file || '', c = cls(fn);
      const archS = uOS === 'mac' ? ({ universal: 3, arm64: 2, x64: 1 }[c.arch] || 0) : ({ x64: 2, universal: 2 }[c.arch] || 0);
      const fmtS = uOS === 'linux' ? (/\\.(appimage|deb|tar\\.gz)$/i.test(fn) ? 1 : 0) : (/\\.zip$/i.test(fn) ? 0.5 : 0);
      return { a, li: a.closest('li'), s: (c.os === uOS ? 100 : 0) + archS + fmtS + (/setup|install|\\.msi$|\\.dmg$/i.test(fn) ? 1 : 0) };
    }).sort((x, y) => y.s - x.s);
    ul.querySelectorAll('li.rec-file').forEach((li) => { li.classList.remove('rec-file'); li.querySelector('.rec-tag')?.remove(); });
    if (scored[0].s < 100) return;
    const best = scored[0];
    if (best.li) {
      best.li.classList.add('rec-file');
      const lblSpan = best.a.querySelector('.l');
      if (lblSpan && !lblSpan.querySelector('.rec-tag')) {
        lblSpan.insertAdjacentHTML('afterbegin', '<span class="rec-tag">' + (${lang === 'ko' ? "'추천'" : "'Best'"}) + '</span>');
      }
      ul.prepend(best.li);
    }
    const acts = document.querySelector('.actions');
    const anchor = acts?.querySelector('a.btn[href$="#downloads"]');
    if (acts && anchor) {
      const sz = best.a.querySelector('.sz')?.textContent?.split(' · ').slice(-1)[0] || '';
      const hasWeb = !!acts.querySelector('a.btn[data-file="web"]');
      let direct = document.getElementById('heroOsDl');
      if (!direct) {
        direct = document.createElement('a');
        direct.id = 'heroOsDl';
        direct.className = 'btn' + (hasWeb ? '' : ' primary');
        direct.rel = 'nofollow';
        acts.insertBefore(direct, anchor);
      }
      direct.href = best.a.href;
      direct.dataset.app = best.a.dataset.app || '';
      direct.dataset.file = best.a.dataset.file || '';
      direct.dataset.os = uOS;
      direct.innerHTML = '<span class="l">⬇ ' + (${lang === 'ko' ? "osLbl + '용 다운로드'" : "'Download for ' + osLbl"}) + '</span>' + (sz && /B$/.test(sz) ? '<span class="sz">' + sz + '</span>' : '');
      anchor.classList.remove('primary');
      const al = anchor.querySelector('.l');
      if (al) al.textContent = ${lang === 'ko' ? "'전체 파일 (' + links.length + ')'" : "'All files (' + links.length + ')'"};
    }
  };
  syncOsDl();
  const gal = document.querySelector('.gallery');
  if (gal) {
    const markPortrait = (img) => {
      if (img && img.naturalWidth && img.naturalHeight > img.naturalWidth * 1.15) img.classList.add('portrait');
    };
    gal.querySelectorAll('img').forEach((img) => { if (img.complete) markPortrait(img); });
    gal.addEventListener('load', (ev) => { if (ev.target?.tagName === 'IMG') markPortrait(ev.target); }, true);
    gal.addEventListener('error', (ev) => {
      if (ev.target?.tagName !== 'IMG') return;
      ev.target.closest('a')?.remove();
      if (!gal.querySelector('a')) {
        const prevH = gal.previousElementSibling;
        if (prevH?.tagName === 'H2') prevH.hidden = true;
        gal.hidden = true;
      }
    }, true);
    let gList = [], gi = 0, glb = null, gtx = 0, gty = 0;
    const gClose = () => { if (glb) glb.hidden = true; document.body.style.overflow = ''; };
    const gShow = () => {
      if (!gList.length) { gClose(); return; }
      gi = (gi + gList.length) % gList.length;
      glb.querySelector('img').src = gList[gi];
      glb.querySelector('.lb-meta').textContent = gList.length > 1 ? (gi + 1) + ' / ' + gList.length : '';
      glb.querySelectorAll('.lb-p, .lb-n').forEach((b) => (b.hidden = gList.length < 2));
    };
    const gOpen = (idx) => {
      gList = [...gal.querySelectorAll('a')].map((a) => a.href);
      if (!gList.length) return;
      if (!glb) {
        glb = document.createElement('div');
        glb.id = 'lb';
        glb.hidden = true;
        glb.innerHTML = '<button class="lb-x" aria-label="${lang === 'ko' ? '닫기' : 'Close'}">×</button><button class="lb-p" aria-label="${lang === 'ko' ? '이전' : 'Previous'}">‹</button><img alt=""><button class="lb-n" aria-label="${lang === 'ko' ? '다음' : 'Next'}">›</button><div class="lb-bar"><span class="lb-meta"></span></div>';
        glb.addEventListener('click', (ev) => {
          if (ev.target.closest('.lb-p')) { gi--; gShow(); }
          else if (ev.target.closest('.lb-n')) { gi++; gShow(); }
          else if (ev.target === glb || ev.target.closest('.lb-x')) gClose();
        });
        glb.addEventListener('touchstart', (ev) => {
          if (ev.touches.length !== 1) return;
          gtx = ev.touches[0].clientX;
          gty = ev.touches[0].clientY;
        }, { passive: true });
        glb.addEventListener('touchend', (ev) => {
          if (!glb || glb.hidden || gList.length < 2 || ev.changedTouches.length !== 1) return;
          const dx = ev.changedTouches[0].clientX - gtx;
          const dy = ev.changedTouches[0].clientY - gty;
          if (Math.abs(dx) > 45 && Math.abs(dy) < 80) { gi += dx < 0 ? 1 : -1; gShow(); }
        }, { passive: true });
        document.body.appendChild(glb);
      }
      gi = idx; gShow(); glb.hidden = false; document.body.style.overflow = 'hidden';
    };
    gal.addEventListener('click', (ev) => {
      const a = ev.target.closest('a');
      if (!a || ev.metaKey || ev.ctrlKey || ev.shiftKey || ev.altKey) return;
      ev.preventDefault();
      const all = [...gal.querySelectorAll('a')];
      gOpen(Math.max(0, all.indexOf(a)));
    });
    document.addEventListener('keydown', (ev) => {
      if (!glb || glb.hidden) return;
      if (ev.key === 'Escape') gClose();
      if (ev.key === 'ArrowLeft') { gi--; gShow(); }
      if (ev.key === 'ArrowRight') { gi++; gShow(); }
    });
  }
  const copyTxt = async (txt) => {
    try { await navigator.clipboard.writeText(txt); return true; } catch {
      try {
        const ta = document.createElement('textarea');
        ta.value = txt; ta.style.position = 'fixed'; ta.style.opacity = '0';
        document.body.appendChild(ta); ta.select();
        const ok = document.execCommand('copy');
        ta.remove();
        return ok;
      } catch { return false; }
    }
  };
  const setFsBtn = (stage, on) => {
    const fb = stage?.querySelector('[data-demo-fs]');
    if (!fb) return;
    fb.textContent = on ? (fb.dataset.exitLabel || 'Exit') : (fb.dataset.enterLabel || 'Fullscreen');
    fb.setAttribute('aria-pressed', String(on));
  };
  document.addEventListener('fullscreenchange', () => {
    const stage = document.querySelector('.demo-stage');
    if (stage && !stage.classList.contains('is-fs')) {
      setFsBtn(stage, document.fullscreenElement === stage);
    }
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape') {
      const fsStage = document.querySelector('.demo-stage.is-fs');
      if (fsStage) {
        fsStage.classList.remove('is-fs');
        document.body.style.overflow = '';
        setFsBtn(fsStage, false);
      }
    }
  });
  document.addEventListener('click', async (e) => {
    const cpy = e.target.closest('[data-copy-text], [data-copy-code]');
    if (cpy) {
      const txt = cpy.hasAttribute('data-copy-text')
        ? (cpy.dataset.copyText || '')
        : (cpy.closest('.code-blk')?.querySelector('pre code')?.textContent || '');
      if (!txt) return;
      const ok = await copyTxt(txt);
      if (ok) {
        if (!cpy.dataset.origLabel) cpy.dataset.origLabel = cpy.textContent;
        cpy.textContent = ${JSON.stringify(T[lang]?.copiedBtn || '✓ Copied')};
        cpy.classList.add('ok');
        clearTimeout(cpy._copyTimer);
        cpy._copyTimer = setTimeout(() => { cpy.textContent = cpy.dataset.origLabel; cpy.classList.remove('ok'); }, 1800);
        if (cpy.dataset.installApp && !cpy._trackedInstall) {
          cpy._trackedInstall = true;
          track({ type: 'download', app: cpy.dataset.installApp, file: 'install:' + (cpy.dataset.installLabel || 'CLI') });
        }
      }
      return;
    }
    const dr = e.target.closest('[data-demo-reload]');
    if (dr) {
      const fr = dr.closest('.demo-stage')?.querySelector('iframe');
      if (fr) { const src = fr.getAttribute('src'); fr.setAttribute('src', src || ''); }
      return;
    }
    const df = e.target.closest('[data-demo-fs]');
    if (df) {
      if (df.dataset.demoApp && !window.__mhDemoTracked) {
        window.__mhDemoTracked = true;
        const sent = track({ type: 'download', app: df.dataset.demoApp, file: 'web' });${webAppName ? `
        if (sent && webClickN != null) paintWebClick(webClickN + 1);` : ''}
      }
      const stage = df.closest('.demo-stage');
      if (!stage) return;
      const isPseudo = stage.classList.contains('is-fs');
      if (isPseudo) {
        stage.classList.remove('is-fs');
        document.body.style.overflow = '';
        setFsBtn(stage, false);
      } else if (document.fullscreenElement === stage) {
        try { await document.exitFullscreen(); } catch {}
        setFsBtn(stage, false);
      } else if (stage.requestFullscreen) {
        try {
          await stage.requestFullscreen();
          setFsBtn(stage, true);
        } catch {
          stage.classList.add('is-fs');
          document.body.style.overflow = 'hidden';
          setFsBtn(stage, true);
        }
      } else {
        stage.classList.add('is-fs');
        document.body.style.overflow = 'hidden';
        setFsBtn(stage, true);
      }
      return;
    }
    const sh = e.target.closest('[data-share]');
    if (sh) {
      const url = sh.dataset.share || location.href;
      if (navigator.share && matchMedia('(pointer: coarse)').matches) {
        try { await navigator.share({ title: document.title, url }); return; } catch {}
      }
      try {
        await navigator.clipboard.writeText(url);
        const lbl = sh.querySelector('.l') || sh;
        if (!sh.dataset.origLabel) sh.dataset.origLabel = lbl.textContent;
        lbl.textContent = ${JSON.stringify(T[lang]?.copiedBtn || '✓ Copied')};
        sh.classList.add('ok');
        clearTimeout(sh._shareTimer);
        sh._shareTimer = setTimeout(() => { lbl.textContent = sh.dataset.origLabel; sh.classList.remove('ok'); }, 1800);
      } catch {}
      return;
    }
    const dj = e.target.closest('a[data-demo-jump]');
    if (dj) {
      if (dj.dataset.demoJump && !window.__mhDemoTracked) {
        window.__mhDemoTracked = true;
        const sent = track({ type: 'download', app: dj.dataset.demoJump, file: 'web' });${webAppName ? `
        if (sent && webClickN != null) paintWebClick(webClickN + 1);` : ''}
      }
      return;
    }
    const a = e.target.closest('a.btn[data-app], a.demo-btn[data-app]');
    if (a) {
      const fName = a.dataset.file || a.title || '';
      const sent = track({ type: 'download', app: a.dataset.app, file: fName });${webAppName ? `
      if (sent && WF.test(fName) && webClickN != null) paintWebClick(webClickN + 1);` : ''}
      if (/\\.(exe|msi|msix|msixbundle|appx|dmg|pkg)$/i.test(fName)) {
        const ig = document.getElementById('install-guide');
        if (ig) ig.open = true;
      }
    }
  });
})();
</script>`;

function renderReleaseInline(raw) {
  const codes = [];
  let s = String(raw || '').replace(/`([^`\n]+)`/g, (_, c) => {
    codes.push(`<code>${esc(c)}</code>`);
    return `\x00C${codes.length - 1}\x00`;
  });
  s = esc(s);
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g, (_, label, url) => `<a href="${url}" target="_blank" rel="noopener">${label}</a>`);
  s = s.replace(/\*\*([^*\n]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  return s.replace(/\x00C(\d+)\x00/g, (_, i) => codes[Number(i)]);
}

function renderReleaseMd(md, tag) {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const out = [];
  let listOpen = false;
  let subOpen = false;
  let para = [];
  const flushPara = () => {
    if (!para.length) return;
    out.push(`<p>${renderReleaseInline(para.join(' '))}</p>`);
    para = [];
  };
  const closeLists = () => {
    if (subOpen) { out.push('</ul></li>'); subOpen = false; }
    else if (listOpen && out.length && out[out.length - 1].startsWith('<li')) out[out.length - 1] += '</li>';
    if (listOpen) { out.push('</ul>'); listOpen = false; }
  };
  let seenContent = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\s+$/, '');
    const trimmed = line.trim();
    if (!trimmed) {
      flushPara();
      continue;
    }
    // 맨 첫 줄이 릴리스 태그 제목(예: "## v0.6.0 — ...")과 중복이면 요약 헤더와 겹치므로 건너뜀
    const hMatch = trimmed.match(/^(#{1,4})\s+(.+)$/);
    if (hMatch) {
      flushPara();
      closeLists();
      const text = hMatch[2].trim();
      if (!seenContent && tag && text.toLowerCase().includes(String(tag).toLowerCase().replace(/^v/, ''))) {
        seenContent = true;
        continue;
      }
      seenContent = true;
      const lvl = hMatch[1].length <= 2 ? 'h3' : 'h4';
      out.push(`<${lvl}>${renderReleaseInline(text)}</${lvl}>`);
      continue;
    }
    const liMatch = line.match(/^(\s*)[-*•]\s+(.+)$/);
    if (liMatch) {
      flushPara();
      seenContent = true;
      const indent = liMatch[1].length;
      const content = renderReleaseInline(liMatch[2].trim());
      if (indent >= 2 && listOpen) {
        if (!subOpen) { out.push('<ul>'); subOpen = true; }
        out.push(`<li>${content}</li>`);
      } else {
        if (subOpen) { out.push('</ul></li>'); subOpen = false; }
        else if (listOpen && out.length && out[out.length - 1].startsWith('<li')) out[out.length - 1] += '</li>';
        if (!listOpen) { out.push('<ul>'); listOpen = true; }
        out.push(`<li>${content}`);
      }
      continue;
    }
    // 불릿 항목의 줄바꿈 이어쓰기 (2칸 이상 들여쓰기)
    if (listOpen && /^\s{2,}/.test(line)) {
      const target = out.length - 1;
      if (subOpen && out[target]?.endsWith('</li>')) {
        out[target] = out[target].slice(0, -5) + ' ' + renderReleaseInline(trimmed) + '</li>';
      } else if (out[target]?.startsWith('<li')) {
        out[target] += ' ' + renderReleaseInline(trimmed);
      }
      continue;
    }
    closeLists();
    seenContent = true;
    para.push(trimmed);
  }
  flushPara();
  closeLists();
  return out.join('\n');
}

function changelogHtml(r, lang) {
  const list = changelogs[r.name] || [];
  if (!list.length) return '';
  const t = T[lang];
  const renderItem = (v, idx) => {
    const body = renderReleaseMd(v.body, v.tag);
    if (!body) return '';
    return `<details class="rel-note"${idx === 0 ? ' open' : ''}>
      <summary><span class="rel-tag">${esc(v.tag)}</span>${idx === 0 ? `<span class="rel-badge">${esc(t.latestBadge)}</span>` : ''}${v.prerelease ? '<span class="rel-badge pre">pre</span>' : ''}${v.publishedAt ? `<span class="rel-date">${esc(fmtDate(v.publishedAt, lang))}</span>` : ''}</summary>
      <div class="rel-note-body">${body}</div>
    </details>`;
  };
  const items = list.map(renderItem).filter(Boolean);
  if (!items.length) return '';
  const SHOWN = 5;
  const head = items.slice(0, SHOWN).join('');
  const rest = items.slice(SHOWN);
  const more = rest.length
    ? `<details class="rel-more"><summary>${esc(t.olderReleases(rest.length))}</summary><div class="rel-more-list">${rest.join('')}</div></details>`
    : '';
  return `<h2 id="changelog">${esc(t.changelog)}</h2><div class="changelog">${head}${more}</div>`;
}

function safeAlgoUrl(u) {
  const s = String(u || '').trim();
  if (!s) return '';
  if (/^(https?:\/\/|mailto:|#|\/)/i.test(s)) return s;
  return '';
}

function renderAlgoInline(raw) {
  const tokens = [];
  const hold = (html) => {
    const id = `\x00A${tokens.length}\x00`;
    tokens.push(html);
    return id;
  };
  let s = esc(raw);
  s = s.replace(/`([^`\n]+)`/g, (_, c) => hold(`<code>${c}</code>`));
  s = s.replace(/\\([\\`*_{}[\]()#+\-.!|])/g, (_, ch) => hold(ch));
  s = s.replace(/!\[([^\]]*)\]\(([^)\s]+)(?:\s+&quot;[^&]*&quot;)?\)/g, (_, alt, url) => {
    const su = safeAlgoUrl(url.replace(/&amp;/g, '&'));
    return su ? hold(`<img src="${esc(su)}" alt="${alt}" loading="lazy">`) : alt;
  });
  s = s.replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, (_, label, url) => {
    const su = safeAlgoUrl(url.replace(/&amp;/g, '&'));
    if (!su) return label;
    const ext = /^https?:\/\//i.test(su) ? ' target="_blank" rel="noopener"' : '';
    return hold(`<a href="${esc(su)}"${ext}>${label}</a>`);
  });
  s = s.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  s = s.replace(/__([^_]+)__/g, '<strong>$1</strong>');
  s = s.replace(/(^|[\s(])\*([^*\n]+)\*(?=[\s).,!?:;]|$)/g, '$1<em>$2</em>');
  s = s.replace(/~~([^~]+)~~/g, '<s>$1</s>');
  for (let pass = 0; pass < 4 && /\x00A\d+\x00/.test(s); pass++) {
    s = s.replace(/\x00A(\d+)\x00/g, (_, idx) => tokens[Number(idx)]);
  }
  return s;
}

function renderAlgoMd(md, copyLbl = 'Copy') {
  const lines = String(md || '').replace(/\r\n?/g, '\n').split('\n');
  const isTableSep = (ln) => /^\s*\|?\s*:?-{1,}:?\s*(\|\s*:?-{1,}:?\s*)+\|?\s*$/.test(ln || '');
  const splitRow = (r) => r.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.replace(/\\\|/g, '|').trim());
  const out = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    const fence = line.match(/^```([\w.+-]*)\s*$/);
    if (fence) {
      const langTag = (fence[1] || '').trim();
      const buf = [];
      i++;
      while (i < lines.length && !/^```\s*$/.test(lines[i])) {
        buf.push(lines[i]);
        i++;
      }
      if (i < lines.length) i++;
      const cls = langTag ? ` class="lang-${esc(langTag)}"` : '';
      out.push(`<div class="code-blk"><div class="code-bar"><span>${esc(langTag || 'code')}</span><button type="button" class="code-copy" data-copy-code>${esc(copyLbl)}</button></div><pre><code${cls}>${esc(buf.join('\n'))}</code></pre></div>`);
      continue;
    }
    if (/^\s*(?:[-*_]\s*){3,}$/.test(line)) { out.push('<hr>'); i++; continue; }
    const hm = line.match(/^(#{1,6})\s+(.+?)\s*#*$/);
    if (hm) {
      const tag = hm[1].length <= 2 ? 'h3' : 'h4';
      out.push(`<${tag}>${renderAlgoInline(hm[2])}</${tag}>`);
      i++;
      continue;
    }
    if (/^\s*>\s?/.test(line)) {
      const qLines = [];
      while (i < lines.length && /^\s*>\s?/.test(lines[i])) {
        qLines.push(lines[i].replace(/^\s*>\s?/, ''));
        i++;
      }
      out.push(`<blockquote>${renderAlgoMd(qLines.join('\n'), copyLbl)}</blockquote>`);
      continue;
    }
    if (line.includes('|') && i + 1 < lines.length && isTableSep(lines[i + 1])) {
      const head = splitRow(line);
      const aligns = splitRow(lines[i + 1]).map((cell) => {
        const s = cell.trim();
        if (/^:-+:$/.test(s)) return ' style="text-align:center"';
        if (/^-+:$/.test(s)) return ' style="text-align:right"';
        return '';
      });
      i += 2;
      const bodyRows = [];
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) {
        bodyRows.push(splitRow(lines[i]));
        i++;
      }
      const thead = `<thead><tr>${head.map((c, ci) => `<th${aligns[ci] || ''}>${renderAlgoInline(c)}</th>`).join('')}</tr></thead>`;
      const tbody = `<tbody>${bodyRows.map((r) => `<tr>${r.map((c, ci) => `<td${aligns[ci] || ''}>${renderAlgoInline(c)}</td>`).join('')}</tr>`).join('')}</tbody>`;
      out.push(`<div class="tbl-wrap"><table>${thead}${tbody}</table></div>`);
      continue;
    }
    if (/^\s*[-*+]\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*+]\s+/, ''));
        i++;
      }
      out.push(`<ul>${items.map((x) => `<li>${renderAlgoInline(x)}</li>`).join('')}</ul>`);
      continue;
    }
    if (/^\s*\d+\.\s+/.test(line)) {
      const items = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i++;
      }
      out.push(`<ol>${items.map((x) => `<li>${renderAlgoInline(x)}</li>`).join('')}</ol>`);
      continue;
    }
    const pLines = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !/^```/.test(lines[i]) &&
      !/^#{1,6}\s+/.test(lines[i]) &&
      !/^\s*>\s?/.test(lines[i]) &&
      !/^\s*[-*+]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i]) &&
      !/^\s*(?:[-*_]\s*){3,}$/.test(lines[i]) &&
      !(i + 1 < lines.length && lines[i].includes('|') && isTableSep(lines[i + 1]))
    ) {
      pLines.push(lines[i]);
      i++;
    }
    out.push(`<p>${pLines.map(renderAlgoInline).join('<br>')}</p>`);
  }
  return out.join('\n');
}

function faqItemsFor(r, lang) {
  const name = nameOf(r, lang);
  const ov = cfg.overrides?.[r.name] || (cfg.apps || []).find((a) => a.name === r.name) || {};
  const custom = (lang === 'en' ? r.faqEn || ov.faqEn : r.faqKo || ov.faqKo) || [];
  const list = custom
    .filter((x) => x && x.q && x.a)
    .map((x) => ({ q: String(x.q).trim(), a: String(x.a).trim() }));
  const platforms = osList(r);
  const webApp = isWebApp(r);
  const algoApp = isAlgoApp(r);
  const rel = r.release;
  const firstAsset = rel?.assets?.[0];
  if (lang === 'ko') {
    list.push({
      q: `${name}은(는) 무료로 사용할 수 있나요?`,
      a: `네. ${name}은(는) ${title}에서 무료로 제공하는 ${algoApp ? '알고리즘 라이브러리' : webApp ? '웹 앱' : '소프트웨어'}로, 바로 ${algoApp ? '설치하거나 브라우저 데모로 체험' : webApp ? '브라우저에서 실행' : '다운로드해 사용'}할 수 있습니다.`,
    });
    if (platforms.length) {
      const envText = webApp
        ? `PC와 모바일 웹 브라우저(${platforms.join(', ')})에서 설치 없이 바로 실행할 수 있습니다.`
        : `${platforms.join(', ')} 환경을 지원합니다.${rel?.tag ? ` 최신 버전은 ${rel.tag}${firstAsset?.size ? ` (약 ${fmtSize(firstAsset.size)})` : ''}이며 위 다운로드 섹션에서 최신 파일을 바로 받을 수 있습니다.` : ''}`;
      list.push({ q: `${name}은(는) 어떤 기기나 운영체제에서 사용할 수 있나요?`, a: envText });
    }
    if (!custom.length) {
      const feats = featuresFor(r, 'ko').slice(0, 3).map((f) => String(f).split(' — ')[0]).filter(Boolean);
      const summary = loc(r, 'subtitle', 'ko') || loc(r, 'description', 'ko');
      if (feats.length || summary) {
        list.push({
          q: `${name}의 주요 기능은 무엇인가요?`,
          a: feats.length
            ? `${summary ? summary + ' — ' : ''}주요 기능으로 ${feats.join(', ')} 등을 제공합니다.`
            : summary,
        });
      }
    }
  } else {
    list.push({
      q: `Is ${name} free to use?`,
      a: `Yes. ${name} is available for free from ${title}${algoApp ? ' — try the interactive demo in your browser or install the library directly' : webApp ? ' — open and run it directly in your browser' : ' — download the latest build directly from this page'}.`,
    });
    if (platforms.length) {
      const envText = webApp
        ? `${name} runs directly in modern desktop and mobile web browsers (${platforms.join(', ')}) with no installation required.`
        : `${name} supports ${platforms.join(', ')}.${rel?.tag ? ` The latest build is ${rel.tag}${firstAsset?.size ? ` (${fmtSize(firstAsset.size)})` : ''}, available in the Downloads section above.` : ''}`;
      list.push({ q: `What platforms does ${name} support?`, a: envText });
    }
    if (!custom.length) {
      const feats = featuresFor(r, 'en').slice(0, 3).map((f) => String(f).split(' — ')[0]).filter(Boolean);
      const summary = loc(r, 'subtitle', 'en') || loc(r, 'description', 'en');
      if (feats.length || summary) {
        list.push({
          q: `What are the main features of ${name}?`,
          a: feats.length
            ? `${summary ? summary + ' — ' : ''}Key highlights include ${feats.join(', ')}.`
            : summary,
        });
      }
    }
  }
  return list.slice(0, 4);
}

// 앱당 관련 앱 12개만 집중 연결 (같은 컬렉션·주제 태그·카테고리·탭 우선 + 순환 이웃 포함으로 내부 링크 그래프 100% 연결 유지)
function relatedReposFor(r, idx, limit = 12) {
  const tabKeyOf = (x) => (isAlgoApp(x) ? 'algorithms' : isWebApp(x) ? 'web' : 'apps');
  const sameTab = tabKeyOf(r);
  const myCols = new Set((collectionsByApp.get(r.name.toLowerCase()) || []).map((c) => c.slug));
  const myTopics = new Set((r.topics || []).map((x) => String(x).toLowerCase()));
  const score = (x) => {
    let s = 0;
    if ((collectionsByApp.get(x.name.toLowerCase()) || []).some((c) => myCols.has(c.slug))) s += 6;
    let topicHits = 0;
    for (const tp of (x.topics || [])) {
      if (myTopics.has(String(tp).toLowerCase())) topicHits++;
    }
    s += Math.min(8, topicHits * 2);
    if (x.category && x.category === r.category) s += 2;
    if (tabKeyOf(x) === sameTab) s += 3;
    return s;
  };
  const scored = repos
    .map((x, i) => ({ x, i, s: x === r ? -1 : score(x) }))
    .filter((o) => o.s >= 0)
    .sort((a, b) => {
      if (a.s !== b.s) return b.s - a.s;
      const dA = (a.i - idx + repos.length) % repos.length;
      const dB = (b.i - idx + repos.length) % repos.length;
      return dA - dB;
    });
  return scored.slice(0, limit).map(({ x }) => x);
}

function appPage(r, lang, idx = 0) {
  const t = T[lang], path = appPath(r, lang), name = nameOf(r, lang);
  const desc = loc(r, 'description', lang);
  const subtitle = loc(r, 'subtitle', lang);
  const appLangs = HUB_LANGS.filter((l) => appHasLang(r, l));
  const alt = Object.fromEntries(appLangs.map((l) => [l, appPath(r, l)]));
  const kindText = t.kind(r);
  const fullTitle = subtitle ? `${name} — ${subtitle} · ${kindText} | ${title}` : `${name} — ${kindText} | ${title}`;
  const pageTitle = fullTitle.length <= 72 ? fullTitle : (subtitle ? `${name} — ${subtitle} | ${title}` : `${name} — ${kindText} | ${title}`);
  const appKeywords = [name, subtitle, ...(r.topics || [])].filter(Boolean).join(', ');
  // A very short description (e.g. a few words from the repo's About box) is filled out with the first feature.
  const first = featuresFor(r, lang)[0];
  const metaDesc = clip(
    desc && desc.length >= 40 ? desc : [desc, first].filter(Boolean).join(desc ? ' — ' : '') || `${name} — ${subtitle || kindText}`,
  );
  const shots = shotsFor(r, lang);
  // Share previews: prefer generated 1200x630 OG card PNG, then PNG/JPEG/GIF screenshot, WebP screenshot/icon, or site og.png.
  const ogRel = `og/app-${slugOf(r.name)}-${lang}.png`;
  const ogFallback = `og/app-${slugOf(r.name)}-en.png`;
  const common = (u) => /\.(png|jpe?g|gif)(\?|$)/i.test(u || '');
  const imgOk = (u) => /\.(png|jpe?g|gif|webp)(\?|$)/i.test(u || '');
  const image = existsSync(`${SITE_DIR}/${ogRel}`)
    ? siteUrl + ogRel
    : existsSync(`${SITE_DIR}/${ogFallback}`)
    ? siteUrl + ogFallback
    : abs(shots.find(common) || shots.find(imgOk)) || (imgOk(r.icon) ? abs(r.icon) : '') || ogImage;
  const rel = r.release;
  const webApp = isWebApp(r);
  const algoApp = isAlgoApp(r);
  const algoDoc = algos[r.name] || null;
  const algoInstallCmds = algoDoc?.installCmds?.length
    ? algoDoc.installCmds
    : (r.installCmd ? [{ label: 'CLI', cmd: r.installCmd }] : []);
  const algoUsageMd = algoDoc ? (lang === 'ko' ? (algoDoc.usageKo || algoDoc.usageEn || '') : (algoDoc.usageEn || algoDoc.usageKo || '')) : '';
  const algoUsageHtml = algoUsageMd
    ? `<section class="algo-usage"><h2 id="usage">${esc(t.usageTitle)}</h2><div class="prose">${renderAlgoMd(algoUsageMd, t.copyBtn)}</div></section>`
    : '';
  const algoInstallHtml = algoInstallCmds.length
    ? `<h2 id="install-cmd">${esc(t.installCmdTitle)}</h2><div class="install-box">${algoInstallCmds.map((c) =>
        `<div class="install-row"><span class="install-lbl">${esc(c.label || 'CLI')}</span><code>${esc(c.cmd)}</code><button type="button" class="copy-btn" data-copy-text="${esc(c.cmd)}" data-install-app="${esc(r.name)}" data-install-label="${esc(c.label || 'CLI')}">${esc(t.copyBtn)}</button></div>`
      ).join('')}</div>`
    : '';
  const demoEmbedSrc = r.web ? ((!r.nativeDemoSubdir && r.webOrigin) ? r.webOrigin : webappPath(r)) : '';
  const algoDemoHtml = algoApp && r.web
    ? `<h2 id="live-demo">${esc(t.liveDemo)}</h2><div class="demo-stage"><div class="demo-bar"><span class="demo-ttl"><span class="demo-dot" aria-hidden="true"></span>${esc(name)} · ${esc(t.liveDemo)}</span><div class="demo-ctrls"><button type="button" class="demo-btn" data-demo-reload>↻ ${esc(t.reloadDemo)}</button><button type="button" class="demo-btn" data-demo-fs data-demo-app="${esc(r.name)}" data-enter-label="⛶ ${esc(t.fullscreen)}" data-exit-label="✕ ${esc(t.exitFullscreen)}" aria-pressed="false">⛶ ${esc(t.fullscreen)}</button><a class="demo-btn" href="${esc(r.web)}" data-app="${esc(r.name)}" data-file="web" target="_blank" rel="noopener">${esc(t.openDemoTab)} ↗</a></div></div><div class="demo-frame-wrap"><iframe id="algoDemoFrame" src="${esc(demoEmbedSrc)}" title="${esc(name)} ${esc(t.liveDemo)}" loading="lazy" allow="fullscreen; autoplay; clipboard-read; clipboard-write" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe></div></div>`
    : '';

  const platforms = osList(r);
  const hasWin = platforms.includes('Windows');
  const hasMac = platforms.includes('macOS');
  const hasDesktopInstallers = (rel?.assets || []).some((a) => /\.(exe|msi|msix|msixbundle|appx|dmg|pkg)$/i.test(a.name));
  const m = ui(lang);
  const shareLabel = m.share;
  const actions = algoApp
    ? [
        r.web && `<a class="btn primary" href="${path}#live-demo" data-demo-jump="${esc(r.name)}"><span class="l">▶ ${esc(t.liveDemo)}</span></a>`,
        r.web && `<a class="btn" href="${esc(r.web)}" data-app="${esc(r.name)}" data-file="web" title="${esc(t.openDemoTab)}" target="_blank" rel="noopener"><span class="l">${esc(t.openDemoTab)} ↗</span></a>`,
        rel?.assets?.length && `<a class="btn${r.web ? '' : ' primary'}" href="${path}#downloads"><span class="l">📦 ${esc(t.dl(rel.tag))}</span></a>`,
        algoUsageHtml && `<a class="btn${!r.web && !rel?.assets?.length ? ' primary' : ''}" href="${path}#usage"><span class="l">📖 ${esc(t.usageTitle)}</span></a>`,
        SHOW_APP_GITHUB_LINK && !r.external && r.url && `<a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener"><span class="l">GitHub ↗</span></a>`,
        `<button type="button" class="btn share-act" data-share="${esc(siteUrl + path)}"><span class="l">${shareLabel}</span></button>`,
      ].filter(Boolean).join('')
    : [
        r.web && `<a class="btn primary" href="${esc(r.web)}" data-app="${esc(r.name)}" data-file="web" title="${esc(t.run)}" target="_blank" rel="noopener"><span class="l">${esc(t.run)}</span><span class="sz">${esc(t.noInstall)}</span></a>`,
        rel?.assets?.length && `<a class="btn${r.web ? '' : ' primary'}" href="${path}#downloads"><span class="l">${esc(t.dl(rel.tag))}</span></a>`,
        SHOW_APP_GITHUB_LINK && !r.external && r.url && `<a class="btn" href="${esc(r.url)}" target="_blank" rel="noopener"><span class="l">GitHub ↗</span></a>`,
        `<button type="button" class="btn share-act" data-share="${esc(siteUrl + path)}"><span class="l">${shareLabel}</span></button>`,
      ].filter(Boolean).join('');
  const facts = [rel ? t.latest(rel.tag, fmtDate(rel.publishedAt, lang)) : [r.version, r.pushedAt && t.updated(fmtDate(r.pushedAt, lang))].filter(Boolean).join(' · '),
    platforms.length && `${t.platforms}: ${platforms.join(', ')}`, r.language].filter(Boolean).join(' · ');
  const provenanceHtml = rel?.assets?.length
    ? `<div class="provenance">${lang === 'ko' ? '✓ GitHub Actions 오픈소스 자동 빌드' : '✓ Built transparently from open-source via GitHub Actions'}</div>`
    : '';
  const installGuideItems = [];
  if (hasWin && (!algoApp || hasDesktopInstallers)) {
    installGuideItems.push(lang === 'ko'
      ? `<li><strong>Windows ("Windows의 PC 보호 / SmartScreen")</strong> — 무료 오픈소스 배포본으로 유료 EV 코드 서명을 거치지 않아 첫 실행 시 보호 창이 뜰 수 있습니다. 창 안의 <code>추가 정보(More info)</code> → <code>실행(Run anyway)</code>을 누르면 정상 설치·실행됩니다.</li>`
      : `<li><strong>Windows SmartScreen ("Windows protected your PC")</strong> — Free open-source builds without a commercial EV certificate may trigger SmartScreen on first launch. Click <code>More info</code> → <code>Run anyway</code> to proceed.</li>`);
  }
  if (hasMac && (!algoApp || hasDesktopInstallers)) {
    installGuideItems.push(lang === 'ko'
      ? `<li><strong>macOS ("확인되지 않은 개발자 / 열 수 없음")</strong> — <code>시스템 설정 → 개인정보 보호 및 보안</code> 하단에서 <code>확인 없이 열기(Open Anyway)</code>를 누르거나, 터미널에서 <code>xattr -cr /Applications/앱이름.app</code> 실행 후 열 수 있습니다.</li>`
      : `<li><strong>macOS Gatekeeper ("Unidentified developer")</strong> — Open <code>System Settings → Privacy &amp; Security</code> and click <code>Open Anyway</code>, or run <code>xattr -cr /Applications/AppName.app</code> in Terminal.</li>`);
  }
  const installGuideHtml = installGuideItems.length
    ? `<details class="rel-note install-guide" id="install-guide"><summary><span class="rel-tag">${lang === 'ko' ? '🛡 설치·실행 시 보안 경고(SmartScreen / macOS)가 뜰 때 해결 방법' : '🛡 Seeing a Windows SmartScreen or macOS security prompt? (How to open)'}</span></summary><div class="rel-note-body"><ul>${installGuideItems.join('')}</ul></div></details>`
    : '';
  const dlHeading = algoApp ? t.libDownloads : t.downloads;
  const files = rel?.assets?.length ? `<h2 id="downloads">${esc(dlHeading)} · ${esc(rel.tag)}</h2><ul class="files">${rel.assets.map((a) => {
    const disp = a.label || a.name;
    return `<li><a class="btn" href="${esc(a.url)}" data-app="${esc(r.name)}" data-file="${esc(a.name)}" title="${esc(disp)}" rel="nofollow"><span class="l"><span class="fname">${esc(disp)}</span></span><span class="sz">${esc([osOfAsset(a.name), fmtSize(a.size)].filter(Boolean).join(' · '))}</span></a></li>`;
  }).join('')}</ul>${provenanceHtml}${installGuideHtml}`
    : (r.web || algoInstallHtml || algoUsageHtml) ? '' : `<p class="norel">${esc(t.noBuild)}</p>`;
  const changelog = changelogHtml(r, lang);
  // 'Head — body' items show their head in bold.
  const featureItems = featuresFor(r, lang).map((f) => {
    const [head, ...rest] = String(f).split(' — ');
    return rest.length ? `<li><strong>${esc(head)}</strong> — ${esc(rest.join(' — '))}</li>` : `<li>${esc(f)}</li>`;
  });
  const featuresHtml = featureItems.length
    ? `<h2>${esc(t.features)}</h2><ul class="features">${featureItems.join('')}</ul>` : '';
  const gallery = shots.length ? `<h2>${esc(t.shots)}</h2><div class="gallery">${shots.map((s, i) =>
    `<a href="${esc(s)}" target="_blank" rel="noopener"><img src="${esc(s)}" alt="${esc(t.shotAlt(name, i + 1))}" loading="${i ? 'lazy' : 'eager'}"></a>`).join('')}</div>` : '';
  const faqs = faqItemsFor(r, lang);
  const faqHtml = faqs.length
    ? `<section class="faq"><h2 id="faq">${esc(t.faq)}</h2><div class="changelog">${faqs.map((f) =>
        `<details class="rel-note" open><summary><span class="rel-tag">${esc(f.q)}</span></summary><div class="rel-note-body"><p>${esc(f.a)}</p></div></details>`
      ).join('')}</div></section>`
    : '';
  const others = relatedReposFor(r, idx).map((x) => {
    const xn = nameOf(x, lang);
    const xs = loc(x, 'subtitle', lang) || T[lang].kind(x);
    return `<li><a href="${esc(appPath(x, lang))}">${x.icon ? `<img src="${esc(x.icon)}" alt="" loading="lazy">` : `<span class="o-ph">${esc((xn || '?')[0])}</span>`}<span class="o-txt"><span class="o-nm">${esc(xn)}</span><span class="o-sub">${esc(xs)}</span></span></a></li>`;
  }).join('');
  const crumbsLd = algoApp
    ? [
        { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
        { '@type': 'ListItem', position: 2, name: t.algorithms, item: siteUrl + algoHome(lang) },
        { '@type': 'ListItem', position: 3, name, item: siteUrl + path },
      ]
    : webApp
    ? [
        { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
        { '@type': 'ListItem', position: 2, name: t.web, item: siteUrl + webHome(lang) },
        { '@type': 'ListItem', position: 3, name, item: siteUrl + path },
      ]
    : [
        { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
        { '@type': 'ListItem', position: 2, name, item: siteUrl + path },
      ];
  const graph = [
    org,
    website,
    appLd(r, lang),
    { '@type': 'BreadcrumbList', itemListElement: crumbsLd },
    ...(faqs.length ? [{
      '@type': 'FAQPage',
      mainEntity: faqs.map((f) => ({
        '@type': 'Question',
        name: f.q,
        acceptedAnswer: { '@type': 'Answer', text: f.a },
      })),
    }] : []),
  ];
  const bodySections = algoApp
    ? `${algoInstallHtml}${algoDemoHtml}${algoUsageHtml}${files}${gallery}${featuresHtml}${changelog}${faqHtml}`
    : `${gallery}${featuresHtml}${files}${changelog}${faqHtml}`;
  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(path)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({ lang, path, pageTitle, desc: metaDesc, image, alt, keywords: appKeywords })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(title)}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
<style>${style}${APP_CSS}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="home" href="${hubHome(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${hubHome(lang) || './'}"${(webApp || algoApp) ? '' : ' aria-current="section"'}>Apps</a>
      ${webRepos.length ? `<a href="${hubWeb(lang)}"${webApp ? ' aria-current="section"' : ''}>${esc(t.web)}</a>` : ''}
      <a href="${hubAlgo(lang)}"${algoApp ? ' aria-current="section"' : ''}>${esc(t.algorithms)}</a>
      <a href="${thinksHome(lang)}">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(alt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${algoApp ? algoHome(lang) : webApp ? webHome(lang) : (home(lang) || './')}">${esc(algoApp ? t.algorithms : webApp ? t.web : t.allApps)}</a> › ${esc(name)}</nav>
  <main class="app">
    <div class="app-head">${r.icon ? `<img class="app-ico" src="${esc(r.icon)}" alt="${esc(name)}" width="76" height="76">` : `<span class="app-ico ph">${esc((name || '?')[0])}</span>`}<div><h1>${esc(name)}${(() => {
      const rec = recencyMap.get(r.name) || '';
      const uStr = fmtDate(rel ? rel.publishedAt : r.pushedAt, lang);
      const cStr = fmtDate(r.createdAt || (rel ? rel.publishedAt : r.pushedAt), lang);
      if (rec === 'new') return `<span class="rec-badge new"${cStr ? ` title="${esc(cStr)}"` : ''}>${esc(m.recNew)}</span>`;
      if (rec === 'upd') return `<span class="rec-badge upd"${uStr ? ` title="${esc(uStr)}"` : ''}><span class="rec-dot" aria-hidden="true"></span>${esc(m.recUpd)}</span>`;
      return '';
    })()}</h1><p class="kind">${esc(subtitle ? `${subtitle} · ${kindText}` : kindText)}</p></div></div>
    ${desc ? `<p class="lead">${esc(desc)}</p>` : ''}
    <div class="actions">${actions}</div>
    <p class="facts">${esc(facts)}${r.web ? `<span class="dcount" id="webClickBadge" data-app="${esc(r.name)}" hidden></span>` : ''}</p>
    ${bodySections}
    <p class="wip-note"><span>${esc(m.appWipNote)}</span> <button type="button" class="wip-btn" data-contact data-contact-custom data-app="${esc(r.name)}">${esc(m.wipBtn)}</button></p>
    ${others ? (() => {
      const myCols = collectionsByApp.get(r.name.toLowerCase()) || [];
      const myAlts = alternativesByApp.get(r.name.toLowerCase()) || [];
      const pills = [
        ...myCols.map((c) => `<a class="col-pill" href="${esc(colPath(c, lang))}">📂 ${esc(loc(c, 'title', lang))}</a>`),
        ...myAlts.map((a) => `<a class="col-pill alt-link" href="${esc(altPath(a, lang))}">⚖️ ${esc(loc(a, 'title', lang))}</a>`),
      ];
      const colPills = pills.length ? `<div class="col-pills">${pills.join('')}</div>` : '';
      return `<h2>${esc(t.more)}</h2>${colPills}<ul class="others">${others}</ul>`;
    })() : ''}
  </main>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(m.sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact data-app="${esc(r.name)}">${esc(m.contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, alt, !r.external && !webApp && !algoApp ? { name: r.name, tag: rel?.tag || '', publishedAt: rel?.publishedAt || '', assetsCount: rel?.assets?.length || 0 } : null, r.web ? r.name : null)}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

for (let i = 0; i < repos.length; i++) {
  const r = repos[i];
  const appLangs = HUB_LANGS.filter((l) => appHasLang(r, l));
  for (const lang of appLangs) {
    const path = appPath(r, lang);
    await mkdir(`${SITE_DIR}/${path}`, { recursive: true });
    await writeFile(`${SITE_DIR}/${path}index.html`, appPage(r, lang, i));
  }
  pages.push({
    alt: Object.fromEntries(appLangs.map((l) => [l, appPath(r, l)])),
    lastmod: (r.release?.publishedAt || r.pushedAt || generated).slice(0, 10),
    priority: '0.8',
    images: Object.fromEntries(appLangs.map((l) => [l, shotsFor(r, l).slice(0, 5).map(abs)])),
  });
}

// ── 주제별 큐레이션 컬렉션 페이지 (/collections/, /collections/<slug>/, /ko/...) ──
function collectionMembers(c) {
  return (c.apps || []).map((n) => repoByName.get(String(n).toLowerCase())).filter(Boolean);
}

function collectionPage(c, lang) {
  const t = T[lang], msg = ui(lang), path = colPath(c, lang);
  const alt = Object.fromEntries(HUB_LANGS.map((l) => [l, colPath(c, l)]));
  const members = collectionMembers(c);
  const colTitle = loc(c, 'title', lang);
  const subtitle = loc(c, 'subtitle', lang);
  const desc = loc(c, 'description', lang) || subtitle;
  const pageTitle = `${colTitle} | ${title}`;
  const keywords = (lang === 'ko' ? c.keywordsKo : (regional.collections?.[c.slug]?.[lang]?.keywords || c.keywordsEn)) || '';
  const ogRel = `og/col-${c.slug}-${lang}.png`;
  const ogFallback = `og/col-${c.slug}-en.png`;
  const firstShot = members.map((m) => shotsFor(m, lang)[0]).find(Boolean) || '';
  const image = existsSync(`${SITE_DIR}/${ogRel}`) ? siteUrl + ogRel : existsSync(`${SITE_DIR}/${ogFallback}`) ? siteUrl + ogFallback : abs(firstShot) || ogImage;
  const faqs = (lang === 'ko' ? c.faqKo : (lang === 'en' ? c.faqEn : []))?.filter((x) => x && x.q && x.a) || [];
  const webCount = members.filter((m) => m.web).length;
  const dlCount = members.filter((m) => m.release?.assets?.length).length;

  const cards = members.map((m) => {
    const mn = nameOf(m, lang);
    const ms = loc(m, 'subtitle', lang) || t.kind(m);
    const md = loc(m, 'description', lang) || ms;
    const shot = thumbFor(m, lang) || shotsFor(m, lang)[0] || '';
    const href = appPath(m, lang);
    return `<article class="col-card">
      <a class="col-thumb" href="${esc(href)}">${shot ? `<img src="${esc(shot)}" alt="${esc(t.shotAlt(mn, 1))}" loading="lazy">` : `<span class="col-thumb-ph">${esc((mn || '?')[0])}</span>`}</a>
      <div class="col-cbody">
        <div class="col-ctop">${m.icon ? `<img src="${esc(m.icon)}" alt="" loading="lazy">` : `<span class="o-ph">${esc((mn || '?')[0])}</span>`}<div class="col-cttl"><h3><a href="${esc(href)}">${esc(mn)}</a></h3><p>${esc(ms)}</p></div></div>
        <p class="col-cdesc">${esc(md)}</p>
        <div class="col-cacts">
          ${m.web ? `<a class="btn primary" href="${esc(m.web)}" data-app="${esc(m.name)}" data-file="web" target="_blank" rel="noopener">${esc(t.run)}</a>` : ''}
          <a class="btn${m.web ? '' : ' primary'}" href="${esc(href)}">${esc(msg.details)}</a>
        </div>
      </div>
    </article>`;
  }).join('');

  const tblRows = members.map((m) => {
    const mn = nameOf(m, lang);
    const ms = loc(m, 'subtitle', lang) || loc(m, 'description', lang);
    const plats = osList(m).join(', ') || (m.web ? 'Web' : '-');
    const act = m.web
      ? `<a href="${esc(m.web)}" data-app="${esc(m.name)}" data-file="web" target="_blank" rel="noopener">${esc(msg.launch)}</a>`
      : `<a href="${esc(appPath(m, lang))}#downloads">${esc(msg.download)}</a>`;
    return `<tr><td><a href="${esc(appPath(m, lang))}">${esc(mn)}</a></td><td>${esc(ms)}</td><td>${esc(plats)}</td><td>${act}</td></tr>`;
  }).join('');

  const faqHtml = faqs.length
    ? `<section class="faq"><h2 id="faq">${esc(t.faq)}</h2><div class="changelog">${faqs.map((f) =>
        `<details class="rel-note" open><summary><span class="rel-tag">${esc(f.q)}</span></summary><div class="rel-note-body"><p>${esc(f.a)}</p></div></details>`
      ).join('')}</div></section>`
    : '';

  const otherCols = collections.filter((x) => x.slug !== c.slug)
    .map((x) => `<a class="col-pill" href="${esc(colPath(x, lang))}">${esc(loc(x, 'title', lang))}</a>`).join('');

  const graph = [
    org,
    website,
    {
      '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: clip(desc), inLanguage: lang,
      isPartOf: { '@id': siteUrl + '#website' },
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: members.map((m, idx) => ({ '@type': 'ListItem', position: idx + 1, url: siteUrl + appPath(m, lang), name: nameOf(m, lang) })),
      },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
        { '@type': 'ListItem', position: 2, name: t.collections, item: siteUrl + colHome(lang) },
        { '@type': 'ListItem', position: 3, name: colTitle, item: siteUrl + path },
      ],
    },
    ...(faqs.length ? [{
      '@type': 'FAQPage',
      mainEntity: faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
    }] : []),
  ];

  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(path)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({ lang, path, pageTitle, desc: clip(desc), image, alt, keywords })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
<style>${style}${APP_CSS}${COL_CSS}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="home" href="${hubHome(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${hubHome(lang) || './'}">Apps</a>
      ${webRepos.length ? `<a href="${hubWeb(lang)}">${esc(t.web)}</a>` : ''}
      <a href="${hubAlgo(lang)}">${esc(t.algorithms)}</a>
      <a href="${colHome(lang)}" aria-current="section">${esc(t.collections)}</a>
      <a href="${thinksHome(lang)}">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(alt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${hubHome(lang) || './'}">${esc(title)}</a> › <a href="${colHome(lang)}">${esc(t.collections)}</a> › ${esc(colTitle)}</nav>
  <main class="app">
    <section class="col-hero">
      <h1>${esc(colTitle)}</h1>
      <p class="lead">${esc(desc)}</p>
      <div class="col-meta">
        <span class="hero-pill">${esc(msg.freeBadge(members.length))}</span>
        ${webCount ? `<span class="hero-pill">${esc(msg.webBadge(webCount))}</span>` : ''}
        ${dlCount ? `<span class="hero-pill">${esc(msg.dlBadge(dlCount))}</span>` : ''}
      </div>
    </section>
    <div class="col-grid">${cards}</div>
    <h2>${esc(msg.quickCmp)}</h2>
    <div class="col-tbl-wrap"><table class="col-tbl"><thead><tr><th>${esc(msg.colApp)}</th><th>${esc(msg.colFeat)}</th><th>${esc(t.platforms)}</th><th>${esc(msg.colAction)}</th></tr></thead><tbody>${tblRows}</tbody></table></div>
    ${faqHtml}
    ${otherCols ? `<h2>${esc(msg.moreCols)}</h2><div class="col-links">${otherCols}</div>` : ''}
  </main>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(ui(lang).sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact>${esc(ui(lang).contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, alt)}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

function collectionHubPage(lang) {
  const t = T[lang], msg = ui(lang), path = colHome(lang);
  const alt = Object.fromEntries(HUB_LANGS.map((l) => [l, colHome(l)]));
  const pageTitle = `${msg.colHubPageTitle} | ${title}`;
  const desc = msg.colHubDesc;
  const cards = collections.map((c) => {
    const members = collectionMembers(c);
    const ogRel = `og/col-${c.slug}-${lang}.png`;
    const ogFallback = `og/col-${c.slug}-en.png`;
    const thumb = existsSync(`${SITE_DIR}/${ogRel}`)
      ? ogRel
      : existsSync(`${SITE_DIR}/${ogFallback}`)
      ? ogFallback
      : (members.map((m) => thumbFor(m, lang) || shotsFor(m, lang)[0]).find(Boolean) || '');
    return `<a class="col-hub-card" href="${esc(colPath(c, lang))}">
      <div class="col-thumb">${thumb ? `<img src="${esc(thumb)}" alt="${esc(loc(c, 'title', lang))}" loading="lazy">` : `<span class="col-thumb-ph">📂</span>`}</div>
      <div class="col-hub-body">
        <h2>${esc(loc(c, 'title', lang))}</h2>
        <p>${esc(loc(c, 'subtitle', lang))}</p>
        <span class="col-hub-cnt">${esc(msg.exploreCol(members.length))}</span>
      </div>
    </a>`;
  }).join('');
  const graph = [
    org,
    website,
    {
      '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: clip(desc), inLanguage: lang,
      isPartOf: { '@id': siteUrl + '#website' },
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: collections.map((c, idx) => ({ '@type': 'ListItem', position: idx + 1, url: siteUrl + colPath(c, lang), name: loc(c, 'title', lang) })),
      },
    },
  ];
  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(path)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({ lang, path, pageTitle, desc: clip(desc), image: ogImage, alt })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
<style>${style}${APP_CSS}${COL_CSS}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="home" href="${hubHome(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${hubHome(lang) || './'}">Apps</a>
      ${webRepos.length ? `<a href="${hubWeb(lang)}">${esc(t.web)}</a>` : ''}
      <a href="${hubAlgo(lang)}">${esc(t.algorithms)}</a>
      <a href="${colHome(lang)}" aria-current="section">${esc(t.collections)}</a>
      <a href="${thinksHome(lang)}">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(alt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${hubHome(lang) || './'}">${esc(title)}</a> › ${esc(t.collections)}</nav>
  <main class="app">
    <section class="col-hero">
      <h1>${esc(msg.colHubTitle)}</h1>
      <p class="lead">${esc(desc)}</p>
    </section>
    <div class="col-hub-grid">${cards}</div>
    ${alternatives.length ? `<p class="col-meta"><a class="col-pill alt-link" href="${esc(altHome(lang))}">⚖️ ${esc(msg.browseAlts(alternatives.length))}</a></p>` : ''}
  </main>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(ui(lang).sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact>${esc(ui(lang).contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, alt)}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

if (collections.length) {
  const colHubAlt = Object.fromEntries(HUB_LANGS.map((l) => [l, colHome(l)]));
  for (const lang of HUB_LANGS) {
    const hubPath = colHome(lang);
    await mkdir(`${SITE_DIR}/${hubPath}`, { recursive: true });
    await writeFile(`${SITE_DIR}/${hubPath}index.html`, collectionHubPage(lang));
  }
  pages.push({ alt: colHubAlt, lastmod: maxDate([appsLastmod, webLastmod], generated), priority: '0.85' });
  for (const c of collections) {
    for (const lang of HUB_LANGS) {
      const p = colPath(c, lang);
      await mkdir(`${SITE_DIR}/${p}`, { recursive: true });
      await writeFile(`${SITE_DIR}/${p}index.html`, collectionPage(c, lang));
    }
    const members = collectionMembers(c);
    pages.push({
      alt: Object.fromEntries(HUB_LANGS.map((l) => [l, colPath(c, l)])),
      lastmod: maxDate(members.map((r) => r.release?.publishedAt || r.pushedAt), generated),
      priority: '0.85',
    });
  }
}

// ── 무료 대안 비교 페이지 (/alternatives/, /alternatives/<slug>/, /ko/...) ──
function alternativeMembers(a) {
  return (a.apps || []).map((n) => repoByName.get(String(n).toLowerCase())).filter(Boolean);
}

function alternativePage(a, lang) {
  const t = T[lang], msg = ui(lang), path = altPath(a, lang);
  const alt = Object.fromEntries(ALT_LANGS.map((l) => [l, altPath(a, l)]));
  const members = alternativeMembers(a);
  const regAlt = regional.alternatives?.[a.slug]?.[lang] || null;
  const altTitle = regAlt?.title || loc(a, 'title', lang);
  const vs = regAlt?.vs || loc(a, 'vs', lang);
  const subtitle = regAlt?.subtitle || loc(a, 'subtitle', lang);
  const desc = regAlt?.description || loc(a, 'description', lang) || subtitle;
  const pageTitle = `${altTitle} | ${title}`;
  const keywords = regAlt?.keywords || (lang === 'ko' ? a.keywordsKo : a.keywordsEn) || '';
  const ogRel = `og/alt-${a.slug}-${lang}.png`;
  const ogFallback = `og/alt-${a.slug}-en.png`;
  const firstShot = members.map((m) => shotsFor(m, lang)[0]).find(Boolean) || '';
  const image = existsSync(`${SITE_DIR}/${ogRel}`) ? siteUrl + ogRel : existsSync(`${SITE_DIR}/${ogFallback}`) ? siteUrl + ogFallback : abs(firstShot) || ogImage;
  const faqs = (regAlt?.faq || (lang === 'ko' ? a.faqKo : a.faqEn) || []).filter((x) => x && x.q && x.a);
  const rows = Array.isArray(regAlt?.comparisonRows) ? regAlt.comparisonRows : (Array.isArray(a.comparisonRows) ? a.comparisonRows : []);
  const webCount = members.filter((m) => m.web).length;
  const dlCount = members.filter((m) => m.release?.assets?.length).length;

  const cards = members.map((m) => {
    const mn = nameOf(m, lang);
    const ms = loc(m, 'subtitle', lang) || t.kind(m);
    const md = loc(m, 'description', lang) || ms;
    const shot = thumbFor(m, lang) || shotsFor(m, lang)[0] || '';
    const href = appPath(m, lang);
    return `<article class="col-card">
      <a class="col-thumb" href="${esc(href)}">${shot ? `<img src="${esc(shot)}" alt="${esc(t.shotAlt(mn, 1))}" loading="lazy">` : `<span class="col-thumb-ph">${esc((mn || '?')[0])}</span>`}</a>
      <div class="col-cbody">
        <div class="col-ctop">${m.icon ? `<img src="${esc(m.icon)}" alt="" loading="lazy">` : `<span class="o-ph">${esc((mn || '?')[0])}</span>`}<div class="col-cttl"><h3><a href="${esc(href)}">${esc(mn)}</a></h3><p>${esc(ms)}</p></div></div>
        <p class="col-cdesc">${esc(md)}</p>
        <div class="col-cacts">
          ${m.web ? `<a class="btn primary" href="${esc(m.web)}" data-app="${esc(m.name)}" data-file="web" target="_blank" rel="noopener">${esc(t.run)}</a>` : ''}
          <a class="btn${m.web ? '' : ' primary'}" href="${esc(href)}">${esc(msg.details)}</a>
        </div>
      </div>
    </article>`;
  }).join('');

  const cmpHtml = rows.length
    ? `<h2>${esc(msg.cmpTitle(title, vs))}</h2>
      <div class="col-tbl-wrap"><table class="col-tbl alt-tbl"><thead><tr><th>${esc(msg.criteria)}</th><th class="alt-col-ms">${esc(title)}</th><th>${esc(vs)}</th></tr></thead><tbody>${rows.map((row) =>
        `<tr><td>${esc(row.criteria || loc(row, 'criteria', lang))}</td><td class="alt-win">${esc(row.minary || loc(row, 'minary', lang))}</td><td>${esc(row.other || loc(row, 'other', lang))}</td></tr>`
      ).join('')}</tbody></table></div>`
    : '';

  const faqHtml = faqs.length
    ? `<section class="faq"><h2 id="faq">${esc(t.faq)}</h2><div class="changelog">${faqs.map((f) =>
        `<details class="rel-note" open><summary><span class="rel-tag">${esc(f.q)}</span></summary><div class="rel-note-body"><p>${esc(f.a)}</p></div></details>`
      ).join('')}</div></section>`
    : '';

  const otherAlts = alternatives.filter((x) => x.slug !== a.slug)
    .map((x) => `<a class="col-pill alt-link" href="${esc(altPath(x, lang))}">${esc(loc(x, 'title', lang))}</a>`).join('');

  const graph = [
    org,
    website,
    {
      '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: clip(desc), inLanguage: lang,
      isPartOf: { '@id': siteUrl + '#website' },
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: members.map((m, idx) => ({ '@type': 'ListItem', position: idx + 1, url: siteUrl + appPath(m, lang), name: nameOf(m, lang) })),
      },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
        { '@type': 'ListItem', position: 2, name: t.alternatives, item: siteUrl + altHome(lang) },
        { '@type': 'ListItem', position: 3, name: altTitle, item: siteUrl + path },
      ],
    },
    ...(faqs.length ? [{
      '@type': 'FAQPage',
      mainEntity: faqs.map((f) => ({ '@type': 'Question', name: f.q, acceptedAnswer: { '@type': 'Answer', text: f.a } })),
    }] : []),
  ];

  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(path)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({ lang, path, pageTitle, desc: clip(desc), image, alt, keywords })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
<style>${style}${APP_CSS}${COL_CSS}${ALT_CSS}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="home" href="${hubHome(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${hubHome(lang) || './'}">Apps</a>
      ${webRepos.length ? `<a href="${hubWeb(lang)}">${esc(t.web)}</a>` : ''}
      <a href="${hubAlgo(lang)}">${esc(t.algorithms)}</a>
      ${collections.length ? `<a href="${hubCol(lang)}">${esc(t.collections)}</a>` : ''}
      <a href="${altHome(lang)}" aria-current="section">${esc(t.alternatives)}</a>
      <a href="${thinksHome(lang)}">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(alt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${hubHome(lang) || './'}">${esc(title)}</a> › <a href="${altHome(lang)}">${esc(t.alternatives)}</a> › ${esc(altTitle)}</nav>
  <main class="app">
    <section class="col-hero">
      ${vs ? `<span class="alt-vs">⚖️ vs ${esc(vs)}</span>` : ''}
      <h1>${esc(altTitle)}</h1>
      <p class="lead">${esc(desc)}</p>
      <div class="col-meta">
        <span class="hero-pill">${esc(msg.altFreeBadge(members.length))}</span>
        ${webCount ? `<span class="hero-pill">${esc(msg.webBadge(webCount))}</span>` : ''}
        ${dlCount ? `<span class="hero-pill">${esc(msg.dlBadge(dlCount))}</span>` : ''}
      </div>
    </section>
    <div class="col-grid">${cards}</div>
    ${cmpHtml}
    ${faqHtml}
    ${otherAlts ? `<h2>${esc(msg.moreAlts)}</h2><div class="col-links">${otherAlts}${collections.length ? `<a class="col-pill" href="${esc(hubCol(lang))}">📂 ${esc(t.collections)} →</a>` : ''}</div>` : ''}
  </main>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(ui(lang).sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact>${esc(ui(lang).contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, alt)}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

function alternativeHubPage(lang) {
  const t = T[lang], msg = ui(lang), path = altHome(lang);
  const alt = Object.fromEntries(ALT_LANGS.map((l) => [l, altHome(l)]));
  const pageTitle = `${msg.altHubPageTitle} | ${title}`;
  const desc = msg.altHubDesc;
  const cards = alternatives.map((a) => {
    const members = alternativeMembers(a);
    const ogRel = `og/alt-${a.slug}-${lang}.png`;
    const ogFallback = `og/alt-${a.slug}-en.png`;
    const thumb = existsSync(`${SITE_DIR}/${ogRel}`)
      ? ogRel
      : existsSync(`${SITE_DIR}/${ogFallback}`)
      ? ogFallback
      : (members.map((m) => thumbFor(m, lang) || shotsFor(m, lang)[0]).find(Boolean) || '');
    const regAlt = regional.alternatives?.[a.slug]?.[lang] || null;
    const vs = regAlt?.vs || loc(a, 'vs', lang);
    const cTitle = regAlt?.title || loc(a, 'title', lang);
    const cSub = regAlt?.subtitle || loc(a, 'subtitle', lang);
    return `<a class="col-hub-card" href="${esc(altPath(a, lang))}">
      <div class="col-thumb">${thumb ? `<img src="${esc(thumb)}" alt="${esc(cTitle)}" loading="lazy">` : `<span class="col-thumb-ph">⚖️</span>`}</div>
      <div class="col-hub-body">
        ${vs ? `<span class="alt-vs">vs ${esc(vs)}</span>` : ''}
        <h2>${esc(cTitle)}</h2>
        <p>${esc(cSub)}</p>
        <span class="col-hub-cnt">${esc(msg.compareAlt(members.length))}</span>
      </div>
    </a>`;
  }).join('');
  const graph = [
    org,
    website,
    {
      '@type': 'CollectionPage', '@id': siteUrl + path + '#page', url: siteUrl + path, name: pageTitle, description: clip(desc), inLanguage: lang,
      isPartOf: { '@id': siteUrl + '#website' },
      mainEntity: {
        '@type': 'ItemList',
        itemListElement: alternatives.map((a, idx) => ({ '@type': 'ListItem', position: idx + 1, url: siteUrl + altPath(a, lang), name: loc(a, 'title', lang) })),
      },
    },
    {
      '@type': 'BreadcrumbList',
      itemListElement: [
        { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
        { '@type': 'ListItem', position: 2, name: t.alternatives, item: siteUrl + path },
      ],
    },
  ];
  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(path)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({ lang, path, pageTitle, desc: clip(desc), image: ogImage, alt })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
<style>${style}${APP_CSS}${COL_CSS}${ALT_CSS}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="home" href="${hubHome(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${hubHome(lang) || './'}">Apps</a>
      ${webRepos.length ? `<a href="${hubWeb(lang)}">${esc(t.web)}</a>` : ''}
      <a href="${hubAlgo(lang)}">${esc(t.algorithms)}</a>
      ${collections.length ? `<a href="${hubCol(lang)}">${esc(t.collections)}</a>` : ''}
      <a href="${altHome(lang)}" aria-current="section">${esc(t.alternatives)}</a>
      <a href="${thinksHome(lang)}">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(alt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${hubHome(lang) || './'}">${esc(title)}</a> › ${esc(t.alternatives)}</nav>
  <main class="app">
    <section class="col-hero">
      <h1>${esc(msg.altHubTitle)}</h1>
      <p class="lead">${esc(desc)}</p>
    </section>
    <div class="col-hub-grid">${cards}</div>
    ${collections.length ? `<p class="col-meta"><a class="col-pill" href="${esc(hubCol(lang))}">📂 ${esc(msg.browseCols(collections.length))}</a></p>` : ''}
  </main>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(ui(lang).sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact>${esc(ui(lang).contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, alt)}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

if (alternatives.length) {
  const altHubAlt = Object.fromEntries(ALT_LANGS.map((l) => [l, altHome(l)]));
  for (const lang of ALT_LANGS) {
    const hubPath = altHome(lang);
    await mkdir(`${SITE_DIR}/${hubPath}`, { recursive: true });
    await writeFile(`${SITE_DIR}/${hubPath}index.html`, alternativeHubPage(lang));
  }
  pages.push({ alt: altHubAlt, lastmod: maxDate([appsLastmod, webLastmod], generated), priority: '0.85' });
  for (const a of alternatives) {
    for (const lang of ALT_LANGS) {
      const p = altPath(a, lang);
      await mkdir(`${SITE_DIR}/${p}`, { recursive: true });
      await writeFile(`${SITE_DIR}/${p}index.html`, alternativePage(a, lang));
    }
    const members = alternativeMembers(a);
    pages.push({
      alt: Object.fromEntries(ALT_LANGS.map((l) => [l, altPath(a, l)])),
      lastmod: maxDate(members.map((r) => r.release?.publishedAt || r.pushedAt), generated),
      priority: '0.85',
    });
  }
}

// ── Thinks 글 읽기 페이지 (/thinks/<slug>/, /ko/thinks/<slug>/) ──
const POST_CSS = `
  html { scroll-behavior: smooth; }
  .post-layout { padding-bottom: 56px; }
  .post-layout.has-toc { display: grid; grid-template-columns: minmax(0, 740px) 240px; gap: 48px; align-items: start; }
  .article-wrap { max-width: 740px; min-width: 0; }
  .article-head { margin: 8px 0 28px; padding-bottom: 24px; border-bottom: 1px solid var(--border); }
  .article-head h1 { font-size: clamp(26px, 4vw, 34px); line-height: 1.3; letter-spacing: -.02em;
    margin: 0 0 14px; word-break: keep-all; }
  .article-meta { display: flex; flex-wrap: wrap; align-items: center; gap: 8px;
    font-size: 14px; color: var(--muted); }
  .article-tags { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 14px; font-size: 12px; }
  .prose h2, .prose h3, .prose h4 { scroll-margin-top: 24px; }

  /* 목차 — 데스크톱 오른쪽 고정 사이드바 */
  .toc-side { position: sticky; top: 28px; max-height: calc(100vh - 56px); overflow-y: auto;
    padding: 4px 0 4px 16px; border-left: 1px solid var(--border); scrollbar-width: thin; }
  .toc-head { font-size: 12px; font-weight: 700; letter-spacing: .04em; text-transform: uppercase;
    color: var(--muted); margin: 0 0 10px; }
  .toc-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 2px; }
  .toc-link { display: block; padding: 4px 8px; border-radius: 6px; font-size: 13.5px; line-height: 1.45;
    color: var(--muted); text-decoration: none; word-break: keep-all;
    transition: color .15s, background .15s; }
  .toc-link:hover { color: var(--text); background: var(--surface-2); }
  .toc-link.on { color: var(--accent); font-weight: 600; background: var(--accent-soft); }
  .toc-d1 .toc-link { padding-left: 18px; font-size: 13px; }
  .toc-d2 .toc-link { padding-left: 30px; font-size: 12.5px; }

  /* 목차 — 모바일·태블릿 접이식 박스 */
  .toc-mobile { display: none; margin: 0 0 28px; padding: 14px 18px;
    background: var(--surface); border: 1px solid var(--border); border-radius: 12px; }
  .toc-mobile summary { cursor: pointer; font-size: 14px; font-weight: 700; color: var(--text);
    list-style: none; display: flex; align-items: center; justify-content: space-between; }
  .toc-mobile summary::-webkit-details-marker { display: none; }
  .toc-mobile summary::after { content: "▾"; font-size: 12px; color: var(--muted); transition: transform .18s; }
  .toc-mobile[open] summary::after { transform: rotate(180deg); }
  .toc-mobile .toc-list { margin-top: 10px; padding-top: 10px; border-top: 1px solid var(--border); }

  @media (max-width: 1020px) {
    .post-layout.has-toc { display: block; }
    .toc-side { display: none; }
    .toc-mobile { display: block; }
  }

  .post-nav { display: grid; grid-template-columns: repeat(auto-fit, minmax(220px, 1fr)); gap: 12px;
    margin-top: 48px; padding-top: 28px; border-top: 1px solid var(--border); }
  .post-nav a { display: flex; flex-direction: column; gap: 4px; padding: 14px 16px;
    border: 1px solid var(--border); border-radius: 12px; background: var(--surface);
    text-decoration: none; transition: border-color .18s; }
  .post-nav a:hover { border-color: var(--accent); }
  .post-nav .pn-lbl { font-size: 12px; color: var(--muted); }
  .post-nav .pn-ttl { font-size: 15px; font-weight: 600; color: var(--text); line-height: 1.4; }
  .post-nav a.pn-next { text-align: right; }
  .back-link { display: inline-block; margin-top: 28px; font-size: 14px; color: var(--accent); text-decoration: none; }
  .back-link:hover { text-decoration: underline; }

  /* 글 하단 피드백 · 댓글 (comments.js) */
  .comments { margin-top: 48px; padding-top: 32px; border-top: 1px solid var(--border); }
  .cm-head h2 { font-size: 20px; margin: 0 0 6px; display: flex; align-items: center; gap: 8px; }
  .cm-cnt { font: 600 12px "JetBrains Mono", monospace; padding: 2px 8px; border-radius: 999px;
    background: var(--accent-soft); color: var(--accent); }
  .cm-sub { font-size: 14px; color: var(--muted); margin: 0 0 18px; }
  .cm-form { background: var(--surface); border: 1px solid var(--border); border-radius: var(--radius);
    padding: 18px; display: grid; gap: 12px; box-shadow: var(--shadow); }
  .cm-types { display: flex; flex-wrap: wrap; gap: 8px; }
  .cm-type { cursor: pointer; }
  .cm-type input { position: absolute; opacity: 0; pointer-events: none; }
  .cm-type span { display: inline-block; padding: 5px 12px; border-radius: 999px; font-size: 13px;
    border: 1px solid var(--border); background: var(--surface-2); color: var(--muted); transition: all .15s; }
  .cm-type input:checked + span { background: var(--text); color: var(--bg); border-color: var(--text); font-weight: 500; }
  .cm-type input:focus-visible + span { outline: 2px solid var(--accent); outline-offset: 2px; }
  .cm-name, .cm-msg { font: inherit; font-size: 14.5px; color: var(--text); background: var(--bg);
    border: 1px solid var(--border); border-radius: 10px; padding: 10px 12px; width: 100%; }
  .cm-msg { resize: vertical; min-height: 96px; line-height: 1.6; }
  .cm-form .hp { position: absolute; left: -9999px; width: 1px; height: 1px; overflow: hidden; }
  .cm-foot { display: flex; align-items: center; justify-content: space-between; gap: 12px; flex-wrap: wrap; }
  .cm-status { font-size: 13.5px; color: var(--muted); }
  .cm-status.err { color: #d14343; }
  .cm-status.ok { color: var(--ok); }
  .cm-btn { cursor: pointer; font: inherit; font-size: 14px; }
  .cm-btn:disabled { opacity: .6; cursor: progress; }
  .cm-list { display: grid; gap: 12px; margin-top: 20px; }
  .cm-empty { font-size: 14px; color: var(--muted); text-align: center; padding: 24px 0; margin: 0; }
  .cm-item { background: var(--surface); border: 1px solid var(--border); border-radius: 12px; padding: 16px 18px; }
  .cm-meta { display: flex; align-items: center; gap: 8px; flex-wrap: wrap; font-size: 13px; color: var(--muted); margin-bottom: 8px; }
  .cm-author { color: var(--text); font-weight: 600; font-size: 14px; }
  .cm-badge { font-size: 11.5px; padding: 2px 8px; border-radius: 999px; background: var(--surface-2); color: var(--muted); }
  .cm-body { margin: 0; font-size: 14.5px; line-height: 1.65; white-space: pre-wrap; word-break: break-word; }

  /* 단행본 독서 편의 UI (진행률 바 · 글자 크기 · 이어보기) */
  .read-prog { position: fixed; top: 0; left: 0; height: 3px; width: 0; background: var(--accent);
    z-index: 40; pointer-events: none; transition: width .08s linear; }
  .read-tools { display: flex; align-items: center; gap: 6px; margin-top: 14px; flex-wrap: wrap; }
  .read-btn { font: inherit; font-size: 12.5px; padding: 4px 10px; border-radius: 8px; border: 1px solid var(--border);
    background: var(--surface); color: var(--text); cursor: pointer; line-height: 1.3; }
  .read-btn:hover { border-color: var(--accent); color: var(--accent); }
  .read-pct { font: 500 12px "JetBrains Mono", monospace; color: var(--muted); margin-left: auto; }
  .read-resume { display: flex; align-items: center; justify-content: space-between; gap: 10px; flex-wrap: wrap;
    margin: 0 0 20px; padding: 10px 14px; border-radius: 10px; border: 1px solid var(--border);
    background: var(--accent-soft); color: var(--text); font-size: 13.5px; }
  .read-resume[hidden] { display: none; }
  .read-resume-acts { display: flex; align-items: center; gap: 8px; }
  .read-resume .go { font: inherit; font-size: 13px; font-weight: 600; padding: 5px 12px; border-radius: 8px;
    border: 0; background: var(--accent); color: var(--accent-ink); cursor: pointer; }
  .read-resume .x { font: inherit; font-size: 16px; line-height: 1; padding: 4px 8px; border: 0;
    background: none; color: var(--muted); cursor: pointer; }
  .article-wrap .prose { font-size: calc(16px * var(--read-scale, 1)); }
  .ch-start { margin: 20px 0 24px; display: flex; flex-wrap: wrap; gap: 10px; align-items: center; }
  .ch-head { font-size: 18px; margin: 28px 0 12px; }
  .ch-list { list-style: none; margin: 0; padding: 0; display: grid; gap: 10px; }
  .ch-card { display: block; padding: 14px 16px; border: 1px solid var(--border); border-radius: 12px;
    background: var(--surface); text-decoration: none; transition: border-color .18s, background .18s; }
  .ch-card:hover { border-color: var(--accent); background: var(--surface-2); }
  .ch-top { display: flex; align-items: baseline; justify-content: space-between; gap: 10px; flex-wrap: wrap; }
  .ch-ttl { font-size: 15.5px; font-weight: 600; color: var(--text); line-height: 1.4; }
  .ch-meta { font-size: 12px; color: var(--muted); white-space: nowrap; }
  .ch-exc { margin: 6px 0 0; font-size: 13.5px; color: var(--muted); line-height: 1.55; }
  .post-editions { display: flex; flex-wrap: wrap; align-items: center; gap: 6px; margin-top: 12px; font-size: 12.5px; }
  .post-editions-lbl { color: var(--muted); font-weight: 500; margin-right: 2px; }
  .post-ed-pill { display: inline-flex; align-items: center; padding: 3px 10px; border-radius: 999px;
    font-size: 12px; font-weight: 600; border: 1px solid var(--border); background: var(--surface);
    color: var(--text); text-decoration: none; transition: border-color .15s, color .15s, background .15s; }
  .post-ed-pill:hover { border-color: var(--accent); color: var(--accent); }
  .post-ed-pill[aria-current="page"] { background: var(--accent-soft); border-color: var(--accent); color: var(--accent); }
  .post-orig-note { display: inline-flex; align-items: center; padding: 2px 9px; border-radius: 999px;
    font-size: 12px; color: var(--muted); background: var(--surface-2); border: 1px solid var(--border); }
  @media (max-width: 640px) {
    .article-head { margin: 4px 0 20px; padding-bottom: 18px; }
    .article-head h1 { font-size: 24px; }
    .prose { font-size: 15.5px; line-height: 1.78; }
    .article-wrap .prose { font-size: calc(15.5px * var(--read-scale, 1)); }
    .prose pre { padding: 12px 14px; font-size: 12.5px; -webkit-overflow-scrolling: touch; }
    .prose .tbl-wrap { -webkit-overflow-scrolling: touch; }
    .prose blockquote { padding: 10px 14px; }
    .read-tools { gap: 6px; }
    .read-btn { min-height: 36px; padding: 6px 11px; }
    .toc-mobile { padding: 12px 14px; margin-bottom: 20px; }
    .post-nav { grid-template-columns: 1fr; margin-top: 32px; padding-top: 20px; }
    .post-nav a.pn-next { text-align: left; }
    .cm-form { padding: 14px; }
    .cm-name, .cm-msg { font-size: 16px; }
    .cm-type span { padding: 7px 12px; }
    .cm-btn { min-height: 44px; width: 100%; justify-content: center; }
  }
`;

const decodeEntities = (s) =>
  String(s ?? '')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');

function extractToc(rawHtml) {
  const rawItems = [];
  let seq = 0;
  const html = String(rawHtml || '').replace(/<(h[2-4])\b([^>]*)>([\s\S]*?)<\/\1>/gi, (full, tag, attrs, inner) => {
    const text = decodeEntities(inner.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (!text) return full;
    const id = `sec-${++seq}`;
    const level = Number(tag[1]);
    rawItems.push({ id, level, text });
    const cleanedAttrs = attrs.replace(/\s+id\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '');
    return `<${tag.toLowerCase()} id="${id}"${cleanedAttrs}>${inner}</${tag.toLowerCase()}>`;
  });
  const minLevel = rawItems.length ? Math.min(...rawItems.map((x) => x.level)) : 2;
  const toc = rawItems.map((x) => ({ id: x.id, depth: Math.min(2, x.level - minLevel), text: x.text }));
  return { html, toc };
}

const postTocScript = () => `<script>
(() => {
  const links = [...document.querySelectorAll('.toc-side .toc-link')];
  if (!links.length) return;
  const items = links.map((a) => ({ a, el: document.getElementById(a.dataset.id) })).filter((x) => x.el);
  if (!items.length) return;
  let active = null;
  const setOn = (id) => {
    if (active === id) return;
    active = id;
    links.forEach((a) => {
      const on = a.dataset.id === id;
      a.classList.toggle('on', on);
      if (on) a.setAttribute('aria-current', 'location'); else a.removeAttribute('aria-current');
    });
    const cur = links.find((a) => a.dataset.id === id);
    if (cur) cur.scrollIntoView({ block: 'nearest' });
  };
  const update = () => {
    let cur = items[0].el.id;
    const y = window.scrollY + 96;
    for (const it of items) {
      if (it.el.getBoundingClientRect().top + window.scrollY <= y) cur = it.el.id;
      else break;
    }
    setOn(cur);
  };
  let ticking = false;
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; update(); });
  }, { passive: true });
  update();
})();
</script>`;

const postLightboxScript = (closeLabel) => `<script>
(() => {
  const imgs = [...document.querySelectorAll('.prose img')];
  if (!imgs.length) return;
  const lb = document.createElement('div');
  lb.id = 'lb'; lb.hidden = true;
  lb.innerHTML = '<button class="lb-x" aria-label="${esc(closeLabel)}">×</button><img alt="">';
  document.body.appendChild(lb);
  imgs.forEach((im) => im.addEventListener('click', () => {
    lb.querySelector('img').src = im.currentSrc || im.src;
    lb.querySelector('img').alt = im.alt || '';
    lb.hidden = false;
  }));
  lb.addEventListener('click', (e) => { if (e.target === lb || e.target.closest('.lb-x')) lb.hidden = true; });
  document.addEventListener('keydown', (e) => { if (!lb.hidden && e.key === 'Escape') lb.hidden = true; });
})();
</script>`;

const POST_UI = {
  en: {
    readTools: 'Reading tools', fsDecLbl: 'Decrease font size', fsRstLbl: 'Reset font size', fsIncLbl: 'Increase font size',
    fsDecTxt: 'A-', fsIncTxt: 'A+', share: '🔗 Share', readProg: 'Reading progress',
    resumeTpl: 'Resume where you left off ({pct}%)?', resumeBtn: 'Resume', close: 'Close',
    chaptersCount: (n) => `${n} chapters`, startReading: 'Start reading →', chaptersHeading: (n) => `Chapters (${n})`,
    prevChapter: 'Previous chapter', nextChapter: 'Next chapter', bookToc: 'Book contents', allChapters: 'All chapters',
    editionsLbl: 'Languages', origIn: (ln) => `Original in ${ln}`,
  },
  ko: {
    readTools: '읽기 도구', fsDecLbl: '글자 작게', fsRstLbl: '기본 글자 크기', fsIncLbl: '글자 크게',
    fsDecTxt: '가-', fsIncTxt: '가+', share: '🔗 공유', readProg: '읽기 진행률',
    resumeTpl: '마지막으로 읽던 위치({pct}%)가 있습니다.', resumeBtn: '이어보기', close: '닫기',
    chaptersCount: (n) => `총 ${n}장`, startReading: '처음부터 읽기 →', chaptersHeading: (n) => `장별 목차 (${n})`,
    prevChapter: '이전 장', nextChapter: '다음 장', bookToc: '책 목차', allChapters: '전체 목차',
    editionsLbl: '언어판', origIn: (ln) => `${ln} 원문`,
  },
  zh: {
    readTools: '阅读工具', fsDecLbl: '缩小字体', fsRstLbl: '默认字体', fsIncLbl: '放大字体',
    fsDecTxt: 'A-', fsIncTxt: 'A+', share: '🔗 分享', readProg: '阅读进度',
    resumeTpl: '继续从上次阅读的位置（{pct}%）开始？', resumeBtn: '继续阅读', close: '关闭',
    chaptersCount: (n) => `共 ${n} 章`, startReading: '从头开始阅读 →', chaptersHeading: (n) => `章节目录（${n}）`,
    prevChapter: '上一章', nextChapter: '下一章', bookToc: '全书目录', allChapters: '全部章节',
    editionsLbl: '语言版本', origIn: (ln) => `原文语言：${ln}`,
  },
  ru: {
    readTools: 'Инструменты чтения', fsDecLbl: 'Уменьшить шрифт', fsRstLbl: 'Обычный шрифт', fsIncLbl: 'Увеличить шрифт',
    fsDecTxt: 'А-', fsIncTxt: 'А+', share: '🔗 Поделиться', readProg: 'Прогресс чтения',
    resumeTpl: 'Продолжить с места остановки ({pct}%)?', resumeBtn: 'Продолжить', close: 'Закрыть',
    chaptersCount: (n) => `Глав: ${n}`, startReading: 'Начать чтение →', chaptersHeading: (n) => `Содержание (${n})`,
    prevChapter: 'Предыдущая глава', nextChapter: 'Следующая глава', bookToc: 'Оглавление', allChapters: 'Все главы',
    editionsLbl: 'Языки', origIn: (ln) => `Оригинал: ${ln}`,
  },
  es: {
    readTools: 'Herramientas de lectura', fsDecLbl: 'Reducir fuente', fsRstLbl: 'Tamaño predeterminado', fsIncLbl: 'Aumentar fuente',
    fsDecTxt: 'A-', fsIncTxt: 'A+', share: '🔗 Compartir', readProg: 'Progreso de lectura',
    resumeTpl: '¿Continuar donde lo dejaste ({pct}%)?', resumeBtn: 'Continuar', close: 'Cerrar',
    chaptersCount: (n) => `${n} capítulos`, startReading: 'Empezar a leer →', chaptersHeading: (n) => `Capítulos (${n})`,
    prevChapter: 'Capítulo anterior', nextChapter: 'Siguiente capítulo', bookToc: 'Índice del libro', allChapters: 'Todos los capítulos',
    editionsLbl: 'Idiomas', origIn: (ln) => `Original en ${ln}`,
  },
  pt: {
    readTools: 'Ferramentas de leitura', fsDecLbl: 'Diminuir fonte', fsRstLbl: 'Tamanho padrão', fsIncLbl: 'Aumentar fonte',
    fsDecTxt: 'A-', fsIncTxt: 'A+', share: '🔗 Compartilhar', readProg: 'Progresso da leitura',
    resumeTpl: 'Continuar de onde você parou ({pct}%)?', resumeBtn: 'Continuar', close: 'Fechar',
    chaptersCount: (n) => `${n} capítulos`, startReading: 'Começar a ler →', chaptersHeading: (n) => `Capítulos (${n})`,
    prevChapter: 'Capítulo anterior', nextChapter: 'Próximo capítulo', bookToc: 'Sumário do livro', allChapters: 'Todos os capítulos',
    editionsLbl: 'Idiomas', origIn: (ln) => `Original em ${ln}`,
  },
};
const postUi = (lang) => POST_UI[lang] || POST_UI.en;

const editionsBarHtml = (p, lang, realAlt) => {
  const pu = postUi(lang);
  const postLang = postLangOf(p);
  const realEntries = HUB_LANGS.filter((l) => realAlt && realAlt[l]).map((l) => [l, realAlt[l]]);
  const hasMulti = realEntries.length > 1;
  const origNote = lang !== postLang
    ? `<span class="post-orig-note">${esc(pu.origIn(LANG_FULL[postLang] || postLang.toUpperCase()))}</span>`
    : '';
  if (!hasMulti && !origNote) return '';
  if (!hasMulti) return `<div class="post-editions">${origNote}</div>`;
  return `<div class="post-editions" aria-label="${esc(pu.editionsLbl)}"><span class="post-editions-lbl">${esc(pu.editionsLbl)}</span>${realEntries.map(([l, href]) =>
    `<a class="post-ed-pill" href="${esc(href)}" hreflang="${esc(HREFLANG[l] || l)}"${l === postLang ? ' aria-current="page"' : ''}>${esc(LANG_LABEL[l] || l.toUpperCase())}</a>`
  ).join('')}${origNote}</div>`;
};

const postReaderScript = (slug, lang) => `<script>
(() => {
  const prose = document.querySelector('.article-wrap .prose');
  const bar = document.getElementById('readProg');
  const pctEl = document.getElementById('readPct');
  const dec = document.getElementById('fsDec');
  const rst = document.getElementById('fsRst');
  const inc = document.getElementById('fsInc');
  const resBox = document.getElementById('readResume');
  if (!prose) return;

  const SCALE_KEY = 'mh-font-scale';
  const POS_KEY = 'mh-read-pos:' + ${JSON.stringify(slug)};
  const RESUME_TPL = ${JSON.stringify(postUi(lang).resumeTpl)};
  const MIN = 0.85, MAX = 1.4, STEP = 0.1;
  let scale = 1;
  try {
    const s = parseFloat(localStorage.getItem(SCALE_KEY));
    if (s >= MIN && s <= MAX) scale = Math.round(s * 100) / 100;
  } catch {}
  const applyScale = (v) => {
    scale = Math.max(MIN, Math.min(MAX, Math.round(v * 100) / 100));
    prose.style.setProperty('--read-scale', String(scale));
    if (rst) rst.textContent = Math.round(scale * 100) + '%';
    try { localStorage.setItem(SCALE_KEY, String(scale)); } catch {}
  };
  applyScale(scale);
  if (dec) dec.addEventListener('click', () => applyScale(scale - STEP));
  if (rst) rst.addEventListener('click', () => applyScale(1));
  if (inc) inc.addEventListener('click', () => applyScale(scale + STEP));

  const getRatio = () => {
    const rect = prose.getBoundingClientRect();
    const top = rect.top + window.scrollY;
    const span = Math.max(1, prose.offsetHeight - window.innerHeight * 0.6);
    return Math.max(0, Math.min(1, (window.scrollY - top) / span));
  };

  // 이전 읽기 위치 복원 배너 (해시 링크로 직접 들어온 경우는 제외)
  try {
    const saved = JSON.parse(localStorage.getItem(POS_KEY) || 'null');
    if (resBox && !location.hash && saved && saved.r >= 0.05 && saved.r <= 0.96) {
      const p = Math.round(saved.r * 100);
      const txt = resBox.querySelector('.rr-txt');
      if (txt) txt.textContent = RESUME_TPL.replace('{pct}', String(p));
      resBox.hidden = false;
      resBox.querySelector('.go')?.addEventListener('click', () => {
        const top = prose.getBoundingClientRect().top + window.scrollY;
        const span = Math.max(1, prose.offsetHeight - window.innerHeight * 0.6);
        window.scrollTo({ top: Math.max(0, top + span * saved.r), behavior: 'smooth' });
        resBox.hidden = true;
      });
      resBox.querySelector('.x')?.addEventListener('click', () => { resBox.hidden = true; });
    }
  } catch {}

  let ticking = false, saveTimer = 0;
  const update = () => {
    const r = getRatio();
    const p = Math.round(r * 100);
    if (bar) bar.style.width = p + '%';
    if (pctEl) pctEl.textContent = p + '%';
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => {
      try {
        if (r >= 0.04 && r <= 0.97) localStorage.setItem(POS_KEY, JSON.stringify({ r: Math.round(r * 1000) / 1000, t: Date.now() }));
        else if (r > 0.97) localStorage.removeItem(POS_KEY);
      } catch {}
    }, 500);
  };
  window.addEventListener('scroll', () => {
    if (ticking) return;
    ticking = true;
    requestAnimationFrame(() => { ticking = false; update(); });
  }, { passive: true });
  update();
})();
</script>`;

const SYSTEM_FONTS = new Set([
  'arial', 'georgia', 'times new roman', 'times', 'verdana', 'tahoma', 'trebuchet ms',
  'courier new', 'courier', 'comic sans ms', 'impact', 'calibri', 'cambria', 'helvetica',
  'segoe ui', 'malgun gothic', '맑은 고딕', 'gulim', '굴림', 'dotum', '돋움', 'batang', '바탕',
  'gungsuh', '궁서', 'apple sd gothic neo', 'sans-serif', 'serif', 'monospace',
  'noto sans kr', 'jetbrains mono',
]);
const MULTI_WEIGHT_GFONTS = new Set([
  'noto serif kr', 'nanum myeongjo', 'nanum gothic', 'gowun batang', 'hahmlet',
  'ibm plex sans kr', 'gothic a1', 'merriweather', 'lora', 'playfair display',
  'roboto', 'roboto serif', 'roboto slab', 'open sans', 'lato', 'montserrat',
  'source serif 4', 'source sans 3', 'pt serif', 'eb garamond', 'libre baskerville',
  'inter', 'crimson pro', 'spectral', 'bitter', 'nunito', 'raleway', 'poppins',
  'oswald', 'ubuntu', 'lexend', 'cormorant garamond', 'work sans', 'dm sans', 'plus jakarta sans',
]);
const safeFontName = (f) => {
  const s = String(f || '').trim().replace(/\s+/g, ' ');
  return s && s.length <= 60 && /^[a-zA-Z0-9\s\-_가-힣]+$/.test(s) ? s : '';
};
const postFontStack = (font) => {
  const f = safeFontName(font);
  if (!f) return '';
  const isSerif = /serif|myeongjo|batang|명조|바탕|garamond|georgia|baskerville|lora|merriweather|song myung|hahmlet|times|cambria/i.test(f);
  const fallback = isSerif ? '"Noto Serif KR", Georgia, serif' : '"Noto Sans KR", system-ui, -apple-system, sans-serif';
  return `'${f}', ${fallback}`;
};
const FONT_ALIASES = {
  'noto serif cjk kr': 'Noto Serif KR',
  'noto sans cjk kr': 'Noto Sans KR',
};
const postFontLinks = (fonts) => {
  const list = [...new Set((fonts || []).map(safeFontName).filter(Boolean).map((f) => FONT_ALIASES[f.toLowerCase()] || f))];
  return list
    .filter((f) => !SYSTEM_FONTS.has(f.toLowerCase()) && !/[가-힣]/.test(f))
    .map((f) => {
      const param = encodeURIComponent(f).replace(/%20/g, '+');
      const w = MULTI_WEIGHT_GFONTS.has(f.toLowerCase()) ? ':wght@400;700' : '';
      return `<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${param}${w}&display=swap" media="print" onload="this.media='all'"><noscript><link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=${param}${w}&display=swap"></noscript>`;
    })
    .join('\n');
};

function buildPostAlts(p) {
  const groupObj = postGroups.get(p.group || p.slug) || { editionsByLang: { [postLangOf(p)]: p }, list: [p] };
  const realAlt = {};
  for (const l of HUB_LANGS) {
    if (groupObj.editionsByLang[l]) realAlt[l] = postPathUrl(groupObj.editionsByLang[l], l);
  }
  const swAlt = {};
  for (const l of HUB_LANGS) {
    const target = groupObj.editionsByLang[l] || pickEditionForLang(groupObj, l);
    swAlt[l] = postPathUrl(target, l);
  }
  return { realAlt, swAlt };
}

function buildChapterAlts(p, chIdx, bookBySlug) {
  const groupObj = postGroups.get(p.group || p.slug) || { editionsByLang: { [postLangOf(p)]: p }, list: [p] };
  const realAlt = {};
  for (const l of HUB_LANGS) {
    const sib = groupObj.editionsByLang[l];
    const sibCh = sib ? bookBySlug.get(sib.slug)?.chapters?.[chIdx] : null;
    if (sib && sibCh) realAlt[l] = chapterPathUrl(sib, sibCh, l);
  }
  const swAlt = {};
  for (const l of HUB_LANGS) {
    const target = groupObj.editionsByLang[l] || pickEditionForLang(groupObj, l);
    const tCh = bookBySlug.get(target.slug)?.chapters?.[chIdx];
    swAlt[l] = tCh ? chapterPathUrl(target, tCh, l) : postPathUrl(target, l);
  }
  return { realAlt, swAlt };
}

function postPage(p, lang, prepared) {
  const t = T[lang];
  const pu = postUi(lang);
  const pathUrl = postPathUrl(p, lang);
  const pathDisk = postPathDisk(p, lang);
  const { realAlt, swAlt } = buildPostAlts(p);
  const pageTitle = `${p.title} · ${t.thinks} | ${title}`;
  const desc = clip(p.excerpt || p.title);
  const imgOk = (u) => /\.(png|jpe?g|gif|webp)(\?|$)/i.test(u || '');
  const image = (imgOk(p.cover) ? abs(p.cover) : '') || ogImage;
  const extraMeta = [
    p.publishedAt && `<meta property="article:published_time" content="${esc(p.publishedAt)}">`,
    p.updatedAt && `<meta property="article:modified_time" content="${esc(p.updatedAt)}">`,
  ].filter(Boolean);

  const pubDay = p.publishedAt ? p.publishedAt.slice(0, 10) : '';
  const updDay = p.updatedAt ? p.updatedAt.slice(0, 10) : '';
  const metaParts = [
    p.publishedAt && `<time datetime="${esc(p.publishedAt)}">${esc(fmtDate(p.publishedAt, lang))}</time>`,
    updDay && pubDay && updDay > pubDay && `<span>${esc(t.postUpdated(fmtDate(p.updatedAt, lang)))}</span>`,
    p.pageCount && `<span>${esc(t.pages(p.pageCount))}</span>`,
    p.readingMinutes && `<span>${esc(t.readMin(p.readingMinutes))}</span>`,
  ].filter(Boolean).join(' · ');

  const tagsHtml = (p.tags || []).length
    ? `<div class="article-tags">${p.tags.map((tg) => `<span class="tag">${esc(tg)}</span>`).join('')}</div>`
    : '';
  const editionsHtml = editionsBarHtml(p, lang, realAlt);

  const { html: bodyHtml, toc } = prepared;
  const hasToc = toc.length > 0;
  // <base href> 가 있으므로 앵커 링크는 현재 페이지 경로를 앞에 붙여 홈으로 튀지 않게 한다
  const tocItemsHtml = toc
    .map((item) => `<li class="toc-d${item.depth}"><a class="toc-link" href="${esc(pathUrl)}#${item.id}" data-id="${item.id}">${esc(item.text)}</a></li>`)
    .join('');
  const tocMobileHtml = hasToc
    ? `<details class="toc-mobile"${toc.length <= 8 ? ' open' : ''}><summary>${esc(t.toc)} (${toc.length})</summary><ul class="toc-list">${tocItemsHtml}</ul></details>`
    : '';
  const tocSideHtml = hasToc
    ? `<aside class="toc-side" aria-label="${esc(t.toc)}"><p class="toc-head">${esc(t.toc)}</p><ul class="toc-list">${tocItemsHtml}</ul></aside>`
    : '';

  // 최신순 그룹 정렬 기준으로 이전 글(더 오래된 작품) / 다음 글(더 최신 작품) 연결
  const langPosts = postsForLang(lang);
  const gIdx = langPosts.findIndex((x) => (x.group || x.slug) === (p.group || p.slug));
  const prev = gIdx !== -1 ? (langPosts[gIdx + 1] || null) : null;
  const next = gIdx !== -1 ? (langPosts[gIdx - 1] || null) : null;
  const navHtml = (prev || next)
    ? `<nav class="post-nav" aria-label="Post navigation">
        ${prev ? `<a href="${esc(postPathUrl(prev, lang))}"><span class="pn-lbl">← ${esc(t.prevPost)}</span><span class="pn-ttl">${esc(prev.title)}</span></a>` : '<span></span>'}
        ${next ? `<a class="pn-next" href="${esc(postPathUrl(next, lang))}"><span class="pn-lbl">${esc(t.nextPost)} →</span><span class="pn-ttl">${esc(next.title)}</span></a>` : ''}
      </nav>`
    : '';

  const postLang = postLangOf(p);
  const canonicalPath = postPathUrl(p, postLang);
  const isCanonical = lang === postLang;
  const hasMultiEditions = Object.keys(realAlt).length > 1;
  const robots = isCanonical ? 'index, follow, max-image-preview:large' : 'noindex, follow';
  const fontStack = postFontStack(p.font);
  const extraFontLinks = postFontLinks([p.font, ...(p.fonts || [])]);
  const fontCss = fontStack
    ? `\n  .article-wrap article { --post-font: ${fontStack}; }\n  .article-wrap article .article-head h1, .article-wrap article .prose { font-family: var(--post-font); }`
    : '';

  const blogLd = {
    '@type': 'BlogPosting',
    '@id': siteUrl + canonicalPath + '#post',
    headline: p.title,
    description: desc,
    url: siteUrl + canonicalPath,
    mainEntityOfPage: siteUrl + canonicalPath,
    datePublished: p.publishedAt || undefined,
    dateModified: p.updatedAt || p.publishedAt || undefined,
    image: image,
    articleSection: p.tags?.[0] || undefined,
    keywords: (p.tags || []).length ? p.tags.join(', ') : undefined,
    wordCount: p.wordCount || undefined,
    timeRequired: p.readingMinutes ? `PT${p.readingMinutes}M` : undefined,
    author: { '@id': siteUrl + '#org' },
    publisher: { '@id': siteUrl + '#org' },
    inLanguage: HREFLANG[postLang] || postLang,
  };
  const graph = [org, website, blogLd, {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
      { '@type': 'ListItem', position: 2, name: t.thinks, item: siteUrl + thinksHome(lang) },
      { '@type': 'ListItem', position: 3, name: p.title, item: siteUrl + canonicalPath },
    ],
  }];

  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(pathDisk)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({
    lang: isCanonical ? postLang : lang, path: pathUrl, canonicalPath, pageTitle, desc, image, type: 'article',
    alt: realAlt, robots, includeHreflang: isCanonical && hasMultiEditions, keywords: (p.tags || []).join(', '), extraMeta,
  })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(title)}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
${extraFontLinks}
<style>${style}${APP_CSS}${POST_CSS}${fontCss}</style>
</head>
<body>
<div class="read-prog" id="readProg" aria-hidden="true"></div>
<div class="wrap">
  <header class="top">
    <a class="home" href="${home(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${home(lang) || './'}">Apps</a>
      ${webRepos.length ? `<a href="${webHome(lang)}">${esc(t.web)}</a>` : ''}
      <a href="${algoHome(lang)}">${esc(t.algorithms)}</a>
      <a href="${thinksHome(lang)}" aria-current="section">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(swAlt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${thinksHome(lang)}">${esc(t.thinks)}</a> › ${esc(p.title)}</nav>
  <div class="post-layout${hasToc ? ' has-toc' : ''}">
    <main class="article-wrap">
      <article lang="${HREFLANG[postLang] || postLang}">
        <div class="article-head">
          <h1>${esc(p.title)}</h1>
          ${metaParts ? `<div class="article-meta">${metaParts}</div>` : ''}
          ${tagsHtml}
          ${editionsHtml}
          <div class="read-tools" aria-label="${esc(pu.readTools)}">
            <button type="button" class="read-btn" id="fsDec" aria-label="${esc(pu.fsDecLbl)}">${esc(pu.fsDecTxt)}</button>
            <button type="button" class="read-btn" id="fsRst" aria-label="${esc(pu.fsRstLbl)}">100%</button>
            <button type="button" class="read-btn" id="fsInc" aria-label="${esc(pu.fsIncLbl)}">${esc(pu.fsIncTxt)}</button>
            <button type="button" class="read-btn" data-share="${esc(siteUrl + canonicalPath)}">${esc(pu.share)}</button>
            <span class="read-pct" id="readPct" aria-label="${esc(pu.readProg)}">0%</span>
          </div>
        </div>
        <div class="read-resume" id="readResume" hidden>
          <span class="rr-txt"></span>
          <span class="read-resume-acts">
            <button type="button" class="go">${esc(pu.resumeBtn)}</button>
            <button type="button" class="x" aria-label="${esc(pu.close)}">×</button>
          </span>
        </div>
        ${tocMobileHtml}
        <div class="prose">${bodyHtml}</div>
      </article>
      ${commentsApi ? `<section class="comments" id="comments" data-api="${esc(commentsApi)}" data-slug="${esc(p.slug)}" data-title="${esc(p.title)}"></section>` : ''}
      ${navHtml}
      <a class="back-link" href="${thinksHome(lang)}">${esc(t.backToThinks)}</a>
    </main>
    ${tocSideHtml}
  </div>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(ui(lang).sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact>${esc(ui(lang).contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, swAlt, null, null, { slug: p.slug, part: 'post' })}
${hasToc ? postTocScript() : ''}
${postLightboxScript(pu.close)}
${postReaderScript(p.slug, lang)}
${commentsApi ? `<script src="comments.js?v=${ver}" defer></script>` : ''}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

const CHAPTER_RE = /^(?:(?:서론|결론|에필로그|프롤로그|제\s*\d+\s*[장편부]|부록(?:\s*[A-Za-z0-9가-힣]+)?)|(?:Prologue|Epilogue|Introduction|Conclusion|Chapter\s+[0-9IVXLCDM]+|Part\s+[0-9IVXLCDM]+|Appendix(?:\s+[A-Za-z0-9]+)?)|(?:序言|序章|前言|导言|结语|尾声|后记|第\s*[0-9一二三四五六七八九十百零〇]+\s*[章篇节節部回]|附录(?:\s*[A-Za-z0-9一二三四五六七八九十]+)?)|(?:Введение|Пролог|Эпилог|Заключение|Глава\s+[0-9IVXLCDM]+|Часть\s+[0-9IVXLCDM]+|Приложение(?:\s+[A-Za-zА-Яа-я0-9]+)?)|(?:Pr[oó]logo|Ep[ií]logo|Introducci[oó]n|Introdu[cç][aã]o|Conclusi[oó]n|Conclus[aã]o|Cap[ií]tulo\s+[0-9IVXLCDM]+|Parte\s+[0-9IVXLCDM]+|Ap[eéê]ndice(?:\s+[A-Za-z0-9]+)?))(?=$|[\s:：.·—\-–()[\]「『])/i;
const chapterPathDisk = (p, ch, lang) => `${postPathDisk(p, lang)}${ch.slug}/`;
const chapterPathUrl = (p, ch, lang) => `${postPathUrl(p, lang)}${ch.slug}/`;

// 장(Chapter)이 4개 이상인 단행본은 목차 허브(/thinks/<slug>/) + 장별 개별 페이지(/thinks/<slug>/ch-01/…)로 분할
function splitPostChapters(rawHtml) {
  const html = String(rawHtml || '');
  const matches = [];
  const h2Re = /<h2\b[^>]*>([\s\S]*?)<\/h2>/gi;
  let m;
  while ((m = h2Re.exec(html)) !== null) {
    const text = decodeEntities(m[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    if (CHAPTER_RE.test(text)) {
      matches.push({ index: m.index, end: m.index + m[0].length, title: text });
    }
  }
  if (matches.length < 4) return null;

  let preamble = html.slice(0, matches[0].index).trim();
  // 원문 앞부분에 단순 텍스트 '차례'/'Contents' 등 블록이 있으면 중복 목차를 피하기 위해 그 이전(표지/부제)만 남김
  const tocMark = preamble.search(/<p[^>]*>\s*(?:<span[^>]*>\s*)?(?:<strong[^>]*>\s*)?(?:차례|목차|Contents|Table of Contents|目录|Содержание|Contenido|Índice|Sumário)\s*(?:<\/strong>\s*)?(?:<\/span>\s*)?<\/p>/i);
  if (tocMark !== -1) preamble = preamble.slice(0, tocMark).trim();

  const chapters = matches.map((cur, i) => {
    const nextStart = i + 1 < matches.length ? matches[i + 1].index : html.length;
    const body = html.slice(cur.end, nextStart).trim();
    const paras = [...body.matchAll(/<p\b[^>]*>([\s\S]*?)<\/p>/gi)]
      .map((pm) => decodeEntities(pm[1].replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim())
      .filter((t) => t.length >= 12);
    const plain = decodeEntities(body.replace(/<[^>]+>/g, ' ')).replace(/\s+/g, ' ').trim();
    const excerpt = clip(paras.slice(0, 2).join(' ') || plain, 155);
    const readMin = Math.max(1, Math.round(plain.length / 500));
    return {
      num: i + 1,
      slug: `ch-${String(i + 1).padStart(2, '0')}`,
      title: cur.title,
      excerpt,
      readMin,
      html: body,
    };
  });
  return { preamble, chapters };
}

function bookHubPage(p, lang, book) {
  const t = T[lang];
  const pu = postUi(lang);
  const pathUrl = postPathUrl(p, lang);
  const pathDisk = postPathDisk(p, lang);
  const { realAlt, swAlt } = buildPostAlts(p);
  const pageTitle = `${p.title} · ${t.thinks} | ${title}`;
  const desc = clip(p.excerpt || `${p.title} — ${book.chapters.map((c) => c.title).slice(0, 3).join(', ')}`);
  const imgOk = (u) => /\.(png|jpe?g|gif|webp)(\?|$)/i.test(u || '');
  const image = (imgOk(p.cover) ? abs(p.cover) : '') || ogImage;
  const extraMeta = [
    p.publishedAt && `<meta property="article:published_time" content="${esc(p.publishedAt)}">`,
    p.updatedAt && `<meta property="article:modified_time" content="${esc(p.updatedAt)}">`,
  ].filter(Boolean);

  const pubDay = p.publishedAt ? p.publishedAt.slice(0, 10) : '';
  const updDay = p.updatedAt ? p.updatedAt.slice(0, 10) : '';
  const chCountLabel = pu.chaptersCount(book.chapters.length);
  const metaParts = [
    p.publishedAt && `<time datetime="${esc(p.publishedAt)}">${esc(fmtDate(p.publishedAt, lang))}</time>`,
    updDay && pubDay && updDay > pubDay && `<span>${esc(t.postUpdated(fmtDate(p.updatedAt, lang)))}</span>`,
    `<span>${esc(chCountLabel)}</span>`,
    p.pageCount && `<span>${esc(t.pages(p.pageCount))}</span>`,
    p.readingMinutes && `<span>${esc(t.readMin(p.readingMinutes))}</span>`,
  ].filter(Boolean).join(' · ');

  const tagsHtml = (p.tags || []).length
    ? `<div class="article-tags">${p.tags.map((tg) => `<span class="tag">${esc(tg)}</span>`).join('')}</div>`
    : '';
  const editionsHtml = editionsBarHtml(p, lang, realAlt);

  const postLang = postLangOf(p);
  const canonicalPath = postPathUrl(p, postLang);
  const isCanonical = lang === postLang;
  const hasMultiEditions = Object.keys(realAlt).length > 1;
  const robots = isCanonical ? 'index, follow, max-image-preview:large' : 'noindex, follow';
  const fontStack = postFontStack(p.font);
  const extraFontLinks = postFontLinks([p.font, ...(p.fonts || [])]);
  const fontCss = fontStack
    ? `\n  .article-wrap article { --post-font: ${fontStack}; }\n  .article-wrap article .article-head h1, .article-wrap article .prose { font-family: var(--post-font); }`
    : '';

  const firstChUrl = chapterPathUrl(p, book.chapters[0], lang);
  const chaptersHtml = book.chapters.map((ch) => `<li>
    <a class="ch-card" href="${esc(chapterPathUrl(p, ch, lang))}">
      <div class="ch-top">
        <span class="ch-ttl">${esc(ch.title)}</span>
        <span class="ch-meta">${esc(t.readMin(ch.readMin))}</span>
      </div>
      ${ch.excerpt ? `<p class="ch-exc">${esc(ch.excerpt)}</p>` : ''}
    </a>
  </li>`).join('\n');

  const langPosts = postsForLang(lang);
  const gIdx = langPosts.findIndex((x) => (x.group || x.slug) === (p.group || p.slug));
  const prev = gIdx !== -1 ? (langPosts[gIdx + 1] || null) : null;
  const next = gIdx !== -1 ? (langPosts[gIdx - 1] || null) : null;
  const navHtml = (prev || next)
    ? `<nav class="post-nav" aria-label="Post navigation">
        ${prev ? `<a href="${esc(postPathUrl(prev, lang))}"><span class="pn-lbl">← ${esc(t.prevPost)}</span><span class="pn-ttl">${esc(prev.title)}</span></a>` : '<span></span>'}
        ${next ? `<a class="pn-next" href="${esc(postPathUrl(next, lang))}"><span class="pn-lbl">${esc(t.nextPost)} →</span><span class="pn-ttl">${esc(next.title)}</span></a>` : ''}
      </nav>`
    : '';

  const bookLd = {
    '@type': 'Book',
    '@id': siteUrl + canonicalPath + '#book',
    name: p.title,
    description: desc,
    url: siteUrl + canonicalPath,
    datePublished: p.publishedAt || undefined,
    dateModified: p.updatedAt || p.publishedAt || undefined,
    image,
    numberOfPages: p.pageCount || undefined,
    inLanguage: HREFLANG[postLang] || postLang,
    author: { '@id': siteUrl + '#org' },
    publisher: { '@id': siteUrl + '#org' },
    hasPart: book.chapters.map((ch) => ({
      '@type': 'Chapter',
      position: ch.num,
      name: ch.title,
      url: siteUrl + chapterPathUrl(p, ch, postLang),
    })),
  };
  const graph = [org, website, bookLd, {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
      { '@type': 'ListItem', position: 2, name: t.thinks, item: siteUrl + thinksHome(lang) },
      { '@type': 'ListItem', position: 3, name: p.title, item: siteUrl + canonicalPath },
    ],
  }];

  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(pathDisk)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({
    lang: isCanonical ? postLang : lang, path: pathUrl, canonicalPath, pageTitle, desc, image, type: 'article',
    alt: realAlt, robots, includeHreflang: isCanonical && hasMultiEditions, keywords: (p.tags || []).join(', '), extraMeta,
  })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(title)}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
${extraFontLinks}
<style>${style}${APP_CSS}${POST_CSS}${fontCss}</style>
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="home" href="${home(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${home(lang) || './'}">Apps</a>
      ${webRepos.length ? `<a href="${webHome(lang)}">${esc(t.web)}</a>` : ''}
      <a href="${algoHome(lang)}">${esc(t.algorithms)}</a>
      <a href="${thinksHome(lang)}" aria-current="section">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(swAlt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${thinksHome(lang)}">${esc(t.thinks)}</a> › ${esc(p.title)}</nav>
  <div class="post-layout">
    <main class="article-wrap">
      <article lang="${HREFLANG[postLang] || postLang}">
        <div class="article-head">
          <h1>${esc(p.title)}</h1>
          ${metaParts ? `<div class="article-meta">${metaParts}</div>` : ''}
          ${tagsHtml}
          ${editionsHtml}
        </div>
        ${book.preamble ? `<div class="prose">${book.preamble}</div>` : ''}
        <div class="ch-start">
          <a class="btn primary" href="${esc(firstChUrl)}"><span class="l">${esc(pu.startReading)}</span><span class="sz">${esc(book.chapters[0].title)}</span></a>
          <button type="button" class="btn share-act" data-share="${esc(siteUrl + canonicalPath)}"><span class="l">${esc(pu.share)}</span></button>
        </div>
        <h2 class="ch-head">${esc(pu.chaptersHeading(book.chapters.length))}</h2>
        <ol class="ch-list">${chaptersHtml}</ol>
      </article>
      ${commentsApi ? `<section class="comments" id="comments" data-api="${esc(commentsApi)}" data-slug="${esc(p.slug)}" data-title="${esc(p.title)}"></section>` : ''}
      ${navHtml}
      <a class="back-link" href="${thinksHome(lang)}">${esc(t.backToThinks)}</a>
    </main>
  </div>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(ui(lang).sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact>${esc(ui(lang).contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, swAlt, null, null, { slug: p.slug, part: 'toc' })}
${postLightboxScript(pu.close)}
${commentsApi ? `<script src="comments.js?v=${ver}" defer></script>` : ''}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

function chapterPage(p, book, chIdx, lang, prepared, bookBySlug) {
  const t = T[lang];
  const pu = postUi(lang);
  const ch = book.chapters[chIdx];
  const pathUrl = chapterPathUrl(p, ch, lang);
  const pathDisk = chapterPathDisk(p, ch, lang);
  const { realAlt, swAlt } = buildChapterAlts(p, chIdx, bookBySlug);
  const pageTitle = `${ch.title} — ${p.title} | ${title}`;
  const desc = clip(ch.excerpt || `${p.title} · ${ch.title}`);
  const imgOk = (u) => /\.(png|jpe?g|gif|webp)(\?|$)/i.test(u || '');
  const image = (imgOk(p.cover) ? abs(p.cover) : '') || ogImage;
  const extraMeta = [
    p.publishedAt && `<meta property="article:published_time" content="${esc(p.publishedAt)}">`,
    p.updatedAt && `<meta property="article:modified_time" content="${esc(p.updatedAt)}">`,
  ].filter(Boolean);

  const metaParts = [
    `<span>${esc(`${ch.num} / ${book.chapters.length}`)}</span>`,
    `<span>${esc(t.readMin(ch.readMin))}</span>`,
    p.publishedAt && `<time datetime="${esc(p.publishedAt)}">${esc(fmtDate(p.publishedAt, lang))}</time>`,
  ].filter(Boolean).join(' · ');
  const editionsHtml = editionsBarHtml(p, lang, realAlt);

  const { html: bodyHtml, toc } = prepared;
  const hasToc = toc.length > 0;
  const tocItemsHtml = toc
    .map((item) => `<li class="toc-d${item.depth}"><a class="toc-link" href="${esc(pathUrl)}#${item.id}" data-id="${item.id}">${esc(item.text)}</a></li>`)
    .join('');
  const tocMobileHtml = hasToc
    ? `<details class="toc-mobile"${toc.length <= 8 ? ' open' : ''}><summary>${esc(t.toc)} (${toc.length})</summary><ul class="toc-list">${tocItemsHtml}</ul></details>`
    : '';
  const tocSideHtml = hasToc
    ? `<aside class="toc-side" aria-label="${esc(t.toc)}"><p class="toc-head">${esc(t.toc)}</p><ul class="toc-list">${tocItemsHtml}</ul></aside>`
    : '';

  const prevCh = book.chapters[chIdx - 1] || null;
  const nextCh = book.chapters[chIdx + 1] || null;
  const navHtml = `<nav class="post-nav" aria-label="Chapter navigation">
    ${prevCh ? `<a href="${esc(chapterPathUrl(p, prevCh, lang))}"><span class="pn-lbl">← ${esc(pu.prevChapter)}</span><span class="pn-ttl">${esc(prevCh.title)}</span></a>` : `<a href="${esc(postPathUrl(p, lang))}"><span class="pn-lbl">← ${esc(pu.bookToc)}</span><span class="pn-ttl">${esc(p.title)}</span></a>`}
    ${nextCh ? `<a class="pn-next" href="${esc(chapterPathUrl(p, nextCh, lang))}"><span class="pn-lbl">${esc(pu.nextChapter)} →</span><span class="pn-ttl">${esc(nextCh.title)}</span></a>` : `<a class="pn-next" href="${esc(postPathUrl(p, lang))}"><span class="pn-lbl">${esc(pu.allChapters)} →</span><span class="pn-ttl">${esc(p.title)}</span></a>`}
  </nav>`;

  const postLang = postLangOf(p);
  const canonicalPath = chapterPathUrl(p, ch, postLang);
  const bookCanonical = postPathUrl(p, postLang);
  const isCanonical = lang === postLang;
  const hasMultiEditions = Object.keys(realAlt).length > 1;
  const robots = isCanonical ? 'index, follow, max-image-preview:large' : 'noindex, follow';
  const fontStack = postFontStack(p.font);
  const extraFontLinks = postFontLinks([p.font, ...(p.fonts || [])]);
  const fontCss = fontStack
    ? `\n  .article-wrap article { --post-font: ${fontStack}; }\n  .article-wrap article .article-head h1, .article-wrap article .prose { font-family: var(--post-font); }`
    : '';

  const chLd = {
    '@type': 'Article',
    '@id': siteUrl + canonicalPath + '#chapter',
    headline: ch.title,
    description: desc,
    url: siteUrl + canonicalPath,
    mainEntityOfPage: siteUrl + canonicalPath,
    datePublished: p.publishedAt || undefined,
    dateModified: p.updatedAt || p.publishedAt || undefined,
    image,
    timeRequired: `PT${ch.readMin}M`,
    inLanguage: HREFLANG[postLang] || postLang,
    author: { '@id': siteUrl + '#org' },
    publisher: { '@id': siteUrl + '#org' },
    isPartOf: { '@type': 'Book', '@id': siteUrl + bookCanonical + '#book', name: p.title, url: siteUrl + bookCanonical },
  };
  const graph = [org, website, chLd, {
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: title, item: siteUrl + home(lang) },
      { '@type': 'ListItem', position: 2, name: t.thinks, item: siteUrl + thinksHome(lang) },
      { '@type': 'ListItem', position: 3, name: p.title, item: siteUrl + bookCanonical },
      { '@type': 'ListItem', position: 4, name: ch.title, item: siteUrl + canonicalPath },
    ],
  }];

  return `<!doctype html>
<html lang="${HREFLANG[lang] || lang}">
<head>
<meta charset="utf-8">
<base href="${baseFor(pathDisk)}">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
${headTags({
    lang: isCanonical ? postLang : lang, path: pathUrl, canonicalPath, pageTitle, desc, image, type: 'article',
    alt: realAlt, robots, includeHreflang: isCanonical && hasMultiEditions, keywords: [p.title, ch.title, ...(p.tags || [])].join(', '), extraMeta,
  })}
${ld({ '@context': 'https://schema.org', '@graph': graph })}
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/webp" href="logo.webp">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
<link rel="apple-touch-icon" href="apple-touch-icon.png">
<link rel="manifest" href="manifest.webmanifest">
<meta name="apple-mobile-web-app-capable" content="yes">
<meta name="apple-mobile-web-app-title" content="${esc(title)}">
<meta name="apple-mobile-web-app-status-bar-style" content="default">
${FONTS_LINK_HTML}
${THEME_INIT_SCRIPT}
${extraFontLinks}
<style>${style}${APP_CSS}${POST_CSS}${fontCss}</style>
</head>
<body>
<div class="read-prog" id="readProg" aria-hidden="true"></div>
<div class="wrap">
  <header class="top">
    <a class="home" href="${home(lang) || './'}"><img class="logo" src="logo.webp" alt="" width="32" height="32">${esc(title)}</a>
    <nav class="top-nav" aria-label="Sections">
      <a href="${home(lang) || './'}">Apps</a>
      ${webRepos.length ? `<a href="${webHome(lang)}">${esc(t.web)}</a>` : ''}
      <a href="${algoHome(lang)}">${esc(t.algorithms)}</a>
      <a href="${thinksHome(lang)}" aria-current="section">${esc(t.thinks)}</a>
    </nav>
    <div class="top-r">${THEME_BTN_HTML(lang)}${langSwHtml(swAlt, lang)}</div>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb"><a href="${thinksHome(lang)}">${esc(t.thinks)}</a> › <a href="${esc(postPathUrl(p, lang))}">${esc(p.title)}</a> › ${esc(ch.title)}</nav>
  <div class="post-layout${hasToc ? ' has-toc' : ''}">
    <main class="article-wrap">
      <article lang="${HREFLANG[postLang] || postLang}">
        <div class="article-head">
          <h1>${esc(ch.title)}</h1>
          <div class="article-meta">${metaParts}</div>
          ${editionsHtml}
          <div class="read-tools" aria-label="${esc(pu.readTools)}">
            <button type="button" class="read-btn" id="fsDec" aria-label="${esc(pu.fsDecLbl)}">${esc(pu.fsDecTxt)}</button>
            <button type="button" class="read-btn" id="fsRst" aria-label="${esc(pu.fsRstLbl)}">100%</button>
            <button type="button" class="read-btn" id="fsInc" aria-label="${esc(pu.fsIncLbl)}">${esc(pu.fsIncTxt)}</button>
            <button type="button" class="read-btn" data-share="${esc(siteUrl + canonicalPath)}">${esc(pu.share)}</button>
            <span class="read-pct" id="readPct" aria-label="${esc(pu.readProg)}">0%</span>
          </div>
        </div>
        <div class="read-resume" id="readResume" hidden>
          <span class="rr-txt"></span>
          <span class="read-resume-acts">
            <button type="button" class="go">${esc(pu.resumeBtn)}</button>
            <button type="button" class="x" aria-label="${esc(pu.close)}">×</button>
          </span>
        </div>
        ${tocMobileHtml}
        <div class="prose">${bodyHtml}</div>
      </article>
      ${commentsApi ? `<section class="comments" id="comments" data-api="${esc(commentsApi)}" data-slug="${esc(p.slug)}" data-title="${esc(`${p.title} · ${ch.title}`)}"></section>` : ''}
      ${navHtml}
      <a class="back-link" href="${esc(postPathUrl(p, lang))}">← ${esc(p.title)} (${esc(pu.allChapters)})</a>
    </main>
    ${tocSideHtml}
  </div>
  <footer>
    <span></span>
    <span class="foot-r"><a class="sponsor-btn" href="${esc(sponsorUrl)}" target="_blank" rel="noopener"><span class="hrt" aria-hidden="true">♥</span><span>${esc(ui(lang).sponsor)}</span></a>
    <a class="contact-link" href="rss.xml" target="_blank" rel="noopener" title="RSS Feed">RSS</a>
    <button type="button" class="contact-link" data-contact>${esc(ui(lang).contact)}</button>
    <span class="credit">Produced with <a href="https://claude.ai" target="_blank" rel="noopener">Claude</a> and <a href="https://gemini.google.com" target="_blank" rel="noopener">Gemini</a></span></span>
  </footer>
</div>
${appScript(lang, swAlt, null, null, { slug: p.slug, part: ch.slug })}
${hasToc ? postTocScript() : ''}
${postLightboxScript(pu.close)}
${postReaderScript(`${p.slug}/${ch.slug}`, lang)}
${commentsApi ? `<script src="comments.js?v=${ver}" defer></script>` : ''}
<script src="contact.js?v=${ver}" defer></script>
</body>
</html>
`;
}

let totalTocHeadings = 0;
let totalChapters = 0;
const postChaptersMap = new Map();
const bookBySlug = new Map();
for (const p of posts) {
  const book = splitPostChapters(p.html || '');
  bookBySlug.set(p.slug, book);
  if (book) {
    postChaptersMap.set(p.slug, book.chapters);
    totalChapters += book.chapters.length;
  }
}

for (const p of posts) {
  const book = bookBySlug.get(p.slug);
  if (book) {
    for (const lang of HUB_LANGS) {
      const dirPath = postPathDisk(p, lang);
      await mkdir(`${SITE_DIR}/${dirPath}`, { recursive: true });
      await writeFile(`${SITE_DIR}/${dirPath}index.html`, bookHubPage(p, lang, book));
    }
    for (let c = 0; c < book.chapters.length; c++) {
      const ch = book.chapters[c];
      const chPrepared = extractToc(ch.html);
      totalTocHeadings += chPrepared.toc.length;
      for (const lang of HUB_LANGS) {
        const chDir = chapterPathDisk(p, ch, lang);
        await mkdir(`${SITE_DIR}/${chDir}`, { recursive: true });
        await writeFile(`${SITE_DIR}/${chDir}index.html`, chapterPage(p, book, c, lang, chPrepared, bookBySlug));
      }
    }
  } else {
    const prepared = extractToc(p.html || '');
    totalTocHeadings += prepared.toc.length;
    for (const lang of HUB_LANGS) {
      const dirPath = postPathDisk(p, lang);
      await mkdir(`${SITE_DIR}/${dirPath}`, { recursive: true });
      await writeFile(`${SITE_DIR}/${dirPath}index.html`, postPage(p, lang, prepared));
    }
  }
}

// 그룹 단위로 sitemap.xml 엔트리 1회씩 생성 (다국어 번역본은 hreflang 묶음, 단일 언어는 singleLang)
for (const g of postGroups.values()) {
  const realPostAlt = {};
  const postImages = {};
  let maxChCount = 0;
  for (const l of HUB_LANGS) {
    const sib = g.editionsByLang[l];
    if (!sib) continue;
    realPostAlt[l] = postPathUrl(sib, l);
    if (sib.cover) postImages[l] = [abs(sib.cover)];
    const sibBook = bookBySlug.get(sib.slug);
    if (sibBook) maxChCount = Math.max(maxChCount, sibBook.chapters.length);
  }
  const groupLastmod = maxDate(g.list.map((x) => x.updatedAt || x.publishedAt), thinksGenerated);
  const altLangs = Object.keys(realPostAlt);
  if (altLangs.length > 1) {
    pages.push({
      alt: realPostAlt,
      xDefault: realPostAlt.en || realPostAlt[altLangs[0]],
      lastmod: groupLastmod,
      priority: '0.8',
      images: Object.keys(postImages).length ? postImages : undefined,
    });
  } else if (altLangs.length === 1) {
    const onlyL = altLangs[0];
    pages.push({
      singleLang: onlyL,
      loc: realPostAlt[onlyL],
      lastmod: groupLastmod,
      priority: '0.8',
      images: postImages[onlyL] ? { [onlyL]: postImages[onlyL] } : undefined,
    });
  }
  for (let c = 0; c < maxChCount; c++) {
    const realChAlt = {};
    for (const l of HUB_LANGS) {
      const sib = g.editionsByLang[l];
      const ch = sib ? bookBySlug.get(sib.slug)?.chapters?.[c] : null;
      if (sib && ch) realChAlt[l] = chapterPathUrl(sib, ch, l);
    }
    const chLangs = Object.keys(realChAlt);
    if (chLangs.length > 1) {
      pages.push({
        alt: realChAlt,
        xDefault: realChAlt.en || realChAlt[chLangs[0]],
        lastmod: groupLastmod,
        priority: '0.7',
      });
    } else if (chLangs.length === 1) {
      const onlyL = chLangs[0];
      pages.push({
        singleLang: onlyL,
        loc: realChAlt[onlyL],
        lastmod: groupLastmod,
        priority: '0.7',
      });
    }
  }
}

// ── 통합 웹 앱 호스팅 (/webapps/<slug>/): 네이티브 번들은 유지, 나머지는 풀-뷰포트 무크롬 셸 생성 ──
const isWebappImg = (u) => /\.(png|jpe?g|gif|webp)(\?|$)/i.test(u || '');
let nativeWebapps = 0;
let framedWebapps = 0;
for (const r of repos) {
  if (!r.web) continue;
  const slug = slugOf(r.name);
  const wp = webappPath(r);
  const dir = `${SITE_DIR}/${wp}`;
  const lastmod = (r.release?.publishedAt || r.pushedAt || data.generatedAt || new Date().toISOString()).slice(0, 10);
  if (existsSync(`${dir}index.html`)) {
    nativeWebapps++;
  } else if (r.webOrigin) {
    await mkdir(dir, { recursive: true });
    const dName = nameOf(r, 'en');
    const desc = clip(loc(r, 'description', 'en') || loc(r, 'subtitle', 'en') || dName, 160);
    const ogRel = `og/${slug}-en.png`;
    const thumbRel = `thumbs/${slug}.webp`;
    const shot0 = (shotsFor(r, 'en') || [])[0] || '';
    const img = existsSync(`${SITE_DIR}/${ogRel}`) ? `${siteUrl}${ogRel}`
      : existsSync(`${SITE_DIR}/${thumbRel}`) ? `${siteUrl}${thumbRel}`
      : (isWebappImg(shot0) ? abs(shot0) : ogImage);
    const canon = `${siteUrl}${wp}`;
    const shell = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover">
<title>${esc(dName)} — ${esc(title)}</title>
<meta name="description" content="${esc(desc)}">
<link rel="canonical" href="${esc(canon)}">
<link rel="icon" type="image/svg+xml" href="../../logo.svg">
<link rel="icon" type="image/png" sizes="32x32" href="../../favicon-32.png">
<meta property="og:type" content="website">
<meta property="og:site_name" content="${esc(title)}">
<meta property="og:title" content="${esc(dName)} — ${esc(title)}">
<meta property="og:description" content="${esc(desc)}">
<meta property="og:url" content="${esc(canon)}">
<meta property="og:image" content="${esc(img)}">
<meta name="twitter:card" content="summary_large_image">
<meta name="twitter:title" content="${esc(dName)} — ${esc(title)}">
<meta name="twitter:description" content="${esc(desc)}">
<meta name="twitter:image" content="${esc(img)}">
<style>
  html, body { margin: 0; padding: 0; width: 100%; height: 100%; height: 100dvh; overflow: hidden; background: #0b0e18; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; color: #e2e8f0; }
  iframe { display: block; width: 100%; height: 100%; height: 100dvh; border: 0; background: #0b0e18; }
  .loader { position: fixed; inset: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 14px; background: #0b0e18; transition: opacity .35s ease; z-index: 10; }
  .loader.done { opacity: 0; pointer-events: none; }
  .spin { width: 32px; height: 32px; border: 3px solid rgba(255,255,255,.16); border-top-color: #6b8cff; border-radius: 50%; animation: sp .8s linear infinite; }
  @keyframes sp { to { transform: rotate(360deg); } }
  .lbl { font-size: 13px; color: #94a3b8; }
  .fb { display: none; margin-top: 6px; padding: 8px 14px; border-radius: 8px; border: 1px solid rgba(255,255,255,.22); color: #f8fafc; background: rgba(255,255,255,.08); font-size: 13px; text-decoration: none; }
  .fb:hover { background: rgba(255,255,255,.16); }
  .fb.show { display: inline-flex; }
</style>
</head>
<body>
<div class="loader" id="loader" aria-live="polite">
  <div class="spin" aria-hidden="true"></div>
  <div class="lbl">${esc(dName)}…</div>
  <a class="fb" id="fb" href="${esc(r.webOrigin)}" rel="noopener">Open directly ↗</a>
</div>
<iframe id="appFrame" src="${esc(r.webOrigin)}" title="${esc(dName)}" allow="fullscreen; autoplay; geolocation; clipboard-read; clipboard-write; accelerometer; gyroscope; magnetometer; xr-spatial-tracking; web-share" allowfullscreen referrerpolicy="no-referrer-when-downgrade"></iframe>
<script>
(() => {
  const loader = document.getElementById('loader');
  const frame = document.getElementById('appFrame');
  const fb = document.getElementById('fb');
  let loaded = false;
  const done = () => { loaded = true; loader.classList.add('done'); setTimeout(() => loader.remove(), 400); };
  frame.addEventListener('load', done, { once: true });
  setTimeout(() => { if (!loaded) fb.classList.add('show'); }, 12000);
})();
</script>
</body>
</html>
`;
    await writeFile(`${dir}index.html`, shell);
    framedWebapps++;
  } else {
    continue;
  }
  // 대소문자 섞인 저장소 이름(Dotty, DoNotDisturb 등) 호환 리다이렉트
  if (r.name !== slug && /^[a-zA-Z0-9._-]+$/.test(r.name)) {
    const aliasDir = `${SITE_DIR}/webapps/${r.name}/`;
    await mkdir(aliasDir, { recursive: true });
    await writeFile(`${aliasDir}index.html`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="refresh" content="0;url=../${slug}/">
<link rel="canonical" href="${esc(siteUrl + wp)}">
<script>location.replace('../${slug}/' + location.search + location.hash);</script>
<title>Redirecting…</title>
</head>
<body><a href="../${slug}/">Continue to ${esc(nameOf(r, 'en'))}</a></body>
</html>
`);
  }
  pages.push({ singleLang: 'en', loc: wp, lastmod, priority: '0.8' });
}

// ── sitemap.xml (다국어 페이지는 hreflang 묶음, 단일 언어 글은 대표 URL 1개만) / robots.txt ──
const urlEntries = pages.flatMap((p) => {
  if (p.singleLang) {
    return [`  <url>
    <loc>${esc(siteUrl + p.loc)}</loc>
    <lastmod>${p.lastmod}</lastmod>
    <priority>${p.priority}</priority>${(p.images?.[p.singleLang] || []).map((u) => `
    <image:image><image:loc>${esc(u)}</image:loc></image:image>`).join('')}
  </url>`];
  }
  const pLangs = Object.keys(p.alt);
  const xDef = p.alt.en !== undefined ? p.alt.en : (p.xDefault !== undefined ? p.xDefault : p.alt[pLangs[0]]);
  return pLangs.map((lang) => `  <url>
    <loc>${esc(siteUrl + p.alt[lang])}</loc>
${pLangs.map((l) => `    <xhtml:link rel="alternate" hreflang="${HREFLANG[l] || l}" href="${esc(siteUrl + p.alt[l])}"/>`).join('\n')}
    <xhtml:link rel="alternate" hreflang="x-default" href="${esc(siteUrl + xDef)}"/>
    <lastmod>${p.lastmod}</lastmod>
    <priority>${p.priority}</priority>${(p.images?.[lang] || []).map((u) => `
    <image:image><image:loc>${esc(u)}</image:loc></image:image>`).join('')}
  </url>`);
});
await writeFile(`${SITE_DIR}/sitemap.xml`,
  `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" xmlns:xhtml="http://www.w3.org/1999/xhtml" xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">\n${urlEntries.join('\n')}\n</urlset>\n`);
await writeFile(`${SITE_DIR}/robots.txt`, `User-agent: *\nAllow: /\n\nSitemap: ${siteUrl}sitemap.xml\n`);

// ── 다국어 RSS 2.0 피드 (/rss.xml, /rss-en.xml, /ko/rss.xml, /zh/rss.xml, /ru/rss.xml, /es/rss.xml, /pt/rss.xml) ──
const RSS_LANG_TAG = { en: 'en', ko: 'ko', zh: 'zh-Hans', ru: 'ru', es: 'es', pt: 'pt' };
const RSS_CHANNEL_SUFFIX = { en: ' (EN)', ko: ' (KO)', zh: ' (中文)', ru: ' (RU)', es: ' (ES)', pt: ' (PT)' };
const buildRssItems = ({ lang, includeThinks = false }) => {
  const thinkSource = includeThinks === 'native'
    ? posts.filter((p) => postLangOf(p) === lang)
    : includeThinks
    ? postsForLang(lang)
    : [];
  const thinkItems = thinkSource.map((p) => ({
    title: p.title,
    link: siteUrl + postCanonicalPath(p),
    guid: siteUrl + postCanonicalPath(p),
    pubDate: new Date(p.publishedAt || thinksFull.generatedAt || Date.now()),
    desc: p.excerpt || p.title,
    categories: ['Thinks', ...(p.tags || [])],
  }));
  const appItems = repos.map((r) => {
    const isReg = lang !== 'en' && lang !== 'ko';
    const useLang = isReg ? (appHasLang(r, lang) ? lang : 'en') : lang;
    const reg = isReg ? regAppOf(r, lang) : null;
    const appTitle = reg?.displayName || nameOf(r, useLang);
    const sub = reg?.subtitle || loc(r, 'subtitle', useLang);
    const desc = reg?.description || loc(r, 'description', useLang) || loc(r, 'description', 'en') || appTitle;
    const linkPath = appPath(r, useLang);
    return {
      title: `${appTitle}${sub ? ` — ${sub}` : ''}`,
      link: siteUrl + linkPath,
      guid: `${siteUrl}${linkPath}#${r.release?.tag || 'latest'}`,
      pubDate: new Date(r.release?.publishedAt || r.pushedAt || data.generatedAt || Date.now()),
      desc,
      categories: [isAlgoApp(r) ? 'Algorithms' : 'Apps', ...(r.topics || []).slice(0, 4)],
    };
  });
  return [...thinkItems, ...appItems].sort((a, b) => b.pubDate - a.pubDate).slice(0, 50);
};
const buildRssXml = ({ lang, selfPath, includeThinks = false, channelTitle = title }) => {
  const items = buildRssItems({ lang, includeThinks });
  const regSite = (lang !== 'en' && lang !== 'ko') ? regional.site?.[lang] : null;
  const channelDesc = regSite?.tagline || loc(cfg, 'tagline', lang) || loc(cfg, 'tagline', 'en') || title;
  const homePath = lang === 'en' ? '' : `${lang}/`;
  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
<channel>
  <title>${esc(channelTitle)}</title>
  <link>${esc(siteUrl + homePath)}</link>
  <description>${esc(channelDesc)}</description>
  <language>${RSS_LANG_TAG[lang] || lang}</language>
  <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
  <atom:link href="${esc(siteUrl + selfPath)}" rel="self" type="application/rss+xml"/>
${items.map((it) => `  <item>
    <title>${esc(it.title)}</title>
    <link>${esc(it.link)}</link>
    <guid isPermaLink="${it.guid === it.link ? 'true' : 'false'}">${esc(it.guid)}</guid>
    <pubDate>${it.pubDate.toUTCString()}</pubDate>
    <description>${esc(it.desc)}</description>${it.categories.map((c) => `
    <category>${esc(c)}</category>`).join('')}
  </item>`).join('\n')}
</channel>
</rss>
`;
  return { xml, count: items.length };
};

const rssOutputs = [
  { file: 'rss.xml', lang: 'ko', includeThinks: true, channelTitle: title },
  { file: 'rss-en.xml', lang: 'en', includeThinks: true, channelTitle: `${title}${RSS_CHANNEL_SUFFIX.en}` },
  { file: 'ko/rss.xml', lang: 'ko', includeThinks: true, channelTitle: `${title}${RSS_CHANNEL_SUFFIX.ko}` },
  { file: 'zh/rss.xml', lang: 'zh', includeThinks: 'native', channelTitle: `${title}${RSS_CHANNEL_SUFFIX.zh}` },
  { file: 'ru/rss.xml', lang: 'ru', includeThinks: 'native', channelTitle: `${title}${RSS_CHANNEL_SUFFIX.ru}` },
  { file: 'es/rss.xml', lang: 'es', includeThinks: 'native', channelTitle: `${title}${RSS_CHANNEL_SUFFIX.es}` },
  { file: 'pt/rss.xml', lang: 'pt', includeThinks: 'native', channelTitle: `${title}${RSS_CHANNEL_SUFFIX.pt}` },
];
let rssItems = { length: 0 };
for (const out of rssOutputs) {
  const { xml, count } = buildRssXml({ lang: out.lang, selfPath: out.file, includeThinks: out.includeThinks, channelTitle: out.channelTitle });
  if (out.file.includes('/')) {
    await mkdir(`${SITE_DIR}/${out.file.split('/').slice(0, -1).join('/')}`, { recursive: true });
  }
  await writeFile(`${SITE_DIR}/${out.file}`, xml);
  if (out.file === 'rss.xml') rssItems = { length: count };
}

// ── AI 검색(GEO)용 /llms.txt ──
const llmsLines = [
  `# ${title}`,
  '',
  `> ${loc(cfg, 'tagline', 'en')}`,
  `> ${loc(cfg, 'tagline', 'ko')}`,
  '',
  `- Site (EN): ${siteUrl}`,
  `- Site (KO): ${siteUrl}ko/`,
  `- Site (ZH-Hans): ${siteUrl}zh/`,
  `- Site (RU): ${siteUrl}ru/`,
  `- Site (ES): ${siteUrl}es/`,
  `- Site (PT): ${siteUrl}pt/`,
  ...(webRepos.length ? [`- Web apps (EN/KO/ZH/RU/ES/PT): ${siteUrl}web/ · ${siteUrl}ko/web/ · ${siteUrl}zh/web/ · ${siteUrl}ru/web/ · ${siteUrl}es/web/ · ${siteUrl}pt/web/`] : []),
  ...(algoRepos.length ? [`- Algorithms (EN/KO/ZH/RU/ES/PT): ${siteUrl}algorithms/ · ${siteUrl}ko/algorithms/ · ${siteUrl}zh/algorithms/ · ${siteUrl}ru/algorithms/ · ${siteUrl}es/algorithms/ · ${siteUrl}pt/algorithms/`] : []),
  ...(collections.length ? [`- Collections (EN/KO/ZH/RU/ES/PT): ${siteUrl}collections/ · ${siteUrl}ko/collections/ · ${siteUrl}zh/collections/ · ${siteUrl}ru/collections/ · ${siteUrl}es/collections/ · ${siteUrl}pt/collections/`] : []),
  ...(alternatives.length ? [`- Free Alternatives (EN/KO/ZH/RU/ES/PT/VI/ID): ${siteUrl}alternatives/ · ${siteUrl}ko/alternatives/ · ${siteUrl}zh/alternatives/ · ${siteUrl}ru/alternatives/ · ${siteUrl}es/alternatives/ · ${siteUrl}pt/alternatives/ · ${siteUrl}vi/alternatives/ · ${siteUrl}id/alternatives/`] : []),
  `- Thinks (EN/KO/ZH/RU/ES/PT): ${siteUrl}thinks/ · ${siteUrl}ko/thinks/ · ${siteUrl}zh/thinks/ · ${siteUrl}ru/thinks/ · ${siteUrl}es/thinks/ · ${siteUrl}pt/thinks/`,
  `- Sitemap: ${siteUrl}sitemap.xml`,
  `- RSS Feeds: ${siteUrl}rss.xml · ${siteUrl}rss-en.xml · ${siteUrl}ko/rss.xml · ${siteUrl}zh/rss.xml · ${siteUrl}ru/rss.xml · ${siteUrl}es/rss.xml · ${siteUrl}pt/rss.xml`,
  `- Direct Web App URLs: ${siteUrl}webapps/<app-slug>/ (${nativeWebapps + framedWebapps} unified apps)`,
  '',
  ...(collections.length ? [
    '## Collections',
    '',
    ...collections.map((c) => [
      `### ${loc(c, 'title', 'en')} (${loc(c, 'title', 'ko')})`,
      `- EN: ${siteUrl}${colPath(c, 'en')}`,
      `- KO: ${siteUrl}${colPath(c, 'ko')}`,
      `- Summary (EN): ${loc(c, 'subtitle', 'en')}`,
      `- 요약 (KO): ${loc(c, 'subtitle', 'ko')}`,
      `- Apps (${collectionMembers(c).length}): ${collectionMembers(c).map((m) => m.name).join(', ')}`,
      '',
    ].join('\n')),
  ] : []),
  ...(alternatives.length ? [
    '## Free Alternatives',
    '',
    ...alternatives.map((a) => [
      `### ${loc(a, 'title', 'en')} (${loc(a, 'title', 'ko')})`,
      `- vs: ${loc(a, 'vs', 'en')}`,
      `- EN: ${siteUrl}${altPath(a, 'en')}`,
      `- KO: ${siteUrl}${altPath(a, 'ko')}`,
      `- Summary (EN): ${loc(a, 'subtitle', 'en')}`,
      `- 요약 (KO): ${loc(a, 'subtitle', 'ko')}`,
      `- Apps (${alternativeMembers(a).length}): ${alternativeMembers(a).map((m) => m.name).join(', ')}`,
      '',
    ].join('\n')),
  ] : []),
  '## Apps',
  '',
  ...repos.map((r) => {
    const subEn = loc(r, 'subtitle', 'en');
    const subKo = loc(r, 'subtitle', 'ko');
    const descEn = loc(r, 'description', 'en');
    const descKo = loc(r, 'description', 'ko');
    const os = osList(r).join(', ');
    return [
      `### ${nameOf(r, 'en')}${nameOf(r, 'ko') !== nameOf(r, 'en') ? ` (${nameOf(r, 'ko')})` : ''}`,
      `- EN: ${siteUrl}${appPath(r, 'en')}`,
      `- KO: ${siteUrl}${appPath(r, 'ko')}`,
      os && `- Platforms: ${os}${r.release?.tag || r.version ? ` (Latest: ${r.release?.tag || r.version})` : ''}`,
      (subEn || descEn) && `- Summary (EN): ${[subEn, descEn].filter(Boolean).join(' — ')}`,
      (subKo || descKo) && `- 요약 (KO): ${[subKo, descKo].filter(Boolean).join(' — ')}`,
      '',
    ].filter((x) => x !== false && x !== undefined).join('\n');
  }),
  ...(posts.length ? [
    '## Thinks (Essays & Books)',
    '',
    ...posts.map((p) => {
      const pLang = postLangOf(p);
      const url = siteUrl + postCanonicalPath(p);
      const chs = postChaptersMap.get(p.slug) || [];
      return [
        `- [${p.title}](${url})${p.tags?.length ? ` [${p.tags.join(', ')}]` : ''}`,
        p.excerpt ? `  ${p.excerpt}` : '',
        ...chs.map((ch) => `  - [${ch.title}](${siteUrl}${chapterPathUrl(p, ch, pLang)})`),
      ].filter(Boolean).join('\n');
    }),
    '',
  ] : []),
];
await writeFile(`${SITE_DIR}/llms.txt`, llmsLines.join('\n'));

// ── 404.html (GitHub Pages가 없는 주소에서 보여 줌) — 검색에 넣지 않고 홈으로 안내 ──
await writeFile(`${SITE_DIR}/404.html`, `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<base href="/">
<meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
<title>Page not found · ${esc(title)}</title>
<meta name="robots" content="noindex">
<link rel="icon" type="image/svg+xml" href="logo.svg">
<link rel="icon" type="image/png" sizes="32x32" href="favicon-32.png">
${THEME_INIT_SCRIPT}
<style>${style}
  .nf { text-align: center; padding: 120px 0 80px; }
  .nf h1 { font-size: 28px; margin: 0 0 12px; }
  .nf p { color: var(--muted); margin: 6px 0; }
  .nf a { color: var(--accent); }
</style>
</head>
<body>
<div class="wrap"><main class="nf">
  <h1>Page not found</h1>
  <p>That page doesn't exist. <a href="./">Apps</a> · <a href="web/">Web</a> · <a href="algorithms/">Algorithms</a> · <a href="thinks/">Thinks</a></p>
  <p lang="ko">페이지를 찾을 수 없습니다. <a href="ko/">Apps</a> · <a href="ko/web/">웹</a> · <a href="ko/algorithms/">알고리즘</a> · <a href="ko/thinks/">Thinks</a></p>
</main></div>
</body>
</html>
`);

console.log(`✓ prerender: ${repos.length} apps (${algoRepos.length} algorithms) + ${posts.length} thinks posts (${totalChapters} chapters, ${totalTocHeadings} toc headings), webapps (${nativeWebapps} native + ${framedWebapps} framed), ${urlEntries.length} sitemap URLs, ${rssOutputs.length} RSS feeds (rss.xml: ${rssItems.length} items), llms.txt, canonical ${siteUrl}`);
