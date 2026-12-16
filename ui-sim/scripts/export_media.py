#!/usr/bin/env python3
"""Build overview grid, per-state animation GIFs and the native-size close-up GIF."""
import glob, os, subprocess
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont

S = Path('/workspace/korvo-claudevoice/character-live-sample/screenshots')
FR = S / 'frames'
FONT = '/usr/share/fonts/opentype/noto/NotoSansCJK-Bold.ttc'
BG = (243, 241, 250)

pages = [
    ('01_idle', '待机'), ('02_ready', '准备中'), ('03_listening', '在听'),
    ('04_user_speaking', '你在说'), ('05_working', '在忙'), ('06_replying', '在回答'),
    ('07_history', '记录'), ('08_error', '出错了'), ('09_ended', '聊完啦'),
    ('10_settings', '设置'),
]

def overview():
    cols, rows = 5, 2
    tw = 320
    th = tw * 480 // 800
    gap_x, margin = 24, 28
    cap_gap, cap_h, row_gap = 12, 40, 28
    W = margin * 2 + cols * tw + (cols - 1) * gap_x
    H = margin * 2 + rows * (th + cap_gap + cap_h) + (rows - 1) * row_gap
    canvas = Image.new('RGB', (W, H), BG)
    d = ImageDraw.Draw(canvas)
    f = ImageFont.truetype(FONT, 28)
    for i, (name, cap) in enumerate(pages):
        r, c = divmod(i, cols)
        x = margin + c * (tw + gap_x)
        y = margin + r * (th + cap_gap + cap_h + row_gap)
        im = Image.open(S / f'{name}.png').convert('RGB').resize((tw, th), Image.LANCZOS)
        # soft border
        canvas.paste(im, (x, y))
        d.rectangle([x - 1, y - 1, x + tw, y + th], outline=(214, 208, 236), width=2)
        bb = d.textbbox((0, 0), cap, font=f)
        d.text((x + tw / 2 - (bb[2] - bb[0]) / 2 - bb[0], y + th + cap_gap - bb[1] + 2), cap, font=f, fill=(61, 58, 92))
    canvas.save(S / 'overview_grid.png')
    print('overview', canvas.size)

def gif_from(frames, out, duration):
    frames[0].save(out, save_all=True, append_images=frames[1:], duration=duration, loop=0, disposal=2)

anims = [
    ('01_idle', 'anim_idle.gif'), ('02_ready', 'anim_getting_ready.gif'),
    ('03_listening', 'anim_listening.gif'), ('04_user_speaking', 'anim_user_speaking.gif'),
    ('05_working', 'anim_working.gif'), ('06_replying', 'anim_replying.gif'),
    ('09_ended', 'anim_ended.gif'), ('08_error', 'anim_error.gif'),
]

def page_anims():
    for prefix, out in anims:
        fs = sorted(glob.glob(str(FR / f'{prefix}_*.ppm')))
        ims = [Image.open(f).convert('RGB') for f in fs]
        # drop the seam duplicate (last == first) for a clean loop
        if len(ims) > 1 and ims[-1].tobytes() == ims[0].tobytes():
            ims = ims[:-1]
        gif_from(ims, S / out, 100)
        # motion check
        diffs = sum(1 for a, b in zip(ims, ims[1:]) if a.tobytes() != b.tobytes())
        print(out, len(ims), 'frames, changing steps:', diffs)

states = [
    ('idle', '待机 · 友好等待'), ('ready', '准备中 · 醒来挥手'), ('listening', '在听 · 专注倾听'),
    ('user_speaking', '你在说 · 凑近回应'), ('working', '在忙 · 思考中'), ('replying', '在回答 · 开口说话'),
    ('error', '出错了 · 担心'), ('ended', '聊完啦 · 困倦挥手'),
]

def closeup():
    root = S.parent / 'char_assets'
    W, Hh = 400, 320 + 64
    f = ImageFont.truetype(FONT, 30)
    out = []
    for key, label in states:
        fs = sorted(glob.glob(str(root / 'anim' / key / '*.png')))
        if not fs:
            fs = [str(root / 'stills' / f'{key}.png')] * 12
        # one loop per state (error now has its own 16-frame loop)
        for fp in fs:
            canvas = Image.new('RGB', (W, Hh), BG)
            im = Image.open(fp).convert('RGBA')
            canvas.paste(im, ((W - 320) // 2, 0), im)
            d = ImageDraw.Draw(canvas)
            bb = d.textbbox((0, 0), label, font=f)
            d.text((W / 2 - (bb[2] - bb[0]) / 2 - bb[0], 320 + 14 - bb[1]), label, font=f, fill=(61, 58, 92))
            out.append(canvas)
    gif_from(out, S / 'character_closeup.gif', 110)
    print('closeup', len(out), out[0].size)

def states_reel():
    """Full-page reel across states (kept as character_states.gif/.mp4)."""
    order = ['01_idle', '02_ready', '03_listening', '04_user_speaking', '05_working', '06_replying', '08_error', '09_ended']
    frames = []
    tmp = S / 'anim_seq'
    tmp.mkdir(exist_ok=True)
    for p in tmp.glob('*'):
        p.unlink()
    for prefix in order:
        fs = sorted(glob.glob(str(FR / f'{prefix}_*.ppm')))
        ims = [Image.open(f).convert('RGB') for f in fs]
        if len(ims) > 1 and ims[-1].tobytes() == ims[0].tobytes():
            ims = ims[:-1]
        frames += ims
    for i, im in enumerate(frames):
        im.save(tmp / f'{i:03d}.png')
    gif_from([im.resize((800, 480)) for im in frames], S / 'character_states.gif', 100)
    subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-framerate', '10', '-i', str(tmp / '%03d.png'),
                    '-c:v', 'libx264', '-pix_fmt', 'yuv420p', str(S / 'character_states.mp4')], check=True)
    print('reel', len(frames))

if __name__ == '__main__':
    overview()
    page_anims()
    closeup()
    states_reel()
