#!/usr/bin/env python3
"""
Offline bilingual wake-word worker for the Soma Mac Gateway.

Reads raw 16 kHz mono signed 16-bit little-endian PCM from stdin and writes JSON
lines to stdout:
  {"ready": true, "keywords": [...]}
  {"wake": true, "keyword": "Soma", "model": "bi"}

Models (all local, zero cloud cost):
  * bi  - sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20 (Chinese pinyin + English
          CMU phones in one model): Soma / 你好 Soma / Hey Soma / Hello Soma / Hi Soma
          (English S OW1 M AH0 plus Chinese 索玛 s uǒ m ǎ pronunciations)
  * asr - sherpa-onnx-paraformer-zh-small-2024-03-09 for confirming single-word
          "Soma" candidates and short isolated utterances.
"""
import array
import collections
import json
import math
import os
import re
import sys
import tempfile
import time

import sherpa_onnx

ROOT = os.path.expanduser("~/.config/somax/kws-model")
BI_DIR = os.environ.get("LULU_KWS_BI_MODEL_DIR", os.environ.get("SOMAX_KWS_BI_MODEL_DIR",
    os.path.join(ROOT, "sherpa-onnx-kws-zipformer-zh-en-3M-2025-12-20")))
ASR_DIR = os.environ.get("LULU_KWS_ASR_MODEL_DIR", os.environ.get("SOMAX_KWS_ASR_MODEL_DIR",
    os.path.join(ROOT, "sherpa-onnx-paraformer-zh-small-2024-03-09")))
BI_KW = os.environ.get("LULU_KWS_BI_KEYWORDS_FILE", os.environ.get("SOMAX_KWS_BI_KEYWORDS_FILE",
    os.path.join(ROOT, "soma-keywords-bi.txt")))

SR = 16000
WINDOW = int(3.2 * SR)
CONFIRM_WINDOW = int(2.0 * SR)


def emit(obj):
    sys.stdout.write(json.dumps(obj, ensure_ascii=False) + "\n")
    sys.stdout.flush()


def log(msg):
    sys.stderr.write("[kws-worker] " + msg + "\n")
    sys.stderr.flush()


import glob as _glob
def find_onnx(d, prefix):
    for pat in (f"{prefix}-*.int8.onnx", f"{prefix}*.int8.onnx", f"{prefix}-*.onnx", f"{prefix}*.onnx"):
        hits = sorted(_glob.glob(os.path.join(d, pat)))
        if hits:
            return hits[0]
    return os.path.join(d, prefix + ".onnx")


def make_spotter(d, kw, enc, dec, join, threshold, score):
    f = {"tokens": os.path.join(d, "tokens.txt"), "encoder": os.path.join(d, enc),
         "decoder": os.path.join(d, dec), "joiner": os.path.join(d, join)}
    missing = [p for p in list(f.values()) + [kw] if not os.path.exists(p)]
    if missing:
        return None, missing
    return sherpa_onnx.KeywordSpotter(
        tokens=f["tokens"], encoder=f["encoder"], decoder=f["decoder"], joiner=f["joiner"],
        num_threads=1, keywords_file=kw, keywords_score=score, keywords_threshold=threshold,
        provider="cpu"), []


def make_asr():
    pm = os.path.join(ASR_DIR, "model.int8.onnx")
    tk = os.path.join(ASR_DIR, "tokens.txt")
    if not (os.path.exists(pm) and os.path.exists(tk)):
        return None
    return sherpa_onnx.OfflineRecognizer.from_paraformer(paraformer=pm, tokens=tk, num_threads=2)


try:
    from pypinyin import pinyin as _pinyin, Style as _Style
except Exception:  # pragma: no cover
    _pinyin = None

