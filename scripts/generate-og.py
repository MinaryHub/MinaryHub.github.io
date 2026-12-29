#!/usr/bin/env python3
"""Generate 1200x630 PNG Open Graph share cards for every app and collection (EN & KO).

Reads data/repos.json and config.json, writes PNGs into _site/og/ (configurable via SITE_DIR).
"""
from __future__ import annotations

import io
import json
import os
import re
import sys
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Dict, List, Optional, Tuple

from PIL import Image, ImageDraw, ImageFilter, ImageFont, ImageOps

W, H = 1200, 630
DATA_PATH = Path(os.environ.get("REPOS_JSON", "data/repos.json"))
CFG_PATH = Path(os.environ.get("CONFIG_JSON", "config.json"))
SITE_DIR = Path(os.environ.get("SITE_DIR", "_site"))
OUT_DIR = SITE_DIR / "og"
CACHE_DIR = None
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


def _pick_font_path(candidates: List[str]) -> Tuple[Optional[str], int]:
    for p in candidates:
        if os.path.exists(p):
            # In NotoSansCJK TTC: index 0=JP, 1=KR, 2=SC, 3=TC (verify safely)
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


BOLD_FONT_PATH, BOLD_FONT_IDX = _pick_font_path(FONT_CANDIDATES)
REG_FONT_PATH, REG_FONT_IDX = _pick_font_path(REG_CANDIDATES)
_FONT_CACHE: Dict[Tuple[str, int], ImageFont.ImageFont] = {}


def get_font(size: int, bold: bool = True) -> ImageFont.ImageFont:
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


def make_base_bg() -> Image.Image:
    """Create sleek dark navy-slate vertical gradient with subtle radial glow & top accent bar."""
    img = Image.new("RGB", (W, H), (15, 20, 32))
    px = img.load()
    # Vertical gradient: #0f1420 -> #172033 with subtle corner tint
    for y in range(H):
        t = y / (H - 1)
        r = int(15 + (23 - 15) * t)
        g = int(20 + (32 - 20) * t)
        b = int(32 + (51 - 32) * t)
        for x in range(W):
            px[x, y] = (r, g, b)

    # Subtle ambient glow on right side behind screenshot
    glow = Image.new("RGBA", (W, H), (0, 0, 0, 0))
    gd = ImageDraw.Draw(glow)
    gd.ellipse((620, 40, 1240, 600), fill=(59, 108, 255, 42))
    gd.ellipse((-100, 320, 440, 760), fill=(37, 179, 118, 24))
    glow = glow.filter(ImageFilter.GaussianBlur(90))
    img = Image.alpha_composite(img.convert("RGBA"), glow).convert("RGB")

    # Crisp top accent bar (#3b6cff)
    draw = ImageDraw.Draw(img)
    draw.rectangle((0, 0, W, 6), fill=(59, 108, 255))
    return img


BASE_BG = make_base_bg()


def load_image_local_or_remote(src: str) -> Optional[Image.Image]:
    if not src:
        return None
    try:
        if re.match(r"^https?://", src):
            req = urllib.request.Request(src, headers={"User-Agent": "MinaryStudio-OG-Gen/1.0"})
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


def round_rect_mask(w: int, h: int, r: int) -> Image.Image:
    mask = Image.new("L", (w, h), 0)
    ImageDraw.Draw(mask).rounded_rectangle((0, 0, w - 1, h - 1), radius=r, fill=255)
    return mask


