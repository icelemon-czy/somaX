#!/usr/bin/env python3
"""Generate part sprites for runtime compositing of 小伴.

Parts are cut from the same drawing code as the approved character so the
layered result matches the stills. Arms keep the shortened proportions.
"""
from __future__ import annotations
import math
import sys
from pathlib import Path
import numpy as np
from PIL import Image, ImageDraw, ImageFilter, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from gen_character import (  # noqa
    Canvas, S, OUT, U, SS, HEAD, HEAD_LO, HEAD_HI, LIMB, LIMB_LO, EAR_IN, EAR_IN_LO,
    BODY, BODY_LO, BODY_HI, BELLY, PAW, PAD, EYE, IRIS, WHITE, BLUSH, MOUTH, MOUTH_IN,
    TONGUE, BROW, ACCENT, SWEAT, ZZZ, SPARK, STAR_ACC, FONTB, TAU, rot, star, font,
    rgba_to_rgb565a8, write_c_asset, draw_from_pose, draw_character
)
from live_pose import (
    empty_pose, pose_to_draw, state_motion, LiveCharacter,
    ARM_REST, ARM_LIFT, ARM_WAVE, ARM_CUP, ARM_FRONT, ARM_CHIN, ARM_BELLY,
    ARM_GESTURE, ARM_FIDGET, ARM_FROM_ID,
    EYE_OPEN, EYE_HAPPY, EYE_WIDE, EYE_CLOSED,
    MOUTH_SMILE, MOUTH_GRIN, MOUTH_O, MOUTH_SMALL, MOUTH_THINK, MOUTH_WAVY, MOUTH_TALK,
    BROW_NEUTRAL, BROW_RAISED, BROW_FOCUS, BROW_WORRIED, BROW_SLEEPY,
)

PARTS = ROOT / 'char_assets' / 'parts'
PARTS.mkdir(parents=True, exist_ok=True)


def crop_alpha(im: Image.Image, pad=2):
    a = np.asarray(im.split()[-1])
    ys, xs = np.where(a > 8)
    if len(xs) == 0:
        return im, (0, 0)
    x0, x1 = max(0, xs.min() - pad), min(im.width, xs.max() + pad + 1)
    y0, y1 = max(0, ys.min() - pad), min(im.height, ys.max() + pad + 1)
    return im.crop((x0, y0, x1, y1)), (x0, y0)


def save_part(name: str, im: Image.Image, pivot=None):
    """Save PNG + RGB565A8 + meta (pivot in part-local coords, and origin on 320 canvas)."""
    cropped, (ox, oy) = crop_alpha(im)
    cropped.save(PARTS / f'{name}.png')
    (PARTS / f'{name}.rgb565a8').write_bytes(rgba_to_rgb565a8(cropped))
    if pivot is None:
        # default pivot = center of cropped
        px, py = cropped.width / 2, cropped.height / 2
    else:
        # pivot given in full-canvas coords
        px, py = pivot[0] - ox, pivot[1] - oy
    meta = f'{cropped.width} {cropped.height} {ox} {oy} {px:.2f} {py:.2f}\n'
    (PARTS / f'{name}.meta').write_text(meta)
    return cropped, (ox, oy), (px, py)


def base_anchors():
    """Canonical anchors on the 320 canvas (no bob/tilt)."""
    cx, base_y = 160, 292
    head_cy0 = 130
    hcx, hcy = cx, head_cy0
    bcx, bcy = cx, 228
    return dict(cx=cx, base_y=base_y, hcx=hcx, hcy=hcy, bcx=bcx, bcy=bcy,
                HRX=88, HRY=80, BRX=60, BRY=50)


