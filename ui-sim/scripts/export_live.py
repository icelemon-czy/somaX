#!/usr/bin/env python3
"""Export live-scenario media: continuous state machine with tweened transitions."""
from __future__ import annotations
import math
import sys
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from gen_character import draw_from_pose, draw_character
from live_pose import LiveCharacter, pose_to_draw

SHOT = ROOT / 'screenshots'
SHOT.mkdir(parents=True, exist_ok=True)
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
FONT_REG = '/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc'

SCENARIO = [
    # (state, hold_s, level_fn or None)
    ('idle', 1.2, None),
    ('ready', 1.4, None),
    ('listening', 1.4, lambda t: 40 + 30 * abs(math.sin(t * 6))),
    ('user_speaking', 1.4, lambda t: 55 + 40 * abs(math.sin(t * 8))),
    ('working', 1.5, None),
    ('replying', 1.6, lambda t: 50 + 45 * abs(math.sin(t * 10))),
    ('error', 1.3, None),
    ('ended', 1.5, None),
    ('idle', 1.0, None),
]
TWEEN_MS = 420
FPS = 20
LABELS = {
    'idle': '待机', 'ready': '准备中', 'listening': '在听',
    'user_speaking': '你在说', 'working': '在忙', 'replying': '在回答',
    'error': '出错了', 'ended': '聊完啦',
}


def font(sz, bold=True):
    try:
        return ImageFont.truetype(FONT if bold else FONT_REG, sz)
    except Exception:
        return ImageFont.load_default()


def render_char(L: LiveCharacter) -> Image.Image:
    return draw_from_pose(pose_to_draw(L.pose), L.time)


def make_page_frame(char: Image.Image, state: str, subtitle: str = '') -> Image.Image:
    """Simple 800x480 companion-style page for the scenario reel (not the full LVGL layout)."""
    W, H = 800, 480
    im = Image.new('RGB', (W, H), (247, 246, 252))
    d = ImageDraw.Draw(im)
    # soft cards
    d.rounded_rectangle((24, 24, 776, 456), radius=28, fill=(255, 255, 255))
    # character left
    scale = 240 / 320
    cw = int(320 * scale)
    ch = char.resize((cw, int(320 * scale)), Image.Resampling.LANCZOS)
    im.paste(ch, (48, 90), ch)
    # title / state
    title = LABELS.get(state, state)
    d.text((340, 72), '小伴', font=font(28), fill=(61, 58, 92))
    d.text((340, 118), title, font=font(44), fill=(90, 78, 168))
    hint = {
        'idle': '轻触开始聊天',
        'ready': '我来啦',
        'listening': '我在听，请说',
        'user_speaking': '嗯嗯，继续',
        'working': '让我想想…',
        'replying': '开口插话可打断播报',
        'error': '出了点问题，再试一次？',
        'ended': '5 秒后回到待机',
    }.get(state, '')
    d.text((340, 190), hint, font=font(22, bold=False), fill=(120, 114, 160))
    if subtitle:
        d.text((340, 240), subtitle, font=font(20, bold=False), fill=(100, 96, 140))
    # footer chips
    d.rounded_rectangle((340, 380, 470, 424), radius=16, fill=(232, 228, 255))
    d.text((360, 390), '开始聊天', font=font(18), fill=(90, 78, 168))
    d.rounded_rectangle((490, 380, 620, 424), radius=16, fill=(245, 240, 255))
    d.text((510, 390), '结束聊天', font=font(18), fill=(140, 130, 180))
    return im


def run_scenario(tween_ms=TWEEN_MS):
    L = LiveCharacter(tween_ms=tween_ms)
    frames = []
    meta = []
    dt = 1.0 / FPS
    # start settled in idle
    L.set_state('idle', tween_ms=0)
    for _ in range(3):
        L.tick(dt)
    for state, hold, levelfn in SCENARIO:
        L.set_state(state, tween_ms=tween_ms)
        total = tween_ms / 1000.0 + hold
        t_local = 0.0
        while t_local < total - 1e-6:
            if levelfn:
                L.set_level(levelfn(L.time))
            else:
                L.set_level(0)
            L.tick(dt)
            frames.append(make_page_frame(render_char(L), L.state))
            meta.append((L.state, L._tween_t, L.time))
            t_local += dt
    return frames, meta


def save_gif(path, frames, fps=FPS):
    dur = int(1000 / fps)
    frames[0].save(path, save_all=True, append_images=frames[1:], duration=dur, loop=0, optimize=False)
    print('gif', path, len(frames))


