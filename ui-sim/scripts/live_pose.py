#!/usr/bin/env python3
"""Continuous parameter-driven pose for 小伴.

A pose is a flat dict of floats + a few enums. State changes tween every
parameter. Breathing / blink / ear fidget keep running through transitions.
"""
from __future__ import annotations
import math
import copy
import random

TAU = 2 * math.pi

# Arm kind ids (shared with C)
ARM_REST, ARM_LIFT, ARM_WAVE, ARM_CUP, ARM_FRONT = 0, 1, 2, 3, 4
ARM_CHIN, ARM_BELLY, ARM_GESTURE, ARM_FIDGET = 5, 6, 7, 8
ARM_NAMES = {
    'rest': ARM_REST, 'lift': ARM_LIFT, 'wave': ARM_WAVE, 'cup': ARM_CUP,
    'front': ARM_FRONT, 'chin': ARM_CHIN, 'belly': ARM_BELLY,
    'gesture': ARM_GESTURE, 'fidget': ARM_FIDGET,
}
ARM_FROM_ID = {v: k for k, v in ARM_NAMES.items()}

EYE_OPEN, EYE_HAPPY, EYE_WIDE, EYE_CLOSED = 0, 1, 2, 3
EYE_NAMES = {'open': 0, 'happy': 1, 'wide': 2, 'closed': 3}
BROW_NEUTRAL, BROW_RAISED, BROW_FOCUS, BROW_WORRIED, BROW_SLEEPY = 0, 1, 2, 3, 4
BROW_NAMES = {'neutral': 0, 'raised': 1, 'focus': 2, 'worried': 3, 'sleepy': 4}
MOUTH_SMILE, MOUTH_GRIN, MOUTH_O, MOUTH_SMALL, MOUTH_THINK, MOUTH_WAVY, MOUTH_TALK = 0, 1, 2, 3, 4, 5, 6
MOUTH_NAMES = {'smile': 0, 'grin': 1, 'o': 2, 'small': 3, 'think': 4, 'wavy': 5, 'talk': 6}

EX_WAVE, EX_LISTEN, EX_SPARK, EX_THINK, EX_TALK, EX_SWEAT, EX_QUESTION, EX_ZZZ = (
    1, 2, 4, 8, 16, 32, 64, 128
)


def _ease(t: float) -> float:
    """Smoothstep / ease-in-out cubic."""
    t = max(0.0, min(1.0, t))
    return t * t * (3 - 2 * t)


def blink_at(t, start, dur=0.09):
    if start <= t < start + dur:
        return math.sin((t - start) / dur * math.pi)
    return 0.0


def pulse(x):
    x = max(0.0, min(1.0, x))
    return math.sin(x * math.pi)


def empty_pose():
    return dict(
        bob=0.0, tilt=0.0, lean=0.0, squash=0.0,
        blink=0.0, eyes=EYE_OPEN, look_x=0.0, look_y=0.0,
        brow=BROW_NEUTRAL, mouth=MOUTH_SMILE, mouth_open=0.0,
        arm_l_kind=ARM_REST, arm_l_p=0.0,
        arm_r_kind=ARM_REST, arm_r_p=0.0,
        ear_l=0.0, ear_r=0.0,
        extras=0, blush=1.0, shadow=1.0,
        cx_off=0.0, scale=1.0,
        # continuous phase drivers (not tweened as targets; kept on the live object)
    )


def arm_spec(kind_id, p):
    return (ARM_FROM_ID.get(int(kind_id), 'rest'), float(p))