def draw_body_only():
    a = base_anchors()
    c = Canvas()
    bcx, bcy = a['bcx'], a['bcy']
    BRX, BRY = a['BRX'], a['BRY']
    # feet
    for side in (-1, 1):
        fx, fy = bcx + side * 36, 286
        c.ellipse(fx, fy + 3, 27, 17, BODY_LO)
        c.ellipse(fx, fy, 27, 16, BODY)
        c.ellipse(fx, fy + 3, 15, 8, BELLY)
        for k in (-1, 0, 1):
            c.ellipse(fx + k * 9, fy - 8, 3.2, 3.6, BODY_HI)
    c.ellipse(bcx, bcy + 4, BRX + 2, BRY, BODY_LO)
    c.ellipse(bcx, bcy, BRX, BRY, BODY)
    def body_mask(md):
        md.ellipse([S(bcx - BRX), S(bcy - BRY), S(bcx + BRX), S(bcy + BRY)], fill=255)
    c.clip_soft(body_mask, [('e', (bcx - BRX - 10, bcy + 30, bcx + BRX + 10, bcy + BRY + 20), (*BODY_LO[:3], 150))], 6)
    c.clip_soft(body_mask, [('e', (bcx - 44, bcy - BRY - 6, bcx - 4, bcy - 24), (255, 255, 255, 110))], 6)
    c.ellipse(bcx, bcy + 8, 36, 30, (214, 230, 255, 255))
    c.ellipse(bcx, bcy + 7, 33, 27, BELLY)
    star(c, bcx, bcy + 9, 11, (*STAR_ACC[:3], 235))
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    return save_part('body', img, pivot=(bcx, bcy))


def draw_shadow():
    c = Canvas()
    c.soft(160, 300, 86, 11, (150, 140, 210, 75), 5)
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    return save_part('shadow', img, pivot=(160, 300))


def draw_head_base():
    a = base_anchors()
    hcx, hcy = a['hcx'], a['hcy']
    HRX, HRY = a['HRX'], a['HRY']
    c = Canvas()
    c.ellipse(hcx, hcy + 4, HRX + 2, HRY + 1, HEAD_LO)
    c.ellipse(hcx, hcy, HRX, HRY, HEAD)
    def head_mask(md):
        md.ellipse([S(hcx - HRX), S(hcy - HRY), S(hcx + HRX), S(hcy + HRY)], fill=255)
    c.clip_soft(head_mask, [('e', (hcx - HRX - 10, hcy + 50, hcx + HRX + 10, hcy + HRY + 24), (*HEAD_LO[:3], 140))], 8)
    c.clip_soft(head_mask, [('e', (hcx - 66, hcy - HRY - 4, hcx - 14, hcy - 42), (255, 255, 255, 150))], 7)
    for k, (dx, hh) in enumerate(((-12, 12), (0, 18), (12, 12))):
        c.ellipse(hcx + dx, hcy - HRY + 6, 10, hh, HEAD)
        c.ellipse(hcx + dx, hcy - HRY + 4, 8, hh - 2, HEAD_HI)
    # cheeks / blush
    for side in (-1, 1):
        c.ellipse(hcx + side * 48, hcy + 28, 16, 10, BLUSH)
        c.ellipse(hcx + side * 52, hcy + 18, 2.2, 2.2, (255, 170, 190, 160))
        c.ellipse(hcx + side * 58, hcy + 22, 2.2, 2.2, (255, 170, 190, 140))
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    return save_part('head', img, pivot=(hcx, hcy))


def draw_ear(side):
    a = base_anchors()
    hcx, hcy = a['hcx'], a['hcy']
    c = Canvas()
    ex, ey = hcx + side * 60, hcy - 64
    c.ellipse(ex, ey + 2, 27, 27, HEAD_LO)
    c.ellipse(ex, ey, 26, 26, HEAD)
    c.ellipse(ex, ey + 2, 15, 15, EAR_IN_LO)
    c.ellipse(ex, ey + 1, 14, 14, EAR_IN)
    c.ellipse(ex - 4, ey - 3, 4, 3, (255, 232, 244, 200))
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    name = 'ear_l' if side < 0 else 'ear_r'
    return save_part(name, img, pivot=(ex, ey))


