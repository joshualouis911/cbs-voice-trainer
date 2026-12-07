"""Summarise judged accuracy records. usage: python acc_summary.py judged.jsonl [judged2.jsonl ...]"""
import json, sys
from collections import defaultdict

recs = [json.loads(l) for f in sys.argv[1:] for l in open(f)]
stt = defaultdict(lambda: [0, 0, 0, 0, 0, 0])   # n, errors, sub, del, ins, utterances
stt_bad = defaultdict(list)
tts = defaultdict(lambda: [0, 0, 0, 0, 0, 0, 0])  # n, errors, sub, del, ins, replies, replies_with_dropped_words
tts_bad = defaultdict(list)
errs, spurious, missing = [], 0, 0
for r in recs:
    if "error" in r:
        errs.append(r); continue
    spurious += len(r.get("spurious_user") or [])
    if not r.get("ok"):
        missing += 1
    s = r.get("stt_score")
    if s:
        a = stt[r["stt"]]
        a[0] += s["n"]; a[1] += s["errors"]; a[2] += s["sub"]; a[3] += s["del"]; a[4] += s["ins"]; a[5] += 1
        if s["errors"]:
            stt_bad[r["stt"]].append((s["errors"], r["ref"], r["heard"]))
    t = r.get("tts_score")
    if t:
        a = tts[r["tts"]]
        a[0] += t["n"]; a[1] += t["errors"]; a[2] += t["sub"]; a[3] += t["del"]; a[4] += t["ins"]; a[5] += 1
        a[6] += t["del"] >= 3
        if t["errors"]:
            tts_bad[r["tts"]].append((t["errors"], r["ai_text"], r.get("spoken", "")))

out = {"stt": {}, "tts": {}, "errors": errs, "spurious_user_turns": spurious, "replies_missing": missing}
for k, a in stt.items():
    out["stt"][k] = {"utterances": a[5], "words": a[0], "wer_pct": round(100 * a[1] / max(a[0], 1), 1),
                     "sub": a[2], "del": a[3], "ins": a[4], "exact_lines": a[5] - len(stt_bad[k]),
                     "worst": sorted(stt_bad[k], reverse=True)[:6]}
for k, a in tts.items():
    out["tts"][k] = {"replies": a[5], "words": a[0], "wer_pct": round(100 * a[1] / max(a[0], 1), 1),
                     "sub": a[2], "del": a[3], "ins": a[4], "replies_dropping_3plus_words": a[6],
                     "worst": sorted(tts_bad[k], reverse=True)[:4]}
print(json.dumps(out, indent=1, ensure_ascii=False))