def save_mp4(path, frames, fps=FPS):
    # via imageio or ffmpeg
    try:
        import imageio.v2 as imageio
        import numpy as np
        writer = imageio.get_writer(str(path), fps=fps, codec='libx264', quality=8,
                                    pixelformat='yuv420p', macro_block_size=None)
        for f in frames:
            writer.append_data(np.asarray(f.convert('RGB')))
        writer.close()
        print('mp4', path, len(frames))
        return
    except Exception as e:
        print('imageio failed', e)
    # ffmpeg fallback
    tmp = path.parent / '_frames_mp4'
    tmp.mkdir(exist_ok=True)
    for i, f in enumerate(frames):
        f.save(tmp / f'{i:04d}.png')
    import subprocess
    subprocess.check_call([
        'ffmpeg', '-y', '-framerate', str(fps), '-i', str(tmp / '%04d.png'),
        '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-crf', '18', str(path)
    ])
    print('mp4-ffmpeg', path, len(frames))


def closeup_frames(frames_meta_source=None):
    """Character-only closeup through the same scenario."""
    L = LiveCharacter(tween_ms=TWEEN_MS)
    out = []
    dt = 1.0 / FPS
    L.set_state('idle', tween_ms=0)
    for _ in range(3):
        L.tick(dt)
    bg = (247, 246, 252)
    for state, hold, levelfn in SCENARIO:
        L.set_state(state, tween_ms=TWEEN_MS)
        total = TWEEN_MS / 1000.0 + hold
        t_local = 0.0
        while t_local < total - 1e-6:
            if levelfn:
                L.set_level(levelfn(L.time))
            else:
                L.set_level(0)
            L.tick(dt)
            char = render_char(L)
            canvas = Image.new('RGB', (400, 400), bg)
            d = ImageDraw.Draw(canvas)
            canvas.paste(char, (40, 40), char)
            label = LABELS.get(L.state, L.state)
            bb = d.textbbox((0, 0), label, font=font(22))
            d.text(((400 - (bb[2] - bb[0])) // 2, 360), label, font=font(22), fill=(61, 58, 92))
            # transition marker
            if L._tween_t < 1.0:
                d.text((8, 8), f'过渡 {int(L._tween_t*100)}%', font=font(14), fill=(140, 120, 200))
            out.append(canvas)
            t_local += dt
    return out


def transition_compare():
    """Old sudden switch vs new tween, for a few state changes."""
    changes = [('idle', 'ready'), ('listening', 'user_speaking'), ('working', 'replying')]
    dt = 1.0 / FPS
    cols = []
    for a, b in changes:
        # old: hard cut
        old_frames = []
        # new: tween
        new_frames = []
        L = LiveCharacter(tween_ms=TWEEN_MS)
        L.set_state(a, tween_ms=0)
        for _ in range(int(0.4 * FPS)):
            L.tick(dt)
            new_frames.append(render_char(L))
            old_frames.append(draw_character(a, (L.time % 1.0)))
        L.set_state(b)
        # old jumps immediately
        for i in range(int((TWEEN_MS / 1000.0 + 0.6) * FPS)):
            L.tick(dt)
            new_frames.append(render_char(L))
            # old: instant b after cut
            old_frames.append(draw_character(b, (L.time % 1.0)))
        cols.append((a, b, old_frames, new_frames))

    # build side-by-side frames (use max length)
    n = min(len(c[2]) for c in cols)
    # Actually one change at a time vertically stacked? Better: show one pair at a time concatenated
    all_frames = []
    for a, b, old_f, new_f in cols:
        n = min(len(old_f), len(new_f))
        for i in range(n):
            W = Image.new('RGB', (700, 400), (247, 246, 252))
            d = ImageDraw.Draw(W)
            d.text((40, 12), f'改前：突然切换  {LABELS[a]} → {LABELS[b]}', font=font(18), fill=(140, 90, 90))
            d.text((380, 12), f'改后：参数过渡  {LABELS[a]} → {LABELS[b]}', font=font(18), fill=(80, 120, 90))
            W.paste(old_f[i], (30, 50), old_f[i])
            W.paste(new_f[i], (380, 50), new_f[i])
            all_frames.append(W)
    return all_frames


def main():
    print('scenario…')
    frames, meta = run_scenario()
    save_gif(SHOT / 'live_scenario.gif', frames)
    save_mp4(SHOT / 'live_scenario.mp4', frames)
    print('closeup…')
    cu = closeup_frames()
    save_gif(SHOT / 'live_closeup.gif', cu)
    print('compare…')
    cmpf = transition_compare()
    save_gif(SHOT / 'transition_before_after.gif', cmpf)
    try:
        save_mp4(SHOT / 'transition_before_after.mp4', cmpf)
    except Exception as e:
        print('compare mp4 skip', e)
    # also dump a few key stills of transitions for review
    review = SHOT / 'live_review'
    review.mkdir(exist_ok=True)
    # sample every 5th frame of closeup across first transition
    for i in range(0, min(len(cu), 80), 4):
        cu[i].save(review / f'closeup_{i:03d}.png')
    print('done', 'scenario_frames', len(frames))


if __name__ == '__main__':
    main()