def draw_eyes(kind):
    """Full eye-pair sprite centered on head."""
    a = base_anchors()
    hcx, hcy = a['hcx'], a['hcy']
    c = Canvas()
    look = (0, 0)
    for side in (-1, 1):
        ex = hcx + side * 28
        ey = hcy - 6
        if kind == 'blink':
            c.stroke([(ex - 14, ey), (ex + 14, ey + 1)], EYE, 5)
        elif kind == 'happy':
            c.arc(ex, ey + 2, 14, 10, 200, 340, EYE, 5)
        elif kind == 'closed':
            c.arc(ex, ey + 2, 14, 9, 200, 340, EYE, 4.5)
        elif kind == 'wide':
            c.ellipse(ex, ey, 16, 18, EYE)
            c.ellipse(ex, ey, 12, 14, WHITE)
            c.ellipse(ex + look[0], ey + look[1], 7, 8, IRIS)
            c.ellipse(ex + look[0], ey + look[1], 4, 5, EYE)
            c.ellipse(ex - 4, ey - 5, 3.5, 3.5, WHITE)
        else:  # open
            c.ellipse(ex, ey, 15, 16, EYE)
            c.ellipse(ex, ey, 11, 12, WHITE)
            c.ellipse(ex + look[0], ey + look[1], 6.5, 7, IRIS)
            c.ellipse(ex + look[0], ey + look[1], 3.5, 4, EYE)
            c.ellipse(ex - 3.5, ey - 4, 3.2, 3.2, WHITE)
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    return save_part(f'eyes_{kind}', img, pivot=(hcx, hcy - 6))


def draw_brows(kind):
    a = base_anchors()
    hcx, hcy = a['hcx'], a['hcy']
    c = Canvas()
    for side in (-1, 1):
        bx = hcx + side * 28
        by = hcy - 28
        if kind == 'raised':
            c.arc(bx, by + 2, 14, 8, 200, 340, BROW, 4)
        elif kind == 'worried':
            c.stroke([(bx - 12, by - 2), (bx + 10, by + 6 * side * 0 + 4)], BROW, 4)
            # downward slant toward center
            c.stroke([(bx - side * 12, by - 4), (bx + side * 10, by + 6)], BROW, 4)
        elif kind == 'focus':
            c.stroke([(bx - 12, by + 2), (bx + 12, by)], BROW, 4)
        elif kind == 'sleepy':
            c.arc(bx, by + 4, 12, 7, 200, 340, BROW, 3.5)
        else:
            c.arc(bx, by + 4, 13, 7, 200, 340, BROW, 3.5)
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    return save_part(f'brows_{kind}', img, pivot=(hcx, hcy - 28))


def draw_mouth(kind, open_amt=0.0):
    a = base_anchors()
    hcx, hcy = a['hcx'], a['hcy']
    mx, my = hcx, hcy + 36
    c = Canvas()
    if kind == 'grin':
        c.arc(mx, my - 4, 20, 14, 20, 160, MOUTH, 5)
        c.ellipse(mx, my + 6, 8, 5, TONGUE)
    elif kind == 'smile':
        c.arc(mx, my - 4, 18, 13, 25, 155, MOUTH, 5)
    elif kind == 'small':
        c.arc(mx, my - 2, 12, 8, 25, 155, MOUTH, 4.5)
    elif kind == 'o':
        c.ellipse(mx, my + 5, 11, 13, MOUTH_IN)
        c.ellipse(mx, my + 10, 6, 5, TONGUE)
    elif kind == 'think':
        c.stroke([(mx - 12, my + 5), (mx + 6, my + 2)], MOUTH, 4.5)
    elif kind == 'wavy':
        pts = []
        for i in range(17):
            x = mx - 18 + i * 36 / 16
            y = my + 5 + math.sin(i / 16 * TAU * 1.5) * 4
            pts.append((x, y))
        c.stroke(pts, MOUTH, 4.5)
    elif kind == 'talk':
        o = open_amt
        if o < 0.18:
            c.arc(mx, my - 3, 16, 11, 25, 155, MOUTH, 5)
        else:
            oh = 6 + 20 * o
            ow = 13 + 11 * o if o < 0.7 else 24 - 4 * o
            c.ellipse(mx, my + oh * 0.35, ow + 1.5, oh + 1.5, MOUTH)
            c.ellipse(mx, my + oh * 0.35, ow, oh, MOUTH_IN)
            if o > 0.35:
                c.ellipse(mx, my + oh * 0.35 + oh * 0.45, ow * 0.6, oh * 0.3, TONGUE)
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    suffix = kind if kind != 'talk' else f'talk_{int(round(open_amt * 4))}'
    return save_part(f'mouth_{suffix}', img, pivot=(mx, my))