SINGLE_CONFIRM = {"Soma", "soma"}
# Paraformer spellings of an isolated "Soma" / 索玛 (TTS samples gave sommer, 索马, 说嘛, 说码).
SOMA_HAN_OK = {"索玛", "索马", "所马", "锁马", "锁玛", "搜玛", "搜马", "苏玛", "苏马", "梭玛", "梭马",
              "硕玛", "朔马"}
# Everyday "说嘛 / 说吗" is accepted alone only after a KWS candidate, or directly after a greeting.
SOMA_HAN_LOOSE = {"说嘛", "说马", "说码", "说吗"}
SOMA_HAN_GREETING = SOMA_HAN_LOOSE | {
    "松吗", "松马", "松玛", "松嘛", "松么", "搜吗", "索吗", "所吗", "锁吗", "苏吗",
    "说么", "梭吗", "搜嘛", "索嘛", "搜么", "索么",
}
SOMA_LATIN_OK = re.compile(r"^(soma|somma|sohma|souma|somer|sommer|sooma)$")
# Common everyday phrases that sound close to 索玛; never treat them as the wake word.
SOMA_BAD = re.compile(r"(什么|是吗|怎么|为什么|干嘛|干吗|好吗|行吗|对吗|要么|萨摩)")
# Allow elongated/stuttered greetings and filler particles ('你好啊索玛', '你好小索玛')
NIHAO_PREFIX = re.compile(r"^(?:你+好+|您+好+|你+号+|雷猴|内后|内猴|嘿+|哈喽+|哈罗+|嗨+|hey+|hi+|hello+)(?:[啊呀呢啦哇嘛哦哈小好\s])*")
NIHAO_SUFFIX = re.compile(r"(?:[啊呀呢啦哇嘛哦哈\s])*(?:你+好+|您+好+|hey+|hi+|hello+)$")
TRAILING_PARTICLE = re.compile(r"[啊呀呢啦哇嘛哦吧哈]+$")


def _clean_text(text):
    t = (text or "").lower().strip()
    t = re.sub(r"[,，。？?！!.、]", " ", t).strip()
    return t


def _is_soma_han(han, loose=False):
    s = "".join(han)
    if s in SOMA_HAN_OK or (loose and s in SOMA_HAN_LOOSE):
        return True
    if len(han) != 2 or _pinyin is None:
        return False
    p = [x[0] for x in _pinyin(s, style=_Style.NORMAL)]
    return p[0] in ("suo", "sou", "su") and p[1] in ("ma",)


def confirm_soma(text, loose=False):
    t = _clean_text(text)
    if not t or SOMA_BAD.search(t):
        return False
    # Keep 嘛-final spellings such as 说嘛 (a Paraformer rendering of "Soma").
    t_stripped = t if "".join(re.findall(r"[一-鿿]", t)) in (SOMA_HAN_OK | SOMA_HAN_LOOSE) else (TRAILING_PARTICLE.sub("", t).strip() or t)
    if len(t_stripped.replace(" ", "")) > 8:
        return False
    han = re.findall(r"[一-鿿]", t_stripped)
    latin = re.sub(r"[一-鿿]", " ", t_stripped).split()
    if han and not latin:
        return _is_soma_han(han, loose)
    if latin and not han:
        return bool(SOMA_LATIN_OK.match("".join(latin)))
    return False


