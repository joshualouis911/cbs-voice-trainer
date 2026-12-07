"""British accent and content check for caller voices, plus a listening-test pack.

Each voice reads a fixed British test script through the same text clean-up and Polly code
the live call uses (loaded from the voice server's own server.py), then:

  content    Whisper large-v3 transcribes each clip; word error rate against what should
             have been said, after Whisper's English normaliser (so "£240" and "two hundred
             and forty pounds" count as the same). Leaked stage directions and US terms in
             what was heard are flagged.
  accent     An accent-identification model (SpeechBrain ECAPA trained on CommonAccent,
             16 English accents) scores every clip. Reported as the share of clips labelled
             England/Scotland/Wales and the mean probability of UK vs US. Real recordings of
             the cloned speakers are scored the same way as a reference point.
  likeness   For cloned voices: WavLM speaker similarity to the speaker's own recordings
             (see clone_eval.py for the method and the reference points).

It also writes a shuffled, unlabelled listening-test pack (clips + answer key) so British
listeners can rate naturalness and accent, and try to tell clones from the real speaker.

Run inside the voice server container (it has Whisper, transformers and Polly access):
  python accent_eval.py OUT_DIR \
      --voice "Josh=vc-e785390338:generative:us-east-1@/tmp/clone_prep/josh_*.wav" \
      --voice "Clone-Audio=vc-53716c4878:generative:us-east-1@/tmp/clone_prep/clone_*.wav" \
      --voice Amy=Amy:generative --voice Brian=Brian:generative
Needs: pip install --target /tmp/evalpkgs --no-deps speechbrain hyperpyyaml sentencepiece \
       "ruamel.yaml==0.17.40" "ruamel.yaml.clib==0.2.8"
(kept apart from the server's packages; do not put that folder on PYTHONPATH - the script
adds it itself, last, after the WavLM model has loaded, or PyTorch's imports break)
Voice clips are personal data: keep the output out of Git.
"""
import argparse
import csv
import glob
import importlib.util
import json
import os
import random
import re
import sys

import numpy as np
import soundfile as sf

# id, category, what the AI caller writes (input to the voice), what should be heard (None = same)
SCRIPT = [
    ("A01", "accent", "I parked the car in the garage and walked the rest of the way.", None),
    ("A02", "accent", "I can't keep doing this. It's not a laugh, is it?", None),
    ("A03", "accent", "The water bill was better than last year, but not by much.", None),
    ("A04", "accent", "Can you check the schedule and tell me which route the letter takes?", None),
    ("A05", "accent", "I took my daughter to her dance class after school, then ran her a bath.", None),
    ("A06", "accent", "My privacy matters, and so does my son's mobile number.", None),
    ("A07", "accent", "We bought a tomato plant and some aluminium foil from the garden centre.", None),
    ("A08", "accent", "It's spelt with a zed, not an S.", None),
    ("A09", "accent", "Either way, I'd rather sort it out today, to be honest.", None),
    ("A10", "accent", "I'll ring you back after lunch, if that's alright with you.", None),
    ("F01", "format", "I've paid £1,250 so far, and another £75.50 is due on the 1st of March.", None),
    ("F02", "format", "My reference number is 4729183, and my postcode is LS6 2AB.", None),
    ("F03", "format", "My National Insurance number is QQ 12 34 56 C.", None),
    ("F04", "format", "You can reach me on 07700 900123 after half past three.", None),
    ("F05", "format", "The bank charged me 50p, and the payment left on Tuesday the 14th of October.", None),
    ("F06", "format", "The letter dated 12/03/2026 said I owe £3,400.", None),
    ("F07", "format", "It's about 2 miles from my house, roughly a 10 minute walk.", None),
    ("N01", "names", "I moved from Leicester to Worcester last spring.", None),
    ("N02", "names", "My sister lives in Keighley, near Bradford.", None),
    ("N03", "names", "We used to live in Loughborough, and before that Pontefract.", None),
    ("N04", "names", "My ex-partner, Siobhan, has the kids every other weekend.", None),
    ("N05", "names", "My daughter Niamh starts at her new school in September.", None),
    ("N06", "names", "I've already spoken to the offices in Gloucester and Edinburgh.", None),
    ("E01", "emotion", "I'm sorry, I just... I don't know what else to do. Nobody's listening.", None),
    ("E02", "emotion", "No, that's not right. I've told you three times already!", None),
    ("E03", "emotion", "Right. Okay. Thank you, that actually helps a lot.", None),
    ("E04", "emotion", "long pause I'm just... I need to understand what's happened here.",
     "I'm just... I need to understand what's happened here."),
    ("E05", "emotion", "(sighs) Fine. What do you need from me?", "Fine. What do you need from me?"),
    ("E06", "emotion", "Sorry, could you say that again? The line's really bad.", None),
]
LISTENING_LINES = ["A01", "A02", "A04", "A05", "F01", "E01"]   # most accent-revealing
UK = ("england", "scotland", "wales")

