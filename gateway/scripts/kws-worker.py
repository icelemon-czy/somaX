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
# Everyday "说嘛 / 说吗" is only accepted when the KWS model already proposed a "Soma" candidate.
SOMA_HAN_LOOSE = {"说嘛", "说马", "说码", "说吗"}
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


def nihao_soma(text):
    t = _clean_text(text)
    if not t:
        return False
    m = NIHAO_PREFIX.match(t)
    if m:
        tail = t[m.end():].strip()
        if not tail:
            return False
        if confirm_soma(tail):
            return True
        # Wake word + command in one breath (e.g. '你好索玛今天天气怎么样' / '你好soma看看我')
        if not SOMA_BAD.search(tail[:4]):
            han = re.findall(r"[一-鿿]", tail)
            if len(han) >= 2 and tail.startswith("".join(han[:2])) and _is_soma_han(han[:2]):
                return True
            latin = re.sub(r"[一-鿿]", " ", tail).split()
            if latin and SOMA_LATIN_OK.match(latin[0]):
                return True
    # Reversed greeting: '索玛你好' / 'soma你好'
    m2 = NIHAO_SUFFIX.search(t)
    if m2:
        head = t[:m2.start()].strip()
        if head and confirm_soma(head):
            return True
    return False


def frame_rms(samples):
    if not samples:
        return 0.0
    return math.sqrt(sum(x * x for x in samples) / len(samples)) * 32768.0


class UtteranceSegmenter:
    def __init__(self, speech_rms=110.0, quiet_rms=70.0, pre_quiet_s=0.35, end_quiet_s=0.55, max_s=3.0):
        self.speech_rms = speech_rms
        self.quiet_rms = quiet_rms
        self.pre_quiet_s = pre_quiet_s
        self.end_quiet_s = end_quiet_s
        self.max_s = max_s
        self.quiet_s = 0.0
        self.in_speech = False
        self.was_quiet = True
        self.buf = []
        self.pre = collections.deque(maxlen=int(0.25 * SR))
        self.voiced_s = 0.0
        self.sil_s = 0.0

    def feed(self, samples):
        dt = len(samples) / float(SR)
        r = frame_rms(samples)
        if not self.in_speech:
            self.pre.extend(samples)
            if r >= self.speech_rms:
                self.in_speech = True
                self.was_quiet = self.quiet_s >= self.pre_quiet_s
                self.buf = list(self.pre) + list(samples)
                self.voiced_s = dt
                self.sil_s = 0.0
            else:
                if r <= self.quiet_rms:
                    self.quiet_s = min(10.0, self.quiet_s + dt)
                else:
                    self.quiet_s = max(0.0, self.quiet_s - dt)
            return None
        self.buf.extend(samples)
        if r >= self.quiet_rms:
            self.voiced_s += dt
            self.sil_s = 0.0
        else:
            self.sil_s += dt
        total_s = len(self.buf) / float(SR)
        if self.sil_s >= self.end_quiet_s or total_s >= self.max_s:
            out = (self.buf, self.voiced_s, self.was_quiet, total_s)
            self.in_speech = False
            self.buf = []
            self.quiet_s = self.sil_s
            self.voiced_s = 0.0
            self.sil_s = 0.0
            return out
        return None


def main():
    bi_thresh = float(os.environ.get("LULU_KWS_THRESHOLD", os.environ.get("SOMAX_KWS_THRESHOLD", "0.28")))
    bi_score = float(os.environ.get("LULU_KWS_SCORE", os.environ.get("SOMAX_KWS_SCORE", "1.6")))

    bi, bi_miss = make_spotter(
        BI_DIR, BI_KW,
        find_onnx(BI_DIR, "encoder"),
        find_onnx(BI_DIR, "decoder"),
        find_onnx(BI_DIR, "joiner"),
        bi_thresh, bi_score)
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

    ring = collections.deque(maxlen=WINDOW)
    seg = UtteranceSegmenter(
        speech_rms=float(os.environ.get("LULU_KWS_UTT_RMS", os.environ.get("SOMAX_KWS_UTT_RMS", "110"))),
        quiet_rms=float(os.environ.get("LULU_KWS_UTT_QUIET_RMS", os.environ.get("SOMAX_KWS_UTT_QUIET_RMS", "70"))),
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
        samples = [s / 32768.0 for s in arr]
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
                        if confirm_soma(text, loose=True) or nihao_soma(text):
                            log("single-word candidate %r confirmed by ASR: %r" % (kw, text))
                            wake("Soma", "bi+asr")
                        else:
                            log("single-word candidate %r rejected by ASR: %r" % (kw, text))
                    else:
                        wake("Soma", "bi")
                    continue
                wake(kw, "bi")

        if utt_enabled:
            u = seg.feed(samples)
            if u is not None:
                audio, voiced_s, isolated, total_s = u
                if 0.2 <= voiced_s <= 2.6 and (isolated or voiced_s >= 0.35):
                    st = asr.create_stream()
                    st.accept_waveform(SR, [0.0] * 3200 + audio + [0.0] * 4800)
                    asr.decode_stream(st)
                    text = st.result.text
                    hit = nihao_soma(text) or (isolated and confirm_soma(text))
                    if utt_debug:
                        log("utterance voiced=%.2fs total=%.2fs iso=%s asr=%r soma_like=%s" % (voiced_s, total_s, isolated, text, hit))
                    if hit:
                        wake("Soma", "utt-asr")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
