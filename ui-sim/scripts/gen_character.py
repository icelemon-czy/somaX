#!/usr/bin/env python3
"""Pastel cartoon companion "小伴" (round-3): fuller body + limbs, soft shading,
and a readable looping action per state.

Draws at SS x supersampling on a 320-unit canvas, outputs 320x320 RGBA.
Everything is placed so the silhouette (incl. waving arm, Zzz, ?, sparkles)
stays inside the 320 canvas after tilt / lean transforms."""
from __future__ import annotations
import math
from pathlib import Path
from PIL import Image, ImageDraw, ImageFilter, ImageFont
import numpy as np

ROOT = Path('/workspace/korvo-claudevoice/character-live-sample')
STILL_DIR = ROOT / 'char_assets' / 'stills'
ANIM_DIR = ROOT / 'char_assets' / 'anim'
PREV_DIR = ROOT / 'char_assets' / 'preview'
OUT = 320
SS = 3
U = OUT * SS

# palette (same lavender family as before, a touch more saturated for separation)
HEAD = (203, 192, 248, 255)
HEAD_LO = (166, 151, 226, 255)
HEAD_HI = (238, 234, 255, 255)
LIMB = (194, 182, 244, 255)
LIMB_LO = (160, 145, 222, 255)
EAR_IN = (246, 196, 226, 255)
EAR_IN_LO = (232, 168, 208, 255)
BODY = (168, 203, 248, 255)
BODY_LO = (128, 166, 228, 255)
BODY_HI = (206, 226, 255, 255)
BELLY = (232, 242, 255, 255)
PAW = (240, 236, 255, 255)
PAD = (246, 178, 208, 255)
EYE = (50, 46, 92, 255)
IRIS = (104, 94, 176, 255)
WHITE = (255, 255, 255, 255)
BLUSH = (255, 146, 178, 130)
MOUTH = (104, 74, 112, 255)
MOUTH_IN = (86, 56, 96, 255)
TONGUE = (244, 140, 164, 255)
BROW = (84, 76, 134, 255)
ACCENT = (118, 140, 240, 255)
SWEAT = (140, 196, 250, 240)
ZZZ = (140, 128, 200, 225)
SPARK = (250, 200, 110, 255)
STAR_ACC = (255, 214, 120, 255)
FONTB = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
TAU = 2 * math.pi


def S(v):
    return v * SS


def rot(px, py, cx, cy, deg):
    a = math.radians(deg)
    dx, dy = px - cx, py - cy
    return (cx + dx * math.cos(a) - dy * math.sin(a), cy + dx * math.sin(a) + dy * math.cos(a))