LEAK_WORDS = {"pause", "pauses", "sighs", "sigh", "laughs", "beat", "hesitates", "inhales", "exhales"}
US_TERMS = [r"\bzip code\b", r"\bsocial security\b", r"\bmom\b", r"\bcolor\b", r"\bcenter\b",
            r"\bcheck\b(?= (?:book|payment))", r"\$\s?\d", r"\bgotten\b", r"\bfall\b(?= term)",
            r"\bcell ?phone\b", r"\bzee\b", r"\bapartment\b", r"\bvacation\b"]


def lint_text(text: str) -> list:
    """US terms and bare stage directions in a line (the AI caller's text, or what was heard)."""
    hits = [m.group(0) for p in US_TERMS for m in re.finditer(p, text, re.I)]
    hits += [w for w in re.findall(r"[a-z]+", text) if w in LEAK_WORDS]
    return hits


def load_server(path):
    spec = importlib.util.spec_from_file_location("voice_server", path)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


def to16k(x, sr):
    if sr == 16000:
        return x
    import librosa
    return librosa.resample(x, orig_sr=sr, target_sr=16000)


def wer(norm, ref, hyp):
    r, h = norm(ref).split(), norm(hyp).split()
    d = list(range(len(h) + 1))
    for i in range(1, len(r) + 1):
        prev, d[0] = d[0], i
        for j in range(1, len(h) + 1):
            cur = min(d[j] + 1, d[j - 1] + 1, prev + (r[i - 1] != h[j - 1]))
            prev, d[j] = d[j], cur
    return d[len(h)], len(r)


class Accent:
    def __init__(self, pkgs="/tmp/evalpkgs"):
        if pkgs and pkgs not in sys.path:
            sys.path.append(pkgs)
        from speechbrain.inference.classifiers import EncoderClassifier
        self.clf = EncoderClassifier.from_hparams(source="Jzuluaga/accent-id-commonaccent_ecapa",
                                                  savedir="/tmp/evalmodels/accent", run_opts={"device": "cpu"})
        self.labels = {v: k for k, v in self.clf.hparams.label_encoder.lab2ind.items()}

    def __call__(self, x16):
        import torch
        out, _, idx, _ = self.clf.classify_batch(torch.from_numpy(x16).float().unsqueeze(0))
        p = out[0].double()
        p = torch.softmax(p, 0) if float(p.max()) <= 0 or float(p.sum()) < 0.99 else p / p.sum()
        probs = {self.labels[i]: float(p[i]) for i in range(len(p))}
        return self.labels[int(idx[0])], probs