def pose_to_draw(p):
    """Convert numeric pose to the dict shape gen_character.draw expects."""
    eyes = {0: 'open', 1: 'happy', 2: 'wide', 3: 'closed'}.get(int(round(p['eyes'])), 'open')
    brow = {0: 'neutral', 1: 'raised', 2: 'focus', 3: 'worried', 4: 'sleepy'}.get(int(round(p['brow'])), 'neutral')
    mouth = {0: 'smile', 1: 'grin', 2: 'o', 3: 'small', 4: 'think', 5: 'wavy', 6: 'talk'}.get(int(round(p['mouth'])), 'smile')
    ex = int(p.get('extras', 0))
    extras = []
    if ex & EX_WAVE: extras.append('wave_lines')
    if ex & EX_LISTEN: extras.append('listen_marks')
    if ex & EX_SPARK: extras.append('react_spark')
    if ex & EX_THINK: extras.append('think_dots')
    if ex & EX_TALK: extras.append('talk_marks')
    if ex & EX_SWEAT: extras.append('sweat')
    if ex & EX_QUESTION: extras.append('question')
    if ex & EX_ZZZ: extras.append('zzz')
    return dict(
        bob=p['bob'], tilt=p['tilt'], lean=p['lean'], squash=p['squash'],
        blink=p['blink'], eyes=eyes, look=(p['look_x'], p['look_y']),
        brow=brow, mouth=mouth, mouth_open=p['mouth_open'],
        arm_l=arm_spec(p['arm_l_kind'], p['arm_l_p']),
        arm_r=arm_spec(p['arm_r_kind'], p['arm_r_p']),
        ear_l=p['ear_l'], ear_r=p['ear_r'],
        extras=extras, blush=p['blush'], shadow=p['shadow'],
        cx_off=p.get('cx_off', 0.0),
    )