def draw_arm_part(side, kind, param=0.0):
    """Draw a single short arm into a transparent canvas; pivot at shoulder."""
    a = base_anchors()
    bcx, bcy, hcx, hcy = a['bcx'], a['bcy'], a['hcx'], a['hcy']
    # reuse arm_points logic
    sx, sy = bcx + side * 46, bcy - 20
    if kind == 'rest':
        ex, ey = sx + side * 15, sy + 27 + param
    elif kind == 'lift':
        ex, ey = sx + side * (15 + 9 * param), sy + 27 - 30 * param
    elif kind == 'wave':
        sx, sy = bcx + side * 54, bcy - 44
        ex, ey = hcx + side * (107 + 11 * param), hcy - 8 - 12 * param
    elif kind == 'cup':
        sx, sy = bcx + side * 54, bcy - 44
        ex, ey = hcx + side * 96, hcy + 22 + 4 * param
    elif kind == 'front':
        sx, sy = bcx + side * 52, bcy - 10
        ex, ey = bcx + side * 17, bcy + 8 + 3 * param
    elif kind == 'chin':
        sx, sy = bcx + side * 50, bcy - 22
        ex, ey = hcx + 26, hcy + 72 - 6 * param
    elif kind == 'belly':
        sx, sy = bcx + side * 52, bcy - 12
        ex, ey = bcx - 32, bcy + 14
    elif kind == 'gesture':
        ex, ey = sx + side * 25, sy + 2 - 12 * param
    elif kind == 'fidget':
        sx, sy = bcx + side * 52, bcy - 8
        ex, ey = bcx + side * 13, bcy + 14 + 4 * param
    else:
        ex, ey = sx + side * 15, sy + 27

    c = Canvas()
    mx, my = (sx + ex) / 2 + side * 6, (sy + ey) / 2 + 3
    pts = []
    for i in range(15):
        u = i / 14
        x = (1 - u) ** 2 * sx + 2 * (1 - u) * u * mx + u * u * ex
        y = (1 - u) ** 2 * sy + 2 * (1 - u) * u * my + u * u * ey
        pts.append((x, y, u))
    for (x, y, u) in pts:
        r = 17 - 3 * u
        c.ellipse(x, y + 1.5, r + 1.5, r + 1.5, LIMB_LO)
    for (x, y, u) in pts:
        r = 17 - 3 * u
        c.ellipse(x, y, r, r, LIMB)
    c.ellipse(ex, ey + 1.5, 18.5, 17.5, LIMB_LO)
    c.ellipse(ex, ey, 18, 17, PAW)
    c.ellipse(ex, ey + 4, 8, 6, PAD)
    ang = math.atan2(ey - my, ex - mx)
    for k in (-1, 0, 1):
        tx = ex + k * 7.5 * math.cos(ang + math.pi / 2) + math.cos(ang) * 8
        ty = ey + k * 7.5 * math.sin(ang + math.pi / 2) + math.sin(ang) * 8
        c.ellipse(tx, ty, 3.4, 3.4, PAD)
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    side_c = 'l' if side < 0 else 'r'
    # quantize param for filename
    pq = int(round(param * 2))  # -2..2 typically
    name = f'arm_{side_c}_{kind}_{pq:+d}'
    return save_part(name, img, pivot=(sx, sy))


