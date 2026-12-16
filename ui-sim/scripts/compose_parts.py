#!/usr/bin/env python3
"""Composite part sprites into a 320x320 character image from a live pose.

This mirrors what char_live.c does at runtime. Soft-shaded parts come from
gen_parts.py (same drawing code as the approved character).
"""
from __future__ import annotations
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
import numpy as np

ROOT = Path(__file__).resolve().parents[1]
PARTS = ROOT / 'char_assets' / 'parts'
OUT = 320
FONTB = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'

_cache = {}


def load_part(name):
    if name in _cache:
        return _cache[name]
    png = PARTS / f'{name}.png'
    meta = PARTS / f'{name}.meta'
    if not png.exists():
        return None
    im = Image.open(png).convert('RGBA')
    w, h, ox, oy, px, py = meta.read_text().split()
    info = dict(im=im, w=int(w), h=int(h), ox=int(ox), oy=int(oy),
                px=float(px), py=float(py))
    _cache[name] = info
    return info


def blit(dst, part, canvas_x, canvas_y, opacity=1.0, scale=1.0):
    """Place part so its origin (ox,oy on 320 canvas when authored) moves to canvas_x,canvas_y...
    Actually parts were cropped; ox,oy is top-left of crop on the original 320 canvas.
    Authoring pivot in full canvas = (ox+px, oy+py).
    We want the authoring pivot to land at (dest_pivot_x, dest_pivot_y).
    Here canvas_x/y are the desired pivot location on the output canvas.
    """
    if part is None or opacity <= 0.01:
        return
    im = part['im']
    if scale != 1.0:
        nw, nh = max(1, int(im.width * scale)), max(1, int(im.height * scale))
        im = im.resize((nw, nh), Image.Resampling.BILINEAR)
        px, py = part['px'] * scale, part['py'] * scale
    else:
        px, py = part['px'], part['py']
    x = int(round(canvas_x - px))
    y = int(round(canvas_y - py))
    if opacity < 0.99:
        im = im.copy()
        a = im.split()[-1].point(lambda v: int(v * opacity))
        im.putalpha(a)
    layer = Image.new('RGBA', dst.size, (0, 0, 0, 0))
    layer.paste(im, (x, y), im)
    return Image.alpha_composite(dst, layer)


def nearest_arm(side, kind, param):
    pq = int(round(max(-1, min(1, param)) * 2))
    side_c = 'l' if side < 0 else 'r'
    name = f'arm_{side_c}_{kind}_{pq:+d}'
    if load_part(name):
        return name
    # fallback
    for q in (0, 1, -1, 2, -2):
        n = f'arm_{side_c}_{kind}_{q:+d}'
        if load_part(n):
            return n
    return None