LATIN_SOMA = re.compile(r"(soma|somma|sohma|souma|somer|sommer|sooma)(?![a-z])")
GREETING_ANY = re.compile(
    r"(?:你+好+|您+好+|你+号+|雷猴|内后|内猴|嘿+|哈喽+|哈罗+|嗨+|"
    r"(?<![a-z])(?:hey+|hi+|hello+)(?![a-z]))(?:[啊呀呢啦哇嘛哦哈小好\s])*"
)
COMMAND_START = re.compile(
    r"^(?:"
    r"帮|请|给|替|告诉|查|看|听|打开|关闭|关掉|开灯|关灯|开一下|关一下|播放|放一|放首|放点|"
    r"停|暂停|继续|设置|设定|提醒|记|问|说|读|念|写|算|找|搜|开始|取消|调|把|来|去|"
    r"回答|解释|介绍|翻译|拍|显示|切换|回|发|叫|陪|聊|唱|讲|报|检查|测试|连接|"
    r"今天|明天|后天|昨天|现在|今晚|今早|早上|上午|中午|下午|晚上|几点|天气|"
    r"你|我|在吗|在不在|在么|能|可以|可不可以|想|要|有没有|是不是|为什么|怎么|什么|"
    r"哪|谁|多少|再|先|别|不要|让|麻烦|醒醒|起床|"
    r"(?:what|how|please|can|could|would|tell|open|close|play|stop|turn|set|show|help|"
    r"start|pause|check|find|search|remind|read|is|are|do|where|when|why|who|wake|let)\b"
    r")"
)


def _address(tail, greeting=False, loose=False):
    """Match Soma at the beginning of tail, optionally followed by a command."""
    tail = tail.strip()
    if not tail:
        return False
    if confirm_soma(tail, loose=loose):
        return True

    latin = LATIN_SOMA.match(tail)
    if latin:
        rest = tail[latin.end():].strip()
        strict = True
    else:
        compact = re.sub(r"^([\u4e00-\u9fff])\s+([\u4e00-\u9fff])", r"\1\2", tail)
        head, rest = compact[:2], compact[2:].strip()
        if len(head) != 2 or not re.fullmatch(r"[\u4e00-\u9fff]{2}", head):
            return False
        strict = _is_soma_han(list(head))
        if not strict:
            allowed = (greeting and head in SOMA_HAN_GREETING) or (loose and head in SOMA_HAN_LOOSE)
            if not allowed:
                return False

    if not rest or re.fullmatch(r"[啊呀呢啦哇嘛哦吧哈\s]+", rest):
        return True
    if greeting and strict:
        # Preserve support for any command following a greeted, clearly recognized name.
        return not SOMA_BAD.search(rest[:2]) or bool(COMMAND_START.match(rest))
    return bool(COMMAND_START.match(rest))


def nihao_soma(text):
    t = _clean_text(text)
    if not t:
        return False
    m = NIHAO_PREFIX.match(t)
    if m:
        tail = t[m.end():].strip()
        if tail and _address(tail, greeting=True):
            return True
    # Reversed greeting: '索玛你好' / 'soma你好'
    m2 = NIHAO_SUFFIX.search(t)
    if m2:
        head = t[:m2.start()].strip()
        if head and confirm_soma(head):
            return True
    return False


def match_fallback(text, isolated=False, confirmed_candidate=False):
    t = _clean_text(text)
    if not t:
        return False
    if nihao_soma(t):
        return True
    if isolated and confirm_soma(t, loose=confirmed_candidate):
        return True
    if _address(t, loose=confirmed_candidate):
        return True

    # Continuous background audio can surround the wake word within a window.
    for m in GREETING_ANY.finditer(t):
        if m.start() > 0 and _address(t[m.end():], greeting=True):
            return True

    # Embedded bare name: require a strict spelling and either a command or the
    # end of the window. Do not use ambiguous everyday spellings here.
    for m in re.finditer(r"(?<![a-z])(?:soma|somma|sohma|souma|sooma)(?![a-z])", t):
        if m.start() > 0 and _address(t[m.start():]):
            return True
    for i in range(1, len(t) - 1):
        head = t[i:i + 2]
        if re.fullmatch(r"[\u4e00-\u9fff]{2}", head) and _is_soma_han(list(head)):
            rest = t[i + 2:].strip()
            if not rest or COMMAND_START.match(rest):
                # Exclude common non-address constructions such as 搜索马...
                if t[i - 1] in ("搜", "探", "思", "线"):
                    continue
                if not rest or confirmed_candidate or _strong_command(rest):
                    return True
    return False