def state_motion(state: str, t: float, level: float = 0.0) -> dict:
    """Continuous idle motion for a state at local time t (seconds, looping ~1s feel).
    level 0..1 modulates speaking mouth / listening reaction.
    """
    # Use a 1.0s conceptual loop phase for the periodic terms; t is absolute.
    ph = t * TAU  # 1 Hz base
    p = empty_pose()
    # default cx offsets matching approved stills
    if state == 'listening':
        p['cx_off'] = 38
    elif state == 'user_speaking':
        p['cx_off'] = -26
    elif state in ('ready', 'ended'):
        p['cx_off'] = -12

    if state == 'idle':
        br = math.sin(ph)
        p['bob'] = -br * 5
        p['squash'] = br * 0.025
        p['mouth'] = MOUTH_GRIN
        p['arm_l_kind'] = ARM_REST
        p['arm_l_p'] = -3 * br
        lift = pulse(((t % 1.0) - 0.28) / 0.22) if 0.28 <= (t % 1.0) < 0.50 else 0.0
        p['arm_r_kind'] = ARM_LIFT if lift > 0.05 else ARM_REST
        p['arm_r_p'] = lift if lift > 0.05 else -3 * br
        lt = t % 1.0
        p['ear_l'] = 10 * pulse((lt - 0.10) / 0.16) * math.sin((lt - 0.10) / 0.16 * TAU * 1.5) if 0.10 <= lt < 0.26 else 0
        p['shadow'] = 1.0 - 0.06 * br
    elif state == 'ready':
        hop = abs(math.sin(ph))
        p['bob'] = -hop * 6
        p['squash'] = (hop - 0.5) * 0.05
        p['shadow'] = 1.0 - 0.18 * hop
        p['mouth'] = MOUTH_GRIN
        p['brow'] = BROW_RAISED
        lt = t % 1.0
        p['eyes'] = EYE_HAPPY if 0.2 < lt < 0.45 else EYE_OPEN
        wav = math.sin(ph * 3)
        p['arm_r_kind'] = ARM_WAVE
        p['arm_r_p'] = wav
        p['arm_l_kind'] = ARM_REST
        p['arm_l_p'] = -4 * hop
        p['ear_l'] = p['ear_r'] = -6 * hop
        p['extras'] = EX_WAVE
    elif state == 'listening':
        p['tilt'] = 10 + 7 * math.sin(ph)
        p['bob'] = math.sin(ph) * 4
        p['look_x'], p['look_y'] = 4.0, -1.0
        p['brow'] = BROW_RAISED
        p['mouth'] = MOUTH_SMALL
        # react a bit to input level
        p['tilt'] += 3 * level
        p['ear_l'] = 8 * math.sin(ph) + 6 * level
        lt = t % 1.0
        tw = pulse((lt - 0.40) / 0.18) if 0.40 <= lt < 0.58 else 0.0
        p['ear_r'] = 16 * tw * math.sin((lt - 0.40) / 0.18 * TAU * 1.5) if tw > 0 else 4 * level
        p['arm_l_kind'] = ARM_CUP
        p['arm_l_p'] = math.sin(ph)
        p['extras'] = EX_LISTEN
    elif state == 'user_speaking':
        nod = math.sin(ph * 2)
        p['lean'] = 0.05 + 0.06 * (0.5 + 0.5 * nod) + 0.04 * level
        p['bob'] = nod * 7
        p['tilt'] = -8 + 4 * nod
        p['eyes'] = EYE_WIDE
        p['look_x'], p['look_y'] = -3.0, 0.0
        p['brow'] = BROW_RAISED
        p['mouth'] = MOUTH_O
        p['arm_l_kind'] = p['arm_r_kind'] = ARM_FRONT
        p['arm_l_p'] = p['arm_r_p'] = nod
        p['extras'] = EX_SPARK
    elif state == 'working':
        p['bob'] = math.sin(ph) * 3
        lt = t % 1.0
        if lt < 0.40:
            lx = 9
        elif lt < 0.52:
            lx = 9 - 18 * (lt - 0.40) / 0.12
        elif lt < 0.86:
            lx = -9
        elif lt < 0.98:
            lx = -9 + 18 * (lt - 0.86) / 0.12
        else:
            lx = 9
        p['look_x'], p['look_y'] = lx, -10.0
        p['tilt'] = -3 + 3 * math.sin(ph)
        p['brow'] = BROW_FOCUS
        p['mouth'] = MOUTH_THINK
        tap = abs(math.sin(ph * 3))
        p['arm_r_kind'] = ARM_CHIN
        p['arm_r_p'] = tap
        p['arm_l_kind'] = ARM_BELLY
        p['arm_l_p'] = 0
        p['extras'] = EX_THINK
    elif state == 'replying':
        p['bob'] = math.sin(ph * 2) * 5
        p['tilt'] = 2.5 * math.sin(ph)
        p['eyes'] = EYE_HAPPY
        p['brow'] = BROW_RAISED
        p['mouth'] = MOUTH_TALK
        # mouth follows speaking level (demo: combine level with a flutter)
        flutter = 0.5 + 0.5 * math.sin(ph * 4 - math.pi / 2)
        p['mouth_open'] = max(0.15, min(1.0, 0.35 * flutter + 0.65 * level))
        g = math.sin(ph * 2)
        p['arm_l_kind'] = p['arm_r_kind'] = ARM_GESTURE
        p['arm_l_p'] = -g
        p['arm_r_p'] = g
        p['extras'] = EX_TALK
    elif state == 'error':
        p['tilt'] = 5.5 * math.sin(ph * 2)
        p['bob'] = math.sin(ph) * 2
        p['look_x'] = 2.0 * math.sin(ph * 2)
        p['look_y'] = 3.0
        p['brow'] = BROW_WORRIED
        p['mouth'] = MOUTH_WAVY
        p['arm_l_kind'] = p['arm_r_kind'] = ARM_FIDGET
        p['arm_l_p'] = math.sin(ph * 2)
        p['arm_r_p'] = -math.sin(ph * 2)
        p['blush'] = 0.8
        p['extras'] = EX_SWEAT | EX_QUESTION
    elif state == 'ended':
        br = math.sin(ph)
        p['bob'] = -br * 4
        p['squash'] = br * 0.03
        p['eyes'] = EYE_CLOSED
        p['brow'] = BROW_SLEEPY
        p['mouth'] = MOUTH_SMALL
        p['tilt'] = 3 * math.sin(ph)
        wav = math.sin(ph * 2)
        p['arm_r_kind'] = ARM_WAVE
        p['arm_r_p'] = wav
        p['arm_l_kind'] = ARM_REST
        p['arm_l_p'] = 0
        p['extras'] = EX_ZZZ | EX_WAVE
    else:
        p['mouth'] = MOUTH_SMILE
    return p


# Parameters that lerp as floats
FLOAT_KEYS = [
    'bob', 'tilt', 'lean', 'squash', 'blink', 'look_x', 'look_y',
    'mouth_open', 'arm_l_p', 'arm_r_p', 'ear_l', 'ear_r',
    'blush', 'shadow', 'cx_off', 'scale',
]
# Discrete-ish: lerp then round; during tween we also crossfade via parallel fields
DISC_KEYS = ['eyes', 'brow', 'mouth', 'arm_l_kind', 'arm_r_kind', 'extras']