def compose(pose_draw: dict, t: float = 0.0) -> Image.Image:
    """pose_draw is the dict from pose_to_draw()."""
    dst = Image.new('RGBA', (OUT, OUT), (0, 0, 0, 0))
    bob = pose_draw.get('bob', 0)
    squash = pose_draw.get('squash', 0)
    cx_off = float(pose_draw.get('cx_off', 0))
    cx = 160 + cx_off
    base_y = 292
    bscale = 1.0 + squash

    def Y(y):
        return base_y - (base_y - y) * bscale + bob

    hcx, hcy = cx, Y(130)
    bcx, bcy = cx, Y(228)

    # shadow
    sh = pose_draw.get('shadow', 1.0)
    dst = blit(dst, load_part('shadow'), 160, 300, opacity=sh, scale=0.9 + 0.1 * sh) or dst
    # back arms
    FRONT = {'wave', 'cup', 'chin', 'front', 'fidget', 'belly'}
    arms = []
    for side, key in ((-1, 'arm_l'), (1, 'arm_r')):
        spec = pose_draw[key]
        kind, param = spec[0], spec[1] if len(spec) > 1 else 0
        name = nearest_arm(side, kind, param)
        front = kind in FRONT
        # shoulder target
        if kind == 'wave':
            sx, sy = bcx + side * 54, bcy - 44
        elif kind == 'cup':
            sx, sy = bcx + side * 54, bcy - 44
        elif kind in ('front', 'fidget'):
            sx, sy = bcx + side * 52, (bcy - 10 if kind == 'front' else bcy - 8)
        elif kind == 'chin':
            sx, sy = bcx + side * 50, bcy - 22
        elif kind == 'belly':
            sx, sy = bcx + side * 52, bcy - 12
        else:
            sx, sy = bcx + side * 46, bcy - 20
        arms.append((front, name, sx, sy))
    for front, name, sx, sy in arms:
        if not front and name:
            dst = blit(dst, load_part(name), sx, sy) or dst

    # body
    dst = blit(dst, load_part('body'), bcx, bcy) or dst

    # ears (pre-tilt positions; we apply tilt to whole head group by rotating composite)
    # Build head group on a separate layer then rotate
    head = Image.new('RGBA', (OUT, OUT), (0, 0, 0, 0))
    # ears at authored positions relative to head center shift
    for side, key, pname in ((-1, 'ear_l', 'ear_l'), (1, 'ear_r', 'ear_r')):
        ear = load_part(pname)
        if not ear:
            continue
        # authored ear pivot was at (160+side*60, 130-64)
        ex = hcx + side * 60
        ey = hcy - 64
        # ear angle: approximate by small offset
        ang = pose_draw.get(key, 0)
        ex2 = hcx + (ex - hcx) * math.cos(math.radians(ang)) - (ey - hcy) * math.sin(math.radians(ang))
        ey2 = hcy + (ex - hcx) * math.sin(math.radians(ang)) + (ey - hcy) * math.cos(math.radians(ang))
        head = blit(head, ear, ex2, ey2) or head
    head = blit(head, load_part('head'), hcx, hcy) or head

    # brows
    brow = pose_draw.get('brow', 'neutral')
    head = blit(head, load_part(f'brows_{brow}'), hcx, hcy - 28) or head

    # eyes
    eyes = pose_draw.get('eyes', 'open')
    blink = pose_draw.get('blink', 0)
    if blink > 0.55:
        ename = 'eyes_blink'
    elif eyes == 'happy':
        ename = 'eyes_happy'
    elif eyes == 'wide':
        ename = 'eyes_wide'
    elif eyes == 'closed':
        ename = 'eyes_closed'
    else:
        ename = 'eyes_open'
    look = pose_draw.get('look', (0, 0))
    head = blit(head, load_part(ename), hcx + look[0] * 0.3, hcy - 6 + look[1] * 0.3) or head

    # mouth
    mouth = pose_draw.get('mouth', 'smile')
    if mouth == 'talk':
        o = pose_draw.get('mouth_open', 0.5)
        qi = int(round(o * 4))
        mname = f'mouth_talk_{qi}'
    else:
        mname = f'mouth_{mouth}'
    head = blit(head, load_part(mname), hcx, hcy + 36) or head

    # tilt head group
    tilt = pose_draw.get('tilt', 0)
    if abs(tilt) > 0.05:
        head = head.rotate(tilt, resample=Image.Resampling.BICUBIC, center=(cx, 296))
    dst = Image.alpha_composite(dst, head)

    # front arms
    for front, name, sx, sy in arms:
        if front and name:
            dst = blit(dst, load_part(name), sx, sy) or dst

    # extras (simple)
    extras = pose_draw.get('extras', [])
    ph = t * 2 * math.pi
    if 'question' in extras:
        dst = blit(dst, load_part('ex_question'), hcx - 100, hcy - 90 + 10 * math.sin(ph), opacity=0.9) or dst
    if 'sweat' in extras:
        u = (t % 1.0)
        dst = blit(dst, load_part('ex_sweat'), hcx + 72 + 6 * u, hcy - 58 + 70 * u,
                   opacity=max(0, 1 - max(0, u - 0.8) / 0.2)) or dst
    if 'zzz' in extras:
        for i, (dx, dy) in enumerate([(64, -78), (80, -100), (94, -120)]):
            u = (t + i / 3) % 1.0
            dst = blit(dst, load_part(f'ex_z{i}'), hcx + dx + 8 * u, hcy + dy - 8 * u,
                       opacity=max(0, math.sin(u * math.pi))) or dst
    if 'react_spark' in extras:
        for i, (dx, dy) in enumerate([(108, -62), (126, -30), (112, -2)]):
            a = 0.5 + 0.5 * math.sin(ph * 3 + i * 2.1)
            dst = blit(dst, load_part('ex_spark'), hcx + dx, hcy + dy, opacity=0.5 + 0.5 * a,
                       scale=0.7 + 0.4 * a) or dst
    if 'think_dots' in extras:
        for i, (dx, dy) in enumerate([(76, -68), (92, -90), (104, -112)]):
            appear = min(1.0, max(0.0, ((t % 1.0) - 0.05 - i * 0.18) / 0.10))
            fade = 1.0 if (t % 1.0) < 0.85 else max(0.0, 1 - ((t % 1.0) - 0.85) / 0.13)
            dst = blit(dst, load_part('ex_dot'), hcx + dx, hcy + dy, opacity=appear * fade,
                       scale=0.7 + 0.2 * i) or dst
    if 'listen_marks' in extras:
        dst = blit(dst, load_part('ex_arc_l'), hcx - 114, hcy - 4,
                   opacity=0.5 + 0.4 * abs(math.sin(ph * 2))) or dst
    if 'talk_marks' in extras:
        o = pose_draw.get('mouth_open', 0.5)
        dst = blit(dst, load_part('ex_arc_l'), hcx - 118, hcy + 12, opacity=0.4 + 0.5 * o) or dst
        dst = blit(dst, load_part('ex_arc_r'), hcx + 118, hcy + 12, opacity=0.4 + 0.5 * o) or dst
    if 'wave_lines' in extras:
        dst = blit(dst, load_part('ex_arc_wave'), hcx + 100, hcy - 10, opacity=0.7) or dst

    if pose_draw.get('lean', 0) > 0:
        k = 1.0 + pose_draw['lean'] * 0.8
        w2 = int(OUT * k)
        big = dst.resize((w2, w2), Image.Resampling.BICUBIC)
        ox = (w2 - OUT) // 2
        oy = w2 - OUT
        dst = big.crop((ox, oy, ox + OUT, oy + OUT))
    if cx_off >= 30:
        # listening nudge
        out = Image.new('RGBA', (OUT, OUT), (0, 0, 0, 0))
        out.paste(dst, (0, -8), dst)
        dst = out
    return dst