def _strong_command(rest):
    return bool(re.match(
        r"^(?:帮我|帮忙|请|给我|替我|告诉我|查一下|查查|看看|打开|关闭|关掉|播放|"
        r"暂停|停止|继续|设置|提醒我|今天|明天|现在|几点|你能|你可以|在吗|"
        r"what\b|how\b|please\b|can\b|tell\b|open\b|play\b|stop\b)", rest
    ))


def frame_rms(samples):
    if not samples:
        return 0.0
    return math.sqrt(sum(x * x for x in samples) / len(samples)) * 32768.0


class AutoGain:
    """Capped gain for the local wake-word worker only."""

    def __init__(self, noise_floor=35.0, target_rms=1000.0, max_gain=8.0):
        self.noise_floor = noise_floor
        self.target_rms = target_rms
        self.max_gain = max_gain
        self.gain = 1.0
        self.envelope = 0.0
        self.active = False

    @staticmethod
    def _limit(x):
        a = abs(x)
        if a <= 0.8:
            return x
        y = 0.8 + 0.2 * math.tanh((a - 0.8) / 0.2)
        return math.copysign(y, x)

    def process(self, samples):
        if not samples:
            return []
        r = frame_rms(samples)
        if r < self.noise_floor:
            self.envelope *= 0.8
            self.active = False
            return list(samples)

        # Follow the speech envelope so quieter consonants are not boosted
        # independently, which would flatten the natural dynamics of speech.
        if self.envelope < self.noise_floor:
            self.envelope = r
        elif r > self.envelope:
            self.envelope += 0.7 * (r - self.envelope)
        else:
            self.envelope = 0.85 * self.envelope + 0.15 * r

        desired = min(self.max_gain, max(1.0, self.target_rms / max(self.envelope, r)))
        peak = max(abs(x) for x in samples)
        if peak > 0:
            desired = min(desired, max(1.0, 0.95 / peak))

        start = self.gain
        if not self.active or desired < start:
            start = desired
        self.active = True
        self.gain = desired
        if start == 1.0 and desired == 1.0:
            return list(samples)
        n = len(samples)
        delta = (desired - start) / n
        return [self._limit(x * (start + delta * (i + 1))) for i, x in enumerate(samples)]


class UtteranceSegmenter:
    def __init__(self, speech_rms=110.0, quiet_rms=70.0, pre_quiet_s=0.35, end_quiet_s=0.55,
                 max_s=3.0, overlap_s=1.5):
        self.speech_rms = speech_rms
        self.quiet_rms = quiet_rms
        self.pre_quiet_s = pre_quiet_s
        self.end_quiet_s = end_quiet_s
        self.max_s = max_s
        self.overlap_s = overlap_s
        self.quiet_s = 0.0
        self.in_speech = False
        self.was_quiet = True
        self.buf = []
        self.raw = []
        self.pre = collections.deque(maxlen=int(0.25 * SR))
        self.pre_raw = collections.deque(maxlen=int(0.25 * SR))
        self.voiced_s = 0.0
        self.sil_s = 0.0

    def feed(self, samples, raw=None):
        raw = samples if raw is None else raw
        dt = len(samples) / float(SR)
        r = frame_rms(raw)
        if not self.in_speech:
            previous = list(self.pre)
            previous_raw = list(self.pre_raw)
            self.pre.extend(samples)
            self.pre_raw.extend(raw)
            if r >= self.speech_rms:
                self.in_speech = True
                self.was_quiet = self.quiet_s >= self.pre_quiet_s
                self.buf = previous + list(samples)
                self.raw = previous_raw + list(raw)
                self.voiced_s = dt
                self.sil_s = 0.0
            else:
                if r <= self.quiet_rms:
                    self.quiet_s = min(10.0, self.quiet_s + dt)
                else:
                    self.quiet_s = max(0.0, self.quiet_s - dt)
            return None

        self.buf.extend(samples)
        self.raw.extend(raw)
        self.pre.extend(samples)
        self.pre_raw.extend(raw)
        if r >= self.quiet_rms:
            self.voiced_s += dt
            self.sil_s = 0.0
        else:
            self.sil_s += dt
        total_s = len(self.buf) / float(SR)
        ended = self.sil_s >= self.end_quiet_s
        if ended or total_s >= self.max_s:
            out = (self.buf, self.voiced_s, self.was_quiet, total_s)
            if not ended and self.overlap_s > 0:
                keep = min(len(self.buf), int(self.overlap_s * SR))
                self.buf = self.buf[-keep:]
                self.raw = self.raw[-keep:]
                self.was_quiet = False
                step = int(0.1 * SR)
                self.voiced_s = sum(
                    len(self.raw[i:i + step]) / float(SR)
                    for i in range(0, len(self.raw), step)
                    if frame_rms(self.raw[i:i + step]) >= self.quiet_rms
                )
            else:
                self.in_speech = False
                self.buf = []
                self.raw = []
                self.quiet_s = self.sil_s
                self.voiced_s = 0.0
                self.sil_s = 0.0
            return out
        return None