def draw_extras_sheet():
    """Simple extras as separate small sprites."""
    # question mark
    c = Canvas()
    f = font(54)
    c.d.text((S(40), S(40)), '?', font=f, fill=(150, 130, 210, 230))
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    save_part('ex_question', img, pivot=(60, 70))
    # sweat
    c = Canvas()
    sx, sy = 60, 60
    c.poly([(sx, sy - 18), (sx - 11, sy + 4), (sx + 11, sy + 4)], SWEAT)
    c.ellipse(sx, sy + 6, 11, 11, SWEAT)
    c.ellipse(sx - 3, sy + 3, 3, 4, (255, 255, 255, 200))
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    save_part('ex_sweat', img, pivot=(sx, sy))
    # z
    for i, sz in enumerate((28, 36, 46)):
        c = Canvas()
        f = font(sz)
        c.d.text((S(40), S(40)), 'Z' if i else 'z', font=f, fill=ZZZ)
        img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
        save_part(f'ex_z{i}', img, pivot=(50, 55))
    # spark
    c = Canvas()
    star(c, 60, 60, 13, SPARK)
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    save_part('ex_spark', img, pivot=(60, 60))
    # think dot
    c = Canvas()
    c.ellipse(40, 40, 10, 10, (168, 156, 228, 235))
    img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
    save_part('ex_dot', img, pivot=(40, 40))
    # listen / talk / wave arcs approximated as small arc sprites
    for name, args in [
        ('ex_arc_l', (60, 60, 28, 28, 120, 240)),
        ('ex_arc_r', (60, 60, 28, 28, -60, 60)),
        ('ex_arc_wave', (60, 60, 32, 32, -100, -20)),
    ]:
        c = Canvas()
        c.arc(*args, ACCENT, 4.5)
        img = c.img.resize((OUT, OUT), Image.Resampling.LANCZOS)
        save_part(name, img, pivot=(60, 60))


def main():
    print('generating parts…')
    draw_shadow()
    draw_body_only()
    draw_head_base()
    draw_ear(-1)
    draw_ear(1)
    for k in ('open', 'blink', 'happy', 'wide', 'closed'):
        draw_eyes(k)
    for k in ('neutral', 'raised', 'focus', 'worried', 'sleepy'):
        draw_brows(k)
    for k in ('smile', 'grin', 'o', 'small', 'think', 'wavy'):
        draw_mouth(k)
    for o in (0.0, 0.25, 0.5, 0.75, 1.0):
        draw_mouth('talk', o)
    kinds = ['rest', 'lift', 'wave', 'cup', 'front', 'chin', 'belly', 'gesture', 'fidget']
    for side in (-1, 1):
        for kind in kinds:
            params = [0.0]
            if kind in ('wave', 'cup', 'front', 'gesture', 'fidget', 'lift', 'chin', 'rest'):
                params = [-1.0, -0.5, 0.0, 0.5, 1.0]
            for param in params:
                draw_arm_part(side, kind, param)
    draw_extras_sheet()

    # size report
    total = sum(f.stat().st_size for f in PARTS.glob('*.rgb565a8'))
    n = len(list(PARTS.glob('*.rgb565a8')))
    print(f'parts: {n} rgb565a8 files, {total} bytes ({total/1024/1024:.2f} MB)')
    # also emit a C catalog header listing names
    names = sorted(p.stem for p in PARTS.glob('*.meta'))
    (PARTS / 'catalog.txt').write_text('\n'.join(names) + '\n')
    print('catalog', len(names))


if __name__ == '__main__':
    main()