def summarise_accent(rows):
    if not rows:
        return {}
    labs = [r[0] for r in rows]
    top = max(set(labs), key=labs.count)
    return {"clips": len(rows),
            "uk_label_share": round(sum(l in UK for l in labs) / len(labs), 2),
            "us_label_share": round(sum(l == "us" for l in labs) / len(labs), 2),
            "most_common_label": top,
            "mean_p_uk": round(float(np.mean([sum(r[1][a] for a in UK) for r in rows])), 2),
            "mean_p_us": round(float(np.mean([r[1]["us"] for r in rows])), 2)}


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("out")
    ap.add_argument("--voice", action="append", required=True,
                    help='name=POLLY_ID[@REF_GLOB], POLLY_ID as in the app ("Amy:generative", "vc-...:generative:us-east-1")')
    ap.add_argument("--server", default="/app/server.py")
    ap.add_argument("--seed", type=int, default=7)
    ap.add_argument("--pkgs", default="/tmp/evalpkgs", help="folder holding SpeechBrain (pip --target)")
    args = ap.parse_args()
    out = args.out
    os.makedirs(f"{out}/clips", exist_ok=True)
    os.makedirs(f"{out}/listening", exist_ok=True)

    srv = load_server(args.server)
    voices = []
    for v in args.voice:
        name, rest = v.split("=", 1)
        vid, _, ref = rest.partition("@")
        voices.append((name, vid, ref))

    # 1) Synthesise every line exactly as a live call would.
    clips = {}
    for name, vid, _ in voices:
        for lid, cat, text, _ in SCRIPT:
            say = srv.sanitize_for_tts(text)
            pcm = srv.polly_synth(say, vid)
            x = np.frombuffer(pcm, dtype=np.int16).astype(np.float32) / 32768.0
            path = f"{out}/clips/{name}_{lid}.wav"
            sf.write(path, x, srv.SAMPLE_RATE_OUT)
            clips[(name, lid)] = (path, to16k(x, srv.SAMPLE_RATE_OUT), say)
        print(f"synthesised {name}", flush=True)

    # 2) Content: what was heard vs what should have been said.
    import torch
    from faster_whisper import WhisperModel
    from transformers import WhisperTokenizer
    norm = WhisperTokenizer.from_pretrained("openai/whisper-large-v3").normalize
    asr = WhisperModel("large-v3", device="cuda" if torch.cuda.is_available() else "cpu",
                       compute_type="float16" if torch.cuda.is_available() else "int8")
    report = {"voices": {}, "references": {}, "script_lines": len(SCRIPT)}
    per_line = []
    # The speaker-likeness model loads before SpeechBrain's folder joins the path (see the
    # note at the top). One copy serves every voice.
    emb = None
    if any(ref for _, _, ref in voices):
        sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
        from clone_eval import Embedder
        emb = Embedder()
    accent = Accent(args.pkgs)
    for name, vid, ref in voices:
        errs = words = 0
        misses, leaks, acc_rows, cat_err = [], [], [], {}
        for lid, cat, text, expect in SCRIPT:
            path, x16, say = clips[(name, lid)]
            segs, _ = asr.transcribe(x16, language="en", beam_size=5, vad_filter=False)
            heard = " ".join(s.text.strip() for s in segs)
            e, n = wer(norm, expect or text, heard)
            errs, words = errs + e, words + n
            ce = cat_err.setdefault(cat, [0, 0])
            ce[0] += e
            ce[1] += n
            lint = lint_text(heard)
            if e:
                misses.append([lid, e, expect or text, heard])
            if lint:
                leaks.append([lid, lint, heard])
            lab, probs = accent(x16)
            acc_rows.append((lab, probs))
            per_line.append({"voice": name, "line": lid, "category": cat, "said_as": say, "heard": heard,
                             "word_errors": e, "accent_label": lab,
                             "p_uk": round(sum(probs[a] for a in UK), 3), "p_us": round(probs["us"], 3)})
        r = {"polly_voice": vid,
             "content_wer_pct": round(100 * errs / words, 1),
             "wer_by_category_pct": {c: round(100 * a / b, 1) for c, (a, b) in cat_err.items()},
             "lines_with_errors": sorted(misses, key=lambda m: -m[1]),
             "leaks_or_us_terms_heard": leaks,
             "accent": summarise_accent(acc_rows)}
        if ref:
            takes = [sf.read(p, dtype="float32") for p in sorted(glob.glob(ref))]
            chunks = []
            for x, sr in takes:
                x16 = to16k(x if x.ndim == 1 else x.mean(axis=1), sr)
                chunks += [x16[i:i + 8 * 16000] for i in range(0, len(x16) - 8 * 16000 + 1, 8 * 16000)][:6]
            report["references"][f"{name} (real recordings)"] = summarise_accent([accent(c) for c in chunks])
            try:
                ref_e = [emb(c) for c in chunks]
                syn_e = [emb(clips[(name, lid)][1]) for lid, *_ in SCRIPT]
                r["likeness_to_real_speaker"] = round(float(np.mean([[np.dot(a, b) for b in ref_e] for a in syn_e])), 3)
                r["likeness_real_vs_real"] = round(float(np.mean([np.dot(ref_e[i], ref_e[j]) for i in range(len(ref_e))
                                                                  for j in range(i + 1, len(ref_e))])), 3)
            except Exception as e:
                r["likeness_error"] = f"{type(e).__name__}: {e}"[:200]
        report["voices"][name] = r
        print(f"checked {name}", flush=True)

    json.dump(report, open(f"{out}/report.json", "w"), indent=1)
    with open(f"{out}/per_line.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=list(per_line[0].keys()))
        w.writeheader()
        w.writerows(per_line)

    # 3) Listening-test pack: shuffled, unlabelled clips + a separate answer key.
    items = [(name, lid, clips[(name, lid)][0], "synthetic") for name, _, _ in voices for lid in LISTENING_LINES]
    for name, _, ref in voices:
        if ref:
            for k, p in enumerate(sorted(glob.glob(ref))[:2]):
                items.append((name, f"REAL{k + 1}", p, "real"))
    random.Random(args.seed).shuffle(items)
    key = []
    for n, (name, lid, path, kind) in enumerate(items, 1):
        x, sr = sf.read(path, dtype="float32")
        if x.ndim > 1:
            x = x.mean(axis=1)
        if kind == "real":                      # an 8-second excerpt, from 2 s in
            x = x[2 * sr:10 * sr]
        cid = f"clip_{n:02d}"
        sf.write(f"{out}/listening/{cid}.wav", x / max(1e-6, float(np.abs(x).max())) * 0.89, sr)
        text = next((t for l, _, t, _ in SCRIPT if l == lid), "(the speaker's own recording)")
        key.append({"clip": cid, "voice": name, "kind": kind, "line": lid, "text": text})
    with open(f"{out}/answer_key.csv", "w", newline="") as f:
        w = csv.DictWriter(f, fieldnames=["clip", "voice", "kind", "line", "text"])
        w.writeheader()
        w.writerows(key)
    print(json.dumps(report, indent=1))


if __name__ == "__main__":
    main()