def make_configured_spotter(threshold, score):
    args = (BI_DIR, BI_KW, find_onnx(BI_DIR, "encoder"),
            find_onnx(BI_DIR, "decoder"), find_onnx(BI_DIR, "joiner"), threshold, score)
    threshold_override = any(k in os.environ for k in ("LULU_KWS_THRESHOLD", "SOMAX_KWS_THRESHOLD"))
    score_override = any(k in os.environ for k in ("LULU_KWS_SCORE", "SOMAX_KWS_SCORE"))
    if not (threshold_override or score_override) or not os.path.exists(BI_KW):
        return make_spotter(*args)

    # Keep explicit environment overrides effective despite per-keyword settings.
    lines = []
    with open(BI_KW, "r", encoding="utf-8") as f:
        for line in f:
            tokens = []
            for token in line.split():
                if threshold_override and re.fullmatch(r"#[0-9.]+", token):
                    value = min(1.0, float(token[1:]) * threshold / DEFAULT_THRESHOLD)
                    token = "#%.4f" % value
                elif score_override and re.fullmatch(r":[0-9.]+", token):
                    value = float(token[1:]) * score / DEFAULT_SCORE
                    token = ":%.4f" % value
                tokens.append(token)
            lines.append(" ".join(tokens))
    with tempfile.NamedTemporaryFile(mode="w", encoding="utf-8", suffix=".txt") as tmp:
        tmp.write("\n".join(lines) + "\n")
        tmp.flush()
        return make_spotter(BI_DIR, tmp.name, *args[2:])


DEFAULT_THRESHOLD = 0.13
DEFAULT_SCORE = 2.2


