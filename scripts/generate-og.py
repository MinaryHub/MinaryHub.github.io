#!/usr/bin/env python3
"""Generate 1200x630 PNG Open Graph share cards and 640x400 WebP card thumbnails.

Reads data/repos.json and config.json, writes:
  - _site/og/app-<slug>-<lang>.png
  - _site/og/col-<slug>-<lang>.png
  - _site/og/alt-<slug>-<lang>.png
  - _site/thumbs/<slug>.webp (or <slug>-<lang>.webp when EN/KO shots differ)

Supports incremental SHA-256 caching via OG_CACHE_DIR (default: .og-cache):
  - --cache-key     Print a deterministic 16-char cache key (no Pillow required).
  - --check-needed  Restore all outputs from cache if valid and exit 0, else exit 2
                    (no Pillow required on cache hit!).
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import re
import shutil
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Tuple

SCRIPT_VER = "2"
W, H = 1200, 630
THUMB_W, THUMB_H = 640, 400
DATA_PATH = Path(os.environ.get("REPOS_JSON", "data/repos.json"))
CFG_PATH = Path(os.environ.get("CONFIG_JSON", "config.json"))
SITE_DIR = Path(os.environ.get("SITE_DIR", "_site"))
CACHE_DIR = Path(os.environ.get("OG_CACHE_DIR", ".og-cache"))
MANIFEST_PATH = CACHE_DIR / "manifest.json"
TIMEOUT = 8
MAX_WORKERS = 8

FONT_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
]

REG_CANDIDATES = [
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/truetype/noto/NotoSansCJK-Regular.ttc",
    "/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc",
    "/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf",
]

# Lazy-loaded Pillow handles so --cache-key and --check-needed run on stdlib only
Image = ImageDraw = ImageFilter = ImageFont = ImageOps = None
BOLD_FONT_PATH = REG_FONT_PATH = None
BOLD_FONT_IDX = REG_FONT_IDX = 0
BASE_BG = None
_FONT_CACHE: Dict[Tuple[str, int], object] = {}


def _load_pil() -> None:
    global Image, ImageDraw, ImageFilter, ImageFont, ImageOps
    global BOLD_FONT_PATH, BOLD_FONT_IDX, REG_FONT_PATH, REG_FONT_IDX, BASE_BG
    if Image is not None:
        return
    from PIL import Image as _Image
    from PIL import ImageDraw as _ImageDraw
    from PIL import ImageFilter as _ImageFilter
    from PIL import ImageFont as _ImageFont
    from PIL import ImageOps as _ImageOps

    Image = _Image
    ImageDraw = _ImageDraw
    ImageFilter = _ImageFilter
    ImageFont = _ImageFont
    ImageOps = _ImageOps
    BOLD_FONT_PATH, BOLD_FONT_IDX = _pick_font_path(FONT_CANDIDATES)
    REG_FONT_PATH, REG_FONT_IDX = _pick_font_path(REG_CANDIDATES)
    BASE_BG = make_base_bg()


def _pick_font_path(candidates: List[str]) -> Tuple[Optional[str], int]:
    for p in candidates:
        if os.path.exists(p):
            if p.endswith(".ttc"):
                for idx in (1, 0):
                    try:
                        f = ImageFont.truetype(p, 24, index=idx)
                        name = " ".join(f.getname()).upper()
                        if "KR" in name or idx == 0:
                            return p, idx
                    except Exception:
                        continue
            return p, 0
    return None, 0


def get_font(size: int, bold: bool = True):
    key = ("b" if bold else "r", size)
    if key in _FONT_CACHE:
        return _FONT_CACHE[key]
    path = BOLD_FONT_PATH if bold else REG_FONT_PATH
    idx = BOLD_FONT_IDX if bold else REG_FONT_IDX
    try:
        font = ImageFont.truetype(path, size, index=idx) if path else ImageFont.load_default()
    except Exception:
        font = ImageFont.load_default()
    _FONT_CACHE[key] = font
    return font


def slug_of(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(name).lower()).strip("-")


def is_algo_app(r: dict, ov: dict) -> bool:
    tab = r.get("tab") or ov.get("tab")
    return tab == "algorithms"


def is_web_app(r: dict, ov: dict) -> bool:
    if is_algo_app(r, ov):
        return False
    tab = r.get("tab") or ov.get("tab")
    if tab == "web":
        return True
    if tab == "apps":
        return False
    web = r.get("web") or ov.get("web") or ""
    assets = (r.get("release") or {}).get("assets") or []
    return bool(web) and len(assets) == 0


def os_list_of(r: dict) -> List[str]:
    assets = (r.get("release") or {}).get("assets") or []
    names = " ".join(a.get("name", "") for a in assets).lower()
    out = []
    if re.search(r"\.(exe|msi|msixbundle|msix|appx)", names) or "win" in names:
        out.append("Windows")
    if re.search(r"\.(dmg|pkg)", names) or re.search(r"mac|darwin|osx", names):
        out.append("macOS")
    if re.search(r"\.(appimage|deb|rpm|flatpak|snap|tar\.gz|tar\.xz)", names) or "linux" in names:
        out.append("Linux")
    if ".apk" in names or "android" in names:
        out.append("Android")
    return out


def pick_shot_url(r: dict, lang: str) -> str:
    by_lang = r.get("screenshotsByLang") or {}
    shots = by_lang.get(lang) or r.get("screenshots") or by_lang.get("en") or by_lang.get("ko") or []
    return shots[0] if shots else ""


def app_display_name(r: dict, ov: dict, lang: str) -> str:
    return (
        ov.get("displayNameKo") or r.get("displayNameKo")
        if lang == "ko"
        else ov.get("displayNameEn") or r.get("displayNameEn")
    ) or r.get("displayName") or r.get("name") or ""


def app_subtitle(r: dict, ov: dict, lang: str) -> str:
    return (
        ov.get("subtitleKo") or r.get("subtitleKo") or ov.get("descriptionKo") or r.get("descriptionKo")
        if lang == "ko"
        else ov.get("subtitleEn") or r.get("subtitleEn") or ov.get("descriptionEn") or r.get("descriptionEn")
    ) or r.get("description") or ""


def item_hash(payload: dict) -> str:
    raw = json.dumps(payload, sort_keys=True, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:20]


def build_tasks(data: dict, cfg: dict) -> List[dict]:
    repos = data.get("repos") or []
    overrides = cfg.get("overrides") or {}
    app_map = {a.get("name"): a for a in (cfg.get("apps") or []) if a.get("name")}
    repo_by_name = {r.get("name"): r for r in repos if r.get("name")}
    collections = cfg.get("collections") or []
    alternatives = cfg.get("alternatives") or []

    tasks: List[dict] = []

    for r in repos:
        name = r.get("name")
        if not name:
            continue
        ov = {**app_map.get(name, {}), **overrides.get(name, {})}
        slug = slug_of(name)
        icon_url = r.get("icon") or ov.get("icon") or ""
        algo_app = is_algo_app(r, ov)
        web_app = is_web_app(r, ov)
        oses = os_list_of(r)

        for lang in ("en", "ko"):
            disp = app_display_name(r, ov, lang)
            sub = app_subtitle(r, ov, lang)
            shot_url = pick_shot_url(r, lang)
            rel = f"og/app-{slug}-{lang}.png"
            payload = {
                "v": SCRIPT_VER,
                "lv": 2,
                "k": "app",
                "lang": lang,
                "name": disp,
                "sub": sub,
                "icon": icon_url,
                "shot": shot_url,
                "web": web_app,
                "oses": oses,
            }
            if algo_app:
                payload["algo"] = True
            h = item_hash(payload)
            tasks.append({
                "kind": "app",
                "rel": rel,
                "hash": h,
                "r": r,
                "ov": ov,
                "lang": lang,
                "urls": [u for u in (icon_url, shot_url) if u],
            })

        shot_en = pick_shot_url(r, "en")
        shot_ko = pick_shot_url(r, "ko")
        if shot_en and shot_en == shot_ko:
            tasks.append({
                "kind": "thumb",
                "rel": f"thumbs/{slug}.webp",
                "hash": item_hash({"v": SCRIPT_VER, "k": "thumb", "shot": shot_en}),
                "shot": shot_en,
                "urls": [shot_en],
            })
        else:
            if shot_en:
                tasks.append({
                    "kind": "thumb",
                    "rel": f"thumbs/{slug}-en.webp",
                    "hash": item_hash({"v": SCRIPT_VER, "k": "thumb", "shot": shot_en}),
                    "shot": shot_en,
                    "urls": [shot_en],
                })
            if shot_ko:
                tasks.append({
                    "kind": "thumb",
                    "rel": f"thumbs/{slug}-ko.webp",
                    "hash": item_hash({"v": SCRIPT_VER, "k": "thumb", "shot": shot_ko}),
                    "shot": shot_ko,
                    "urls": [shot_ko],
                })

    for col in collections:
        slug = col.get("slug")
        if not slug:
            continue
        members = [repo_by_name[n] for n in (col.get("apps") or []) if n in repo_by_name]
        for lang in ("en", "ko"):
            title = col.get("titleKo" if lang == "ko" else "titleEn") or col.get("titleEn") or slug
            sub = col.get("subtitleKo" if lang == "ko" else "subtitleEn") or col.get("subtitleEn") or ""
            m_shots = [pick_shot_url(m, lang) for m in members]
            m_shots = [u for u in m_shots if u][:4]
            rel = f"og/col-{slug}-{lang}.png"
            h = item_hash({
                "v": SCRIPT_VER,
                "lv": 2,
                "k": "col",
                "lang": lang,
                "title": title,
                "sub": sub,
                "count": len(members),
                "shots": m_shots,
            })
            tasks.append({
                "kind": "col",
                "rel": rel,
                "hash": h,
                "col": col,
                "members": members,
                "lang": lang,
                "urls": m_shots,
            })

    for alt in alternatives:
        slug = alt.get("slug")
        if not slug:
            continue
        members = [repo_by_name[n] for n in (alt.get("apps") or []) if n in repo_by_name]
        for lang in ("en", "ko"):
            title = alt.get("titleKo" if lang == "ko" else "titleEn") or alt.get("titleEn") or slug
            vs = alt.get("vsKo" if lang == "ko" else "vsEn") or alt.get("vsEn") or ""
            sub = alt.get("subtitleKo" if lang == "ko" else "subtitleEn") or alt.get("subtitleEn") or ""
            m_shots = [pick_shot_url(m, lang) for m in members]
            m_shots = [u for u in m_shots if u][:4]
            rel = f"og/alt-{slug}-{lang}.png"
            h = item_hash({
                "v": SCRIPT_VER,
                "lv": 2,
                "k": "alt",
                "lang": lang,
                "title": title,
                "vs": vs,
                "sub": sub,
                "count": len(members),
                "shots": m_shots,
            })
            tasks.append({
                "kind": "alt",
                "rel": rel,
                "hash": h,
                "alt": alt,
                "members": members,
                "lang": lang,
                "urls": m_shots,
            })

    return tasks


def load_manifest() -> Dict[str, str]:
    if not MANIFEST_PATH.is_file():
        return {}
    try:
        raw = json.loads(MANIFEST_PATH.read_text(encoding="utf-8"))
        if isinstance(raw, dict) and raw.get("ver") == SCRIPT_VER and isinstance(raw.get("items"), dict):
            return raw["items"]
    except Exception:
        pass
    return {}


def save_manifest(items: Dict[str, str]) -> None:
    CACHE_DIR.mkdir(parents=True, exist_ok=True)
    MANIFEST_PATH.write_text(
        json.dumps({"ver": SCRIPT_VER, "items": items}, sort_keys=True, separators=(",", ":")),
        encoding="utf-8",
    )


def cache_key_of(tasks: List[dict]) -> str:
    pairs = sorted((t["rel"], t["hash"]) for t in tasks)
    raw = json.dumps({"v": SCRIPT_VER, "p": pairs}, separators=(",", ":")).encode("utf-8")
    return hashlib.sha256(raw).hexdigest()[:16]


def restore_from_cache(tasks: List[dict]) -> Tuple[List[dict], List[dict]]:
    manifest = load_manifest()
    hits: List[dict] = []
    misses: List[dict] = []
    for t in tasks:
        cached = CACHE_DIR / t["rel"]
        if manifest.get(t["rel"]) == t["hash"] and cached.is_file():
            dst = SITE_DIR / t["rel"]
            dst.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(cached, dst)
            hits.append(t)
        else:
            misses.append(t)
    return hits, misses


def make_base_bg():
    """Create sleek dark navy-slate vertical gradient with subtle radial glow & top accent bar."""
    img = Image.new("RGB", (W, H), (15, 20, 32))
    px = img.load()
    for y in range(H):
        t = y / (H - 1)
        r = int(15 + (23 - 15) * t)
        g = int(20 + (32 - 20) * t)
        b = int(32 + (51 - 32) * t)
        for x in range(W):
            px[x, y] = (r, g, b)

    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((620, 40, 1240, 600), fill=(59, 108, 255, 42))
    gd.ellipse((-100, 320, 440, 760), fill=(37, 179, 118, 24))
    glow = glow.filter(ImageFilter.GaussianBlur(90))
    img = Image.alpha_composite(img.convert("RGBA"), glow).convert("RGB")

    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 0, W, 6), fill=(59, 108, 255))
    return img


def load_image_local_or_remote(src: str):
    if not src:
        return None
    try:
        if re.match(r"^https?://", src):
            req = urllib.request.Request(src, headers={"User-Agent": "MinaryStudio-OG-Gen/2.0"})
            with urllib.request.urlopen(req, timeout=TIMEOUT) as resp:
                raw = resp.read()
            im = Image.open(io.BytesIO(raw))
            im.load()
            return im.convert("RGBA")
        rel = urllib.parse.unquote(src.lstrip("/"))
        for root in (SITE_DIR, Path(".")):
            cand = root / rel
            if cand.is_file():
                im = Image.open(cand)
                im.load()
                return im.convert("RGBA")
    except Exception:
        return None
    return None


def round_rect_mask(w: int, h: int, r: int):
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=r, fill=255)
    return mask


def paste_rounded(canvas, im, box: Tuple[int, int, int, int], radius: int = 16,
                  border_color=(45, 58, 85), bg_color=(24, 32, 48), contain_portrait: bool = True) -> None:
    x1, y1, x2, y2 = box
    tw, th = x2 - x1, y2 - y1
    panel = Image.new("RGBA", (tw, th), bg_color + (255,))

    iw, ih = im.size
    if contain_portrait and ih > iw * 1.15:
        fitted = ImageOps.contain(im, (tw - 12, th - 12), method=Image.Resampling.LANCZOS)
        ox = (tw - fitted.width) // 2
        oy = (th - fitted.height) // 2
        panel.paste(fitted, (ox, oy), fitted if fitted.mode == "RGBA" else None)
    else:
        fitted = ImageOps.fit(im, (tw, th), method=Image.Resampling.LANCZOS, centering=(0.5, 0.15))
        panel.paste(fitted, (0, 0), fitted if fitted.mode == "RGBA" else None)

    mask = round_rect_mask(tw, th, radius)
    canvas.paste(panel.convert("RGB"), (x1, y1), mask)
    if border_color:
        ImageDraw.Draw(canvas).rounded_rectangle((x1, y1, x2 - 1, y2 - 1), radius=radius, outline=border_color, width=2)


def text_width(draw, text: str, font) -> int:
    try:
        bb = draw.textbbox((0, 0), text, font=font)
        return bb[2] - bb[0]
    except Exception:
        return len(text) * 14


def wrap_lines(draw, text: str, font, max_w: int, max_lines: int) -> List[str]:
    text = re.sub(r"\s+", " ", (text or "").strip())
    if not text:
        return []
    has_spaces = " " in text
    tokens = text.split(" ") if has_spaces else list(text)
    sep = " " if has_spaces else ""
    lines: List[str] = []
    cur = ""

    def push_long_token(tok: str, cur_line: str) -> Tuple[List[str], str]:
        out = []
        acc = cur_line
        for ch in tok:
            cand = acc + ch
            if text_width(draw, cand, font) <= max_w:
                acc = cand
            else:
                if acc:
                    out.append(acc)
                acc = ch
        return out, acc

    for tok in tokens:
        cand = (cur + sep + tok).strip() if cur else tok
        if text_width(draw, cand, font) <= max_w:
            cur = cand
        else:
            if cur:
                lines.append(cur)
                if len(lines) >= max_lines:
                    cur = ""
                    break
                cur = tok
                if text_width(draw, cur, font) > max_w:
                    extra, cur = push_long_token(cur, "")
                    lines.extend(extra)
            else:
                extra, cur = push_long_token(tok, "")
                lines.extend(extra)
        if len(lines) >= max_lines:
            break

    if cur and len(lines) < max_lines:
        lines.append(cur)

    rejoined = sep.join(lines)
    if len(lines) == max_lines and len(rejoined) < len(text) - (1 if has_spaces else 0):
        last = lines[-1]
        while last and text_width(draw, last + "…", font) > max_w:
            last = last[:-1].rstrip()
        lines[-1] = (last + "…") if last else "…"
    return lines[:max_lines]


def draw_pill(draw, x: int, y: int, text: str, font,
              bg=(30, 44, 72), fg=(226, 234, 248), border=(56, 78, 120), pad_x: int = 14, pad_y: int = 7) -> int:
    tw = text_width(draw, text, font)
    bb = draw.textbbox((0, 0), text, font=font)
    th = bb[3] - bb[1]
    pw = tw + pad_x * 2
    ph = th + pad_y * 2
    draw.rounded_rectangle((x, y, x + pw, y + ph), radius=ph // 2, fill=bg, outline=border, width=1)
    draw.text((x + pad_x, y + pad_y - bb[1]), text, font=font, fill=fg)
    return x + pw


def render_thumb(im):
    """Create a lightweight 640x400 WebP card thumbnail (preserving portrait aspect ratio)."""
    if im.height > im.width * 1.15:
        out = im.copy()
        out.thumbnail((THUMB_W, THUMB_H), Image.Resampling.LANCZOS)
    else:
        out = ImageOps.fit(im, (THUMB_W, THUMB_H), method=Image.Resampling.LANCZOS, centering=(0.5, 0.0))

    if out.mode in ("RGBA", "LA") or (out.mode == "P" and "transparency" in out.info):
        rgba = out.convert("RGBA")
        bg = Image.new("RGB", rgba.size, (20, 26, 40))
        bg.paste(rgba, (0, 0), rgba)
        return bg
    return out.convert("RGB")


def render_app_card(r: dict, ov: dict, lang: str, logo_im, img_cache: dict):
    card = BASE_BG.copy()
    draw = ImageDraw.Draw(card)

    bx, by = 56, 48
    if logo_im is not None:
        lg = logo_im.resize((32, 32), Image.Resampling.LANCZOS)
        card.paste(lg, (bx, by), lg if lg.mode == "RGBA" else None)
        bx += 42
    draw.text((bx, by + 4), "Minary Studio", font=get_font(20, bold=True), fill=(214, 224, 242))

    name = app_display_name(r, ov, lang)
    sub = app_subtitle(r, ov, lang)

    icon_url = r.get("icon") or ov.get("icon") or ""
    icon_im = img_cache.get(icon_url)
    ix, iy, isz = 56, 134, 68
    if icon_im is not None:
        ic_bg = Image.new("RGBA", (isz, isz), (30, 38, 56, 255))
        fitted = ImageOps.contain(icon_im, (isz - 8, isz - 8), method=Image.Resampling.LANCZOS)
        ic_bg.paste(fitted, ((isz - fitted.width) // 2, (isz - fitted.height) // 2), fitted if fitted.mode == "RGBA" else None)
        card.paste(ic_bg.convert("RGB"), (ix, iy), round_rect_mask(isz, isz, 16))
        draw.rounded_rectangle((ix, iy, ix + isz - 1, iy + isz - 1), radius=16, outline=(58, 74, 108), width=2)
    else:
        draw.rounded_rectangle((ix, iy, ix + isz - 1, iy + isz - 1), radius=16, fill=(41, 61, 107), outline=(72, 106, 184), width=2)
        init = (name.strip()[:1] or "M").upper()
        f_init = get_font(34, bold=True)
        bb = draw.textbbox((0, 0), init, font=f_init)
        draw.text((ix + (isz - (bb[2] - bb[0])) // 2, iy + (isz - (bb[3] - bb[1])) // 2 - bb[1]), init, font=f_init, fill=(255, 255, 255))

    title_max_w = 570
    title_font = get_font(42, bold=True)
    t_lines = wrap_lines(draw, name, title_font, title_max_w, 2)
    if len(t_lines) == 2 and text_width(draw, t_lines[1], title_font) > title_max_w * 0.9:
        title_font = get_font(36, bold=True)
        t_lines = wrap_lines(draw, name, title_font, title_max_w, 2)
    if len(name) > 22:
        title_font = get_font(36, bold=True)
        t_lines = wrap_lines(draw, name, title_font, title_max_w, 2)

    ty = 226
    for ln in t_lines:
        draw.text((56, ty), ln, font=title_font, fill=(246, 248, 252))
        ty += int(title_font.size * 1.28)

    sub_font = get_font(22, bold=False)
    s_lines = wrap_lines(draw, sub, sub_font, title_max_w, 3)
    sy = max(ty + 14, 304)
    for ln in s_lines:
        if sy > 460:
            break
        draw.text((56, sy), ln, font=sub_font, fill=(182, 194, 216))
        sy += 34

    pill_font = get_font(17, bold=True)
    free_txt = "무료 · 회원가입 없음" if lang == "ko" else "100% Free · No Sign-up"
    px_end = draw_pill(draw, 56, 518, free_txt, pill_font, bg=(20, 58, 42), fg=(92, 224, 152), border=(42, 118, 82))

    if is_algo_app(r, ov):
        mode_txt = "알고리즘 · 라이브러리 & 데모" if lang == "ko" else "Algorithm · Library & Demo"
        draw_pill(draw, px_end + 12, 518, mode_txt, pill_font, bg=(38, 42, 96), fg=(182, 198, 255), border=(92, 114, 240))
    elif is_web_app(r, ov):
        mode_txt = "브라우저 바로 실행" if lang == "ko" else "Try in Browser"
        draw_pill(draw, px_end + 12, 518, mode_txt, pill_font, bg=(30, 52, 108), fg=(146, 186, 255), border=(59, 108, 255))
    else:
        oses = os_list_of(r)
        os_txt = " · ".join(oses[:3]) if oses else ("무료 다운로드" if lang == "ko" else "Free Download")
        draw_pill(draw, px_end + 12, 518, os_txt, pill_font, bg=(30, 44, 72), fg=(214, 226, 248), border=(58, 78, 122))

    shot_url = pick_shot_url(r, lang)
    shot_im = img_cache.get(shot_url)
    box = (660, 84, 1144, 546)
    if shot_im is not None:
        paste_rounded(card, shot_im, box, radius=18, border_color=(52, 68, 102), bg_color=(20, 26, 40))
    else:
        draw.rounded_rectangle(box, radius=18, fill=(24, 32, 50), outline=(48, 62, 94), width=2)
        if icon_im is not None:
            fitted = ImageOps.contain(icon_im, (180, 180), method=Image.Resampling.LANCZOS)
            ox = box[0] + (box[2] - box[0] - fitted.width) // 2
            oy = box[1] + (box[3] - box[1] - fitted.height) // 2
            card.paste(fitted, (ox, oy), fitted if fitted.mode == "RGBA" else None)
    return card


def _draw_shot_grid(card, draw, shots: list) -> None:
    if len(shots) == 1:
        paste_rounded(card, shots[0], (660, 84, 1144, 544), radius=18, border_color=(52, 68, 102), bg_color=(20, 26, 40))
    elif shots:
        slots = [
            (660, 84, 894, 306),
            (910, 84, 1144, 306),
            (660, 322, 894, 544),
            (910, 322, 1144, 544),
        ]
        for i, slot in enumerate(slots):
            paste_rounded(card, shots[i % len(shots)], slot, radius=14, border_color=(52, 68, 102), bg_color=(20, 26, 40))
    else:
        draw.rounded_rectangle((660, 84, 1144, 544), radius=18, fill=(24, 32, 50), outline=(48, 62, 94), width=2)


def render_collection_card(col: dict, members: List[dict], lang: str, logo_im, img_cache: dict):
    card = BASE_BG.copy()
    draw = ImageDraw.Draw(card)

    bx, by = 56, 48
    if logo_im is not None:
        lg = logo_im.resize((32, 32), Image.Resampling.LANCZOS)
        card.paste(lg, (bx, by), lg if lg.mode == "RGBA" else None)
        bx += 42
    draw.text((bx, by + 4), "Minary Studio", font=get_font(20, bold=True), fill=(214, 224, 242))

    kicker_txt = "주제별 무료 앱 모음" if lang == "ko" else "Curated Free Collection"
    draw_pill(draw, 56, 132, kicker_txt, get_font(17, bold=True), bg=(30, 52, 108), fg=(146, 186, 255), border=(59, 108, 255))

    title = col.get("titleKo" if lang == "ko" else "titleEn") or col.get("titleEn") or col["slug"]
    sub = col.get("subtitleKo" if lang == "ko" else "subtitleEn") or col.get("subtitleEn") or ""

    t_font = get_font(38, bold=True)
    t_lines = wrap_lines(draw, title, t_font, 570, 3)
    if len(t_lines) >= 3:
        t_font = get_font(33, bold=True)
        t_lines = wrap_lines(draw, title, t_font, 570, 3)

    ty = 198
    for ln in t_lines:
        draw.text((56, ty), ln, font=t_font, fill=(246, 248, 252))
        ty += int(t_font.size * 1.28)

    s_font = get_font(21, bold=False)
    s_lines = wrap_lines(draw, sub, s_font, 570, 3)
    sy = ty + 16
    for ln in s_lines:
        if sy > 475:
            break
        draw.text((56, sy), ln, font=s_font, fill=(182, 194, 216))
        sy += 32

    cnt_txt = f"무료 앱 {len(members)}종" if lang == "ko" else f"{len(members)} Free Apps"
    pill_font = get_font(17, bold=True)
    px_end = draw_pill(draw, 56, 518, cnt_txt, pill_font, bg=(20, 58, 42), fg=(92, 224, 152), border=(42, 118, 82))
    draw_pill(draw, px_end + 12, 518, "minary.studio", pill_font, bg=(30, 44, 72), fg=(214, 226, 248), border=(58, 78, 122))

    shots = [img_cache.get(pick_shot_url(m, lang)) for m in members]
    shots = [im for im in shots if im is not None][:4]
    _draw_shot_grid(card, draw, shots)
    return card


def render_alternative_card(alt: dict, members: List[dict], lang: str, logo_im, img_cache: dict):
    card = BASE_BG.copy()
    draw = ImageDraw.Draw(card)

    bx, by = 56, 48
    if logo_im is not None:
        lg = logo_im.resize((32, 32), Image.Resampling.LANCZOS)
        card.paste(lg, (bx, by), lg if lg.mode == "RGBA" else None)
        bx += 42
    draw.text((bx, by + 4), "Minary Studio", font=get_font(20, bold=True), fill=(214, 224, 242))

    kicker_txt = "무료 대안 비교" if lang == "ko" else "Free Alternative"
    draw_pill(draw, 56, 126, kicker_txt, get_font(17, bold=True), bg=(54, 38, 96), fg=(196, 174, 255), border=(120, 92, 210))

    title = alt.get("titleKo" if lang == "ko" else "titleEn") or alt.get("titleEn") or alt["slug"]
    vs = alt.get("vsKo" if lang == "ko" else "vsEn") or alt.get("vsEn") or ""
    sub = alt.get("subtitleKo" if lang == "ko" else "subtitleEn") or alt.get("subtitleEn") or ""

    t_font = get_font(36, bold=True)
    t_lines = wrap_lines(draw, title, t_font, 570, 3)
    if len(t_lines) >= 3:
        t_font = get_font(31, bold=True)
        t_lines = wrap_lines(draw, title, t_font, 570, 3)

    ty = 188
    for ln in t_lines:
        draw.text((56, ty), ln, font=t_font, fill=(246, 248, 252))
        ty += int(t_font.size * 1.28)

    sy = ty + 10
    if vs:
        vs_font = get_font(19, bold=True)
        for ln in wrap_lines(draw, f"vs {vs}", vs_font, 570, 2):
            if sy > 430:
                break
            draw.text((56, sy), ln, font=vs_font, fill=(146, 186, 255))
            sy += 28
        sy += 8

    s_font = get_font(20, bold=False)
    for ln in wrap_lines(draw, sub, s_font, 570, 3):
        if sy > 476:
            break
        draw.text((56, sy), ln, font=s_font, fill=(182, 194, 216))
        sy += 30

    pill_font = get_font(17, bold=True)
    free_txt = "100% 무료 · 회원가입 없음" if lang == "ko" else "100% Free · No Sign-up"
    px_end = draw_pill(draw, 56, 518, free_txt, pill_font, bg=(20, 58, 42), fg=(92, 224, 152), border=(42, 118, 82))
    draw_pill(draw, px_end + 12, 518, "minary.studio", pill_font, bg=(30, 44, 72), fg=(214, 226, 248), border=(58, 78, 122))

    shots = [img_cache.get(pick_shot_url(m, lang)) for m in members]
    shots = [im for im in shots if im is not None][:4]
    _draw_shot_grid(card, draw, shots)
    return card


def main(argv: List[str]) -> int:
    if not DATA_PATH.exists():
        if "--cache-key" in argv:
            print("no-data")
            return 0
        print(f"ℹ {DATA_PATH} not found — skipping OG generation")
        return 0

    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    cfg = json.loads(CFG_PATH.read_text(encoding="utf-8")) if CFG_PATH.exists() else {}
    tasks = build_tasks(data, cfg)

    if "--cache-key" in argv:
        print(cache_key_of(tasks))
        return 0

    if "--check-needed" in argv:
        manifest = load_manifest()
        misses = [t for t in tasks if manifest.get(t["rel"]) != t["hash"] or not (CACHE_DIR / t["rel"]).is_file()]
        if not misses:
            for t in tasks:
                dst = SITE_DIR / t["rel"]
                dst.parent.mkdir(parents=True, exist_ok=True)
                shutil.copy2(CACHE_DIR / t["rel"], dst)
            print(f"✓ OG & thumbnail cache hit: restored {len(tasks)}/{len(tasks)} files (0 rendered)")
            return 0
        print(f"ℹ OG & thumbnail cache miss: {len(misses)}/{len(tasks)} items need rendering")
        return 2

    _load_pil()
    (SITE_DIR / "og").mkdir(parents=True, exist_ok=True)
    (SITE_DIR / "thumbs").mkdir(parents=True, exist_ok=True)

    hits, misses = restore_from_cache(tasks)
    manifest = load_manifest()
    new_manifest: Dict[str, str] = {t["rel"]: t["hash"] for t in hits}

    # Download only images needed for cache-missed items
    urls = set()
    for t in misses:
        for u in t.get("urls") or []:
            if u:
                urls.add(u)

    img_cache: dict = {}
    if urls:
        with ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
            futures = {ex.submit(load_image_local_or_remote, u): u for u in urls}
            for fut, u in futures.items():
                try:
                    img_cache[u] = fut.result()
                except Exception:
                    img_cache[u] = None

    logo_im = load_image_local_or_remote("logo.webp") if any(t["kind"] != "thumb" for t in misses) else None

    rendered = 0
    thumb_skipped = 0
    for t in misses:
        kind = t["kind"]
        rel = t["rel"]
        dst = SITE_DIR / rel
        cached = CACHE_DIR / rel
        dst.parent.mkdir(parents=True, exist_ok=True)
        cached.parent.mkdir(parents=True, exist_ok=True)

        if kind == "thumb":
            im = img_cache.get(t["shot"])
            if im is None:
                thumb_skipped += 1
                continue
            thumb = render_thumb(im)
            thumb.save(dst, "WEBP", quality=82, method=4)
        elif kind == "app":
            card = render_app_card(t["r"], t["ov"], t["lang"], logo_im, img_cache)
            card.save(dst, "PNG", optimize=True)
        elif kind == "col":
            card = render_collection_card(t["col"], t["members"], t["lang"], logo_im, img_cache)
            card.save(dst, "PNG", optimize=True)
        elif kind == "alt":
            card = render_alternative_card(t["alt"], t["members"], t["lang"], logo_im, img_cache)
            card.save(dst, "PNG", optimize=True)
        else:
            continue

        shutil.copy2(dst, cached)
        new_manifest[rel] = t["hash"]
        rendered += 1

    save_manifest(new_manifest)

    n_app = sum(1 for t in tasks if t["kind"] == "app")
    n_col = sum(1 for t in tasks if t["kind"] == "col")
    n_alt = sum(1 for t in tasks if t["kind"] == "alt")
    n_th = sum(1 for t in tasks if t["kind"] == "thumb") - thumb_skipped
    ok_imgs = sum(1 for v in img_cache.values() if v is not None)
    print(
        f"✓ generate-og: {n_app} app OG + {n_col} col OG + {n_alt} alt OG + {n_th} WebP thumbs "
        f"(cache hits: {len(hits)}, rendered: {rendered}, skipped thumbs: {thumb_skipped}, "
        f"assets fetched: {ok_imgs}/{len(img_cache)}, font: {BOLD_FONT_PATH}#{BOLD_FONT_IDX})"
    )
    return 0


if __name__ == "__main__":
    raise SystemExit(main(sys.argv[1:]))
