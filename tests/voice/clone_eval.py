"""How well does a Polly cloned voice work?

For each cloned voice, synthesise a set of call-style lines and measure:
  1. Speaker similarity - does it sound like the person? Cosine similarity of WavLM
     speaker-verification embeddings between the clone's speech and the speaker's own
     recordings. Read against two baselines measured the same way:
       ceiling = the real speaker's takes compared with each other,
       floor   = stock Polly voices compared with the same recordings.
  2. Intelligibility - does it say the words? Whisper large-v3 transcribes each line;
     word error rate against the text.
  3. Speed - time to first audio byte from Polly.

Usage (inside the voice server container, which has Whisper and transformers):
  python clone_eval.py OUT_DIR REGION name=VOICE_ID[:REF_GLOB] [name=VOICE_ID[:REF_GLOB] ...]
e.g.
  python clone_eval.py /tmp/clone_eval us-east-1 josh=vc-e785390338:/tmp/clone_prep/josh_*.wav
"""
import glob
import io
import json
import os
import re
import sys
import time

import boto3
import numpy as np
import soundfile as sf
import torch

LINES = [
    "Hello, I'm calling about my case. I haven't received a payment this month.",
    "My reference number is four seven two, nine one eight.",
    "The last payment was two hundred and forty pounds, on the fourteenth of October.",
    "I've already rung twice this week, and nobody has called me back.",
    "Can you tell me what happens next, and how long it will take?",
    "My address is twelve Elm Road, Leeds, and the postcode is L S six, two A B.",
    "I understand. Thank you for explaining that, it really helps.",
    "Sorry, could you say that again? I didn't quite catch it.",
]
STOCK = ["Amy", "Brian", "Matthew", "Ruth"]     # impostor baseline: voices that aren't the speaker


def synth(polly, voice, text):
    t0 = time.time()
    r = polly.synthesize_speech(Engine="generative", VoiceId=voice, Text=text,
                                OutputFormat="pcm", SampleRate="16000")
    stream = r["AudioStream"]
    first = stream.read(3200)
    ttfb = time.time() - t0
    pcm = first + stream.read()
    return np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0, ttfb


def load16(path):
    x, sr = sf.read(path, dtype="float32", always_2d=True)
    x = x.mean(axis=1)
    if sr != 16000:
        import librosa
        x = librosa.resample(x, orig_sr=sr, target_sr=16000)
    return x


def chunks(x, sec=8, max_n=12):
    n = int(sec * 16000)
    return [x[i:i + n] for i in range(0, len(x) - n + 1, n)][:max_n] or [x]


class Embedder:
    def __init__(self):
        from transformers import AutoFeatureExtractor, WavLMForXVector
        self.fe = AutoFeatureExtractor.from_pretrained("microsoft/wavlm-base-plus-sv")
        self.m = WavLMForXVector.from_pretrained("microsoft/wavlm-base-plus-sv").eval()

    @torch.no_grad()
    def __call__(self, x):
        inp = self.fe(x, sampling_rate=16000, return_tensors="pt", padding=True)
        e = self.m(**inp).embeddings[0]
        return torch.nn.functional.normalize(e, dim=-1).numpy()


def cos_matrix(a, b):
    return float(np.mean([[np.dot(x, y) for y in b] for x in a]))


def norm(s):
    s = s.lower().replace("£", " pounds ")
    s = re.sub(r"[^a-z0-9' ]+", " ", s)
    return s.split()


def wer(ref, hyp):
    r, h = norm(ref), norm(hyp)
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)], len(r)


def main():
    out, region = sys.argv[1], sys.argv[2]
    specs = []
    for a in sys.argv[3:]:
        name, rest = a.split("=", 1)
        vid, _, ref = rest.partition(":")
        specs.append((name, vid, ref))
    os.makedirs(out, exist_ok=True)
    polly = boto3.client("polly", region_name=region)
    emb = Embedder()
    from faster_whisper import WhisperModel
    asr = WhisperModel("large-v3", device="cuda" if torch.cuda.is_available() else "cpu",
                       compute_type="float16" if torch.cuda.is_available() else "int8")

    # Synthesise every line with every voice (clones + stock baseline voices).
    voices = [(n, v) for n, v, _ in specs] + [(s, s) for s in STOCK]
    audio, ttfb = {}, {}
    for name, vid in voices:
        audio[name], ttfb[name] = [], []
        for i, line in enumerate(LINES):
            x, t = synth(polly, vid, line)
            audio[name].append(x)
            ttfb[name].append(t)
            sf.write(f"{out}/{name}_{i}.wav", x, 16000)
    emb_syn = {n: [emb(x) for x in xs] for n, xs in audio.items()}

    report = {"region": region, "lines": len(LINES), "voices": {}}
    refs = {}
    for name, vid, ref in specs:
        if ref:
            takes = [load16(p) for p in sorted(glob.glob(ref))]
            refs[name] = [emb(c) for t in takes for c in chunks(t)]
    for name, vid, ref in specs:
        r = {"voice_id": vid}
        errs = words = 0
        worst = []
        for i, x in enumerate(audio[name]):
            segs, _ = asr.transcribe(x, language="en", beam_size=5, vad_filter=False)
            heard = " ".join(s.text.strip() for s in segs)
            e, n = wer(LINES[i], heard)
            errs, words = errs + e, words + n
            if e:
                worst.append([e, LINES[i], heard])
        r["wer_pct"] = round(100 * errs / words, 1)
        r["wer_worst"] = sorted(worst, reverse=True)[:3]
        r["ttfb_s_p50"] = round(float(np.median(ttfb[name])), 2)
        # Similarity of this voice to every reference speaker we have (whose voice is it?).
        r["similarity_to"] = {rn: round(cos_matrix(emb_syn[name], re_), 3) for rn, re_ in refs.items()}
        if name in refs:
            re_ = refs[name]
            pairs = [np.dot(re_[i], re_[j]) for i in range(len(re_)) for j in range(i + 1, len(re_))]
            r["ceiling_real_vs_real"] = round(float(np.mean(pairs)), 3) if pairs else None
            r["floor_stock_voices"] = {s: round(cos_matrix(emb_syn[s], re_), 3) for s in STOCK}
            fl = float(np.mean(list(r["floor_stock_voices"].values())))
            ce = r["ceiling_real_vs_real"] or 1.0
            r["clone_score_pct"] = round(100 * (r["similarity_to"][name] - fl) / (ce - fl), 0)
        # Does the clone keep its own voice across lines (consistency)?
        es = emb_syn[name]
        r["self_consistency"] = round(float(np.mean([np.dot(es[i], es[j]) for i in range(len(es)) for j in range(i + 1, len(es))])), 3)
        report["voices"][name] = r
    report["stock_ttfb_s_p50"] = {s: round(float(np.median(ttfb[s])), 2) for s in STOCK}
    json.dump(report, open(f"{out}/report.json", "w"), indent=1)
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