def paste_rounded(canvas: Image.Image, im: Image.Image, box: Tuple[int, int, int, int], radius: int = 16,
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


def text_width(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont) -> int:
    try:
        bb = draw.textbbox((0, 0), text, font=font)
        return bb[2] - bb[0]
    except Exception:
        return len(text) * 14


def wrap_lines(draw: ImageDraw.ImageDraw, text: str, font: ImageFont.ImageFont, max_w: int, max_lines: int) -> List[str]:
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

    # Truncate overflow cleanly with ellipsis
    rejoined = sep.join(lines)
    if len(lines) == max_lines and len(rejoined) < len(text) - (1 if has_spaces else 0):
        last = lines[-1]
        while last and text_width(draw, last + "…", font) > max_w:
            last = last[:-1].rstrip()
        lines[-1] = (last + "…") if last else "…"
    return lines[:max_lines]


def draw_pill(draw: ImageDraw.ImageDraw, x: int, y: int, text: str, font: ImageFont.ImageFont,
              bg=(30, 44, 72), fg=(226, 234, 248), border=(56, 78, 120), pad_x: int = 14, pad_y: int = 7) -> int:
    tw = text_width(draw, text, font)
    bb = draw.textbbox((0, 0), text, font=font)
    th = bb[3] - bb[1]
    pw = tw + pad_x * 2
    ph = th + pad_y * 2
    draw.rounded_rectangle((x, y, x + pw, y + ph), radius=ph // 2, fill=bg, outline=border, width=1)
    draw.text((x + pad_x, y + pad_y - bb[1]), text, font=font, fill=fg)
    return x + pw


def slug_of(name: str) -> str:
    return re.sub(r"[^a-z0-9]+", "-", str(name).lower()).strip("-")


def is_web_app(r: dict, ov: dict) -> bool:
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


def render_app_card(r: dict, ov: dict, lang: str, logo_im: Optional[Image.Image],
                    img_cache: Dict[str, Optional[Image.Image]]) -> Image.Image:
    card = BASE_BG.copy()
    draw = ImageDraw.Draw(card)

    # Top brand header
    bx, by = 56, 48
    if logo_im is not None:
        lg = logo_im.resize((32, 32), Image.Resampling.LANCZOS)
        card.paste(lg, (bx, by), lg if lg.mode == "RGBA" else None)
        bx += 42
    brand_font = get_font(20, bold=True)
    draw.text((bx, by + 4), "Minary Studio", font=brand_font, fill=(214, 224, 242))

    # App icon + title area
    name = (
        ov.get("displayNameKo") or r.get("displayNameKo")
        if lang == "ko"
        else ov.get("displayNameEn") or r.get("displayNameEn")
    ) or r.get("displayName") or r.get("name") or ""
    sub = (
        ov.get("subtitleKo") or r.get("subtitleKo") or ov.get("descriptionKo") or r.get("descriptionKo")
        if lang == "ko"
        else ov.get("subtitleEn") or r.get("subtitleEn") or ov.get("descriptionEn") or r.get("descriptionEn")
    ) or r.get("description") or ""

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

    # Title (up to 2 lines, auto-sized)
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

    # Subtitle (up to 3 lines)
    sub_font = get_font(22, bold=False)
    s_lines = wrap_lines(draw, sub, sub_font, title_max_w, 3)
    sy = max(ty + 14, 304)
    for ln in s_lines:
        if sy > 460:
            break
        draw.text((56, sy), ln, font=sub_font, fill=(182, 194, 216))
        sy += 34

    # Bottom pills
    pill_font = get_font(17, bold=True)
    free_txt = "무료 · 회원가입 없음" if lang == "ko" else "100% Free · No Sign-up"
    px_end = draw_pill(draw, 56, 518, free_txt, pill_font, bg=(20, 58, 42), fg=(92, 224, 152), border=(42, 118, 82))

    web_app = is_web_app(r, ov)
    if web_app:
        mode_txt = "브라우저 바로 실행" if lang == "ko" else "Try in Browser"
        draw_pill(draw, px_end + 12, 518, mode_txt, pill_font, bg=(30, 52, 108), fg=(146, 186, 255), border=(59, 108, 255))
    else:
        oses = os_list_of(r)
        os_txt = " · ".join(oses[:3]) if oses else ("무료 다운로드" if lang == "ko" else "Free Download")
        draw_pill(draw, px_end + 12, 518, os_txt, pill_font, bg=(30, 44, 72), fg=(214, 226, 248), border=(58, 78, 122))

    # Right screenshot panel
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


def render_collection_card(col: dict, members: List[dict], lang: str, logo_im: Optional[Image.Image],
                           img_cache: Dict[str, Optional[Image.Image]]) -> Image.Image:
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

    # Right 2x2 collage of up to 4 member screenshots
    shots: List[Image.Image] = []
    for m in members:
        u = pick_shot_url(m, lang)
        im = img_cache.get(u)
        if im is not None:
            shots.append(im)
        if len(shots) >= 4:
            break

    slots = [
        (660, 84, 894, 306),
        (910, 84, 1144, 306),
        (660, 322, 894, 544),
        (910, 322, 1144, 544),
    ]
    if shots:
        for i, slot in enumerate(slots):
            im = shots[i % len(shots)]
            paste_rounded(card, im, slot, radius=14, border_color=(52, 68, 102), bg_color=(20, 26, 40))
    else:
        draw.rounded_rectangle((660, 84, 1144, 544), radius=18, fill=(24, 32, 50), outline=(48, 62, 94), width=2)
    return card


def main() -> int:
    if not DATA_PATH.exists():
        print(f"ℹ {DATA_PATH} not found — skipping OG generation")
        return 0
    OUT_DIR.mkdir(parents=True, exist_ok=True)
    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    cfg = json.loads(CFG_PATH.read_text(encoding="utf-8")) if CFG_PATH.exists() else {}
    repos = data.get("repos") or []
    overrides = cfg.get("overrides") or {}
    app_map = {a.get("name"): a for a in (cfg.get("apps") or []) if a.get("name")}
    repo_by_name = {r.get("name"): r for r in repos if r.get("name")}
    collections = cfg.get("collections") or []

    # Gather unique image URLs to download once
    urls = set()
    for r in repos:
        ov = {**app_map.get(r.get("name"), {}), **overrides.get(r.get("name"), {})}
        icon_u = r.get("icon") or ov.get("icon") or ""
        if icon_u:
            urls.add(icon_u)
        for lang in ("en", "ko"):
            su = pick_shot_url(r, lang)
            if su:
                urls.add(su)

    img_cache: Dict[str, Optional[Image.Image]] = {}
    with ThreadPoolExecutor(max_workers=MAX_WORKERS) as ex:
        futures = {ex.submit(load_image_local_or_remote, u): u for u in urls}
        for fut, u in futures.items():
            try:
                img_cache[u] = fut.result()
            except Exception:
                img_cache[u] = None

    logo_im = load_image_local_or_remote("logo.webp")

    app_count = 0
    for r in repos:
        name = r.get("name")
        if not name:
            continue
        ov = {**app_map.get(name, {}), **overrides.get(name, {})}
        slug = slug_of(name)
        for lang in ("en", "ko"):
            card = render_app_card(r, ov, lang, logo_im, img_cache)
            out_path = OUT_DIR / f"app-{slug}-{lang}.png"
            card.save(out_path, "PNG", optimize=True)
            app_count += 1

    col_count = 0
    for col in collections:
        slug = col.get("slug")
        if not slug:
            continue
        members = [repo_by_name[n] for n in (col.get("apps") or []) if n in repo_by_name]
        for lang in ("en", "ko"):
            card = render_collection_card(col, members, lang, logo_im, img_cache)
            out_path = OUT_DIR / f"col-{slug}-{lang}.png"
            card.save(out_path, "PNG", optimize=True)
            col_count += 1

    ok_imgs = sum(1 for v in img_cache.values() if v is not None)
    print(f"✓ generate-og: {app_count} app cards + {col_count} collection cards (assets loaded: {ok_imgs}/{len(img_cache)}, font: {BOLD_FONT_PATH}#{BOLD_FONT_IDX})")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