def lerp_pose(a: dict, b: dict, t: float) -> dict:
    e = _ease(t)
    out = empty_pose()
    for k in FLOAT_KEYS:
        out[k] = a.get(k, 0.0) * (1 - e) + b.get(k, 0.0) * e
    # enums: hold source until mid, then target (avoids flashing through wrong mouth)
    if e < 0.45:
        for k in DISC_KEYS:
            out[k] = a.get(k, 0)
        # soft extras fade
        out['extras'] = a.get('extras', 0) if e < 0.25 else 0
    elif e < 0.55:
        for k in DISC_KEYS:
            out[k] = b.get(k, 0) if k != 'extras' else 0
        # arm kinds switch at midpoint but params already lerped
        out['arm_l_kind'] = b.get('arm_l_kind', 0) if e >= 0.5 else a.get('arm_l_kind', 0)
        out['arm_r_kind'] = b.get('arm_r_kind', 0) if e >= 0.5 else a.get('arm_r_kind', 0)
    else:
        for k in DISC_KEYS:
            out[k] = b.get(k, 0)
        if e < 0.75:
            # fade extras in
            out['extras'] = b.get('extras', 0) if e > 0.65 else 0
    return out


class LiveCharacter:
    """Parameter-driven character. tick(dt) then sample .pose."""

    def __init__(self, tween_ms: float = 400.0):
        self.state = 'idle'
        self.pose = state_motion('idle', 0.0)
        self.time = 0.0  # seconds continuous
        self.level = 0.0  # 0..1
        self.tween_ms = float(tween_ms)
        self._tween_t = 1.0  # 0..1 progress; 1 = idle in state
        self._tween_dur = tween_ms / 1000.0
        self._from = copy.deepcopy(self.pose)
        self._to_state = 'idle'
        # independent blink
        self._blink_in = random.uniform(1.6, 3.2)
        self._blink_phase = -1.0  # <0 = not blinking; else 0..dur
        self._blink_dur = 0.1

    def set_state(self, state: str, tween_ms: float | None = None):
        if state == self.state and self._tween_t >= 1.0:
            return
        self._from = copy.deepcopy(self.pose)
        # freeze blink into from-pose
        self._to_state = state
        self.state = state
        self._tween_dur = (self.tween_ms if tween_ms is None else tween_ms) / 1000.0
        self._tween_t = 0.0

    def set_level(self, level_0_100: float):
        self.level = max(0.0, min(1.0, float(level_0_100) / 100.0))

    def _schedule_blink(self):
        self._blink_in = random.uniform(1.8, 3.8)
        self._blink_phase = -1.0

    def tick(self, dt: float):
        if dt <= 0:
            return
        self.time += dt
        # blink scheduler — runs even during tween
        if self._blink_phase >= 0:
            self._blink_phase += dt
            if self._blink_phase >= self._blink_dur:
                self._schedule_blink()
        else:
            self._blink_in -= dt
            if self._blink_in <= 0:
                self._blink_phase = 0.0
                self._blink_dur = 0.09 + random.uniform(0, 0.04)

        blink_v = 0.0
        if self._blink_phase >= 0:
            blink_v = math.sin(self._blink_phase / self._blink_dur * math.pi)

        # target motion at current time
        tgt = state_motion(self._to_state, self.time, self.level)

        if self._tween_t < 1.0:
            self._tween_t = min(1.0, self._tween_t + dt / max(1e-3, self._tween_dur))
            # also advance the "from" side's continuous motion? We keep from frozen
            # and lerp toward living target — feels like the new state arrives while moving.
            self.pose = lerp_pose(self._from, tgt, self._tween_t)
        else:
            self.pose = tgt

        # blink overlays (unless eyes forced closed)
        if int(round(self.pose['eyes'])) != EYE_CLOSED:
            self.pose['blink'] = max(self.pose.get('blink', 0.0), blink_v)
        else:
            self.pose['blink'] = 0.0

    def draw_pose(self):
        return pose_to_draw(self.pose)
