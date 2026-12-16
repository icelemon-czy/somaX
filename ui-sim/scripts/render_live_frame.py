#!/usr/bin/env python3
from __future__ import annotations
import json, sys
from pathlib import Path
from PIL import Image

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / 'scripts'))
from gen_character import draw_from_pose, rgba_to_rgb565a8
from live_pose import pose_to_draw, empty_pose

def main():
    if len(sys.argv) < 3:
        print('usage: render_live_frame.py pose.json out.rgba [out.png]', file=sys.stderr)
        return 2
    raw = json.loads(Path(sys.argv[1]).read_text())
    p = empty_pose(); p.update(raw)
    t = float(raw.get('time', 0.0))
    im = draw_from_pose(pose_to_draw(p), t).convert('RGBA')
    disp = int(raw.get('display_size', 320) or 320)
    if disp != 320:
        im = im.resize((disp, disp), Image.Resampling.LANCZOS)
    # Write raw RGBA8888 (premultiplied? no — straight alpha)
    Path(sys.argv[2]).write_bytes(im.tobytes())
    # size sidecar
    Path(str(sys.argv[2]) + '.size').write_text('%d\n' % disp)
    if len(sys.argv) > 3:
        im.save(sys.argv[3])
    return 0

if __name__ == '__main__':
    raise SystemExit(main())