def main():
    bi_thresh = float(os.environ.get("LULU_KWS_THRESHOLD", os.environ.get("SOMAX_KWS_THRESHOLD", str(DEFAULT_THRESHOLD))))
    bi_score = float(os.environ.get("LULU_KWS_SCORE", os.environ.get("SOMAX_KWS_SCORE", str(DEFAULT_SCORE))))

    bi, bi_miss = make_configured_spotter(bi_thresh, bi_score)
    if bi is None:
        emit({"ready": False, "error": "missing bilingual KWS files: " + ", ".join(bi_miss)})
        return 1

    asr = make_asr()
    bi_stream = bi.create_stream()

    kws_list = []
    with open(BI_KW, "r", encoding="utf-8") as f:
        for line in f:
            line = line.strip()
            if line and "@" in line:
                kws_list.append(line.split("@", 1)[1].strip().replace("_", " "))

    emit({"ready": True, "keywords": sorted(set(kws_list)), "asr": asr is not None})
    log("ready bi=%s asr=%s" % (os.path.basename(BI_KW), asr is not None))

    ring = collections.deque(maxlen=CONFIRM_WINDOW)
    agc = AutoGain()
    agc_enabled = os.environ.get("LULU_KWS_AGC", os.environ.get("SOMAX_KWS_AGC", "1")) != "0"
    # Segment on the original level so quiet background noise does not hold a window open.
    seg = UtteranceSegmenter(
        speech_rms=float(os.environ.get("LULU_KWS_UTT_RMS", os.environ.get("SOMAX_KWS_UTT_RMS", "40" if agc_enabled else "110"))),
        quiet_rms=float(os.environ.get("LULU_KWS_UTT_QUIET_RMS", os.environ.get("SOMAX_KWS_UTT_QUIET_RMS", "30" if agc_enabled else "70"))),
    )
    utt_enabled = (asr is not None) and (os.environ.get("LULU_KWS_UTT_FALLBACK", os.environ.get("SOMAX_KWS_UTT_FALLBACK", "1")) != "0")
    utt_debug = os.environ.get("LULU_KWS_UTT_DEBUG", os.environ.get("SOMAX_KWS_UTT_DEBUG", "1")) != "0"
    utt_dir = os.environ.get("LULU_KWS_UTT_DIR", os.environ.get("SOMAX_KWS_UTT_DIR", os.path.expanduser("~/.config/somax/kws-utt")))
    if utt_debug and utt_dir:
        os.makedirs(utt_dir, exist_ok=True)
    last_wake = 0.0
    stdin = sys.stdin.buffer
    CHUNK = 3200  # 100 ms of 16 kHz s16le

    def wake(kw, model):
        nonlocal last_wake
        now = time.monotonic()
        if now - last_wake < 2.0:
            return
        last_wake = now
        emit({"wake": True, "keyword": "Soma", "model": model})
        log("WAKE %s (%s)" % (kw, model))

    while True:
        buf = stdin.read(CHUNK)
        if not buf:
            break
        n = len(buf) // 2
        if n == 0:
            continue
        arr = array.array("h")
        arr.frombytes(buf[: n * 2])
        raw_samples = [s / 32768.0 for s in arr]
        samples = agc.process(raw_samples) if agc_enabled else raw_samples
        ring.extend(samples)

        bi_stream.accept_waveform(SR, samples)
        while bi.is_ready(bi_stream):
            bi.decode_stream(bi_stream)
            r = bi.get_result(bi_stream)
            if r:
                bi.reset_stream(bi_stream)
                kw = r.strip().replace("_", " ")
                if kw in SINGLE_CONFIRM:
                    if asr:
                        st = asr.create_stream()
                        st.accept_waveform(SR, list(ring))
                        asr.decode_stream(st)
                        text = st.result.text
                        if match_fallback(text, isolated=True, confirmed_candidate=True):
                            log("single-word candidate %r confirmed by ASR: %r" % (kw, text))
                            wake("Soma", "bi+asr")
                        else:
                            log("single-word candidate %r rejected by ASR: %r" % (kw, text))
                    else:
                        wake("Soma", "bi")
                    continue
                wake(kw, "bi")

        if utt_enabled:
            u = seg.feed(samples, raw=raw_samples)
            if u is not None:
                audio, voiced_s, isolated, total_s = u
                if voiced_s >= 0.2 and (isolated or voiced_s >= 0.35):
                    # Avoid decoding the same wake word again in an overlapping window.
                    if last_wake and time.monotonic() - last_wake < 2.0:
                        continue
                    st = asr.create_stream()
                    st.accept_waveform(SR, [0.0] * 3200 + audio + [0.0] * 4800)
                    asr.decode_stream(st)
                    text = st.result.text
                    hit = match_fallback(text, isolated=isolated)
                    if utt_debug:
                        log("utterance voiced=%.2fs total=%.2fs iso=%s asr=%r soma_like=%s" % (voiced_s, total_s, isolated, text, hit))
                    if hit:
                        wake("Soma", "utt-asr")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