class Canvas:
    def __init__(self):
        self.img = Image.new('RGBA', (U, U), (0, 0, 0, 0))
        self.d = ImageDraw.Draw(self.img)

    def ellipse(self, cx, cy, rx, ry, fill):
        self.d.ellipse([S(cx - rx), S(cy - ry), S(cx + rx), S(cy + ry)], fill=fill)

    def stroke(self, pts, color, w):
        p = [(S(x), S(y)) for x, y in pts]
        self.d.line(p, fill=color, width=max(1, int(S(w))), joint='curve')
        r = S(w) / 2
        for (x, y) in (p[0], p[-1]):
            self.d.ellipse([x - r, y - r, x + r, y + r], fill=color)

    def arc(self, cx, cy, rx, ry, a0, a1, color, w):
        self.d.arc([S(cx - rx), S(cy - ry), S(cx + rx), S(cy + ry)], a0, a1,
                   fill=color, width=max(1, int(S(w))))
        r = S(w) / 2
        for a in (a0, a1):
            x = S(cx) + S(rx) * math.cos(math.radians(a))
            y = S(cy) + S(ry) * math.sin(math.radians(a))
            self.d.ellipse([x - r, y - r, x + r, y + r], fill=color)

    def poly(self, pts, fill):
        self.d.polygon([(S(x), S(y)) for x, y in pts], fill=fill)

    def clip_soft(self, mask_draw, shapes, blur):
        """shapes: list of (kind, args...) drawn onto a layer, blurred, and clipped to mask."""
        layer = Image.new('RGBA', (U, U), (0, 0, 0, 0))
        ld = ImageDraw.Draw(layer)
        for kind, box, col in shapes:
            b = [S(v) for v in box]
            if kind == 'e':
                ld.ellipse(b, fill=col)
        layer = layer.filter(ImageFilter.GaussianBlur(S(blur)))
        mask = Image.new('L', (U, U), 0)
        mask_draw(ImageDraw.Draw(mask))
        a = layer.getchannel('A')
        a = Image.fromarray((np.asarray(a).astype(np.uint16) * np.asarray(mask).astype(np.uint16) // 255).astype(np.uint8))
        layer.putalpha(a)
        self.img = Image.alpha_composite(self.img, layer)
        self.d = ImageDraw.Draw(self.img)

    def soft(self, cx, cy, rx, ry, color, blur):
        layer = Image.new('RGBA', (U, U), (0, 0, 0, 0))
        ImageDraw.Draw(layer).ellipse([S(cx - rx), S(cy - ry), S(cx + rx), S(cy + ry)], fill=color)
        layer = layer.filter(ImageFilter.GaussianBlur(S(blur)))
        self.img = Image.alpha_composite(self.img, layer)
        self.d = ImageDraw.Draw(self.img)


def blink_at(t, start, dur=0.09):
    if start <= t < start + dur:
        return math.sin((t - start) / dur * math.pi)
    return 0.0


def pulse(x):
    """0..1 smooth bump"""
    x = max(0.0, min(1.0, x))
    return math.sin(x * math.pi)


def star(c: Canvas, cx, cy, r, color):
    pts = []
    for i in range(8):
        a = math.radians(i * 45 - 90)
        rr = r if i % 2 == 0 else r * 0.4
        pts.append((cx + rr * math.cos(a), cy + rr * math.sin(a)))
    c.poly(pts, color)


def font(sz):
    try:
        return ImageFont.truetype(FONTB, int(S(sz)))
    except Exception:
        return ImageFont.load_default()


# ---------------------------------------------------------------- poses
def pose_for(state, t):
    ph = t * TAU
    p = dict(bob=0.0, tilt=0.0, lean=0.0, squash=0.0, blink=0.0,
             eyes='open', look=(0.0, 0.0), brow='neutral', mouth='smile', mouth_open=0.0,
             arm_l=('rest',), arm_r=('rest',), ear_l=0.0, ear_r=0.0,
             extras=[], blush=1.0, shadow=1.0)
    p['blink'] = blink_at(t, 0.80)

    if state == 'idle':
        br = math.sin(ph)                      # breathing
        p['bob'] = -br * 5
        p['squash'] = br * 0.025
        p['blink'] = max(blink_at(t, 0.55, 0.10), blink_at(t, 0.63, 0.10) if False else 0, p['blink'])
        p['mouth'] = 'grin'
        p['arm_l'] = ('rest', -3 * br)
        p['arm_r'] = ('rest', -3 * br)
        # small paw lift once per loop
        lift = pulse((t - 0.28) / 0.22)
        p['arm_r'] = ('lift', lift)
        # ear wiggle once
        p['ear_l'] = 10 * pulse((t - 0.10) / 0.16) * math.sin((t - 0.10) / 0.16 * TAU * 1.5) if 0.10 <= t < 0.26 else 0
        p['shadow'] = 1.0 - 0.06 * br
    elif state == 'ready':
        hop = abs(math.sin(ph))                 # two hops per loop
        p['bob'] = -hop * 6
        p['squash'] = (hop - 0.5) * 0.05
        p['shadow'] = 1.0 - 0.18 * hop
        p['mouth'] = 'grin'
        p['brow'] = 'raised'
        p['eyes'] = 'happy' if 0.2 < t < 0.45 else 'open'
        p['blink'] = 0.0
        wav = math.sin(ph * 3)                  # three swings per loop
        p['arm_r'] = ('wave', wav)
        p['arm_l'] = ('rest', -4 * hop)
        p['ear_l'] = p['ear_r'] = -6 * hop
        p['extras'] = ['wave_lines']
    elif state == 'listening':
        p['tilt'] = 10 + 7 * math.sin(ph)
        p['bob'] = math.sin(ph) * 4
        p['look'] = (4.0, -1.0)
        p['brow'] = 'raised'
        p['mouth'] = 'small'
        p['blink'] = blink_at(t, 0.86, 0.08)
        tw = pulse((t - 0.40) / 0.18)
        p['ear_l'] = 8 * math.sin(ph)
        p['ear_r'] = 16 * tw * math.sin((t - 0.40) / 0.18 * TAU * 1.5) if tw > 0 else 0
        p['arm_l'] = ('cup', math.sin(ph))
        p['extras'] = ['listen_marks']
    elif state == 'user_speaking':
        nod = math.sin(ph * 2)                  # two nods per loop
        p['lean'] = 0.05 + 0.06 * (0.5 + 0.5 * nod)
        p['bob'] = nod * 7
        p['tilt'] = -8 + 4 * nod
        p['eyes'] = 'wide'
        p['look'] = (-3.0, 0.0)
        p['brow'] = 'raised'
        p['mouth'] = 'o'
        p['blink'] = blink_at(t, 0.90, 0.06)
        p['arm_l'] = ('front', nod)
        p['arm_r'] = ('front', nod)
        p['extras'] = ['react_spark']
    elif state == 'working':
        p['bob'] = math.sin(ph) * 3
        # eyes glance: up-right, then up-left, then back
        if t < 0.40:
            lx = 9
        elif t < 0.52:
            lx = 9 - 18 * (t - 0.40) / 0.12
        elif t < 0.86:
            lx = -9
        elif t < 0.98:
            lx = -9 + 18 * (t - 0.86) / 0.12
        else:
            lx = 9
        p['look'] = (lx, -10.0)
        p['tilt'] = -3 + 3 * math.sin(ph)
        p['brow'] = 'focus'
        p['mouth'] = 'think'
        p['blink'] = blink_at(t, 0.70, 0.08)
        tap = abs(math.sin(ph * 3))             # chin tapping
        p['arm_r'] = ('chin', tap)
        p['arm_l'] = ('belly', 0)
        p['extras'] = ['think_dots']
    elif state == 'replying':
        p['bob'] = math.sin(ph * 2) * 5
        p['tilt'] = 2.5 * math.sin(ph)
        p['eyes'] = 'happy'
        p['brow'] = 'raised'
        p['blink'] = 0.0
        p['mouth'] = 'talk'
        p['mouth_open'] = 0.5 + 0.5 * math.sin(ph * 4 - math.pi / 2)
        g = math.sin(ph * 2)
        p['arm_l'] = ('gesture', -g)
        p['arm_r'] = ('gesture', g)
        p['extras'] = ['talk_marks']
    elif state == 'error':
        p['tilt'] = 5.5 * math.sin(ph * 2)      # worried wobble
        p['bob'] = math.sin(ph) * 2
        p['look'] = (2.0 * math.sin(ph * 2), 3.0)
        p['brow'] = 'worried'
        p['mouth'] = 'wavy'
        p['blink'] = blink_at(t, 0.45, 0.10)
        p['arm_l'] = ('fidget', math.sin(ph * 2))
        p['arm_r'] = ('fidget', -math.sin(ph * 2))
        p['blush'] = 0.8
        p['extras'] = ['sweat', 'question']
    elif state == 'ended':
        br = math.sin(ph)
        p['bob'] = -br * 4
        p['squash'] = br * 0.03
        p['eyes'] = 'closed'
        p['brow'] = 'sleepy'
        p['mouth'] = 'small'
        p['blink'] = 0.0
        p['tilt'] = 3 * math.sin(ph)
        wav = math.sin(ph * 2)
        p['arm_r'] = ('wave', wav)
        p['arm_l'] = ('rest', 0)
        p['extras'] = ['zzz', 'wave_lines']
    return p


# ---------------------------------------------------------------- drawing
def draw_from_pose(p: dict, t: float = 0.0) -> Image.Image:
    """Draw character from a pose dict (bob/tilt/arms/...). Same look as approved stills."""
    c = Canvas()
    ph = t * TAU
    bob = p['bob']

    cx = 160 + float(p.get('cx_off', 0.0))
    base_y = 292                                   # feet bottom
    # proportions (canvas units)
    HRX, HRY = 88, 80
    head_cy0 = 130

    sq = p['squash']
    # body breathes: squash changes height slightly
    bscale = 1.0 + sq

    def Y(y):
        return base_y - (base_y - y) * bscale + bob

    hcx, hcy = cx, Y(head_cy0)
    bcx = cx
    bcy = Y(228)
    BRX, BRY = 60, 50

    # ground shadow
    sh = p['shadow']
    c.soft(160, 300, 86 * sh, 11 * sh, (150, 140, 210, int(75 * sh)), 5)

    # ---- feet (behind body)
    for side in (-1, 1):
        fx, fy = bcx + side * 36, Y(286)
        c.ellipse(fx, fy + 3, 27, 17, BODY_LO)
        c.ellipse(fx, fy, 27, 16, BODY)
        c.ellipse(fx, fy + 3, 15, 8, BELLY)
        for k in (-1, 0, 1):
            c.ellipse(fx + k * 9, fy - 8, 3.2, 3.6, BODY_HI)

    # ---- body
    c.ellipse(bcx, bcy + 4, BRX + 2, BRY, BODY_LO)
    c.ellipse(bcx, bcy, BRX, BRY, BODY)
    # shading: soft lower rim + upper highlight clipped to body
    def body_mask(md):
        md.ellipse([S(bcx - BRX), S(bcy - BRY), S(bcx + BRX), S(bcy + BRY)], fill=255)
    c.clip_soft(body_mask, [('e', (bcx - BRX - 10, bcy + 30, bcx + BRX + 10, bcy + BRY + 20), (*BODY_LO[:3], 150))], 6)
    c.clip_soft(body_mask, [('e', (bcx - 44, bcy - BRY - 6, bcx - 4, bcy - 24), (255, 255, 255, 110))], 6)
    # belly patch with a tiny star
    c.ellipse(bcx, bcy + 8, 36, 30, (214, 230, 255, 255))
    c.ellipse(bcx, bcy + 7, 33, 27, BELLY)
    star(c, bcx, bcy + 9, 11, (*STAR_ACC[:3], 235))

    # ---- arms
    def arm_points(side, spec):
        sx, sy = bcx + side * 46, bcy - 20
        kind = spec[0]
        if kind == 'rest':
            lift = spec[1] if len(spec) > 1 else 0
            ex, ey = sx + side * 15, sy + 27 + lift
        elif kind == 'lift':
            k = spec[1]
            ex, ey = sx + side * (15 + 9 * k), sy + 27 - 30 * k
        elif kind == 'wave':
            w = spec[1]
            # short raised paw beside the head, swinging outward/inward
            sx, sy = bcx + side * 54, bcy - 44
            ex, ey = hcx + side * (107 + 11 * w), hcy - 8 - 12 * w
        elif kind == 'cup':
            w = spec[1]
            sx, sy = bcx + side * 54, bcy - 44
            ex, ey = hcx + side * 96, hcy + 22 + 4 * w
        elif kind == 'front':
            w = spec[1]
            sx, sy = bcx + side * 52, bcy - 10
            ex, ey = bcx + side * 17, bcy + 8 + 3 * w
        elif kind == 'chin':
            k = spec[1]
            sx, sy = bcx + side * 50, bcy - 22
            ex, ey = hcx + 26, hcy + 72 - 6 * k
        elif kind == 'belly':
            sx, sy = bcx + side * 52, bcy - 12
            ex, ey = bcx - 32, bcy + 14
        elif kind == 'gesture':
            w = spec[1]
            ex, ey = sx + side * 25, sy + 2 - 12 * w
        elif kind == 'fidget':
            w = spec[1]
            sx, sy = bcx + side * 52, bcy - 8
            ex, ey = bcx + side * 13, bcy + 14 + 4 * w
        else:
            ex, ey = sx + side * 15, sy + 27
        return (sx, sy), (ex, ey)

    def draw_arm(side, spec, paw_pads=True):
        (sx, sy), (ex, ey) = arm_points(side, spec)
        # slight outward bend
        mx, my = (sx + ex) / 2 + side * 6, (sy + ey) / 2 + 3
        pts = []
        for i in range(15):
            u = i / 14
            x = (1 - u) ** 2 * sx + 2 * (1 - u) * u * mx + u * u * ex
            y = (1 - u) ** 2 * sy + 2 * (1 - u) * u * my + u * u * ey
            pts.append((x, y, u))
        # darker rim first (separation from head / body), then fill
        for (x, y, u) in pts:
            r = 17 - 3 * u
            c.ellipse(x, y + 1.5, r + 1.5, r + 1.5, LIMB_LO)
        for (x, y, u) in pts:
            r = 17 - 3 * u
            c.ellipse(x, y, r, r, LIMB)
        # paw
        c.ellipse(ex, ey + 1.5, 18.5, 17.5, LIMB_LO)
        c.ellipse(ex, ey, 18, 17, PAW)
        if paw_pads:
            # pads on the side facing the viewer: big pad + 3 toes
            c.ellipse(ex, ey + 4, 8, 6, PAD)
            ang = math.atan2(ey - my, ex - mx)
            for k in (-1, 0, 1):
                a = ang + math.pi + k * 0.75 + math.pi  # toward finger tips
                tx = ex + math.cos(ang) * 9 * 0 + k * 7.5 * math.cos(ang + math.pi / 2) + math.cos(ang) * 8
                ty = ey + k * 7.5 * math.sin(ang + math.pi / 2) + math.sin(ang) * 8
                c.ellipse(tx, ty, 3.4, 3.4, PAD)
        return ex, ey

    # Arms whose paw sits over the face/torso are drawn after the head.
    FRONT_KINDS = {'wave', 'cup', 'chin', 'front', 'fidget', 'belly'}
    front = []
    if p['arm_l'][0] in FRONT_KINDS:
        front.append('l')
    if p['arm_r'][0] in FRONT_KINDS:
        front.append('r')
    tips = {}
    if 'l' not in front:
        tips['l'] = draw_arm(-1, p['arm_l'])
    if 'r' not in front:
        tips['r'] = draw_arm(1, p['arm_r'])

    # ---- ears
    for side, key in ((-1, 'ear_l'), (1, 'ear_r')):
        ex, ey = hcx + side * 60, hcy - 64
        ex, ey = rot(ex, ey, hcx, hcy, side * p[key])
        c.ellipse(ex, ey + 2, 27, 27, HEAD_LO)
        c.ellipse(ex, ey, 26, 26, HEAD)
        c.ellipse(ex, ey + 2, 15, 15, EAR_IN_LO)
        c.ellipse(ex, ey + 1, 14, 14, EAR_IN)
        c.ellipse(ex - 4, ey - 3, 4, 3, (255, 232, 244, 200))

    # ---- head
    hry = HRY * (1.0 + sq * 0.6)
    hrx = HRX * (1.0 - sq * 0.4)
    c.ellipse(hcx, hcy + 4, hrx + 2, hry + 1, HEAD_LO)
    c.ellipse(hcx, hcy, hrx, hry, HEAD)

    def head_mask(md):
        md.ellipse([S(hcx - hrx), S(hcy - hry), S(hcx + hrx), S(hcy + hry)], fill=255)
    # lower shade and top-left highlight
    c.clip_soft(head_mask, [('e', (hcx - hrx - 10, hcy + 50, hcx + hrx + 10, hcy + hry + 24), (*HEAD_LO[:3], 140))], 8)
    c.clip_soft(head_mask, [('e', (hcx - 66, hcy - hry - 4, hcx - 14, hcy - 42), (255, 255, 255, 150))], 7)
    # fur tuft on top
    for k, (dx, hh) in enumerate(((-12, 12), (0, 18), (12, 12))):
        tx = hcx + dx
        ty = hcy - hry + 6
        c.poly([(tx - 9, ty + 4), (tx + dx * 0.5, ty - hh), (tx + 9, ty + 4)], HEAD)
    c.ellipse(hcx, hcy - hry + 5, 20, 6, HEAD)
    # cheek fur tufts
    for side in (-1, 1):
        bx = hcx + side * (hrx - 4)
        by = hcy + 22
        c.poly([(bx - side * 6, by - 12), (bx + side * 12, by - 4), (bx - side * 2, by - 1)], HEAD)
        c.poly([(bx - side * 6, by + 0), (bx + side * 13, by + 9), (bx - side * 2, by + 11)], HEAD)

    # blush
    for side in (-1, 1):
        c.soft(hcx + side * 56, hcy + 28, 22, 12, (*BLUSH[:3], int(BLUSH[3] * p['blush'])), 4)
        # tiny cheek dots
        for k in (-1, 1):
            c.ellipse(hcx + side * 56 + k * 7, hcy + 30, 1.8, 1.8, (236, 110, 150, int(120 * p['blush'])))

    look_x, look_y = p['look']
    bl = p['blink']
    eyes = p['eyes']

    # ---- eyes
    eye_y = hcy - 6 + look_y
    sep = 36
    for side in (-1, 1):
        ex = hcx + side * sep + look_x
        closed = bl > 0.55
        if eyes == 'closed' or eyes == 'happy' or closed:
            c.arc(ex, eye_y + 8, 19, 17, 200, 340, EYE, 6)
            # lashes
            lx = ex + side * 17
            c.stroke([(lx, eye_y + 2), (lx + side * 6, eye_y - 3)], EYE, 3.5)
        elif eyes == 'sleepy':
            c.ellipse(ex, eye_y + 4, 20, 12, WHITE)
        else:
            wide = eyes == 'wide'
            rx, ry = (23, 30) if wide else (21, 26)
            if 0.0 < bl <= 0.55:
                ry *= 1 - bl
            c.ellipse(ex, eye_y, rx + 1.5, ry + 1.5, (120, 110, 180, 90))
            c.ellipse(ex, eye_y, rx, ry, WHITE)
            px, py = ex + look_x * 0.7, eye_y + 2 + look_y * 0.4
            irx, iry = (15, 21) if wide else (14, 19)
            c.ellipse(px, py, irx, iry, EYE)
            c.ellipse(px, py + 8, irx * 0.72, iry * 0.45, IRIS)
            c.ellipse(px - 6, py - 9, 6.5, 7.5, WHITE)
            c.ellipse(px + 6, py + 8, 3.2, 3.5, (255, 255, 255, 180))
            # upper lash line
            c.arc(ex, eye_y, rx, ry, 205, 335, EYE, 3.5)

    # ---- brows
    brow = p['brow']
    brow_y = eye_y - 38
    for side in (-1, 1):
        bx = hcx + side * sep + look_x * 0.5
        if brow == 'worried':
            inner = (bx - side * 16, brow_y - 7)
            outer = (bx + side * 16, brow_y + 7)
            c.stroke([outer, inner], BROW, 5)
        elif brow == 'raised':
            c.arc(bx, brow_y + 8, 17, 9, 200, 340, BROW, 4.5)
        elif brow == 'focus':
            if side == -1:
                c.stroke([(bx - 16, brow_y + 4), (bx + 16, brow_y - 2)], BROW, 5)
            else:
                c.arc(bx, brow_y + 6, 17, 9, 200, 340, BROW, 4.5)
        elif brow == 'sleepy':
            c.stroke([(bx - 14, brow_y + 2), (bx + 14, brow_y + 4)], BROW, 4)
        else:
            c.arc(bx, brow_y + 6, 16, 7, 205, 335, BROW, 4)

    # ---- mouth
    mx, my = hcx + look_x * 0.3, hcy + 40
    # tiny nose
    c.ellipse(mx, my - 12, 5, 3.4, (150, 110, 170, 200))
    mouth = p['mouth']
    if mouth == 'grin':
        c.d.pieslice([S(mx - 23), S(my - 14), S(mx + 23), S(my + 18)], 8, 172, fill=MOUTH_IN)
        c.d.pieslice([S(mx - 13), S(my + 3), S(mx + 13), S(my + 17)], 8, 172, fill=TONGUE)
    elif mouth == 'smile':
        c.arc(mx, my - 4, 18, 13, 25, 155, MOUTH, 5)
    elif mouth == 'small':
        c.arc(mx, my - 2, 12, 8, 25, 155, MOUTH, 4.5)
    elif mouth == 'o':
        c.ellipse(mx, my + 5, 11, 13, MOUTH_IN)
        c.ellipse(mx, my + 10, 6, 5, TONGUE)
    elif mouth == 'talk':
        o = p['mouth_open']
        if o < 0.18:
            c.arc(mx, my - 3, 16, 11, 25, 155, MOUTH, 5)
        else:
            oh = 6 + 20 * o
            ow = 13 + 11 * o if o < 0.7 else 24 - 4 * o
            c.ellipse(mx, my + oh * 0.35, ow + 1.5, oh + 1.5, MOUTH)
            c.ellipse(mx, my + oh * 0.35, ow, oh, MOUTH_IN)
            if o > 0.35:
                c.ellipse(mx, my + oh * 0.35 + oh * 0.45, ow * 0.6, oh * 0.3, TONGUE)
            if o > 0.75:
                # upper teeth hint
                c.d.pieslice([S(mx - ow * 0.7), S(my + oh * 0.35 - oh - 1), S(mx + ow * 0.7), S(my + oh * 0.35 - oh + 9)], 0, 180, fill=(255, 250, 255, 230))
    elif mouth == 'wavy':
        pts = []
        for i in range(17):
            x = mx - 18 + i * 36 / 16
            y = my + 5 + math.sin(i / 16 * TAU * 1.5) * 4
            pts.append((x, y))
        c.stroke(pts, MOUTH, 4.5)
    elif mouth == 'think':
        c.stroke([(mx - 12, my + 5), (mx + 6, my + 2)], MOUTH, 4.5)

    # ---- front arms
    if 'l' in front:
        tips['l'] = draw_arm(-1, p['arm_l'])
    if 'r' in front:
        tips['r'] = draw_arm(1, p['arm_r'])

    # ---- extras
    for e in p['extras']:
        if e == 'sweat':
            # slides down along the side of the head, fades at the end
            u = t
            sx = hcx + 72 + 6 * u
            sy = hcy - 58 + 70 * u
            a = int(240 * (1.0 if u < 0.8 else max(0.0, 1 - (u - 0.8) / 0.2)))
            if a > 0:
                c.poly([(sx, sy - 18), (sx - 11, sy + 4), (sx + 11, sy + 4)], (*SWEAT[:3], a))
                c.ellipse(sx, sy + 6, 11, 11, (*SWEAT[:3], a))
                c.ellipse(sx - 3, sy + 3, 3, 4, (255, 255, 255, int(a * 0.8)))
        elif e == 'question':
            f = font(54)
            b = 10 * math.sin(ph)
            a = int(200 + 40 * math.sin(ph))
            c.d.text((S(hcx - 124), S(hcy - 120 + b)), '?', font=f, fill=(150, 130, 210, a))
        elif e == 'think_dots':
            for i, (dx, dy, r) in enumerate([(76, -68, 7), (92, -90, 10), (104, -112, 14)]):
                seg = (t * 1.0)
                # appear one by one in first 60%, hold, fade together in last 15%
                appear = min(1.0, max(0.0, (t - 0.05 - i * 0.18) / 0.10))
                fade = 1.0 if t < 0.85 else max(0.0, 1 - (t - 0.85) / 0.13)
                a = appear * fade
                if a > 0:
                    rr = r * (0.6 + 0.4 * a)
                    c.ellipse(hcx + dx, hcy + dy - 4 * a, rr, rr, (168, 156, 228, int(235 * a)))
        elif e == 'listen_marks':
            for i, r in enumerate((16, 28)):
                a = int(110 + 130 * (0.5 + 0.5 * math.sin(ph * 2 - i * 1.2)))
                rr = r + 3 * math.sin(ph * 2 - i * 1.2)
                c.arc(hcx - 114, hcy - 4, rr, rr, 120, 240, (*ACCENT[:3], a), 4.5)
        elif e == 'react_spark':
            for i, (dx, dy, r) in enumerate([(108, -62, 13), (126, -30, 8), (112, -2, 6)]):
                a = 0.5 + 0.5 * math.sin(ph * 3 + i * 2.1)
                star(c, hcx + dx, hcy + dy, r * (0.55 + 0.6 * a), (*SPARK[:3], int(120 + 135 * a)))
        elif e == 'talk_marks':
            o = p['mouth_open']
            for side in (-1, 1):
                for i, r in enumerate((14, 26)):
                    a = int(80 + 160 * o * (1 - i * 0.25))
                    rr = r + 5 * o
                    if side == 1:
                        c.arc(hcx + 118, hcy + 12, rr, rr, -60, 60, (*ACCENT[:3], a), 4.5)
                    else:
                        c.arc(hcx - 118, hcy + 12, rr, rr, 120, 240, (*ACCENT[:3], a), 4.5)
        elif e == 'wave_lines':
            ex, ey = tips['r']
            w = p['arm_r'][1]
            for i, r in enumerate((22, 32)):
                a = int(120 + 80 * abs(w))
                c.arc(ex + 2, ey + 2, r, r, -100, -20, (*ACCENT[:3], a - i * 40), 4)
        elif e == 'zzz':
            fonts = [font(s) for s in (28, 36, 46)]
            for i, (dx, dy) in enumerate([(64, -78), (80, -100), (94, -120)]):
                u = (t + i / 3) % 1.0
                a = int(230 * math.sin(u * math.pi))
                c.d.text((S(hcx + dx + 8 * u), S(hcy + dy - 8 * u)), 'z' if i == 0 else 'Z',
                         font=fonts[i], fill=(*ZZZ[:3], a))

    img = c.img
    if abs(p['tilt']) > 0.01:
        img = img.rotate(p['tilt'], resample=Image.Resampling.BICUBIC, center=(S(cx), S(296)))
    if float(p.get('cx_off', 0)) >= 30:
        # listening: keep the tilted feet above the bottom edge
        img = img.transform(img.size, Image.Transform.AFFINE, (1, 0, 0, 0, 1, S(8)),
                            resample=Image.Resampling.BICUBIC)
    if p['lean'] > 0:
        k = 1.0 + p['lean'] * 0.8
        w2 = int(U * k)
        big = img.resize((w2, w2), Image.Resampling.BICUBIC)
        ox = (w2 - U) // 2
        oy = w2 - U
        img = big.crop((ox, oy, ox + U, oy + U))
    return img.resize((OUT, OUT), Image.Resampling.LANCZOS)



def draw_character(state: str, t: float = 0.0) -> Image.Image:
    p = pose_for(state, t)
    # mirror approved cx offsets into pose for the shared drawer
    if state == 'listening':
        p['cx_off'] = 38
    elif state == 'user_speaking':
        p['cx_off'] = -26
    elif state in ('ready', 'ended'):
        p['cx_off'] = -12
    else:
        p['cx_off'] = 0
    return draw_from_pose(p, t)


def rgba_to_rgb565a8(im: Image.Image) -> bytes:
    arr = np.asarray(im.convert('RGBA'))
    r = arr[:, :, 0].astype(np.uint16)
    g = arr[:, :, 1].astype(np.uint16)
    b = arr[:, :, 2].astype(np.uint16)
    a = arr[:, :, 3].astype(np.uint8)
    rgb565 = ((r & 0xF8) << 8) | ((g & 0xFC) << 3) | (b >> 3)
    return rgb565.astype('<u2').tobytes() + a.tobytes()


def write_c_asset(name: str, im: Image.Image, out_c: Path):
    blob = rgba_to_rgb565a8(im)
    w, h = im.size
    lines = [
        '#include <lvgl.h>',
        '#ifndef LV_ATTRIBUTE_MEM_ALIGN',
        '#define LV_ATTRIBUTE_MEM_ALIGN',
        '#endif',
        f'const LV_ATTRIBUTE_MEM_ALIGN LV_ATTRIBUTE_LARGE_CONST uint8_t {name}_map[] = {{',
    ]
    for i in range(0, len(blob), 16):
        chunk = blob[i:i + 16]
        lines.append('  ' + ', '.join(f'0x{b:02x}' for b in chunk) + ',')
    lines += [
        '};',
        f'const lv_image_dsc_t {name} = {{',
        '  .header = {',
        '    .magic = LV_IMAGE_HEADER_MAGIC,',
        '    .cf = LV_COLOR_FORMAT_RGB565A8,',
        '    .flags = 0,',
        f'    .w = {w},',
        f'    .h = {h},',
        f'    .stride = {w * 2},',
        '    .reserved_2 = 0',
        '  },',
        f'  .data_size = {len(blob)},',
        f'  .data = {name}_map,',
        '};',
        '',
    ]
    out_c.write_text("\n".join(lines) + "\n")


STATES_STILL = {
    'idle': ('idle', 0.05),
    'ready': ('ready', 0.45),
    'listening': ('listening', 0.20),
    'user_speaking': ('user_speaking', 0.25),
    'working': ('working', 0.20),
    'replying': ('replying', 0.25),
    'error': ('error', 0.10),
    'ended': ('ended', 0.30),
}

ANIM_PLAN = {k: (k, 16) for k in STATES_STILL}


def main():
    import sys
    STILL_DIR.mkdir(parents=True, exist_ok=True)
    ANIM_DIR.mkdir(parents=True, exist_ok=True)
    PREV_DIR.mkdir(parents=True, exist_ok=True)
    c_dir = ROOT / 'char_assets'
    for p in c_dir.glob('img_char_*.c'):
        p.unlink()

    for key, (st, t) in STATES_STILL.items():
        im = draw_character(st, t)
        im.save(STILL_DIR / f'{key}.png')
        write_c_asset(f'img_char_{key}', im, c_dir / f'img_char_{key}.c')
        print('still', key)

    for key, (st, n) in ANIM_PLAN.items():
        dest = ANIM_DIR / key
        dest.mkdir(parents=True, exist_ok=True)
        for p in dest.glob('*'):
            p.unlink()
        for i in range(n):
            im = draw_character(st, i / n)
            im.save(dest / f'{i:02d}.png')
            (dest / f'{i:02d}.rgb565a8').write_bytes(rgba_to_rgb565a8(im))
        print('anim', key, n)

    keys = list(STATES_STILL.keys())
    strip = Image.new('RGBA', (OUT * len(keys), OUT), (247, 246, 252, 255))
    for i, k in enumerate(keys):
        im = Image.open(STILL_DIR / f'{k}.png')
        strip.paste(im, (i * OUT, 0), im)
    strip.save(PREV_DIR / 'character_stills_strip.png')
    print('done')


if __name__ == '__main__':
    main()
