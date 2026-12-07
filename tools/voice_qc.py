"""Voice clone quality check: reference-clip metrics + synthesis round-trip (CosyVoice -> Whisper)."""
import io, json, re, sys, glob, os, urllib.request as U
import numpy as np, soundfile as sf
from faster_whisper import WhisperModel

VOICES = "/app/voices"; COSY = "http://cms-voice-cosyvoice:8010"
TEST = "Yeah, I'm John, and I'm calling about my Career Based Service payments because they've gone up again."
asr = WhisperModel("small.en", device="cpu", compute_type="int8")

def frames_db(x, sr, win=0.03):
    n = int(sr * win); k = len(x) // n
    f = x[:k * n].reshape(k, n)
    return 20 * np.log10(np.sqrt((f ** 2).mean(1)) + 1e-9)

def metrics(x, sr):
    db = frames_db(x, sr)
    floor, speech = np.percentile(db, 10), np.percentile(db, 95)
    voiced = db > floor + 15
    # longest silence run (s)
    run = best = 0
    for v in voiced:
        run = 0 if v else run + 1; best = max(best, run)
    return dict(dur=round(len(x) / sr, 1), peak_dbfs=round(20 * np.log10(np.abs(x).max() + 1e-9), 1),
                clip_pct=round(100 * (np.abs(x) > 0.99).mean(), 3), noise_floor_db=round(floor, 1),
                snr_db=round(speech - floor, 1), speech_pct=round(100 * voiced.mean()), longest_gap_s=round(best * 0.03, 1))

def words(t): return re.findall(r"[a-z']+", t.lower())
def wer(ref, hyp):
    r, h = words(ref), words(hyp)
    d = np.arange(len(h) + 1)
    for i in range(1, len(r) + 1):
        p, d[0] = d.copy(), i
        for j in range(1, len(h) + 1):
            d[j] = min(p[j] + 1, d[j - 1] + 1, p[j - 1] + (r[i - 1] != h[j - 1]))
    return d[len(h)] / max(1, len(r))

def transcribe(x, sr):
    segs, _ = asr.transcribe(x if sr == 16000 else __import__("scipy.signal").signal.resample_poly(x, 16000, sr).astype(np.float32), language="en", beam_size=1)
    return " ".join(s.text.strip() for s in segs)

def verdict(m, rt):
    issues = []
    if m["snr_db"] < 30: issues.append(f"noisy reference (SNR {m['snr_db']} dB)")
    if m["clip_pct"] > 0.1: issues.append("clipped")
    if m["speech_pct"] < 50: issues.append(f"only {m['speech_pct']}% speech")
    if m["longest_gap_s"] > 1.5: issues.append(f"{m['longest_gap_s']}s gap")
    if rt["wer"] > 0.2: issues.append(f"clone mis-speaks (WER {rt['wer']:.0%})")
    if rt["tail_db"] > -45: issues.append(f"noise after speech ({rt['tail_db']} dB)")
    if rt["dur_ratio"] < 0.7 or rt["dur_ratio"] > 1.6: issues.append(f"odd length (x{rt['dur_ratio']})")
    return ("FAIL" if len(issues) >= 2 or any("mis-speaks" in i for i in issues) else "WARN" if issues else "PASS"), issues

only = sys.argv[1:]
for src in sorted(glob.glob(f"{VOICES}/*.wav")):
    key = os.path.basename(src)[:-4]
    if only and key not in only: continue
    clip = f"{VOICES}/.cosyvoice/{key}.16k.wav"
    x, sr = sf.read(clip, dtype="float32")
    m = metrics(x, sr)
    meta = json.load(open(f"{VOICES}/.cosyvoice/{key}.json"))
    req = U.Request(COSY + "/tts", data=json.dumps({"text": TEST, "voiceKey": key, "tone": "neutral"}).encode(), headers={"Content-Type": "application/json"})
    pcm = U.urlopen(req, timeout=120).read()
    y = np.frombuffer(pcm[:len(pcm) // 2 * 2], dtype=np.int16).astype(np.float32) / 32768
    hyp = transcribe(y, 24000)
    db = frames_db(y, 24000)
    last_voiced = np.where(db > db.max() - 30)[0]
    tail = db[last_voiced[-1] + 10:] if len(last_voiced) and last_voiced[-1] + 10 < len(db) else np.array([-90.0])
    exp = len(words(TEST)) / 2.6   # ~2.6 words/s conversational
    rt = dict(out_s=round(len(y) / 24000, 2), dur_ratio=round(len(y) / 24000 / exp, 2), wer=round(wer(TEST, hyp), 2),
              tail_db=round(float(np.percentile(tail, 90)), 1), heard=hyp)
    v, issues = verdict(m, rt)
    print(json.dumps(dict(voice=key, verdict=v, issues=issues, ref=m, ref_transcript=meta["text"], synth=rt)), flush=True)
    out = io.BytesIO(); sf.write(out, y, 24000, format="WAV")
    open(f"/tmp/qc-{key}.wav", "wb").write(out.getvalue())
